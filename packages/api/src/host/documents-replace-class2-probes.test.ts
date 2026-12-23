/**
 * @file packages/api/src/host/documents-replace-class2-probes.test.ts
 * @description Independent verifier probes (T7, S2/S7): a Class II source/text document through the
 * REAL host composition root (`server.ts` injects the real `hasLiveSourceDocument` probe and the
 * real `updateSourceDocumentContent` updater) over a real listener and database.
 */
import { setToolResponse } from "../../../llmwiki-kg/ts/src/core/extraction-harness.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";

import { computeSha256 } from "../../../llmwiki-kg/ts/src/core/files.js";
import { markSourceRetracted, saveSourceDocument } from "../../../wiki/src/dimensions/wiki/source-documents-store.js";
import {
  cleanupRetractionHosts,
  seedDocumentRow,
  startRetractionHost,
  withDatabase,
  type HostWorld,
} from "./retraction-harness.js";

const IDENTITY = "text://docs/guide";
const OLD_BODY = "the original source body\n";
const NEW_BODY = "the replacement body\n\n```ts\nconst fresh = 2;\n```\n";
const OLD_WIKI = "the old wiki body\n";
const NEW_BLOCK = "```ts\nconst fresh = 2;\n```";
const ANSWER = { triplets: [], entities: [{ type: "concept", name: "Delta" }] };
const WIRE_FETCH = globalThis.fetch;
const CLASS2_DETAIL =
  "A source document holds no upload path: only a .md or .markdown replacement can be applied";

useStackEnv("class2-probes");
afterEach(async () => {
  await cleanupRetractionHosts();
  vi.restoreAllMocks();
});

async function bootHost(): Promise<HostWorld> {
  vi.stubEnv("LLMWIKI_EMBEDDINGS", "off");
  vi.stubEnv("LLMWIKI_PROVIDER", "anthropic");
  vi.stubEnv("ANTHROPIC_API_KEY", "offline-key");
  setToolResponse([ANSWER]);
  return await startRetractionHost("class2-probes-");
}

async function seedClass2(
  world: HostWorld,
  opts: { readonly wiki?: string | null; readonly retracted?: boolean; readonly oldHash?: string },
): Promise<string> {
  if (opts.wiki !== null && opts.wiki !== undefined) {
    await withDatabase(async (db) => {
      await saveSourceDocument(db, world.stackId, { title: "Guide", source: IDENTITY, document: opts.wiki as string });
      if (opts.retracted === true) await markSourceRetracted(db, world.stackId, IDENTITY);
    });
  }
  return await seedDocumentRow(IDENTITY, opts.oldHash ?? computeSha256(Buffer.from(OLD_BODY)));
}

async function put(
  world: HostWorld,
  documentId: string,
  filename: string,
  body: string | null = NEW_BODY,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const form = new FormData();
  if (body !== null) form.append("file", new Blob([body], { type: "text/markdown" }), filename);
  const res = await WIRE_FETCH(`${world.origin}/stacks/${world.stackId}/documents/${documentId}`, {
    method: "PUT",
    body: form,
  });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    parsed = { raw: text };
  }
  return { status: res.status, body: parsed };
}

async function exists(storagePath: string): Promise<boolean> {
  try {
    await access(resolve(process.cwd(), storagePath));
    return true;
  } catch {
    return false;
  }
}

async function worldState(stackId: string, documentId: string): Promise<Record<string, unknown>> {
  return await withDatabase(async (db) => {
    const detail = await db.execute<Record<string, unknown>>(sql`
      select row_to_json(d)::text as doc from stack_documents d
      where stack_id = ${stackId} and id = ${documentId}::uuid
    `);
    const chunks = await db.execute<Record<string, unknown>>(sql`
      select chunk_index, content, content_hash from document_chunks
      where stack_id = ${stackId} and document_id = ${documentId}::uuid order by chunk_index
    `);
    const wiki = await db.execute<Record<string, unknown>>(sql`
      select source_identity, content, content_hash, size_bytes, changed_at::text as changed_at,
             retracted_at::text as retracted_at, fenced_blocks_captured_at::text as captured_at
      from wiki.source_documents where stack_id = ${stackId} order by source_identity
    `);
    const blocks = await db.execute<Record<string, unknown>>(sql`
      select source_identity, block, kind, lang, occurrence from wiki.fenced_blocks
      where stack_id = ${stackId} order by occurrence
    `);
    const events = await db.execute<Record<string, unknown>>(sql`
      select seq, event_type, payload from public.graph_events where stack_id = ${stackId} order by seq
    `);
    return {
      doc: detail[0]?.["doc"],
      chunks: chunks.map((r) => ({ ...r })),
      wiki: wiki.map((r) => ({ ...r })),
      blocks: blocks.map((r) => ({ ...r })),
      events: events.map((r) => ({ ...r })),
    };
  });
}

async function wikiContent(stackId: string): Promise<string | undefined> {
  return await withDatabase(async (db) => {
    const rows = await db.execute<{ content: string }>(sql`
      select content from wiki.source_documents
      where stack_id = ${stackId} and source_identity = ${IDENTITY}
    `);
    return rows[0]?.content;
  });
}

