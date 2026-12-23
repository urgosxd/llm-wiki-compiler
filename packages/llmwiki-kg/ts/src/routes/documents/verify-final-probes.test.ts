/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/verify-final-probes.test.ts
 * @description Independent FINAL verification probes for S2 (Class I + Class II), kept as durable
 * regression tests with every assertion the verifier ran. The helper bodies differ from the sibling
 * Class II suite only where duplication or repo limits required it.
 */
import { createHash, randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { resolve } from "node:path";

import { sql } from "drizzle-orm";
import express from "express";
import type { Express } from "express";
import { afterEach, expect, it } from "vitest";

import { computeSha256 } from "../../core/files.js";
import { embeddingCalls, installFetchStub, setToolResponse, toolCalls } from "../../core/extraction-harness.js";
import { createTransactionRunner, type Database } from "../../db.js";
import { createDocumentsRouter } from "../documents.js";
import { database, deleteFixtureRows, deps, insertStack, skipReason, uniqueDomain, useDomainPrefix } from "../documents-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import { chunkRows, cleanReplaceSuite, documentRow, freshReplaceApp, putFile, tenantRows, uploadVia } from "./replace-harness.js";
import type { WikiSourceProbe, WikiSourceUpdate } from "./replace-wiki-source.js";

useDomainPrefix("verify-final");

const CLASS1_DETAIL = "Replacement file extension does not match the stored document extension";
const CLASS2_DETAIL = "A source document holds no upload path: only a .md or .markdown replacement can be applied";
const IDENTITY = "text://verify/guide";
const ORIGINAL = "original source body\n";
const NEW_BODY = "replacement body\n\n```ts\nconst v = 1;\n```\n";
const OLD_WIKI = "old wiki body\n";
const ANSWER = { triplets: [], entities: [{ type: "concept", name: "Delta" }] };

function wikiHash(content: string): string {
  return createHash("sha256").update(`{}\n${content}`, "utf-8").digest("hex");
}
function notUpdatableDetail(id: string): string {
  return `Source document ${id} has no live wiki corpus row: the replacement bytes have nowhere to be persisted`;
}
async function exists(path: string): Promise<boolean> {
  return await access(resolve(process.cwd(), path)).then(() => true, () => false);
}
async function corpusProbe(tx: Database, stackId: string, path: string): Promise<boolean> {
  const found = await tx.execute<{ source_identity: string }>(sql`
    select source_identity from wiki.source_documents
    where stack_id = ${stackId} and retracted_at is null and source_identity = ${path} limit 1`);
  return found.length !== 0;
}
function corpusUpdater(): WikiSourceUpdate {
  return async (tx, stackId, identity, content) => {
    const touched = await tx.execute<{ source_identity: string }>(sql`
      update wiki.source_documents
      set changed_at = now(), size_bytes = ${Buffer.byteLength(content, "utf-8")},
          content_hash = ${wikiHash(content)}, content = ${content}
      where stack_id = ${stackId} and source_identity = ${identity} and retracted_at is null
      returning source_identity`);
    return touched.length > 0;
  };
}
function probeApp(probe?: WikiSourceProbe, update?: WikiSourceUpdate): Express {
  const app = express();
  app.use(express.json({ strict: false }));
  const wiring = { ...deps(), run: createTransactionRunner(database()) };
  if (update !== undefined) Object.assign(wiring, { wikiSourceUpdate: update });
  if (probe !== undefined) Object.assign(wiring, { wikiSourceProbe: probe });
  app.use(createDocumentsRouter(wiring));
  return app;
}
async function class2App(probe?: WikiSourceProbe, update?: WikiSourceUpdate): Promise<Express> {
  await deleteFixtureRows();
  installFetchStub();
  return probeApp(probe, update);
}
interface SourceDoc { readonly stackId: string; readonly id: string; readonly storagePath: string }
async function seedClass2(withWiki: "live" | "retracted" | "none"): Promise<SourceDoc> {
  const stackId = await insertStack(uniqueDomain("probe-src"));
  const id = randomUUID();
  const hash = computeSha256(Buffer.from(ORIGINAL));
  await withFixtureTenant(database(), { stackId }, async (tx) => {
    await tx.execute(sql`
      insert into stack_documents (stack_id, id, filename, storage_path, size_bytes, source_hash)
      values (${stackId}, ${id}::uuid, 'Guide', ${IDENTITY}, ${Buffer.byteLength(ORIGINAL, "utf-8")}, ${hash})`);
    await tx.execute(sql`
      insert into document_chunks (stack_id, document_id, chunk_index, content, content_hash, token_count)
      values (${stackId}, ${id}::uuid, 0, ${ORIGINAL.trim()}, ${hash}, 3)`);
    if (withWiki === "none") return;
    const retractedAt = withWiki === "retracted" ? new Date().toISOString() : null;
    await tx.execute(sql`
      insert into wiki.source_documents
        (stack_id, source_identity, title, filename, content, content_hash, size_bytes, changed_at, retracted_at)
      values (${stackId}, ${IDENTITY}, 'Guide', 'guide.md', ${OLD_WIKI}, ${wikiHash(OLD_WIKI)},
              ${Buffer.byteLength(OLD_WIKI, "utf-8")}, '2020-01-01T00:00:00Z'::timestamptz, ${retractedAt}::timestamptz)`);
  });
  return { stackId, id, storagePath: IDENTITY };
}
async function snapshotOf(doc: SourceDoc): Promise<Record<string, unknown>> {
  return {
    doc: await documentRow(doc.stackId, doc.id),
    chunks: await chunkRows(doc.stackId, doc.id),
    events: await tenantRows(doc.stackId, sql`
      select seq, event_type, payload from public.graph_events where stack_id = ${doc.stackId} order by seq`),
    wiki: await tenantRows(doc.stackId, sql`
      select source_identity, content, content_hash, size_bytes, changed_at::text as changed_at,
             retracted_at::text as retracted_at
      from wiki.source_documents where stack_id = ${doc.stackId} order by source_identity`),
    blocks: await tenantRows(doc.stackId, sql`
      select source_identity, block, kind, lang, occurrence from wiki.fenced_blocks
      where stack_id = ${doc.stackId} order by occurrence`),
  };
}

afterEach(cleanReplaceSuite);

it.skipIf(skipReason !== false)("Class I: stored .MD accepts .md and .Markdown; extensionless keeps path, refuses .txt", async () => {
  const app = await freshReplaceApp();
  const stackId = await insertStack(uniqueDomain("v1"));
  const upper = await uploadVia(app, stackId, "orig body\n", "notes.MD");
  setToolResponse([ANSWER]);
  const r1 = await putFile(app, stackId, upper.id, NEW_BODY, "notes.md");
  expect(r1.status).toBe(200);
  expect((await documentRow(stackId, upper.id))?.["storage_path"]).toBe(upper.storagePath);
  setToolResponse([ANSWER]);
  const r2 = await putFile(app, stackId, upper.id, "third body\n", "notes.Markdown");
  expect(r2.status).toBe(200);
  expect((await documentRow(stackId, upper.id))?.["storage_path"]).toBe(upper.storagePath);
  const plain = await uploadVia(app, stackId, "orig\n", "README");
  setToolResponse([ANSWER]);
  const r3 = await putFile(app, stackId, plain.id, "new plain\n", "README.Markdown");
  expect(r3.status).toBe(200);
  expect((await documentRow(stackId, plain.id))?.["storage_path"]).toBe(plain.storagePath);
  const before = await snapshotOf({ stackId, id: plain.id, storagePath: plain.storagePath });
  const r4 = await putFile(app, stackId, plain.id, "should fail\n", "README.txt");
  expect(r4.status).toBe(409);
  expect(r4.body).toEqual({ detail: CLASS1_DETAIL, code: "extension_mismatch" });
  expect(await snapshotOf({ stackId, id: plain.id, storagePath: plain.storagePath })).toEqual(before);
});

it.skipIf(skipReason !== false)("Class II: .txt and extensionless refused with exact detail, nothing changes", async () => {
  const app = await class2App(corpusProbe, corpusUpdater());
  const doc = await seedClass2("live");
  const before = await snapshotOf(doc);
  for (const filename of ["guide.txt", "guide"]) {
    const res = await putFile(app, doc.stackId, doc.id, NEW_BODY, filename);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ detail: CLASS2_DETAIL, code: "extension_mismatch" });
    expect(await snapshotOf(doc)).toEqual(before);
    expect(embeddingCalls()).toBe(0);
    expect(toolCalls()).toBe(0);
  }
  expect(await exists(doc.storagePath)).toBe(false);
});

