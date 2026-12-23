/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-source-document.test.ts
 * @description S2 (Class II, T7): a source/text document — whose `storage_path` is the source
 * identity, never an upload path — accepts `.md`/`.markdown` only, keeps its `storage_path`
 * unchanged, never writes bytes there, re-chunks/re-extracts/reconciles in memory inside the write
 * transaction, and persists the content into its live `wiki.source_documents` row or refuses
 * `409 source_not_updatable` before any provider call.
 *
 * ## Why the wiki collaborators here are STAND-INS
 *
 * The boundary forbids `kg -> wiki` in every shape, tests included, so this suite cannot import
 * `@repo/wiki`. What the KG route OWNS is when it asks the probe, which arguments it passes, what
 * the boolean answers mean, and that the update runs on the replacement's own transaction with the
 * full decoded text and the stored identity. The probe and updater below perform the wiki-side
 * statements verbatim so the rows read back are the corpus rows a wiki compile reads.
 */
import { createHash, randomUUID } from "node:crypto";
import { access, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { sql } from "drizzle-orm";
import express from "express";
import type { Express } from "express";
import request from "supertest";
import { afterEach, expect, it } from "vitest";

import { embeddingCalls, installFetchStub, setToolResponse, toolCalls, uninstallFetchStub } from "../../core/extraction-harness.js";
import { computeSha256 } from "../../core/files.js";
import { createTransactionRunner } from "../../db.js";
import type { Database } from "../../db.js";
import { createDocumentsRouter } from "../documents.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import { database, deleteFixtureRows, deps, insertStack, skipReason, uniqueDomain, useDomainPrefix } from "../documents-harness.js";
import { chunkRows, documentRow, edgeRows, nodeRows, putFile, retirementEvents, seedGraph, servedLabels, tenantRows, wikiRows } from "./replace-harness.js";
import type { WikiSourceProbe, WikiSourceUpdate } from "./replace-wiki-source.js";

useDomainPrefix("source-document");

/** The source identity every Class II document stores in `stack_documents.storage_path`. */
const SOURCE_IDENTITY = "text://docs/guide";
/** The seeded original bytes; a document created by text ingest holds its content elsewhere. */
const ORIGINAL_DOC = "the original source body\n";
/** The first replacement: markdown plus one fenced block so the block index is observable. */
const NEW_DOC = "the replacement body\n\n```ts\nconst fresh = 2;\n```\n";
/** The second replacement: a different block, for the repeated-PUT case. */
const SECOND_DOC = "the second replacement body\n\n```js\nconst again = 3;\n```\n";
/** The fenced block the first replacement declares, verbatim. */
const NEW_BLOCK = "```ts\nconst fresh = 2;\n```";
/** The seeded live corpus body and its block. */
const OLD_WIKI_DOC = "the old wiki body\n";
const OLD_BLOCK = "```js\nconst old = 1;\n```";
/** The instant every seeded corpus row carries, so advancement is observable. */
const SEEDED_CHANGED_AT = "2020-01-01T00:00:00Z";
/** The exact Class II extension refusal detail S2 fixes. */
const CLASS_II_EXTENSION_DETAIL =
  "A source document holds no upload path: only a .md or .markdown replacement can be applied";

/** What the extraction model answers about the first replacement. */
const NEW_ANSWER = {
  triplets: [
    { subject: { type: "concept", name: "Alpha" }, relation: { type: "causes" }, object: { type: "concept", name: "Beta" } },
    { subject: { type: "concept", name: "Alpha" }, relation: { type: "supports" }, object: { type: "concept", name: "Delta" } },
  ],
  entities: [{ type: "concept", name: "Delta" }],
};

/** What the extraction model answers about the second replacement: Delta is gone. */
const SECOND_ANSWER = {
  triplets: [
    { subject: { type: "concept", name: "Alpha" }, relation: { type: "causes" }, object: { type: "concept", name: "Beta" } },
  ],
  entities: [{ type: "concept", name: "Beta" }],
};

/** One Class II document this suite seeded directly, as a text ingest would leave it. */
interface SourceDoc {
  readonly stackId: string;
  readonly id: string;
  readonly storagePath: string;
}

/** The exact `source_not_updatable` detail S2 fixes for one document id. */
function sourceNotUpdatableDetail(documentId: string): string {
  return `Source document ${documentId} has no live wiki corpus row: the replacement bytes have nowhere to be persisted`;
}

/** The wiki store's own content hash for frontmatter-less content. */
function wikiContentHash(content: string): string {
  return createHash("sha256").update(`{}\n${content}`, "utf-8").digest("hex");
}

/** Whether a path resolved from the process cwd exists, so a stray Class II write is visible. */
async function pathExists(storagePath: string): Promise<boolean> {
  try {
    await access(resolve(process.cwd(), storagePath));
    return true;
  } catch {
    return false;
  }
}

/** The derived block-index rows of the Stack, ordered by occurrence. */
async function blocksOf(stackId: string): Promise<readonly Record<string, unknown>[]> {
  return await tenantRows(stackId, sql`
    select source_identity, block, kind, lang, occurrence, content_hash
    from wiki.fenced_blocks where stack_id = ${stackId} order by occurrence
  `);
}

/** Everything a refused Class II replacement must leave byte-for-byte unchanged. */
async function worldState(doc: SourceDoc): Promise<Record<string, unknown>> {
  return {
    doc: await documentRow(doc.stackId, doc.id),
    chunks: await chunkRows(doc.stackId, doc.id),
    nodes: await nodeRows(doc.stackId),
    edges: await edgeRows(doc.stackId),
    events: await tenantRows(doc.stackId, sql`
      select seq, event_type, payload from public.graph_events where stack_id = ${doc.stackId} order by seq
    `),
    wiki: await wikiRows(doc.stackId),
    blocks: await blocksOf(doc.stackId),
  };
}

/** The read-only probe the production host injects: a live corpus row must match the identity. */
async function liveProbe(tx: Database, stackId: string, sourceIdentity: string): Promise<boolean> {
  const rows = await tx.execute<{ source_identity: string }>(sql`
    select source_identity from wiki.source_documents
    where stack_id = ${stackId} and source_identity = ${sourceIdentity} and retracted_at is null limit 1
  `);
  return rows.length > 0;
}

/** Writes one block row, the single insert both the seed and the re-capture use. */
async function placeBlock(tx: Database, stackId: string, sourceIdentity: string, block: string, lang: string): Promise<void> {
  const hash = createHash("sha256").update(block, "utf-8").digest("hex");
  await tx.execute(sql`
    insert into wiki.fenced_blocks (stack_id, source_identity, content_hash, occurrence, position, block, kind, lang)
    values (${stackId}, ${sourceIdentity}, ${hash}, 1, 0, ${block}, 'code', ${lang})
  `);
}

/** Re-captures the derived block index the way the wiki store's own capture does. */
async function captureBlocks(tx: Database, stackId: string, sourceIdentity: string, content: string): Promise<void> {
  await tx.execute(sql`
    delete from wiki.fenced_blocks where stack_id = ${stackId} and source_identity = ${sourceIdentity}
  `);
  const fence = /```(\w+)\n([\s\S]*?)```/.exec(content);
  if (fence === null) return;
  await placeBlock(tx, stackId, sourceIdentity, fence[0], fence[1] ?? "text");
}

/** The wiki-side updater statement, performed by the stand-in this KG suite may inject. */
function wikiStub(): WikiSourceUpdate {
  return async (tx, stackId, sourceIdentity, content) => {
    const rows = await tx.execute<{ source_identity: string }>(sql`
      update wiki.source_documents
      set content = ${content}, content_hash = ${wikiContentHash(content)},
          size_bytes = ${Buffer.byteLength(content, "utf-8")}, changed_at = now()
      where stack_id = ${stackId} and source_identity = ${sourceIdentity} and retracted_at is null
      returning source_identity
    `);
    if (rows.length === 0) return false;
    await captureBlocks(tx, stackId, sourceIdentity, content);
    return true;
  };
}

/** The real documents router, with the injected probe/updater (both optional, like production). */
async function freshApp(probe?: WikiSourceProbe, update?: WikiSourceUpdate): Promise<Express> {
  await deleteFixtureRows();
  installFetchStub();
  const app = express();
  app.use(express.json({ strict: false }));
  app.use(createDocumentsRouter({
    ...deps(),
    run: createTransactionRunner(database()),
    ...(update === undefined ? {} : { wikiSourceUpdate: update }),
    ...(probe === undefined ? {} : { wikiSourceProbe: probe }),
  }));
  app.use((_req, res) => { res.status(404).json({ detail: "Not Found" }); });
  return app;
}

/** Seeds one Class II document row and one old chunk, as a text ingest leaves it. */
async function seedSourceDoc(storagePath: string): Promise<SourceDoc> {
  const stackId = await insertStack(uniqueDomain("source-doc"));
  const id = randomUUID();
  await withFixtureTenant(database(), { stackId }, async (tx) => {
    await tx.execute(sql`
      insert into stack_documents (id, stack_id, filename, storage_path, size_bytes, source_hash)
      values (${id}::uuid, ${stackId}, 'Guide', ${storagePath},
              ${Buffer.byteLength(ORIGINAL_DOC, "utf-8")}, ${computeSha256(Buffer.from(ORIGINAL_DOC))})
    `);
    await tx.execute(sql`
      insert into document_chunks (document_id, stack_id, chunk_index, content, content_hash, token_count)
      values (${id}::uuid, ${stackId}, 0, ${ORIGINAL_DOC.trim()}, ${computeSha256(Buffer.from(ORIGINAL_DOC))}, 3)
    `);
  });
  return { stackId, id, storagePath };
}

/** Seeds one matching `wiki.source_documents` row, optionally retracted. */
async function seedWikiRow(stackId: string, sourceIdentity: string, content: string, retracted = false): Promise<void> {
  const retractedAt = retracted ? new Date().toISOString() : null;
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`
      insert into wiki.source_documents
        (stack_id, source_identity, title, filename, content, content_hash, size_bytes, changed_at, retracted_at)
      values (${stackId}, ${sourceIdentity}, 'Guide', 'guide.md', ${content}, ${wikiContentHash(content)},
              ${Buffer.byteLength(content, "utf-8")}, ${SEEDED_CHANGED_AT}::timestamptz, ${retractedAt}::timestamptz)
    `));
}

