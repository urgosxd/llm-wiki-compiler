/**
 * @file packages/llmwiki-kg/ts/src/mcp/compile-kg-mode.test.ts
 * @description `compile_kg`'s `mode` argument contract (S2): the strict handler guards refuse a
 * non-string and an unknown value in the established sentence idioms before any route runs, both
 * branches match the HTTP route for the same mode, absent mode defaults to `changed` (a warm
 * unchanged document answers zero extraction calls), and mode is never echoed in a response body.
 */
import "../core/extraction-provider-env.js";

import type { Express } from "express";
import request from "supertest";
import { expect, it } from "vitest";

import { setToolResponse, toolCalls } from "../core/extraction-harness.js";
import {
  callCompileKg,
  compileAnswer,
  expectStackKgParity,
} from "./compile-kg-test-helpers.js";
import type { ToolAnswer } from "./compile-kg-test-helpers.js";
import {
  COMPILE_RESPONSE_KEYS,
  compileUrl,
  createStack,
  skipReason,
  stackSnapshot,
  useDomainPrefix,
} from "../routes/ingest-harness.js";
import {
  chunkRowsOf,
  clearIncrementalState,
  compileKgOk,
  compileKgUrl,
  resetStub,
  seededCompileDocument,
  useCompileKgSuite,
} from "../routes/ingest/compile-kg-fixtures.js";

useDomainPrefix("mcp-compile-kg-mode");

/** The `it` every case here uses, skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

/** The extraction answer the stub returns for the fixture document. */
const ANSWER = compileAnswer("runbook", "política anterior", "coordinador");

/** The argument refusal for a present-but-non-string mode. */
const MODE_TYPE_ERROR = "Error: 'mode' must be a string.";

/** The argument refusal for a string outside the compile-mode set. */
const MODE_ENUM_ERROR = "Error: 'mode' must be one of all, changed.";

/** The fixture app, adopted from the shared compile-kg lifecycle. */
let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

/** Clears both incremental caches, re-arms the answer and runs the HTTP compile request. */
async function httpCompileWithFreshState(
  stackId: string,
  query: string,
  documentId?: string,
): Promise<request.Response> {
  await clearIncrementalState(stackId);
  resetStub();
  setToolResponse([ANSWER]);
  return documentId === undefined
    ? await request(app).post(`${compileKgUrl(stackId)}${query}`).expect(200)
    : await request(app).post(compileUrl(stackId, documentId, query)).expect(200);
}

/** Clears both incremental caches, re-arms the answer and calls `compile_kg`. */
async function mcpCompileWithFreshState(
  stackId: string,
  args: Record<string, unknown>,
): Promise<ToolAnswer> {
  await clearIncrementalState(stackId);
  return await mcpWithAnswer({ stackId, ...args });
}

/** Re-arms the answer and calls `compile_kg`, without touching stored incremental state. */
async function mcpWithAnswer(args: Record<string, unknown>): Promise<ToolAnswer> {
  resetStub();
  setToolResponse([ANSWER]);
  return await callCompileKg(args);
}

test("refuses a non-string mode with the established argument error and writes nothing", async () => {
  const stackId = await createStack();
  const before = await stackSnapshot(stackId);

  for (const mode of [42, true, null] as const) {
    const answer = await callCompileKg({ stackId, mode });
    expect(answer.isError, String(mode)).toBe(true);
    expect(answer.text, String(mode)).toBe(MODE_TYPE_ERROR);
  }
  expect(await stackSnapshot(stackId)).toEqual(before);
  expect(toolCalls()).toBe(0);
});

test("refuses an unknown mode with the enum idiom on both branches and writes nothing", async () => {
  const { stackId, documentId } = await seededCompileDocument(app);
  const before = await stackSnapshot(stackId);
  const cases: ReadonlyArray<Record<string, unknown>> = [
    { stackId, mode: "bogus" },
    { stackId, mode: "" },
    { stackId, documentId, mode: "ALL" },
  ];

  for (const args of cases) {
    const answer = await callCompileKg(args);
    expect(answer.isError, JSON.stringify(args)).toBe(true);
    expect(answer.text, JSON.stringify(args)).toBe(MODE_ENUM_ERROR);
  }
  expect(await stackSnapshot(stackId)).toEqual(before);
  expect(toolCalls()).toBe(0);
});

