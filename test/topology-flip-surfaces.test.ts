/**
 * @file T6a — the THREE SURFACES the zero-divergence number will be taken over, captured from ONE
 * staged run, and asserted for SHAPE only.
 *
 * ## What this file does NOT assert, on purpose
 *
 * It never asserts that the divergence between the bodies' edges and the log's fold is zero, or
 * that it is non-zero. That is T6b's claim, and stating it here would take the number BEFORE its
 * exemptions exist — the shape S6 forbids. What is pinned here is that the three surfaces exist,
 * are taken from the same compile, are normalized the same way, and that every population the
 * comparison will NOT look at is NAMED rather than dropped.
 *
 * ## Why the counts are PRINTED as one labelled line each
 *
 * A reader who sums three surfaces has built a fourth number nobody declared. One line per surface,
 * each labelled, keeps them separate by construction: BODIES is the pre-flip authority (the markdown
 * body parsed at read time), FOLD is the log alone, TABLES is the materialized derived state.
 *
 * ## Why FOLD equals TABLES is labelled AGREEMENT and not sufficiency
 *
 * Under the flip both sides of that boundary are the projection, so their equality says the
 * materialization is faithful — it says nothing about whether the log is complete (S8, verbatim:
 * `a diff between log and tables proves AGREEMENT, NEVER SUFFICIENCY`). The case title carries the
 * label so the number can never be quoted without it.
 *
 * ## Why the population predicate, and its exclusions, are asserted and not filtered away
 *
 * S5: `Anything the comparison does not look at must be named as excluded, on purpose, in the
 * record.` `P_stack` is fixed in the surface declaration (the projector's own `isWikiPageId`
 * guard), and this file checks it PARTITIONS each surface — kept plus excluded equals every row —
 * so a row can never disappear between the capture and the comparison.
 *
 * ## No case tolerates an absent database (F3, completed by T18)
 *
 * The five capture cases used to be `it.skipIf(!harness.reachable)`, which is a silent skip: a
 * Docker-less run was GREEN with five skips, printed no surface at all, and asserted that the
 * counts it does not carry had never been taken. The default here is now the opposite, and it is
 * the one `test/topology-flip-witnesses.test.ts` and `test/topology-flip-divergence.test.ts`
 * apply: {@link requireDatabase} FAILS the case when the database is absent, before any assertion
 * runs. Every one of the five exists to assert a SHAPE of a staged run, so a run is either the
 * shape or RED — never a quiet green with nothing printed. The one case that legitimately needs no
 * database (`P_stack BITES`) takes a hand-built surface and says so.
 *
 * The census that gates this SHAPE tree-wide — no collected test file may carry a no-database
 * `skipIf` beyond its frozen pre-existing inventory, and the three flip suites may carry none at
 * all — lives in `test/dimensions/wiki-projection-sole-writer.test.ts`, beside that file's other
 * repository-wide text census. It is NOT in `test/package-selection-union.test.ts`, which was
 * measured and refused: that file guards the union of task surfaces and asserts nothing about what a
 * test file CONTAINS, and a scanner placed there made it 425 lines against the 399 counted-line
 * limit — an eleventh `max-lines` excess this feature may not add.
 */
import { expect, it } from "vitest";

import { createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { useWikiCase } from "./fixtures/wiki-case.js";
import {
  countLineOf,
  captureSurfaces,
  isWikiPageId,
  pStackOf,
  stageFlipCorpus,
  UNNAMEABLE_PAGE_ID,
  type CapturedSurfaces,
  type TopologySurface,
} from "./fixtures/wiki-flip-surfaces.js";

const harness = await createKgPostgresHarness("wiki-flip-surfaces");
const rootOf = useWikiCase(harness, "wiki-flip-surfaces-");

/**
 * Refuse to continue without a database: a surface taken over no Stack proves nothing.
 *
 * Called at the TOP of every capture case, before any assertion, so an absent database is a
 * FAILURE that says why instead of a green suite that returned early and printed nothing (F3).
 */
function requireDatabase(): void {
  expect(harness.reachable, "no database reached this worker: the captured surface is void").toBe(
    true,
  );
}

/** Stage the corpus through the production seam and take all three surfaces of that one run. */
async function captured(): Promise<CapturedSurfaces> {
  const root = rootOf();
  await stageFlipCorpus({ harness, root });
  return await captureSurfaces({ harness, root });
}

it(
  "produces the three surfaces of ONE staged run, one labelled count line each",
  async () => {
    requireDatabase();
    const surfaces = await captured();
    // ONE labelled line each, in the order the record names the surfaces.
    console.log(countLineOf("BODIES", surfaces.bodies, surfaces.bodies.ghosts));
    console.log(countLineOf("FOLD", surfaces.fold));
    console.log(countLineOf("TABLES", surfaces.tables));

    // The population is non-empty on every surface, so no equality below can pass by comparing two
    // empty sets: the corpus's chain of links is the ordinary population all three describe.
    for (const [label, surface] of surfaceLines(surfaces)) {
      expect(surface.edges.length, `${label} holds edges`).toBeGreaterThan(0);
      expect(surface.nodes.length, `${label} holds nodes`).toBeGreaterThan(0);
    }
  },
);

it(
  "AGREEMENT, never sufficiency: the log's fold and the materialized tables hold the same topology",
  async () => {
    requireDatabase();
    const surfaces = await captured();
    // The ONE labelled number this case carries states what it proves: the projection is written
    // faithfully. It does NOT prove the log is complete, and no case here may claim that.
    console.log(`[AGREEMENT, not sufficiency] fold vs tables: ${JSON.stringify(compareFoldToTables(surfaces))}`);
    expect(surfaces.fold, "AGREEMENT (materialization is faithful), never SUFFICIENCY of the log")
      .toEqual(surfaces.tables);
  },
);

it(
  "reports BODIES' ghost population separately from its edges, and it is non-empty here",
  async () => {
    requireDatabase();
    const surfaces = await captured();
    console.log(countLineOf("BODIES", surfaces.bodies) + ` ghosts ${surfaces.bodies.ghosts.length}`);

    // A mention of a page that does not exist is a GHOST: a named population of its own, never an
    // edge, because the log has no event kind that could state it and the comparison must see the
    // two as different things.
    expect(surfaces.bodies.ghosts.length, "the corpus carries a mention of a page that does not exist")
      .toBeGreaterThan(0);
    const ghostEdges = surfaces.bodies.ghosts.map(([from, to]) => `${from} -> ${to}`);
    const bodyEdges = surfaces.bodies.edges.map(([from, to]) => `${from} -> ${to}`);
    expect(ghostEdges.filter((edge) => bodyEdges.includes(edge)), "no ghost edge is merged into the edge set")
      .toEqual([]);
    const nodeIds = new Set(surfaces.bodies.nodes);
    expect(ghostEdges.filter((edge) => nodeIds.has(edge.split(" -> ")[1]!)), "a ghost is not a node")
      .toEqual([]);
  },
);

it(
  "P_stack partitions every surface, and the excluded rows are the ones the predicate names",
  async () => {
    requireDatabase();
    const surfaces = await captured();
    for (const [label, surface] of surfaceLines(surfaces)) {
      const stacked = pStackOf(surface);
      console.log(countLineOf(`P_stack ${label}`, stacked.kept) + ` excluded edges ${stacked.counts.excludedEdges}`
        + ` excluded nodes ${stacked.counts.excludedNodes} named ${stacked.excluded.nodes.join(",") || "none"}`);

      // KEPT PLUS EXCLUDED is every row: an exclusion is a NAMED population, never a dropped one.
      expect(stacked.counts.edges + stacked.counts.excludedEdges, `${label}: every edge is kept or excluded`)
        .toBe(surface.edges.length);
      expect(stacked.counts.nodes + stacked.counts.excludedNodes, `${label}: every node is kept or excluded`)
        .toBe(surface.nodes.length);
      // And the excluded rows are EXACTLY the ones the predicate names — not a set chosen after the
      // fact to make the number look right.
      expect(stacked.excluded.edges, `${label}: the excluded edges are the rows P_stack names`)
        .toEqual(surface.edges.filter(([from]) => !isWikiPageId(from)));
      expect(stacked.excluded.nodes, `${label}: the excluded nodes are the rows P_stack names`)
        .toEqual(surface.nodes.filter((node) => !isWikiPageId(node)));
    }

    // NON-EMPTY on at least one surface, so the exclusion is a population that was measured rather
    // than an empty set that could not have been otherwise: the page whose stem carries a colon is a
    // row no event kind can name, and BODIES is the surface that still carries it.
    expect(pStackOf(surfaces.bodies).counts.excludedNodes, "BODIES names a row outside P_stack")
      .toBeGreaterThan(0);
    expect(pStackOf(surfaces.bodies).excluded.nodes).toEqual([UNNAMEABLE_PAGE_ID]);
  },
);

it(
  "keeps no validity instant in any captured payload, because a timestamp is not content",
  async () => {
    requireDatabase();
    const surfaces = await captured();
    const payload = JSON.stringify(surfaces);
    // The declaration excludes the VALUES of the validity marks: comparing them would make the
    // number depend on the wall clock. A surface is strings only, so no instant can hide in one.
    expect(payload, "no instant of any form appears in a captured payload")
      .not.toMatch(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/);
    expect(payload, "no validity mark is carried as a field").not.toMatch(/valid_?From|valid_?To|declared_?At|retired_?At/);
  },
);

it(
  "P_stack BITES: a row outside the predicate's directory is EXCLUDED, never silently kept",
  () => {
    // The filter's own reach, asserted without a corpus row: no production surface can carry such a
    // row (the projector guards both ends with this predicate), so a corpus that produced one would
    // have to be staged by hand — which is exactly what this task forbids. This case proves the
    // predicate is not a constant `true` that happens to keep everything.
    const foreign: TopologySurface = {
      edges: [["concepts/alpha", "concepts/beta"], ["queries/legacy", "concepts/beta"]],
      nodes: ["concepts/alpha", "entities/acme"],
    };
    const stacked = pStackOf(foreign);
    expect(stacked.excluded).toEqual({
      edges: [["queries/legacy", "concepts/beta"]],
      nodes: ["entities/acme"],
    });
    expect(stacked.kept).toEqual({ edges: [["concepts/alpha", "concepts/beta"]], nodes: ["concepts/alpha"] });
  },
);

/** The three surfaces under their labels, in the order the record names them. */
function surfaceLines(surfaces: CapturedSurfaces): [string, TopologySurface][] {
  return [["BODIES", surfaces.bodies], ["FOLD", surfaces.fold], ["TABLES", surfaces.tables]];
}

/** Which of the two compared sets differ, printed so an agreement is not a bare `true`. */
function compareFoldToTables(surfaces: CapturedSurfaces): { edges: number; nodes: number; same: boolean } {
  return {
    edges: surfaces.fold.edges.length,
    nodes: surfaces.fold.nodes.length,
    same: JSON.stringify(surfaces.fold) === JSON.stringify(surfaces.tables),
  };
}
