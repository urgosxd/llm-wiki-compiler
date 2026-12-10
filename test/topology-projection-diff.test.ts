/**
 * @file T4 of `odd/tasks/wiki-event-sourced-topology.md` (S1, S3, S7, D1, D5): the SHADOW
 * PROJECTION — the wiki topology rebuilt from the log alone into `wiki.page_links`, diffed against
 * the topology the compiler writes today, in BOTH directions.
 *
 * ## Why the two sides are produced by two different subsystems
 *
 * The comparison is worthless if both sides come from the same reader. So the LOG side is folded out
 * of `public.graph_events` by `topology-projection.ts`, which reads nothing but the log, and the
 * READ-MODEL side is `wiki.pages.links` — the rendered artefact the compiler writes through its own
 * single writer (`upsertStoredPage`), never a fresh extraction from the bodies the emitter also
 * reads. The emitter is checked against a table it does not produce and never reads, which is the
 * only shape of this diff that can fail.
 *
 * ## Why a REAL compile, and not hand-built events
 *
 * Every corpus here is produced by `compileAndReport`, the public entry point, with only the model
 * stubbed: the facts come from the resolver seam that really emits them, and `links` comes from
 * `buildPage` over the bytes the real sink really stored. Hand-building the events would prove that
 * this file's fold agrees with this file's expectations, which is nothing.
 *
 * ## The scope is the WHOLE Stack, with no exclusion list
 *
 * The pages side is every non-orphaned `concepts` page and every link it holds: no sampling, no
 * "except genesis" clause, no per-page filter. That is binding rule 6 and the Manager's decision
 * (feature document L10), and it is only honest because T9's genesis states the whole topology of a
 * Stack before any delta — the "genesis only" case below exercises exactly that.
 *
 * ## The diff is quoted, in both directions, whatever it says
 *
 * {@link topologyDiff} returns the rows on each side and {@link expectEmptyDiff} prints them, with
 * the population each side holds, before asserting. "Empty" is an observation about real output
 * here, and the population counts are what keep an empty DIFF from being an empty COMPARISON.
 *
 * ## Where the same-instant, merge and ambiguous logs come from
 *
 * Three of the required cases cannot come from a compile: a compile stamps one instant per emission
 * scope and never rewrites a page twice in a run; a merge is a property of the page set rather than
 * of a source edit; and an alias claim is likewise a page-set fact. All three therefore drive the
 * REAL emitter — the port the resolver calls (`createPageTopologyEmitter`) and, for the alias case,
 * the real resolution seam (`resolveAndApplyLinks`) — instead of inserting rows into `graph_events`
 * by hand. The events are still the production ones, appended through `EventStore.append`.
 *
 * ## When this file may skip
 *
 * Same conditions as the sibling database suites: `createKgPostgresHarness` throws the actionable
 * "no database" failure unless `LLMWIKI_TEST_ALLOW_NO_DATABASE=1`, and the cases below register
 * themselves as SKIPPED when the harness reports the database unreachable.
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";
import { createEventStore } from "@repo/foundation/graph-events";

import { DATABASE_URL, createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { asAppRole, sqlStateOf } from "./dimensions/kg-runtime-app-role.js";
import { captureProcessIo } from "./fixtures/process-io.js";
import { stubCompileProvider } from "./fixtures/compile-provider.js";
import { compileAndReport } from "../packages/wiki/src/compiler/index.js";
import {
  resolveAndApplyLinks, type ResolverPage, type ResolverPageSource,
} from "../packages/wiki/src/compiler/resolver.js";
import { saveSourceDocument } from "../packages/wiki/src/dimensions/wiki/source-documents-store.js";
import { createPageWriteSink } from "../packages/wiki/src/dimensions/wiki/page-write-sink.js";
import { withPageBatchTransaction } from "../packages/wiki/src/dimensions/wiki/page-batch-transaction.js";
import { createPageTopologyEmitter } from "../packages/wiki/src/dimensions/wiki/topology-emission.js";
import {
  projectWikiTopology, rebuildWikiPageLinks,
  type WikiTopologyProjection,
} from "../packages/wiki/src/dimensions/wiki/topology-projection.js";
import { WIKI_PAGE_DIRECTORY, wikiPageId } from "../packages/wiki/src/dimensions/wiki/page-topology-identity.js";
import { buildFrontmatter } from "../packages/wiki/src/utils/markdown.js";
import type { CompileResult } from "../packages/wiki/src/utils/types.js";

const harness = await createKgPostgresHarness("wiki-topology-projection-diff");
const { db, stackId, reachable } = harness;

/**
 * The environment every run here uses: a Stack, so pages and state are ROWS, plus a stubbed model.
 *
 * Embeddings are off because they are not what this file measures.
 */
