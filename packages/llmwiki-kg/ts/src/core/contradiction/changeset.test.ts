/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/changeset.test.ts
 * @description The compile change set: entity row ids, deduplicated, in a
 * deterministic order that cannot remember how the Map was filled (S1, S5).
 *
 * WHY THIS FILE EXISTS. A change set is the ONLY thing that keeps this engine
 * from reading the whole knowledge graph, so the three ways it can silently go
 * wrong are the three tests below care about. Reading the map's KEYS instead of
 * its values would hand the retriever folded entity NAMES, which are strings too
 * — so every lookup would return nothing and the engine would report "no
 * contradiction" for an entire ingest instead of failing. Inheriting insertion
 * order would make the touched list depend on the order consolidation happened to
 * visit entities, so two runs over the same graph would produce two different
 * change sets and any snapshot of one would be unreviewable. And an id appearing
 * under two names is the normal case, not the exception: consolidation folds
 * aliases onto one row, so an undeduplicated set would report the same entity
 * twice and double the neighbourhood it retrieves over.
 *
 * `writtenRelationships` is carried through unchanged and nothing here consults
 * it. There is deliberately NO "deleted" assertion: S5 records that deletions are
 * not obtainable from the compile seam, so a test for them would be a test of an
 * invented field.
 */

import { describe, expect, it } from "vitest";

import { graphChangeFromCompile } from "./changeset.js";

describe("graphChangeFromCompile: reading the map", () => {
  it("takes the map's VALUES, which are entity row ids, and not its keys (C1)", () => {
    const entityIds = new Map([
      ["Ada Lovelace", "4f1c"],
      ["Charles Babbage", "9a02"],
    ]);

    const change = graphChangeFromCompile({ entityIds, writtenRelationships: 7 }, "stack-1");

    expect(change.touchedEntityIds).toEqual(["4f1c", "9a02"]);
    expect(change.touchedEntityIds).not.toContain("Ada Lovelace");
  });

  it("orders the ids by code unit, whatever order the map was filled in (C2)", () => {
    const ascending = new Map([
      ["a", "e1"],
      ["b", "e2"],
      ["c", "e3"],
    ]);
    const shuffled = new Map([
      ["c", "e3"],
      ["a", "e1"],
      ["b", "e2"],
    ]);

    const first = graphChangeFromCompile({ entityIds: ascending, writtenRelationships: 0 }, "stack-1");
    const second = graphChangeFromCompile({ entityIds: shuffled, writtenRelationships: 0 }, "stack-1");

    expect(first.touchedEntityIds).toEqual(["e1", "e2", "e3"]);
    expect(second.touchedEntityIds).toEqual(first.touchedEntityIds);
  });

  it("collapses two folded names that resolved to the same entity row (C3)", () => {
    const entityIds = new Map([
      ["Ada Lovelace", "e2"],
      ["Ada", "e2"],
      ["Charles Babbage", "e1"],
    ]);

    const change = graphChangeFromCompile({ entityIds, writtenRelationships: 3 }, "stack-1");

    expect(change.touchedEntityIds).toEqual(["e1", "e2"]);
  });
});

describe("graphChangeFromCompile: the rest of the compile's report", () => {
  it("carries writtenRelationships and stackId through unchanged (C4)", () => {
    const change = graphChangeFromCompile(
      { entityIds: new Map([["a", "e1"]]), writtenRelationships: 42 },
      "stack-alpha",
    );

    expect(change.writtenRelationships).toBe(42);
    expect(change.stackId).toBe("stack-alpha");
  });

  it("yields an empty array, not undefined, for a compile that touched nothing (C5)", () => {
    const change = graphChangeFromCompile({ entityIds: new Map(), writtenRelationships: 0 }, "stack-1");

    expect(change.touchedEntityIds).toEqual([]);
  });
});