test("mode on the stack-level branch matches the HTTP route for the same query", async () => {
  const { stackId } = await seededCompileDocument(app);
  for (const mode of ["all", "changed"] as const) {
    const http = await httpCompileWithFreshState(stackId, `?mode=${mode}`);
    const answer = await mcpCompileWithFreshState(stackId, { mode });
    expectStackKgParity(answer, http.body);
    expect(JSON.parse(answer.text)).not.toHaveProperty("mode");
  }
});

test("mode on the documentId branch matches the HTTP route for the same query", async () => {
  const { stackId, documentId } = await seededCompileDocument(app);
  for (const mode of ["all", "changed"] as const) {
    const http = await httpCompileWithFreshState(stackId, `?mode=${mode}`, documentId);
    const answer = await mcpCompileWithFreshState(stackId, { documentId, mode });
    expect(answer.isError, mode).toBe(false);
    const body = JSON.parse(answer.text) as Record<string, unknown>;
    expect(Object.keys(body), mode).toEqual([...COMPILE_RESPONSE_KEYS]);
    expect(body, mode).toEqual(http.body);
    expect(body, mode).not.toHaveProperty("mode");
  }
});

test("absent mode defaults to changed on the stack-level branch", async () => {
  const { stackId } = await seededCompileDocument(app);
  setToolResponse([ANSWER]);
  await compileKgOk(app, stackId);
  resetStub();

  const httpStack = await compileKgOk(app, stackId);
  expect(httpStack.documents.map((entry) => [entry["status"], entry["reason"]])).toEqual([
    ["skipped", "unchanged"],
  ]);
  expect(toolCalls()).toBe(0);
  expectStackKgParity(await mcpWithAnswer({ stackId }), httpStack);
  expect(toolCalls()).toBe(0);
});

test("absent mode defaults to changed on the documentId branch", async () => {
  const { stackId, documentId } = await seededCompileDocument(app);
  const chunks = (await chunkRowsOf(stackId, documentId)).length;
  setToolResponse(Array.from({ length: chunks }, () => ANSWER));
  await request(app).post(compileUrl(stackId, documentId)).expect(200);
  resetStub();

  const httpDocument = await request(app).post(compileUrl(stackId, documentId)).expect(200);
  expect(httpDocument.body).toMatchObject({
    extracted_chunks: 0,
    reused_chunks: chunks,
    entities_extracted: 0,
  });
  expect(toolCalls()).toBe(0);
  const documentAnswer = await mcpWithAnswer({ stackId, documentId });
  expect(documentAnswer.isError).toBe(false);
  expect(JSON.parse(documentAnswer.text)).toEqual(httpDocument.body);
  expect(toolCalls()).toBe(0);
});

test("accepts mode with dryRun on the document branch without echoing it", async () => {
  const { stackId, documentId } = await seededCompileDocument(app);
  resetStub();

  const http = await request(app)
    .post(compileUrl(stackId, documentId, "?dry_run=true&mode=changed"))
    .expect(200);
  const answer = await callCompileKg({ stackId, documentId, dryRun: true, mode: "changed" });

  expect(answer.isError).toBe(false);
  const plan = JSON.parse(answer.text) as Record<string, unknown>;
  expect(plan).toEqual(http.body);
  expect(plan).not.toHaveProperty("mode");
  expect(toolCalls()).toBe(0);
});

test("refuses non-string array/object mode and whitespace strings with the exact sentences", async () => {
  const stackId = await createStack();
  for (const mode of [[], {}]) {
    const a = await callCompileKg({ stackId, mode });
    expect(a.isError).toBe(true);
    expect(a.text).toBe("Error: 'mode' must be a string.");
  }
  for (const mode of [" all", "ALL", "changed ", ""]) {
    const a = await callCompileKg({ stackId, mode });
    expect(a.isError).toBe(true);
    expect(a.text).toBe(MODE_ENUM_ERROR);
  }
  expect(toolCalls()).toBe(0);
});
