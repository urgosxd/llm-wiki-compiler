/**
 * @file T9 and T10 of `odd/tasks/wiki-event-sourced-topology.md` (S6, S7, D1): what the resolver's
 * index and this Stack's log say about each other — GENESIS (a page nobody has stated is declared)
 * and RECONCILIATION (an edge the log holds in the wrong direction is repaired).
 *
 * ## What T10 changed here, and why the file still pins nodes
 *
 * Reconciliation generalises genesis: every run compares the edges the log CURRENTLY holds against
 * the edges the resolver's index resolves for the whole Stack, and states the difference. So the
 * cases below are about two QUESTIONS asked of one fold — has this node been stated, and is this
 * edge currently held — and about the two shapes that only reconciliation can fix: a link the
 * GENERATION stage typed into a page that already has history, and a page that VANISHED from the
 * index, whose edges nothing else can close.
 *
 * Reconciliation is a BACKSTOP and never the mechanism of record (the Manager's ruling, recorded in
 * the feature document and in `topology-emission.ts`): these cases show it keeps the log from staying
 * wrong about facts no run observed. T11 is the fix at the source.
 *
 * ## Why the log is a REAL `public.graph_events`
 *
 * Every claim here is about what the log holds after a resolution ran, and the load-bearing ones are
 * rules the DATABASE enforces rather than the module: an append only lands inside a tenant-bound
 * transaction, the unique `(stack, graph, kind, key, version)` constraint arbitrates two writers, and
 * a refused append leaves nothing behind. A fake store would let this file pass while the real append
 * was refused, while reconciliation opened a transaction of its own, or while a race was silently
 * absorbed as "already stated" — the three defects this pass exists to prevent. So the suite uses the
 * shared per-run database helper and the same app-role discipline as `test/resolver-emission.test.ts`.
 *
 * `metadata` is read back for every case: the provenance rule says a fact BACKFILLED from the read
 * model must always be distinguishable from one OBSERVED in a run, and the only place that can be
 * asserted is the row the log stores.
 *
 * ## What the measurement case is for
 *
 * The cost of the pass is a BOUND, not a preference: linear in the log PLUS the page set for every
 * EMITTING run. It prints its numbers and asserts the QUALITATIVE claims (one statement, the log's
 * own rows, zero facts in the steady state, exactly one fact per drifted edge) so the numbers cannot
 * rot into a comment nobody re-runs.
 *
 * ## When this file may skip
 *
 * Same three conditions as the sibling database suites: `createKgPostgresHarness` throws the
 * actionable "no database" failure unless `LLMWIKI_TEST_ALLOW_NO_DATABASE=1`, and the cases below
 * register themselves as SKIPPED when the harness reports the database unreachable.
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "os";
import path from "path";
import { performance } from "node:perf_hooks";

import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, expect, it } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";
import { ConcurrencyError, createEventStore } from "@repo/foundation/graph-events";

import { createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { asAppRole } from "./dimensions/kg-runtime-app-role.js";
import {
  resolveAndApplyLinks,
  type ResolverPage,
  type ResolverPageSource,
} from "../packages/wiki/src/compiler/resolver.js";
import type {
  PageSink,
  PageTopologyEmitter,
  PageTopologyIndexEntry,
} from "../packages/wiki/src/trust/page-apply.js";
import { withPageBatchTransaction } from "../packages/wiki/src/dimensions/wiki/page-batch-transaction.js";
import { createPageTopologyEmitter } from "../packages/wiki/src/dimensions/wiki/topology-emission.js";
import { extractWikilinkSlugs } from "../packages/wiki/src/wiki/collect.js";
import { wikiEdgeStreamKey, wikiNodeStreamKey } from "../packages/wiki/src/dimensions/wiki/page-topology-identity.js";
import { buildFrontmatter } from "../packages/wiki/src/utils/markdown.js";

const harness = await createKgPostgresHarness("wiki-genesis-emission");
const { db, stackId, reachable } = harness;

/** A resolution reads its pending candidates through `env`; empty means the file authority. */
const ENV: NodeJS.ProcessEnv = {};

/** One page write the sink received, captured instead of stored. */
interface StoredWrite {
  readonly slug: string;
  readonly body: string;
}

