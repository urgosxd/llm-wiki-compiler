/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/heal-chunks.ts
 * @description Provider-free heal for already-ingested documents that hold no
 * `document_chunks` row: the compile routes call it when their read stage answers `no-chunks`,
 * and it re-creates the rows the host ingest would have written from the wiki corpus row the
 * document was ingested from.
 *
 * ## Why the heal exists (S3, S8)
 *
 * `document_chunks` is written at ingest time (Option B: inside the `registerDocumentRow`
 * transaction). Documents ingested before that write existed still have a live
 * `stack_documents` row and a live corpus row, and both compile routes read `document_chunks`
 * alone — so they answered `no_chunks` and could never compile anything the old path stored.
 * The heal closes that gap without a migration and without asking the provider for anything.
 *
 * ## The join, and why it is not a hash match
 *
 * The correspondence is the one the API already publishes: `stack_documents.storage_path` IS
 * `wiki.source_documents.source_identity` for the same `stack_id`, and only LIVE rows on both
 * sides match (`forgotten_at is null`, `superseded_at is null`, `retracted_at is null`). The
 * two corpora hash different things — `stack_documents.source_hash` is over the KG
 * registration while `wiki.source_documents.content_hash` is over the full markdown — so no
 * hash participates in the join.
 *
 * ## The seed text, and why the frontmatter is stripped
 *
 * `wiki.source_documents.content` is the full markdown `buildDocument` produced:
 * `` `${frontmatter}\n\n${body}\n` ``. The host ingest chunked the BODY alone
 * (`chunkAndEmbed` receives `body`), so the heal recovers that body byte-for-byte — the
 * leading frontmatter block and its blank separator go, plus the one trailing newline
 * `buildDocument` appended — and re-chunks it. Parity with the ingest-written rows is pinned
 * by test on every column this writer sets.
 *
 * ## The chunker is the host's, the embedding is NULL
 *
 * The rows a heal writes are the ones `chunkAndEmbed` computes before it embeds:
 * `composeSectionChunks` (ATX sections, 1024/200 inside each, header prepended with the
 * `source_documents.title`), `content_hash` = hex SHA-256 of the UTF-8 chunk text (header
 * included), `token_count` = `countTokens` of the chunk, `chunker_strategy` = `"sentence"`.
 * The heal NEVER calls `chunkAndEmbed` — that would embed and cost a provider request. The
 * `embedding` column is written NULL, the same value the host ingest writes, so no embedding
 * space changes.
 *
 * ## Idempotency, and the KG-only deployment
 *
 * `on conflict (document_id, chunk_index) do update` makes a second heal of the same document
 * rewrite the same rows in place rather than duplicate them, mirroring the host persist.
 * A deployment provisioned without the wiki corpus schema answers SQLSTATE `42P01` when the
 * corpus is asked, which is treated as "no source match" (never a `500`); the statement runs
 * under a savepoint so the caller's transaction stays usable.
 */
import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";

import { composeSectionChunks } from "../../core/section-chunking.js";
import { bindCallerStack } from "../../core/stack_resolver.js";
import { countTokens } from "../../core/tokenizer.js";
import type { Database } from "../../db.js";
import { readDocumentForCompile } from "./compile-document-core.js";
import type { DocumentCompileRead } from "./compile-document-core.js";
import type { IngestParams } from "./request.js";


/** SQLSTATE Postgres raises when the relation a statement names does not exist. */
const UNDEFINED_TABLE = "42P01";

/** The chunker strategy the host ingest declares for every chunk row it writes. */
const CHUNKER_STRATEGY = "sentence";

/** How deep a driver error chain is searched for a SQLSTATE. */
const MAX_CAUSE_DEPTH = 5;

/** The leading frontmatter block `buildDocument` writes, with its blank separator line. */
const FRONTMATTER_BLOCK = /^---\r?\n[\s\S]*?\r?\n---\r?\n\r?\n/;

/** The savepoint the corpus read runs under, so a missing wiki schema cannot abort the transaction. */
const CORPUS_SAVEPOINT = "heal_wiki_source";

/** One chunk row a heal persists, before it reaches SQL. */
export interface HealChunk {
  readonly index: number;
  readonly content: string;
  readonly contentHash: string;
  readonly tokenCount: number;
}

