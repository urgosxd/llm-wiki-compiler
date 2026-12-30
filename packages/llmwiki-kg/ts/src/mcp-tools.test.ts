/**
 * @file packages/llmwiki-kg/ts/src/mcp-tools.test.ts
 * @description The MCP tool registry.
 */

import { describe, expect, it } from "vitest";
import { MCP_TOOLS, listTools } from "./mcp.js";
import { MCP_INPUT_SCHEMA_DIVERGENCES } from "./mcp/tools.js";
import { ENTITIES_QUERY_KEYS, EntitiesQuery } from "./routes/aks/query-params.js";

/** The operation both transports expose, and the key this file's parity assertions read. */
const GET_ENTITIES = "get_entities";

/** One advertised input property; only the keywords these assertions read. */
type PropertySchema = {
  type?: string;
  description?: string;
  default?: unknown;
  minimum?: number;
  maximum?: number;
};

/**
 * One advertised inputSchema, located by NAME.
 *
 * The registry index is not a name: `schemas[2]` stops naming `get_entities` the
 * day a tool is inserted ahead of it, so the parity assertions read the tool a
 * client reads, found the way a client finds it.
 */
function schemaNamed(name: string): {
  properties: Record<string, PropertySchema>;
  required: readonly string[];
} {
  const tool = MCP_TOOLS.find((candidate) => candidate.name === name);
  if (tool === undefined) {
    throw new Error(`the registry advertises no ${name} tool`);
  }
  return {
    properties: (tool.inputSchema.properties ?? {}) as Record<string, PropertySchema>,
    required: (tool.inputSchema.required ?? []) as readonly string[],
  };
}

/** One advertised property of a tool, refusing a field the schema does not declare. */
function propertyNamed(toolName: string, field: string): PropertySchema {
  const property = schemaNamed(toolName).properties[field];
  if (property === undefined) {
    throw new Error(`the ${toolName} schema advertises no ${field}`);
  }
  return property;
}

/** The advertised description of a property, or empty text when it carries none. */
function propertyDescription(toolName: string, field: string): string {
  return propertyNamed(toolName, field).description ?? "";
}

/** The advertised description of a tool, or empty text when the registry carries none. */
function descriptionNamed(toolName: string): string {
  return MCP_TOOLS.find((candidate) => candidate.name === toolName)?.description ?? "";
}

/** The `get_entities` inputSchema, the operation both transports expose. */
function getEntitiesSchema(): {
  properties: Record<string, PropertySchema>;
  required: readonly string[];
} {
  return schemaNamed(GET_ENTITIES);
}

/** Reads one query value through the HTTP schema, the way the route does. */
function parseHttpQuery(field: string, value: number): boolean {
  return EntitiesQuery.safeParse({ [field]: value }).success;
}

/**
 * Asserts HTTP refuses one step outside the bounds the MCP schema declares, and
 * accepts the bounds themselves.
 *
 * This is what makes a removed bound fail on EITHER side. The MCP declaration is
 * pinned by value in the caller; the HTTP half can only be probed, because its
 * bounds are imperative `ge`/`le` comparisons inside `pydantic/primitives.ts`, not
 * zod keywords a test could read back.
 */
function expectBoundEnforced(field: string, declared: PropertySchema | undefined): void {
  const minimum = declared?.minimum;
  const maximum = declared?.maximum;
  expect(minimum, `${field} declares no minimum`).toBeTypeOf("number");
  expect(maximum, `${field} declares no maximum`).toBeTypeOf("number");
  if (minimum === undefined || maximum === undefined) {
    return;
  }
  const step = declared?.type === "integer" ? 1 : 0.1;
  for (const value of [minimum, maximum]) {
    expect(parseHttpQuery(field, value), `${field}=${value} is within the bounds`).toBe(true);
  }
  for (const value of [minimum - step, maximum + step]) {
    expect(parseHttpQuery(field, value), `${field}=${value} is outside the bounds`).toBe(false);
  }
}

/** The HTTP `get_entities` key surface, derived from its own registration. */
function httpEntitiesKeys(): string[] {
  const httpKeys = Object.keys(EntitiesQuery.shape);
  expect(httpKeys).toEqual([...ENTITIES_QUERY_KEYS]);
  return httpKeys;
}

/** The fields one operation DECLARES divergent, filtered to one kind. */
function declaredFields(operation: string, kind: "omitted" | "stricter"): string[] {
  const declared = MCP_INPUT_SCHEMA_DIVERGENCES[operation] ?? [];
  return declared.filter((entry) => entry.kind === kind).map((entry) => entry.field);
}

/**
 * Forward direction: every key the HTTP schema reads is advertised by MCP, or
 * declared omitted with a reason.
 */
