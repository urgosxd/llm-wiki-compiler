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
 * ## Why a spread element is FOLLOWED and never flattened to `""`
 *
 * The registry splices `...CONTRADICTION_TOOLS` (`./contradiction-tools.ts`) into its array, so the
 * walk meets an element that is not an object literal. Mapping that to `""` — what this file did
 * before — reported a diff whose left side was an empty string: the two names the spread actually
 * carried were missing, an unreachable name appeared in their place, and nothing said why. The next
 * reader of that diff fixes the guard, not the registry. So the walk now follows the identifier
 * through THIS file's import declarations to the module that declares it and walks that module's
 * array literal the same way, and an element it still cannot read is a thrown refusal naming the
 * specifier. Importing the constant instead would compare the registry to itself.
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

/**
 * The repository-relative module an import specifier names.
 *
 * Sources import their siblings by their EMITTED name (`./contradiction-tools.js`), so the walk
 * maps that back to the file it can read. A specifier this cannot map is reported by the caller.
 */
function modulePathOf(specifier: string, fromFile: string): string {
  return path.posix.join(path.posix.dirname(fromFile), specifier).replace(/\.js$/, ".ts");
}

/** The module and exported name one imported binding names, or undefined when nothing imports it. */
function importedBindingOf(
  source: ts.SourceFile,
  identifier: string,
  fromFile: string,
): { readonly file: string; readonly name: string } | undefined {
  const statements = source.statements.filter(ts.isImportDeclaration);
  for (const statement of statements) {
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    const binding = bindings.elements.find((element) => element.name.getText(source) === identifier);
    const specifier = statement.moduleSpecifier;
    if (binding === undefined || !ts.isStringLiteral(specifier)) continue;
    const name = binding.propertyName ?? binding.name;
    return { file: modulePathOf(specifier.text, fromFile), name: name.getText(source) };
  }
  return undefined;
}

/**
 * The tool names a `...IDENT` element contributes, resolved through the import that names it.
 *
 * Follows the identifier to the declaring module and walks that module's array literal with the
 * same element rule, so a spread is read from source exactly as the registry that holds it is.
 */
function spreadToolNames(
  element: ts.SpreadElement,
  source: ts.SourceFile,
  filePath: string,
  seen: ReadonlySet<string>,
): readonly string[] {
  const identifier = element.expression.getText(source);
  const refuse = (why: string): Error => new Error(`${filePath}: cannot resolve the spread \`...${identifier}\` — ${why}`);
  const binding = importedBindingOf(source, identifier, filePath);
  if (binding === undefined) throw refuse("this file imports no such binding");
  if (seen.has(binding.file)) {
    throw refuse(`\`${binding.file}\` is already being walked, so the spread is circular`);
  }
  const target = parse(binding.file);
  const initializer = declarationOf(target, binding.name);
  if (initializer === undefined || !ts.isArrayLiteralExpression(initializer)) {
    throw refuse(`\`${binding.name}\` in \`${binding.file}\` is not an array literal of tool entries`);
  }
  return toolNamesOfElements(initializer.elements, target, binding.file, new Set([...seen, binding.file]));
}

/**
 * The tool names one registry element declares.
 *
 * An object literal states its name; a spread is followed to the module that declares it. Anything
 * else is a REFUSAL that names the element, never an empty string that compares as a diff nobody
 * can read.
 */
function toolNamesOfElement(
  element: ts.Node,
  source: ts.SourceFile,
  filePath: string,
  seen: ReadonlySet<string>,
): readonly string[] {
  if (ts.isSpreadElement(element)) return spreadToolNames(element, source, filePath, seen);
  const name = nameOfElement(element, source);
  if (name === undefined) {
    throw new Error(`${filePath}: the registry element \`${element.getText(source)}\` declares no string \`name\``);
  }
  return [name];
}

/** Every tool name an array-literal registry declares, in registry order. */
function toolNamesOfElements(
  elements: readonly ts.Node[],
  source: ts.SourceFile,
  filePath: string,
  seen: ReadonlySet<string> = new Set<string>(),
): readonly string[] {
  return elements.flatMap((element) => toolNamesOfElement(element, source, filePath, seen));
}

/** Every tool name the registry file declares, spreads resolved, in registry order. */
function registryToolNames(filePath: string): readonly string[] {
  const source = parse(filePath);
  const initializer = declarationOf(source, KG_REGISTRY_DECLARATION);
  if (initializer === undefined || !ts.isArrayLiteralExpression(initializer)) return [];
  return toolNamesOfElements(initializer.elements, source, filePath);
}

/** The name production's composition yields, read from its own declaration. */
function yieldedName(): string | undefined {
  const initializer = declarationOf(parse(KG_UNION_FILE), KG_YIELDS_DECLARATION);
  return initializer !== undefined && ts.isStringLiteral(initializer) ? initializer.text : undefined;
}

/** The union the two registries declare, with production's own exclusion applied. */
function derivedUnion(): readonly string[] {
  const registry = registryToolNames(KG_REGISTRY_FILE);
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

/**
 * A registry-shaped source the walk is pointed at in memory, so no file on disk is involved.
 *
 * @param elements - The array literal's element list, verbatim source text.
 * @param imports - Import declarations prepended to the declaration.
 * @returns A source file the walk reads exactly as it reads the real registry.
 */
function syntheticRegistry(elements: string, imports = ""): ts.SourceFile {
  const text = `${imports}\nconst ${KG_REGISTRY_DECLARATION} = [${elements}];\n`;
  return ts.createSourceFile("synthetic.ts", text, ts.ScriptTarget.Latest, true);
}

/** The tool names the walk derives from one synthetic element list. */
function namesOf(elements: string, imports = ""): readonly string[] {
  const source = syntheticRegistry(elements, imports);
  const initializer = declarationOf(source, KG_REGISTRY_DECLARATION);
  if (initializer === undefined || !ts.isArrayLiteralExpression(initializer)) return [];
  return toolNamesOfElements(initializer.elements, source, "synthetic.ts");
}

/**
 * The guard's own failure mode, pinned because a guard that answers `""` is worse than none.
 *
 * Each refusal below names the source it could not read. Without that, the diff a stale registry
 * produces carries an empty string on one side and a real name on the other, which reads as a
 * renamed tool and invites the next reader to weaken the guard instead of the registry.
 */
describe("a registry element the walk cannot read", () => {
  it("refuses a spread it cannot resolve, naming the specifier and the file", () => {
    expect(() => namesOf('{ name: "kept" }, ...NOT_IMPORTED_ANYWHERE')).toThrow(
      "synthetic.ts: cannot resolve the spread `...NOT_IMPORTED_ANYWHERE` — this file imports no such binding",
    );
  });

  it("refuses an element that states no tool name, quoting the element itself", () => {
    expect(() => namesOf('{ description: "no name" }')).toThrow(
      "synthetic.ts: the registry element `{ description: \"no name\" }` declares no string `name`",
    );
  });

  it("still answers the names it can read, so the refusals are not the only outcome", () => {
    expect(namesOf('{ name: "first" }, { name: "second" }')).toEqual(["first", "second"]);
  });
});
