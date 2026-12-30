/**
 * @file packages/llmwiki-kg/ts/src/mcp/compile-kg-test-helpers.ts
 * @description Shared fixtures for the `compile_kg` MCP suites: the in-memory MCP dependencies
 * factory, the fixture document prose and extraction answer, the grave-band engine answer and the
 * stack-level parity assertion. Declared once so the suites cannot drift over the same wiring or
 * trip the duplication gate on identical copies.
 */
import { expect } from "vitest";

import { createCompileLock } from "../core/compile-lock.js";
import type { CompileLock } from "../core/compile-lock.js";
import { classified } from "../core/contradiction/contradiction-test-fixtures.js";
import { createTransactionRunner } from "../db.js";
import { connectMcpClient, textOf } from "../mcp-harness.js";
import { database, TEST_DATABASE_URL } from "../routes/ingest-harness.js";
import type { McpDependencies } from "./handlers.js";

/** MCP dependencies mirroring the fixture app's wiring over the same database. */
export function mcpCompileDeps(lock?: CompileLock): McpDependencies {
  return {
    database: database(),
    compile: {
      run: createTransactionRunner(database()),
      decisions: () => undefined,
      compileLocks: lock ?? createCompileLock(TEST_DATABASE_URL),
    },
  };
}

/** One fixture document's prose: effect statement first, reviewer sentence second. */
export function compileBody(subject: string, object: string, actor: string): string {
  return `El ${subject} deja sin efecto la ${object}. El ${actor} revisa el ${subject}.`;
}

/** One fixture extraction answer over an open-contract Stack: triplet plus a standalone role. */
export function compileAnswer(subject: string, object: string, role: string): unknown {
  return {
    triplets: [
      {
        subject: { type: "document", name: subject },
        relation: { type: "deja sin efecto" },
        object: { type: "policy", name: object },
      },
    ],
    entities: [{ type: "role", name: role }],
  };
}

/** A body long enough that the host chunker yields more than one row. */
export function compileLongBody(): string {
  const sections: string[] = [];
  for (let index = 1; index <= 120; index += 1) {
    sections.push(`Section ${String(index)}. The coordinator reviews the runbook.`);
  }
  return sections.join(" ");
}

/** One `compile_kg` answer decoded from its single text block. */
export interface ToolAnswer {
  readonly isError: boolean;
  readonly text: string;
}

/** Calls `compile_kg` through the real in-memory MCP transport. */
export async function callCompileKg(
  args: Record<string, unknown>,
  lock?: CompileLock,
): Promise<ToolAnswer> {
  const mcp = await connectMcpClient(mcpCompileDeps(lock), "compile-kg-test");
  try {
    const result = await mcp.client.callTool({ name: "compile_kg", arguments: args });
    return { isError: result.isError === true, text: textOf(result) };
  } finally {
    await mcp.close();
  }
}

/** The grave band, so the engine withholds the compile after its rows land. */
export function severeSystemOne(): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(classified("direct_contradiction", 0.9, "severe")), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

/** One body with every `durationMs` removed, the only field a clock may vary. */
export function withoutDurations(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value), (key, inner) =>
    key === "durationMs" ? undefined : inner,
  );
}

/** Asserts the MCP answer is the HTTP Stack-level `CompileKgResultDto` once clocks normalize. */
export function expectStackKgParity(
  answer: { readonly isError: boolean; readonly text: string },
  httpBody: unknown,
): void {
  expect(answer.isError).toBe(false);
  const mcpBody = JSON.parse(answer.text) as Record<string, unknown>;
  expect(Object.keys(mcpBody)).toEqual(["stackId", "documents", "totals"]);
  expect(Object.keys(mcpBody["totals"] as Record<string, unknown>)).toEqual([
    "documents",
    "compiled",
    "skipped",
    "failed",
    "findingsCreated",
    "durationMs",
    "reusedChunks",
    "extractedChunks",
    "skippedDocuments",
  ]);
  expect(withoutDurations(mcpBody)).toEqual(withoutDurations(httpBody));
}
