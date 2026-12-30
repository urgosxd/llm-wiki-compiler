/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-kg-mcp-document-parity.test.ts
 * @description `compile_kg` per-document parity with `POST /stacks/:stackId/documents/:doc_id/compile`:
 * `documentId` answers the route's 200 `CompileResultDto` body unmodified, `dryRun: true` answers the
 * route's `CompilePlan` and writes nothing, and the per-document refusals map onto the refused payload
 * (with `documentId` and a whole `pending`) or onto `errorResult` carrying the HTTP sentence verbatim.
 */
import "../../core/extraction-provider-env.js";

import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Express } from "express";
import request from "supertest";
import { expect, it } from "vitest";

import {
  KG_EXTRACTION_REQUEST_CAP_DEFAULT,
  KG_EXTRACTION_REQUEST_CAP_ENV_VAR,
} from "@repo/foundation/extraction-request-cap";

import { createCompileLock, documentCompileLockKey } from "../../core/compile-lock.js";
import type { CompileLock } from "../../core/compile-lock.js";
import {
  citaPairNoNodeCandidates,
  FIXTURE_BODY,
} from "../../core/contradiction/contradiction-test-fixtures.js";
import { enableEngineTransport } from "../../core/contradiction/contradiction-transport-fixtures.js";
import { setToolResponse, toolCalls } from "../../core/extraction-harness.js";
import {
  compileAnswer,
  compileBody,
  compileLongBody,
  expectStackKgParity,
  mcpCompileDeps,
  severeSystemOne,
} from "../../mcp/compile-kg-test-helpers.js";
import { connectMcpClient, textOf } from "../../mcp-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  COMPILE_RESPONSE_KEYS,
  compileUrl,
  createDocument,
  createStack,
  database,
  skipReason,
  stackFingerprint,
  TEST_DATABASE_URL,
  useDomainPrefix,
} from "../ingest-harness.js";
import {
  compileKgOk,
  declareStackOntology,
  ingestStored,
  resetStub,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";
import { noStoredChunksDetail } from "./compile.js";

useDomainPrefix("compile-kg-mcp-document-parity");

/** The `it` skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

/** The fixture app, adopted from the shared compile-kg lifecycle. */
let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

/** One document's extraction answer and the prose it compiles over. */
const ANSWER = compileAnswer("runbook", "política anterior", "coordinador");
const BODY = compileBody("runbook", "política anterior", "coordinador");

/** A body long enough that the host chunker yields more than one row. */
const LONG_BODY = compileLongBody();

/** The `CompilePlan` keys, in the order `CompilePlan` declares them. */
const PLAN_KEYS = [
  "dry_run",
  "planned_chunks",
  "planned_chat_requests",
  "cap",
  "would_refuse",
  "reused_chunks",
];

/** One block row, as the table holds it. */
type BlockRow = {
  readonly block_id: string;
  readonly finding_id: string;
};

/** One compile answer as the tool returned it. */
interface ToolAnswer {
  readonly isError: boolean;
  readonly text: string;
}

/** Call `compile_kg` over the real in-memory transport and return its single text block. */
async function compileKg(
  args: Record<string, unknown>,
  lock?: CompileLock,
): Promise<ToolAnswer> {
  const mcp = await connectMcpClient(mcpCompileDeps(lock), "compile-kg-document-parity");
  try {
    const result = await mcp.client.callTool({ name: "compile_kg", arguments: args });
    return { isError: result.isError === true, text: textOf(result) };
  } finally {
    await mcp.close();
  }
}

/** One Stack's open contradiction blocks, in `block_id` order. */
async function storedBlocks(stackId: string): Promise<readonly BlockRow[]> {
  return await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute<BlockRow>(sql`
      select block_id, finding_id from kg_contradiction_blocks
      where stack_id = ${stackId} order by block_id
    `),
  );
}

/** Creates a declared Stack and ingests one fixture document through the HTTP route. */
async function seededDocument(
  body = BODY,
  filename = "doc.txt",
): Promise<{ readonly stackId: string; readonly documentId: string }> {
  const stackId = await createStack();
  await declareStackOntology(stackId);
  const documentId = await ingestStored(app, stackId, body, filename);
  return { stackId, documentId };
}

/** Compiles one seeded document over HTTP then over MCP, arming the same answer for each. */
async function httpThenMcp(
  stackId: string,
  documentId: string,
  args: Record<string, unknown>,
  query = "",
): Promise<{ readonly http: unknown; readonly answer: ToolAnswer }> {
  setToolResponse([ANSWER]);
  const http = await request(app).post(compileUrl(stackId, documentId, query)).expect(200);
  resetStub();
  setToolResponse([ANSWER]);
  const answer = await compileKg({ stackId, ...args });
  return { http: http.body, answer };
}

