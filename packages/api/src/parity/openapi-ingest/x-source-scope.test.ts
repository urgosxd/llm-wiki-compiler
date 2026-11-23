/**
 * @file packages/api/src/parity/openapi-ingest/x-source-scope.test.ts
 * @description S2 over the WHOLE document: every node carrying an `x-source`, at any depth,
 * resolves to a line that still holds its anchor — including the path-item `parameters` and
 * `responses` -> `content` -> `schema` nodes that `x-source.test.ts` cannot see.
 *
 * WHY THIS FILE EXISTS. `x-source.test.ts` walks operations (13), schemas (20) and schema
 * properties (69): 102 of the document's 132 `x-source` nodes. The other 30 — 21 `parameters/*`
 * and 9 response content schemas — carried a citation nobody resolved, and ALL THREE
 * citations that had drifted lived in exactly that blind spot: two cited a comment line instead
 * of the guard below it, one cited a function signature instead of its first statement. A pin
 * that resolves the nodes its author thought of protects the nodes its author thought of.
 *
 * WHY A POINTER WALK AND NOT ANOTHER LIST OF SUBTREES. The last three bugs came from an
 * enumeration written by hand. This walk has no notion of "the interesting parts": it descends
 * every object and array, and a node is in scope IFF it carries an `x-source`. Adding a
 * parameter or a response schema to the document therefore adds it to this pin automatically,
 * which is the only version of S2 that stays true without maintenance.
 *
 * Unit tier: `node:fs` reads of the already-parsed document. No child process, no git, no network.
 */
import { describe, expect, it } from "vitest";
import type { JsonObject, JsonValue } from "./document.js";
import { isJsonObject, loadDocument } from "./document.js";
import { failureOf } from "./report.js";
import { assertXSourceHolds } from "./x-source.js";

/** One node carrying an `x-source`, with the RFC 6901 pointer that addresses it. */
interface SourcedNode {
  readonly pointer: string;
  readonly node: JsonObject;
}

/**
 * The pointer segment for one object key, escaped per RFC 6901.
 *
 * @param key - The raw object key.
 * @returns The key with `~` and `/` escaped, ready to append to a pointer.
 */
function pointerKey(key: string): string {
  return key.replace(/~/g, "~0").replace(/\//g, "~1");
}

/**
 * Every node carrying an `x-source`, at any depth, in document order.
 *
 * @returns The sourced nodes, addressed from `#`.
 */
function xSourceNodes(): readonly SourcedNode[] {
  const found: SourcedNode[] = [];
  const walk = (value: JsonValue, pointer: string): void => {
    if (Array.isArray(value)) {
      value.forEach((entry, index) => walk(entry, `${pointer}/${index}`));
      return;
    }
    if (!isJsonObject(value)) return;
    if (typeof value["x-source"] === "string") found.push({ pointer, node: value });
    for (const [key, entry] of Object.entries(value)) walk(entry, `${pointer}/${pointerKey(key)}`);
  };
  walk(loadDocument(), "#");
  return found;
}

describe("every x-source in the document resolves, not just the walked subtrees", () => {
  it("resolves every node carrying an x-source to the anchor it claims", () => {
    const nodes = xSourceNodes();
    expect(nodes.length, "population must exceed the operations + schema properties (102) an earlier walk covered").toBeGreaterThan(120);
    const problems = nodes.flatMap(({ pointer, node }) => failureOf(() => assertXSourceHolds(pointer, node)));
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("covers the parameter and response-schema nodes the operations-and-schemas walk skips", () => {
    const pointers = xSourceNodes().map((entry) => entry.pointer);
    expect(pointers.some((pointer) => pointer.includes("/parameters/")), "no parameter node was walked").toBe(true);
    expect(pointers.some((pointer) => pointer.includes("/responses/")), "no response schema was walked").toBe(true);
  });
});