const ENV: NodeJS.ProcessEnv = {
  AKS_DATABASE_URL: DATABASE_URL,
  AKS_STACK_ID: stackId,
  LLMWIKI_PROVIDER: "anthropic",
  ANTHROPIC_API_KEY: "offline-key",
  LLMWIKI_EMBEDDINGS: "off",
};

/** Every source this file stages, and the concept title its text extracts. */
const SOURCES = [
  { marker: "ALPHA SOURCE", identity: "https://example.test/alpha", title: "Alpha Topic", concept: "Alpha Topic" },
  { marker: "BETA SOURCE", identity: "https://example.test/beta", title: "Beta Topic", concept: "Beta Topic" },
  { marker: "GAMMA SOURCE", identity: "https://example.test/gamma", title: "Gamma Topic", concept: "Gamma Topic" },
] as const;

/** The extra source the genesis-only case stages beside the three above. */
const DELTA = { marker: "DELTA SOURCE", identity: "https://example.test/delta", title: "Delta Topic", concept: "Delta Topic" } as const;

/** One rendered body per concept, keyed by the title the generation prompt carries. */
type Bodies = Readonly<Record<string, string>>;

/**
 * The first instance of the corpus: ONE resolved link, in the piped form the resolver itself
 * writes, so the final gate's label rule keeps it and the stored bytes are what a compile produces.
 */
const FIRST_BODIES: Bodies = {
  "Alpha Topic": "Alpha Topic cites [[beta-topic|Beta Topic]] here. ^[alpha.md]",
  "Beta Topic": "Beta Topic stands alone. ^[beta.md]",
  "Gamma Topic": "Gamma Topic stands alone. ^[gamma.md]",
};

/** Alpha's body naming gamma in PROSE, so the RESOLVER is what establishes that link. */
const ADDED_LINK_BODIES: Bodies = {
  ...FIRST_BODIES, "Alpha Topic": "Alpha Topic cites [[beta-topic|Beta Topic]] here. Gamma Topic is relevant. ^[alpha.md]",
};

/** Alpha's generated body carrying a link the MODEL typed, which generation stores as it stands. */
const TYPED_LINK_BODIES: Bodies = {
  ...FIRST_BODIES,
  "Alpha Topic": "Alpha Topic cites [[beta-topic|Beta Topic]] here and [[gamma-topic|Gamma Topic]] there. ^[alpha.md]",
};

/** Alpha's generated body carrying NEITHER link, so GENERATION is what drops the edge. */
const DROPPED_LINK_BODIES: Bodies = {
  ...FIRST_BODIES, "Alpha Topic": "Alpha Topic stands alone now. ^[alpha.md]",
};

/**
 * Alpha's body whose beta link no longer names beta, so the final gate REFUSES it and the resolver
 * withdraws an edge it had kept — a real withdrawal, not a page that stopped being regenerated.
 */
const REMOVED_LINK_BODIES: Bodies = {
  ...FIRST_BODIES, "Alpha Topic": "Alpha Topic cites [[beta-topic|nothing like it]] here. Gamma Topic is relevant. ^[alpha.md]",
};

/** The project root a compile runs against; a row-backed run needs no content under it. */
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "topology-projection-diff-"));
  await mkdir(path.join(root, "wiki", "concepts"), { recursive: true });
  if (reachable) await clearStack();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

afterAll(async () => {
  await harness.cleanup();
});

/**
 * Empty this Stack, so every case starts from a corpus IT created.
 *
 * A case that inherited another case's log would compare a projection it did not build, and the
 * exact counts and equality assertions below would depend on the order the cases ran in. Children
 * come first in the list: a member row and a page link outlive what they reference otherwise.
 */
async function clearStack(): Promise<void> {
  const tables = [
    "public.graph_events", "wiki.page_nodes", "wiki.page_links", "wiki.category_members", "wiki.categories",
    "wiki.curated_links", "wiki.pages", "wiki.fenced_block_chunks", "wiki.fenced_blocks",
    "wiki.removed_fenced_blocks", "wiki.source_compile_state", "wiki.source_documents",
    "wiki.compile_config",
  ];
  for (const table of tables) await db.execute(sql.raw(`delete from ${table} where stack_id = '${stackId}'`));
}

