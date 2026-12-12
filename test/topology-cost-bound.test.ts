/**
 * @file T14 of `odd/tasks/wiki-event-sourced-topology.md` (S7, D1): the COST of the reconcile
 * backstop, measured and printed so the feature's price is a number in the record and not a promise.
 *
 * ## The bound, stated once
 *
 * **Linear in the log plus the page set, per emitting run.** The fold reads every row the Stack's
 * log holds (linear in the log); the per-page work is one set comparison over the resolver's index
 * (linear in the page set); and neither is rebuilt when a run emits nothing. It sits BESIDE T9's
 * earlier claim — 1 statement, 399 rows fetched, ~3 ms for the genesis selection — so nobody reads
 * the feature's cost as unchanged: the backstop is one more selection per EMITTING run, and the
 * numbers below are what "one more" means on this corpus.
 *
 * ## The three numbers this file produces
 *
 * 1. facts emitted on an IN-SYNC run — must be 0, and is ASSERTED as 0 beside the statement count;
 * 2. facts emitted on EACH gap population measured ALONE — a link the GENERATION stage typed into a
 *    page's body (`generation-typed`), and one it dropped (`generation-dropped`) — each asserted to
 *    be exactly its one missing direction. They are printed on separate lines so no reader can sum
 *    them into a number that describes neither;
 * 3. the wall time of the EMITTING run, printed so it can be compared against the PRE-T10 emission
 *    at `ba44e5b6` on this SAME corpus — 200 pages stating 399 facts at both ends.
 *
 * ## Why the TIMES are printed and the COUNTS are asserted
 *
 * A count here is deterministic: one statement is one statement, and a Stack in sync states exactly
 * zero facts. A millisecond is not — it is a fact about the host, and an assertion on it is a flake
 * in a suite that must never depend on a clock. This repository forbids timing-dependent tests, so
 * the counts are asserted and every duration is PRINTED: a figure that drifts is a reading to
 * re-take, not a red build, and the bound the record cares about is the SHAPE — the fold's rows grow
 * with the log, the set work grows with the page set — which the assertions below pin with no clock.
 *
 * ## Why the measuring handle counts statements
 *
 * The counter sits on the handle the emitter issues its statements through, so "reconciliation adds
 * no statement of its own" is observed rather than assumed: a second read anywhere inside the pass
 * is a second statement and fails the assertion. The two REJECTED shapes are measured the same way —
 * one `readStream` per page, and one semi-join — because "set-based, never N+1" is a claim about a
 * statement count, and a claim nobody counts is a preference.
 *
 * ## Why the log is a REAL `public.graph_events`
 *
 * A pass is measured by what it appends, and whether an append lands is a rule the DATABASE enforces
 * (tenant-bound transaction, unique `(stack, graph, kind, key, version)`), not the module. A fake
 * store would let this file report a duration for work that never happened, so the suite uses the
 * shared per-run database helper and the same app-role discipline as its siblings.
 *
 * ## When this file may skip
 *
 * Same three conditions as the sibling database suites: `createKgPostgresHarness` throws the
 * actionable "no database" failure unless `LLMWIKI_TEST_ALLOW_NO_DATABASE=1`, and the case below
 * registers itself as SKIPPED when the harness reports the database unreachable.
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "os";
import path from "path";
import { performance } from "node:perf_hooks";

import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, expect, it } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";
import { createEventStore } from "@repo/foundation/graph-events";

import { createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { asAppRole } from "./dimensions/kg-runtime-app-role.js";
import {
  resolveAndApplyLinks,
  type ResolverPage,
  type ResolverPageSource,
} from "../packages/wiki/src/compiler/resolver.js";
import type {
  PageBatchTransaction,
  PageTopologyEmitter,
  PageTopologyIndexEntry,
} from "../packages/wiki/src/trust/page-apply.js";
import { withPageBatchTransaction } from "../packages/wiki/src/dimensions/wiki/page-batch-transaction.js";
import { createPageTopologyEmitter } from "../packages/wiki/src/dimensions/wiki/topology-emission.js";
import { wikiEdgeStreamKey, wikiNodeStreamKey } from "../packages/wiki/src/dimensions/wiki/page-topology-identity.js";
import { buildFrontmatter } from "../packages/wiki/src/utils/markdown.js";

const harness = await createKgPostgresHarness("wiki-cost-bound");
const { db, stackId, reachable } = harness;

/** A resolution reads its pending candidates through `env`; empty means the file authority. */
const ENV: NodeJS.ProcessEnv = {};

