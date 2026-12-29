/**
 * @file packages/llmwiki-kg/ts/src/mcp/replace-document-class2.test.ts
 * @description `replace_document` Class II (S2, S5, S9) over MCP: the wiki-corpus ports injected
 * structurally through `McpDependencies`, the exact `updated` / `source_not_updatable` outcomes,
 * the rollback when the updater reports false after a live probe, and the no-auto-compile pin.
 *
 * ## Why the wiki collaborators here are STAND-INS
 *
 * The `kg -> wiki` boundary is closed in every shape, tests included, so this suite cannot import
 * `@repo/wiki`. What the KG tool owns is which transaction, Stack, identity and full text reach the
 * port, and what its boolean answers become in the response; the stand-ins perform the wiki-side
 * statements verbatim so the rows read back are the corpus rows a wiki compile reads. The real
 * composition is covered by `packages/api/src/host/mcp-replace-document.test.ts`.
 */
import { createHash } from "node:crypto";
import { access } from "node:fs/promises";
import { resolve } from "node:path";

import { sql } from "drizzle-orm";
import { expect, it } from "vitest";

import { embeddingCalls, recorded, setToolResponse, toolCalls } from "../core/extraction-harness.js";
import { computeSha256 } from "../core/files.js";
import type { Database } from "../db.js";
import { withFixtureTenant } from "../routes/fixture-tenant.js";
import { database, insertStack, skipReason, uniqueDomain, useDomainPrefix } from "../routes/documents-harness.js";
import {
  chunkRows,
  documentRow,
  insertSourceDocument,
  wikiRows,
  type WikiCorpusRow,
} from "../routes/documents/replace-harness.js";
import type { WikiSourceUpdate } from "../routes/documents/replace-wiki-source.js";
import {
  expectReplacedBody,
  replaceOnce,
  uploadDocument,
  useReplaceApp,
  type ReplaceAnswer,
} from "./replace-document-harness.js";

useDomainPrefix("mcp-replace-class2");

/** The source identity a Class II document stores in `stack_documents.storage_path`. */
const IDENTITY = "text://docs/guide";
/** The seeded original bytes. */
const ORIGINAL_DOC = "the original source body\n";
/** The replacement markdown bytes. */
const NEW_DOC = "the replacement body\n\n```ts\nconst fresh = 2;\n```\n";
/** The seeded live wiki corpus body. */
const OLD_WIKI_DOC = "the old wiki body\n";
/** The instant every seeded corpus row carries, so advancement is observable. */
const SEEDED_CHANGED_AT = "2020-01-01T00:00:00Z";
/** The exact Class II extension refusal sentence the shared core fixes. */
const CLASS2_EXTENSION_DETAIL =
  "A source document holds no upload path: only a .md or .markdown replacement can be applied";
/** One entity the extraction answers for the new bytes. */
const ANSWER = { triplets: [], entities: [{ type: "role", name: "replacement" }] };

/** The fixture app's getter, bound to the app lifecycle hooks. */
const app = useReplaceApp();

/** One Class II document seeded directly, as a text ingest leaves it. */
interface SourceDoc {
  readonly stackId: string;
  readonly id: string;
  readonly storagePath: string;
}

/** One call the injected updater received. */
interface UpdateCall {
  readonly stackId: string;
  readonly identity: string;
  readonly content: string;
}

/** The wiki store's own content hash for frontmatter-less content. */
function wikiContentHash(content: string): string {
  return createHash("sha256").update(`{}\n${content}`, "utf-8").digest("hex");
}

/** The read-only probe the production host injects: a live corpus row must match the identity. */
async function liveProbe(tx: Database, stackId: string, sourceIdentity: string): Promise<boolean> {
  const rows = await tx.execute<{ source_identity: string }>(sql`
    select source_identity from wiki.source_documents
    where stack_id = ${stackId} and source_identity = ${sourceIdentity}
      and retracted_at is null limit 1
  `);
  return rows.length > 0;
}