/** One row of the log, narrowed to the columns these cases read. */
interface EventRow {
  readonly eventType: string;
  readonly graphKind: string;
  readonly streamKind: string;
  readonly streamKey: string;
  readonly streamVersion: number;
  readonly occurredAt: string;
  readonly metadata: Record<string, unknown>;
  readonly payload: Record<string, unknown>;
}

/**
 * One concept page as the row-backed resolution source reports it.
 *
 * The title is derived from the slug so a link added by the resolver shows the SAME visible text the
 * page's own title has — which is what the final link gate checks before it keeps a link.
 *
 * @param slug - The page's slug.
 * @param body - The prose, without frontmatter; empty for a page that links nowhere.
 * @returns The page, in the shape a row-backed source reports.
 */
function concept(slug: string, body: string): ResolverPage {
  const title = slug.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
  const prose = body.length > 0 ? `${body}\n` : "";
  return { slug, title, content: `${buildFrontmatter({ title, summary: "test" })}\n\n${prose}`, body: prose };
}
/** The DELETE every case starts from: an EMPTY log for this Stack, so "exactly N rows" means one pass. */
const clearLog = sql`delete from public.graph_events where stack_id = ${stackId}::uuid`;

/**
 * Run one unit inside a tenant-bound transaction with the batch scope set.
 *
 * Built the way the production seam builds it (`createPageBatchTransaction`), because the shape is
 * what the emitter joins: an append reached outside this scope must throw rather than commit alone.
 *
 * @param work - The unit of work.
 * @returns Whatever the unit returned, after the commit.
 */
async function inBatch<T>(work: () => Promise<T>): Promise<T> {
  return await asAppRole(harness, async (tx) => {
    await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
    return await withPageBatchTransaction(tx as unknown as DatabaseHandle, work);
  });
}

/** The project root of one case, created empty so the file authority sees no candidates. */
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "genesis-emission-"));
  await mkdir(path.join(root, "wiki", "concepts"), { recursive: true });
  await db.execute(clearLog);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

afterAll(async () => {
  await harness.cleanup();
});

/** Every event this Stack's log holds, in registration order. */
async function rows(): Promise<EventRow[]> {
  return (await db.execute(sql`
    select event_type as "eventType", graph_kind as "graphKind", stream_kind as "streamKind",
           stream_key as "streamKey", stream_version as "streamVersion", metadata, payload,
           to_char(occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "occurredAt"
    from public.graph_events where stack_id = ${stackId}::uuid order by seq asc
  `)) as unknown as EventRow[];
}

/** How many rows each event type holds — the exact-count shape every idempotency claim needs. */
async function counts(): Promise<Record<string, number>> {
  const tally: Record<string, number> = {};
  for (const row of await rows()) tally[row.eventType] = (tally[row.eventType] ?? 0) + 1;
  return tally;
}

/**
 * Run one row-backed resolution and report what its sink was handed.
 *
 * @param pages - The corpus the source reports.
 * @param changed - Slugs this run rewrote.
 * @param emitter - The topology port, or undefined for the no-port case.
 * @returns The writes the sink received, in order.
 */
async function run(
  pages: readonly ResolverPage[],
  changed: readonly string[],
  emitter?: PageTopologyEmitter,
  created: readonly string[] = [],
): Promise<StoredWrite[]> {
  const stored: StoredWrite[] = [];
  const sink: PageSink = async (request) => { stored.push({ slug: request.slug, body: request.body }); };
  const source: ResolverPageSource = { listConcepts: async () => [...pages] };
  await resolveAndApplyLinks(
    root, ENV, [...changed], [...created], source, sink, undefined, inBatch, undefined, undefined, emitter,
  );
  return stored;
}

/**
 * The exact (eventType, genesis) tally: the two PROVENANCE populations, counted separately.
 *
 * A total cannot answer condition (b) — a run that mislabels one population as the other leaves every
 * total unchanged — so the population is part of the key.
 *
 * @returns How many rows each `eventType/genesis|observed` pair holds.
 */
