/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-heal-lock-probe.test.ts
 * @description The verifier's two durable lock probes for T4-part-A (S3, S8): both compile routes
 * take their lock BEFORE the read, so a held lock answers `409 busy` without healing anything.
 *
 * ## What each probe fixes
 *
 * 1. `compile-kg` over a legacy document that HAS a matching live corpus row answers `409 busy`
 *    when its document lock is held: the heal never runs and no chunk row lands.
 * 2. The single-document route takes its lock before the read: an unknown document id answers
 *    `404` while its key is free, and `409 busy` once that key is held (documented precedence).
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { expect, it } from "vitest";

import { createCompileLock, documentCompileLockKey } from "../../core/compile-lock.js";
import { toolCalls } from "../../core/extraction-harness.js";
import {
  TEST_DATABASE_URL,
  compileUrl,
  createStack,
  skipReason,
  useDomainPrefix,
} from "../ingest-harness.js";
import {
  chunkRowsOf,
  compileKgUrl,
  legacyHealDocument,
  resetStub,
  seedMatchingSource,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";

useDomainPrefix("compile-heal-lock-probe");

/** The exact busy body both routes answer with a held lock. */
const BUSY_BODY = { error: { code: "busy", message: "another compile is in progress" } };

let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

/** Each case skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

/** Holds one document compile key while the callback runs, then releases it. */
async function withHeldDocumentLock<T>(documentId: string, body: () => Promise<T>): Promise<T> {
  const held = await createCompileLock(TEST_DATABASE_URL).tryAcquire([
    documentCompileLockKey(documentId),
  ]);
  if (held === undefined) throw new Error("fixture lock was unexpectedly busy");
  try {
    return await body();
  } finally {
    await held.release();
  }
}

test("compile-kg: a 409 busy refusal over a legacy document heals and writes nothing", async () => {
  const { stackId, documentId } = await legacyHealDocument(app);
  await seedMatchingSource(stackId, documentId);
  resetStub();

  const response = await withHeldDocumentLock(
    documentId,
    async () => await request(app).post(compileKgUrl(stackId)),
  );

  expect(response.status).toBe(409);
  expect(response.body).toEqual(BUSY_BODY);
  expect(await chunkRowsOf(stackId, documentId)).toEqual([]);
  expect(toolCalls()).toBe(0);
});

test("compile: an unknown document answers 404 unlocked and 409 busy with its lock held", async () => {
  const stackId = await createStack();
  const missing = randomUUID();
  const url = compileUrl(stackId, missing);

  const notFound = await request(app).post(url).expect(404);
  expect(notFound.body).toEqual({
    detail: `Document ${missing} not found in Stack ${stackId}`,
  });

  const locked = await withHeldDocumentLock(missing, async () => await request(app).post(url));

  expect(locked.status).toBe(409);
  expect(locked.body).toEqual(BUSY_BODY);
  expect(await chunkRowsOf(stackId, missing)).toEqual([]);
  expect(toolCalls()).toBe(0);
});
