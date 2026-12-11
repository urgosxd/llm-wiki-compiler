/**
 * @file The PROJECTION concern of the reconcile-vs-projection window: what the projection HOLDS once
 * the log is folded, and what the READ MODEL (`wiki.pages.links`) states beside it.
 *
 * ## Three claims, and why each can fail on its own
 *
 *  - REBUILD DETERMINISM: two rebuilds of ONE log write the same BYTES, instants included, and the
 *    fold is a pure function of that log — a projection that wrote nothing cannot equal a second
 *    projection that wrote nothing, because the row count is asserted first.
 *  - THE CONDITIONAL CLOSE: `retireNode` ends the intervals it has, and nothing else. An edge INTO
 *    an alias the log never declared has no interval to end, so the projector closes nothing and the
 *    edge stays current; a fold that closed on EVERY merge would disagree with the projection here.
 *  - THE READ MODEL'S SIDE of the comparison: `wiki.pages.links` keeps every link of every
 *    non-orphaned page, and the F13 narrowing decides the TARGET of each one. The phantoms the rule
 *    removes are the read model's, and the rule's own values — the two edge sets, the exclusions and
 *    the membership — are asserted rather than described.
 *
 * ## Why this is a file of its own
 *
 * It was one half of `test/topology-reconcile-vs-projection.test.ts`, at 391 of the 399 non-comment
 * lines the house rule allows. The split is by CONCERN, not by width: what a run STATES in the log
 * (the reconcile's silence after a merge, the backstop's restatement of a deleted fact, the source's
 * volume, and the LOG side of the comparison) is `test/topology-reconcile.test.ts`'s; the setup both
 * halves stage is `test/fixtures/topology-window-suite.ts`'s.
 *
 * The F13 cases are the reason the split is a repair and not a tidy-up. `unnarrowed.differences`, on
 * the read model's side of the rule, shared ONE `it` with the comparison's LOG-side pins, so the
 * first failure aborted the rest: a mutation that narrowed the log side made this case name the
 * phantom row and left the two log-side pins unreachable. Each claim now has its own case, and each
 * therefore reports its own failure.
 *
 * ## When this file may skip
 *
 * Same conditions as the sibling database suites: `createKgPostgresHarness` throws the actionable
 * "no database" failure unless `LLMWIKI_TEST_ALLOW_NO_DATABASE=1`, and the cases below register
 * themselves as SKIPPED when the harness reports the database unreachable.
 */
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";

import { createEventStore } from "@repo/foundation/graph-events";

import { wikiPageId } from "../packages/wiki/src/dimensions/wiki/page-topology-identity.js";
import { loadWikiStreamVersions } from "../packages/wiki/src/dimensions/wiki/topology-events.js";
import {
  topologyWindowSuite,
  ALIAS,
  KEEPER,
  RETIRED,
  currentOf,
} from "./fixtures/topology-window-suite.js";

const suite = await topologyWindowSuite("wiki-projection");
const { db, stackId, reachable } = suite.registerLifecycle();

it.skipIf(!reachable)(
  "rebuilds the projection BYTE-IDENTICALLY twice over a log that holds a merge",
  async () => {
    await suite.stageCorpus();
    await suite.mergeAlias();

    await suite.rebuild();
    const first = await suite.rowFingerprint();
    // The rows, not the count: three rows — the two the merge closed and the one that survives —
    // so a projection that wrote nothing cannot equal a second projection that wrote nothing.
    expect(JSON.parse(first)).toHaveLength(3);

    const second = await suite.rebuild();
    expect(await suite.rowFingerprint(), "a second rebuild writes the same BYTES, instants included").toBe(first);
    // And the fold is a pure function of the log, which is why the bytes can be identical at all.
    expect(await suite.project(), "two folds of ONE log are the same projection").toEqual(second);
  },
);