async function provenanceCounts(): Promise<Record<string, number>> {
  const tally: Record<string, number> = {};
  for (const row of await rows()) {
    const key = `${row.eventType}/${row.metadata.genesis === true ? "genesis" : "observed"}`;
    tally[key] = (tally[key] ?? 0) + 1;
  }
  return tally;
}

/**
 * A corpus with BOTH provenance populations: a page this run creates, a pre-existing page with no
 * history, and the target they both already link to.
 *
 * @returns The pages, in the resolver's index order.
 */
function mixedCorpus(): ResolverPage[] {
  return [concept("alpha", "Alpha cites [[beta|Beta]] here."), concept("fresh", "Fresh cites [[beta|Beta]]."), concept("beta", "Beta stands alone.")];
}
/**
 * One mixed-provenance pass: this run creates `fresh`, while `alpha` and `beta` already existed.
 *
 * @returns The writes the sink received (none: no link set changes, so genesis is what states them).
 */
function mixedPass(): Promise<StoredWrite[]> {
  return run(mixedCorpus(), ["fresh"], createPageTopologyEmitter(db, stackId), ["fresh"]);
}

/** The three-page chain every structural case uses: alpha → beta → gamma, one link each. */
function chainCorpus(): ResolverPage[] {
  return [concept("alpha", "Alpha cites [[beta|Beta]] here."), concept("beta", "Beta cites [[gamma|Gamma]] here."), concept("gamma", "Gamma stands alone.")];
}

/**
 * Run one reconciliation pass over the three-page chain and return the rows the log received.
 *
 * @returns Every row this Stack's log holds after the pass.
 */
async function reconciled(): Promise<EventRow[]> {
  // `gamma` is the rewritten page and holds no link, so the pass states the reconciliation facts and
  // no delta: the row set is the backfill and nothing else.
  await run(chainCorpus(), ["gamma"], createPageTopologyEmitter(db, stackId));
  return await rows();
}

/** Assert one row's type, graph, stream and version, without re-stating the whole payload. */
function expectFact(
  row: EventRow | undefined,
  eventType: string,
  streamKind: string,
  streamKey: string,
): void {
  expect(row).toMatchObject({ eventType, graphKind: "wiki", streamKind, streamKey, streamVersion: 1 });
}

it.skipIf(!reachable)(
  "states every page and every current link of a Stack with no log, once",
  async () => {
    const stated = await reconciled();

    // Five facts for three pages: three declarations and two links, in the resolver's index order.
    expect(stated.map((row) => row.eventType)).toEqual(["ConceptDeclared", "LinkEstablished", "ConceptDeclared", "LinkEstablished", "ConceptDeclared"]);
    expectFact(stated[0], "ConceptDeclared", "node", wikiNodeStreamKey("alpha"));
    expectFact(stated[1], "LinkEstablished", "edge", wikiEdgeStreamKey("alpha", "beta"));
    expectFact(stated[2], "ConceptDeclared", "node", wikiNodeStreamKey("beta"));
    expectFact(stated[3], "LinkEstablished", "edge", wikiEdgeStreamKey("beta", "gamma"));
    expectFact(stated[4], "ConceptDeclared", "node", wikiNodeStreamKey("gamma"));
    // The edges carry the resolved page ids, never a half-identity.
    expect(stated[1]?.payload).toEqual({ fromPageId: "concepts/alpha", toPageId: "concepts/beta" });
  },
);

it.skipIf(!reachable)("emits ZERO facts on a second pass over a Stack already in sync", async () => {
  const first = await reconciled();
  const after = await reconciled();

  // Exact counts per event type, not "no error": the second pass must add ZERO rows of every kind —
  // no node re-declared, no edge re-established, no edge withdrawn. That is the whole idempotency
  // rule, and it is a fact about the LOG's current state rather than about a remembered count.
  expect(await counts()).toEqual({ ConceptDeclared: 3, LinkEstablished: 2 });
  expect(after).toHaveLength(first.length);
  expect(after.map((row) => row.streamKey)).toEqual(first.map((row) => row.streamKey));
});