/** Every source document this file stages, carrying the given instance of the corpus. */
async function stageSources(bodies: Bodies): Promise<void> {
  for (const source of SOURCES) {
    const document = `# ${source.title}\n\n${source.marker}: ${bodies[source.concept] ?? ""}\n`;
    await saveSourceDocument(db, stackId, { title: source.title, source: source.identity, document });
  }
}

/** The concept a source marker extracts, defaulting to the first corpus concept. */
function conceptOf(system: string): string {
  return [...SOURCES, DELTA].find((source) => system.includes(source.marker))?.concept ?? "Alpha Topic";
}

/** The title the generation prompt says it is writing about. */
function writingAbout(system: string): string {
  return /Concept to write about: "([^"]+)"/.exec(system)?.[1] ?? "";
}

/**
 * Stub the two model calls a compile makes: extraction and page rendering.
 *
 * Extraction routes on the SOURCE MARKER, because the extraction prompt also carries the existing
 * wiki index and therefore every title compiled so far.
 *
 * @param bodies - What each concept's page should say.
 * @param isNew - The model's own report of whether the extracted concepts are new. A later run that
 *   says `false` is what makes a BACKFILLED fact's provenance observable instead of masked by every
 *   page looking freshly created.
 */
function stubProvider(bodies: Bodies, isNew = true): void {
  vi.stubEnv("LLMWIKI_PROVIDER", "anthropic");
  vi.stubEnv("ANTHROPIC_API_KEY", "offline-key");
  vi.stubEnv("LLMWIKI_EMBEDDINGS", "off");
  stubCompileProvider({
    extraction: (system) => JSON.stringify({ concepts: [{ concept: conceptOf(system), summary: "Summary.", is_new: isNew }] }),
    body: (system) => bodies[writingAbout(system)] ?? "",
  });
}

/**
 * Stage one instance of the corpus and compile it through the public entry point.
 *
 * THE PRINTED TEXT COMES BACK WITH THE REPORT, and that is not a convenience: the resolver prints
 * `Resolved links in N page(s)` only when it WROTE a page, so the captured output is the only place a
 * case can assert that a page its provenance assertion depends on was HANDED to the gate and handed
 * back unchanged rather than rewritten (F10). Without it, `genesis: false` cannot tell the two apart.
 *
 * @param bodies - What each concept's page should say.
 * @param isNew - What the model reports about the concepts it extracts; see {@link stubProvider}.
 * @returns The compile's report, and everything the compile printed.
 */
async function compileCorpus(bodies: Bodies, isNew = true): Promise<{ readonly result: CompileResult; readonly printed: string }> {
  await stageSources(bodies);
  stubProvider(bodies, isNew);
  const captured = captureProcessIo();
  try {
    return { result: await compileAndReport(root, { env: ENV, embeddings: false }), printed: captured.out() };
  } finally {
    // Restored so this file's own diff output reaches the reporter instead of the compile's capture.
    // The next run reinstalls both through `stubProvider`.
    vi.restoreAllMocks();
  }
}

/** One row of the diff: which side holds it, and the edge it names. */
type DiffRow = { readonly direction: string; readonly fromPageId: string; readonly toPageId: string };

/**
 * The topology diff, in BOTH directions, as one query.
 *
 * The pages side is the compiler's own artefact — `wiki.pages.links` over every non-orphaned
 * `concepts` page — expanded into `(from, to)` pairs. The log side is the projection's CURRENT
 * intervals (`valid_to is null`), because a closed interval is history rather than topology. Two
 * `EXCEPT`s, one per direction, so a row only the log holds and a row only the pages hold are
 * distinguishable instead of cancelling out.
 *
 * The directory prefix is a bound parameter taken from the identity module, so this query states no
 * namespace of its own.
 *
 * @returns One row per difference, either direction; empty when the two topologies agree.
 */
