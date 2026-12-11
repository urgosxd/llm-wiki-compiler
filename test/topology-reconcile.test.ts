/**
 * @file The RECONCILE concern of the reconcile-vs-projection window: what a run STATES in the wiki
 * log, and what it must NOT state.
 *
 * ## The defect this file is the red line for
 *
 * `ConceptMerged` ends the alias page's identity, and the PROJECTOR acts on that: `retireNode` in
 * `topology-projection.ts` closes every interval incident to the alias, so `wiki.page_links` stops
 * holding those edges as current the moment the merge is in the log. The fold the EMITTER works
 * from (`loadWikiStreamVersions`, `topology-events.ts`) reads the same log and, before T13, tracked
 * only the two link events — so the merge closed an edge in the projection that the log's own fold
 * still reported as held. The next reconciliation then "repaired" a difference that did not exist
 * and appended a `LinkWithdrawn` for each incident edge the merge had already closed.
 *
 * That is the failure class no diff compares. The topology stayed RIGHT and the diff stayed EMPTY,
 * because both sides were right; only the LOG drifted, gaining a fact that justifies nothing. So the
 * first case asserts ABSENCE, not equality: after a merge the next reconcile over the same index
 * appends ZERO rows of any type.
 *
 * WHY THE ABSENCE IS NOT VACUOUS. A reconcile that stated nothing because the log held nothing
 * would pass the same assertion. So the case first asserts the POPULATION: the log holds the
 * incident edges' `LinkEstablished` facts and no withdrawal for either, and the projection holds
 * them CLOSED with their rows intact.
 *
 * ## Why this is a file of its own
 *
 * It was one half of `test/topology-reconcile-vs-projection.test.ts`, at 391 of the 399 non-comment
 * lines the house rule allows. The split is by CONCERN, not by width: the projection's own claims
 * (byte-identical rebuilds, the conditional close, and the READ-MODEL side of the comparison,
 * including the narrowing's pages side) live in `test/topology-projection.test.ts`, and the setup
 * both halves stage lives in `test/fixtures/topology-window-suite.ts`.
 *
 * The two F13 cases at the end are the reason the split is a repair and not a tidy-up. The LOG side
 * of the comparison and the difference it leaves visible shared ONE `it` with the pages-side pins,
 * so the first failure aborted the rest and a mutation that narrowed the log side named the wrong
 * pin. Each claim now has its own case, and each therefore reports its own failure.
 *
 * ## When this file may skip
 *
 * Same conditions as the sibling database suites: `createKgPostgresHarness` throws the actionable
 * "no database" failure unless `LLMWIKI_TEST_ALLOW_NO_DATABASE=1`, and the cases below register
 * themselves as SKIPPED when the harness reports the database unreachable.
 */
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";

import { wikiPageId } from "../packages/wiki/src/dimensions/wiki/page-topology-identity.js";
import {
  topologyWindowSuite,
  ALIAS,
  CANONICAL,
  CORPUS,
  KEEPER,
  POST_MERGE_INDEX,
  RETIRED,
  STAGED_INDEX,
  currentOf,
  diffOf,
  indexEdges,
} from "./fixtures/topology-window-suite.js";

const suite = await topologyWindowSuite("wiki-reconcile");
const { db, stackId, reachable } = suite.registerLifecycle();