/** Seeds one stored block row for a corpus row, so a capture that must NOT run is observable. */
async function seedWikiBlock(stackId: string, sourceIdentity: string, block: string): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) => placeBlock(tx, stackId, sourceIdentity, block, "js"));
}

/** Seeds a Class II document with a live wiki row, an old block and an old sole-attribution graph. */
async function seedLiveWorld(storagePath = SOURCE_IDENTITY): Promise<SourceDoc> {
  const doc = await seedSourceDoc(storagePath);
  await seedWikiRow(doc.stackId, doc.storagePath, OLD_WIKI_DOC);
  await seedWikiBlock(doc.stackId, doc.storagePath, OLD_BLOCK);
  await seedGraph(doc.stackId, doc.id, ["Alpha", "Beta", "Gamma"], [
    { from: "Alpha", to: "Beta", type: "CAUSES" },
    { from: "Alpha", to: "Gamma", type: "CAUSES" },
  ]);
  return doc;
}

/** Sends one replacement with the extraction stub queued with `answer`. */
async function sendReplacement(app: Express, doc: SourceDoc, body: string, filename: string, answer: unknown = NEW_ANSWER): Promise<request.Response> {
  setToolResponse([answer]);
  return await putFile(app, doc.stackId, doc.id, body, filename);
}

