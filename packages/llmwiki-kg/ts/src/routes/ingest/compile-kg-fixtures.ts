/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-kg-fixtures.ts
 * @description Shared world builder for the `POST /stacks/:stackId/compile-kg` suites: the app, the
 * Stack ontology declaration, stored documents, the deterministic document order, the suite
 * lifecycle and the response driver every case reads the 200 body through.
 *
 * The app itself is the ingest suites' own builder (`./ingest-compile-helpers.js`): the plumbing is
 * shared, so a change to the routers, the 404 or the JSON 500 reaches every suite at once.
 *
 * Fixtures and drivers only: nothing here asserts a claim about the code under test.
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterEach, beforeEach } from "vitest";

import {
  CACHE_BODY,
  cacheRowsOn,
  declareCacheOntologyOn,
  ledgerRowsOn,
  rewriteChunkOn,
} from "../../core/chunk-extraction-cache-test-fixtures.js";
import type { CacheRow, LedgerRowOn } from "../../core/chunk-extraction-cache-test-fixtures.js";
import { composeSectionChunks } from "../../core/section-chunking.js";
import { countTokens } from "../../core/tokenizer.js";

import { createRequireApiKey } from "../../auth.js";
import { parseConfig } from "../../config.js";
import { createCompileLock } from "../../core/compile-lock.js";
import { disableEngine } from "../../core/contradiction/contradiction-transport-fixtures.js";
import { installFetchStub, uninstallFetchStub } from "../../core/extraction-harness.js";
import { createRequestTransactionWrapper } from "../../db.js";
import type { IngestRouterDependencies } from "../ingest.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  TEST_DATABASE_URL,
  createDocument,
  createStack,
  database,
  deleteFixtureRows,
  ingestUrl,
} from "../ingest-harness.js";
import type { Database } from "../../db.js";
import { buildIngestApp, buildWiringApp } from "./ingest-compile-helpers.js";

/** The lock the fixture apps take: the production lock, bound to this process's own database. */
function fixtureLock(): ReturnType<typeof createCompileLock> {
  return createCompileLock(TEST_DATABASE_URL);
}

/** The whole-stack compile route's URL. */
export function compileKgUrl(stackId: string): string {
  return `/stacks/${stackId}/compile-kg`;
}

/** One fixture document's prose: effect statement first, reviewer sentence second. */
export const COMPILE_FIXTURE_BODY =
  "El runbook deja sin efecto la política anterior. El coordinador revisa el runbook.";

/** The extraction answer the stub returns for {@link COMPILE_FIXTURE_BODY}. */
export const COMPILE_FIXTURE_ANSWER = {
  triplets: [
    {
      subject: { type: "document", name: "runbook" },
      relation: { type: "deja sin efecto" },
      object: { type: "policy", name: "política anterior" },
    },
  ],
  entities: [{ type: "role", name: "coordinador" }],
};

/** Builds the KG app over the fixture pool, with the lock bound to the same database. */
export function buildCompileKgApp(overrides: Partial<IngestRouterDependencies> = {}): Express {
  return buildIngestApp({
    compileLocks: fixtureLock(),
    decisions: () => undefined,
    ...overrides,
  });
}

/** Builds the same app with NO bounded transaction runner, so the route's 500 envelope is reachable. */
export function buildCompileKgRunnerlessApp(): Express {
  const wrap = createRequestTransactionWrapper(database());
  const apiKey = createRequireApiKey(parseConfig({ AKS_API_KEY: "" }));
  return buildWiringApp({
    wrap,
    apiKey,
    compileLocks: fixtureLock(),
    decisions: () => undefined,
  });
}

/**
 * Registers the per-case lifecycle the compile-kg suites share: an empty fixture world and the app
 * under test rebuilt before every case, the recording double emptied, and both cleaned up after.
 *
 * @param adopt - Called with every freshly built app, so a suite keeps its own `app` binding.
 */
export function useCompileKgSuite(adopt: (app: Express) => void): void {
  beforeEach(async () => {
    await deleteFixtureRows();
    adopt(buildCompileKgApp());
    resetStub();
  });
  afterEach(async () => {
    disableEngine();
    uninstallFetchStub();
    await deleteFixtureRows();
  });
}