async function topologyDiff(): Promise<DiffRow[]> {
  const prefix = `${WIKI_PAGE_DIRECTORY}/`;
  return (await db.execute(sql`
    with page_edges as (
      select p.slug as from_slug, link.target as to_target
      from wiki.pages p, unnest(p.links) as link(target)
      where p.stack_id = ${stackId}::uuid and p.page_directory = ${WIKI_PAGE_DIRECTORY} and p.orphaned = false
    ), pages_topology as (
      select ${prefix} || page_edges.from_slug as from_page_id,
             case when strpos(page_edges.to_target, '/') > 0 then page_edges.to_target
                  else ${prefix} || page_edges.to_target end as to_page_id
      from page_edges
    ), log_topology as (
      select from_page_id, to_page_id from wiki.page_links
      where stack_id = ${stackId}::uuid and valid_to is null
    )
    select 'log_not_in_pages' as direction, from_page_id as "fromPageId", to_page_id as "toPageId"
    from (select * from log_topology except select * from pages_topology) as only_log
    union all
    select 'pages_not_in_log' as direction, from_page_id as "fromPageId", to_page_id as "toPageId"
    from (select * from pages_topology except select * from log_topology) as only_pages
    order by direction, "fromPageId", "toPageId"
  `)) as unknown as DiffRow[];
}

/** How many edges each side holds, so an empty DIFF cannot be an empty COMPARISON. */
type TopologyTotals = { readonly pagesEdges: number; readonly logEdges: number };

/**
 * Count the two populations the diff compares, with the same definitions the diff uses.
 *
 * @returns How many edges `wiki.pages.links` states, and how many the projection holds as current.
 */
async function topologyTotals(): Promise<TopologyTotals> {
  const rows = (await db.execute(sql`
    select
      (select count(*)::int from wiki.pages p, unnest(p.links) as link(target)
        where p.stack_id = ${stackId}::uuid and p.page_directory = ${WIKI_PAGE_DIRECTORY}
          and p.orphaned = false) as "pagesEdges",
      (select count(*)::int from wiki.page_links
        where stack_id = ${stackId}::uuid and valid_to is null) as "logEdges"
  `)) as unknown as TopologyTotals[];
  const totals = rows[0];
  if (totals === undefined) throw new Error("the totals query returned no row, which a count never does");
  return totals;
}

/**
 * Assert the diff is EMPTY in both directions, printing what it actually is.
 *
 * @param label - Which measurement this is, quoted with the rows.
 * @param expectedEdges - The population BOTH sides must hold. A corpus's edge count, not zero.
 */
async function expectEmptyDiff(label: string, expectedEdges: number): Promise<void> {
  const totals = await topologyTotals();
  const rows = await topologyDiff();
  console.log(
    `[topology-diff] ${label}: pages.links=${totals.pagesEdges} edge(s), page_links=${totals.logEdges} current edge(s) | ` +
      `log_not_in_pages=${rows.filter((r) => r.direction === "log_not_in_pages").length} | ` +
      `pages_not_in_log=${rows.filter((r) => r.direction === "pages_not_in_log").length} | rows=${JSON.stringify(rows)}`,
  );
  expect(rows, `the log's topology and wiki.pages.links must agree in both directions (${label})`).toEqual([]);
  expect(totals, `both sides must hold the corpus's edges (${label})`).toEqual({ pagesEdges: expectedEdges, logEdges: expectedEdges });
}

/**
 * Rebuild the projection in a tenant-bound transaction, as production would.
 *
 * `asAppRole` plus the bound `app.stack_id` is the shape `wiki.page_links`' policy requires: the
 * shared harness connects as a superuser, under which a policy is inert, so a write outside the
 * application role would prove nothing about the real path.
 *
 * @returns The projection the rebuild wrote.
 */
async function rebuild(): Promise<WikiTopologyProjection> {
  return await inTenant((tx) => rebuildWikiPageLinks(createEventStore(db), tx, stackId));
}

/** The projection the log states right now, without writing it anywhere. */
async function project(): Promise<WikiTopologyProjection> {
  return await projectWikiTopology(createEventStore(db), stackId);
}

/** One stored `wiki.page_links` row, with its instants as exact ISO text. */
interface StoredRow {
  readonly fromPageId: string;
  readonly toPageId: string;
  readonly validFrom: string;
  readonly validTo: string | null;
}

/**
 * Every row `wiki.page_links` holds for this Stack, as the projection wrote it.
 *
 * Read on the harness connection, which bypasses the policy: this asserts what was STORED, not what
 * a tenant may see.
 *
 * @returns One entry per row, ordered, timestamps as ISO text so equality is exact.
 */
async function storedRows(): Promise<readonly StoredRow[]> {
  return (await db.execute(sql`
    select from_page_id as "fromPageId", to_page_id as "toPageId",
           to_char(valid_from at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "validFrom",
           to_char(valid_to at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "validTo"
    from wiki.page_links where stack_id = ${stackId}::uuid order by from_page_id, to_page_id
  `)) as unknown as readonly StoredRow[];
}

