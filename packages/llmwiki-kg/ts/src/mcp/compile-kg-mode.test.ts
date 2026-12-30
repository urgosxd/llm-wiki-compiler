/**
 * @file packages/llmwiki-kg/ts/src/mcp/compile-kg-mode.test.ts
 * @description `compile_kg`'s `mode` argument contract (S2): the strict handler guards refuse a
 * non-string and an unknown value in the established sentence idioms before any route runs, both
 * branches match the HTTP route for the same mode, absent mode keeps today's behaviour, and mode
 * is never echoed in a response body.
 */
import "../core/extraction-provider-env.js";

import { sql } from "drizzle-orm";
import type { Express } from "express";
import request from "supertest";
import { expect, it } from "vitest";

import { setToolResponse, toolCalls } from "../core/extraction-harness.js";
import {
  compileAnswer,
  compileBody,
  expectStackKgParity,
  mcpCompileDeps,
} from "./compile-kg-test-helpers.js";
import { connectMcpClient, textOf } from "../mcp-harness.js";
import {
  COMPILE_RESPONSE_KEYS,
  compileUrl,
  createStack,
  database,
  skipReason,
  stackSnapshot,
  useDomainPrefix,
} from "../routes/ingest-harness.js";
import { withFixtureTenant } from "../routes/fixture-tenant.js";
import {
  compileKgOk,
  compileKgUrl,
  declareStackOntology,
  ingestStored,
  resetStub,
  useCompileKgSuite,
} from "../routes/ingest/compile-kg-fixtures.js";

useDomainPrefix("mcp-compile-kg-mode");

/** The `it` every case here uses, skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

/** One fixture document's prose and the extraction answer the stub returns for it. */
const BODY = compileBody("runbook", "política anterior", "coordinador");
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

/** One `compile_kg` answer decoded from its single text block. */
interface ToolAnswer {
  readonly isError: boolean;
  readonly text: string;
}

/** Calls `compile_kg` through the real in-memory MCP transport. */
async function compileKg(args: Record<string, unknown>): Promise<ToolAnswer> {
  const mcp = await connectMcpClient(mcpCompileDeps(), "mcp-compile-kg-mode");
  try {
    const result = await mcp.client.callTool({ name: "compile_kg", arguments: args });
    return { isError: result.isError === true, text: textOf(result) };
  } finally {
    await mcp.close();
  }
}

/** Creates a declared Stack with one ingested fixture document. */
async function seededDocument(): Promise<{ stackId: string; documentId: string }> {
  const stackId = await createStack();
  await declareStackOntology(stackId);
  const documentId = await ingestStored(app, stackId, BODY, "doc.txt");
  return { stackId, documentId };
}

/**
 * Forgets the document compile ledger and L2 chunk cache rows of one Stack, so the next request
 * starts from the same state the previous one did — `mode=changed` is stateful at both levels, and
 * a parity pin must compare two requests against one state.
 */
async function clearIncrementalState(stackId: string): Promise<void> {
  await withFixtureTenant(database(), { stackId }, async (tx) => {
    await tx.execute(sql`delete from kg_document_compiles where stack_id = ${stackId}`);
    await tx.execute(sql`delete from chunk_extractions where stack_id = ${stackId}`);
  });
}

test("refuses a non-string mode with the established argument error and writes nothing", async () => {
  const stackId = await createStack();
  const before = await stackSnapshot(stackId);

  for (const mode of [42, true, null] as const) {
    const answer = await compileKg({ stackId, mode });
    expect(answer.isError, String(mode)).toBe(true);
    expect(answer.text, String(mode)).toBe(MODE_TYPE_ERROR);
  }
  expect(await stackSnapshot(stackId)).toEqual(before);
  expect(toolCalls()).toBe(0);
});

