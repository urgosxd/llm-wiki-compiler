/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-kg-route.test.ts
 * @description `POST /stacks/:stackId/compile-kg`: the whole-stack compile phase, one live document
 * at a time, with the per-document shape and totals the contract promises.
 */
import "../../core/extraction-provider-env.js";

import { afterEach, beforeEach, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";

import { chatResponses, setToolResponse, uninstallFetchStub, toolCalls } from "../../core/extraction-harness.js";
import {
  createDocument,
  createStack,
  deleteFixtureRows,
  ingestUrl,
  skipReason,
  stackSnapshot,
  useDomainPrefix,
} from "../ingest-harness.js";
import {
  buildCompileKgApp,
  compileKgUrl,
  declareStackOntology,
  ingestStored,
  markDocument,
  relabelDocument,
  resetStub,
  setIngestedAt,
} from "./compile-kg-fixtures.js";

useDomainPrefix("compile-kg-route");

/** One document's extraction answer: a triplet over the open contract plus a standalone entity. */
const ANSWER_A = {
  triplets: [
    {
      subject: { type: "document", name: "runbook" },
      relation: { type: "deja sin efecto" },
      object: { type: "policy", name: "política anterior" },
    },
  ],
  entities: [{ type: "role", name: "coordinador" }],
};

/** The second document's answer, sharing no name with the first. */
const ANSWER_B = {
  triplets: [
    {
      subject: { type: "document", name: "informe" },
      relation: { type: "deja sin efecto" },
      object: { type: "policy", name: "norma anterior" },
    },
  ],
  entities: [{ type: "role", name: "auditor" }],
};

/** The third document's answer, used by the failure-continuation case. */
const ANSWER_C = {
  triplets: [
    {
      subject: { type: "document", name: "manual" },
      relation: { type: "deja sin efecto" },
      object: { type: "policy", name: "norma vigente" },
    },
  ],
  entities: [{ type: "role", name: "revisor" }],
};

const BODY_A = "El runbook deja sin efecto la política anterior. El coordinador revisa el runbook.";
const BODY_B = "El informe deja sin efecto la norma anterior. El auditor revisa el informe.";
const BODY_C = "El manual deja sin efecto la norma vigente. El revisor revisa el manual.";

/** The entry key order the contract declares, minus the optional error. */
const COMPILED_KEYS = [
  "documentId",
  "filename",
  "status",
  "findingsCreated",
  "edgesRetired",
  "concepts",
  "durationMs",
];

/** The `it` every case in this file uses, skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

let app: Express;

beforeEach(async () => {
  await deleteFixtureRows();
  app = buildCompileKgApp();
  resetStub();
});

afterEach(async () => {
  uninstallFetchStub();
  await deleteFixtureRows();
});

/** Seeds three ingested documents with pinned `ingested_at`, in compile order. */
async function seedThree(stackId: string): Promise<readonly [string, string, string]> {
  const first = await ingestStored(app, stackId, BODY_A, "a.txt");
  const second = await ingestStored(app, stackId, BODY_B, "b.txt");
  const third = await ingestStored(app, stackId, BODY_C, "c.txt");
  await setIngestedAt(stackId, first, "2026-01-01T00:00:01.000000Z");
  await setIngestedAt(stackId, second, "2026-01-01T00:00:02.000000Z");
  await setIngestedAt(stackId, third, "2026-01-01T00:00:03.000000Z");
  return [first, second, third];
}

/** Asserts one compiled document entry carries the full contract shape. */
function expectCompiledEntry(entry: Record<string, unknown>): void {
  expect(Object.keys(entry)).toEqual(COMPILED_KEYS);
  expect(entry.status).toBe("compiled");
  expect(entry.findingsCreated).toBe(0);
  expect(entry.edgesRetired).toBe(0);
  expect(entry.concepts).toBeGreaterThan(0);
  expect(typeof entry.durationMs).toBe("number");
}

/** Asserts the failure entry: its key order, id and extraction outage sentence. */
function expectFailedEntry(
  entry: Record<string, unknown> | undefined,
  documentId: string,
): void {
  expect(entry?.documentId).toBe(documentId);
  expect(Object.keys(entry ?? {})).toEqual([
    "documentId",
    "filename",
    "status",
    "durationMs",
    "error",
  ]);
  expect(String(entry?.error)).toContain("extraction failed for all 1 chunk(s)");
}

  test("compiles every live document sequentially and reports documents and totals", async () => {
    const stackId = await createStack();
    await declareStackOntology(stackId);
    const first = await ingestStored(app, stackId, BODY_A, "a.txt");
    const second = await ingestStored(app, stackId, BODY_B, "b.txt");
    await setIngestedAt(stackId, first, "2026-01-01T00:00:01.000000Z");
    await setIngestedAt(stackId, second, "2026-01-01T00:00:02.000000Z");
    setToolResponse([ANSWER_A, ANSWER_B]);

    const response = await request(app).post(compileKgUrl(stackId)).expect(200);

    expect(Object.keys(response.body)).toEqual(["stackId", "documents", "totals"]);
    expect(response.body.stackId).toBe(stackId);
    const entries = response.body.documents as Array<Record<string, unknown>>;
    expect(entries.map((entry) => entry.documentId)).toEqual([first, second]);
    entries.forEach(expectCompiledEntry);
    expect(response.body.totals).toEqual({
      documents: 2,
      compiled: 2,
      skipped: 0,
      failed: 0,
      findingsCreated: 0,
      durationMs: expect.any(Number),
    });
    expect(toolCalls()).toBe(2);
    const after = await stackSnapshot(stackId);
    expect(after.entities).toBeGreaterThan(0);
    expect(after.relationships).toBeGreaterThan(0);
  });

  test("answers 200 with zero totals and an empty list for a Stack with no documents", async () => {
    const stackId = await createStack();

    const response = await request(app).post(compileKgUrl(stackId)).expect(200);

    expect(response.body).toEqual({
      stackId,
      documents: [],
      totals: {
        documents: 0,
        compiled: 0,
        skipped: 0,
        failed: 0,
        findingsCreated: 0,
        durationMs: expect.any(Number),
      },
    });
    expect(toolCalls()).toBe(0);
  });

  test("marks a document with no stored chunks skipped and compiles the rest", async () => {
    const stackId = await createStack();
    await declareStackOntology(stackId);
    const stored = await ingestStored(app, stackId, BODY_A, "a.txt");
    const empty = await ingestStored(app, stackId, "   \n\t  ", "empty.txt");
    await setIngestedAt(stackId, stored, "2026-01-01T00:00:01.000000Z");
    await setIngestedAt(stackId, empty, "2026-01-01T00:00:02.000000Z");
    setToolResponse([ANSWER_A]);

    const response = await request(app).post(compileKgUrl(stackId)).expect(200);

    const entries = response.body.documents as Array<Record<string, unknown>>;
    expect(entries.map((entry) => entry.status)).toEqual(["compiled", "skipped"]);
    expect(entries[1]?.documentId).toBe(empty);
    expect(Object.keys(entries[1] ?? {})).toEqual([
      "documentId",
      "filename",
      "status",
      "durationMs",
    ]);
    expect(entries[1]?.error).toBeUndefined();
    expect(response.body.totals).toMatchObject({
      documents: 2,
      compiled: 1,
      skipped: 1,
      failed: 0,
      findingsCreated: 0,
    });
    expect(toolCalls()).toBe(1);
  });

  test("excludes superseded and forgotten documents from the run", async () => {
    const stackId = await createStack();
    await declareStackOntology(stackId);
    const live = await ingestStored(app, stackId, BODY_A, "live.txt");
    const superseded = await ingestStored(app, stackId, BODY_B, "old.txt");
    const forgotten = await ingestStored(app, stackId, BODY_C, "gone.txt");
    await setIngestedAt(stackId, live, "2026-01-01T00:00:01.000000Z");
    await setIngestedAt(stackId, superseded, "2026-01-01T00:00:02.000000Z");
    await setIngestedAt(stackId, forgotten, "2026-01-01T00:00:03.000000Z");
    await markDocument(stackId, superseded, "superseded_at");
    await markDocument(stackId, forgotten, "forgotten_at");
    setToolResponse([ANSWER_A]);

    const response = await request(app).post(compileKgUrl(stackId)).expect(200);

    const entries = response.body.documents as Array<Record<string, unknown>>;
    expect(entries.map((entry) => entry.documentId)).toEqual([live]);
    expect(response.body.totals).toMatchObject({ documents: 1, compiled: 1 });
    expect(toolCalls()).toBe(1);
  });

  test("records a failing document and continues with the remaining documents", async () => {
    const stackId = await createStack();
    await declareStackOntology(stackId);
    const [, second] = await seedThree(stackId);
    setToolResponse([ANSWER_A]);
    // One chunk, three transient attempts: the second document's extraction is an outage.
    chatResponses.push(() => ({ choices: [] }), () => ({ choices: [] }), () => ({ choices: [] }));
    setToolResponse([ANSWER_C]);

    const response = await request(app).post(compileKgUrl(stackId)).expect(200);

    const entries = response.body.documents as Array<Record<string, unknown>>;
    expect(entries.map((entry) => entry.status)).toEqual(["compiled", "failed", "compiled"]);
    expectFailedEntry(entries[1], second);
    expect(response.body.totals).toMatchObject({
      documents: 3,
      compiled: 2,
      skipped: 0,
      failed: 1,
      findingsCreated: 0,
    });
    expect(toolCalls()).toBe(5);
    expect((await stackSnapshot(stackId)).entities).toBeGreaterThan(0);
  });

  test("orders documents by ingested_at then id when two rows share one instant", async () => {
    const stackId = await createStack();
    await declareStackOntology(stackId);
    const first = await createDocument(stackId, BODY_A, "first.txt");
    const second = await createDocument(stackId, BODY_B, "second.txt");
    const high = "22222222-2222-4222-8222-222222222222";
    const low = "11111111-1111-4111-8111-111111111111";
    await relabelDocument(stackId, first, high);
    await relabelDocument(stackId, second, low);
    await request(app).post(ingestUrl(stackId, high)).expect(200);
    await request(app).post(ingestUrl(stackId, low)).expect(200);
    resetStub();
    await setIngestedAt(stackId, high, "2026-01-01T00:00:01.000000Z");
    await setIngestedAt(stackId, low, "2026-01-01T00:00:01.000000Z");
    setToolResponse([ANSWER_A, ANSWER_B]);

    const response = await request(app).post(compileKgUrl(stackId)).expect(200);

    const entries = response.body.documents as Array<Record<string, unknown>>;
    expect(entries.map((entry) => entry.documentId)).toEqual([low, high]);
    expect(entries.map((entry) => entry.status)).toEqual(["compiled", "compiled"]);
  });
