/**
 * @file packages/api/src/parity/openapi-ingest/x-source.test.ts
 * @description S2: every operation and every schema node traces to a line of code that still
 * says what the document claims it says, and a field without a trace cannot ship.
 *
 * THE THREE FAILURES, KEPT APART ON PURPOSE. A node can fail because it has NO `x-source`
 * (an invented field), because its `x-source` is malformed (a path that cannot be resolved),
 * or because the cited line no longer carries the anchor the node claims (a shifted line, a
 * renamed guard). They read the same in a summary and mean three different things to whoever
 * fixes them, so each is reported with its own wording and with the node's JSON pointer.
 *
 * WHY THE SCHEMA PROPERTIES ARE WALKED AND NOT JUST THE SCHEMAS. S2 says a FIELD without an
 * `x-source` is an invented field. A schema that cites its declaration and then grows an
 * uncited `properties.lint` entry is exactly the invention S2 forbids, and a walk that stopped
 * at the schema object would pass it.
 *
 * WHY THE MECHANISM IS TESTED ON A FABRICATED NODE. A pin that has never failed is not a pin.
 * The last case hands the checker a node whose anchor cannot be on its cited line and asserts
 * that it throws, which proves the check above is capable of failing rather than merely
 * being green today.
 *
 * Unit tier: file reads. No child process, no git, no network.
 */
import { describe, expect, it } from "vitest";
import type { JsonObject } from "./document.js";
import { loadDocument, operationsOf, propertiesOf, schemasOf } from "./document.js";
import { failureOf } from "./report.js";
import { assertXSourceHolds, X_SOURCE_PATTERN } from "./x-source.js";

/** Every operation node (method, template) — the S2 surface that describes the wire. */
function operationTargets(): readonly { readonly pointer: string; readonly node: JsonObject }[] {
  return operationsOf(loadDocument()).map((operation) => ({ pointer: operation.pointer, node: operation.node }));
}

/** Every named schema and every one of its declared properties. */
function schemaTargets(): readonly { readonly pointer: string; readonly node: JsonObject }[] {
  const schemas = schemasOf(loadDocument());
  return [
    ...schemas.map((schema) => ({ pointer: schema.pointer, node: schema.node })),
    ...schemas.flatMap((schema) => propertiesOf(schema).map((property) => ({ pointer: property.pointer, node: property.node }))),
  ];
}

/** Every way the given nodes' `x-source` declarations fail to resolve. */
function xSourceProblems(targets: readonly { readonly pointer: string; readonly node: JsonObject }[]): readonly string[] {
  return targets.flatMap((target) => failureOf(() => assertXSourceHolds(target.pointer, target.node)));
}

describe("every documented node traces to a line of code", () => {
  it("resolves every operation's x-source to the anchor it claims", () => {
    const problems = xSourceProblems(operationTargets());
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("resolves every schema's and every schema property's x-source the same way", () => {
    const problems = xSourceProblems(schemaTargets());
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("declares at least one schema, so the walk above is not vacuously green", () => {
    expect(schemasOf(loadDocument()).length).toBeGreaterThan(0);
  });

  it("names only repository sources in an x-source", () => {
    const values = [...operationTargets(), ...schemaTargets()].map((target) => target.node["x-source"]);
    expect(values.filter((value) => typeof value === "string" && !X_SOURCE_PATTERN.test(value))).toEqual([]);
  });
});

describe("the x-source checker can fail", () => {
  it("rejects a node whose cited line cannot carry its anchor", () => {
    const fabricated: JsonObject = { "x-source": "packages/api/src/host/api.ts:880", "x-source-anchor": "drift-pin-sentinel" };
    expect(() => assertXSourceHolds("#/fabricated", fabricated)).toThrow(/no longer contains/);
  });

  it("rejects a node with no x-source at all", () => {
    expect(() => assertXSourceHolds("#/fabricated", {})).toThrow(/invented field/);
  });
});
