/**
 * @file T9 of `odd/tasks/wiki-event-sourced-topology.md` (S7, D1): GENESIS — the one pass that
 * states the topology of every page this Stack's log has never stated, so a replay covers the WHOLE
 * topology and only deltas follow.
 *
 * ## Why the log is a REAL `public.graph_events`
 *
 * Every claim here is about what the log holds after a resolution ran, and the load-bearing ones are
 * rules the DATABASE enforces rather than the module: an append only lands inside a tenant-bound
 * transaction, the unique `(stack, graph, kind, key, version)` constraint arbitrates two writers, and
 * a refused append leaves nothing behind. A fake store would let this file pass while the real append
 * was refused, while genesis opened a transaction of its own, or while a race was silently absorbed
 * as "already stated" — the three defects T9 exists to prevent. So the suite uses the shared per-run
 * database helper and the same app-role discipline as `test/resolver-emission.test.ts`.
 *
 * `metadata` is read back for every case: condition (b) says a fact BACKFILLED from the read model
 * must always be distinguishable from one OBSERVED in a run, and the only place that can be asserted
 * is the row the log stores.
 *
 * ## What the measurement case is for
 *
 * Condition (c) asks for the cost of the selection, measured on a Stack large enough to show the
 * delta, against the alternatives this task rejected. It prints its numbers and asserts the
 * QUALITATIVE claims (one statement, the log's own rows, zero rows in the steady state for the
 * semi-join, N statements for the per-page probe) so the numbers cannot rot into a comment nobody
 * re-runs.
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
           stream_key as "streamKey", stream_version as "streamVersion",
           to_char(occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "occurredAt",
           metadata, payload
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
  const sink: PageSink = async (request) => {
    stored.push({ slug: request.slug, body: request.body });
  };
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
  return [
    concept("alpha", "Alpha cites [[beta|Beta]] here."),
    concept("beta", "Beta cites [[gamma|Gamma]] here."),
    concept("gamma", "Gamma stands alone."),
  ];
}

/**
 * Run one genesis pass over the three-page chain and return the rows the log received.
 *
 * @returns Every row this Stack's log holds after the pass.
 */
async function genesisOnce(): Promise<EventRow[]> {
  // `gamma` is the rewritten page and holds no link, so the pass states the genesis facts and no
  // delta: the row set is the backfill and nothing else.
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
    const stated = await genesisOnce();

    // Five facts for three pages: three declarations and two links, in the resolver's index order.
    expect(stated.map((row) => row.eventType)).toEqual([
      "ConceptDeclared", "LinkEstablished", "ConceptDeclared", "LinkEstablished", "ConceptDeclared",
    ]);
    expectFact(stated[0], "ConceptDeclared", "node", wikiNodeStreamKey("alpha"));
    expectFact(stated[1], "LinkEstablished", "edge", wikiEdgeStreamKey("alpha", "beta"));
    expectFact(stated[2], "ConceptDeclared", "node", wikiNodeStreamKey("beta"));
    expectFact(stated[3], "LinkEstablished", "edge", wikiEdgeStreamKey("beta", "gamma"));
    expectFact(stated[4], "ConceptDeclared", "node", wikiNodeStreamKey("gamma"));
    // The edges carry the resolved page ids, never a half-identity.
    expect(stated[1]?.payload).toEqual({ fromPageId: "concepts/alpha", toPageId: "concepts/beta" });
  },
);

it.skipIf(!reachable)("states NOTHING on a second genesis pass over the same Stack", async () => {
  const first = await genesisOnce();
  const after = await genesisOnce();

  // Exact counts per event type, not "no error": the second pass must add ZERO rows of every kind.
  expect(await counts()).toEqual({ ConceptDeclared: 3, LinkEstablished: 2 });
  expect(after).toHaveLength(first.length);
  expect(after.map((row) => row.streamKey)).toEqual(first.map((row) => row.streamKey));
});

it.skipIf(!reachable)(
  "picks up a page that appears LATER, and never re-declares one the log already holds",
  async () => {
    await genesisOnce();
    // A fourth page joins the corpus. A marker-based "genesis done" switch would miss it; the
    // stream-history rule states exactly this page and nothing else.
    const grown = [...chainCorpus(), concept("delta", "Delta stands alone.")];
    const stored = await run(grown, ["delta"], createPageTopologyEmitter(db, stackId));

    expect(stored).toHaveLength(0);
    expect(await counts()).toEqual({ ConceptDeclared: 4, LinkEstablished: 2 });
    expect((await rows()).at(-1)).toMatchObject({
      eventType: "ConceptDeclared",
      streamKey: wikiNodeStreamKey("delta"),
      streamVersion: 1,
    });
  },
);