it.skipIf(skipReason !== false)("Class II: .Markdown accepted with exact 200 keys, wiki row + storage_path kept", async () => {
  const app = await class2App(corpusProbe, corpusUpdater());
  const doc = await seedClass2("live");
  setToolResponse([ANSWER]);
  const res = await putFile(app, doc.stackId, doc.id, NEW_BODY, "guide.Markdown");
  expect(res.status).toBe(200);
  expect(Object.keys(res.body).sort()).toEqual(
    ["chunks", "documentId", "retiredEdges", "sourceHash", "wikiSource", "wikiSourceUpdated"],
  );
  expect(res.body).toEqual({
    documentId: doc.id,
    sourceHash: computeSha256(Buffer.from(NEW_BODY)),
    chunks: 1,
    retiredEdges: [],
    wikiSourceUpdated: true,
    wikiSource: "updated",
  });
  expect((await documentRow(doc.stackId, doc.id))?.["storage_path"]).toBe(IDENTITY);
  const rows = await tenantRows<Record<string, unknown>>(doc.stackId, sql`
    select content, content_hash, size_bytes, changed_at::text as changed_at
    from wiki.source_documents where stack_id = ${doc.stackId} and source_identity = ${IDENTITY}`);
  expect(rows).toMatchObject([{
    content: NEW_BODY,
    content_hash: wikiHash(NEW_BODY),
    size_bytes: Buffer.byteLength(NEW_BODY, "utf-8"),
  }]);
  expect(new Date(String(rows[0]?.["changed_at"])).getTime()).toBeGreaterThan(new Date("2020-01-01T00:00:00Z").getTime());
  expect(await exists(IDENTITY)).toBe(false);
});