/** Asserts the corpus row carries the replacement bytes and an advanced `changed_at`. */
async function expectWikiUpdated(doc: SourceDoc, body: string): Promise<void> {
  const rows = await wikiRows(doc.stackId);
  expect(rows).toMatchObject([{
    source_identity: doc.storagePath,
    content: body,
    content_hash: wikiContentHash(body),
    size_bytes: Buffer.byteLength(body, "utf-8"),
  }]);
  const changed = new Date(rows[0]?.changed_at ?? "").getTime();
  expect(changed).toBeGreaterThan(new Date(SEEDED_CHANGED_AT).getTime());
}

/** Asserts one accepted Class II replacement's observable effects on row, chunks, wiki and disk. */
async function expectUpdated(app: Express, doc: SourceDoc, body: string, filename: string, answer: unknown = NEW_ANSWER): Promise<request.Response> {
  const res = await sendReplacement(app, doc, body, filename, answer);
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({
    documentId: doc.id,
    sourceHash: computeSha256(Buffer.from(body)),
    chunks: 1,
    wikiSourceUpdated: true,
    wikiSource: "updated",
  });
  expect((await documentRow(doc.stackId, doc.id))?.["storage_path"]).toBe(doc.storagePath);
  expect(await chunkRows(doc.stackId, doc.id)).toEqual([{ chunk_index: 0, content: body.trim() }]);
  expect(await pathExists(doc.storagePath)).toBe(false);
  await expectWikiUpdated(doc, body);
  return res;
}