it.skipIf(!reachable)("does not re-declare a node an OBSERVING run already stated", async () => {
  // The observing path first, with no genesis involved: a rewrite declares `alpha` and states its
  // link, exactly as T7's sink wrapper does inside a page batch.
  await inBatch(async () => {
    await createPageTopologyEmitter(db, stackId)({
      slug: "alpha", created: true, established: ["beta"], withdrawn: [],
    });
  });
  expect(await counts()).toEqual({ ConceptDeclared: 1, LinkEstablished: 1 });

  await run(chainCorpus(), ["gamma"], createPageTopologyEmitter(db, stackId));

  // `alpha` is skipped because its NODE STREAM HAS HISTORY; `beta` and `gamma` are declared, and the
  // alpha→beta edge is not restated by either pass.
  expect(await counts()).toEqual({ ConceptDeclared: 3, LinkEstablished: 2 });
  const declared = (await rows())
    .filter((row) => row.eventType === "ConceptDeclared")
    .map((row) => row.streamKey);
  expect(declared).toEqual([
    wikiNodeStreamKey("alpha"), wikiNodeStreamKey("beta"), wikiNodeStreamKey("gamma"),
  ]);
});

it.skipIf(!reachable)(
  "flags the facts it backfilled as genesis, and leaves an observed fact unflagged",
  async () => {
    const stored = await run(
      [concept("alpha", "Alpha mentions Beta in passing."), concept("beta", "Beta stands alone.")],
      ["alpha"],
      createPageTopologyEmitter(db, stackId),
    );

    expect(stored.map((write) => write.slug)).toEqual(["alpha"]);
    const stated = await rows();
    expect(stated.map((row) => row.eventType)).toEqual([
      "ConceptDeclared", "ConceptDeclared", "LinkEstablished",
    ]);
    // The two backfilled facts are marked; the edge the run OBSERVED carries no such key at all.
    expect(stated[0]?.metadata).toEqual({ genesis: true });
    expect(stated[1]?.metadata).toEqual({ genesis: true });
    expect(stated[2]?.metadata).toEqual({});
    // One scope, one instant: genesis and the delta of a run share the scope's fixed instant.
    expect(new Set(stated.map((row) => row.occurredAt)).size).toBe(1);
  },
);

it.skipIf(!reachable)(
  "marks a CREATED page observed and a pre-existing one genesis, separably by the flag alone",
  async () => {
    // The created page's link set does not change, so no page is rewritten: GENESIS is what states it.
    expect(await mixedPass()).toHaveLength(0);

    // Exact counts per (eventType, genesis) pair: genesis COVERS the created page but does not CLAIM
    // it. Two declarations and one edge are backfilled out of the tables; the created page's
    // declaration and its initial edge are this run's own observations.
    expect(await provenanceCounts()).toEqual({
      "ConceptDeclared/genesis": 2, "ConceptDeclared/observed": 1,
      "LinkEstablished/genesis": 1, "LinkEstablished/observed": 1,
    });

    const stated = await rows();
    const declared = stated.filter(
      (row) => row.eventType === "ConceptDeclared" && row.streamKey === wikiNodeStreamKey("fresh"),
    );
    expect(declared, "a created page is declared exactly once, never twice").toHaveLength(1);
    expect(declared[0]).toMatchObject({ streamVersion: 1, metadata: {} });
    // No page receives BOTH a genesis-flagged and an observed statement of the same fact in one run.
    expect(new Set(stated.map((row) => `${row.eventType}:${row.streamKey}`)).size).toBe(stated.length);
  },
);

it.skipIf(!reachable)("states nothing on a second pass, for EITHER provenance population", async () => {
  await mixedPass();
  const before = await provenanceCounts();

  expect(await mixedPass()).toHaveLength(0);
  expect(await provenanceCounts(), "a second pass adds nothing of EITHER provenance").toEqual(before);
});

it.skipIf(!reachable)("emits only deltas on top of genesis in a later compile", async () => {
  await run(
    [concept("alpha", "Alpha stands alone."), concept("beta", "Beta stands alone.")],
    ["alpha"],
    createPageTopologyEmitter(db, stackId),
  );
  const before = await rows();
  expect(before).toHaveLength(2);

  // The same corpus, now with alpha's body naming beta: the only fact left to state is the edge, at
  // version 1 of its own stream, because genesis stated no edge for alpha.
  await run(
    [concept("alpha", "Alpha mentions Beta in passing."), concept("beta", "Beta stands alone.")],
    ["alpha"],
    createPageTopologyEmitter(db, stackId),
  );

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
    const entries: PageTopologyIndexEntry[] = [
      { slug: "alpha", links: ["beta"] },
      { slug: "beta", links: [] },
    ];
    const release = deferred();
    const winnerStated = deferred();
    const winner = settle(genesisPass(entries, release.promise, winnerStated));
    await winnerStated.promise;
    // The loser folds its OWN view of the log, which cannot see the winner's uncommitted facts.
    const loser = settle(genesisPass(entries, Promise.resolve(), deferred()));
    try {
      await waitForBlockedWriter();
    } finally {
      release.resolve();
    }
    expect((await winner).ok, "the first genesis pass must commit").toBe(true);
    const outcome = await loser;
    if (outcome.ok) throw new Error("a conflicting genesis append was ACCEPTED, so nothing arbitrated it");
    expect(outcome.error).toBeInstanceOf(ConcurrencyError);
    if (!(outcome.error instanceof ConcurrencyError)) throw new Error("not a ConcurrencyError");
    expect(outcome.error.sqlState).toBe("23505");
    // The refused pass stored nothing: the log holds exactly the winner's three facts.
    expect(await counts()).toEqual({ ConceptDeclared: 2, LinkEstablished: 1 });
  },
);