/** The DELETE this file starts from: an EMPTY log for this Stack, so "399 facts" means one pass. */
const emptyLog = sql`delete from public.graph_events where stack_id = ${stackId}::uuid`;

/** One fact this Stack's log holds, narrowed to the identity a population is judged by. */
interface Fact {
  readonly eventType: string;
  readonly streamKey: string;
}

/** The project root, created empty so the file authority sees no candidates. */
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "topology-cost-"));
  await mkdir(path.join(root, "wiki", "concepts"), { recursive: true });
  await db.execute(emptyLog);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

afterAll(async () => {
  await harness.cleanup();
});

/**
 * One corpus page: it links to `next` when there is a next one.
 *
 * The piped form names the target's REAL title, so the final link gate keeps the link and a pass
 * states the page's links without the run rewriting anything.
 *
 * @param slug - The page's slug.
 * @param next - The slug this page links to, absent for the last page.
 * @returns The page, in the shape a row-backed source reports.
 */
function page(slug: string, next?: string): ResolverPage {
  const title = `Gen ${slug}`;
  const body = next === undefined ? "" : `Cites [[${next}|Gen ${next}]].\n`;
  return { slug, title, content: `${buildFrontmatter({ title, summary: "cost" })}\n\n${body}`, body };
}

/**
 * Build a corpus of `count` pages, each linking to the next and the last linking nowhere.
 *
 * @param prefix - The slug prefix that names the corpus.
 * @param count - How many pages it holds.
 * @returns The pages, in the resolver's index order.
 */
function corpus(prefix: string, count: number): ResolverPage[] {
  return Array.from({ length: count }, (_unused, index) => {
    const at = String(index).padStart(3, "0");
    const next = index + 1 < count ? `${prefix}${String(index + 1).padStart(3, "0")}` : undefined;
    return page(`${prefix}${at}`, next);
  });
}

/**
 * The batch seam every measured unit joins: ONE tenant-bound transaction under the application role.
 *
 * A resolution receives it as its `PageBatchTransaction` seam and a pass reaches the ambient scope
 * through it, so the two can never drift. The harness connects as a superuser, under which a policy
 * is inert, so an append outside `llmwiki_app` would prove nothing about the real path.
 */
const batch: PageBatchTransaction = async (work) => {
  return await asAppRole(harness, async (tx) => {
    await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
    return await withPageBatchTransaction(tx as unknown as DatabaseHandle, work);
  });
};

/** Every fact this Stack's log holds, in registration order. */
async function facts(): Promise<Fact[]> {
  return (await db.execute(sql`
    select event_type as "eventType", stream_key as "streamKey"
    from public.graph_events where stack_id = ${stackId}::uuid order by seq asc
  `)) as unknown as Fact[];
}

/**
 * Run one row-backed resolution with the topology port wired: the EMITTING path.
 *
 * @param pages - The corpus the source reports.
 * @param changed - Slugs this run rewrote.
 * @param emitter - The topology port.
 * @returns Nothing; the case reads the log, never a sink.
 */
async function resolve(
  pages: readonly ResolverPage[],
  changed: readonly string[],
  emitter: PageTopologyEmitter,
): Promise<void> {
  const source: ResolverPageSource = { listConcepts: async () => [...pages] };
  await resolveAndApplyLinks(
    root, ENV, [...changed], [], source, async () => {}, undefined, batch, undefined, undefined, emitter,
  );
}