it.skipIf(skipReason !== false)("Class II: retracted wiki row refuses source_not_updatable, unchanged, no provider", async () => {
  const app = await class2App(corpusProbe, corpusUpdater());
  const doc = await seedClass2("retracted");
  const before = await snapshotOf(doc);
  setToolResponse([ANSWER]);
  const res = await putFile(app, doc.stackId, doc.id, NEW_BODY, "guide.md");
  expect(res.status).toBe(409);
  expect(res.body).toEqual({ detail: notUpdatableDetail(doc.id), code: "source_not_updatable" });
  expect(await snapshotOf(doc)).toEqual(before);
  expect(embeddingCalls()).toBe(0);
  expect(toolCalls()).toBe(0);
});

it.skipIf(skipReason !== false)("default no-wiki router: Class II refused, Class I still 200 not_linked", async () => {
  const app = await class2App();
  const doc = await seedClass2("live");
  const before = await snapshotOf(doc);
  const refused = await putFile(app, doc.stackId, doc.id, NEW_BODY, "guide.md");
  expect(refused.status).toBe(409);
  expect(refused.body).toEqual({ detail: notUpdatableDetail(doc.id), code: "source_not_updatable" });
  expect(await snapshotOf(doc)).toEqual(before);
  const upload = await uploadVia(app, doc.stackId, "upload orig\n", "a.md");
  setToolResponse([ANSWER]);
  const ok = await putFile(app, doc.stackId, upload.id, "upload new\n", "a.md");
  expect(ok.status).toBe(200);
  expect(ok.body).toMatchObject({ wikiSourceUpdated: false, wikiSource: "not_linked" });
  expect(ok.body).not.toHaveProperty("code");
});

it.skipIf(skipReason !== false)("Class II: same-hash .md no-op; same-hash .pdf still 409 extension", async () => {
  const app = await class2App(corpusProbe, corpusUpdater());
  const doc = await seedClass2("none");
  const before = await snapshotOf(doc);
  const pdf = await putFile(app, doc.stackId, doc.id, ORIGINAL, "guide.pdf");
  expect(pdf.status).toBe(409);
  expect(pdf.body).toEqual({ detail: CLASS2_DETAIL, code: "extension_mismatch" });
  expect(await snapshotOf(doc)).toEqual(before);
  const res = await putFile(app, doc.stackId, doc.id, ORIGINAL, "guide.md");
  expect(res.status).toBe(200);
  expect(res.body).toEqual({
    documentId: doc.id,
    sourceHash: computeSha256(Buffer.from(ORIGINAL)),
    chunks: 1,
    retiredEdges: [],
    wikiSourceUpdated: false,
    wikiSource: "unchanged",
  });
  expect(await snapshotOf(doc)).toEqual(before);
});