/** The 200 body the whole-stack compile answers, as the contract declares it. */
export interface CompileKgBody {
  readonly stackId: string;
  readonly documents: readonly Record<string, unknown>[];
  readonly totals: Record<string, unknown>;
}

/** Runs the whole-stack compile and returns its 200 body, requiring exactly that status. */
export async function compileKgOk(
  app: Express,
  stackId: string,
  query = "",
): Promise<CompileKgBody> {
  const response = await request(app).post(`${compileKgUrl(stackId)}${query}`).expect(200);
  return response.body as CompileKgBody;
}

/** Creates a declared Stack holding one ingested fixture document. */
export async function seededCompileDocument(
  app: Express,
  body: string = COMPILE_FIXTURE_BODY,
  filename = "doc.txt",
): Promise<{ readonly stackId: string; readonly documentId: string }> {
  const stackId = await createStack();
  await declareStackOntology(stackId);
  const documentId = await ingestStored(app, stackId, body, filename);
  return { stackId, documentId };
}

/** One Stack holding the representative multi-chunk cache fixture body. */
export interface CacheWorld {
  readonly stackId: string;
  readonly documentId: string;
  readonly chunks: number;
}

/** Creates a Stack with the cache fixture ontology and ingests the multi-chunk body. */
export async function seededCacheWorld(app: Express, name: string): Promise<CacheWorld> {
  const stackId = await createStack();
  await withFixtureTenant(database(), { stackId }, (tx) => declareCacheOntologyOn(tx, stackId));
  const documentId = await ingestStored(app, stackId, CACHE_BODY, name);
  const chunks = (await chunkRowsOf(stackId, documentId)).length;
  return { stackId, documentId, chunks };
}

/** Rewrites one chunk of a document in place, content hash included, under its Stack's tenant. */
export async function rewriteChunkAt(
  stackId: string,
  documentId: string,
  chunkIndex: number,
  content: string,
): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) =>
    rewriteChunkOn(tx, stackId, documentId, chunkIndex, content),
  );
}

/** Renames one stored document, then re-ingests it through the route so its chunks recompose. */
export async function renameDocumentAndReingest(
  app: Express,
  stackId: string,
  documentId: string,
  filename: string,
): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`
      update stack_documents set filename = ${filename}
      where id = ${documentId} and stack_id = ${stackId}
    `),
  );
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  resetStub();
}

/** Every ledger row of one Stack, read under its tenant binding. */
export async function stackLedgerRows(stackId: string): Promise<LedgerRowOn[]> {
  return await withFixtureTenant(database(), { stackId }, (tx) => ledgerRowsOn(tx, stackId));
}

/** Every ledger row of one document, read under its Stack's tenant binding. */
export async function documentLedgerRows(
  stackId: string,
  documentId: string,
): Promise<LedgerRowOn[]> {
  return await withFixtureTenant(database(), { stackId }, (tx) =>
    ledgerRowsOn(tx, stackId, documentId),
  );
}

/** Every cache row of one Stack, read under its tenant binding. */
export async function stackCacheRows(stackId: string): Promise<CacheRow[]> {
  return await withFixtureTenant(database(), { stackId }, (tx) => cacheRowsOn(tx, stackId));
}

/** Forgets both incremental caches of one Stack, so two parity requests start from one state. */
export async function clearIncrementalState(stackId: string): Promise<void> {
  await withFixtureTenant(database(), { stackId }, async (tx) => {
    await tx.execute(sql`delete from kg_document_compiles where stack_id = ${stackId}`);
    await tx.execute(sql`delete from chunk_extractions where stack_id = ${stackId}`);
  });
}

/**
 * Declares an ontology on the Stack, so an absent `ontology_contract` resolves to `open`
 * (`resolveOntologyContract`): the request carries no query override, and the fixture's free-form
 * classes must survive the compile's admission seam.
 */