/** Statements issued, rows fetched and wall time of one measured unit. */
interface Measured {
  readonly statements: number;
  readonly rows: number;
  readonly ms: number;
}

/** One gap population: the pass that repaired it, and the facts it appended. */
interface Population {
  readonly pass: Measured;
  readonly facts: readonly string[];
}

/** The emitting run number 3 compares: the facts it stated, and how long it took. */
interface Emission {
  readonly facts: number;
  readonly ms: number;
}

/** The three numbers the record is written from, plus the probes that report the bound's SHAPE. */
interface CostNumbers {
  readonly pages: number;
  readonly emit: Emission;
  readonly inSync: Measured;
  readonly settled: Measured;
  readonly typed: Population;
  readonly dropped: Population;
  readonly shipped: Measured;
  readonly longer: Measured;
  readonly perPage: Measured;
  readonly semiJoin: Measured;
}

/** The index a pass reconciles against: one entry per page, carrying the BODY the page's bytes hold. */
function bigIndex(pages: readonly ResolverPage[]): PageTopologyIndexEntry[] {
  return pages.map((entry) => ({ slug: entry.slug, created: false, body: entry.body }));
}

/**
 * The same index with ONE page's BODY REPLACED — the shape a generation stage produces.
 *
 * A body and not a link set: generation stores bytes, and which of those bytes' mentions are edges is
 * the port's rule (`resolvedTargets`, over the slugs this index holds), so the fixture states what a
 * generation stage actually writes.
 *
 * @param index - The index to copy.
 * @param at - The entry whose body changes.
 * @param body - The body that page now holds.
 * @returns A new index; the input is not mutated.
 */
function withBody(
  index: readonly PageTopologyIndexEntry[],
  at: number,
  body: string,
): PageTopologyIndexEntry[] {
  return index.map((entry, where) => (where === at ? { ...entry, body } : entry));
}

/**
 * Measure every number the case prints: the emitting run, the in-sync pass, EACH gap population on
 * its own, and the three selection probes T9's condition (c) rejected.
 *
 * Facts are counted OUTSIDE each timed window and on the harness connection, so a reported wall time
 * is the pass itself and never the reporting around it.
 *
 * @returns The numbers, in the order the case prints them.
 */
async function measureCost(): Promise<CostNumbers> {
  // The corpus the record's numbers are taken on: 200 pages, one link each, so 399 facts.
  const big = corpus("gen-p", 200);
  const index = bigIndex(big);
  const emit = await measureEmission(big);
  expect(await facts(), "200 declarations and 199 links were backfilled").toHaveLength(399);

  // A first pass on a cold connection measures the connection, not the pass: warmed and dropped.
  await measurePass(index);
  const inSync = await measurePass(index);
  expect(
    await db.execute(sql`select 1 from wiki.pages where stack_id = ${stackId}::uuid and slug like 'gen-p%'`),
    "S4: the corpus holds no wiki.pages row, so the reconciled index is the only membership in force",
  ).toHaveLength(0);

  // The three selection probes, measured while the log still holds its 399 genesis facts.
  const shipped = await warmThenMeasure(foldLog);
  const perPage = await warmThenMeasure((handle) => probePerPage(handle, big));
  const semiJoin = await warmThenMeasure((handle) => missingNodes(handle, big.map((entry) => entry.slug)));

  // 2a — GENERATION TYPED a link into gen-p001's body, so the log lacks that one direction.
  const typedIndex = withBody(index, 1, "Cites [[gen-p002|Gen gen-p002]] and [[gen-p003|Gen gen-p003]].\n");
  const typed = await measurePopulation(typedIndex);
  // 2b — GENERATION DROPPED gen-p000's link, so the log holds a direction the pages no longer do.
  const droppedIndex = withBody(typedIndex, 0, "");
  const dropped = await measurePopulation(droppedIndex);
  // Both repairs are the log's state now, so the pass after them states NOTHING.
  const settled = await measurePass(droppedIndex);

  // A second, disjoint corpus makes the log much longer: the fold reads the LOG, so its rows grow.
  await resolve(corpus("gen2-p", 400), ["gen2-p399"], createPageTopologyEmitter(db, stackId));
  const longer = await warmThenMeasure(foldLog);
  return { pages: big.length, emit, inSync, settled, typed, dropped, shipped, longer, perPage, semiJoin };
}

