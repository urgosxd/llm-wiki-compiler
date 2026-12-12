/**
 * @file T12 of `odd/tasks/wiki-event-sourced-topology.md` (S1, S3, S7, D5): the NODE half of the
 * shadow projection — `wiki.page_nodes` rebuilt from the log alone, diffed against the page set the
 * resolver's index holds, in BOTH directions.
 *
 * ## Why the node half exists at all
 *
 * S1 says the topology is which concepts exist AND which links join them. Until this file the
 * persistent projection was EDGE-only (`wiki.page_links`), so a NODE omission was exactly as
 * invisible as an EDGE omission was before the reconciliation backstop: an empty edge diff says
 * nothing about a page that vanished while its outgoing edges happened to be empty. The node set
 * therefore gets its own table, its own fold and its own anti-join, with the SAME shape the edge
 * diff uses: one `EXCEPT` per direction, and the population of each side printed so an empty DIFF
 * can never be an empty COMPARISON.
 *
 * ## What each side is produced by, and why the pair can fail
 *
 * The log side is folded out of `public.graph_events` by `topology-projection.ts`, which reads
 * nothing but the log. The index side is the resolver's own population — every non-orphaned
 * `concepts` page in `wiki.pages`, spelled with the id `page-topology-identity.ts` derives — written
 * here by the compiler's own page writer (`createPageWriteSink`), never by a fixture. The facts that
 * feed the fold come from the real emission port (`createPageTopologyEmitter`), so both sides are
 * production code and the assertion is a real comparison.
 *
 * ## The derivation, shown rather than asserted
 *
 * The two sides are equal BY CONSTRUCTION, and the construction is two rules pinned here:
 *
 * - `index \ log`: reconciliation declares every index page whose node stream has no history, so a
 *   page the index holds and the log has never stated is declared on the next run (case 1).
 * - `log \ index`: reconciliation RETIRES a node it can no longer justify — a node the log currently
 *   holds whose page the index no longer holds — with `ConceptDeprecated`, flagged as a BACKFILL
 *   like every other reconcile fact (case 3). That half did not exist: a vanished page states no
 *   event of its own, so before this rule its node stayed current in the log forever while its edges
 *   closed. That is the finding T12 measured, and case 3 quotes the diff BOTH before and after it.
 *
 * A case that only asserted "the diff is empty" would pass over a projection with no rows on either
 * side, so every case asserts both populations too. And the case that would FAIL if the retirement
 * rule stopped holding is case 3 by name: remove the producer and the diff reports
 * `log_not_in_index=1`. Case 4 pins the counter-case — a MERGED-away alias is absent from the index
 * by design (D3 orphans it), and stating a deprecation for it would be a second, wrong fact.
 *
 * ## Two cases that were CORRECTED, and what they now pin (F9)
 *
 * The fifth case used to pin a KNOWN limitation: a declaration was gated on the node stream having
 * any HISTORY at all, so a page that vanished, was retired and returned could never be re-declared
 * and the diff stayed `index_not_in_log=1` for the rest of the Stack's life. That is F9, and it is
 * closed: the gate is now the stream's NEWEST fact, so a retirement leaves the identity declarable
 * again. The case asserts the re-declaration, the reopened row and an EMPTY diff instead of the
 * limitation it used to pin — a CORRECTION of the expectation, never a loosening of it, because the
 * assertions that the population is real (three declarations, one retirement, then a re-declaration)
 * are kept and the diff is required to be empty with both populations printed.
 *
 * The sixth case is that same rule applied to a log that LOST a fact: it deletes a node fact
 * directly and shows the diff going non-empty and the next reconcile closing it. That is an
 * INFERENCE — "the index holds this page and the log does not currently state it" — and it reads no
 * page body, which is why it is legitimate here and why it is pinned rather than removed.
 *
 * ## The inferred deprecation's instant, and why it is the RUN'S instant
 *
 * A reconciliation-inferred deprecation is a fact about an ABSENCE nobody observed at the time, so
 * its `occurred_at` is WHEN RECONCILIATION OBSERVES THE ABSENCE: the emission scope's own instant,
 * the same one every fact of that run carries (`topology-emission.ts`'s `appendFacts` fixes it once
 * per scope). It is never a fabricated past timestamp, never copied from the vanished page's other
 * facts, and never a per-fact `now()`. Case 3 asserts that the two statements of that one fact AGREE —
 * the event's `occurred_at` and the row's `retired_at` — and that the instant is strictly after the
 * declaration's, because a retirement that is not after its declaration is not a duration.
 *
 * The fact also carries `genesis: true`, and that flag is not decoration: it is what distinguishes an
 * INFERRED fact from an OBSERVED one FOREVER, not just in the run that wrote it. The consequence is
 * recorded as one follow-up (F7, in the feature document) rather than two: a projector that needs the
 * genesis flag to reconstruct the truth is a projector that cannot reconstruct the truth from the log
 * alone — so after the flip reconciliation infers nothing, and the deprecation must be stated when the
 * page actually stops existing.
 *
 * ## The zero-length rule, and why the database has to say it
 *
 * A node declared and retired at the SAME instant existed for no time, which is indistinguishable
 * from a node that never existed, so the projection stores NO row (case 2). The skip would be a
 * preference without `page_nodes_vigencia_check`, so case 2 also asserts that the database REFUSES
 * the degenerate row, on its SQLSTATE: drizzle wraps driver failures, and the outer message cannot
 * tell a check violation (23514) from a policy refusal (42501).
 *
 * ## When this file may skip
 *
 * Same conditions as its siblings: `createKgPostgresHarness` throws the actionable "no database"
 * failure unless `LLMWIKI_TEST_ALLOW_NO_DATABASE=1`, and the cases register themselves as SKIPPED
 * when the harness reports the database unreachable.
 */