export async function declareStackOntology(stackId: string): Promise<void> {
  const ontology = { entityTypes: ["DOCUMENTO"], relationshipTypes: ["CITA"] };
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`update stacks set ontology = ${JSON.stringify(ontology)}::jsonb where id = ${stackId}`),
  );
}

/** Empties the recording double, so the next compile's spend starts at zero. */
export function resetStub(): void {
  uninstallFetchStub();
  installFetchStub();
}

/** Creates a document, ingests it through the route, and empties the recording double. */
export async function ingestStored(
  app: Express,
  stackId: string,
  body: string,
  filename = "fixture.txt",
): Promise<string> {
  const documentId = await createDocument(stackId, body, filename);
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  resetStub();
  return documentId;
}

/** Pins a document's `ingested_at`, so the live-document listing order is deterministic. */
export async function setIngestedAt(
  stackId: string,
  documentId: string,
  iso: string,
): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`
      update stack_documents set ingested_at = ${iso}::timestamptz where id = ${documentId}
    `),
  );
}

/** Marks a document superseded or forgotten, the two liveness axes the listing must filter. */
export async function markDocument(
  stackId: string,
  documentId: string,
  column: "superseded_at" | "forgotten_at",
): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`
      update stack_documents set ${sql.identifier(column)} = now() where id = ${documentId}
    `),
  );
}

/** Marks a Stack inactive, so the route's liveness refusal is reachable over HTTP. */
export async function deactivateStack(stackId: string): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`update stacks set active = false where id = ${stackId}`),
  );
}

/** Renames a document row BEFORE it is ingested, so a suite can pin its id order. */
export async function relabelDocument(
  stackId: string,
  oldId: string,
  newId: string,
): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`
      update stack_documents set id = ${newId} where id = ${oldId} and stack_id = ${stackId}
    `),
  );
}

/** One `document_chunks` row as the legacy-heal suites compare it, embedding rendered as text. */
export interface HealChunkRow {
  readonly chunkIndex: number;
  readonly content: string;
  readonly contentHash: string;
  readonly tokenCount: number | null;
  readonly chunkerStrategy: string;
  readonly embedding: string | null;
}

/** The title every seeded corpus row carries, and the heal's chunk header `document:` value. */
const FIXTURE_TITLE = "Fixture";

/** The frontmatter block `buildDocument` writes, so a seeded corpus row has the real shape. */
const FIXTURE_FRONTMATTER =
  `---\ntitle: "${FIXTURE_TITLE}"\nsource: "manual:fixture"\ningestedAt: "2026-01-01T00:00:00.000Z"\n---`;

/** `wiki.source_documents.content` for one body: `` `${frontmatter}\n\n${body}\n` ``. */
function wikiDocumentOf(body: string): string {
  return `${FIXTURE_FRONTMATTER}\n\n${body}\n`;
}

/**
 * Seeds one `wiki.source_documents` row matching a document's stored identity.
 *
 * `content_hash` is filler: the heal never joins on a hash, so the row only has to be a live
 * corpus row the identity match finds.
 */
async function seedWikiSource(
  stackId: string,
  sourceIdentity: string,
  content: string,
  retracted = false,
): Promise<void> {
  const retractedAt = retracted ? new Date().toISOString() : null;
  const hash = createHash("sha256").update(content, "utf8").digest("hex");
  await boundWrite(stackId, (tx) =>
    tx.execute(sql`
      insert into wiki.source_documents
        (stack_id, source_identity, title, filename, content, content_hash, size_bytes,
         changed_at, retracted_at)
      values (${stackId}, ${sourceIdentity}, ${FIXTURE_TITLE}, 'fixture.md', ${content}, ${hash},
              ${Buffer.byteLength(content, "utf8")}, now(), ${retractedAt}::timestamptz)
    `),
  );
}

/** Runs one statement on a transaction with this Stack's tenant bound. */
async function boundWrite<T>(stackId: string, write: (tx: Database) => Promise<T>): Promise<T> {
  return await withFixtureTenant(database(), { stackId }, write);
}

