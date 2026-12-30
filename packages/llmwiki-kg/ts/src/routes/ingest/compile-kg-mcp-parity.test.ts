/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-kg-mcp-parity.test.ts
 * @description `compile_kg` parity with `POST /stacks/:stackId/compile-kg`: the MCP tool answers
 * the HTTP route's 200 `CompileKgResultDto` body unmodified (only `durationMs` is a clock), and a
 * withheld contradiction stays a successful 200 body carrying `status: "failed"`.
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import { expect, it } from "vitest";

import { createCompileLock } from "../../core/compile-lock.js";
import { classified, citaPairNoNodeCandidates } from "../../core/contradiction/contradiction-test-fixtures.js";
import { enableEngineTransport } from "../../core/contradiction/contradiction-transport-fixtures.js";
import { setToolResponse } from "../../core/extraction-harness.js";
import { createTransactionRunner } from "../../db.js";
import type { McpDependencies } from "../../mcp/handlers.js";
import { connectMcpClient, textOf } from "../../mcp-harness.js";
import {
  createStack,
  database,
  skipReason,
  TEST_DATABASE_URL,
  useDomainPrefix,
} from "../ingest-harness.js";
import {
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

/** The second document's answer. */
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

const BODY_A = "El runbook deja sin efecto la política anterior. El coordinador revisa el runbook.";
const BODY_B = "El informe deja sin efecto la norma anterior. El auditor revisa el informe.";

/** MCP dependencies mirroring the fixture app's wiring over the same database. */
function mcpDeps(): McpDependencies {
  return {
    database: database(),
    compile: {
      run: createTransactionRunner(database()),
      decisions: () => undefined,
      compileLocks: createCompileLock(TEST_DATABASE_URL),
    },
  };
}

/** Call `compile_kg` through the real in-memory transport and return its single text block. */
async function callCompileKg(stackId: string): Promise<{ isError: boolean; text: string }> {
  const mcp = await connectMcpClient(mcpDeps(), "compile-kg-mcp-parity");
  try {
    const result = await mcp.client.callTool({ name: "compile_kg", arguments: { stackId } });
    return { isError: result.isError === true, text: textOf(result) };
  } finally {
    await mcp.close();
  }
}

/** A body with every `durationMs` removed, the only field a clock may vary. */
function withoutDurations(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutDurations);
  if (value === null || typeof value !== "object") return value;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([key]) => key !== "durationMs")
    .map(([key, inner]) => [key, withoutDurations(inner)]);
  return Object.fromEntries(entries);
}

/** The grave band, so the engine withholds the compile after its rows land. */
function severeSystemOne(): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(classified("direct_contradiction", 0.9, "severe")), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

it.skipIf(skipReason !== false)(
  "S3: compile_kg answers the HTTP route's 200 CompileKgResultDto body unmodified",
  async () => {
    const stackId = await createStack();
    await declareStackOntology(stackId);
    const first = await ingestStored(app, stackId, BODY_A, "a.txt");
    const second = await ingestStored(app, stackId, BODY_B, "b.txt");
    await setIngestedAt(stackId, first, "2026-01-01T00:00:01.000000Z");
    await setIngestedAt(stackId, second, "2026-01-01T00:00:02.000000Z");
    resetStub();
    setToolResponse([ANSWER_A, ANSWER_B]);
    const httpBody = await compileKgOk(app, stackId);
    resetStub();
    setToolResponse([ANSWER_A, ANSWER_B]);

    const answer = await callCompileKg(stackId);

    expect(answer.isError).toBe(false);
    const mcpBody = JSON.parse(answer.text) as Record<string, unknown>;
    expect(Object.keys(mcpBody)).toEqual(["stackId", "documents", "totals"]);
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
    expect(withoutDurations(mcpBody)).toEqual(withoutDurations(httpBody));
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
