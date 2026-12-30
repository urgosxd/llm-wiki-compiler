/**
 * @file packages/llmwiki-kg/ts/src/mcp/compile-kg-probes.test.ts
 * @description Independent T2 probes for `compile_kg` (S2, S3, S4): the empty-Stack boundary
 * answers the HTTP route's zero-total `CompileKgResultDto` unchanged with `isError` unset, an
 * empty-string `stackId` is an `isError` argument refusal, and a refused payload keeps `isError`
 * unset over the real in-memory transport.
 */
import "../core/extraction-provider-env.js";

import type { Express } from "express";
import { expect, it } from "vitest";

import { createCompileLock } from "../core/compile-lock.js";
import { createTransactionRunner } from "../db.js";
import { connectMcpClient, textOf } from "../mcp-harness.js";
import type { McpDependencies } from "./handlers.js";
import {
  createStack,
  database,
  skipReason,
  TEST_DATABASE_URL,
  useDomainPrefix,
} from "../routes/ingest-harness.js";
import { compileKgOk, useCompileKgSuite } from "../routes/ingest/compile-kg-fixtures.js";

useDomainPrefix("mcp-compile-kg-probes");

const test = it.skipIf(skipReason !== false);

let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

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

async function rawCall(args: Record<string, unknown>) {
  const mcp = await connectMcpClient(mcpDeps(), "mcp-compile-kg-probes");
  try {
    return await mcp.client.callTool({ name: "compile_kg", arguments: args });
  } finally {
    await mcp.close();
  }
}

function withoutDuration(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value), (key, inner) =>
    key === "durationMs" ? undefined : inner,
  );
}

test("S3: an empty Stack answers the HTTP route's zero-total body unchanged with isError unset", async () => {
  const stackId = await createStack();
  const httpBody = await compileKgOk(app, stackId);
  const result = await rawCall({ stackId });
  expect(result.isError).toBeUndefined();
  const mcpBody = JSON.parse(textOf(result)) as {
    totals: Record<string, unknown>;
  };
  expect(Object.keys(mcpBody)).toEqual(["stackId", "documents", "totals"]);
  expect(Object.keys(mcpBody.totals)).toEqual([
    "documents",
    "compiled",
    "skipped",
    "failed",
    "findingsCreated",
    "durationMs",
  ]);
  expect(withoutDuration(mcpBody)).toEqual(withoutDuration(httpBody));
  expect(withoutDuration(mcpBody)).toEqual({
    stackId,
    documents: [],
    totals: { documents: 0, compiled: 0, skipped: 0, failed: 0, findingsCreated: 0 },
  });
});

test("S3: a blank-string stackId is an isError refusal and a refused payload keeps isError unset", async () => {
  const blank = await rawCall({ stackId: "" });
  expect(blank.isError).toBe(true);
  expect(textOf(blank)).toBe("Error: 'stackId' must not be blank.");
  const refused = await rawCall({ stackId: "not-a-uuid" });
  expect(refused.isError).toBeUndefined();
  expect(Object.keys(JSON.parse(textOf(refused)))).toEqual(["outcome", "reason", "message"]);
});
