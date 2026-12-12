/**
 * @file T11 — the flip's MISSING WRITE SIDE: the compile seam must MATERIALIZE the projection it
 * derives its facts from, in the same transaction that appended them.
 *
 * ## The finding this file was written for
 *
 * The flip made the log authoritative and the two `wiki.page_*` tables derived state written only by
 * the projector (`topology-projection.ts`, `projectWikiTopology` / `rebuildWikiPageLinks`). Nothing
 * in production ever CALLED the projector: measured by an independent verifier, `grep -rn
 * "rebuildWikiPageLinks"` over `packages/` returns no call site, only doc-block mentions. So on a real
 * Stack the log gained facts and the tables stayed empty, and every surface that READS the projection
 * degraded: `buildViewerSnapshot` served `{ available: true, nodes: [2 pages], edges: [] }` over a
 * corpus whose log held the edge, and therefore `graphSummary()` published a zero edge count the run
 * had computed the answer for, and `buildContextPack` never earned a `graph-neighbor` reason.
 *
 * The witnesses could not see it, and that is why it survived: `stageFlipCorpus` called the projector
 * BY HAND after the seam (L8/L10), so the fixture was doing production's job. This file stages through
 * the PRODUCTION seam ONLY — no fixture-side rebuild, no hand-inserted row — and asks the two
 * questions production must answer for itself.
 *
 * ## What the two assertions are, and why exactly these two
 *
 * 1. `wiki.page_links` holds at least one CURRENT row for this Stack: the projection was written.
 * 2. `buildViewerSnapshot` serves a graph with at least one edge: the surface the flip DELIVERED reads
 *    the row the seam wrote, so the write side is wired to the read side rather than merely present.
 *
 * Both are stated as `> 0` and never as an exact count, because the corpus's exact population is
 * T6a's and T6b's claim (their printed numbers) and this file's subject is whether the materialization
 * HAPPENS at all. The corpus is T6a's own, so nothing here invents a second population to measure.
 *
 * Serves S3 (`the graph surface is derived state written ONLY by the projector`) and S15 (`keep
 * working wherever a projection exists` — on a real Stack, that must be always).
 *
 * ## No wall clock, no external service, nothing left behind
 *
 * Counts are asserted and no duration is. The corpus root is `mkdtemp` outside the worktree and
 * `useWikiCase`'s teardown removes it per case.
 */
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";

import { createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { useWikiCase } from "./fixtures/wiki-case.js";
import { stageFlipCorpus } from "./fixtures/wiki-flip-surfaces.js";
import { buildViewerSnapshot } from "../packages/wiki/src/viewer/snapshot.js";
import type { StackAuthority } from "../packages/wiki/src/dimensions/stack-authority.js";

const harness = await createKgPostgresHarness("wiki-topology-materialized-by-production");
const rootOf = useWikiCase(harness, "wiki-topology-materialized-");

/** The environment naming the Stack these cases build: what production passes at boot. */
const ENV = { AKS_STACK_ID: harness.stackId, AKS_DATABASE_URL: harness.url };

/** The authority that same boot resolved, handed to the snapshot as its sibling reads take it. */
const AUTHORITY: StackAuthority = { kind: "stack", stackId: harness.stackId };

const MATERIALIZED_CASE =
  "materializes the projection in the compile seam, so a real Stack is served the graph it stated";

it(MATERIALIZED_CASE, async () => {
  expect(harness.reachable, "no database reached this case: the seam's write side is void").toBe(true);
  const root = rootOf();
  // THE PRODUCTION PATH AND NOTHING ELSE: the sink, the resolution seam and the real emitter. No
  // fixture-side `rebuildWikiPageLinks`, so the only thing that can fill `wiki.page_links` below is
  // production itself.
  await stageFlipCorpus({ harness, root });
  const current = (await harness.db.execute(sql`
    select 1 from wiki.page_links
    where stack_id = ${harness.stackId}::uuid and valid_to is null
  `)) as unknown as readonly unknown[];
  expect(
    current.length,
    "the seam materialized the projection it emitted facts into: a current row for every edge the log states",
  ).toBeGreaterThan(0);
  const snapshot = await buildViewerSnapshot(root, ENV, AUTHORITY);
  expect(snapshot.graph.available, "the viewer read a projection, so it serves a graph").toBe(true);
  expect(
    snapshot.graph.edges.length,
    "and the edge the log states is the edge the graph serves, with no fixture between them",
  ).toBeGreaterThan(0);
});