/** What one heal found before anything was written: the rows it would write, or nothing to heal. */
export type HealPlan =
  | { readonly kind: "plan"; readonly chunks: readonly HealChunk[] }
  | { readonly kind: "unavailable" };

/**
 * The SQLSTATE a thrown value carries, wherever in its cause chain it lives.
 *
 * Drizzle wraps a driver error, so the code lives one level down; the walk is bounded because
 * an error chain this module did not produce is not one it should keep unwrapping.
 *
 * @param error - Whatever the query threw.
 * @param depth - How many `cause` hops were already followed.
 * @returns The SQLSTATE, or `undefined` when the chain carries none.
 */
function sqlStateOf(error: unknown, depth = 0): string | undefined {
  if (depth >= MAX_CAUSE_DEPTH || error === null || typeof error !== "object") return undefined;
  const { code, cause } = error as { code?: unknown; cause?: unknown };
  return typeof code === "string" ? code : sqlStateOf(cause, depth + 1);
}

/**
 * Recovers the body `buildDocument` wrapped in frontmatter, byte-for-byte.
 *
 * A document with no leading frontmatter block is returned unchanged: that is the shape a
 * corpus row written by hand (or by a non-markdown path) has, and chunking it as it stands is
 * the only honest reading of it.
 *
 * @param document - `wiki.source_documents.content`.
 * @returns The body the host ingest chunked.
 */
function sourceBodyOf(document: string): string {
  const match = FRONTMATTER_BLOCK.exec(document);
  if (match === null) return document;
  const rest = document.slice(match[0].length);
  return rest.endsWith("\n") ? rest.slice(0, -1) : rest;
}

/**
 * The stored identity of a live document row, or `undefined` when it has none.
 *
 * @param tx - The caller's transaction, tenant already bound.
 * @param stackId - The Stack that owns the document.
 * @param documentId - The document to look up.
 * @returns Its `storage_path`, or `undefined`.
 */
async function storagePathOf(
  tx: Database,
  stackId: string,
  documentId: string,
): Promise<string | undefined> {
  const rows = await tx.execute<{ storage_path: string }>(sql`
    select storage_path from stack_documents
    where id = ${documentId} and stack_id = ${stackId}
      and forgotten_at is null and superseded_at is null
  `);
  return rows[0]?.storage_path;
}

/** The live corpus row's content and title, as the heal's header needs them. */
type CorpusSource = {
  readonly content: string;
  readonly title: string;
};

/**
 * The full markdown and title of the live wiki corpus row matching one identity, or `undefined`.
 *
 * Runs under a savepoint because a deployment provisioned from the KG-only schema has no wiki
 * corpus at all: Postgres answers `42P01` and aborts the transaction the caller still needs.
 *
 * @param tx - The caller's transaction, tenant already bound.
 * @param stackId - The Stack that owns both rows.
 * @param sourceIdentity - The document's `storage_path`.
 * @returns The corpus content and title, or `undefined` when no live row matches.
 */
async function wikiContentOf(
  tx: Database,
  stackId: string,
  sourceIdentity: string,
): Promise<CorpusSource | undefined> {
  await tx.execute(sql.raw(`savepoint ${CORPUS_SAVEPOINT}`));
  try {
    const rows = await tx.execute<CorpusSource>(sql`
      select content, title from wiki.source_documents
      where stack_id = ${stackId} and source_identity = ${sourceIdentity}
        and retracted_at is null
      limit 1
    `);
    await tx.execute(sql.raw(`release savepoint ${CORPUS_SAVEPOINT}`));
    return rows[0];
  } catch (error) {
    if (sqlStateOf(error) !== UNDEFINED_TABLE) throw error;
    await tx.execute(sql.raw(`rollback to savepoint ${CORPUS_SAVEPOINT}`));
    return undefined;
  }
}

/**
 * The chunk rows one body yields, composed exactly as the host chunker does and with no vector.
 *
 * @param body - The document body, as the host ingest chunked it.
 * @param title - The document title carried in the chunk header.
 * @returns The chunks a heal would write, in `chunk_index` order.
 */
