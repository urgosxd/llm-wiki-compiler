/**
 * @file The scaffolding BOTH halves of the reconcile-vs-projection window share:
 * `test/topology-reconcile.test.ts` and `test/topology-projection.test.ts`.
 *
 * ## Why this module exists at all
 *
 * Those two files were ONE file, `test/topology-reconcile-vs-projection.test.ts`, at 391 of the 399
 * non-comment lines the house rule allows. The width was not the defect the split repairs — the
 * defect was that three assertions about the comparison's narrowing rule shared a single `it`, so
 * the first to fail aborted the other two and the RED named the wrong pin. Splitting the CLAIMS into
 * cases is only half of that repair; the other half is that both files stage the SAME corpora
 * through the SAME production seams, and a second copy of that plumbing is where a change to the
 * tenant scope, the port or the index would be made once and forgotten once.
 *
 * So the plumbing and the corpora live here, and NO CLAIM does: every assertion still belongs to the
 * file whose concern it pins, and this module asserts nothing.
 *
 * ## Why the seam is the real one, and not a fixture convenience
 *
 * Every corpus below is stated through the PRODUCTION port (`createPageTopologyEmitter`) inside the
 * same batch scope the resolver uses, and the pages are written through the PRODUCTION sink
 * (`createPageWriteSink`), so `wiki.pages.links` is the compiler's artefact. The database is the
 * shared per-run one, provisioned by one harness per FILE: each file owns a Stack of its own, so the
 * two halves of the split never read each other's rows.
 *
 * ## Why the harness is built by a factory and not at import time
 *
 * A module imported by the runner has no hook to hang a database on, and a Stack provisioned at
 * import time would be spent on a file the runner may still skip. The factory IS the file's
 * top-level await, and the registrar it hands back installs the file's OWN `beforeEach` and
 * `afterAll` while that file is still being collected: the hooks bind to the calling file's cases
 * and to no other file's, so neither half of the split runs its reset over the other's Stack.
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { sql } from "drizzle-orm";
import { afterAll, beforeEach } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";
import { createEventStore } from "@repo/foundation/graph-events";

import { createKgPostgresHarness, type KgPostgresHarness } from "./kg-postgres.js";
import { edgeFactsOfStack, inTenantScope, stageStoredPage } from "./wiki-case.js";
import { comparePagesTopology, type TopologyComparison } from "./wiki-topology-diff.js";
import type { PageBatchTransaction, PageTopologyIndexEntry } from "../../packages/wiki/src/trust/page-apply.js";
import {
  resolveAndApplyLinks,
  type ResolverPage,
  type ResolverPageSource,
} from "../../packages/wiki/src/compiler/resolver.js";
import { createPageWriteSink } from "../../packages/wiki/src/dimensions/wiki/page-write-sink.js";
import { createPageTopologyEmitter } from "../../packages/wiki/src/dimensions/wiki/topology-emission.js";
import {
  projectWikiTopology,
  rebuildWikiPageLinks,
  type WikiTopologyProjection,
} from "../../packages/wiki/src/dimensions/wiki/topology-projection.js";
import { WIKI_PAGE_DIRECTORY, wikiPageId } from "../../packages/wiki/src/dimensions/wiki/page-topology-identity.js";
import { resolvedTargets } from "../../packages/wiki/src/compiler/resolved-targets.js";
import { buildFrontmatter } from "../../packages/wiki/src/utils/markdown.js";

/** One edge of a topology, as `[fromPageId, toPageId]`. */
export type Edge = readonly [string, string];

/** One row of the difference between the projection and the index, and which side holds it. */
export interface Difference {
  /** The side that holds this row and not the other. */
  readonly direction: string;
  /** The edge, as `from -> to` over qualified page ids. */
  readonly edge: string;
}

/** The alias page the merge ends. */
export const ALIAS = "vector-db";

/** The page the alias links to and is linked from. */
export const KEEPER = "embedding-index";

/** The page that supersedes the alias. */
export const CANONICAL = "vector-database";

