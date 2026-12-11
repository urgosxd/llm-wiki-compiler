/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/catalog-compared.test.ts
 * @description S31's pin: the CLASSIFICATION FAMILY is compared, so a projection that loses it cannot be
 * green — and the loss is attributed to the columns that moved, with B2's narrow scope at `0/0`.
 *
 * ## Why this case exists at all
 *
 * The family was EXCLUDED from B2 by insulation and left undeclared by genesis, so a projection rebuilt
 * from a genesis log lost nine (nodes) / ten (edges) columns with the boundary reporting empty. "The
 * boundary is blind to them" is the boundary's defect, not an excuse: invisible loss on rebuild is the one
 * class this feature exists to make impossible. Both halves are closed now — genesis states the decision
 * (`NodeClassificationRecorded` / `EdgeClassificationRecorded`, S31) and the surface compares it (vintage
 * `catalog`).
 *
 * ## What is asserted, and by which instrument
 *
 * The corruption is in the FOLD (a `ProjectionStep`), not in the tables: the question is whether a
 * projection that disagrees with the rows can stay green. Two instruments answer two halves of it:
 *
 * - the **shadow diff** measures both scopes, so the red is attributable — the widened surface reports the
 *   rows, B2's narrow surface stays `0/0` because the family is outside it;
 * - the **replay writer** reports one count per compared COLUMN, which is what makes the red NAME the
 *   columns instead of only counting rows.
 */
import { afterAll, expect, it } from "vitest";

import { COMPARED_SURFACES, columnNames } from "./compared-columns.js";
import type { ComparedSurface } from "./compared-columns.js";
import { describeReplay, replayAgainstLive } from "./replay-writer.js";
import { measureShadowDiff, oneForgedCatalog, oneForgedClassificationState } from "./shadow-diff.js";
import type { ShadowDiff, SurfaceDiff } from "./shadow-diff.js";
import { shadowFixtureContext } from "./shadow-emission-harness.js";
import { writeAllWritersCorpus } from "./writer-corpus-harness.js";

/** This process's database, its driver and the skip gate the database-backed cases share. */
const context = await shadowFixtureContext("The catalog comparison suite needs a Postgres database.");
const { driver, skipped } = context;

afterAll(async () => {
  await context.dropFixtures();
});

/** The nine node columns one catalog decision carries, in the order a sorted list prints them. */
const NODE_FAMILY = [
  "canonical_type",
  "catalog_version",
  "classification_state",
  "classifier_version",
  "jev_choice",
  "jev_confidence",
  "jev_model",
  "jev_top_probability",
  "support_state",
] as const;

/** The same nine, plus the edge table's `compatibility` — ten cells on every edge decision. */
const EDGE_FAMILY = [
  "canonical_type",
  "catalog_version",
  "classification_state",
  "classifier_version",
  "compatibility",
  "jev_choice",
  "jev_confidence",
  "jev_model",
  "jev_top_probability",
  "support_state",
] as const;

/** The names of the compared columns a corruption actually moved, sorted so the expectation is stable. */
function moved(
  columns: readonly { readonly column: string; readonly differs: number }[],
): readonly string[] {
  return columns
    .filter((column) => column.differs !== 0)
    .map((column) => column.column)
    .sort();
}

/** The empty side of a surface: no row in the projection the tables lack, and none the other way. */
const NO_ROWS = {
  logNotInTable: { count: 0, sample: expect.any(Array) as readonly string[] },
  tableNotInLog: { count: 0, sample: expect.any(Array) as readonly string[] },
};

/** The compared surface's name, and the key the diff reports it under (which is camel-cased). */
const DIFF_KEY = {
  nodes: "nodes",
  edges: "edges",
  "entity-attribution": "entityAttribution",
  "edge-attribution": "edgeAttribution",
} as const satisfies Record<string, keyof ShadowDiff>;

/** One surface of a diff, by the name the compared surfaces use. */
function surfaceOf(diff: ShadowDiff, name: ComparedSurface["name"]): SurfaceDiff {
  return diff[DIFF_KEY[name]];
}

/**
 * Require every surface of one scope to be empty, in both directions.
 *
 * @param diff - The scope's diff.
 * @param label - Which scope, for the failure message.
 */
function expectAllEmpty(diff: ShadowDiff, label: string): void {
  for (const surface of COMPARED_SURFACES) {
    expect(surfaceOf(diff, surface.name), `${label} ${surface.name}`).toEqual(NO_ROWS);
  }
}