it.skipIf(!reachable)(
  "picks up a page that appears LATER, and never re-declares one the log already holds",
  async () => {
    await reconciled();
    // A fourth page joins the corpus. A marker-based "genesis done" switch would miss it; the
    // stream-history rule states exactly this page and nothing else.
    const grown = [...chainCorpus(), concept("delta", "Delta stands alone.")];
    const stored = await run(grown, ["delta"], createPageTopologyEmitter(db, stackId));

    expect(stored).toHaveLength(0);
    expect(await counts()).toEqual({ ConceptDeclared: 4, LinkEstablished: 2 });
    expect((await rows()).at(-1)).toMatchObject({ eventType: "ConceptDeclared", streamKey: wikiNodeStreamKey("delta"), streamVersion: 1 });
  },
);

it.skipIf(!reachable)("does not re-declare a node an OBSERVING run already stated", async () => {
  // The observing path first, with no genesis involved: a rewrite declares `alpha` and states its
  // link, exactly as T7's sink wrapper does inside a page batch.
  await inBatch(async () => {
    await createPageTopologyEmitter(db, stackId)({ slug: "alpha", created: true, established: ["beta"], withdrawn: [] });
  });
  expect(await counts()).toEqual({ ConceptDeclared: 1, LinkEstablished: 1 });

  await run(chainCorpus(), ["gamma"], createPageTopologyEmitter(db, stackId));

  // `alpha` is skipped because its NODE STREAM HAS HISTORY; `beta` and `gamma` are declared, and the
  // alpha→beta edge is not restated by either pass.
  expect(await counts()).toEqual({ ConceptDeclared: 3, LinkEstablished: 2 });
  const declared = (await rows()).filter((row) => row.eventType === "ConceptDeclared").map((row) => row.streamKey);
  expect(declared).toEqual([wikiNodeStreamKey("alpha"), wikiNodeStreamKey("beta"), wikiNodeStreamKey("gamma")]);
});

it.skipIf(!reachable)(
  "decides provenance PER PAGE, and adds nothing of either population on a second pass",
  async () => {
    // The created page's link set does not change, so no page is rewritten: reconciliation states it.
    expect(await mixedPass()).toHaveLength(0);

    // Exact counts per (eventType, genesis) pair: reconciliation COVERS the created page but does not
    // CLAIM it. Two declarations and one edge are backfilled out of the tables; the created page's
    // declaration and its initial edge are this run's own observations.
    const stated = await rows();
    const first = await provenanceCounts();
    expect(first).toEqual({ "ConceptDeclared/genesis": 2, "ConceptDeclared/observed": 1, "LinkEstablished/genesis": 1, "LinkEstablished/observed": 1 });
    const declared = stated.filter((row) => row.eventType === "ConceptDeclared" && row.streamKey === wikiNodeStreamKey("fresh"));
    expect(declared, "a created page is declared exactly once, never twice").toHaveLength(1);
    expect(declared[0]).toMatchObject({ streamVersion: 1, metadata: {} });
    // No page receives BOTH a genesis-flagged and an observed statement of the same fact in one run,
    // and one scope holds ONE instant: the backfilled facts and the observed ones share it.
    expect(new Set(stated.map((row) => `${row.eventType}:${row.streamKey}`)).size).toBe(stated.length);
    expect(new Set(stated.map((row) => row.occurredAt)).size).toBe(1);

    expect(await mixedPass()).toHaveLength(0);
    expect(await provenanceCounts(), "a second pass adds nothing of EITHER provenance").toEqual(first);
  },
);

it.skipIf(!reachable)(
  "reconciles a link GENERATION typed into a page that already has history, in ONE fact",
  async () => {
    await reconciled();
    const before = (await rows()).length;

    // Generation stored alpha's new body carrying a link to gamma, and the resolver rewrites NOTHING:
    // its delta is the before/after of its own read-modify-write, and both sides are the same body.
    // So the log can only learn this edge by being compared against the index.
    const typed = [concept("alpha", "Alpha cites [[beta|Beta]] and [[gamma|Gamma]] here."), concept("beta", "Beta cites [[gamma|Gamma]] here."), concept("gamma", "Gamma stands alone.")];
    expect(await run(typed, [], createPageTopologyEmitter(db, stackId))).toHaveLength(0);

    const added = (await rows()).slice(before);
    // EXACTLY the missing direction, and exactly one row: nothing is re-stated, nothing is withdrawn.
    expect(added.map((row) => row.eventType)).toEqual(["LinkEstablished"]);
    expect(added[0]).toMatchObject({ streamKey: wikiEdgeStreamKey("alpha", "gamma"), streamVersion: 1, metadata: { genesis: true } });
    // And the Stack is in sync afterwards: a third pass states nothing at all.
    await run(typed, [], createPageTopologyEmitter(db, stackId));
    expect(await rows()).toHaveLength(before + 1);
  },
);