/** Asserts a tokenless refusal result: `isError` true and the exact text. */
function expectErrorText(answer: ToolAnswer, text: string): void {
  expect(answer.isError).toBe(true);
  expect(answer.text).toBe(text);
}

/** Asserts the MCP answer is the HTTP `CompileResultDto`, whole-object and key order. */
function expectCompileResult(answer: ToolAnswer, http: unknown): void {
  expect(answer.isError).toBe(false);
  const body = JSON.parse(answer.text) as Record<string, unknown>;
  expect(Object.keys(body)).toEqual([...COMPILE_RESPONSE_KEYS]);
  expect(body).toEqual(http);
}

/** Asserts the MCP answer is the HTTP `CompilePlan`, exact key order, and returns it. */
function expectCompilePlan(answer: ToolAnswer, http: unknown): Record<string, unknown> {
  expect(answer.isError).toBe(false);
  const plan = JSON.parse(answer.text) as Record<string, unknown>;
  expect(Object.keys(plan)).toEqual(PLAN_KEYS);
  expect(plan).toEqual(http);
  return plan;
}

/** Asserts one refused payload: exact key order, whole object and `isError` false. */
function expectDocumentRefused(
  answer: ToolAnswer,
  keys: readonly string[],
  expected: Record<string, unknown>,
): void {
  expect(answer.isError).toBe(false);
  const payload = JSON.parse(answer.text) as Record<string, unknown>;
  expect(Object.keys(payload)).toEqual(keys);
  expect(payload).toEqual(expected);
}

/** Compiles one document and asserts a tokenless refusal leaves the stored world untouched. */
async function expectTokenlessRefusal(
  stackId: string,
  documentId: string,
  sentence: string,
): Promise<void> {
  const before = await stackFingerprint(stackId);
  const answer = await compileKg({ stackId, documentId });
  expectErrorText(answer, `Error: ${sentence}`);
  expect(await stackFingerprint(stackId)).toEqual(before);
  expect(toolCalls()).toBe(0);
}

/** The exact refused payload a withheld per-document compile answers. */
function expectedWithheld(
  stackId: string,
  documentId: string,
  block: BlockRow,
): Record<string, unknown> {
  return {
    outcome: "refused",
    documentId,
    reason: "compile_withheld_by_contradiction",
    message:
      `The compile was WRITTEN, not rolled back: this run persisted 1 grave (HIGH) contradiction` +
      ` finding in Stack ${stackId}, together with the graph rows they judge, and those rows are` +
      ` stored. The run is withheld: each open block below waits for a human to justify or reject` +
      ` it, until then this Stack is not cleared as consistent, and no entity and no relationship` +
      ` was changed by the judgement.`,
    pending: {
      tokens: [block.block_id],
      findingIds: [block.finding_id],
      nextStep:
        `Answer each token with resolve_contradiction_block (MCP) or` +
        ` POST /stacks/${stackId}/contradiction-blocks/:token/resolve (HTTP): justified records` +
        ` that both claims stand, rejected records that the pair is a real conflict. Nothing is` +
        ` re-ingested.`,
    },
  };
}

test("S3: compile_kg with documentId equals the HTTP per-document compile 200 body", async () => {
  const { stackId, documentId } = await seededDocument();
  const { http, answer } = await httpThenMcp(stackId, documentId, { documentId });
  expectCompileResult(answer, http);
});

test("S3: dryRun true with documentId equals the HTTP dry_run plan and writes nothing", async () => {
  const { stackId, documentId } = await seededDocument();
  const before = await stackFingerprint(stackId);
  const { http, answer } = await httpThenMcp(
    stackId,
    documentId,
    { documentId, dryRun: true },
    "?dry_run=true",
  );
  const plan = expectCompilePlan(answer, http);
  expect(plan).toEqual({
    dry_run: true,
    planned_chunks: before.chunks,
    planned_chat_requests: before.chunks,
    cap: KG_EXTRACTION_REQUEST_CAP_DEFAULT,
    would_refuse: false,
    reused_chunks: 0,
  });
  expect(toolCalls()).toBe(0);
  expect(await stackFingerprint(stackId)).toEqual(before);
});

test("S7: a withheld contradiction answers a refused payload keeping pending whole", async () => {
  const { stackId, documentId } = await seededDocument(FIXTURE_BODY, "contradiction.txt");
  enableEngineTransport(severeSystemOne);
  setToolResponse([citaPairNoNodeCandidates()]);
  const answer = await compileKg({ stackId, documentId });
  const [block] = await storedBlocks(stackId);
  if (block === undefined) throw new Error("expected one open contradiction block");
  expectDocumentRefused(
    answer,
    ["outcome", "documentId", "reason", "message", "pending"],
    expectedWithheld(stackId, documentId, block),
  );
});