import { sql } from "drizzle-orm";
import { afterAll, beforeEach, expect, it } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";
import { createEventStore } from "@repo/foundation/graph-events";

import { createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { asAppRole, sqlStateOf } from "./dimensions/kg-runtime-app-role.js";
import type { PageTopologyIndexEntry } from "../packages/wiki/src/trust/page-apply.js";
import { createPageWriteSink } from "../packages/wiki/src/dimensions/wiki/page-write-sink.js";
import { deleteStoredPage } from "../packages/wiki/src/dimensions/wiki/page-store.js";
import { withPageBatchTransaction } from "../packages/wiki/src/dimensions/wiki/page-batch-transaction.js";
import { createPageTopologyEmitter } from "../packages/wiki/src/dimensions/wiki/topology-emission.js";
import {
  projectWikiTopology,
  rebuildWikiPageLinks,
  type WikiTopologyProjection,
} from "../packages/wiki/src/dimensions/wiki/topology-projection.js";
import { WIKI_PAGE_DIRECTORY, wikiPageId } from "../packages/wiki/src/dimensions/wiki/page-topology-identity.js";
import { buildFrontmatter } from "../packages/wiki/src/utils/markdown.js";

const harness = await createKgPostgresHarness("wiki-topology-node-diff");
const { db, stackId, reachable } = harness;

/** The three pages every corpus here writes, and the ONE link the first of them resolves to. */
const SLUGS = ["alpha-topic", "beta-topic", "gamma-topic"] as const;

beforeEach(async () => {
  if (reachable) await clearStack();
});

afterAll(async () => {
  await harness.cleanup();
});

/**
 * Empty this Stack, so every case starts from a corpus IT created.
 *
 * A case that inherited another case's log would compare a projection it did not build.
 */
async function clearStack(): Promise<void> {
  const tables = [
    "public.graph_events", "wiki.page_nodes", "wiki.page_links", "wiki.pages",
    "wiki.source_compile_state", "wiki.source_documents",
  ];
  for (const table of tables) await db.execute(sql.raw(`delete from ${table} where stack_id = '${stackId}'`));
}

/**
 * Run `work` inside ONE tenant-bound transaction, under the application role.
 *
 * The shared harness connects as a superuser, under which a policy is inert, so a write outside
 * `llmwiki_app` would prove nothing about the real path.
 */
const inTenant = async <T>(work: (tx: DatabaseHandle) => Promise<T>): Promise<T> =>
  await asAppRole(harness, async (tx) => {
    await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
    return await work(tx as unknown as DatabaseHandle);
  });

/** Run one unit inside the AMBIENT page batch scope, which is the shape every emitter joins. */
const inBatch = async <T>(work: () => Promise<T>): Promise<T> =>
  await inTenant((tx) => withPageBatchTransaction(tx, work));

/** Rebuild both projection tables on a tenant-bound transaction, as production would. */
const rebuild = async (): Promise<WikiTopologyProjection> =>
  await inTenant((tx) => rebuildWikiPageLinks(createEventStore(db), tx, stackId));

/** The projection the log states right now, without writing it anywhere. */
const project = async (): Promise<WikiTopologyProjection> =>
  await projectWikiTopology(createEventStore(db), stackId);

/** Run the backstop the resolution seam runs, over the index the resolver would hand it. */
const reconcile = async (pages: readonly PageTopologyIndexEntry[]): Promise<void> =>
  await inBatch(() => createPageTopologyEmitter(db, stackId).reconcile({ pages }));

/** The prose each page carries, keyed by slug; alpha holds the corpus's ONE resolved link. */
const PAGE_PROSE: Readonly<Record<string, readonly [string, string]>> = {
  "alpha-topic": ["Alpha Topic", "Alpha Topic cites [[beta-topic|Beta Topic]] here."],
  "beta-topic": ["Beta Topic", "Beta Topic stands alone."],
  "gamma-topic": ["Gamma Topic", "Gamma Topic stands alone."],
};

/**
 * Write ONE page through the compiler's own page writer.
 *
 * @param slug - The page's slug; its title and prose come from {@link PAGE_PROSE}.
 */
async function writePage(slug: string): Promise<void> {
  const [title, prose] = PAGE_PROSE[slug] ?? ["", ""];
  const body = `${buildFrontmatter({ title, summary: "test" })}\n\n${prose}\n`;
  await createPageWriteSink(db, stackId)({ directory: "concepts", slug, body });
}

/** Write the corpus through the compiler's own page writer, so the index side is a real artefact. */
async function writePages(): Promise<void> {
  for (const slug of SLUGS) await writePage(slug);
}

/**
 * The index the resolver would hand reconciliation, as the resolver builds it: every page it can
 * see, with the BODY its current bytes hold.
 *
 * A body and never a link set, which is why this helper cannot state the edges themselves: the port
 * derives them with the rule the index is built with (S4).
 *
 * @param slugs - Which pages this index still holds.
 * @returns One entry per page, in the order given.
 */
function indexOf(slugs: readonly string[]): PageTopologyIndexEntry[] {
  return slugs.map((slug) => ({ slug, created: false, body: PAGE_PROSE[slug]?.[1] ?? "" }));
}

/** One row of the node diff: which side holds it, and the page id it names. */
type NodeDiffRow = { readonly direction: string; readonly pageId: string };

/** How many nodes each side holds, so an empty DIFF cannot be an empty COMPARISON. */
type NodeTotals = { readonly indexNodes: number; readonly logNodes: number };

/**
 * The NODE diff, in BOTH directions, as one query — the same anti-join shape the edge diff uses.
 *
 * The index side is the resolver's population; the log side is the projection's CURRENT nodes
 * (`retired_at is null`), because a retired node is history rather than topology.
 *
 * @returns One row per difference, either direction; empty when the two node sets agree.
 */
async function nodeDiff(): Promise<NodeDiffRow[]> {
  const prefix = `${WIKI_PAGE_DIRECTORY}/`;
  return (await db.execute(sql`
    with index_nodes as (
      select ${prefix} || p.slug as page_id from wiki.pages p
      where p.stack_id = ${stackId}::uuid and p.page_directory = ${WIKI_PAGE_DIRECTORY}
        and p.orphaned = false
    ), log_nodes as (
      select page_id from wiki.page_nodes
      where stack_id = ${stackId}::uuid and retired_at is null
    )
    select 'log_not_in_index' as direction, page_id as "pageId"
    from (select * from log_nodes except select * from index_nodes) as only_log
    union all
    select 'index_not_in_log' as direction, page_id as "pageId"
    from (select * from index_nodes except select * from log_nodes) as only_index
    order by direction, "pageId"
  `)) as unknown as NodeDiffRow[];
}

/**
 * Count the two populations the node diff compares, with the same definitions the diff uses.
 *
 * @returns How many pages the index holds, and how many nodes the projection holds as current.
 */
async function nodeTotals(): Promise<NodeTotals> {
  const rows = (await db.execute(sql`
    select
      (select count(*)::int from wiki.pages p
        where p.stack_id = ${stackId}::uuid and p.page_directory = ${WIKI_PAGE_DIRECTORY}
          and p.orphaned = false) as "indexNodes",
      (select count(*)::int from wiki.page_nodes
        where stack_id = ${stackId}::uuid and retired_at is null) as "logNodes"
  `)) as unknown as NodeTotals[];
  const totals = rows[0];
  if (totals === undefined) throw new Error("the totals query returned no row, which a count never does");
  return totals;
}

/**
 * Print the NODE diff of this moment, with both populations, and return what it printed.
 *
 * Used by {@link expectEmptyNodeDiff} and, on its own, by the case that measures the state BEFORE a
 * repair: a diff the projection is expected to be WRONG about is worth quoting, and a printed
 * population is what keeps "empty" from standing in for "nothing compared".
 *
 * @param label - Which measurement this is, quoted with the rows.
 * @returns The two populations and the diff rows.
 */
async function reportNodeDiff(label: string): Promise<{ readonly totals: NodeTotals; readonly rows: readonly NodeDiffRow[] }> {
  const totals = await nodeTotals();
  const rows = await nodeDiff();
  console.log(
    `[node-diff] ${label}: index=${totals.indexNodes} node(s), page_nodes=${totals.logNodes} current node(s) | ` +
      `log_not_in_index=${rows.filter((r) => r.direction === "log_not_in_index").length} | ` +
      `index_not_in_log=${rows.filter((r) => r.direction === "index_not_in_log").length} | rows=${JSON.stringify(rows)}`,
  );
  return { totals, rows };
}

/**
 * Assert the NODE diff is EMPTY in both directions, printing what it actually is.
 *
 * @param label - Which measurement this is, quoted with the rows.
 * @param expectedNodes - The population BOTH sides must hold. A corpus's node count, not zero.
 */
async function expectEmptyNodeDiff(label: string, expectedNodes: number): Promise<void> {
  const { totals, rows } = await reportNodeDiff(label);
  expect(rows, `the log's nodes and the index's pages must agree in both directions (${label})`).toEqual([]);
  expect(totals, `both sides must hold the corpus's nodes (${label})`)
    .toEqual({ indexNodes: expectedNodes, logNodes: expectedNodes });
}

/**
 * Reconcile the same index again, and assert the log states NO new node fact.
 *
 * @param pages - The index.
 * @param why - The rule this asserts, quoted on failure.
 */
async function expectSettled(pages: readonly PageTopologyIndexEntry[], why: string): Promise<void> {
  const before = (await nodeFacts()).length;
  await reconcile(pages);
  expect((await nodeFacts()).slice(before), why).toEqual([]);
}

/** One node fact as the log stored it. */
interface LogNodeFact {
  readonly eventType: string;
  readonly genesis: boolean;
  readonly pageId: string;
  readonly occurredAt: string;
}

/**
 * Every NODE fact this Stack's log holds, in registration order.
 *
 * @returns One entry per node-stream event, with its provenance flag and its instant.
 */
async function nodeFacts(): Promise<readonly LogNodeFact[]> {
  return (await db.execute(sql`
    select event_type as "eventType",
           coalesce((metadata->>'genesis')::boolean, false) as "genesis",
           coalesce(payload->>'pageId', payload->>'aliasPageId') as "pageId",
           to_char(occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "occurredAt"
    from public.graph_events
    where stack_id = ${stackId}::uuid and graph_kind = 'wiki' and stream_kind = 'node'
    order by seq
  `)) as unknown as readonly LogNodeFact[];
}

/**
 * Every node row the table holds, as one fingerprint per row.
 *
 * Read on the harness connection, which bypasses the policy: this asserts what was STORED, and a
 * fingerprint is enough because the case that reads them compares the whole set before and after.
 *
 * @returns One string per row, ordered by page id.
 */
async function nodeRowFingerprints(): Promise<readonly string[]> {
  const rows = (await db.execute(sql`
    select coalesce(array_agg(
      page_id || '@' || declared_at::text || '@' || coalesce(retired_at::text, 'current')
      order by page_id), '{}') as fingerprints
    from wiki.page_nodes where stack_id = ${stackId}::uuid
  `)) as unknown as { readonly fingerprints: string[] }[];
  return rows[0]?.fingerprints ?? [];
}

/**
 * Every RETIRED node row, as the page id and the instant the table stored.
 *
 * Compared against the log's own `occurred_at` text: the row's `retired_at` and the event's instant
 * are two statements of one fact, and the projection derives the first from the second.
 *
 * @returns One `[pageId, retiredAt]` pair per retired row, ordered by page id.
 */
async function storedRetirementInstants(): Promise<readonly (readonly [string, string | null])[]> {
  const rows = (await db.execute(sql`
    select page_id as "pageId",
           to_char(retired_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "retiredAt"
    from wiki.page_nodes
    where stack_id = ${stackId}::uuid and retired_at is not null
    order by page_id
  `)) as unknown as readonly { readonly pageId: string; readonly retiredAt: string | null }[];
  return rows.map((row) => [row.pageId, row.retiredAt] as const);
}

/**
 * Try to store a node interval with NO duration, and return the SQLSTATE the database answered.
 *
 * The statement is written as `insert ... select` on purpose: it is the row the naive apply would
 * build, and nothing about it is shared with the projection's own insert.
 *
 * @param instant - The declaration instant, used as the retirement instant too.
 * @returns The error's SQLSTATE, or `undefined` when the row was ACCEPTED.
 */
async function degenerateRowRefusal(instant: string): Promise<string | undefined> {
  const attempt = inTenant(async (tx) => {
    await tx.execute(sql`
      insert into wiki.page_nodes (stack_id, page_id, declared_at, retired_at)
      select ${stackId}::uuid, ${wikiPageId("alpha")}, ${instant}::timestamptz, ${instant}::timestamptz
    `);
  });
  return sqlStateOf(await attempt.then(() => undefined, (error: unknown) => error));
}

it.skipIf(!reachable)(
  "declares every index page's node from the log alone, and diffs the whole Stack EMPTY in both directions",
  async () => {
    await writePages();
    await reconcile(indexOf(SLUGS));

    const first = await rebuild();
    // No fixture declared these: reconciliation declared them, and the projection read only the log.
    expect(first.nodes).toEqual([wikiPageId("alpha-topic"), wikiPageId("beta-topic"), wikiPageId("gamma-topic")]);
    expect(first.nodeRows.every((row) => row.retiredAt === null)).toBe(true);
    expect(await project(), "two folds of ONE log are the same projection").toEqual(first);

    const before = await nodeRowFingerprints();
    expect(await rebuild(), "a second rebuild computes the same projection").toEqual(first);
    expect(await nodeRowFingerprints(), "and leaves the table holding the same rows").toEqual(before);

    // Both sides hold the corpus's THREE nodes; a diff of zero would otherwise be vacuous.
    await expectEmptyNodeDiff("declared from the index", 3);
  },
);

it.skipIf(!reachable)(
  "stores NO node row for a declaration and a retirement at the SAME instant, and the database refuses one",
  async () => {
    // ONE emission scope, so both facts carry the SAME instant: `alpha` is declared and, in the same
    // batch, its identity is superseded. That is the shape a run produces when a node is created and
    // merged away before the scope's one instant moves on.
    await inBatch(async () => {
      const port = createPageTopologyEmitter(db, stackId);
      await port({ slug: "alpha", created: true, established: [], withdrawn: [] });
      await port.merge({ aliasSlug: "alpha", canonicalSlug: "beta" });
    });

    // The log really holds the degenerate pair: two node facts on ONE stream, at one instant.
    const [declared, merged] = await nodeFacts();
    expect([declared?.eventType, merged?.eventType]).toEqual(["ConceptDeclared", "ConceptMerged"]);
    expect(merged?.occurredAt, "both facts carry the scope's ONE instant").toBe(declared?.occurredAt);

    // And the database WOULD refuse the row this projection declines to build, on the SQLSTATE.
    const refused = await degenerateRowRefusal(declared?.occurredAt ?? "");
    expect(refused, `a zero-length node interval must be refused, and was ${refused === undefined ? "ACCEPTED" : `refused with ${refused}`}`)
      .toBe("23514");

    // "Valid for no time" and "never existed" are one fact, and only one can be written down:
    // ABSENCE, not a degenerate row and not a null.
    expect((await rebuild()).nodeRows).toEqual([]);
    expect(await nodeRowFingerprints(), "no row at all, not a zero-length interval").toEqual([]);
  },
);

it.skipIf(!reachable)(
  "RETIRES a vanished page's node with a backfilled ConceptDeprecated, so the diff closes in both directions",
  async () => {
    await writePages();
    await reconcile(indexOf(SLUGS));
    await rebuild();
    await expectEmptyNodeDiff("before the removal", 3);

    // The page really goes, through the production removal writer.
    await deleteStoredPage(db, stackId, "concepts", "gamma-topic");
    const factsBefore = (await nodeFacts()).length;

    // The index no longer holds it, so reconciliation can no longer justify its node. This is the
    // ONLY producer of the fact that retires it: without it the node stays current forever.
    await reconcile(indexOf(["alpha-topic", "beta-topic"]));

    // THE MEASUREMENT, quoted in both states of this case: the node the log still held and the index
    // no longer has, BEFORE the retirement is projected.
    await reportNodeDiff("after the removal, before the depletion reaches the projection");

    const stated = (await nodeFacts()).slice(factsBefore);
    expect(stated.map((fact) => [fact.eventType, fact.genesis, fact.pageId]))
      .toEqual([["ConceptDeprecated", true, wikiPageId("gamma-topic")]]);

    // THE INSTANT IS THE RUN'S OBSERVATION, not a fabricated past: strictly after the declaration an
    // earlier pass stated, and EQUAL to the row's own `retired_at` — two statements of ONE fact, which
    // must agree. A copied `occurred_at` or a per-fact `now()` would break one of the two.
    const declared = (await nodeFacts()).slice(0, factsBefore)
      .find((fact) => fact.eventType === "ConceptDeclared" && fact.pageId === wikiPageId("gamma-topic"));
    expect(declared?.occurredAt, "the vanishing page's node was declared by an earlier pass").toBeDefined();
    expect((stated[0]?.occurredAt ?? "") > (declared?.occurredAt ?? ""), "the retirement is strictly after the declaration")
      .toBe(true);

    const projection = await rebuild();
    expect(projection.nodes, "the retired node is no longer current topology").toEqual([
      wikiPageId("alpha-topic"), wikiPageId("beta-topic"),
    ]);
    // Retired, NOT deleted: the row survives as the node's own history, exactly as the edge table
    // keeps a closed interval instead of removing it.
    const retired = projection.nodeRows.find((row) => row.pageId === wikiPageId("gamma-topic"));
    expect(retired?.retiredAt, "the retirement carries an instant of its own").toBeInstanceOf(Date);
    expect(retired?.declaredAt.getTime()).toBeLessThan(retired?.retiredAt?.getTime() ?? 0);
    // And the ROW's instant and the EVENT's instant are one fact stated twice: the projection derives
    // `retired_at` from `occurred_at`, so a disagreement here would mean the table and the log tell
    // two different stories about when the node stopped being current.
    expect(await storedRetirementInstants())
      .toEqual([[wikiPageId("gamma-topic"), stated[0]?.occurredAt]]);
    await expectEmptyNodeDiff("after the removal", 2);

    // Idempotent at the STREAM level: the node's newest fact is now a retirement, not a declaration.
    await expectSettled(indexOf(["alpha-topic", "beta-topic"]), "a steady-state reconcile appends ZERO node facts");
  },
);

it.skipIf(!reachable)(
  "does not restate a MERGED-away alias's retirement as a deprecation, and does not delete its node",
  async () => {
    await writePages();
    await reconcile(indexOf(SLUGS));
    // A SECOND scope, so the merge's instant is strictly after the declarations': a same-instant
    // pair would collapse to NO row, which is case 2's shape rather than this one's.
    await new Promise((settle) => setTimeout(settle, 5));
    await inBatch(async () => {
      await createPageTopologyEmitter(db, stackId).merge({ aliasSlug: "gamma-topic", canonicalSlug: "beta-topic" });
    });

    const projection = await rebuild();
    expect(projection.nodes).toEqual([wikiPageId("alpha-topic"), wikiPageId("beta-topic")]);
    expect(projection.nodeRows.find((row) => row.pageId === wikiPageId("gamma-topic"))?.retiredAt)
      .toBeInstanceOf(Date);

    // Reconciliation is handed an index that no longer holds the orphaned alias. It must NOT state a
    // second, WRONG fact about it: `ConceptDeprecated` means "stopped being current without being
    // merged", and the alias was merged. The retirement sweep reads the node's newest fact for
    // exactly this reason.
    await expectSettled(indexOf(["alpha-topic", "beta-topic"]), "no deprecation for a merged identity");
  },
);

it.skipIf(!reachable)(
  "RE-DECLARES a node whose newest fact is a retirement, so a returning page's diff closes (F9)",
  async () => {
    await writePages();
    await reconcile(indexOf(SLUGS));
    await rebuild();
    await expectEmptyNodeDiff("before the page vanishes", 3);

    // The page GOES, through the production removal writer, so the retirement sweep retires its node.
    await deleteStoredPage(db, stackId, "concepts", "gamma-topic");
    await reconcile(indexOf(["alpha-topic", "beta-topic"]));
    await rebuild();
    expect((await nodeFacts()).map((fact) => fact.eventType))
      .toEqual(["ConceptDeclared", "ConceptDeclared", "ConceptDeclared", "ConceptDeprecated"]);
    const retirement = (await storedRetirementInstants())[0]?.[1] ?? "";

    // And the page COMES BACK: written again by the real writer, and listed by the index again.
    await writePage("gamma-topic");
    const factsBefore = (await nodeFacts()).length;
    await reconcile(indexOf(SLUGS));
    const projection = await rebuild();

    // THIS CASE WAS CORRECTED WHEN F9 CLOSED, and the correction is stated rather than made
    // quietly: it used to pin `Nodes: [alpha, beta]`, `index_not_in_log=1` and "no second
    // declaration for the returned page" as the CURRENT truth. A declaration gated on stream
    // HISTORY made a retired node undeclarable forever; the rule is now the NEWEST fact, so the
    // returning page is re-declared by the same backstop, in one fact, and the node diff closes.
    const stated = (await nodeFacts()).slice(factsBefore);
    expect(stated.map((fact) => [fact.eventType, fact.pageId, fact.genesis]))
      .toEqual([["ConceptDeclared", wikiPageId("gamma-topic"), true]]);
    expect(projection.nodes, "the returning page is a node again").toEqual([
      wikiPageId("alpha-topic"), wikiPageId("beta-topic"), wikiPageId("gamma-topic"),
    ]);
    // The row is REOPENED, not duplicated: `declareNode` resets `declared_at` and clears
    // `retired_at`, which is the DDL's own rule for a re-declared node — so the new interval begins
    // at the run that observed the return and is strictly after the retirement it ends.
    const revived = projection.nodeRows.find((row) => row.pageId === wikiPageId("gamma-topic"));
    expect(revived?.retiredAt).toBeNull();
    expect(revived?.declaredAt.getTime() ?? 0).toBeGreaterThan(Date.parse(retirement));
    expect(await nodeRowFingerprints(), "one row per page, reopened rather than added").toHaveLength(3);

    await expectEmptyNodeDiff("after the RETURN of a retired page", 3);
    // And it SETTLES: the second pass finds a node whose newest fact is a declaration, so the
    // re-declaration is one fact about a return and not a per-run heartbeat.
    await expectSettled(indexOf(SLUGS), "no second re-declaration for a returning node");
  },
);

it.skipIf(!reachable)(
  "RE-DECLARES a node whose fact was DELETED from the log, without reading any page body",
  async () => {
    await writePages();
    await reconcile(indexOf(SLUGS));
    await rebuild();
    await expectEmptyNodeDiff("before the tampering", 3);

    // TAMPERING, and the population is named so the measurement is not vacuous: NOTHING rewrites
    // this page in this case — no writer, no index change — and the one fact that declared its node
    // is deleted from `public.graph_events` directly. This is the state a lost fact leaves behind.
    await db.execute(sql`
      delete from public.graph_events
      where stack_id = ${stackId}::uuid and graph_kind = 'wiki' and stream_kind = 'node'
        and coalesce(payload->>'pageId', payload->>'aliasPageId') = ${wikiPageId("gamma-topic")}
    `);
    await rebuild();
    const tampered = await reportNodeDiff("after DELETING gamma's only node fact from the log");
    expect(tampered.rows, "the node the log no longer states is visible, in the index direction")
      .toEqual([{ direction: "index_not_in_log", pageId: wikiPageId("gamma-topic") }]);

    // The NEXT reconcile over the same index heals it, and the rule it applies reads NO body: "the
    // index holds this page and the log does not currently state it" is a question about page
    // EXISTENCE, never about the page's prose. That is why this half of the diff heals a tampered
    // log and the edge half's establish inference does too — and why F9 EXTENDS the same rule rather
    // than narrowing it: a node whose newest fact is a retirement is simply not stated either.
    await reconcile(indexOf(SLUGS));
    expect((await nodeFacts()).filter((fact) => fact.pageId === wikiPageId("gamma-topic")))
      .toEqual([expect.objectContaining({ eventType: "ConceptDeclared", genesis: true })]);
    await rebuild();
    await expectEmptyNodeDiff("after the tampering was healed", 3);
  },
);