it.skipIf(!reachable)(
  "withdraws the edges AND retires the node of a page that VANISHED from the index, in TWO facts",
  async () => {
    const alpha = concept("alpha", "Alpha stands alone.");
    const beta = concept("beta", "Beta cites [[gamma|Gamma]] here.");
    const gamma = concept("gamma", "Gamma stands alone.");
    await run([alpha, beta, gamma], [], createPageTopologyEmitter(db, stackId));
    const before = (await rows()).length;

    // `beta` is no longer in the index: no run will state an EDGE of its own — a deleted page states
    // nothing — so reconciliation is the ONLY thing that can close its edge.
    await run([alpha, gamma], [], createPageTopologyEmitter(db, stackId));

    const added = (await rows()).slice(before);
    // THE EDGE CLAIM, on its own: exactly one edge fact, the vanished page's outgoing edge, backfilled.
    const edges = added.filter((row) => row.streamKind === "edge");
    expect(edges.map((row) => row.eventType)).toEqual(["LinkWithdrawn"]);
    expect(edges[0]).toMatchObject({ streamKey: wikiEdgeStreamKey("beta", "gamma"), streamVersion: 2, metadata: { genesis: true } });
    // THE NODE CLAIM, separately, because a vanished page now produces TWO facts instead of one and
    // they are different claims: the edge closes AND the node is retired. The node fact is a
    // `ConceptDeprecated` on the identity `wikiNodeStreamKey("beta")` derives, flagged as a BACKFILL
    // — reconciliation inferred it from the index's ABSENCE, it did not observe the page end.
    const nodes = added.filter((row) => row.streamKind === "node");
    expect(nodes.map((row) => row.eventType)).toEqual(["ConceptDeprecated"]);
    expect(nodes[0]).toMatchObject({ streamKey: wikiNodeStreamKey("beta"), metadata: { genesis: true } });
  },
);

it.skipIf(!reachable)(
  "does not double-state an edge when ONE run both reconciles and rewrites",
  async () => {
    await reconciled();
    const before = (await rows()).length;

    // `beta` gained a link to delta at GENERATION time and is ALSO rewritten this run (the resolver
    // wraps the second mention of Gamma, which changes no link): reconciliation is the only channel
    // that can state beta→delta, and the delta of that same page must then say nothing about it.
    // `gamma` is rewritten and gains a link the resolver itself establishes, as an OBSERVATION.
    const corpus = [
      concept("alpha", "Alpha cites [[beta|Beta]] here."),
      concept("beta", "Beta cites [[gamma|Gamma]] and [[delta|Delta]]. Gamma is relevant."),
      concept("gamma", "Gamma mentions Alpha in passing."), concept("delta", "Delta stands alone."),
    ];
    await run(corpus, ["beta", "gamma"], createPageTopologyEmitter(db, stackId));

    const added = (await rows()).slice(before);
    // Three facts, and NO stream stated twice: one backfilled establishment, one declaration of the
    // page that appeared, and the one edge this run observed.
    expect(new Set(added.map((row) => row.streamKey)).size, `double-stated in ${JSON.stringify(added)}`).toBe(added.length);
    expect(added.filter((row) => row.metadata.genesis !== true).map((row) => row.streamKey)).toEqual([wikiEdgeStreamKey("gamma", "alpha")]);
    expect(added.filter((row) => row.metadata.genesis === true).map((row) => `${row.eventType}:${row.streamKey}`))
      .toEqual([`LinkEstablished:${wikiEdgeStreamKey("beta", "delta")}`, `ConceptDeclared:${wikiNodeStreamKey("delta")}`]);
  },
);