/** One seeded Class II document, its pre-state and one answered PUT. */
interface Class2Put {
  readonly id: string;
  readonly before: Record<string, unknown>;
  readonly res: { readonly status: number; readonly body: Record<string, unknown> };
}

/** Seeds one Class II document, snapshots it and sends one PUT through the wire. */
async function putClass2(
  world: HostWorld,
  seed: { readonly wiki?: string | null; readonly retracted?: boolean },
  body: string = NEW_BODY,
  filename = "guide.md",
): Promise<Class2Put> {
  const id = await seedClass2(world, seed);
  const before = await worldState(world.stackId, id);
  const res = await put(world, id, filename, body);
  return { id, before, res };
}

/** Asserts the exact `source_not_updatable` refusal and that the stored world is unchanged. */
async function expectNotUpdatable(world: HostWorld, outcome: Class2Put): Promise<void> {
  expect(outcome.res.status).toBe(409);
  expect(outcome.res.body).toEqual({
    detail: `Source document ${outcome.id} has no live wiki corpus row: the replacement bytes have nowhere to be persisted`,
    code: "source_not_updatable",
  });
  expect(await worldState(world.stackId, outcome.id)).toEqual(outcome.before);
}

it("accepts .md against a live wiki row, persists content, writes no file, keeps storage_path", async () => {
  const world = await bootHost();
  const id = await seedClass2(world, { wiki: OLD_WIKI });
  const res = await put(world, id, "guide.md");
  expect(res.status).toBe(200);
  expect(res.body).toEqual({
    documentId: id,
    sourceHash: computeSha256(Buffer.from(NEW_BODY)),
    chunks: 1,
    retiredEdges: [],
    wikiSourceUpdated: true,
    wikiSource: "updated",
  });
  expect(await wikiContent(world.stackId)).toBe(NEW_BODY);
  expect(await exists(IDENTITY)).toBe(false);
  const after = await worldState(world.stackId, id);
  expect(JSON.parse(after["doc"] as string)).toMatchObject({
    storage_path: IDENTITY,
    filename: "guide",
    source_hash: computeSha256(Buffer.from(NEW_BODY)),
  });
  expect(after["blocks"]).toMatchObject([{ source_identity: IDENTITY, block: NEW_BLOCK, lang: "ts" }]);
}, 120_000);

it("accepts .MD (lowercase normalisation)", async () => {
  const world = await bootHost();
  const id = await seedClass2(world, { wiki: OLD_WIKI });
  const res = await put(world, id, "guide.MD");
  expect(res.status).toBe(200);
  expect(res.body["wikiSource"]).toBe("updated");
}, 120_000);

it("refuses .pdf with the Class II detail and changes nothing", async () => {
  const world = await bootHost();
  const outcome = await putClass2(world, { wiki: OLD_WIKI }, NEW_BODY, "guide.pdf");
  expect(outcome.res.status).toBe(409);
  expect(outcome.res.body).toEqual({ detail: CLASS2_DETAIL, code: "extension_mismatch" });
  expect(await worldState(world.stackId, outcome.id)).toEqual(outcome.before);
  expect(await exists(IDENTITY)).toBe(false);
}, 120_000);

it("refuses source_not_updatable when no live wiki row exists, unchanged", async () => {
  const world = await bootHost();
  const outcome = await putClass2(world, { wiki: null });
  await expectNotUpdatable(world, outcome);
  expect(await exists(IDENTITY)).toBe(false);
}, 120_000);

it("refuses source_not_updatable for a retracted wiki row, unchanged", async () => {
  const world = await bootHost();
  await expectNotUpdatable(world, await putClass2(world, { wiki: OLD_WIKI, retracted: true }));
}, 120_000);

it("same-hash no-op answers 200 unchanged without consulting the probe", async () => {
  const world = await bootHost();
  const outcome = await putClass2(world, { wiki: null }, OLD_BODY);
  expect(outcome.res.status).toBe(200);
  expect(outcome.res.body).toEqual({
    documentId: outcome.id,
    sourceHash: computeSha256(Buffer.from(OLD_BODY)),
    chunks: 0,
    retiredEdges: [],
    wikiSourceUpdated: false,
    wikiSource: "unchanged",
  });
  expect(await worldState(world.stackId, outcome.id)).toEqual(outcome.before);
}, 120_000);

it("hash_conflict precedes the probe refusal", async () => {
  const world = await bootHost();
  const id = await seedClass2(world, { wiki: null });
  const sibling = randomUUID();
  await withDatabase(async (db) => {
    await db.execute(sql`
      insert into stack_documents (id, stack_id, filename, storage_path, size_bytes, source_hash)
      values (${sibling}::uuid, ${world.stackId}, 'Other', 'uploads/other', 3, ${computeSha256(Buffer.from(NEW_BODY))})
    `);
  });
  const res = await put(world, id, "guide.md");
  expect(res.status).toBe(409);
  expect(res.body).toEqual({
    detail: `Replacement content already belongs to document ${sibling}`,
    code: "hash_conflict",
    existingDocumentId: sibling,
  });
}, 120_000);