/** One edge fact as the log stored it. */
interface LogEdge {
  readonly eventType: string;
  readonly occurredAt: string;
  readonly genesis: boolean;
  readonly fromPageId: string;
  readonly toPageId: string;
}

/**
 * Every edge fact this Stack's log holds, in registration order.
 *
 * @param instantsOnly - True to omit the payload columns, for a case that only needs the instants.
 * @returns One entry per `LinkEstablished`/`LinkWithdrawn`.
 */
async function logEdges(instantsOnly = false): Promise<readonly LogEdge[]> {
  return (await db.execute(sql`
    select event_type as "eventType",
           to_char(occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "occurredAt",
           coalesce((metadata->>'genesis')::boolean, false) as "genesis",
           ${instantsOnly ? sql`null` : sql`payload->>'fromPageId'`} as "fromPageId",
           ${instantsOnly ? sql`null` : sql`payload->>'toPageId'`} as "toPageId"
    from public.graph_events
    where stack_id = ${stackId}::uuid and graph_kind = 'wiki'
      and event_type in ('LinkEstablished', 'LinkWithdrawn')
    order by seq
  `)) as unknown as readonly LogEdge[];
}

/** A page body the real writer can store: frontmatter plus one paragraph of prose. */
function pageBody(title: string, prose: string): string {
  return `${buildFrontmatter({ title, summary: "test" })}\n\n${prose}\n`;
}

/** One concept page as the row-backed resolution source reports it. */
function resolverPage(slug: string, title: string, body: string, aliases: readonly string[] = []): ResolverPage {
  const prose = `${body}\n`;
  const meta = { title, summary: "test", ...(aliases.length > 0 ? { aliases } : {}) };
  return { slug, title, aliases, content: `${buildFrontmatter(meta)}\n\n${prose}`, body: prose };
}

/**
 * Run `work` inside ONE tenant-bound transaction, the way every production caller does.
 *
 * `asAppRole` plus the bound `app.stack_id` is the shape `wiki.page_links`' policy requires: the
 * shared harness connects as a superuser, under which a policy is inert, so a write outside the
 * application role would prove nothing about the real path.
 *
 * @param work - The statements to run, given the bound transaction.
 * @returns Whatever `work` produced, after the commit.
 */
async function inTenant<T>(work: (tx: DatabaseHandle) => Promise<T>): Promise<T> {
  return await asAppRole(harness, async (tx) => {
    await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
    return await work(tx as unknown as DatabaseHandle);
  });
}

/**
 * Run one unit inside the AMBIENT page batch scope, which is the shape the emitter joins.
 *
 * @param work - The unit of work.
 * @returns Whatever it returned, after the commit.
 */
function inBatch<T>(work: () => Promise<T>): Promise<T> {
  return inTenant((tx) => withPageBatchTransaction(tx, work));
}

/** A projection reduced to the topology it states, with the wall-clock instants dropped. */
function topologyOf(projection: WikiTopologyProjection): unknown {
  return {
    nodes: projection.nodes,
    edges: projection.links.map((row) => [row.fromPageId, row.toPageId, row.validTo === null]),
  };
}

it.skipIf(!reachable)(
  "rebuilds the whole Stack's topology from the log and diffs EMPTY against wiki.pages.links",
  async () => {
    expect((await compileCorpus(FIRST_BODIES)).result.errors).toEqual([]);

    // The log states three nodes and the one edge alpha's body resolved to. Nothing here is read
    // from `wiki.pages`: it is the other side of the diff and never an input to the projection.
    const projection = await rebuild();
    expect(projection.nodes).toEqual([wikiPageId("alpha-topic"), wikiPageId("beta-topic"), wikiPageId("gamma-topic")]);
    // The NODE half of the same projection (T12): one persisted row per concept, none retired, so the
    // node set the compile produced is a row in `wiki.page_nodes` and not only an in-memory list.
    expect(projection.nodeRows.map((row) => [row.pageId, row.retiredAt])).toEqual([
      [wikiPageId("alpha-topic"), null],
      [wikiPageId("beta-topic"), null],
      [wikiPageId("gamma-topic"), null],
    ]);
    expect(projection.links.map((row) => [row.fromPageId, row.toPageId]))
      .toEqual([[wikiPageId("alpha-topic"), wikiPageId("beta-topic")]]);

    await expectEmptyDiff("single compile", 1);
  },
);