test("S7: a held document lock answers busy refused payload carrying documentId", async () => {
  const { stackId, documentId } = await seededDocument();
  const lock = createCompileLock(TEST_DATABASE_URL);
  const held = await lock.tryAcquire([documentCompileLockKey(documentId)]);
  if (held === undefined) throw new Error("could not hold the fixture compile lock");
  try {
    const before = await stackFingerprint(stackId);
    const answer = await compileKg({ stackId, documentId }, lock);
    expectDocumentRefused(answer, ["outcome", "documentId", "reason", "message"], {
      outcome: "refused",
      documentId,
      reason: "busy",
      message: "another compile is in progress",
    });
    expect(await stackFingerprint(stackId)).toEqual(before);
    expect(toolCalls()).toBe(0);
  } finally {
    await held.release();
  }
});

test("S7: an unknown document answers an error result carrying the route's 404 detail", async () => {
  const stackId = await createStack();
  const documentId = randomUUID();
  await expectTokenlessRefusal(
    stackId,
    documentId,
    `Document ${documentId} not found in Stack ${stackId}`,
  );
});

test("S7: a document with no stored chunks answers an error result carrying the 409 detail", async () => {
  const stackId = await createStack();
  const documentId = await createDocument(stackId, BODY);
  await expectTokenlessRefusal(stackId, documentId, noStoredChunksDetail(stackId, documentId));
});

test("S7: an over-cap document answers an error result carrying the route's 413 sentence", async () => {
  const { stackId, documentId } = await seededDocument(LONG_BODY, "long.txt");
  const before = await stackFingerprint(stackId);
  expect(before.chunks).toBeGreaterThan(1);
  process.env[KG_EXTRACTION_REQUEST_CAP_ENV_VAR] = String(before.chunks - 1);
  try {
    const http = await request(app).post(compileUrl(stackId, documentId)).expect(413);
    const answer = await compileKg({ stackId, documentId });
    expectErrorText(answer, `Error: ${String(http.body.detail)}`);
    expect(await stackFingerprint(stackId)).toEqual(before);
    expect(toolCalls()).toBe(0);
  } finally {
    delete process.env[KG_EXTRACTION_REQUEST_CAP_ENV_VAR];
  }
});

test("S7: a malformed stackId on the document branch maps the 422 body to an error result", async () => {
  const documentId = randomUUID();
  const http = await request(app).post(compileUrl("not-a-uuid", documentId)).expect(422);
  const answer = await compileKg({ stackId: "not-a-uuid", documentId });
  expectErrorText(answer, `Error: ${JSON.stringify(http.body)}`);
});

test("S7: dryRun false without documentId behaves as the stack-level compile", async () => {
  const stackId = await createStack();
  await declareStackOntology(stackId);
  await ingestStored(app, stackId, BODY, "doc.txt");
  setToolResponse([ANSWER]);
  const httpBody = await compileKgOk(app, stackId);
  resetStub();
  setToolResponse([ANSWER]);
  const answer = await compileKg({ stackId, dryRun: false });
  expectStackKgParity(answer, httpBody);
});

test("S7: dryRun false with documentId equals the HTTP per-document real compile body", async () => {
  const { stackId, documentId } = await seededDocument();
  const { http, answer } = await httpThenMcp(stackId, documentId, { documentId, dryRun: false });
  expectCompileResult(answer, http);
});

test("S7: an uppercase canonical documentId plans the same CompilePlan as HTTP", async () => {
  const { stackId, documentId } = await seededDocument();
  const upper = documentId.toUpperCase();
  expect(upper).not.toBe(documentId);
  const { http, answer } = await httpThenMcp(
    stackId,
    upper,
    { documentId: upper, dryRun: true },
    "?dry_run=true",
  );
  expectCompilePlan(answer, http);
  expect(toolCalls()).toBe(0);
});

test("S7: documentId is validated before dryRun and dryRun must be a boolean", async () => {
  const stackId = await createStack();
  const documentId = randomUUID();
  const before = await stackFingerprint(stackId);
  const cases: ReadonlyArray<readonly [Record<string, unknown>, string]> = [
    [{ stackId, documentId: "not-a-uuid", dryRun: "yes" }, "Error: 'documentId' must be a UUID."],
    [{ stackId, documentId: 42, dryRun: 1 }, "Error: 'documentId' must be a string."],
    [{ stackId, documentId, dryRun: "false" }, "Error: 'dryRun' must be a boolean."],
    [{ stackId, documentId, dryRun: 1 }, "Error: 'dryRun' must be a boolean."],
    [{ stackId, documentId, dryRun: null }, "Error: 'dryRun' must be a boolean."],
  ];
  for (const [args, expected] of cases) {
    const answer = await compileKg(args);
    expectErrorText(answer, expected);
  }
  expect(await stackFingerprint(stackId)).toEqual(before);
  expect(toolCalls()).toBe(0);
});