/**
 * The index the reconcile is handed once the alias is orphaned.
 *
 * The alias is ABSENT, and so is the link into it: the resolver's index is what a mention resolves
 * against, and an orphaned page is filtered out of it (D3), so a page naming it resolves nothing.
 * These are the resolver's own semantics, not a fixture convenience.
 */
export const POST_MERGE_INDEX: readonly PageTopologyIndexEntry[] = [
  { slug: KEEPER, created: false, body: "Embedding Index cites [[vector-database]]." },
  { slug: CANONICAL, created: false, body: "" },
];

/**
 * The index of the corpus as {@link stageCorpus} states it, before any merge.
 *
 * It is the same shape the resolver hands reconciliation: every page it can see, with the BODY its
 * current bytes hold. Which of those bodies' mentions are EDGES is not stated here and cannot be
 * (`PageTopologyIndexEntry` has no `links` field): the port derives it with the rule the index itself
 * is built with, over the slugs this list holds.
 */
export const STAGED_INDEX: readonly PageTopologyIndexEntry[] = [
  { slug: ALIAS, created: false, body: "Vector DB cites [[embedding-index]]." },
  { slug: KEEPER, created: false, body: "Embedding Index cites [[vector-db]] and [[vector-database]]." },
  { slug: CANONICAL, created: false, body: "" },
];

/** The F10 corpus: SIX pages in a chain, one link each, in the form the gate keeps. */
export const CORPUS = [
  { slug: "alpha-topic", title: "Alpha Topic", body: "Alpha Topic cites [[beta-topic|Beta Topic]] here." },
  { slug: "beta-topic", title: "Beta Topic", body: "Beta Topic cites [[gamma-topic|Gamma Topic]] here." },
  { slug: "gamma-topic", title: "Gamma Topic", body: "Gamma Topic cites [[delta-topic|Delta Topic]] here." },
  { slug: "delta-topic", title: "Delta Topic", body: "Delta Topic cites [[epsilon-topic|Epsilon Topic]] here." },
  { slug: "epsilon-topic", title: "Epsilon Topic", body: "Epsilon Topic cites [[zeta-topic|Zeta Topic]] here." },
  { slug: "zeta-topic", title: "Zeta Topic", body: "Zeta Topic stands alone." },
] as const;

/** The F13 corpus: one source, one member, and two retired identities. */
export const RETIRED = {
  source: "alpha-topic",
  member: "beta-topic",
  /** Retired AFTER the log stated the edge, so the log still holds it: a REAL disagreement. */
  stale: "gamma-topic",
  /** Retired before any run could state it, so it lives in the read model alone: F13's phantom. */
  phantom: "delta-topic",
} as const;

/** One run measured against a handle that COUNTS the statements the emission scope issues. */
export interface MeasuredRun {
  /** Statements the emission scope issued, which is the fold's own reads. */
  readonly statements: number;
  /** Facts the log gained. */
  readonly facts: number;
  /** Pages the resolver wrote. */
  readonly writes: number;
}

/** The edges a projection holds as CURRENT, in the order the projection sorts them. */
export function currentOf(projection: WikiTopologyProjection): Edge[] {
  return projection.links
    .filter((row) => row.validTo === null)
    .map((row) => [row.fromPageId, row.toPageId] as const);
}

/**
 * The edges an index's bodies state, as qualified page-id pairs.
 *
 * The expectation is DERIVED with the producer's own rule (`resolvedTargets`, narrowed by the slugs
 * the index itself holds) rather than read off a declared set, because a declared set is the shape
 * `PageTopologyIndexEntry` no longer carries. It is the same function the port applies, which is what
 * keeps the expectation and the behaviour from being two implementations of one question.
 *
 * @param index - The index, as the resolver would hand it to reconciliation.
 * @returns One qualified pair per edge the index's bodies state.
 */
export function indexEdges(index: readonly PageTopologyIndexEntry[]): Edge[] {
  const known = new Set(index.map((page) => page.slug));
  return index.flatMap((page) => [...resolvedTargets(page.body, known)]
    .map((to) => [wikiPageId(page.slug), wikiPageId(to)] as const));
}

/**
 * The difference between two edge sets, in BOTH directions.
 *
 * One `EXCEPT` per direction, in memory: a row only the projection holds and a row only the index
 * holds are distinguishable instead of cancelling out.
 */