function expectMcpAdvertisesEveryHttpKey(
  operation: string,
  httpKeys: readonly string[],
  properties: Record<string, PropertySchema>,
): void {
  const omitted = declaredFields(operation, "omitted");
  for (const key of httpKeys) {
    expect(Object.hasOwn(properties, key) || omitted.includes(key), key).toBe(true);
  }
}

/** Reverse direction: MCP advertises no key the HTTP schema does not read. */
function expectMcpAdvertisesNoExtraKey(
  httpKeys: readonly string[],
  properties: Record<string, PropertySchema>,
): void {
  for (const key of Object.keys(properties)) {
    expect(httpKeys.includes(key), key).toBe(true);
  }
}

/** The keys the HTTP schema refuses to parse an EMPTY query without. */
function httpRequiredKeys(): string[] {
  const empty = EntitiesQuery.safeParse({});
  return empty.success ? [] : empty.error.issues.map((issue) => String(issue.path[0]));
}

/** A requirement HTTP does not impose is declared stricter, never silent. */
function expectEveryRequirementDeclared(
  operation: string,
  required: readonly string[],
  httpRequired: readonly string[],
): void {
  const stricter = declaredFields(operation, "stricter");
  for (const key of required) {
    expect(httpRequired.includes(key) || stricter.includes(key), key).toBe(true);
  }
}

/**
 * No declaration is stale or hollow: every entry names a key HTTP reads, carries a
 * reason, and an `omitted` field is genuinely absent from the MCP schema — declaring
 * a field omitted while still advertising it is exactly the silent drop the table
 * stops.
 */
