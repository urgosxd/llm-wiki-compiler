/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-chunk-cache.test.ts
 * @description L2 chunk extraction cache behaviour through the compile routes: a cold changed-mode
 * compile matches a mode-all compile on a representative fixture, a warm rerun costs zero provider
 * calls and leaves the stored snapshot untouched, one edited chunk re-extracts only itself, an
 * unchanged document with synthesis enabled costs zero calls, and an L1 miss with a warm L2 still
 * runs consolidation and records the ledger row.
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import request from "supertest";
import { expect, it } from "vitest";

import {
  chatResponses,
  lastToolPrompt,
  setToolResponse,
  toolCalls,
} from "../../core/extraction-harness.js";
import {
  CACHE_BODY,
  cacheAnswerFor,
  declareCacheOntologyOn,
  deleteLedgerOn,
  normalizedEventsOn,
  normalizedGraphOn,
  queueCacheChunkResponders,
} from "../../core/chunk-extraction-cache-test-fixtures.js";
import {
  compileUrl,
  createStack,
  database,
  skipReason,
  stackFingerprint,
  useDomainPrefix,
} from "../ingest-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  chunkRowsOf,
  compileKgOk,
  ingestStored,
  resetStub,
  rewriteChunkAt,
  seededCacheWorld,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";
import { incrementalRowCounts } from "./compile-test-helpers.js";

useDomainPrefix("compile-chunk-cache");

/** The `it` every case here uses, skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

/** The enforced contract query the per-document route honours (`compile-kg` ignores it). */
const PERSIST_QUERY = "?ontology_contract=persist";

/** The edited chunk body and the fresh answer it earns (kept a superset of the cached chunk 1). */
const EDITED_CHUNK = `${CACHE_BODY} El auditor firma el acta final.`;
const CHANGED_ANSWER = {
  triplets: [
    {
      subject: { type: "documento", name: "informe" },
      relation: { type: "deja sin efecto", polarity: "negative", modality: "prohibited" },
      object: { type: "politica", name: "politica de borrado" },
    },
    {
      subject: { type: "documento", name: "informe" },
      relation: { type: "cita", polarity: "positive", modality: "asserted" },
      object: { type: "politica", name: "politica nueva" },
    },
  ],
  entities: [],
};

/** The fixture app, adopted from the shared compile-kg lifecycle. */
let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

/** Reads the normalized graph projection of one Stack under its tenant binding. */
async function graphOf(stackId: string) {
  return await withFixtureTenant(database(), { stackId }, (tx) => normalizedGraphOn(tx, stackId));
}

/** Reads the normalized semantic graph events of one Stack under its tenant binding. */
async function eventsOf(stackId: string) {
  return await withFixtureTenant(database(), { stackId }, (tx) => normalizedEventsOn(tx, stackId));
}

/** Queue `count` description-synthesis chat answers on the recording double. */
function queueSynthesis(count: number): void {
  for (let index = 0; index < count; index += 1) {
    chatResponses.push(() => ({ choices: [{ message: { content: `desc ${String(index)}` } }] }));
  }
}

/** One document's ledger row count under its Scope. */
async function ledgerCount(stackId: string): Promise<number> {
  return (await incrementalRowCounts(stackId)).ledger;
}

/** One document's cache row count under its Scope. */
async function cacheCount(stackId: string): Promise<number> {
  return (await incrementalRowCounts(stackId)).cache;
}

test("changed-mode cold compile matches mode all on the representative fixture", async () => {
  const allWorld = await seededCacheWorld(app, "cache.txt");
  const changedWorld = await seededCacheWorld(app, "cache.txt");
  resetStub();
  queueCacheChunkResponders(allWorld.chunks);
  await request(app)
    .post(compileUrl(allWorld.stackId, allWorld.documentId, `${PERSIST_QUERY}&mode=all`))
    .expect(200);
  expect(toolCalls()).toBe(allWorld.chunks);
  resetStub();
  queueCacheChunkResponders(changedWorld.chunks);

  const response = await request(app)
    .post(compileUrl(changedWorld.stackId, changedWorld.documentId, `${PERSIST_QUERY}&mode=changed`))
    .expect(200);

  expect(response.body.entities_extracted).toBeGreaterThan(0);
  expect(toolCalls()).toBe(changedWorld.chunks);
  expect(await graphOf(changedWorld.stackId)).toEqual(await graphOf(allWorld.stackId));
  expect(await eventsOf(changedWorld.stackId)).toEqual(await eventsOf(allWorld.stackId));
  const changedGraph = await graphOf(changedWorld.stackId);
  expect(changedGraph.relationships.map((row) => row["ontology_verdict"])).toContain("rejected");
});

test("a warm changed-mode rerun makes zero LLM calls and leaves the snapshot untouched", async () => {
  const world = await seededCacheWorld(app, "cache.txt");
  resetStub();
  queueCacheChunkResponders(world.chunks);
  await compileKgOk(app, world.stackId, "?mode=changed");
  const before = await stackFingerprint(world.stackId);
  resetStub();

  const body = await compileKgOk(app, world.stackId, "?mode=changed");

  const entry = body.documents[0] ?? {};
  expect(entry.status).toBe("skipped");
  expect(entry.reason).toBe("unchanged");
  expect(toolCalls()).toBe(0);
  expect(await stackFingerprint(world.stackId)).toEqual(before);
});