/** The wiki-side updater statement, performed by the stand-in this KG suite may inject. */
function wikiStub(calls: UpdateCall[] = []): WikiSourceUpdate {
  return async (tx, stackId, sourceIdentity, content) => {
    calls.push({ stackId, identity: sourceIdentity, content });
    const rows = await tx.execute<{ source_identity: string }>(sql`
      update wiki.source_documents
      set content = ${content}, content_hash = ${wikiContentHash(content)},
          size_bytes = ${Buffer.byteLength(content, "utf-8")}, changed_at = now()
      where stack_id = ${stackId} and source_identity = ${sourceIdentity}
        and retracted_at is null
      returning source_identity
    `);
    return rows.length > 0;
  };
}

/** Seed one Class II document row. */
async function seedDocument(storagePath = IDENTITY): Promise<SourceDoc> {
  const stackId = await insertStack(uniqueDomain("mcp-replace-class2"));
  const id = await insertSourceDocument(stackId, storagePath, ORIGINAL_DOC);
  return { stackId, id, storagePath };
}

/** Seed one matching live `wiki.source_documents` row. */
async function seedWikiRow(stackId: string, sourceIdentity: string, content: string): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`
      insert into wiki.source_documents
        (stack_id, source_identity, title, filename, content, content_hash, size_bytes, changed_at)
      values (${stackId}, ${sourceIdentity}, 'Guide', 'guide.md', ${content},
              ${wikiContentHash(content)}, ${Buffer.byteLength(content, "utf-8")},
              ${SEEDED_CHANGED_AT}::timestamptz)
    `),
  );
}

/** One Class II document with the live wiki row a replacement must persist into. */
async function liveDocument(): Promise<SourceDoc> {
  const doc = await seedDocument();
  await seedWikiRow(doc.stackId, doc.storagePath, OLD_WIKI_DOC);
  return doc;
}

/** The deps that reach the stand-in probe and updater. */
function liveDeps(calls: UpdateCall[] = []): Parameters<typeof replaceOnce>[0] {
  return { database: database(), wikiSourceUpdate: wikiStub(calls), wikiSourceProbe: liveProbe };
}

/** Whether the path resolved from the process cwd exists, so a stray Class II write is visible. */
async function pathExists(storagePath: string): Promise<boolean> {
  try {
    await access(resolve(process.cwd(), storagePath));
    return true;
  } catch {
    return false;
  }
}

/** Everything a refused Class II replacement must leave byte-for-byte unchanged. */
async function stateOf(doc: SourceDoc): Promise<Record<string, unknown>> {
  return {
    doc: await documentRow(doc.stackId, doc.id),
    chunks: await chunkRows(doc.stackId, doc.id),
    wiki: await wikiRows(doc.stackId),
  };
}

/** The exact `source_not_updatable` sentence for one document id. */
function sourceNotUpdatableDetail(documentId: string): string {
  return `Source document ${documentId} has no live wiki corpus row: the replacement bytes have nowhere to be persisted`;
}

/** One refused answer payload in the MCP mutation-tool shape. */
function refusalOf(documentId: string, reason: string, message: string): Record<string, unknown> {
  return { outcome: "refused", documentId, reason, message };
}

/** Assert a refused Class II call reached neither provider and changed no stored row. */
async function expectNoProviderOrWrites(doc: SourceDoc, before: Record<string, unknown>): Promise<void> {
  expect(embeddingCalls()).toBe(0);
  expect(toolCalls()).toBe(0);
  expect(await stateOf(doc)).toEqual(before);
}

/** Call `replace_document` through a fresh client bound to `deps`, closing both ends. */
async function replaceStack(
  stackId: string,
  deps: Parameters<typeof replaceOnce>[0],
  args: Record<string, unknown>,
): Promise<ReplaceAnswer> {
  return await replaceOnce(deps, { stackId, ...args }, "mcp-replace-class2");
}