export function diffOf(projected: readonly Edge[], index: readonly Edge[]): Difference[] {
  const label = ([from, to]: Edge): string => `${from} -> ${to}`;
  const inIndex = new Set(index.map(label));
  const inProjection = new Set(projected.map(label));
  const only = (left: readonly string[], right: ReadonlySet<string>, direction: string): Difference[] =>
    left.filter((edge) => !right.has(edge)).map((edge) => ({ direction, edge }));
  return [
    ...only([...inProjection], inIndex, "log_not_in_index"),
    ...only([...inIndex], inProjection, "index_not_in_log"),
  ].sort((one, other) => (one.edge < other.edge ? -1 : one.edge > other.edge ? 1 : 0));
}

/** One page's full markdown: frontmatter plus a paragraph of prose. */
const rendered = (title: string, prose: string): string =>
  `${buildFrontmatter({ title, summary: "test" })}\n\n${prose}\n`;

/**
 * The F10 corpus as the resolver's row-backed source reports it, with `extra` prose appended to
 * alpha.
 *
 * `extra` is the shape a GENERATION stage's edit takes: the body arrives already changed, before the
 * resolver reads it, which is why a before/after comparison inside one phase cannot see it.
 */
function corpusPages(extra = ""): ResolverPage[] {
  return CORPUS.map((entry) => {
    const prose = `${entry.body}${entry.slug === "alpha-topic" ? extra : ""}`;
    return { slug: entry.slug, title: entry.title, content: rendered(entry.title, prose), body: `${prose}\n` };
  });
}

/** The window's database, its Stack, its scratch root, and the steps that need them. */
export type TopologyWindowSuite = Awaited<ReturnType<typeof topologyWindowSuite>>;

/**
 * Provision one file's half of the window.
 *
 * @param label - The suite label; the Stack's domain and the scratch root are derived from it.
 * @returns The bound steps, the corpora, and the registrar that installs the file's lifecycle.
 */
export async function topologyWindowSuite(label: string) {
  const harness = await createKgPostgresHarness(label);
  const { db, stackId, reachable } = harness;
  const root = await mkdtemp(path.join(os.tmpdir(), `${label}-`));
  await mkdir(path.join(root, "wiki", "concepts"), { recursive: true });
  const scope = scopeSteps(harness);
  const projection = projectionSteps(db, stackId, scope.inScope);
  const readings = readingSteps(db, stackId, harness);
  const corpus = corpusSteps(db, stackId, scope.inScope);
  const pages = pagesSteps({ db, stackId, root, inScope: scope.inScope, project: projection.project, edgeFacts: readings.edgeFacts });
  const retirement = retirementSteps(harness, db, stackId, scope.inScope);
  const lifecycle = await lifecycleSteps({ harness, db, stackId, root, reachable });
  return {
    harness, db, stackId, reachable, root,
    ...lifecycle, ...scope, ...projection, ...readings, ...corpus, ...pages, ...retirement,
  };
}

/**
 * The empty-Stack reset, the teardown, and the ONE call that installs both.
 *
 * The hooks live here rather than in each file because they are the same two bodies over the same
 * two closures: a file that spelled them out would be a second copy of the ordering, and a second
 * copy is where the reset or the teardown gets fixed once and forgotten once. It stays FLAT — one
 * nested arrow per hook, no branching — because `max-lines-per-function` counts this function's
 * nested bodies inside its own span.
 */