it.skipIf(!reachable)(
  "states NOTHING on the reconcile AFTER a merge, because the merge already closed its edges",
  async () => {
    await suite.stageCorpus();
    await suite.mergeAlias();

    // THE POPULATION FIRST, because an absence over an empty log proves nothing. The log holds the
    // three establishments and the merge, and NOT one withdrawal: the two edges incident to the
    // alias were closed by the MERGE, in the projector, and the log never said anything about it.
    expect(await suite.tally()).toEqual({ ConceptDeclared: 3, ConceptMerged: 1, LinkEstablished: 3 });

    // And the projection really acted on the merge: both incident intervals are CLOSED — in either
    // direction — while their rows survive as history, and the edge the merge does not touch stays
    // current. So the topology is right; the question is only what the log says next.
    const afterMerge = await suite.rebuild();
    expect(afterMerge.links.map((row) => [row.fromPageId, row.toPageId, row.validTo === null])).toEqual([
      [wikiPageId(KEEPER), wikiPageId(CANONICAL), true],
      [wikiPageId(KEEPER), wikiPageId(ALIAS), false],
      [wikiPageId(ALIAS), wikiPageId(KEEPER), false],
    ]);

    // THE COMPARISON the task asks for, both directions, with both populations printed so an empty
    // result cannot be an empty comparison: the CURRENT edge set of the projection derived from the
    // log against the index's resolved set.
    const index = indexEdges(POST_MERGE_INDEX);
    const projected = currentOf(await suite.project());
    const differences = diffOf(projected, index);
    console.log(
      `[reconcile-vs-projection] after the merge: index=${index.length} edge(s), ` +
        `page_links=${projected.length} current edge(s) | ` +
        `log_not_in_index=${differences.filter((row) => row.direction === "log_not_in_index").length} | ` +
        `index_not_in_log=${differences.filter((row) => row.direction === "index_not_in_log").length} | ` +
        `rows=${JSON.stringify(differences)}`,
    );
    expect(projected, "both sides must hold the surviving edge, so the agreement is not vacuous").toEqual([
      [wikiPageId(KEEPER), wikiPageId(CANONICAL)],
    ]);
    expect(differences, "the log's topology and the index must agree in both directions").toEqual([]);

    // THE ADVISORY-B ASSERTION: the NEXT reconcile over the SAME index appends ZERO rows of ANY
    // type, and in particular NO LinkWithdrawn for the two edges the merge already closed.
    const before = await suite.tally();
    await suite.inScope(async () => {
      await suite.port().reconcile({ pages: POST_MERGE_INDEX });
    });
    const after = await suite.tally();
    expect(after, "a reconcile over a log the merge already accounts for must append nothing").toEqual(before);
    expect(after.LinkWithdrawn ?? 0, "no redundant withdrawal for an edge the merge closed").toBe(0);
  },
);

it.skipIf(!reachable)(
  "RE-ESTABLISHES an edge fact DELETED from the log, which is exactly the tampering a healed diff hides",
  async () => {
    await suite.stageCorpus();
    await suite.rebuild();
    const index = indexEdges(STAGED_INDEX);
    expect(index, "the index states the corpus's three edges, so the comparison is not vacuous").toHaveLength(3);

    // TAMPERING, with the population named: NOTHING in this case rewrites a page — the corpus was
    // stated through the production port — and one establishment is deleted from the log directly.
    // This is the shape a lost or rolled-back fact leaves, and the projection loses the edge with it.
    await db.execute(sql`
      delete from public.graph_events
      where stack_id = ${stackId}::uuid and graph_kind = 'wiki' and stream_kind = 'edge'
        and event_type = 'LinkEstablished'
        and payload->>'fromPageId' = ${wikiPageId(ALIAS)}
        and payload->>'toPageId' = ${wikiPageId(KEEPER)}
    `);
    const tampered = await suite.rebuild();
    const before = diffOf(currentOf(tampered), index);
    console.log(
      `[reconcile-vs-projection] after DELETING one establishment from the log: index=${index.length} edge(s), ` +
        `page_links=${currentOf(tampered).length} current edge(s) | rows=${JSON.stringify(before)}`,
    );
    expect(before, "the deleted edge is visible, on the index's side").toEqual([
      { direction: "index_not_in_log", edge: `${wikiPageId(ALIAS)} -> ${wikiPageId(KEEPER)}` },
    ]);

    // THE HEAL, and this is F7's residue stated as a measurement: the next reconcile over the same
    // index states the edge again from the read model, so the tampering leaves no trace in the diff.
    // It contracts NO body read — "the index resolves this edge and the log does not hold it" — and
    // it is the SAME rule the source would apply to a page this run rewrote.
    const before2 = await suite.tally();
    await suite.inScope(async () => {
      await suite.port().reconcile({ pages: STAGED_INDEX });
    });
    expect(await suite.tally(), "one backfilled establishment, and nothing else").toEqual({ ...before2, LinkEstablished: (before2.LinkEstablished ?? 0) + 1 });
    const healed = await suite.rebuild();
    const after = diffOf(currentOf(healed), index);
    console.log(
      `[reconcile-vs-projection] after the next reconcile: index=${index.length} edge(s), ` +
        `page_links=${currentOf(healed).length} current edge(s) | rows=${JSON.stringify(after)}`,
    );
    expect(after, "the tampered log is indistinguishable from an intact one").toEqual([]);
  },
);

/**
 * ## F10: the SOURCE states every page the resolver is HANDED, and only the DIFFERENCE
 *
 * The claim is a VOLUME: an in-sync run over N pages handed emits ZERO facts and issues ONE
 * statement, and one added link emits EXACTLY one. The comparison is proportional to CHANGES; the
 * pages are compared in memory, and nothing is stated per page. Its pages-side counterpart — a fact
 * deleted for a page handed and NOT rewritten, restated by the source on the next run — is
 * `test/topology-projection.test.ts`'s, because the claim there is about the read model's side.
 */