it.skipIf(skipReason !== false)("S2/S9: updates the live wiki source with the full text and writes no file or compile", async () => {
  const doc = await liveDocument();
  const calls: UpdateCall[] = [];
  setToolResponse([ANSWER]);
  const answer = await replaceStack(doc.stackId, liveDeps(calls), {
    documentId: doc.id,
    content: NEW_DOC,
  });
  expectReplacedBody(answer, {
    documentId: doc.id,
    sourceHash: computeSha256(Buffer.from(NEW_DOC)),
    chunks: 1,
    retiredEdges: [],
    wikiSourceUpdated: true,
    wikiSource: "updated",
  });
  expect(calls).toEqual([{ stackId: doc.stackId, identity: doc.storagePath, content: NEW_DOC }]);
  expect((await documentRow(doc.stackId, doc.id))?.["storage_path"]).toBe(doc.storagePath);
  expect(await chunkRows(doc.stackId, doc.id)).toHaveLength(1);
  const wiki: readonly WikiCorpusRow[] = await wikiRows(doc.stackId);
  expect(wiki).toMatchObject([{
    source_identity: doc.storagePath,
    content: NEW_DOC,
    content_hash: wikiContentHash(NEW_DOC),
    size_bytes: Buffer.byteLength(NEW_DOC, "utf-8"),
  }]);
  expect(new Date(wiki[0]?.changed_at ?? "").getTime()).toBeGreaterThan(
    new Date(SEEDED_CHANGED_AT).getTime(),
  );
  expect(await pathExists(doc.storagePath)).toBe(false);
  expect(toolCalls()).toBe(1);
  expect(recorded.every((call) => call.url.startsWith("https://gateway.invalid/v1/"))).toBe(true);
});

it.skipIf(skipReason !== false)("S2: refuses a non-markdown Class II filename and changes nothing", async () => {
  const doc = await liveDocument();
  const before = await stateOf(doc);
  const answer = await replaceStack(doc.stackId, liveDeps(), {
    documentId: doc.id,
    content: NEW_DOC,
    filename: "guide.txt",
  });
  expect(answer.isError).toBe(false);
  expect(answer.payload).toEqual(
    refusalOf(doc.id, "extension_mismatch", CLASS2_EXTENSION_DETAIL),
  );
  await expectNoProviderOrWrites(doc, before);
});

it.skipIf(skipReason !== false)("S2: refuses source_not_updatable before the provider when no live row matches", async () => {
  const doc = await seedDocument();
  const calls: UpdateCall[] = [];
  const before = await stateOf(doc);
  const answer = await replaceStack(doc.stackId, liveDeps(calls), {
    documentId: doc.id,
    content: NEW_DOC,
  });
  expect(answer.payload).toEqual(
    refusalOf(doc.id, "source_not_updatable", sourceNotUpdatableDetail(doc.id)),
  );
  expect(calls).toEqual([]);
  await expectNoProviderOrWrites(doc, before);
});

it.skipIf(skipReason !== false)("S2: keeps core defaults without ports and refuses a Class II replacement", async () => {
  const doc = await liveDocument();
  const before = await stateOf(doc);
  const answer = await replaceStack(doc.stackId, { database: database() }, {
    documentId: doc.id,
    content: NEW_DOC,
  });
  expect(answer.payload).toEqual(
    refusalOf(doc.id, "source_not_updatable", sourceNotUpdatableDetail(doc.id)),
  );
  await expectNoProviderOrWrites(doc, before);
});

it.skipIf(skipReason !== false)("S2: rolls back when the updater reports false after a live probe", async () => {
  const doc = await liveDocument();
  const before = await stateOf(doc);
  const answer = await replaceStack(
    doc.stackId,
    {
      database: database(),
      wikiSourceUpdate: async () => false,
      wikiSourceProbe: async () => true,
    },
    { documentId: doc.id, content: NEW_DOC },
  );
  expect(answer.payload).toEqual(
    refusalOf(doc.id, "source_not_updatable", sourceNotUpdatableDetail(doc.id)),
  );
  expect(await stateOf(doc)).toEqual(before);
});

it.skipIf(skipReason !== false)("S2: a Class I replacement calls the updater with the stored path and reports updated", async () => {
  const upload = await uploadDocument(app(), "mcp-replace-class1-port", "notes.md", ORIGINAL_DOC);
  const calls: UpdateCall[] = [];
  setToolResponse([ANSWER]);
  const answer = await replaceStack(
    upload.stackId,
    {
      database: database(),
      wikiSourceUpdate: async (_tx, stackId, identity, content) => {
        calls.push({ stackId, identity, content });
        return true;
      },
    },
    { documentId: upload.id, content: NEW_DOC },
  );
  expect(answer.isError).toBe(false);
  expect(answer.payload["wikiSource"]).toBe("updated");
  expect(answer.payload["wikiSourceUpdated"]).toBe(true);
  expect(calls[0]?.identity).toBe(upload.storagePath);
  expect(calls[0]?.content).toBe(NEW_DOC);
});