async function lifecycleSteps(input: {
  harness: KgPostgresHarness;
  db: KgPostgresHarness["db"];
  stackId: string;
  root: string;
  reachable: boolean;
}) {
  const { harness, db, stackId, root, reachable } = input;
  /** An EMPTY log and an empty projection for this Stack, so "zero rows appended" is about one case. */
  async function resetStack(): Promise<void> {
    if (!reachable) return;
    await db.execute(sql`delete from public.graph_events where stack_id = ${stackId}::uuid`);
    await db.execute(sql`delete from wiki.page_links where stack_id = ${stackId}::uuid`);
    await db.execute(sql`delete from wiki.page_nodes where stack_id = ${stackId}::uuid`);
    await db.execute(sql`delete from wiki.pages where stack_id = ${stackId}::uuid`);
  }
  /** Hygiene, not isolation: the Stack is this file's, and the scratch root goes with it. */
  async function close(): Promise<void> {
    await harness.cleanup();
    await rm(root, { recursive: true, force: true });
  }
  /**
   * Install this file's reset and teardown, and hand back the handles its cases destructure.
   *
   * It runs inside the calling file's collection phase, which is the only place a hook can bind to
   * that file; the flag it returns is the same reachability the cases gate themselves on.
   *
   * @returns This Stack's handle, its id, and whether the database answered.
   */
  function registerLifecycle() {
    beforeEach(async () => { await resetStack(); });
    afterAll(async () => { await close(); });
    return { db, stackId, reachable };
  }
  return { resetStack, close, registerLifecycle };
}

/** The tenant-bound scope every write rides, as the production seam builds it. */
function scopeSteps(harness: KgPostgresHarness) {
  /**
   * Run one unit inside the page batch scope, as the production seam builds it.
   *
   * @param work - The unit of work, given the tenant-bound handle.
   * @returns Whatever the unit returned, after the commit.
   */
  async function inScope<T>(work: (tx: DatabaseHandle) => Promise<T>): Promise<T> {
    return await inTenantScope(harness, work);
  }
  return { inScope };
}

/** The production topology port, and the two folds of the log the window reads. */
function projectionSteps(
  db: KgPostgresHarness["db"],
  stackId: string,
  inScope: <T>(work: (tx: DatabaseHandle) => Promise<T>) => Promise<T>,
) {
  /** The production port, on this file's own handle. */
  const port = () => createPageTopologyEmitter(db, stackId);
  /** The projection the log states right now, folded and written nowhere. */
  async function project(): Promise<WikiTopologyProjection> {
    return await projectWikiTopology(createEventStore(db), stackId);
  }
  /** Rebuild BOTH projection tables from the log, on a tenant-bound transaction. */
  async function rebuild(): Promise<WikiTopologyProjection> {
    return await inScope((tx) => rebuildWikiPageLinks(createEventStore(db), tx, stackId));
  }
  return { port, project, rebuild };
}

