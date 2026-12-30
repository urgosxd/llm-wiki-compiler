/**
 * @file packages/llmwiki-kg/ts/src/mcp/compile-kg-mode-forwarding.test.ts
 * @description Request-level probe that `compile_kg` forwards `mode` into the route query object
 * on BOTH branches (stack-level and documentId) and leaves it absent when the argument is absent.
 * The route handlers are replaced so the probe reads the exact request object the adapter builds.
 */
import { describe, expect, it, vi } from "vitest";

import type { TransactionRunner } from "../db.js";
import type { McpDependencies } from "./handlers.js";

type CapturedRequest = {
  readonly params: Record<string, unknown>;
  readonly query: Record<string, unknown>;
};

const captured = vi.hoisted(
  () => [] as CapturedRequest[],
);

type ShimResponse = {
  status: (code: number) => { json: (body: unknown) => void };
};

vi.mock("../routes/ingest/compile-kg.js", () => ({
  createCompileKgHandler:
    () =>
    (req: { params: Record<string, unknown>; query?: Record<string, unknown> }, res: ShimResponse) => {
      captured.push({ params: req.params, query: req.query ?? {} });
      res.status(200).json({ stackId: req.params["stackId"], documents: [], totals: {} });
    },
}));

vi.mock("../routes/ingest/compile.js", () => ({
  createCompileHandler:
    () =>
    (req: { params: Record<string, unknown>; query?: Record<string, unknown> }, res: ShimResponse) => {
      captured.push({ params: req.params, query: req.query ?? {} });
      res.status(200).json({ dry_run: true, planned_chunks: 0 });
    },
}));

const { compileKgTool } = await import("./compile-kg.js");

const DOCUMENT_ID = "bbbbbbbb-0000-4000-8000-00000000bbbb";

const deps: McpDependencies = {
  compile: {
    run: (async () => {
      throw new Error("the mocked route handler never opens a transaction");
    }) as unknown as TransactionRunner,
    decisions: () => undefined,
    compileLocks: { tryAcquire: async () => undefined },
  },
};

describe("compile_kg forwards mode in the route query", () => {
  it("forwards mode on the stack-level branch and omits it when absent", async () => {
    captured.length = 0;
    await compileKgTool({ stackId: "stack-1", mode: "changed" }, deps);
    await compileKgTool({ stackId: "stack-1", mode: "all" }, deps);
    await compileKgTool({ stackId: "stack-1" }, deps);
    expect(captured.map((entry) => entry.query)).toEqual([
      { mode: "changed" },
      { mode: "all" },
      {},
    ]);
    expect(captured[0]?.params).toEqual({ stackId: "stack-1" });
  });

  it("forwards mode on the documentId branch alongside dry_run and omits it when absent", async () => {
    captured.length = 0;
    await compileKgTool(
      { stackId: "stack-1", documentId: DOCUMENT_ID, dryRun: true, mode: "changed" },
      deps,
    );
    await compileKgTool({ stackId: "stack-1", documentId: DOCUMENT_ID, mode: "all" }, deps);
    await compileKgTool({ stackId: "stack-1", documentId: DOCUMENT_ID }, deps);
    expect(captured.map((entry) => entry.query)).toEqual([
      { dry_run: "true", mode: "changed" },
      { mode: "all" },
      {},
    ]);
    expect(captured[0]?.params).toEqual({ stackId: "stack-1", doc_id: DOCUMENT_ID });
  });
});
