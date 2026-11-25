/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/neighbourhood.test.ts
 * @description The neighbourhood port and its row projection: snake_case database
 * columns become the camelCase edge, a SQL `NULL` becomes an ABSENT name, and the
 * rows keep the order and the duplicates the database returned (S1, S9).
 *
 * WHY THIS FILE EXISTS. A `NULL` in `from_name` or `to_name` is the ordinary case —
 * the loader's join may not resolve a label — and the dangerous transcription is
 * `String(null)` or `"null"`, which type-checks, reads as a name, and quietly turns
 * every fallback in the normalizer into dead code. That is why G2 asserts the
 * absence through the NORMALIZER's own output as well as through the field: the
 * table row is only useful if the fallback downstream actually fires.
 *
 * G3 is the other silent failure: a loader that sorted or de-duplicated would make
 * the engine's output a property of this projection instead of a property of the
 * graph, and two runs over the same rows could then disagree.
 */

import { describe, expect, it } from "vitest";

import { normalizeEdge } from "./normalize.js";
import { toRelationshipEdges } from "./neighbourhood.js";
import type { NeighbourhoodRow } from "./neighbourhood.js";

const STACK = "stack-1";

/** One row as the database returns it, with the endpoint names optional. */
function row(overrides: Partial<NeighbourhoodRow> = {}): NeighbourhoodRow {
  return {
    id: "rel-1",
    from_entity_id: "ent-ada",
    to_entity_id: "ent-engine",
    type: "works_at",
    ...overrides,
  };
}

describe("toRelationshipEdges: the row projection (S1, S9)", () => {
  it("maps the snake_case columns to the camelCase edge and injects the stack", () => {
    const named = row({ from_name: "Ada Lovelace", to_name: "Analytical Engine" });

    const [edge] = toRelationshipEdges([named], STACK);

    expect(edge).toEqual({
      id: "rel-1",
      stackId: STACK,
      fromEntityId: "ent-ada",
      toEntityId: "ent-engine",
      type: "works_at",
      fromName: "Ada Lovelace",
      toName: "Analytical Engine",
    });
  });

  it("turns a null endpoint name into an absent one, so the normalizer falls back", () => {
    const unnamed = row({ from_name: null, to_name: null });

    const edges = toRelationshipEdges([unnamed], STACK);

    expect(edges[0]?.fromName).toBeUndefined();
    expect(edges[0]?.toName).toBeUndefined();
    expect(edges.map((edge) => normalizeEdge(edge, STACK).statement)).toEqual([
      "ent-ada works_at ent-engine",
    ]);
  });

  it("preserves input order and keeps duplicate rows", () => {
    const rows = [row({ id: "rel-2" }), row(), row()];

    const edges = toRelationshipEdges(rows, STACK);

    expect(edges.map((edge) => edge.id)).toEqual(["rel-2", "rel-1", "rel-1"]);
  });
});