/** The three readings about the log and the projection's stored rows. */
function readingSteps(db: KgPostgresHarness["db"], stackId: string, harness: KgPostgresHarness) {
  /** Every EDGE fact this Stack's log holds, as `[eventType, edge, backfilled]`, in order. */
  async function edgeFacts(): ReturnType<typeof edgeFactsOfStack> {
    return await edgeFactsOfStack(harness);
  }
  /** How many rows each event type this Stack's wiki log holds. */
  async function tally(): Promise<Record<string, number>> {
    const rows = (await db.execute(sql`
      select event_type as "eventType", count(*)::int as "count"
      from public.graph_events
      where stack_id = ${stackId}::uuid and graph_kind = 'wiki'
      group by 1
    `)) as unknown as readonly { readonly eventType: string; readonly count: number }[];
    return Object.fromEntries(rows.map((row) => [row.eventType, row.count]));
  }
  /**
   * Every row `wiki.page_links` holds for this Stack, as exact text.
   *
   * Read on the harness connection, which bypasses the policy: this asserts what was STORED. The
   * instants are compared at full precision because two rebuilds of ONE log have to produce the same
   * bytes, not merely the same number of rows.
   */
  async function rowFingerprint(): Promise<string> {
    const stamp = (column: string): string =>
      `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
    const rows = await db.execute(sql.raw(
      `select from_page_id, to_page_id, ${stamp("valid_from")} as valid_from,` +
        ` coalesce(${stamp("valid_to")}, 'open') as valid_to from wiki.page_links` +
        ` where stack_id = '${stackId}' order by from_page_id, to_page_id`,
    ));
    return JSON.stringify(rows);
  }
  return { edgeFacts, tally, rowFingerprint };
}

/** The merge corpus: the alias, its two incident edges, the edge the merge leaves, and the merge. */
function corpusSteps(
  db: KgPostgresHarness["db"],
  stackId: string,
  inScope: <T>(work: (tx: DatabaseHandle) => Promise<T>) => Promise<T>,
) {
  /** Stage the corpus the merge closes edges of, through the PRODUCTION port. */
  async function stageCorpus(): Promise<void> {
    await inScope(async () => {
      const port = createPageTopologyEmitter(db, stackId);
      // A DECLARED DELTA, because these three pages have no markdown anywhere in this corpus: the
      // fixture knows which edges the merge is about and holds no body to derive them from, so it
      // states what it established rather than inventing bytes (S4). Each page is new here, so the
      // log holds nothing for it and `held` contributes no edge of its own.
      await port({ slug: ALIAS, created: true, established: [KEEPER], withdrawn: [] });
      await port({ slug: KEEPER, created: true, established: [ALIAS, CANONICAL], withdrawn: [] });
      await port({ slug: CANONICAL, created: true, established: [], withdrawn: [] });
    });
  }
  /** State the merge that supersedes the alias, in a SECOND emission scope. */
  async function mergeAlias(): Promise<void> {
    // A second scope, and a pause between them, so the merge's instant is strictly after the
    // establishments': a same-instant pair is a zero-length interval, which the projection drops
    // ENTIRELY (a row asserting a validity of no time is the same fact as no row at all).
    await new Promise((settle) => setTimeout(settle, 5));
    await inScope(async () => {
      await createPageTopologyEmitter(db, stackId).merge({ aliasSlug: ALIAS, canonicalSlug: CANONICAL });
    });
  }
  return { stageCorpus, mergeAlias };
}

/** The F10 pages corpus: staged through the REAL writer, resolved through the REAL seam. */
function pagesSteps(input: {
  db: KgPostgresHarness["db"];
  stackId: string;
  root: string;
  inScope: <T>(work: (tx: DatabaseHandle) => Promise<T>) => Promise<T>;
  project: () => Promise<WikiTopologyProjection>;
  edgeFacts: () => ReturnType<typeof edgeFactsOfStack>;
}) {
  const { db, stackId, root, inScope, project, edgeFacts } = input;
  /** Store the corpus through the REAL page writer, so `wiki.pages.links` is the artefact. */
  async function stagePages(): Promise<void> {
    const sink = createPageWriteSink(db, stackId);
    for (const entry of CORPUS) {
      await sink({ directory: WIKI_PAGE_DIRECTORY, slug: entry.slug, body: rendered(entry.title, entry.body) });
    }
  }
  /**
   * Run the REAL resolution seam over the staged corpus, and report how many pages it WROTE.
   *
   * `changed` is the WHOLE corpus, which is the production shape of a compile: every concept the run
   * merged is handed to the resolver, whether or not its composed body differs from the stored one.
   *
   * @param extra - Prose appended to alpha's body.
   * @param emitter - The topology port; defaults to the production one on this file's own handle.
   * @returns How many pages the resolver wrote.
   */
  async function resolveCorpus(extra = "", emitter = createPageTopologyEmitter(db, stackId)): Promise<number> {
    const source: ResolverPageSource = { listConcepts: async () => corpusPages(extra) };
    const sink = createPageWriteSink(db, stackId);
    const batch: PageBatchTransaction = async (work) => await inScope(async () => await work());
    let writes = 0;
    await resolveAndApplyLinks(root, {}, CORPUS.map((entry) => entry.slug), [], source,
      async (request) => { writes += 1; await sink(request); }, undefined, batch, undefined, undefined, emitter);
    return writes;
  }
  /** The pages-side comparison, bound to this suite's handle and the log's own fold. */
  const pagesSideDiff = (narrowTargets?: boolean) => pagesSideComparison(input, narrowTargets);
  /**
   * Measure ONE resolution: the facts its log gained, the pages it wrote, and the statements the
   * emission scope issued.
   *
   * The COUNTING handle is the one handed to the PORT, so the count is the emission scope's own
   * READS: the fold, loaded once per scope and never once per page. The appends ride the page
   * batch's ambient transaction, so they are not this count.
   *
   * @param extra - Prose appended to alpha's body.
   * @returns The three numbers this case reports.
   */
  async function measureRun(extra = ""): Promise<MeasuredRun> {
    let statements = 0;
    const handle: DatabaseHandle = {
      execute: (statement) => { statements += 1; return db.execute(statement as never); },
      transaction: (work) => db.transaction(work),
    };
    const before = (await edgeFacts()).length;
    const writes = await resolveCorpus(extra, createPageTopologyEmitter(handle, stackId));
    const after = (await edgeFacts()).length;
    return { statements, facts: after - before, writes };
  }
  return { stagePages, resolveCorpus, pagesSideDiff, measureRun };
}

/**
 * The pages-side comparison: `wiki.pages.links` against the log's current topology.
 *
 * Both sides come from implementations this window does not own — the read model and the target
 * narrowing from `test/fixtures/wiki-topology-diff.ts`, the log from the same fold the emitter
 * works from — so the comparison cannot agree with itself.
 *
 * It is declared HERE, outside the closure that binds it, because `max-lines-per-function` counts a
 * nested function's body inside its parent. Of the forty lines the ratchet measured on
 * `pagesSteps`, twenty-nine were its four inner bodies and eleven were its own statements; the hoist
 * moves a body and shortens nothing, which is the only way a line count may be brought under a cap.
 *
 * @param input - This suite's handle, its Stack, and the fold the comparison reads the log from.
 * @param narrowTargets - False only where a case measures the rule's own effect.
 * @returns The comparison, in both directions.
 */
async function pagesSideComparison(
  input: { db: KgPostgresHarness["db"]; stackId: string; project: () => Promise<WikiTopologyProjection> },
  narrowTargets = true,
): Promise<TopologyComparison> {
  const { db, stackId, project } = input;
  return await comparePagesTopology({ db, stackId, logEdges: currentOf(await project()), narrowTargets });
}

/** The F13 retirement corpus, where a stale log edge and a read-model phantom coexist. */
function retirementSteps(
  harness: KgPostgresHarness,
  db: KgPostgresHarness["db"],
  stackId: string,
  inScope: <T>(work: (tx: DatabaseHandle) => Promise<T>) => Promise<T>,
) {
  /**
   * Stage the retirement corpus.
   *
   * The log states the source's edges BEFORE either identity is retired, which is the only order
   * that produces a STALE fact; and both retired rows SURVIVE with the flag set, because retirement
   * keeps the row (D3) — which is why `pages.links` keeps naming them and why the narrowing exists.
   */
  async function stageRetirementCorpus(): Promise<void> {
    await stageStoredPage(harness, {
      slug: RETIRED.source,
      title: "Alpha Topic",
      body: `Alpha Topic cites [[${RETIRED.member}|Beta]], [[${RETIRED.stale}|Gamma]] and ` +
        `[[${RETIRED.phantom}|Delta]] here.\n`,
    });
    const targets = [
      [RETIRED.member, "Beta Topic"], [RETIRED.stale, "Gamma Topic"], [RETIRED.phantom, "Delta Topic"],
    ] as const;
    for (const [slug, title] of targets) {
      await stageStoredPage(harness, { slug, title, body: `${title} stands alone.\n` });
    }
    await inScope(async () => {
      const port = createPageTopologyEmitter(db, stackId);
      // A DECLARED DELTA for the source, and the reason is this corpus's whole subject: the log must
      // state the two identities that are ABOUT to retire and NOT the phantom, while the page's own
      // bytes name all three. Handing the body would state the phantom too, because it is still an
      // index member at this instant — so what this fixture established is declared, and the edges it
      // says the log already holds supply the rest (S4).
      await port({ slug: RETIRED.source, created: true, established: [RETIRED.member, RETIRED.stale], withdrawn: [] });
      await port({ slug: RETIRED.member, created: true, established: [], withdrawn: [] });
      await port({ slug: RETIRED.stale, created: true, established: [], withdrawn: [] });
    });
    for (const [slug, title] of [targets[1], targets[2]]) {
      await stageStoredPage(harness, { slug, title, body: `${title} stands alone.\n`, orphaned: true });
    }
  }
  return { stageRetirementCorpus };
}