it.skipIf(skipped)(
  "the catalog family is COMPARED: a corrupted fold reds that surface, narrow stays 0/0 (S31)",
  async () => {
    const { stackId } = await writeAllWritersCorpus(context.url, driver);
    const honest = await measureShadowDiff(context.url, stackId);
    const forged = await measureShadowDiff(context.url, stackId, oneForgedCatalog);

    // NON-VACUITY: the honest corpus agrees on BOTH scopes, so the red below is the corruption and not a
    // corpus that already disagreed.
    expectAllEmpty(honest.diff, "widened");
    expectAllEmpty(honest.narrow, "narrow");

    // The corrupted fold disagrees with the rows on the two surfaces that hold a catalog decision.
    expect(surfaceOf(forged.diff, "nodes")).toEqual({
      logNotInTable: { count: 1, sample: expect.any(Array) },
      tableNotInLog: { count: 1, sample: expect.any(Array) },
    });
    expect(surfaceOf(forged.diff, "edges")).toEqual({
      logNotInTable: { count: 1, sample: expect.any(Array) },
      tableNotInLog: { count: 1, sample: expect.any(Array) },
    });

    // ATTRIBUTION: B2's narrow scope cannot see the family, so it stays empty — the red belongs to the
    // columns the widening added, not to the surface as a whole.
    expectAllEmpty(forged.narrow, "narrow");
  },
);

it.skipIf(skipped)(
  "the per-column report NAMES every catalog column the corruption moved (S31)",
  async () => {
    const { stackId } = await writeAllWritersCorpus(context.url, driver);
    const report = await replayAgainstLive(context.url, [stackId], oneForgedCatalog);
    const nodes = report.surfaces.find((surface) => surface.surface === "nodes");
    const edges = report.surfaces.find((surface) => surface.surface === "edges");
    if (nodes === undefined || edges === undefined) throw new Error("the report omits a surface");
    console.log(
      report.surfaces
        .map(
          (surface) =>
            `${surface.surface}: ${String(surface.logNotInTable)}/${String(surface.tableNotInLog)}`,
        )
        .join(" | "),
    );

    // The family, column by column: the forged decision moves all nine on the node and all ten on the edge
    // (the edge table's `compatibility` included), and NOTHING else on either surface.
    expect(moved(nodes.columns)).toEqual([...NODE_FAMILY]);
    expect(moved(edges.columns)).toEqual([...EDGE_FAMILY]);
    // The report still compares every column of the surface: a column that reached zero by leaving the
    // report is the failure mode the per-column count exists to prevent.
    const nodeSurface = COMPARED_SURFACES.find((surface) => surface.name === "nodes");
    if (nodeSurface === undefined) throw new Error("the compared surfaces no longer declare nodes");
    expect(nodes.columns.map((column) => column.column)).toEqual([...columnNames(nodeSurface)]);
  },
);

/**
 * S33's pin: `classification_state` is the ONE family column a birth declaration states, so the trap the
 * Manager named three times is sharpest here — minting it without comparing it would be the answer
 * without the check. The corruption moves that column and nothing else, so the red is attributable.
 */
it.skipIf(skipped)(
  "forging ONLY `classification_state` reds both graph surfaces, narrow stays 0/0 (S33)",
  async () => {
    const { stackId } = await writeAllWritersCorpus(context.url, driver);
    const honest = await measureShadowDiff(context.url, stackId);
    const forged = await measureShadowDiff(context.url, stackId, oneForgedClassificationState);

    // NON-VACUITY: the same corpus agrees on BOTH scopes before the corruption.
    expectAllEmpty(honest.diff, "widened");
    expectAllEmpty(honest.narrow, "narrow");
    for (const name of ["nodes", "edges"] as const) {
      expect(surfaceOf(forged.diff, name), name).toEqual({
        logNotInTable: { count: 1, sample: expect.any(Array) },
        tableNotInLog: { count: 1, sample: expect.any(Array) },
      });
    }
    // ATTRIBUTION: the column is outside B2's narrow surface, so the red belongs to the widening that
    // put `classification_state` there and to nothing else on the row.
    expectAllEmpty(forged.narrow, "narrow");
  },
);

it.skipIf(skipped)(
  "the per-column report NAMES `classification_state` and nothing else (S33)",
  async () => {
    const { stackId } = await writeAllWritersCorpus(context.url, driver);
    const report = await replayAgainstLive(context.url, [stackId], oneForgedClassificationState);
    console.log(describeReplay(report));

    const nodes = report.surfaces.find((surface) => surface.surface === "nodes");
    const edges = report.surfaces.find((surface) => surface.surface === "edges");
    if (nodes === undefined || edges === undefined) throw new Error("the report omits a surface");
    // ONE column, on both tables: forging the state moved no other cell of the family.
    expect(moved(nodes.columns)).toEqual(["classification_state"]);
    expect(moved(edges.columns)).toEqual(["classification_state"]);
    // And the column is still REPORTED beyond the corruption: a zero reached by leaving the report is
    // the failure mode the per-column count exists to prevent.
    const nodeSurface = COMPARED_SURFACES.find((surface) => surface.name === "nodes");
    if (nodeSurface === undefined) throw new Error("the compared surfaces no longer declare nodes");
    expect(nodes.columns.map((column) => column.column)).toEqual([...columnNames(nodeSurface)]);
  },
);