/**
 * Time the EMITTING run — the one that states a Stack's whole topology — after a discarded warm-up.
 *
 * The warm-up states a DISJOINT corpus of the same size and shape and the log is then cleared, so
 * the measured corpus still emits its whole topology and the reading is not a cold connection. That
 * is what makes it comparable with the PRE-T10 emission at `ba44e5b6`, measured on this same corpus
 * with the same warm-up: 200 pages stating 399 facts at both ends.
 *
 * @param big - The corpus the measured run states.
 * @returns The facts the run stated, and its wall time.
 */
async function measureEmission(big: readonly ResolverPage[]): Promise<Emission> {
  await resolve(corpus("warm-p", big.length), ["warm-p199"], createPageTopologyEmitter(db, stackId));
  await db.execute(emptyLog);
  const started = performance.now();
  await resolve(big, ["gen-p199"], createPageTopologyEmitter(db, stackId));
  const ms = performance.now() - started;
  return { facts: (await facts()).length, ms };
}

/**
 * One gap population, measured ALONE: the pass, and the facts it appended.
 *
 * The facts are identified as `eventType:streamKey` so a population is judged by WHICH facts it
 * stated and not only by how many, and they are read AFTER the timer stopped.
 *
 * @param pages - The index this population's pass reconciles against.
 * @returns The pass's measurement and the facts it appended.
 */
async function measurePopulation(pages: readonly PageTopologyIndexEntry[]): Promise<Population> {
  const before = (await facts()).length;
  const pass = await measurePass(pages);
  const appended = (await facts()).slice(before).map((row) => `${row.eventType}:${row.streamKey}`);
  return { pass, facts: appended };
}

/**
 * Measure ONE reconciliation pass, with NOTHING but the pass inside the timed window.
 *
 * `rows` is the number of FACTS the pass appended, never rows fetched, and it is read after the
 * timer stopped: a pass is measured by its statements, its facts and its wall time.
 *
 * @param pages - The index to reconcile against.
 * @returns The statements it issued, the facts it appended, and its wall time.
 */
async function measurePass(pages: readonly PageTopologyIndexEntry[]): Promise<Measured> {
  const before = (await facts()).length;
  const counted = await timeSelection(async (handle) => {
    await batch(async () => {
      await createPageTopologyEmitter(handle, stackId).reconcile({ pages });
    });
    return 0;
  });
  return { ...counted, rows: (await facts()).length - before };
}

/**
 * The REJECTED alternative's probe: one `readStream` per page, the N+1 shape T9 condition (c) forbids.
 *
 * @param handle - The counting handle the store reads through.
 * @param big - The corpus.
 * @returns How many stream reads were asked for.
 */
