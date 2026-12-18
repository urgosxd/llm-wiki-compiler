/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/compared-surface-kinds.test.ts
 * @description `S35f`'s structural pin: the boundary's COMPARATOR KIND for every policy column must
 * match the class the policy declares for it — and the case the Manager named, *no `folded-state`
 * column is compared as existence*, is asserted by name.
 *
 * ## Why this is a test and not a paragraph
 *
 * `S35`'s mechanism was three columns compared as `is not null`: `updated_at`'s class, `detached_at` and
 * `retired_at`. Each was wall-clock stamped by the pre-flip writer, and each boolean is precisely why the
 * VALUE was never looked at — a comparison that asks "does it have a value" cannot surface "the value is
 * not the event's time". A sentence saying "compare the value" would be read past; this case reads the
 * DECLARATION (`column-policy.ts`) and the SURFACE (`compared-columns.ts`) and fails by name. It was
 * written with `(c)` and never before, so it was never committed red: before the widening it would have
 * failed on `ontology_entities.retired_at`, `ontology_relationships.retired_at`,
 * `entity_source_documents.detached_at` and `relationship_source_documents.detached_at`, all four of
 * which the surface compared as `mark`.
 *
 * ## What it does NOT prove, said here so it is not assumed
 *
 * A declaration can be honest and still be unused. This case proves the SURFACE'S declared kind agrees
 * with the POLICY; the proof that the SQL really compares the value is the mutation beside it in
 * `shadow-diff-validity.test.ts` — a closure instant MOVED by one second, which a boolean comparison
 * cannot see and which now reds the surface on the column that moved.
 */
import { describe, expect, it } from "vitest";

import { CLOCK_COLUMNS, COLUMN_POLICY, columnsOf } from "./column-policy.js";
import type { ColumnLabel, PolicyTable } from "./column-policy.js";
import {
  COMPARED_SURFACES,
  columnNames,
  requiredComparator,
  selectList,
} from "./compared-columns.js";
import type { ComparatorKind } from "./compared-columns.js";

/** The policy labels, in the declaration's order: a missing member is a compile error below. */
const LABELS: readonly ColumnLabel[] = [
  "folded-state",
  "event-clock",
  "writer-constant",
  "ceases-to-be-stored",
];

/** Every compared column, with the surface it belongs to and the policy column it reproduces. */
interface ComparedCell {
  readonly table: PolicyTable;
  readonly surface: string;
  readonly cell: string;
  readonly liveColumn: string;
  readonly comparator: ComparatorKind;
  /** The class the policy declares for the live column, or `undefined` when the policy is silent. */
  readonly label: ColumnLabel | undefined;
}

/** The compared surface, joined to the policy, as the population every case below reads. */
const CELLS: readonly ComparedCell[] = COMPARED_SURFACES.flatMap((surface) => {
  const table = surface.name === "nodes" ? "ontology_entities" : graphTableOf(surface.name);
  const declared = columnsOf(table);
  return surface.columns.map((column) => ({
    table,
    surface: surface.name,
    cell: column.name,
    liveColumn: column.liveColumn,
    comparator: column.comparator,
    label: declared.find((entry) => entry.column === column.liveColumn)?.label,
  }));
});

/** The graph table one compared surface reads, so the policy lookup is never a guess. */
function graphTableOf(surface: string): PolicyTable {
  return surface === "edges" ? "ontology_relationships" : surface === "entity-attribution"
    ? "entity_source_documents"
    : "relationship_source_documents";
}

describe("S35f: the boundary's comparator kind per policy column", () => {
  it("every label maps to a comparator kind, and the mapping is the one the class demands", () => {
    // The mapping itself, so a label added tomorrow cannot arrive with an implied comparator.
    const expected: Readonly<Record<ColumnLabel, ComparatorKind>> = {
      "folded-state": "value",
      "writer-constant": "value",
      "event-clock": "clock-rule",
      "ceases-to-be-stored": "null-expectation",
    };
    for (const label of LABELS) expect([label, requiredComparator(label)]).toEqual([label, expected[label]]);
  });

  it("no folded-state column is compared as existence — the case S35 names", () => {
    const folded = CELLS.filter((cell) => cell.label === "folded-state");
    // Non-vacuity: the class is not empty on the surface, so a green is not an empty population.
    expect(folded.length).toBeGreaterThan(20);
    const wrong = folded
      .filter((cell) => cell.comparator !== "value")
      .map((cell) => `${cell.table}.${cell.liveColumn} (${cell.surface}.${cell.cell}) is compared as "${cell.comparator}"`);
    expect(wrong).toEqual([]);
  });

  it("every compared policy column carries the comparator its class requires", () => {
    const policed = CELLS.filter((cell) => cell.label !== undefined);
    expect(policed.length).toBe(CELLS.length - 2);
    const wrong = policed
      .filter((cell) => cell.label !== undefined && cell.comparator !== requiredComparator(cell.label))
      .map((cell) => `${cell.table}.${cell.liveColumn}: policy says "${String(cell.label)}", surface compares "${cell.comparator}"`);
    expect(wrong).toEqual([]);
  });

});