function expectNoDeclarationIsHollow(
  operation: string,
  httpKeys: readonly string[],
  properties: Record<string, PropertySchema>,
): void {
  for (const entry of MCP_INPUT_SCHEMA_DIVERGENCES[operation] ?? []) {
    expect(httpKeys.includes(entry.field), entry.field).toBe(true);
    expect(entry.reason.length, entry.field).toBeGreaterThan(0);
    if (entry.kind === "omitted") {
      expect(Object.hasOwn(properties, entry.field), entry.field).toBe(false);
    }
  }
}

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
      "list_link_candidates",
      "list_contradictions",
      "list_contradiction_verdicts",
      "resolve_contradiction",
      "list_contradiction_blocks",
      "resolve_contradiction_block",
      "contradiction_veracity",
      "retire_relationship",
      "supersede_relationship",
      "supersede_document",
      "replace_document",
      "compile_kg",
    ]);
  });

  it("advertises twenty-one tools: four mirrored from Python, plus lint_kg, accept_finding, the three graph operations, the four row readers, the contradiction resolver, the quarantine pair, the derived veracity view, the three override acts, replace_document and compile_kg", () => {
    // Guards the exact staleness documented in the module header: four of the twenty-one
    // are `Tool(...)` literals in the Python source, where the prose says three; the
    // rest — `lint_kg`, `accept_finding`, `list_findings`, `graph_health`,
    // `kg_maintenance`, `list_link_candidates`, `list_contradictions`,
    // `list_contradiction_verdicts`, `resolve_contradiction`, `list_contradiction_blocks`
    // and `resolve_contradiction_block` — have no Python counterpart at all. The
    // contradiction READER, its VERDICTS reader and its RESOLVER are the last three of
    // those, and the quarantine PAIR comes last because a block is not a finding: the
    // queue that answers a grave judgement and the one-way transition that closes it
    // were the surfaces the table lacked. `contradiction_veracity` is the aggregate over
    // the verdict rows the reader serves, and it is last because a VIEW is not a
    // population of its own. `retire_relationship` and `supersede_relationship` come last
    // because both are overrides of an extraction rather than flow steps: the retirement
    // and, beside it, the supersession that marks a claim replaced; `supersede_document` follows
    // as the same act one grain up. `replace_document` follows as the MCP face of the existing
    // source-replacement PUT, through the same shared core. `compile_kg` follows as the MCP face of
    // the KG compile routes (the whole Stack, or one document with `documentId`), through their
    // own exported handlers. Do not align these
    // by editing the code.
    expect(MCP_TOOLS).toHaveLength(21);
    expect(MCP_TOOLS.filter((tool) => tool.name === "list_stacks")).toHaveLength(1);
  });

  it("returns a fresh array so a caller cannot mutate the registry", () => {
    const first = listTools();
    first.pop();
    expect(listTools()).toHaveLength(21);
  });

  it("declares replace_document's argument schema and no-auto-compile description", () => {
    const schema = schemaNamed("replace_document");
    expect(Object.keys(schema.properties)).toEqual([
      "stackId",
      "documentId",
      "content",
      "filename",
      "reason",
      "actor",
    ]);
    expect(schema.required).toEqual(["stackId", "documentId", "content"]);
    expect(propertyNamed("replace_document", "content").type).toBe("string");
    expect(propertyNamed("replace_document", "filename").type).toBe("string");
    expect(propertyDescription("replace_document", "filename")).toContain(".md");
    expect(propertyDescription("replace_document", "reason")).toContain("source_replaced");
    expect(propertyDescription("replace_document", "actor")).toContain("documents-api");
    const description = descriptionNamed("replace_document");
    for (const phrase of [
      "PUT /stacks/:stackId/documents/:documentId",
      "compile_wiki",
      "compile-kg",
      "does not compile",
      "25 MiB",
    ]) {
      expect(description, phrase).toContain(phrase);
    }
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
  });

  it("declares the get_entities bounds the HTTP surface enforces, beside the defaults", () => {
    // This assertion used to be a strict equality WITHOUT `minimum`/`maximum`, which
    // is a seal over the divergence: it forbade the fix. `min_confidence` and `limit`
    // are the same two keys on both transports, so the MCP declaration carries the
    // bounds `EntitiesQuery` enforces (`ge: 0, le: 1` and `ge: 1, le: 1000`).
    const { properties } = getEntitiesSchema();
    expect(properties["min_confidence"]).toEqual({
      type: "number",
      description: "Minimum confidence (0.0-1.0)",
      default: 0.0,
      minimum: 0,
      maximum: 1,
    });
    expect(properties["limit"]).toEqual({
      type: "integer",
      description: "Maximum entities to return (default 100, max 1000)",
      default: 100,
      minimum: 1,
      maximum: 1000,
    });
  });

  it("pins the get_entities key surface in both directions, derived from the registrations", () => {
    // Registration-derived enumeration of BOTH transports is not feasible here and this
    // is WHY: no route->schema registry exists (`routes/aks.ts` never names a query schema,
    // handlers call `readQuery(req, ENTITIES_QUERY_KEYS)`), the MCP tool entries encode no
    // HTTP path, and the HTTP bounds are imperative `ge`/`le` comparisons inside
    // `pydantic/primitives.ts`, not zod constraints a test could introspect. So the HTTP
    // side is derived from its own registration and the differences are DECLARED in
    // `MCP_INPUT_SCHEMA_DIVERGENCES`: an undeclared absence and a declared exclusion would
    // otherwise be indistinguishable.
    //
    // The four assertion groups live in named helpers beside `expectBoundEnforced`, so this
    // callback stays a readable sequence of calls instead of a wall of loops.
    const httpKeys = httpEntitiesKeys();
    const { properties, required } = getEntitiesSchema();
    expectMcpAdvertisesEveryHttpKey(GET_ENTITIES, httpKeys, properties);
    expectMcpAdvertisesNoExtraKey(httpKeys, properties);
    expectEveryRequirementDeclared(GET_ENTITIES, required, httpRequiredKeys());
    expectNoDeclarationIsHollow(GET_ENTITIES, httpKeys, properties);
  });

  it("declares divergences only against advertised operations, once per field, and never hollow", () => {
    // The table is keyed by arbitrary `string`, so an entry can name an operation that does
    // not exist and nothing else in this file would notice. Every assertion below runs over
    // EVERY operation key, not just the one the parity pin reads.
    const advertised = new Set(MCP_TOOLS.map((tool) => tool.name));
    for (const [operation, entries] of Object.entries(MCP_INPUT_SCHEMA_DIVERGENCES)) {
      expect(advertised.has(operation), operation).toBe(true);
      const { properties, required } = schemaNamed(operation);
      // A field declared twice could carry two kinds, and the first one wins silently.
      const fields = entries.map((entry) => entry.field);
      expect(new Set(fields).size, `${operation} declares a field twice`).toBe(fields.length);
      for (const entry of entries) {
        const id = `${operation}.${entry.field}`;
        if (entry.kind === "omitted") {
          // Declared absent while still advertised is a false declaration.
          expect(Object.hasOwn(properties, entry.field), id).toBe(false);
        } else {
          // A `stricter` field the schema does not require exempts nothing.
          expect(required.includes(entry.field), id).toBe(true);
        }
      }
    }
  });

  it("pins the four bound keys and proves the HTTP side enforces each one", () => {
    // S5: the four keys that must agree. Pinned by value here, and probed against the
    // HTTP schema, so removing a bound from either transport fails this file.
    const { properties } = getEntitiesSchema();
    expect(properties["min_confidence"]).toMatchObject({ minimum: 0, maximum: 1 });
    expect(properties["limit"]).toMatchObject({ minimum: 1, maximum: 1000 });
    expectBoundEnforced("min_confidence", properties["min_confidence"]);
    expectBoundEnforced("limit", properties["limit"]);
  });
});