it.skipIf(!reachable)("measures the genesis selection, and the two alternatives it rejected", async () => {
  // A corpus large enough to show the delta, and a log with history: 200 pages, one link each.
  const big = bigCorpus();
  await run(big, ["gen-p199"], createPageTopologyEmitter(db, stackId));
  expect(await rows(), "200 declarations and 199 links were backfilled").toHaveLength(399);

  // Each unit is measured TWICE and the second reading is reported: a first call on a cold
  // connection measures the connection, not the selection.
  const shipped = await warmThenMeasure(foldLog);
  const perPage = await warmThenMeasure(async (handle) => {
    const store = createEventStore(handle);
    for (const entry of big) await store.readStream(stackId, "node", wikiNodeStreamKey(entry.slug));
    return big.length;
  });
  const semiJoin = await warmThenMeasure((handle) => missingNodes(handle, big.map((entry) => entry.slug)));
  console.log(
    `[genesis] shipped selection: ${shipped.statements} statement(s), ${shipped.rows} rows fetched, ` +
      `${shipped.ms.toFixed(1)} ms | rejected per-page probe: ${perPage.statements} statements, ` +
      `${perPage.ms.toFixed(1)} ms | rejected semi-join: ${semiJoin.statements} statement, ` +
      `${semiJoin.rows} rows returned, ${semiJoin.ms.toFixed(1)} ms | ${big.length} pages, log 399 rows`,
  );

  expect(shipped.statements, "the selection is ONE query").toBe(1);
  expect(shipped.rows, "the fold fetches the LOG's rows, never zero").toBe(399);
  expect(perPage.statements, "one statement per page is the N+1 shape this task forbids").toBe(200);
  expect(semiJoin.statements).toBe(1);
  expect(semiJoin.rows, "a set-difference semi-join returns ZERO rows in the steady state").toBe(0);

  // A second, disjoint corpus makes the log ~3x longer, which is the number that matters: the
  // shipped selection fetches the LOG, so its rows grow with it, while the semi-join's rows stay 0.
  await run(bigCorpus("gen2-p", 400), ["gen2-p399"], createPageTopologyEmitter(db, stackId));
  const longer = await warmThenMeasure(foldLog);
  console.log(
    `[genesis] shipped selection on the longer log: ${longer.statements} statement(s), ` +
      `${longer.rows} rows fetched, ${longer.ms.toFixed(1)} ms`,
  );
  expect(longer.rows, "the fold's cost is the LOG's length, not the page set's").toBeGreaterThan(
    shipped.rows,
  );
});

/**
 * One genesis pass inside its own transaction, holding the COMMIT until `release` resolves.
 *
 * @param entries - The index the pass states.
 * @param release - Resolved by the case once its competitor is provably blocked.
 * @param stated - Resolved once this pass has appended.
 * @returns Nothing, after the commit.
 */
async function genesisPass(
  entries: readonly PageTopologyIndexEntry[],
  release: Promise<void>,
  stated: Deferred,
): Promise<void> {
  await inBatch(async () => {
    await createPageTopologyEmitter(db, stackId).genesis({ pages: entries });
    stated.resolve();
    await release;
  });
}

/** The 200-page corpus the measurement case uses: one page per entry, each linking to the next. */
function bigCorpus(prefix = "gen-p", count = 200): ResolverPage[] {
  return Array.from({ length: count }, (_unused, index) => {
    const slug = `${prefix}${String(index).padStart(3, "0")}`;
    const next = `${prefix}${String(index + 1).padStart(3, "0")}`;
    const title = `Gen P${String(index + 1).padStart(3, "0")}`;
    // The piped form names the target's real title, so the final link gate keeps the link and the
    // pass states the page's links without the run rewriting anything.
    return concept(slug, index === count - 1 ? "" : `Cites [[${next}|${title}]].`);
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
async function warmThenMeasure(
  work: (handle: DatabaseHandle) => Promise<number>,
): Promise<Measured> {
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
  const handle: DatabaseHandle = {
    execute: (statement) => {
      statements += 1;
      return db.execute(statement as never);
    },
    transaction: (run_) => db.transaction(run_),
  };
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