async function probePerPage(handle: DatabaseHandle, big: readonly ResolverPage[]): Promise<number> {
  const store = createEventStore(handle);
  for (const entry of big) await store.readStream(stackId, "node", wikiNodeStreamKey(entry.slug));
  return big.length;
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
 * @param work - The unit, given the counting handle, returning the row count it fetched.
 * @returns The statements it issued, the rows it reported, and its wall time.
 */
async function timeSelection(work: (handle: DatabaseHandle) => Promise<number>): Promise<Measured> {
  let statements = 0;
  const handle: DatabaseHandle = {
    execute: (statement) => { statements += 1; return db.execute(statement as never); },
    transaction: (work) => db.transaction(work),
  };
  const started = performance.now();
  const fetched = await work(handle);
  return { statements, rows: fetched, ms: performance.now() - started };
}

/**
 * Print the numbers in the shape the record quotes them: ONE line per population, so the two gap
 * populations can never be read as a sum, plus the emitting run's and the fold's lines.
 *
 * @param cost - The measured numbers.
 */
function reportCost(cost: CostNumbers): void {
  const { emit, inSync, shipped, perPage, semiJoin, pages, settled, longer } = cost;
  console.log(
    `[reconcile] emitting run: ${emit.facts} fact(s) stated, ${emit.ms.toFixed(1)} ms | ` +
      `in-sync pass: ${inSync.statements} statement(s), ${inSync.rows} fact(s) emitted, ${inSync.ms.toFixed(1)} ms | ` +
      `shipped fold: ${shipped.statements} statement(s), ${shipped.rows} rows fetched, ${shipped.ms.toFixed(1)} ms | ` +
      `rejected per-page probe: ${perPage.statements} statements, ${perPage.ms.toFixed(1)} ms | ` +
      `rejected semi-join: ${semiJoin.statements} statement, ${semiJoin.rows} rows returned, ${semiJoin.ms.toFixed(1)} ms | ` +
      `${pages} pages, log ${shipped.rows} rows`,
  );
  console.log(gapLine("generation-typed", cost.typed));
  console.log(`${gapLine("generation-dropped", cost.dropped)} | settled pass after both: ${settled.rows} fact(s)`);
  console.log(
    `[reconcile] fold on the longer log: ${longer.statements} statement(s), ` +
      `${longer.rows} rows fetched, ${longer.ms.toFixed(1)} ms`,
  );
}

/**
 * One gap population's line, naming its facts so a count cannot stand in for a direction.
 *
 * @param label - The population's name.
 * @param population - The measured population.
 * @returns The line to print.
 */
function gapLine(label: string, population: Population): string {
  const { pass, facts } = population;
  return (
    `[reconcile] ${label} pass: ${pass.statements} statement(s), ${pass.rows} fact(s) emitted, ` +
    `${pass.ms.toFixed(1)} ms | facts=${JSON.stringify(facts)}`
  );
}

it.skipIf(!reachable)("measures the reconcile backstop, and prints the three numbers it owes", async () => {
  const cost = await measureCost();
  reportCost(cost);

  expect(cost.emit.facts, "the emitting run states the whole topology, once").toBe(399);
  expect(cost.inSync.statements, "reconciliation adds NO statement of its own").toBe(1);
  expect(cost.inSync.rows, "NUMBER 1: a Stack already in sync emits ZERO facts").toBe(0);
  expect(cost.shipped.rows, "the fold fetches the LOG's rows, never zero").toBe(399);
  expect(cost.perPage.statements, "one statement per page is the N+1 shape this task forbids").toBe(200);
  expect(cost.semiJoin.statements, "the shipped comparison is ONE set statement").toBe(1);
  expect(cost.semiJoin.rows, "a set-difference semi-join returns ZERO rows in the steady state").toBe(0);

  // NUMBER 2, EACH population on its own: exactly its one missing direction, nothing re-stated.
  expect(cost.typed.pass.rows, "generation-typed costs exactly its missing direction").toBe(1);
  expect(cost.typed.facts, "and it is THAT direction").toEqual([
    `LinkEstablished:${wikiEdgeStreamKey("gen-p001", "gen-p003")}`,
  ]);
  expect(cost.dropped.pass.rows, "generation-dropped costs exactly its missing direction").toBe(1);
  expect(cost.dropped.facts, "and it is THAT direction").toEqual([
    `LinkWithdrawn:${wikiEdgeStreamKey("gen-p000", "gen-p001")}`,
  ]);
  expect(cost.settled.rows, "both repairs are state, not a count: the next pass states nothing").toBe(0);

  // The bound's SHAPE, asserted without a clock: the fold grows with the LOG, not with the pages.
  expect(cost.longer.rows, "the fold's cost is the LOG's length, not the page set's").toBeGreaterThan(
    cost.shipped.rows,
  );
});