function chunksOf(body: string, title: string): readonly HealChunk[] {
  return composeSectionChunks(body, { title }).map((content, index) => ({
    index,
    content,
    contentHash: createHash("sha256").update(content, "utf8").digest("hex"),
    tokenCount: countTokens(content),
  }));
}

/**
 * Writes every healed chunk row of one document, embedding NULL, in one statement.
 *
 * @param tx - The caller's transaction, tenant already bound.
 * @param stackId - The Stack the rows belong to.
 * @param documentId - The document the rows belong to.
 * @param chunks - What {@link chunksOf} produced.
 */
async function writeChunkRows(
  tx: Database,
  stackId: string,
  documentId: string,
  chunks: readonly HealChunk[],
): Promise<void> {
  const tuples = chunks.map(
    (chunk) => sql`(
      ${documentId}::uuid, ${stackId}::uuid, ${chunk.index}, ${chunk.content},
      ${chunk.contentHash}, ${chunk.tokenCount}, null, ${CHUNKER_STRATEGY}
    )`,
  );
  await tx.execute(sql`
    insert into document_chunks (
      document_id, stack_id, chunk_index, content,
      content_hash, token_count, embedding, chunker_strategy
    )
    values ${sql.join(tuples, sql`, `)}
    on conflict (document_id, chunk_index) do update set
      content = excluded.content,
      content_hash = excluded.content_hash,
      token_count = excluded.token_count,
      chunker_strategy = excluded.chunker_strategy
  `);
}

/**
 * Computes the rows a heal of one live document would write, without writing anything.
 *
 * Split from {@link writeChunkHeal} so a caller that must judge a budget first (the document
 * compile route's extraction-request cap) can refuse before a single row lands.
 *
 * @param tx - The caller's transaction; the tenant is bound here from `stackId`.
 * @param stackId - The Stack that owns the document.
 * @param documentId - The document whose chunk rows are missing.
 * @returns The rows to write, or `unavailable` when no live corpus row matches or its body
 *   yields no chunk.
 */
export async function planChunkHeal(
  tx: Database,
  stackId: string,
  documentId: string,
): Promise<HealPlan> {
  await bindCallerStack(tx, stackId, null);
  const storagePath = await storagePathOf(tx, stackId, documentId);
  if (storagePath === undefined) return { kind: "unavailable" };
  const source = await wikiContentOf(tx, stackId, storagePath);
  if (source === undefined) return { kind: "unavailable" };
  const chunks = chunksOf(sourceBodyOf(source.content), source.title);
  if (chunks.length === 0) return { kind: "unavailable" };
  return { kind: "plan", chunks };
}

/**
 * Persists the chunk rows one {@link planChunkHeal} planned.
 *
 * @param tx - The caller's transaction; the tenant is bound here from `stackId`.
 * @param stackId - The Stack that owns the document.
 * @param documentId - The document the rows belong to.
 * @param chunks - What the plan produced.
 */
export async function writeChunkHeal(
  tx: Database,
  stackId: string,
  documentId: string,
  chunks: readonly HealChunk[],
): Promise<void> {
  await bindCallerStack(tx, stackId, null);
  await writeChunkRows(tx, stackId, documentId, chunks);
}

/**
 * Reads one document for compile, healing its missing chunks once and reading again.
 *
 * The whole-stack compile route uses this seam; the single-document route composes
 * {@link planChunkHeal} and {@link writeChunkHeal} itself, because it must judge its extraction
 * budget between the plan and the write. Only a `no-chunks` read attempts a heal, a
 * `document-missing` or `ready` read never does, and a heal that planned nothing leaves the
 * original answer in place.
 *
 * @param tx - The read transaction; the tenant is bound from `params.stackId`.
 * @param params - The validated request naming the Stack and the document.
 * @returns The read stage's answer, after the heal attempt when one ran.
 */
export async function readForCompileWithHeal(
  tx: Database,
  params: IngestParams,
): Promise<DocumentCompileRead> {
  const read = await readDocumentForCompile(tx, params);
  if (read.kind !== "no-chunks") return read;
  const plan = await planChunkHeal(tx, params.stackId, params.docId);
  if (plan.kind !== "plan") return read;
  await writeChunkRows(tx, params.stackId, params.docId, plan.chunks);
  return await readDocumentForCompile(tx, params);
}