it.skipIf(!reachable)("emits only deltas on top of reconciliation in a later compile", async () => {
  await run([concept("alpha", "Alpha stands alone."), concept("beta", "Beta stands alone.")], ["alpha"], createPageTopologyEmitter(db, stackId));
  const before = await rows();
  expect(before).toHaveLength(2);

  // The same corpus, now with alpha's body naming beta: the only fact left to state is the edge, at
  // version 1 of its own stream, because reconciliation stated no edge for alpha.
  await run([concept("alpha", "Alpha mentions Beta in passing."), concept("beta", "Beta stands alone.")], ["alpha"], createPageTopologyEmitter(db, stackId));

  const added = (await rows()).slice(before.length);
  expect(added.map((row) => row.eventType)).toEqual(["LinkEstablished"]);
  expect(added[0]).toMatchObject({ streamKey: wikiEdgeStreamKey("alpha", "beta"), metadata: {} });
});

it.skipIf(!reachable)(
  "states nothing and hands the sink byte-identical bodies when the run resolves no port",
  async () => {
    const withPort = await run(chainCorpus(), ["gamma"], createPageTopologyEmitter(db, stackId));
    const logged = await rows();
    const withoutPort = await run(chainCorpus(), ["gamma"]);
    expect(withoutPort).toEqual(withPort);
    expect(await rows(), "a run with no port emits nothing at all").toEqual(logged);
  },
);

it.skipIf(!reachable)(
  "lets a genuine race SURFACE as ConcurrencyError instead of reading it as already stated",
  async () => {
    const entries: PageTopologyIndexEntry[] = [{ slug: "alpha", created: false, links: ["beta"] }, { slug: "beta", created: false, links: [] }];
    const release = deferred();
    const winnerStated = deferred();
    const winner = settle(reconcilePass(entries, release.promise, winnerStated));
    await winnerStated.promise;
    // The loser folds its OWN view of the log, which cannot see the winner's uncommitted facts.
    const loser = settle(reconcilePass(entries, Promise.resolve(), deferred()));
    try {
      await waitForBlockedWriter();
    } finally {
      release.resolve();
    }
    expect((await winner).ok, "the first reconciliation pass must commit").toBe(true);
    const outcome = await loser;
    if (outcome.ok) throw new Error("a conflicting reconciliation append was ACCEPTED, so nothing arbitrated it");
    expect(outcome.error).toBeInstanceOf(ConcurrencyError);
    if (!(outcome.error instanceof ConcurrencyError)) throw new Error("not a ConcurrencyError");
    expect(outcome.error.sqlState).toBe("23505");
    // The refused pass stored nothing: the log holds exactly the winner's three facts.
    expect(await counts()).toEqual({ ConceptDeclared: 2, LinkEstablished: 1 });
  },
);