/** The `storage_path` a document row holds, which IS the corpus `source_identity`. */
async function documentStoragePath(stackId: string, documentId: string): Promise<string> {
  const rows = await boundWrite(stackId, (tx) =>
    tx.execute<{ storage_path: string }>(sql`
      select storage_path from stack_documents
      where id = ${documentId} and stack_id = ${stackId}
    `),
  );
  return rows[0]?.storage_path ?? "";
}

/** Every chunk row of one document, in `chunk_index` order. */
export async function chunkRowsOf(
  stackId: string,
  documentId: string,
): Promise<HealChunkRow[]> {
  const rows = await boundWrite(stackId, (tx) =>
    tx.execute<Record<string, unknown>>(sql`
      select chunk_index, content, content_hash, token_count, chunker_strategy,
             embedding::text as embedding
      from document_chunks
      where document_id = ${documentId} and stack_id = ${stackId}
      order by chunk_index
    `),
  );
  return rows.map((row) => ({
    chunkIndex: Number(row["chunk_index"]),
    content: String(row["content"]),
    contentHash: String(row["content_hash"]),
    tokenCount: row["token_count"] === null ? null : Number(row["token_count"]),
    chunkerStrategy: String(row["chunker_strategy"]),
    embedding: row["embedding"] === null ? null : String(row["embedding"]),
  }));
}

/** Deletes every chunk row of one document, manufacturing a legacy document. */
async function deleteChunkRows(stackId: string, documentId: string): Promise<void> {
  await boundWrite(stackId, (tx) =>
    tx.execute(sql`
      delete from document_chunks where document_id = ${documentId} and stack_id = ${stackId}
    `),
  );
}

/** The rows a heal must recreate for one body: the composed host chunks, no vector. */
export function expectedChunkRows(body: string, title = FIXTURE_TITLE): HealChunkRow[] {
  return composeSectionChunks(body, { title }).map((content, chunkIndex) => ({
    chunkIndex,
    content,
    contentHash: createHash("sha256").update(content, "utf8").digest("hex"),
    tokenCount: countTokens(content),
    chunkerStrategy: "sentence",
    embedding: null,
  }));
}

/** A body long enough that the host chunker yields more than one row. */
export const LEGACY_HEAL_BODY =
  "El auditor revisa el informe y anota la norma anterior. ".repeat(120);

/** One triplet answer, so every compile over the fixture body writes a graph row. */
const HEAL_ANSWER = {
  triplets: [
    {
      subject: { type: "document", name: "informe" },
      relation: { type: "cita" },
      object: { type: "policy", name: "norma anterior" },
    },
  ],
  entities: [],
};

/** One answer per chunk the compile will read, so no extraction runs dry. */
export function healAnswersFor(chunks: number): unknown[] {
  return Array.from({ length: chunks }, () => HEAL_ANSWER);
}

/** A document ingested through the route, then stripped of its chunk rows. */
export async function legacyHealDocument(
  app: Express,
): Promise<{ stackId: string; documentId: string; chunks: number }> {
  const stackId = await createStack();
  await declareStackOntology(stackId);
  const documentId = await ingestStored(app, stackId, LEGACY_HEAL_BODY, "legacy.txt");
  const before = await chunkRowsOf(stackId, documentId);
  await deleteChunkRows(stackId, documentId);
  return { stackId, documentId, chunks: before.length };
}

/** Seeds the live corpus row matching one document's stored identity. */
export async function seedMatchingSource(
  stackId: string,
  documentId: string,
  options: { readonly retracted?: boolean; readonly body?: string; readonly rawContent?: string } = {},
): Promise<void> {
  const storagePath = await documentStoragePath(stackId, documentId);
  const document = options.rawContent ?? wikiDocumentOf(options.body ?? LEGACY_HEAL_BODY);
  await seedWikiSource(stackId, storagePath, document, options.retracted === true);
}

/** Seeds a live corpus row under a FOREIGN Stack carrying the document's own source identity. */
export async function seedCrossStackSource(
  foreignStackId: string,
  stackId: string,
  documentId: string,
): Promise<void> {
  const storagePath = await documentStoragePath(stackId, documentId);
  await seedWikiSource(foreignStackId, storagePath, wikiDocumentOf(LEGACY_HEAL_BODY));
}
