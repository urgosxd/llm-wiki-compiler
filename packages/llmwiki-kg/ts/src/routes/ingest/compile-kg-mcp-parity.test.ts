/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-kg-mcp-parity.test.ts
 * @description `compile_kg` parity with `POST /stacks/:stackId/compile-kg`: the MCP tool answers
 * the HTTP route's 200 `CompileKgResultDto` body unmodified (only `durationMs` is a clock), and a
 * withheld contradiction stays a successful 200 body carrying `status: "failed"`.
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import { expect, it } from "vitest";

import { citaPairNoNodeCandidates } from "../../core/contradiction/contradiction-test-fixtures.js";
import { enableEngineTransport } from "../../core/contradiction/contradiction-transport-fixtures.js";
import { setToolResponse } from "../../core/extraction-harness.js";
import {
  compileAnswer,
  compileBody,
  expectStackKgParity,
  mcpCompileDeps,
  severeSystemOne,
} from "../../mcp/compile-kg-test-helpers.js";
import { connectMcpClient, textOf } from "../../mcp-harness.js";
import {
  createStack,
  skipReason,
  useDomainPrefix,
} from "../ingest-harness.js";
import {
  clearIncrementalState,
  compileKgOk,
  declareStackOntology,
  ingestStored,
  resetStub,
  setIngestedAt,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";

useDomainPrefix("compile-kg-mcp-parity");

/** The fixture app, adopted from the shared compile-kg lifecycle. */
let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

/** One document's extraction answer. */
const ANSWER_A = compileAnswer("runbook", "política anterior", "coordinador");

/** The second document's answer. */
const ANSWER_B = compileAnswer("informe", "norma anterior", "auditor");

const BODY_A = compileBody("runbook", "política anterior", "coordinador");
const BODY_B = compileBody("informe", "norma anterior", "auditor");

/** Call `compile_kg` through the real in-memory transport and return its single text block. */
async function callCompileKg(stackId: string): Promise<{ isError: boolean; text: string }> {
  const mcp = await connectMcpClient(mcpCompileDeps(), "compile-kg-mcp-parity");
  try {
    const result = await mcp.client.callTool({ name: "compile_kg", arguments: { stackId } });
    return { isError: result.isError === true, text: textOf(result) };
  } finally {
    await mcp.close();
  }
}

/** Ingests two documents in a pinned order on a declared Stack. */
async function seededTwoDocuments(): Promise<string> {
  const stackId = await createStack();
  await declareStackOntology(stackId);
  const documents = [
    await ingestStored(app, stackId, BODY_A, "a.txt"),
    await ingestStored(app, stackId, BODY_B, "b.txt"),
  ];
  for (const [index, documentId] of documents.entries()) {
    await setIngestedAt(stackId, documentId, `2026-01-01T00:00:0${String(index + 1)}.000000Z`);
  }
  return stackId;
}

it.skipIf(skipReason !== false)(
  "S3: compile_kg answers the HTTP route's 200 CompileKgResultDto body unmodified",
  async () => {
    const stackId = await seededTwoDocuments();
    resetStub();
    setToolResponse([ANSWER_A, ANSWER_B]);
    const httpBody = await compileKgOk(app, stackId);
    await clearIncrementalState(stackId);
    resetStub();
    setToolResponse([ANSWER_A, ANSWER_B]);
    const answer = await callCompileKg(stackId);
    expectStackKgParity(answer, httpBody);
    const mcpBody = JSON.parse(answer.text) as Record<string, unknown>;
    const documents = mcpBody["documents"] as Record<string, unknown>[];
    expect(Object.keys(documents[0] ?? {})).toEqual([
      "documentId",
      "filename",
      "status",
      "findingsCreated",
      "edgesRetired",
      "concepts",
      "durationMs",
    ]);
  },
);

it.skipIf(skipReason !== false)(
  "S3: a withheld contradiction stays a successful CompileKgResultDto with status failed",
  async () => {
    const stackId = await createStack();
    await declareStackOntology(stackId);
    await ingestStored(
      app,
      stackId,
      "El manual cita la política de retención y la política de borrado.",
    );
    resetStub();
    enableEngineTransport(severeSystemOne);
    setToolResponse([citaPairNoNodeCandidates()]);

    const answer = await callCompileKg(stackId);

    expect(answer.isError).toBe(false);
    const body = JSON.parse(answer.text) as { documents: Record<string, unknown>[] };
    expect(body.documents[0]?.["status"]).toBe("failed");
    expect(String(body.documents[0]?.["error"])).toContain("withheld");
  },
);