/** Sends a .md replacement that must answer `409 source_not_updatable` and change nothing. */
async function expectSourceRefusal(app: Express, doc: SourceDoc, before: Record<string, unknown>): Promise<void> {
  const res = await sendReplacement(app, doc, NEW_DOC, "guide.md");
  await expectRefused(doc, before, res, 409, { detail: sourceNotUpdatableDetail(doc.id), code: "source_not_updatable" });
}

/** The refused-before-provider shape: same refusal, with neither embedding nor extraction called. */
async function expectRefusedBeforeProvider(app: Express, doc: SourceDoc): Promise<void> {
  const before = await worldState(doc);
  await expectSourceRefusal(app, doc, before);
  expect(embeddingCalls()).toBe(0);
  expect(toolCalls()).toBe(0);
}

/** Asserts one refusal's exact body and that the whole stored world and disk are unchanged. */
async function expectRefused(doc: SourceDoc, before: Record<string, unknown>, res: request.Response, status: number, expected: Record<string, unknown>): Promise<void> {
  expect(res.status).toBe(status);
  expect(res.body).toEqual(expected);
  expect(res.body).not.toHaveProperty("wikiSource");
  expect(res.body).not.toHaveProperty("wikiSourceUpdated");
  expect(await worldState(doc)).toEqual(before);
  expect(await pathExists(doc.storagePath)).toBe(false);
}

afterEach(async () => {
  uninstallFetchStub();
  await deleteFixtureRows();
});

it.skipIf(skipReason !== false)("S2: Class II .md updates graph, chunks and the live wiki row and writes no file", async () => {
  const app = await freshApp(liveProbe, wikiStub());
  const doc = await seedLiveWorld();
  const res = await expectUpdated(app, doc, NEW_DOC, "guide.md");
  expect(res.body["retiredEdges"]).toEqual([
    { from: "alpha", to: "gamma", type: "CAUSES", polarity: null, modality: null },
  ]);
  const served = await servedLabels(doc.stackId);
  expect(served).not.toContain("edge:Alpha->Gamma CAUSES");
  expect(served).toContain("edge:Alpha->Delta SUPPORTS");
  const events = await retirementEvents(doc.stackId);
  expect(events.map((event) => event.eventType).sort()).toEqual(["EdgeRetired", "NodeRetired"]);
  for (const event of events) {
    expect(event.payload["reason"]).toBe("source_replaced");
    expect(event.payload["actor"]).toBe("documents-api");
  }
  expect(await blocksOf(doc.stackId)).toMatchObject([{ block: NEW_BLOCK, kind: "code", lang: "ts" }]);
});

it.skipIf(skipReason !== false)("S2: Class II accepts .MD (lowercase)", async () => {
  const app = await freshApp(liveProbe, wikiStub());
  await expectUpdated(app, await seedLiveWorld(), NEW_DOC, "guide.MD");
});

it.skipIf(skipReason !== false)("S2: Class II accepts .markdown", async () => {
  const app = await freshApp(liveProbe, wikiStub());
  await expectUpdated(app, await seedLiveWorld(), NEW_DOC, "guide.markdown");
});

it.skipIf(skipReason !== false)("S2: Class II refuses .pdf with the class detail and changes nothing", async () => {
  const app = await freshApp(liveProbe, wikiStub());
  const doc = await seedLiveWorld();
  const before = await worldState(doc);
  const res = await sendReplacement(app, doc, NEW_DOC, "guide.pdf");
  await expectRefused(doc, before, res, 409, { detail: CLASS_II_EXTENSION_DETAIL, code: "extension_mismatch" });
  expect(embeddingCalls()).toBe(0);
  expect(toolCalls()).toBe(0);
});

it.skipIf(skipReason !== false)("S2: Class II with no live wiki row refuses source_not_updatable before the provider runs", async () => {
  const app = await freshApp(liveProbe, wikiStub());
  const doc = await seedSourceDoc(SOURCE_IDENTITY);
  await expectRefusedBeforeProvider(app, doc);
});

it.skipIf(skipReason !== false)("S2: a retracted wiki row is not live and refuses source_not_updatable", async () => {
  const app = await freshApp(liveProbe, wikiStub());
  const doc = await seedSourceDoc(SOURCE_IDENTITY);
  await seedWikiRow(doc.stackId, doc.storagePath, OLD_WIKI_DOC, true);
  const before = await worldState(doc);
  await expectSourceRefusal(app, doc, before);
});

