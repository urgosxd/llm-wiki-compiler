/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-kg-lock.test.ts
 * @description The compile lock contract: `POST /stacks/:stackId/compile-kg` takes the Stack lock
 * plus every live document's lock, the document compile route takes its document lock, a taken
 * lock answers `409 busy` before compiling anything, and every run releases what it took.
 */
import "../../core/extraction-provider-env.js";

import { expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";

import {
  createCompileLock,
  documentCompileLockKey,
  stackCompileLockKey,
} from "../../core/compile-lock.js";
import type { HeldCompileLocks } from "../../core/compile-lock.js";
import { chatResponses, setToolResponse, toolCalls } from "../../core/extraction-harness.js";
import {
  COMPILE_RESPONSE_KEYS,
  TEST_DATABASE_URL,
  compileUrl,
  createStack,
  stackSnapshot,
  useDomainPrefix,
  skipReason,
} from "../ingest-harness.js";
import {
  compileKgOk,
  compileKgUrl,
  declareStackOntology,
  ingestStored,
  markDocument,
  resetStub,
  setIngestedAt,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";

useDomainPrefix("compile-kg-lock");

/** The exact busy body both routes answer with a held lock. */
const BUSY_BODY = { error: { code: "busy", message: "another compile is in progress" } };

/** One document's extraction answer. */
const ANSWER = {
  triplets: [
    {
      subject: { type: "document", name: "runbook" },
      relation: { type: "deja sin efecto" },
      object: { type: "policy", name: "política anterior" },
    },
  ],
  entities: [],
};

/** The other document's answer, over different names. */
const SECOND_ANSWER = {
  triplets: [
    {
      subject: { type: "document", name: "informe" },
      relation: { type: "deja sin efecto" },
      object: { type: "policy", name: "norma anterior" },
    },
  ],
  entities: [],
};

/** The app under test, rebuilt by the shared compile-kg lifecycle before every case. */
/** The `it` every case in this file uses, skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

/** Takes the real advisory locks for these keys, failing the fixture if they were already held. */
async function holdLocks(keys: readonly string[]): Promise<HeldCompileLocks> {
  const held = await createCompileLock(TEST_DATABASE_URL).tryAcquire(keys);
  if (held === undefined) throw new Error("fixture lock was unexpectedly busy");
  return held;
}

/** Asserts a 409 busy refusal left the Stack untouched and called no provider. */
async function expectBusyRefusal(
  response: request.Response,
  stackId: string,
  before: unknown,
): Promise<void> {
  expect(response.status).toBe(409);
  expect(response.body).toEqual(BUSY_BODY);
  expect(await stackSnapshot(stackId)).toEqual(before);
  expect(toolCalls()).toBe(0);
}

/** Asserts the whole-stack compile's busy refusal, then that nothing was read or written. */
async function expectBusyAndUntouched(stackId: string, before: unknown): Promise<void> {
  await expectBusyRefusal(await request(app).post(compileKgUrl(stackId)), stackId, before);
}

  test("answers 409 busy when the Stack lock is held, and runs once it is released", async () => {
    const stackId = await createStack();
    await declareStackOntology(stackId);
    await ingestStored(app, stackId, "El runbook deja sin efecto la política anterior.");
    const before = await stackSnapshot(stackId);
    const held = await holdLocks([stackCompileLockKey(stackId)]);
    try {
      await expectBusyAndUntouched(stackId, before);
    } finally {
      await held.release();
    }

    setToolResponse([ANSWER]);
    const body = await compileKgOk(app, stackId);
    expect(body.totals).toMatchObject({ documents: 1, compiled: 1 });
  });

  test("answers 409 busy when one live document's lock is held and compiles none of the rest", async () => {
    const stackId = await createStack();
    await declareStackOntology(stackId);
    const first = await ingestStored(app, stackId, "El runbook deja sin efecto la política anterior.", "a.txt");
    const second = await ingestStored(app, stackId, "El informe deja sin efecto la norma anterior.", "b.txt");
    await setIngestedAt(stackId, first, "2026-01-01T00:00:01.000000Z");
    await setIngestedAt(stackId, second, "2026-01-01T00:00:02.000000Z");
    setToolResponse([ANSWER, SECOND_ANSWER]);
    const before = await stackSnapshot(stackId);
    const held = await holdLocks([documentCompileLockKey(second)]);
    try {
      await expectBusyAndUntouched(stackId, before);
    } finally {
      await held.release();
    }

    const body = await compileKgOk(app, stackId);
    expect(body.totals).toMatchObject({ documents: 2, compiled: 2 });
  });

  test("answers the same 409 busy body when its document is locked, then compiles normally", async () => {
    const stackId = await createStack();
    await declareStackOntology(stackId);
    const documentId = await ingestStored(app, stackId, "El runbook deja sin efecto la política anterior.");
    const before = await stackSnapshot(stackId);
    const held = await holdLocks([documentCompileLockKey(documentId)]);
    try {
      await expectBusyRefusal(
        await request(app).post(compileUrl(stackId, documentId)),
        stackId,
        before,
      );
    } finally {
      await held.release();
    }

    setToolResponse([ANSWER]);
    const response = await request(app).post(compileUrl(stackId, documentId)).expect(200);
    expect(Object.keys(response.body)).toEqual([...COMPILE_RESPONSE_KEYS]);
    expect(response.body.document_id).toBe(documentId);
  });

  test("releases every lock after a failing document, so the next compile-kg runs", async () => {
    const stackId = await createStack();
    await declareStackOntology(stackId);
    await ingestStored(app, stackId, "El runbook deja sin efecto la política anterior.");
    chatResponses.push(() => ({ choices: [] }), () => ({ choices: [] }), () => ({ choices: [] }));

    const failed = await compileKgOk(app, stackId);
    expect(failed.totals).toMatchObject({ documents: 1, compiled: 0, failed: 1 });

    resetStub();
    setToolResponse([ANSWER]);
    const body = await compileKgOk(app, stackId);
    expect(body.totals).toMatchObject({ documents: 1, compiled: 1, failed: 0 });
  });

  test("runs while superseded and forgotten document locks are held", async () => {
    const stackId = await createStack();
    await declareStackOntology(stackId);
    const live = await ingestStored(app, stackId, "El runbook deja sin efecto la política anterior.", "live.txt");
    const superseded = await ingestStored(app, stackId, "El informe deja sin efecto la norma anterior.", "old.txt");
    const forgotten = await ingestStored(app, stackId, "El manual deja sin efecto la norma vigente.", "gone.txt");
    await markDocument(stackId, superseded, "superseded_at");
    await markDocument(stackId, forgotten, "forgotten_at");
    setToolResponse([ANSWER]);
    const held = await holdLocks([
      documentCompileLockKey(superseded),
      documentCompileLockKey(forgotten),
    ]);
    try {
      const body = await compileKgOk(app, stackId);
      expect(body.documents.map((entry) => entry.documentId)).toEqual([live]);
      expect(body.totals).toMatchObject({ documents: 1, compiled: 1, failed: 0 });
    } finally {
      await held.release();
    }

    for (const documentId of [superseded, forgotten]) {
      const lock = await holdLocks([documentCompileLockKey(documentId)]);
      await lock.release();
    }
  });