describe("S35f: which columns the surface has to carry", () => {
  it("the four wall-time columns are ON the surface, compared by value, as INSTANTS on both sides", () => {
    // The concrete widening, named per column: a future edit that drops one of them from the surface
    // reds here instead of silently restoring the blindfold.
    const instants: readonly (readonly [string, string])[] = [
      ["nodes", "retired_at"],
      ["edges", "retired_at"],
      ["entity-attribution", "detached_at"],
      ["edge-attribution", "detached_at"],
    ];
    for (const [surface, column] of instants) {
      const compared = surfaceOf(surface).columns.find((candidate) => candidate.name === column);
      // Same-type by construction: `text` on both sides, rendered ISO-8601 UTC by each relation.
      expect([surface, compared?.comparator, compared?.type]).toEqual([surface, "value", "text"]);
      expect(selectList(surfaceOf(surface))).toContain(column);
    }
    // The surface has not quietly become the old one: `is not null` appears nowhere in a select list.
    for (const surface of COMPARED_SURFACES) {
      expect(columnNames(surface).every((name) => !name.endsWith("_is_null"))).toBe(true);
    }
  });

  it("the ONE unpoliced cell is the document's own mark, and it is the only `mark` on the surface", () => {
    // `stack_documents` is not one of the four policy tables and `DocumentForgotten` states a document
    // and no instant, so the fold holds a MEMBERSHIP. That is the whole justification for the only
    // `mark` comparator, and it is pinned as a closed list so a second one cannot join it quietly.
    const marks = CELLS.filter((cell) => cell.comparator === "mark");
    expect(marks.map((cell) => `${cell.table}.${cell.cell}<-${cell.liveColumn}`)).toEqual([
      "entity_source_documents.forgotten<-forgotten_at",
      "relationship_source_documents.forgotten<-forgotten_at",
    ]);
    expect(marks.every((cell) => cell.label === undefined)).toBe(true);
  });

});

describe("S35f: the classes the boundary leaves to the certificate", () => {
  it("the two classes the boundary does NOT compare are handled by their own rule, not by omission", () => {
    // `event-clock` is the certificate's `clock-rule` (`auditClocks` folds the capture's own log and
    // compares each instant against the fact that dates it), and `ceases-to-be-stored` is the
    // certificate's NULL expectation. Neither is on the boundary, and the population is derived:
    // every declared clock names a dating fact, and the one column left to the certificate as
    // `ceases-to-be-stored` is the log-only reason. `superseded_at` and `superseded_by` moved to
    // `folded-state` when `EdgeSuperseded` gave them a writer; they stay off every compared surface.
    const clocks = COLUMN_POLICY.flatMap((entry) =>
      entry.columns.filter((column) => column.label === "event-clock"),
    );
    expect(clocks).toHaveLength(12);
    expect(CLOCK_COLUMNS).toHaveLength(clocks.length);
    expect(CLOCK_COLUMNS.every((entry) => entry.clock !== undefined)).toBe(true);
    const superseded = COLUMN_POLICY.flatMap((entry) =>
      entry.columns
        .filter((column) => column.label === "ceases-to-be-stored")
        .map((column) => `${entry.table}.${column.column}`),
    );
    expect(superseded).toEqual(["ontology_relationships.superseded_reason"]);
    const compared = new Set(
      CELLS.filter((cell) => cell.label !== undefined).map((cell) => `${cell.table}.${cell.liveColumn}`),
    );
    for (const column of superseded) expect(compared.has(column)).toBe(false);
  });
});

/** One compared surface by name, from the one list that defines them. */
function surfaceOf(name: string) {
  const surface = COMPARED_SURFACES.find((candidate) => candidate.name === name);
  if (surface === undefined) throw new Error(`no compared surface is named "${name}"`);
  return surface;
}
