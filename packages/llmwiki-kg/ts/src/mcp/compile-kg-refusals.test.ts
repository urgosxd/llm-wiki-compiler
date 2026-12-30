/**
 * @file packages/llmwiki-kg/ts/src/mcp/compile-kg-refusals.test.ts
 * @description `compile_kg` refusals: argument errors are `isError` results, while the route's
 * `{error:{code,message}}` envelope becomes `{outcome:"refused",reason,message}` with `isError`
 * unset, using the route's own tokens and sentences and leaving the stored world unchanged.
 */
import "../core/extraction-provider-env.js";

import { randomUUID } from "node:crypto";
import type { Express } from "express";
import { expect, it } from "vitest";

import { createCompileLock, stackCompileLockKey } from "../core/compile-lock.js";
import { toolCalls } from "../core/extraction-harness.js";
import { connectMcpClient, textOf } from "../mcp-harness.js";
import type { McpDependencies } from "./handlers.js";
import {
  createStack,
  skipReason,
  stackSnapshot,
  TEST_DATABASE_URL,
  useDomainPrefix,
} from "../routes/ingest-harness.js";
import {
  declareStackOntology,
  deactivateStack,
  ingestStored,
  useCompileKgSuite,
} from "../routes/ingest/compile-kg-fixtures.js";
import { mcpCompileDeps } from "./compile-kg-test-helpers.js";

useDomainPrefix("mcp-compile-kg-refusals");

/** The `it` skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

/** The fixture app, adopted from the shared compile-kg lifecycle. */
let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

/** The production compile lock bound to this process's own database. */
function fixtureLock(): ReturnType<typeof createCompileLock> {
  return createCompileLock(TEST_DATABASE_URL);
}

/** One decoded `compile_kg` answer from a real in-memory MCP session. */
interface Answer {
  readonly isError: boolean;
  readonly text: string;
  readonly payload?: Record<string, unknown>;
}

/** Call `compile_kg` through the protocol and decode its single text block when it is JSON. */
async function callCompileKg(
  deps: McpDependencies,
  args: Record<string, unknown>,
): Promise<Answer> {
  const mcp = await connectMcpClient(deps, "mcp-compile-kg-refusals");
  try {
    const result = await mcp.client.callTool({ name: "compile_kg", arguments: args });
    const text = textOf(result);
    let payload: Record<string, unknown> | undefined;
    try {
      payload = JSON.parse(text) as Record<string, unknown>;
    } catch {
      payload = undefined;
    }
    return { isError: result.isError === true, text, ...(payload === undefined ? {} : { payload }) };
  } finally {
    await mcp.close();
  }
}

/** Sets environment overrides and returns the previous values for restoration. */
function swapEnv(overrides: Record<string, string>): Map<string, string | undefined> {
  const previous = new Map<string, string | undefined>();
  for (const name of Object.keys(overrides)) {
    previous.set(name, process.env[name]);
    const value = overrides[name];
    if (value !== undefined) process.env[name] = value;
  }
  return previous;
}

