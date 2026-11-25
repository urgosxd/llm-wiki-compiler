/**
 * @file test/mcp/union-inventory-matches-registries.test.ts
 * @description The recorded union inventory must equal what the two registries DECLARE.
 *
 * ## Why this file compares to the registries and not to a second literal
 *
 * `union-inventory.ts` is a snapshot: every suite that asserts the served union reads it, so a
 * tool added to either dimension and not to the snapshot ships a surface whose recorded
 * inventory is a lie. Until this file, only the suites that compare the snapshot to a live
 * `tools/list` noticed, one dimension at a time — so a served union that gained
 * `list_link_candidates` and kept a 24-name snapshot turned six deterministic suites red with no
 * single failure naming the real cause. Neither registry is copied into this file, so the guard
 * cannot agree with a stale snapshot and cannot pin a copy of itself.
 *
 * ## Why the graph registry is READ as source and not IMPORTED
 *
 * `import { MCP_TOOLS } from "@repo/kg/mcp"` would be a `wiki → kg` reach, and `test/` is on the
 * wiki side of that boundary (`eslint.config.mjs`, `WIKI_SIDE`): measured, that import is reported
 * as `test/mcp/union-inventory-matches-registries.test.ts no-restricted-imports` with no frozen
 * allowance, so it fails `pnpm run lint` as a NEW boundary violation. Reading the declaration with
 * the TypeScript compiler instead keeps this guard on the real registry without inventing a
 * boundary crossing — the same reason `test/kg-test-program-coverage.test.ts` walks the KG tree
 * with plain `fs`.
 *
 * The cost is stated rather than hidden: if `MCP_TOOLS` stopped being an array literal of object
 * literals, the extraction finds nothing and this guard FAILS. It cannot pass by failing open.
 *
 * ## Why the shared name is not filtered here
 *
 * `list_stacks` is a collision, and production already states which implementation answers a
 * shared surface: `UNION_YIELDS_TO_WIKI`, applied by `KG_UNION_TOOLS` at the source. The guard
 * reads that same constant out of `union.ts` and applies it, so the DECISION stays production's
 * and this file states no name list of its own. The registry still carrying the yielded name is
 * asserted separately: it is what makes the exclusion a decision rather than a deletion.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { WIKI_MCP_TOOL_NAMES } from "../../packages/wiki/src/mcp/tool-names.js";
import { EXPECTED_UNION_TOOLS } from "./union-inventory.js";

/** The graph registry, relative to the repository root. */
const KG_REGISTRY_FILE = "packages/llmwiki-kg/ts/src/mcp/tools.ts";

/** The graph registry's declaration holding every tool it serves standalone. */
const KG_REGISTRY_DECLARATION = "MCP_TOOLS";

/** The graph composition module, relative to the repository root. */
const KG_UNION_FILE = "packages/llmwiki-kg/ts/src/mcp/union.ts";

/** Production's statement of the one name a shared surface yields to the wiki. */
const KG_YIELDS_DECLARATION = "UNION_YIELDS_TO_WIKI";

/** Parse one repository file into a source file the walk below can read. */
function parse(relativePath: string): ts.SourceFile {
  const absolute = path.join(path.resolve("."), relativePath);
  return ts.createSourceFile(absolute, readFileSync(absolute, "utf8"), ts.ScriptTarget.Latest, true);
}

/** The initializer of a top-level `const <name> = …`, or undefined when the file declares none. */
function declarationOf(source: ts.SourceFile, name: string): ts.Expression | undefined {
  const found = source.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) => statement.declarationList.declarations)
    .find((declaration) => declaration.name.getText(source) === name);
  return found?.initializer;
}

/** The string a `name:` property states, or undefined for anything that is not a string literal. */
function nameOfElement(element: ts.Node, source: ts.SourceFile): string | undefined {
  if (!ts.isObjectLiteralExpression(element)) return undefined;
  const property = element.properties.find(
    (candidate): candidate is ts.PropertyAssignment =>
      ts.isPropertyAssignment(candidate) && candidate.name.getText(source) === "name",
  );
  const value = property?.initializer;
  return value !== undefined && ts.isStringLiteral(value) ? value.text : undefined;
}

/** Every tool name an array-literal registry declares, in registry order. */
function registryToolNames(source: ts.SourceFile): readonly string[] {
  const initializer = declarationOf(source, KG_REGISTRY_DECLARATION);
  if (initializer === undefined || !ts.isArrayLiteralExpression(initializer)) return [];
  return initializer.elements.map((element) => nameOfElement(element, source) ?? "");
}

/** The name production's composition yields, read from its own declaration. */
function yieldedName(): string | undefined {
  const initializer = declarationOf(parse(KG_UNION_FILE), KG_YIELDS_DECLARATION);
  return initializer !== undefined && ts.isStringLiteral(initializer) ? initializer.text : undefined;
}

/** The union the two registries declare, with production's own exclusion applied. */
function derivedUnion(): readonly string[] {
  const registry = registryToolNames(parse(KG_REGISTRY_FILE));
  const yielded = yieldedName();
  // The positive controls: the walk found a registry, and the exclusion has a name to apply.
  expect(registry.length, `${KG_REGISTRY_FILE} declares no ${KG_REGISTRY_DECLARATION} entries`).toBeGreaterThan(0);
  expect(yielded, `${KG_UNION_FILE} declares no ${KG_YIELDS_DECLARATION}`).toBeDefined();
  // The registry keeps the shared name: a shared surface YIELDS it, it does not delete it.
  expect(registry).toContain(yielded);
  return [...WIKI_MCP_TOOL_NAMES, ...registry.filter((name) => name !== yielded)];
}

describe("the recorded union inventory matches the registries", () => {
  it("equals the wiki declaration plus the graph registry minus the name graph yields", () => {
    const derived = [...derivedUnion()].sort();
    // A duplicated name is a different defect from a missing one, and the diff below cannot say
    // which happened: one name advertised twice means no client can tell who answers.
    expect(new Set(derived).size, `duplicate name in the derived union: ${derived.join(", ")}`).toBe(derived.length);
    expect([...EXPECTED_UNION_TOOLS].sort()).toEqual([...derived]);
  });
});