it.skipIf(!reachable)("measures the reconciliation, and REPORTS the bound it is claimed at", async () => {
  // A corpus large enough to show the delta, and a log with history: 200 pages, one link each.
  const big = bigCorpus();
  const index = bigIndex(big);
  await run(big, ["gen-p199"], createPageTopologyEmitter(db, stackId));
  expect(await rows(), "200 declarations and 199 links were backfilled").toHaveLength(399);

  // Each unit is measured TWICE and the second reading is reported: a first call on a cold
  // connection measures the connection, not the pass.
  const steady = await warmThenMeasure((handle) => reconcileWith(handle, index));
  const shipped = await warmThenMeasure(foldLog);
  const perPage = await warmThenMeasure(async (handle) => {
    const store = createEventStore(handle);
    for (const entry of big) await store.readStream(stackId, "node", wikiNodeStreamKey(entry.slug));
    return big.length;
  });
  const semiJoin = await warmThenMeasure((handle) => missingNodes(handle, big.map((entry) => entry.slug)));
  console.log(
    `[reconcile] in-sync pass: ${steady.statements} statement(s), ${steady.rows} fact(s) emitted, ${steady.ms.toFixed(1)} ms | ` +
      `shipped fold: ${shipped.statements} statement(s), ${shipped.rows} rows fetched, ${shipped.ms.toFixed(1)} ms | ` +
      `rejected per-page probe: ${perPage.statements} statements, ${perPage.ms.toFixed(1)} ms | ` +
      `rejected semi-join: ${semiJoin.statements} statement, ${semiJoin.rows} rows returned, ${semiJoin.ms.toFixed(1)} ms | ` +
      `${big.length} pages, log 399 rows`,
  );

  expect(steady.statements, "reconciliation adds NO statement of its own").toBe(1);
  expect(steady.rows, "a Stack already in sync emits ZERO facts").toBe(0);
  expect(shipped.rows, "the fold fetches the LOG's rows, never zero").toBe(399);
  expect(perPage.statements, "one statement per page is the N+1 shape this task forbids").toBe(200);
  expect(semiJoin.rows, "a set-difference semi-join returns ZERO rows in the steady state").toBe(0);

  // The two gap populations, in ONE pass: page 0 loses its link (a withdrawal) and page 1 gains one
  // (an establishment). Exactly the two missing directions, one fact each, nothing else.
  const before = (await rows()).length;
  const drifted = index.map((entry, at) => at === 0 ? { ...entry, links: [] } : at === 1 ? { ...entry, links: [...entry.links, "gen-p003"] } : entry);
  const drift = await timeSelection((handle) => reconcileWith(handle, drifted));
  expect((await rows()).slice(before).map((row) => `${row.eventType}:${row.streamKey}`)).toEqual([
    `LinkEstablished:${wikiEdgeStreamKey("gen-p001", "gen-p003")}`, `LinkWithdrawn:${wikiEdgeStreamKey("gen-p000", "gen-p001")}`,
  ]);
  console.log(`[reconcile] drift pass: ${drift.statements} statement(s), ${drift.rows} fact(s) emitted, ${drift.ms.toFixed(1)} ms`);

  // A second, disjoint corpus makes the log ~3x longer, which is the number that matters: the fold
  // fetches the LOG, so its rows grow with it while the page set stays the same size.
  await run(bigCorpus("gen2-p", 400), ["gen2-p399"], createPageTopologyEmitter(db, stackId));
  const longer = await warmThenMeasure(foldLog);
  console.log(`[reconcile] fold on the longer log: ${longer.statements} statement(s), ${longer.rows} rows fetched, ${longer.ms.toFixed(1)} ms`);
  expect(longer.rows, "the fold's cost is the LOG's length, not the page set's").toBeGreaterThan(shipped.rows);
});

/**
 * The index the measurement case reconciles against: one entry per page, with the links its body
 * carries, read by the SAME extractor the resolver's deltas use.
 *
 * @param big - The corpus.
 * @returns One entry per page, none of them created by this run.
 */
function bigIndex(big: readonly ResolverPage[]): PageTopologyIndexEntry[] {
  return big.map((page) => ({ slug: page.slug, created: false, links: extractWikilinkSlugs(page.body) }));
}

/**
 * Run ONE reconciliation pass on a statement-counting handle, reporting how many facts it emitted.
 *
 * @param handle - The counting handle the emitter folds the log through.
 * @param pages - The index to reconcile against.
 * @returns The rows this pass added to the log.
 */
async function reconcileWith(handle: DatabaseHandle, pages: readonly PageTopologyIndexEntry[]): Promise<number> {
  const before = (await rows()).length;
  await inBatch(async () => { await createPageTopologyEmitter(handle, stackId).reconcile({ pages }); });
  return (await rows()).length - before;
}

/**
 * One reconciliation pass inside its own transaction, holding the COMMIT until `release` resolves.
 *
 * @param entries - The index the pass states.
 * @param release - Resolved by the case once its competitor is provably blocked.
 * @param stated - Resolved once this pass has appended.
 * @returns Nothing, after the commit.
 */
async function reconcilePass(
  entries: readonly PageTopologyIndexEntry[],
  release: Promise<void>,
  stated: Deferred,
): Promise<void> {
  await inBatch(async () => {
    await createPageTopologyEmitter(db, stackId).reconcile({ pages: entries });
    stated.resolve();
    await release;
  });
}

/** The 200-page corpus the measurement case uses: one page per entry, each linking to the next. */
function bigCorpus(prefix = "gen-p", count = 200): ResolverPage[] {
  return Array.from({ length: count }, (_unused, index) => {
    const slug = `${prefix}${String(index).padStart(3, "0")}`, next = `${prefix}${String(index + 1).padStart(3, "0")}`;
    // The piped form names the target's real title, so the final link gate keeps the link and the
    // pass states the page's links without the run rewriting anything.
    return concept(slug, index === count - 1 ? "" : `Cites [[${next}|Gen P${String(index + 1).padStart(3, "0")}]].`);
  });
}