it.skipIf(!reachable)(
  "closes a merge's incident edges ONLY where the projector does, and the fold agrees in both directions",
  async () => {
    // An edge INTO an alias the log never DECLARED. `retireNode` has no interval to end, so the
    // projector closes nothing and the edge stays current; a fold that closed on EVERY merge would
    // claim the edge is gone while the projection still holds it — a disagreement in the direction
    // this task must not introduce, and the reason the rule is conditional rather than absolute.
    await suite.inScope(async () => {
      // A DECLARED DELTA, because this page has no markdown anywhere in this corpus: the fixture knows
      // the edge the merge is about and holds no body to derive it from, so it states what it
      // established rather than inventing bytes (S4). The log holds nothing for the page yet, so
      // `held` contributes no edge of its own.
      await suite.port()({ slug: ALIAS, created: false, established: [KEEPER], withdrawn: [] });
    });
    await suite.mergeAlias();

    const projection = await suite.rebuild();
    expect(projection.links.map((row) => [row.fromPageId, row.toPageId, row.validTo === null])).toEqual([
      [wikiPageId(ALIAS), wikiPageId(KEEPER), true],
    ]);

    // The same question asked of the fold the EMITTER works from: for this log the two must name the
    // same current edge, or the next reconcile states a fact the projection does not need.
    const fold = await loadWikiStreamVersions(createEventStore(db), stackId);
    const held = [...fold.edges.values()]
      .filter((edge) => edge.valid)
      .map((edge) => [wikiPageId(edge.fromSlug), wikiPageId(edge.toSlug)] as const);
    expect(currentOf(projection), "the emitter's fold and the projector must agree edge for edge").toEqual([...held]);
  },
);

/**
 * ## F10, the pages side: a fact DELETED for a page the resolver was HANDED and did NOT rewrite
 *
 * This is the pages-side counterpart of the log-side tampering in `test/topology-reconcile.test.ts`,
 * and the claim is HEALING rather than volume: the fact is restated by the SOURCE on the next run,
 * unflagged, and the pages-side diff closes — which is what makes the criterion independent of the
 * backstop for that page. The page is handed and handed back unchanged, so no write stands in for
 * this run's own read.
 */
it.skipIf(!reachable)(
  "heals a fact DELETED from the log on a page it was HANDED and did NOT rewrite, and the SOURCE states it (F10)",
  async () => {
    await suite.stagePages();
    expect(await suite.resolveCorpus(), "no page is rewritten: the page below is handed and handed back").toBe(0);
    const intact = await suite.pagesSideDiff();
    expect(intact.differences, "the log's topology and wiki.pages.links agree in both directions").toEqual([]);
    // And the narrowing is a NO-OP on this corpus, which is what keeps the empty diff above from
    // being a phantom the rule quietly removed: nothing here names a retired identity (F13).
    expect(intact.pages.excluded, "no link here names a retired identity, so the narrowing removed nothing")
      .toEqual([]);

    // THE TAMPERING, on a page the resolver was HANDED and did NOT rewrite: every run hands this page
    // to the gate, and its composed body equals the stored one, so nothing is ever written for it and
    // the backstop is no longer the mechanism that answers for it.
    await db.execute(sql`
      delete from public.graph_events
      where stack_id = ${stackId}::uuid and graph_kind = 'wiki' and stream_kind = 'edge'
        and event_type = 'LinkEstablished'
        and payload->>'fromPageId' = ${wikiPageId("alpha-topic")}
        and payload->>'toPageId' = ${wikiPageId("beta-topic")}
    `);
    const broken = await suite.pagesSideDiff();
    console.log(
      `[topology-diff] pages side, after DELETING alpha→beta from the log: pages.links=${broken.pages.links} edge(s), ` +
        `page_links=${broken.log.length} current edge(s) | targets_excluded=${broken.pages.excluded.length} | ` +
        `pages_not_in_log=${broken.differences.filter((row) => row.direction === "pages_not_in_log").length} | ` +
        `rows=${JSON.stringify(broken.differences)}`,
    );
    expect(broken.differences, "the deleted fact is visible on the pages side").toEqual([
      { direction: "pages_not_in_log", edge: `${wikiPageId("alpha-topic")} -> ${wikiPageId("beta-topic")}` },
    ]);

    // THE HEAL, and the SOURCE is what states it: the same page handed to the same gate, whose
    // approved link set differs from the log's by exactly the fact that was deleted. Unflagged — a
    // BACKFILL would mean the tables had answered for the page instead of this run's own read.
    expect(await suite.resolveCorpus(), "still no write, so the fact is about a body nobody changed").toBe(0);
    expect((await suite.edgeFacts()).at(-1), "the SOURCE states the deleted edge again, unflagged")
      .toEqual(["LinkEstablished", `${wikiPageId("alpha-topic")} -> ${wikiPageId("beta-topic")}`, false]);
    const healed = await suite.pagesSideDiff();
    console.log(
      `[topology-diff] pages side, after the healing run: pages.links=${healed.pages.links} edge(s), ` +
        `page_links=${healed.log.length} current edge(s) | targets_excluded=${healed.pages.excluded.length} | ` +
        `pages_not_in_log=${healed.differences.filter((row) => row.direction === "pages_not_in_log").length} | ` +
        `rows=${JSON.stringify(healed.differences)}`,
    );
    expect(healed.differences, "the tampered log is indistinguishable from an intact one, on the pages side").toEqual([]);
  },
  180_000,
);