it.skipIf(!reachable)(
  "stays empty after a compile that ADDS a link and after one that REMOVES one",
  async () => {
    await compileCorpus(FIRST_BODIES);
    await rebuild();
    await expectEmptyDiff("before the change", 1);

    expect((await compileCorpus(ADDED_LINK_BODIES)).result.errors).toEqual([]);
    const afterAdd = await rebuild();
    expect(afterAdd.links.find((row) => row.toPageId === wikiPageId("gamma-topic") && row.fromPageId === wikiPageId("alpha-topic")),
      "the resolver's new link reached the projection").toMatchObject({ validTo: null });
    await expectEmptyDiff("after ADDING a link", 2);

    expect((await compileCorpus(REMOVED_LINK_BODIES)).result.errors).toEqual([]);
    const afterRemove = await rebuild();
    const withdrawn = afterRemove.links.find(
      (row) => row.fromPageId === wikiPageId("alpha-topic") && row.toPageId === wikiPageId("beta-topic"),
    );
    // The WITHDRAWAL path reached the projection: the interval is CLOSED, with an instant of its
    // own, rather than the row being absent.
    expect(withdrawn?.validTo, "the withdrawal closed the alpha→beta interval").toBeInstanceOf(Date);
    expect(withdrawn?.validFrom.getTime()).toBeLessThan(withdrawn?.validTo?.getTime() ?? 0);
    await expectEmptyDiff("after removing a link", 1);
  },
  180_000,
);

it.skipIf(!reachable)("replays twice identically, and a second rebuild leaves the same rows", async () => {
  await compileCorpus(ADDED_LINK_BODIES);
  const first = await rebuild();
  expect(await project(), "two folds of ONE log are the same projection").toEqual(first);

  const before = await storedRows();
  expect(await rebuild(), "a second rebuild computes the same projection").toEqual(first);
  expect(await storedRows(), "and leaves the table holding the same rows").toEqual(before);
});

it.skipIf(!reachable)(
  "skips a zero-length interval instead of inserting a row the vigencia check refuses",
  async () => {
    // ONE emission scope, so both facts carry the SAME instant: `alpha` is declared with the link
    // and, in the same batch, the link is withdrawn. That is the shape a run produces when two pages
    // it writes disagree about one edge, and the one case where a naive apply would build
    // `valid_to = valid_from`.
    await inBatch(async () => {
      const port = createPageTopologyEmitter(db, stackId);
      await port({ slug: "alpha", created: true, established: ["beta"], withdrawn: [] });
      await port({ slug: "alpha", created: false, established: [], withdrawn: ["beta"] });
    });

    // The log really holds the degenerate pair: two edge facts, one instant. A case that only
    // asserted the absence below would be satisfied by a log that stated nothing at all.
    const [established, withdrawn] = await logEdges(true);
    expect(established?.eventType).toBe("LinkEstablished");
    expect(withdrawn?.eventType).toBe("LinkWithdrawn");
    expect(withdrawn?.occurredAt, "both facts carry the scope's ONE instant").toBe(established?.occurredAt);

    // And the database WOULD refuse the row this projection declines to build, asserted on the
    // SQLSTATE: drizzle wraps the driver failure, and the outer message cannot tell a check
    // violation (23514) from a policy refusal (42501). Without this the skip would be a preference.
    const refused = await inTenant(async (tx) => {
      await tx.execute(sql`
        insert into wiki.page_links (stack_id, from_page_id, to_page_id, valid_from, valid_to)
        values (${stackId}::uuid, ${wikiPageId("alpha")}, ${wikiPageId("beta")},
                ${established?.occurredAt ?? ""}::timestamptz, ${established?.occurredAt ?? ""}::timestamptz)`);
    }).then(() => undefined, (error: unknown) => error);
    expect(sqlStateOf(refused), `a zero-length interval must be refused, and was ${refused === undefined ? "ACCEPTED" : "refused"}`)
      .toBe("23514");

    // The node stands, the edge does not: "valid for no time" and "never existed" are one fact, and
    // only one of them can be written down. ABSENCE — not a degenerate row and not a null.
    expect((await rebuild()).links).toEqual([]);
    expect(await storedRows(), "no row at all, not a zero-length interval").toEqual([]);
  },
);