it.skipIf(skipReason !== false)("S2: a deployment with no wiki corpus refuses Class II source_not_updatable", async () => {
  const app = await freshApp();
  const doc = await seedLiveWorld();
  await expectRefusedBeforeProvider(app, doc);
});

it.skipIf(skipReason !== false)("S2: a wiki row vanishing after the probe rolls back with source_not_updatable", async () => {
  const app = await freshApp(liveProbe, async () => false);
  const doc = await seedLiveWorld();
  const before = await worldState(doc);
  await expectSourceRefusal(app, doc, before);
  expect(embeddingCalls()).toBeGreaterThan(0);
});

it.skipIf(skipReason !== false)("S2: a same-hash Class II replacement is a 200 no-op with no live wiki row", async () => {
  const app = await freshApp(liveProbe, wikiStub());
  const doc = await seedSourceDoc(SOURCE_IDENTITY);
  const before = await worldState(doc);
  const res = await putFile(app, doc.stackId, doc.id, ORIGINAL_DOC, "guide.md");
  expect(res.status).toBe(200);
  expect(res.body).toEqual({
    documentId: doc.id,
    sourceHash: computeSha256(Buffer.from(ORIGINAL_DOC)),
    chunks: 1,
    retiredEdges: [],
    wikiSourceUpdated: false,
    wikiSource: "unchanged",
  });
  expect(await worldState(doc)).toEqual(before);
  expect(await pathExists(doc.storagePath)).toBe(false);
  expect(embeddingCalls()).toBe(0);
  expect(toolCalls()).toBe(0);
});

it.skipIf(skipReason !== false)("S2: a second Class II .md replacement succeeds with the same guarantees", async () => {
  const app = await freshApp(liveProbe, wikiStub());
  const doc = await seedLiveWorld();
  await expectUpdated(app, doc, NEW_DOC, "guide.md");
  const res = await expectUpdated(app, doc, SECOND_DOC, "guide.md", SECOND_ANSWER);
  expect(res.body["retiredEdges"]).toEqual([
    { from: "alpha", to: "delta", type: "SUPPORTS", polarity: null, modality: null },
  ]);
  expect(await blocksOf(doc.stackId)).toMatchObject([{ block: "```js\nconst again = 3;\n```", kind: "code", lang: "js" }]);
});

it.skipIf(skipReason !== false)("S2: hash_conflict is decided before the Class II wiki-probe refusal", async () => {
  const app = await freshApp(liveProbe, wikiStub());
  const doc = await seedSourceDoc(SOURCE_IDENTITY);
  const sibling = randomUUID();
  await withFixtureTenant(database(), { stackId: doc.stackId }, (tx) =>
    tx.execute(sql`
      insert into stack_documents (id, stack_id, filename, storage_path, size_bytes, source_hash)
      values (${sibling}::uuid, ${doc.stackId}, 'Other', 'uploads/other', 3, ${computeSha256(Buffer.from(NEW_DOC))})
    `));
  const res = await sendReplacement(app, doc, NEW_DOC, "guide.md");
  expect(res.status).toBe(409);
  expect(res.body).toEqual({
    detail: `Replacement content already belongs to document ${sibling}`,
    code: "hash_conflict",
    existingDocumentId: sibling,
  });
  expect(embeddingCalls()).toBe(0);
});

it.skipIf(skipReason !== false)("S2: the Class II probe receives the Stack and the stored identity", async () => {
  const calls: string[] = [];
  const probe: WikiSourceProbe = async (_tx, stackId, identity) => {
    calls.push(`${stackId}|${identity}`);
    return true;
  };
  const app = await freshApp(probe, wikiStub());
  const doc = await seedSourceDoc("https://docs.test/guide");
  await seedWikiRow(doc.stackId, doc.storagePath, OLD_WIKI_DOC);
  await expectUpdated(app, doc, NEW_DOC, "guide.md");
  expect(calls).toEqual([`${doc.stackId}|${doc.storagePath}`]);
});

it.skipIf(skipReason !== false)("S2: Class II never writes bytes to an absolute-looking storage_path", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kg-source-doc-"));
  try {
    const storagePath = join(directory, "source-identity");
    const app = await freshApp(liveProbe, wikiStub());
    const doc = await seedSourceDoc(storagePath);
    await seedWikiRow(doc.stackId, doc.storagePath, OLD_WIKI_DOC);
    await expectUpdated(app, doc, NEW_DOC, "guide.md");
    expect(await pathExists(storagePath)).toBe(false);
    expect(await readdir(directory)).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