/**
 * ## F13: the narrowing narrows the TARGET set, and never the population it is checked against
 *
 * A link to a RETIRED identity lives in `wiki.pages.links` and never in the log — the identity is
 * absent from the resolver's index, so a mention naming it resolves to nothing and is not an edge
 * (S6, D3) — while the rendered artefact keeps naming it (D1). That is F13's phantom: a pages-side
 * comparison counting every link reports `pages_not_in_log` forever over a corpus holding one.
 *
 * The repair narrows the pages side's TARGETS, by the same rule the resolver's index is built with.
 * The case below pins the READ MODEL's half as VALUES — the edge set the one implementation returns
 * WITH the rule and WITHOUT it, and what the rule excluded — and the phantom row it removes is the
 * case after it. The half the rule may NOT touch, the log side, is
 * `test/topology-reconcile.test.ts`'s.
 */
it.skipIf(!reachable)(
  "narrows the TARGET set on the PAGES side: the rule's two edge sets, what it excluded, its membership (F13)",
  async () => {
    await suite.stageRetirementCorpus();
    const narrowed = await suite.pagesSideDiff(true);
    const unnarrowed = await suite.pagesSideDiff(false);
    console.log(
      `[topology-diff] F13: membership=${JSON.stringify(narrowed.pages.membership)} | ` +
        `without_narrowing pages=${JSON.stringify(unnarrowed.pages.edges)} | ` +
        `with_narrowing pages=${JSON.stringify(narrowed.pages.edges)} excluded=${JSON.stringify(narrowed.pages.excluded)}`,
    );
    const source = wikiPageId(RETIRED.source);
    const member = wikiPageId(RETIRED.member);
    const stale = wikiPageId(RETIRED.stale);
    const phantom = wikiPageId(RETIRED.phantom);

    // THE PIN: the SET the one implementation produces, in both states. Edges come back ordered by
    // the label the comparison states them in, so the value below is exactly what it returns.
    expect(unnarrowed.pages.edges, "without the rule, every link the read model holds is topology")
      .toEqual([[source, member], [source, phantom], [source, stale]]);
    expect(narrowed.pages.edges, "with the rule, only a link to an index MEMBER is topology")
      .toEqual([[source, member]]);
    // And what the rule threw away is a counted, printed fact rather than a silence.
    expect(narrowed.pages.excluded, "the retired targets, named").toEqual([[source, phantom], [source, stale]]);
    expect(narrowed.pages.membership, "the rule's own value: both members, neither retired identity")
      .toEqual([RETIRED.source, RETIRED.member]);
  },
  60_000,
);

it.skipIf(!reachable)(
  "reports the PHANTOM as `pages_not_in_log` without the rule, the row the narrowing exists to remove (F13)",
  async () => {
    await suite.stageRetirementCorpus();
    const unnarrowed = await suite.pagesSideDiff(false);
    const source = wikiPageId(RETIRED.source);
    const phantom = wikiPageId(RETIRED.phantom);
    console.log(
      `[topology-diff] F13, differences without the rule: pages=${JSON.stringify(unnarrowed.pages.edges)} ` +
        `rows=${JSON.stringify(unnarrowed.differences)}`,
    );
    // F13 MEASURED: the phantom exists in the read model alone.
    expect(unnarrowed.differences, "the phantom the narrowing exists to remove").toEqual([
      { direction: "pages_not_in_log", edge: `${source} -> ${phantom}` },
    ]);
  },
  60_000,
);