it.skipIf(!reachable)(
  "states only the DIFFERENCE for every page it is HANDED: 0 facts in sync, 1 fact for one change (F10)",
  async () => {
    await suite.stagePages();
    // THE ESTABLISHING RUN states the corpus for the first time. Every page is handed to the resolver,
    // and the SOURCE states the one edge the corpus has — unflagged, because this run resolved it from
    // the bodies it was handed rather than backfilling anything out of the tables.
    expect(await suite.resolveCorpus(), "the corpus is already final, so the resolver writes no page").toBe(0);
    const established = await suite.edgeFacts();
    expect(established, "the SOURCE states all five of the corpus's edges").toHaveLength(5);
    expect(established.every((row) => row[0] === "LinkEstablished" && row[2] === false), JSON.stringify(established)).toBe(true);

    // NUMBER 1, on the in-sync Stack: N pages handed, NOTHING to say. The statement count is
    // REPORTED rather than assumed, and it is the fold's: there is no statement per page.
    const inSync = await suite.measureRun();
    // NUMBER 2, on ONE page with ONE added link: exactly one fact, one append.
    const changed = await suite.measureRun(" Gamma Topic is relevant.");
    console.log(
      `[f10-volume] in sync: ${CORPUS.length} page(s) handed, ${inSync.facts} fact(s) emitted, ` +
        `${inSync.writes} page(s) written, ${inSync.statements} statement(s) | ` +
        `one link added: ${changed.facts} fact(s) emitted, ${changed.writes} page(s) written, ` +
        `${changed.statements} statement(s)`,
    );
    expect(inSync, "an in-sync run states NOTHING, whatever the number of pages handed").toEqual({ statements: 1, facts: 0, writes: 0 });
    expect(changed, "one link added costs ONE fact, and one page is written").toEqual({ statements: 1, facts: 1, writes: 1 });
    expect((await suite.edgeFacts()).at(-1), "and it is THAT direction, unflagged")
      .toEqual(["LinkEstablished", `${wikiPageId("alpha-topic")} -> ${wikiPageId("gamma-topic")}`, false]);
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
 * The half the rule may NOT touch is pinned HERE: the log side is the population the projection is
 * checked against, so a log still holding a stale edge to a retired identity stays VISIBLE.
 * Narrowing it too would make the comparison agree with itself. The pages side of the same rule —
 * the edge sets, the exclusions and the phantom — is `test/topology-projection.test.ts`'s.
 */
it.skipIf(!reachable)(
  "keeps the LOG side of the comparison WHOLE: both rows, the stale retired edge included (F13)",
  async () => {
    await suite.stageRetirementCorpus();
    const narrowed = await suite.pagesSideDiff(true);
    const source = wikiPageId(RETIRED.source);
    const member = wikiPageId(RETIRED.member);
    const stale = wikiPageId(RETIRED.stale);
    console.log(
      `[topology-diff] F13, the log side: membership=${JSON.stringify(narrowed.pages.membership)} | ` +
        `log=${JSON.stringify(narrowed.log)}`,
    );
    // THE HALF THE RULE MAY NOT TOUCH. The stale edge names a retired identity and IS in the log;
    // narrowing the log side would drop this row and hide a fact the backstop has yet to withdraw.
    expect(narrowed.log, "the log side is the population the projection is checked against")
      .toEqual([[source, member], [source, stale]]);
  },
  60_000,
);

it.skipIf(!reachable)(
  "leaves the STALE log edge VISIBLE as `log_not_in_pages` once the targets are narrowed (F13)",
  async () => {
    await suite.stageRetirementCorpus();
    const narrowed = await suite.pagesSideDiff(true);
    const source = wikiPageId(RETIRED.source);
    const stale = wikiPageId(RETIRED.stale);
    console.log(
      `[topology-diff] F13, differences with the rule: pages=${JSON.stringify(narrowed.pages.edges)} ` +
        `log=${JSON.stringify(narrowed.log)} rows=${JSON.stringify(narrowed.differences)}`,
    );
    // THE DIFFERENCE THE RUN MUST STILL ACT ON: the phantom is gone, the stale log edge is not.
    expect(narrowed.differences, "with the rule: the phantom is gone, the stale log edge is NOT")
      .toEqual([{ direction: "log_not_in_pages", edge: `${source} -> ${stale}` }]);
  },
  60_000,
);