it.skipIf(!reachable)(
  "retires a merged-away alias, so its edges become history rather than current topology",
  async () => {
    await inBatch(async () => {
      const port = createPageTopologyEmitter(db, stackId);
      await port({ slug: "alpha", created: true, established: ["beta"], withdrawn: [] });
      await port({ slug: "beta", created: true, established: [], withdrawn: [] });
      await port({ slug: "gamma", created: true, established: ["alpha"], withdrawn: [] });
    });
    // A SECOND emission scope, so the merge's instant is strictly after the establishments': a merge
    // and the links it closes come from different runs. The pause keeps the two scopes from sharing
    // one millisecond, which would make each closure a zero-length interval instead.
    await new Promise((settle) => setTimeout(settle, 5));
    await inBatch(async () => {
      await createPageTopologyEmitter(db, stackId).merge({ aliasSlug: "alpha", canonicalSlug: "beta" });
    });

    const projection = await rebuild();
    // The retired node is gone from the topology; the canonical page it merged into stands.
    expect(projection.nodes).toEqual([wikiPageId("beta"), wikiPageId("gamma")]);
    // Both edges INCIDENT to the alias are closed, in either direction, and their rows survive as
    // history — the table's "one row per edge, `valid_to IS NULL` means current" shape.
    expect(projection.links.map((row) => [row.fromPageId, row.toPageId, row.validTo === null])).toEqual([
      [wikiPageId("alpha"), wikiPageId("beta"), false],
      [wikiPageId("gamma"), wikiPageId("alpha"), false],
    ]);
    // Nothing is CURRENT, so the topology the diff compares is empty: the alias left no ghost edge.
    expect(projection.links.filter((row) => row.validTo === null)).toEqual([]);
    expect((await storedRows()).every((row) => row.validTo !== null)).toBe(true);
  },
);

it.skipIf(!reachable)(
  "projects nothing derived from a display name two pages claim, identically to the unambiguous case",
  async () => {
    const disputed = "Shared Name";
    const corpus = (claimants: readonly string[]): ResolverPage[] => [
      resolverPage("alpha", "Alpha", "Alpha stands alone.", claimants.includes("alpha") ? [disputed] : []),
      resolverPage("beta", "Beta", "Beta stands alone.", claimants.includes("beta") ? [disputed] : []),
      // The disputed name is WRITTEN as a link target and resolves to nothing in either corpus: it is
      // neither a slug nor a title, and an alias designates only for the gate's label rule.
      resolverPage("gamma", "Gamma", "Gamma sees [[Shared Name]] and [[beta|Beta]].", []),
    ];
    const run = async (claimants: readonly string[]): Promise<WikiTopologyProjection> => {
      // Each instance folds a log of its OWN: clearing the log first is what makes this a comparison
      // of two folds, rather than an equality already guaranteed by the projection's idempotency.
      await db.execute(sql`delete from public.graph_events where stack_id = ${stackId}::uuid`);
      const pages = corpus(claimants);
      const source: ResolverPageSource = { listConcepts: async () => pages };
      const sink = createPageWriteSink(db, stackId);
      await resolveAndApplyLinks(
        root, ENV, ["gamma"], [], source, sink, undefined, inBatch, undefined, undefined,
        createPageTopologyEmitter(db, stackId),
      );
      return await rebuild();
    };

    const ambiguous = await run(["alpha", "beta"]);
    // Ambiguity may not ADD, REMOVE or RENAME anything: the same topology, node for node and edge for
    // edge. Instants are compared out — they are two runs' clocks, not a fact about the topology.
    expect(topologyOf(ambiguous)).toEqual(topologyOf(await run(["alpha"])));
    // And no key derived from the disputed name exists anywhere in the projection: assert ABSENCE over
    // the real contents, in both the node set and the edge rows.
    const forbidden = wikiPageId("shared-name");
    expect(ambiguous.nodes).not.toContain(forbidden);
    expect(ambiguous.links.filter((row) => row.fromPageId === forbidden || row.toPageId === forbidden)).toEqual([]);
    expect(ambiguous.nodes).toEqual([wikiPageId("alpha"), wikiPageId("beta"), wikiPageId("gamma")]);
    expect(ambiguous.links.map((row) => [row.fromPageId, row.toPageId]))
      .toEqual([[wikiPageId("gamma"), wikiPageId("beta")]]);
  },
);