/**
 * The SHIPPED selection: the one `readFrom` the emission scope folds for its version cursor.
 *
 * @param handle - The counting handle the store reads through.
 * @returns The rows the fold fetched.
 */
async function foldLog(handle: DatabaseHandle): Promise<number> {
  const read = await createEventStore(handle).readFrom(stackId, "wiki", "0");
  return read.length;
}

/** Statements issued, rows fetched and wall time of one measured unit. */
interface Measured {
  readonly statements: number;
  readonly rows: number;
  readonly ms: number;
}

/**
 * Measure one unit after a discarded warm-up call.
 *
 * @param work - The unit, given the counting handle, returning the row count it fetched.
 * @returns The second reading: statements, rows and wall time.
 */
async function warmThenMeasure(work: (handle: DatabaseHandle) => Promise<number>): Promise<Measured> {
  await timeSelection(work);
  return await timeSelection(work);
}

/**
 * Time one unit of work against a statement-COUNTING handle.
 *
 * The counter sits on the handle the unit issues its statements through, so "one statement" is
 * observed rather than assumed: a second read anywhere inside the unit is a second statement and
 * would fail the assertion.
 *
 * @param work - The unit, given the counting handle, returning the row count it fetched.
 * @returns The statements it issued, the rows it reported, and its wall time.
 */
async function timeSelection(work: (handle: DatabaseHandle) => Promise<number>): Promise<Measured> {
  let statements = 0;
  const execute = (statement: Parameters<DatabaseHandle["execute"]>[0]) => { statements += 1; return db.execute(statement as never); };
  const handle: DatabaseHandle = { execute, transaction: (run_) => db.transaction(run_) };
  const started = performance.now();
  const fetched = await work(handle);
  return { statements, rows: fetched, ms: performance.now() - started };
}

/**
 * The rejected selection, as ONE `not exists` set-difference semi-join over the candidate keys.
 *
 * @param handle - The counting handle to issue it on.
 * @param slugs - The pages to probe.
 * @returns How many candidate rows came back (zero in the steady state).
 */
async function missingNodes(handle: DatabaseHandle, slugs: readonly string[]): Promise<number> {
  const keys = JSON.stringify(slugs.map((slug) => wikiNodeStreamKey(slug)));
  const missing = (await handle.execute(sql`
    select candidate.stream_key from jsonb_array_elements_text(${keys}::jsonb) as candidate(stream_key)
    where not exists (
      select 1 from public.graph_events e
      where e.stack_id = ${stackId}::uuid and e.graph_kind = 'wiki'
        and e.stream_kind = 'node' and e.stream_key = candidate.stream_key
    )
  `)) as unknown as unknown[];
  return missing.length;
}

/** One-shot signal. */
interface Deferred {
  readonly promise: Promise<void>;
  resolve(): void;
}

/**
 * Build a one-shot signal.
 *
 * @returns The deferred whose promise settles when `resolve` is called.
 */
function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((settle_) => {
    resolve = settle_;
  });
  return { promise, resolve };
}

/** The outcome of a promise, kept as a value for an assertion. */
type Settled<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: unknown };

/**
 * Await `work` as a value, keeping a rejection for an assertion.
 *
 * @param work - The promise to settle.
 * @returns Its value, or the error it rejected with.
 */
async function settle<T>(work: Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await work };
  } catch (error) {
    return { ok: false, error };
  }
}

/**
 * Wait until a writer is blocked on another transaction's lock.
 *
 * @throws When no writer is waiting within ten seconds, naming the wait that never happened.
 */
async function waitForBlockedWriter(): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const blocked = (await db.execute(sql`
      select 1 from pg_locks where locktype = 'transactionid' and not granted limit 1
    `)) as unknown as unknown[];
    if (blocked.length > 0) return;
    await new Promise((settle) => setTimeout(settle, 25));
  }
  throw new Error("no writer reached the unique index within 10s, so the race never happened");
}
