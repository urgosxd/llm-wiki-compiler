/**
 * @file packages/llmwiki-kg/ts/src/mcp/compile-kg.test.ts
 * @description `compile_kg` registry and flow-surface declarations: the tool exists with a
 * required `stackId`, describes the KG-only compile and when to use it, and is declared on the
 * `compile` operation rather than parked out of flow.
 */
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";

import { KG_FLOW_SURFACE } from "./flow-surface.js";
import { REQUIRED_STACK_DESCRIPTION } from "./tool-description.js";
import { MCP_TOOLS } from "./tools.js";

/** The advertised `compile_kg` entry, or a failure naming the missing registration. */
function compileKgEntry(): Tool {
  const found = MCP_TOOLS.find((tool) => tool.name === "compile_kg");
  if (found === undefined) throw new Error("MCP_TOOLS advertises no compile_kg tool");
  return found;
}

describe("compile_kg registry schema", () => {
  it("requires only stackId and declares optional documentId, dryRun and mode", () => {
    const schema = compileKgEntry().inputSchema as {
      properties?: Record<string, { type?: string; description?: string; enum?: readonly string[] }>;
      required?: readonly string[];
    };
    expect(Object.keys(schema.properties ?? {})).toEqual(["stackId", "documentId", "dryRun", "mode"]);
    expect(schema.required).toEqual(["stackId"]);
    expect(schema.properties?.["stackId"]).toEqual({
      type: "string",
      description: REQUIRED_STACK_DESCRIPTION,
    });
    expect(schema.properties?.["documentId"]?.type).toBe("string");
    expect(schema.properties?.["dryRun"]?.type).toBe("boolean");
    expect(schema.properties?.["mode"]?.type).toBe("string");
    expect(schema.properties?.["mode"]?.enum).toEqual(["all", "changed"]);
    expect(schema.properties?.["mode"]?.description).toContain("default changed");
  });
});

describe("compile_kg registry description", () => {
  it("describes the KG-only compile, both branches, the compile mode and dryRun scope", () => {
    const description = compileKgEntry().description ?? "";
    for (const phrase of [
      "knowledge graph",
      "does not compile the wiki",
      "compile_wiki",
      "replace_document",
      "CompileKgResultDto",
      "CompileResultDto",
      "CompilePlan",
      "POST /stacks/:stackId/compile-kg",
      "POST /stacks/:stackId/documents/:doc_id/compile",
      "mode",
      "all",
      "changed",
      "incremental",
      "re-extracts every chunk",
      "dryRun",
      "documentId",
      "invalid_request",
    ]) {
      expect(description, phrase).toContain(phrase);
    }
    for (const stale of ["NOT incremental", "mode are not supported", "skipUnchanged"]) {
      expect(description, stale).not.toContain(stale);
    }
  });
});

describe("compile_kg in the flow surface", () => {
  it("declares compile_kg present on the compile operation and not out of flow", () => {
    const compileOp = KG_FLOW_SURFACE.ops.find((op) => op.id === "compile");
    expect(compileOp?.mcp).toEqual({ kind: "present", tools: ["compile_kg"] });
    expect(KG_FLOW_SURFACE.outOfFlow.map((entry) => entry.tool)).not.toContain("compile_kg");
  });

  it("keeps ingest absent and names compile_kg in the whole-stack route's out-of-flow reason", () => {
    const ingestOp = KG_FLOW_SURFACE.ops.find((op) => op.id === "ingest");
    expect(ingestOp?.mcp.kind).toBe("absent");
    if (ingestOp?.mcp.kind === "absent") {
      expect(ingestOp.mcp.reason).not.toContain("no MCP ingest or compile tool");
    }
    const group = KG_FLOW_SURFACE.outOfFlowRoutes.find((candidate) =>
      candidate.routes.some((route) => route.path === "/stacks/:stackId/compile-kg"),
    );
    expect(group?.reason).toContain("compile_kg");
  });
});