it.skipIf(!reachable)(
  "diffs empty for a Stack whose log is GENESIS only, because genesis stated the whole topology",
  async () => {
    // Three pages already exist in the read model, written by the REAL writer, before any log entry.
    const sink = createPageWriteSink(db, stackId);
    await sink({ directory: "concepts", slug: "alpha-topic", body: pageBody("Alpha Topic", "Alpha Topic cites [[beta-topic|Beta Topic]] here.") });
    await sink({ directory: "concepts", slug: "beta-topic", body: pageBody("Beta Topic", "Beta Topic stands alone.") });
    await sink({ directory: "concepts", slug: "gamma-topic", body: pageBody("Gamma Topic", "Gamma Topic stands alone.") });

    // ONE new source, so the run writes one new page and rewrites none of the three: its resolution
    // phase emits no delta, and the only facts it can state about them are T9's genesis backfill.
    const bodies: Bodies = { ...FIRST_BODIES, [DELTA.concept]: "Delta Topic stands alone. ^[delta.md]" };
    await saveSourceDocument(db, stackId, {
      title: DELTA.title, source: DELTA.identity,
      document: `# ${DELTA.title}\n\n${DELTA.marker}: Delta Topic stands alone.\n`,
    });
    stubProvider(bodies);
    captureProcessIo();
    expect((await compileAndReport(root, { env: ENV, embeddings: false })).errors).toEqual([]);
    vi.restoreAllMocks();

    // The one edge came from GENESIS and nowhere else: no run observed it, which is what makes this a
    // genesis-only log rather than a log that merely happens to match the pages.
    expect((await logEdges()).map((row) => [row.eventType, row.genesis, row.fromPageId, row.toPageId]))
      .toEqual([["LinkEstablished", true, wikiPageId("alpha-topic"), wikiPageId("beta-topic")]]);

    await rebuild();
    await expectEmptyDiff("genesis only", 1);
  },
  180_000,
);

it.skipIf(!reachable)(
  "diffs EMPTY when GENERATION types a link into a page with history, and when it DROPS one (F6 stays closed)",
  async () => {
    await compileCorpus(FIRST_BODIES);
    await rebuild();
    await expectEmptyDiff("before the gap", 1);

    // (a) The generated body ALREADY CARRIES the link. Generation stores it with that link set, and
    // the resolver's read-modify-write starts FROM that body, so its composed body equals the stored
    // one and NO page is written. The edge is still stated by the SOURCE (T11 + F10): the page is
    // HANDED to the gate, the gate's verdict is what the fact is about, and the LOG is the other side
    // of the comparison. This was the `pages_not_in_log` half of the measured gap, and it is EMPTY.
    const typedRun = await compileCorpus(TYPED_LINK_BODIES, false);
    expect(typedRun.result.errors).toEqual([]);
    expect(typedRun.printed, "the resolver wrote NO page in this run").not.toContain("Resolved links in");
    await rebuild();
    // F10, MEASURED AND PINNED: the typed edge's fact is OBSERVED, not a BACKFILL. The page was handed
    // to the resolver and handed back unchanged, and the SOURCE states its edge in the SAME run. The
    // earlier reading of this line — `true` — was the gap F10 closed; it is not "unflagged because a
    // rewrite happened", because no rewrite happened here at all.
    const typed = (await logEdges()).filter((row) => row.toPageId === wikiPageId("gamma-topic"));
    expect(typed.map((row) => [row.eventType, row.genesis]), "the typed edge is a SOURCE fact").toEqual([["LinkEstablished", false]]);
    await expectEmptyDiff("generation-typed link", 2);

    // (b) The mirror, on the next run: the new body carries NEITHER link, so GENERATION drops one and
    // the log goes on stating it until reconciliation withdraws it. The other half of the gap, and it
    // is EMPTY too.
    expect((await compileCorpus(DROPPED_LINK_BODIES)).result.errors).toEqual([]);
    await rebuild();
    await expectEmptyDiff("generation-dropped link", 0);

    // And the log really holds what reconciliation stated: run 1's edge, the one the second run's
    // index held and the log did not, and the two withdrawals the third run's index no longer held.
    // Asserting the ROWS — not just the empty diff — is what keeps this from passing on a log that
    // says nothing at all.
    expect((await logEdges()).map((row) => [row.eventType, row.fromPageId, row.toPageId])).toEqual([
      ["LinkEstablished", wikiPageId("alpha-topic"), wikiPageId("beta-topic")],
      ["LinkEstablished", wikiPageId("alpha-topic"), wikiPageId("gamma-topic")],
      ["LinkWithdrawn", wikiPageId("alpha-topic"), wikiPageId("beta-topic")],
      ["LinkWithdrawn", wikiPageId("alpha-topic"), wikiPageId("gamma-topic")],
    ]);
  },
  180_000,
);
