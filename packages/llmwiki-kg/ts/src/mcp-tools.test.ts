/**
 * @file packages/llmwiki-kg/ts/src/mcp-tools.test.ts
 * @description The MCP tool registry.
 */

import { describe, expect, it } from "vitest";
import { MCP_TOOLS, listTools } from "./mcp.js";

describe("listTools", () => {
  it("advertises the four Python tools, then lint_kg, accept_finding and the three graph operations, in registry order", () => {
    // The Python module docstring claims "Three tools exposed" and omits
    // list_stacks, but `list_tools()` contains four `Tool(...)` calls and
    // `call_tool` has four dispatch branches. The registry is the contract.
    // This test exists so a future reader cannot "repair" four back to three.
    // None of `lint_kg`, `accept_finding`, `list_findings`, `graph_health` or
    // `kg_maintenance` has a Python counterpart: the lint, its repair path and the
    // three read operations over the same stored rows are this dimension's own, and
    // they sit LAST because the registry appends them after the four mirrored tools,
    // whose order still matches the Python source. `accept_finding` follows `lint_kg`
    // because the writer's subject is a finding only the detector can name; the three
    // graph operations follow it because each one serves a view of those same findings
    // and of the graph they were measured on.
    expect(MCP_TOOLS.map((tool) => tool.name)).toEqual([
      "query_stack",
      "traverse_stack",
      "get_entities",
      "list_stacks",
      "lint_kg",
      "accept_finding",
      "list_findings",
      "graph_health",
      "kg_maintenance",
    ]);
  });

  it("advertises nine tools: four mirrored from Python, plus lint_kg, accept_finding and the three graph operations", () => {
    // Guards the exact staleness documented in the module header: four of the nine
    // are `Tool(...)` literals in the Python source, where the prose says three; the
    // other five — `lint_kg`, `accept_finding`, `list_findings`, `graph_health` and
    // `kg_maintenance` — have no Python counterpart at all.
    // Do not align these by editing the code.
    expect(MCP_TOOLS).toHaveLength(9);
    expect(MCP_TOOLS.filter((tool) => tool.name === "list_stacks")).toHaveLength(1);
  });

  it("returns a fresh array so a caller cannot mutate the registry", () => {
    const first = listTools();
    first.pop();
    expect(listTools()).toHaveLength(9);
  });

  it("requires stackId on all three graph tools", () => {
    // The Stack is only ever the argument: no default and no fallback, so the
    // schema names it instead of letting a call arrive without one.
    const byName = new Map(MCP_TOOLS.map((tool) => [tool.name, tool.inputSchema]));
    expect(byName.get("query_stack")?.["required"]).toEqual(["query", "stackId"]);
    expect(byName.get("traverse_stack")?.["required"]).toEqual(["start", "stackId"]);
    expect(byName.get("get_entities")?.["required"]).toEqual(["stackId"]);
  });

  it("declares no `required` on list_stacks", () => {
    // `list_stacks` discovers Stacks and takes no Stack argument, so it declares
    // no `required`. Not `[]` — the key is absent entirely, a different schema.
    const byName = new Map(MCP_TOOLS.map((tool) => [tool.name, tool.inputSchema]));
    expect(Object.hasOwn(byName.get("list_stacks") ?? {}, "required")).toBe(false);
  });

  it("declares the shared list_stacks input schema: limit and stackId, nothing required", () => {
    const list = MCP_TOOLS.find((tool) => tool.name === "list_stacks");
    const properties = (list?.inputSchema.properties ?? {}) as Record<
      string,
      { type?: string; description?: string; minimum?: number; maximum?: number }
    >;
    // The same two arguments the wiki dimension declares, in the same order (S3).
    expect(Object.keys(properties)).toEqual(["limit", "stackId"]);
    expect(properties["limit"]).toEqual({
      description: "How many Stacks to return (default 50, max 200).",
      type: "integer",
      minimum: 1,
      maximum: 200,
    });
    expect(properties["stackId"]?.type).toBe("string");
    // `stackId` does NOT narrow the listing: it only decides which entry is current.
    expect(properties["stackId"]?.description ?? "").toContain("does NOT narrow the listing");
    // The exemption survives the unification: no `required` key at all.
    expect(Object.hasOwn(list?.inputSchema ?? {}, "required")).toBe(false);
  });

  it("keeps the numeric schema defaults as the Python declares them", () => {
    // The defaults are part of the advertised schema an LLM client reads, so
    // they are pinned by value rather than merely by presence.
    const schemas = MCP_TOOLS.map((tool) => tool.inputSchema);
    expect(schemas[0]?.properties?.["max_entities"]).toEqual({
      type: "integer",
      description: "Maximum number of entities to return (default 8)",
      default: 8,
    });
    expect(schemas[1]?.properties?.["max_depth"]).toEqual({
      type: "integer",
      description: "Maximum hops from the starting entity (default 2)",
      default: 2,
    });
    expect(schemas[2]?.properties?.["min_confidence"]).toEqual({
      type: "number",
      description: "Minimum confidence (0.0-1.0)",
      default: 0.0,
    });
    expect(schemas[2]?.properties?.["limit"]).toEqual({
      type: "integer",
      description: "Maximum entities to return (default 100, max 1000)",
      default: 100,
    });
  });
});