/** Puts environment variables back, deleting those that were absent. */
function restoreEnv(previous: Map<string, string | undefined>): void {
  for (const name of previous.keys()) {
    const value = previous.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

/** Asserts one refused payload: exact key order, whole object and `isError` unset. */
function expectRefused(answer: Answer, expected: Record<string, unknown>): void {
  expect(answer.isError).toBe(false);
  expect(Object.keys(answer.payload ?? {})).toEqual(["outcome", "reason", "message"]);
  expect(answer.payload).toEqual(expected);
}

/** Runs one argument-error table and asserts each case names its field with `isError`. */
async function expectArgumentErrors(
  cases: ReadonlyArray<readonly [Record<string, unknown>, string]>,
): Promise<void> {
  for (const [args, expected] of cases) {
    const answer = await callCompileKg(mcpCompileDeps(), args);
    expect(answer.isError, JSON.stringify(args)).toBe(true);
    expect(answer.text, JSON.stringify(args)).toBe(expected);
  }
}

/** One Stack with an ingested document, and the stored world snapshot before the call. */
async function seededWorld(): Promise<{
  readonly stackId: string;
  readonly before: Awaited<ReturnType<typeof stackSnapshot>>;
}> {
  const stackId = await createStack();
  await ingestStored(app, stackId, "El runbook cita la política.");
  await declareStackOntology(stackId);
  return { stackId, before: await stackSnapshot(stackId) };
}

test("answers an isError result for a missing, non-string or blank stackId", async () => {
  await expectArgumentErrors([
    [{}, "Error: 'stackId' must be provided."],
    [{ stackId: 42 }, "Error: 'stackId' must be a string."],
    [{ stackId: null }, "Error: 'stackId' must be a string."],
    [{ stackId: "   " }, "Error: 'stackId' must not be blank."],
  ]);
});

test("maps the route's invalid_request envelope to a refused payload", async () => {
  const answer = await callCompileKg(mcpCompileDeps(), { stackId: "not-a-uuid" });
  expectRefused(answer, {
    outcome: "refused",
    reason: "invalid_request",
    message:
      "`stackId` must be a Stack UUID; any other segment names no Stack, so nothing was read.",
  });
});

test("answers an isError result for a bad documentId or dryRun and writes nothing", async () => {
  const stackId = await createStack();
  const documentId = randomUUID();
  const before = await stackSnapshot(stackId);
  await expectArgumentErrors([
    [{ stackId, documentId: 42 }, "Error: 'documentId' must be a string."],
    [{ stackId, documentId: "   " }, "Error: 'documentId' must not be blank."],
    [{ stackId, documentId: "not-a-uuid" }, "Error: 'documentId' must be a UUID."],
    [{ stackId, documentId, dryRun: "true" }, "Error: 'dryRun' must be a boolean."],
  ]);
  expect(await stackSnapshot(stackId)).toEqual(before);
  expect(toolCalls()).toBe(0);
});

test("refuses dryRun true without documentId as invalid_request and writes nothing", async () => {
  const stackId = await createStack();
  const before = await stackSnapshot(stackId);
  const answer = await callCompileKg(mcpCompileDeps(), { stackId, dryRun: true });
  expectRefused(answer, {
    outcome: "refused",
    reason: "invalid_request",
    message:
      "`dryRun` requires `documentId`: the Stack-level compile-kg route has no dry run," +
      " so only the per-document compile route can plan one.",
  });
  expect(await stackSnapshot(stackId)).toEqual(before);
  expect(toolCalls()).toBe(0);
});

test("maps an unknown Stack to unknown_stack with the route's sentence", async () => {
  const stackId = randomUUID();
  const answer = await callCompileKg(mcpCompileDeps(), { stackId });
  expectRefused(answer, {
    outcome: "refused",
    reason: "unknown_stack",
    message: `No Stack '${stackId}' exists.`,
  });
});

test("maps an inactive Stack to stack_inactive and writes nothing", async () => {
  const stackId = await createStack();
  await deactivateStack(stackId);
  const before = await stackSnapshot(stackId);
  const answer = await callCompileKg(mcpCompileDeps(), { stackId });
  expectRefused(answer, {
    outcome: "refused",
    reason: "stack_inactive",
    message: `Stack '${stackId}' exists but is inactive, so it cannot serve this request.`,
  });
  expect(await stackSnapshot(stackId)).toEqual(before);
  expect(toolCalls()).toBe(0);
});

test("maps a held compile lock to busy and writes nothing", async () => {
  const { stackId, before } = await seededWorld();
  const lock = fixtureLock();
  const held = await lock.tryAcquire([stackCompileLockKey(stackId)]);
  if (held === undefined) throw new Error("could not hold the fixture compile lock");
  try {
    const answer = await callCompileKg(mcpCompileDeps(lock), { stackId });
    expectRefused(answer, {
      outcome: "refused",
      reason: "busy",
      message: "another compile is in progress",
    });
    expect(await stackSnapshot(stackId)).toEqual(before);
    expect(toolCalls()).toBe(0);
  } finally {
    await held.release();
  }
});

test("maps an unconfigured extraction provider to provider_unavailable and writes nothing", async () => {
  const { stackId, before } = await seededWorld();
  const saved = swapEnv({ EXTRACTION_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "" });
  try {
    const answer = await callCompileKg(mcpCompileDeps(), { stackId });
    expectRefused(answer, {
      outcome: "refused",
      reason: "provider_unavailable",
      message: "Provider is not configured: ANTHROPIC_API_KEY is empty. Set it and retry.",
    });
    expect(await stackSnapshot(stackId)).toEqual(before);
    expect(toolCalls()).toBe(0);
  } finally {
    restoreEnv(saved);
  }
});