test("refuses an unknown mode with the enum idiom on both branches and writes nothing", async () => {
  const { stackId, documentId } = await seededDocument();
  const before = await stackSnapshot(stackId);
  const cases: ReadonlyArray<Record<string, unknown>> = [
    { stackId, mode: "bogus" },
    { stackId, mode: "" },
    { stackId, documentId, mode: "ALL" },
  ];

  for (const args of cases) {
    const answer = await compileKg(args);
    expect(answer.isError, JSON.stringify(args)).toBe(true);
    expect(answer.text, JSON.stringify(args)).toBe(MODE_ENUM_ERROR);
  }
  expect(await stackSnapshot(stackId)).toEqual(before);
  expect(toolCalls()).toBe(0);
});

test("mode on the stack-level branch matches the HTTP route for the same query", async () => {
  const { stackId } = await seededDocument();
  for (const mode of ["all", "changed"] as const) {
    await clearIncrementalState(stackId);
    resetStub();
    setToolResponse([ANSWER]);
    const http = await request(app).post(`${compileKgUrl(stackId)}?mode=${mode}`).expect(200);
    await clearIncrementalState(stackId);
    resetStub();
    setToolResponse([ANSWER]);
    const answer = await compileKg({ stackId, mode });
    expectStackKgParity(answer, http.body);
    expect(JSON.parse(answer.text)).not.toHaveProperty("mode");
  }
});

test("mode on the documentId branch matches the HTTP route for the same query", async () => {
  const { stackId, documentId } = await seededDocument();
  for (const mode of ["all", "changed"] as const) {
    await clearIncrementalState(stackId);
    resetStub();
    setToolResponse([ANSWER]);
    const http = await request(app)
      .post(compileUrl(stackId, documentId, `?mode=${mode}`))
      .expect(200);
    await clearIncrementalState(stackId);
    resetStub();
    setToolResponse([ANSWER]);
    const answer = await compileKg({ stackId, documentId, mode });
    expect(answer.isError, mode).toBe(false);
    const body = JSON.parse(answer.text) as Record<string, unknown>;
    expect(Object.keys(body), mode).toEqual([...COMPILE_RESPONSE_KEYS]);
    expect(body, mode).toEqual(http.body);
    expect(body, mode).not.toHaveProperty("mode");
  }
});

test("preserves absent mode on both branches", async () => {
  const { stackId, documentId } = await seededDocument();
  resetStub();
  setToolResponse([ANSWER]);
  const httpStack = await compileKgOk(app, stackId);
  resetStub();
  setToolResponse([ANSWER]);
  expectStackKgParity(await compileKg({ stackId }), httpStack);

  resetStub();
  setToolResponse([ANSWER]);
  const httpDocument = await request(app).post(compileUrl(stackId, documentId)).expect(200);
  resetStub();
  setToolResponse([ANSWER]);
  const documentAnswer = await compileKg({ stackId, documentId });
  expect(documentAnswer.isError).toBe(false);
  expect(JSON.parse(documentAnswer.text)).toEqual(httpDocument.body);
});

test("accepts mode with dryRun on the document branch without echoing it", async () => {
  const { stackId, documentId } = await seededDocument();
  resetStub();

  const http = await request(app)
    .post(compileUrl(stackId, documentId, "?dry_run=true&mode=changed"))
    .expect(200);
  const answer = await compileKg({ stackId, documentId, dryRun: true, mode: "changed" });

  expect(answer.isError).toBe(false);
  const plan = JSON.parse(answer.text) as Record<string, unknown>;
  expect(plan).toEqual(http.body);
  expect(plan).not.toHaveProperty("mode");
  expect(toolCalls()).toBe(0);
});

test("refuses non-string array/object mode and whitespace strings with the exact sentences", async () => {
  const stackId = await createStack();
  for (const mode of [[], {}]) {
    const a = await compileKg({ stackId, mode });
    expect(a.isError).toBe(true);
    expect(a.text).toBe("Error: 'mode' must be a string.");
  }
  for (const mode of [" all", "ALL", "changed ", ""]) {
    const a = await compileKg({ stackId, mode });
    expect(a.isError).toBe(true);
    expect(a.text).toBe(MODE_ENUM_ERROR);
  }
  expect(toolCalls()).toBe(0);
});