test("one changed chunk extracts only that chunk and matches a fresh mode-all compile", async () => {
  const changedWorld = await seededCacheWorld(app, "cache.txt");
  resetStub();
  queueCacheChunkResponders(changedWorld.chunks);
  await compileKgOk(app, changedWorld.stackId, "?mode=changed");
  await rewriteChunkAt(changedWorld.stackId, changedWorld.documentId, 1, EDITED_CHUNK);
  resetStub();
  queueCacheChunkResponders(1, () => CHANGED_ANSWER);

  const body = await compileKgOk(app, changedWorld.stackId, "?mode=changed");

  expect(body.documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(1);
  expect(lastToolPrompt()).toContain("El auditor firma el acta final.");
  const freshWorld = await seededCacheWorld(app, "cache.txt");
  await rewriteChunkAt(freshWorld.stackId, freshWorld.documentId, 1, EDITED_CHUNK);
  resetStub();
  queueCacheChunkResponders(freshWorld.chunks, (index) =>
    index === 1 ? CHANGED_ANSWER : cacheAnswerFor(index),
  );
  await compileKgOk(app, freshWorld.stackId, "?mode=all");
  const changedGraph = await graphOf(changedWorld.stackId);
  const freshGraph = await graphOf(freshWorld.stackId);
  expect(changedGraph.entities).toEqual(freshGraph.entities);
  expect(changedGraph.relationships).toEqual(freshGraph.relationships);
  expect(changedGraph.sourceDocuments).toEqual(freshGraph.sourceDocuments);
});

test("an unchanged document with synthesis enabled makes zero LLM calls on rerun", async () => {
  const stackId = await createStack({ synthesize: true });
  await withFixtureTenant(database(), { stackId }, (tx) => declareCacheOntologyOn(tx, stackId));
  const documentId = await ingestStored(app, stackId, CACHE_BODY, "synth.txt");
  const chunks = (await chunkRowsOf(stackId, documentId)).length;
  resetStub();
  queueCacheChunkResponders(chunks);
  queueSynthesis(6);
  const first = await request(app)
    .post(compileUrl(stackId, documentId, `${PERSIST_QUERY}&mode=changed`))
    .expect(200);
  expect(first.body.descriptions_synthesized).toBe(true);
  expect(toolCalls()).toBe(chunks + 6);
  const before = await stackFingerprint(stackId);
  resetStub();

  const second = await request(app)
    .post(compileUrl(stackId, documentId, `${PERSIST_QUERY}&mode=changed`))
    .expect(200);

  expect(second.body.descriptions_synthesized).toBe(false);
  expect(toolCalls()).toBe(0);
  expect(await stackFingerprint(stackId)).toEqual(before);
});

test("an L1 miss with every chunk warm still synthesizes descriptions when requested", async () => {
  const stackId = await createStack({ synthesize: true });
  await withFixtureTenant(database(), { stackId }, (tx) => declareCacheOntologyOn(tx, stackId));
  const documentId = await ingestStored(app, stackId, CACHE_BODY, "miss-synth.txt");
  const chunks = (await chunkRowsOf(stackId, documentId)).length;
  resetStub();
  queueCacheChunkResponders(chunks);
  queueSynthesis(6);
  await request(app)
    .post(compileUrl(stackId, documentId, `${PERSIST_QUERY}&mode=changed`))
    .expect(200);
  await withFixtureTenant(database(), { stackId }, (tx) =>
    deleteLedgerOn(tx, stackId, documentId),
  );
  resetStub();
  queueSynthesis(6);

  const second = await request(app)
    .post(compileUrl(stackId, documentId, `${PERSIST_QUERY}&mode=changed`))
    .expect(200);

  expect(second.body.descriptions_synthesized).toBe(true);
  expect(second.body.reused_chunks).toBe(chunks);
  expect(second.body.extracted_chunks).toBe(0);
  expect(toolCalls()).toBe(6);
});

test("an L1 miss with every chunk warm in L2 makes no LLM calls and records the ledger", async () => {
  const stackId = await createStack();
  await withFixtureTenant(database(), { stackId }, (tx) => declareCacheOntologyOn(tx, stackId));
  // The chunk header carries the document title, so two same-body documents share L2 chunk keys
  // only when they also share the title (`document:` line).
  const first = await ingestStored(app, stackId, CACHE_BODY, "cache.txt");
  const second = await ingestStored(app, stackId, CACHE_BODY, "cache.txt");
  const chunks = (await chunkRowsOf(stackId, first)).length;
  resetStub();
  queueCacheChunkResponders(chunks);

  const body = await compileKgOk(app, stackId, "?mode=changed");

  expect(body.documents.map((entry) => entry.status)).toEqual(["compiled", "compiled"]);
  expect(toolCalls()).toBe(chunks);
  expect(await ledgerCount(stackId)).toBe(2);
  expect(await cacheCount(stackId)).toBe(chunks);
  expect(Number(body.documents[1]?.concepts)).toBeGreaterThan(0);
  expect(await chunkRowsOf(stackId, second)).toHaveLength(chunks);
});

test("provider answers used by the cold compile are cached per chunk", async () => {
  const world = await seededCacheWorld(app, "cache.txt");
  resetStub();
  setToolResponse(Array.from({ length: world.chunks }, (_, index) => cacheAnswerFor(index)));

  await compileKgOk(app, world.stackId, "?mode=changed");

  expect(await cacheCount(world.stackId)).toBe(world.chunks);
  expect(await ledgerCount(world.stackId)).toBe(1);
});

