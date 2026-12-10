/**
 * @file T7 of `odd/tasks/wiki-event-sourced-topology.md` (S6, D4): the link resolver emits the
 * wiki's topology facts beside the page write it already performs, inside the CALLER's
 * transaction, additively.
 *
 * ## Why the log is a REAL `public.graph_events`
 *
 * Every claim here is about what the log holds after a resolution ran, and half of them are
 * rules the DATABASE enforces rather than the module: `graph_kind` is `'wiki'`, an append only
 * lands inside a tenant-bound transaction (the insert policy refuses anything else), and the
 * edge key is the one T1's identity module derives -- including the five-component encoding, so
 * a case also pins that string literally and the two cannot drift together. A fake store would
 * let this file pass while the real append was refused or while the emitter opened a transaction
 * of its own, which is the defect binding rule 5 exists to prevent. The suite therefore uses the
 * shared per-run database helper and the same app-role discipline as
 * `test/dimensions/wiki-page-links-vigencia.test.ts`.
 *
 * ## Why the page BODIES are captured instead of read back
 *
 * T7's own guard is that emission changes nothing a reader can see: the sink must receive the
 * byte-identical bodies a run WITHOUT a port receives. Capturing what the sink was handed is the
 * only place that can be asserted before anything is stored, and it is exactly the trust-path
 * seam the resolver writes through -- the row store is the sink's own business and `T5` proves
 * the same property again across a stacked compile.
 *
 * Reading a page body back from disk is deliberately NOT part of this file: the fake source below
 * is what a row-backed resolution reads, and the writes are captured at the sink. Nothing here
 * asserts a filesystem layout, so nothing here can pass by writing a file nobody stores.
 *
 * ## What the skip means
 *
 * The database fixture throws the actionable "no database" failure unless
 * `LLMWIKI_TEST_ALLOW_NO_DATABASE=1`; when it reports the database unreachable the cases below
 * register as SKIPPED rather than assert nothing.
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "os";
import path from "path";

import { sql, type SQL } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";

import { DATABASE_URL, createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { asAppRole } from "./dimensions/kg-runtime-app-role.js";
import { captureProcessIo } from "./fixtures/process-io.js";
import { stubCompileProvider } from "./fixtures/compile-provider.js";
import { compileAndReport } from "../packages/wiki/src/compiler/index.js";
import { saveSourceDocument } from "../packages/wiki/src/dimensions/wiki/source-documents-store.js";
import {
  resolveAndApplyLinks,
  type ResolverPage,
  type ResolverPageSource,
} from "../packages/wiki/src/compiler/resolver.js";
import type {
  PageBatchTransaction,
  PageSink,
  PageTopologyEmitter,
} from "../packages/wiki/src/trust/page-apply.js";
import { withPageBatchTransaction } from "../packages/wiki/src/dimensions/wiki/page-batch-transaction.js";
import { createPageTopologyEmitter } from "../packages/wiki/src/dimensions/wiki/topology-emission.js";
import { loadWikiStreamVersions } from "../packages/wiki/src/dimensions/wiki/topology-events.js";
import {
  wikiEdgeStreamKey,
  wikiNodeStreamKey,
  wikiPageId,
} from "../packages/wiki/src/dimensions/wiki/page-topology-identity.js";
import { buildFrontmatter } from "../packages/wiki/src/utils/markdown.js";

const harness = await createKgPostgresHarness("wiki-resolver-emission");
const { db, stackId, reachable } = harness;

/**
 * The environment a resolution runs with, deliberately empty.
 *
 * A resolution reads its pending review candidates through `env`, and an environment carrying a
 * Stack id would send that read to a database this file is not exercising. Empty means the file
 * authority, which answers a temporary root with no candidates.
 */
const ENV: NodeJS.ProcessEnv = {};

/** One page as the row-backed resolution source reports it. */
function page(slug: string, title: string, body: string): ResolverPage {
  const frontmatter = buildFrontmatter({ title, summary: "test" });
  // `content` must CONTAIN `body` verbatim: `rewritePage` substitutes the final prose into the
  // bytes the index read, so a source that reported them inconsistently would fail here for a
  // reason that has nothing to do with emission.
  const text = `${body}\n`;
  return { slug, title, content: `${frontmatter}\n\n${text}`, body: text };
}

/** One page write the sink received, captured instead of stored. */
interface StoredWrite {
  readonly directory: string;
  readonly slug: string;
  readonly body: string;
}

/** One row of the log, narrowed to the columns this file reads. */
interface EventRow {
  readonly eventType: string;
  readonly graphKind: string;
  readonly streamKind: string;
  readonly streamKey: string;
  readonly streamVersion: number;
  readonly metadata: Record<string, unknown>;
  readonly payload: Record<string, unknown>;
}

/** Everything a run needs, and nothing it does not. */
interface RunOptions {
  readonly pages: readonly ResolverPage[];
  readonly changed: readonly string[];
  readonly created?: readonly string[];
  readonly emitter?: PageTopologyEmitter;
}

/**
 * The transaction a row-backed page batch runs inside, built as `createPageBatchTransaction`
 * builds it: one transaction, the tenant bound IN it, and the ambient scope set for the sinks.
 *
 * Reproduced rather than imported because that factory is private to the seam module, and the
 * shape it produces is the contract this file is exercising: the emitter must join an AMBIENT
 * transaction and must not carry one of its own.
 *
 * @param work - The batch body.
 * @returns Whatever the batch returned, after the commit.
 */
const transaction: PageBatchTransaction = async (work) =>
  await asAppRole(harness, async (tx) => {
    await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
    return await withPageBatchTransaction(tx as unknown as DatabaseHandle, work);
  });

/** The project root of one case. */
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "resolver-emission-"));
  await mkdir(path.join(root, "wiki", "concepts"), { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

afterAll(async () => {
  // Hygiene, not isolation: this process owns its database, and the delete cascades to every row
  // keyed by the Stack it created, `public.graph_events` included.
  await harness.cleanup();
});

/**
 * Run one row-backed resolution and report what its sink was handed.
 *
 * @param options - The pages, which of them this run rewrote and created, and its port.
 * @returns The writes the sink received, in order.
 */
async function run(options: RunOptions): Promise<StoredWrite[]> {
  const stored: StoredWrite[] = [];
  const sink: PageSink = async (request) => {
    stored.push({ directory: request.directory, slug: request.slug, body: request.body });
  };
  const source: ResolverPageSource = { listConcepts: async () => [...options.pages] };
  await resolveAndApplyLinks(
    root,
    ENV,
    [...options.changed],
    [...(options.created ?? [])],
    source,
    sink,
    undefined,
    transaction,
    undefined,
    undefined,
    options.emitter,
  );
  return stored;
}

/**
 * Run one statement on the harness connection, which bypasses row-level security.
 *
 * @param query - Statement to run.
 * @returns Its rows.
 */
async function onHarness<T>(query: SQL): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

/**
 * One page as the COMPILER stored it: the rendered body, and the `links` it derived from that body.
 *
 * Read on the harness connection, so this is the artefact itself rather than a tenant's view of it.
 *
 * @param slug - The page's slug.
 * @returns Its stored body and its rendered link list.
 */
async function storedPage(slug: string): Promise<{ readonly body: string; readonly links: readonly string[] }> {
  const found = await onHarness<{ body: string; links: string[] }>(sql`
    select body, links from wiki.pages where stack_id = ${stackId}::uuid and slug = ${slug}
  `);
  const pageRow = found[0];
  if (pageRow === undefined) throw new Error(`the compiler stored no page ${slug}`);
  return pageRow;
}

/** Every event this Stack's log holds, in registration order. */
function allRows(): Promise<EventRow[]> {
  return onHarness<EventRow>(sql`
    select event_type as "eventType", graph_kind as "graphKind", stream_kind as "streamKind",
           stream_key as "streamKey", stream_version as "streamVersion", metadata, payload
    from public.graph_events where stack_id = ${stackId}::uuid order by seq asc
  `);
}

/** How many events this Stack's log holds right now. */
async function countEvents(): Promise<number> {
  return (await allRows()).length;
}

/** The rows one case added, oldest first. */
async function rowsSince(before: number): Promise<EventRow[]> {
  return (await allRows()).slice(before);
}

/**
 * The two pages every single-edge case uses: the page being rewritten, and the target it names.
 *
 * The target's TITLE differs from its slug on purpose — `[[beta|Beta Concept]]` is what the
 * resolver writes, so the extraction the delta is built from has to survive a piped link.
 *
 * @param alphaBody - The body this case's rewrite starts from.
 * @returns The corpus, as the row-backed source reports it.
 */
function alphaAndBeta(alphaBody: string): ResolverPage[] {
  return [page("alpha", "Alpha", alphaBody), page("beta", "Beta Concept", "Beta is a concept.")];
}

/**
 * Run a case whose corpus is {@link alphaAndBeta} and whose only rewritten page is `alpha`.
 *
 * @param alphaBody - The body the rewrite starts from.
 * @param emitter - The topology port, or undefined for the no-port case.
 * @returns The writes the sink received.
 */
async function runAlphaRewrite(
  alphaBody: string,
  emitter?: PageTopologyEmitter,
): Promise<StoredWrite[]> {
  return await run({ pages: alphaAndBeta(alphaBody), changed: ["alpha"], emitter });
}

/**
 * Assert a case added exactly one EDGE fact, on the identity module's stream for that pair.
 *
 * @param before - The event count the case started from.
 * @param eventType - The S4 name the fact must carry.
 * @param to - The target's slug; the linking page is always `alpha`.
 * @returns The row, for a case that needs to pin more about it.
 */
async function expectOneEdgeFact(
  before: number,
  eventType: "LinkEstablished" | "LinkWithdrawn",
  to: string,
): Promise<EventRow> {
  const rows = await rowsSince(before);
  // GENESIS runs before the deltas (T9), so a page this Stack's log has never stated contributes its
  // backfilled facts to the same run — and every one of them is MARKED. What is left unmarked is what
  // the run itself OBSERVED, and this helper asserts there is exactly one of those.
  const observed = rows.filter((row) => row.metadata.genesis !== true);
  expect(observed, "the run observes exactly one fact").toHaveLength(1);
  expect(observed[0]).toMatchObject({
    eventType,
    graphKind: "wiki",
    streamKind: "edge",
    streamKey: wikiEdgeStreamKey("alpha", to),
    payload: { fromPageId: wikiPageId("alpha"), toPageId: wikiPageId(to) },
  });
  return observed[0] as EventRow;
}

/**
 * Assert a case added NO fact at all — the one claim every "emits nothing" case makes.
 *
 * @param before - The event count the case started from.
 */
async function expectNoFact(before: number): Promise<void> {
  expect(await countEvents()).toBe(before);
}

/**
 * Rewrite `alpha` and return the ONE write the sink received.
 *
 * Every single-edge case starts this way, and asserting the write here is what keeps them from
 * proving something about a write that never happened.
 *
 * @param alphaBody - The body the rewrite starts from.
 * @param emitter - The topology port, or omitted for the no-port case.
 * @returns The page the sink stored.
 */
async function rewriteAlpha(alphaBody: string, emitter?: PageTopologyEmitter): Promise<StoredWrite> {
  const stored = await runAlphaRewrite(alphaBody, emitter);
  expect(stored.map((write) => write.slug)).toEqual(["alpha"]);
  return stored[0] as StoredWrite;
}

/**
 * Run one of the declaration cases: an existing target, and the page the run reports as created.
 *
 * @param freshBody - The created page's body.
 * @param emitter - The topology port.
 * @returns The writes the sink received.
 */
function runFreshRewrite(freshBody: string, emitter: PageTopologyEmitter): Promise<StoredWrite[]> {
  return run({
    pages: [page("existing", "Existing", "Existing page."), page("fresh", "Fresh Node", freshBody)],
    changed: ["fresh"],
    created: ["fresh"],
    emitter,
  });
}

it.skipIf(!reachable)(
  "emits LinkEstablished for a link the rewrite added, on the identity module's edge stream",
  async () => {
    const before = await countEvents();
    const write = await rewriteAlpha(
      "Alpha mentions Beta Concept in passing.",
      createPageTopologyEmitter(db, stackId),
    );

    // The rewrite happened at all: without it there would be nothing to emit.
    expect(write.body).toContain("[[beta|Beta Concept]]");

    const row = await expectOneEdgeFact(before, "LinkEstablished", "beta");
    expect(row.streamVersion).toBe(1);
    // Pinned to the encoded bytes as well, so a change that moved BOTH the identity module and
    // this expectation would still fail here.
    expect(row.streamKey).toBe('["concepts/alpha","concepts/beta","links-to",null,null]');
  },
);

it.skipIf(!reachable)("emits LinkWithdrawn for a link the rewrite removed", async () => {
  const before = await countEvents();
  // The gate refuses this link: its visible text names something other than the target, so the
  // bytes keep the mention and lose the link -- a WITHDRAWAL the resolver itself decided.
  const write = await rewriteAlpha(
    "Alpha says see [[beta|gamma delta]] here.",
    createPageTopologyEmitter(db, stackId),
  );

  expect(write.body).not.toContain("[[beta|gamma delta]]");
  await expectOneEdgeFact(before, "LinkWithdrawn", "beta");
});

it.skipIf(!reachable)(
  "states the LOG's difference rather than the BODY's, on a rewrite that keeps its link set",
  async () => {
    // The body changes -- a later SECTION's unlinked mention of the target's title is wrapped --
    // while the set of links the page holds is identical before and after: `beta` then, `beta`
    // now. The section is what keeps this from being the gate's `redundant` rule, which would
    // demote the second link and leave the bytes untouched, and then nothing would be written at
    // all and this case would prove nothing about emission.
    const before = await countEvents();
    const write = await rewriteAlpha(
      "## First\n\nAlpha links [[beta|Beta]].\n\n## Second\n\nAlpha mentions Beta Concept again.",
      createPageTopologyEmitter(db, stackId),
    );

    expect(write.body).toContain("[[beta|Beta Concept]] again.");
    // THE SOURCE STATES IT, because the log is the other side of the comparison and the log is wrong:
    // the case above withdrew alpha→beta while this suite's sink CAPTURES writes instead of storing
    // them, so the fixture source still reports the link the log says is gone. The before/after body
    // comparison would say "nothing changed" — the previous body is no longer an input — and
    // reconciliation would report it as a BACKFILL. It is neither: the page's own approved body says
    // the edge holds, this run says so, and the fact is an OBSERVATION. Isolating or reordering this
    // suite must break here, visibly.
    const rows = await rowsSince(before);
    expect(rows.filter((row) => row.metadata.genesis === true), "the source states it, so nothing is backfilled").toEqual([]);
    expect(rows.map((row) => row.eventType), "the log held the edge as withdrawn; the approved body holds it").toEqual(["LinkEstablished"]);
  },
);

it.skipIf(!reachable)("emits no edge for a target the resolver's index does not hold", async () => {
  const before = await countEvents();
  // The gate already demoted this link (its target does not resolve), so the resolver's drop is
  // the second line of defence: a mention that names no page is not an edge (S6).
  const stored = await run({
    pages: [page("alpha", "Alpha", "Alpha points at [[ghost-page]] for no good reason.")],
    changed: ["alpha"],
    emitter: createPageTopologyEmitter(db, stackId),
  });

  expect(stored.map((write) => write.slug)).toEqual(["alpha"]);
  expect(stored[0]?.body).toContain("ghost-page");
  const rows = await rowsSince(before);
  // And the edge the log still held is withdrawn BY THE SOURCE: the approved body resolves no link to
  // `beta`, the log says the edge holds, so the difference is a withdrawal this run OBSERVED.
  const edges = rows.filter((row) => row.streamKind === "edge");
  expect(edges.map((row) => [row.eventType, row.streamKey, row.metadata.genesis ?? false]), "a target the index does not hold is not an edge")
    .toEqual([["LinkWithdrawn", wikiEdgeStreamKey("alpha", "beta"), false]]);
  // THE NODE CLAIM, separately, and the fixture choice that decides it: this case hands reconciliation
  // an index of ONE page, so every other node the log still holds is one the index no longer justifies
  // and the retirement sweep correctly retires them (T12). That narrowing is a FIXTURE choice, not the
  // production shape — a compile passes the whole corpus — and it is the shape that makes the node diff
  // honest rather than an artefact: if this case ever handed the sweep the pages it retired, both
  // assertions below would pass for the wrong reason — an empty list of deprecations satisfies them
  // both — which is why the first asserts the FACT by stream key and the second its PAYLOAD page id,
  // rather than merely that a deprecation exists.
  const retired = rows.filter((row) => row.streamKind === "node" && row.eventType === "ConceptDeprecated");
  expect(retired.map((row) => [row.streamKey, row.metadata.genesis ?? false]))
    .toEqual([[wikiNodeStreamKey("beta"), true]]);
  expect(retired[0]?.payload, "the retired identity is the page the narrowed index dropped")
    .toMatchObject({ pageId: wikiPageId("beta") });
});

it.skipIf(!reachable)("declares a page this run created, before the links it establishes", async () => {
  const before = await countEvents();
  const stored = await runFreshRewrite(
    "Fresh Node mentions Existing.",
    createPageTopologyEmitter(db, stackId),
  );

  expect(stored.map((write) => write.slug)).toEqual(["fresh"]);
  const rows = await rowsSince(before);
  // GENESIS states the declaration of every page of the index the log has never stated (T9), and it
  // states it for `fresh` exactly once — as an OBSERVATION, never as a backfill, because this run
  // created the page: `metadata` carries no genesis flag.
  const declared = rows.filter(
    (row) => row.eventType === "ConceptDeclared" && row.streamKey === wikiNodeStreamKey("fresh"),
  );
  expect(declared).toHaveLength(1);
  expect(declared[0]).toMatchObject({
    graphKind: "wiki",
    streamKind: "node",
    streamKey: wikiNodeStreamKey("fresh"),
    streamVersion: 1,
    metadata: {},
    payload: { pageId: wikiPageId("fresh") },
  });
  expect(declared[0]?.streamKey).toBe('["concepts/fresh"]');
  // Everything this run OBSERVED, in full: its own page's declaration and the edge it resolved. The
  // rest of the rows are the backfill, which is what makes the two populations separable here.
  const observed = rows.filter((row) => row.metadata.genesis !== true);
  expect(observed.map((row) => row.eventType)).toEqual(["ConceptDeclared", "LinkEstablished"]);
  expect(observed[1]).toMatchObject({
    graphKind: "wiki",
    streamKind: "edge",
    streamKey: wikiEdgeStreamKey("fresh", "existing"),
    payload: { fromPageId: wikiPageId("fresh"), toPageId: wikiPageId("existing") },
  });
});

it.skipIf(!reachable)(
  "does not re-declare a node the log already holds, even when the run reports it as created",
  async () => {
    await runFreshRewrite("Fresh Node mentions Existing.", createPageTopologyEmitter(db, stackId));
    const afterFirst = await countEvents();

    // A SECOND run that still reports the slug as created (the compile folds its seed slugs into
    // that set for inbound resolution) and still rewrites the page: the link set is unchanged, so
    // the only fact it could state is a declaration -- which the node's own stream already holds.
    const stored = await runFreshRewrite(
      "## First\n\nFresh Node mentions [[existing|Existing]].\n\n## Second\n\nFresh Node mentions Existing again.",
      createPageTopologyEmitter(db, stackId),
    );

    expect(stored.map((write) => write.slug)).toEqual(["fresh"]);
    await expectNoFact(afterFirst);
  },
);

it.skipIf(!reachable)("folds the log ONCE for a run that rewrites several pages", async () => {
  let folds = 0;
  const emitter = createPageTopologyEmitter(db, stackId, {
    loadVersions: async (store, id) => {
      folds += 1;
      return await loadWikiStreamVersions(store, id);
    },
  });
  const before = await countEvents();
  const stored = await run({
    pages: [
      page("alpha", "Alpha", "Alpha mentions Beta Concept."),
      page("gamma", "Gamma", "Gamma mentions Beta Concept."),
      page("delta", "Delta", "Delta mentions Beta Concept."),
      page("beta", "Beta Concept", "Beta is a concept."),
    ],
    changed: ["alpha", "gamma", "delta"],
    emitter,
  });

  // Three pages, three facts the run OBSERVED: a fold per page would be a full log scan per page and
  // every assertion about the rows would still pass, which is why the count is asserted here.
  expect(stored).toHaveLength(3);
  const observed = (await rowsSince(before)).filter((row) => row.metadata.genesis !== true);
  expect(observed, "three rewritten pages, three observed facts").toHaveLength(3);
  expect(folds, "the fold is loaded once per emission scope, never once per page").toBe(1);
});

it.skipIf(!reachable)("emits nothing when the run resolves no port, and still writes the page", async () => {
  const before = await countEvents();
  const write = await rewriteAlpha("Alpha mentions Beta Concept in passing.");

  expect(write.body).toContain("[[beta|Beta Concept]]");
  await expectNoFact(before);
});

it.skipIf(!reachable)("hands the sink byte-identical bodies with and without a port", async () => {
  const plain = await runAlphaRewrite("Alpha mentions Beta Concept in passing.");
  const emitted = await runAlphaRewrite(
    "Alpha mentions Beta Concept in passing.",
    createPageTopologyEmitter(db, stackId),
  );

  expect(plain.length).toBe(1);
  // The whole object, not only the body: identity, namespace and bytes all have to survive the
  // wrapper, because the wrapper sits on the trust path's own write seam.
  expect(emitted).toEqual(plain);
});

/**
 * ## T11's discriminating cases: a REAL compile, where GENERATION runs before the resolver
 *
 * The cases above drive the resolution seam directly, and no fixture of theirs can reproduce the
 * defect: a link the MODEL typed is inside the page body GENERATION stored, before the resolver
 * reads that page. Only a compile has those two stages in that order, so only a compile can ask
 * whether the SOURCE states that link or the reconciliation backstop has to.
 *
 * THE EVIDENCE IS PROVENANCE, and it is the one thing that tells the two mechanisms apart in the
 * log: a fact the run OBSERVED carries no `metadata.genesis`, and a fact BACKFILLED from the tables
 * does. So every assertion below is about `(eventType, endpoints, flag)` — never about a row count
 * that both mechanisms could satisfy.
 */

/** The three concepts a compile case stages, in the resolver's index order. */
const TOPICS = ["Alpha Topic", "Beta Topic", "Gamma Topic"] as const;

/** The opaque marker each source document carries, so extraction routes on the SOURCE, not a title. */
const markerOf = (title: string): string => `${title.toUpperCase()} SOURCE`;

/** The source identity one concept's document is saved under. */
const sourceOf = (title: string): string => `https://example.test/${title.replace(" ", "-").toLowerCase()}`;

/** The environment a compile runs with: this Stack, and a stubbed model. */
const COMPILE_ENV: NodeJS.ProcessEnv = {
  AKS_DATABASE_URL: DATABASE_URL, AKS_STACK_ID: stackId,
  LLMWIKI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "offline-key", LLMWIKI_EMBEDDINGS: "off",
};

/** One instance of the corpus: what each concept's page should say. */
type Bodies = Readonly<Record<string, string>>;

/** The instance every compile case starts from: ONE edge, which the RESOLVER establishes. */
const BASE_BODIES: Bodies = { "Alpha Topic": "Alpha Topic mentions Beta Topic in passing. ^[alpha.md]", "Beta Topic": "Beta Topic stands alone. ^[beta.md]", "Gamma Topic": "Gamma Topic stands alone. ^[gamma.md]" };

/** GENERATION types a link to gamma into alpha, which the resolver ALSO rewrites (the prose beta). */
const TYPED_BODIES: Bodies = { ...BASE_BODIES, "Alpha Topic": "Alpha Topic cites [[gamma-topic|Gamma Topic]] here and mentions Beta Topic in passing. ^[alpha.md]" };

/** GENERATION drops alpha's gamma link, and the resolver still rewrites the page for the prose beta. */
const DROPPED_BODIES: Bodies = { ...BASE_BODIES, "Alpha Topic": "Alpha Topic stands alone now and mentions Beta Topic in passing. ^[alpha.md]" };

/** The link set of {@link DROPPED_BODIES} again, with different prose: the run rewrites, the set holds. */
const SAME_LINKS_BODIES: Bodies = { ...BASE_BODIES, "Alpha Topic": "Alpha Topic stands alone and mentions Beta Topic again in passing. ^[alpha.md]" };

/** GENERATION types a link into a page whose RESOLVER-composed body stays byte-identical (F10's population). */
const BACKSTOP_BODIES: Bodies = { ...BASE_BODIES, "Beta Topic": "Beta Topic cites [[gamma-topic|Gamma Topic]] here. ^[beta.md]" };

/** Every table a compile writes into, children first, so nothing outlives what it references. */
const STACK_TABLES = ["public.graph_events", "wiki.page_links", "wiki.category_members", "wiki.categories", "wiki.curated_links", "wiki.pages", "wiki.fenced_block_chunks", "wiki.fenced_blocks", "wiki.removed_fenced_blocks", "wiki.source_compile_state", "wiki.source_documents", "wiki.compile_config"];

/** Empty this Stack, so a compile case starts from a corpus IT created. */
async function clearStack(): Promise<void> {
  await db.transaction(async (tx) => { for (const table of STACK_TABLES) await tx.execute(sql.raw(`delete from ${table} where stack_id = '${stackId}'`)); });
}

/** The concept a source marker extracts, which is the only thing the extraction prompt identifies. */
function topicOf(system: string): string {
  return TOPICS.find((title) => system.includes(markerOf(title))) ?? TOPICS[0];
}

/** The title the generation prompt says it is writing about. */
function writingAbout(system: string): string {
  return /Concept to write about: "([^"]+)"/.exec(system)?.[1] ?? "";
}

/**
 * Stage one instance of the corpus and compile it through the PUBLIC entry point.
 *
 * `isNew` is the model's own report, and it is the one thing that decides whether the run treats a
 * page as created. The first compile of a case creates its pages; every later one reports them as
 * existing, which is what makes a later run's facts answerable about OBSERVATION rather than about
 * creation.
 *
 * @param bodies - What each concept's page should say.
 * @param isNew - Whether the model reports the extracted concepts as new.
 * @returns Everything the compile PRINTED, so a case can assert what a stage did or did not do.
 */
async function compileCorpus(bodies: Bodies, isNew: boolean): Promise<string> {
  for (const title of TOPICS) {
    await saveSourceDocument(db, stackId, { title, source: sourceOf(title), document: `# ${title}\n\n${markerOf(title)}: ${bodies[title]}\n` });
  }
  vi.stubEnv("LLMWIKI_PROVIDER", "anthropic"); vi.stubEnv("ANTHROPIC_API_KEY", "offline-key"); vi.stubEnv("LLMWIKI_EMBEDDINGS", "off");
  stubCompileProvider({
    extraction: (system) => JSON.stringify({ concepts: [{ concept: topicOf(system), summary: "Summary.", is_new: isNew }] }),
    body: (system) => bodies[writingAbout(system)] ?? "",
  });
  const captured = captureProcessIo();
  try {
    expect((await compileAndReport(root, { env: COMPILE_ENV, embeddings: false })).errors).toEqual([]);
  } finally {
    // Restored so this file's own output reaches the reporter instead of the compile's capture, and
    // so no following case inherits this one's environment. The captured text survives the restore.
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
  return captured.out();
}

/** One edge fact, reduced to what T11 discriminates on: its endpoints and its PROVENANCE. */
type EdgeFact = readonly [eventType: string, from: string, to: string, backfilled: boolean];

/**
 * The EDGE facts a case added, in registration order, with `backfilled` read off `metadata.genesis`.
 *
 * @param before - The event count the case started from.
 * @returns One entry per link fact; node facts are not what these cases discriminate on.
 */
async function addedEdges(before: number): Promise<readonly EdgeFact[]> {
  return (await rowsSince(before)).filter((row) => row.streamKind === "edge")
    .map((row) => [row.eventType, String(row.payload.fromPageId), String(row.payload.toPageId), row.metadata.genesis === true] as const);
}

it.skipIf(!reachable)(
  "states a link GENERATION typed into a page it also rewrites AT THE SOURCE, unflagged (T11)",
  async () => {
    await clearStack();
    await compileCorpus(BASE_BODIES, true);
    // The state the discriminating run starts from: three pages declared and ONE edge, which the
    // resolver established from a prose mention. Nothing here is T11's business.
    const afterBase = await countEvents();
    expect(await addedEdges(0)).toEqual([["LinkEstablished", wikiPageId("alpha-topic"), wikiPageId("beta-topic"), false]]);

    await compileCorpus(TYPED_BODIES, false);
    // GENERATION stored the gamma link and the resolver rewrote the page for the prose mention. The
    // ONE fact this run can truthfully state is the edge the GATE approved and the LOG did not hold,
    // and it is an OBSERVATION of this run — not a backfill of the tables, which is what the flag
    // would say and what the before/after delta used to leave to reconciliation.
    expect(await addedEdges(afterBase)).toEqual([["LinkEstablished", wikiPageId("alpha-topic"), wikiPageId("gamma-topic"), false]]);
    // The write decision and the rendered artefact are untouched: the compiler still derives the
    // same `pages.links` from the same bytes, and T11 moved only what the FACT decision compares to.
    expect((await storedPage("alpha-topic")).links).toEqual(["gamma-topic", "beta-topic"]);

    const afterTyped = await countEvents();
    await compileCorpus(DROPPED_BODIES, false);
    // The mirror: generation dropped the gamma link, the gate approved a body without it, and the log
    // still said the edge was there. Same run, same source, and again unflagged.
    expect(await addedEdges(afterTyped)).toEqual([["LinkWithdrawn", wikiPageId("alpha-topic"), wikiPageId("gamma-topic"), false]]);

    const afterDropped = await countEvents();
    await compileCorpus(SAME_LINKS_BODIES, false);
    // The link set did not change, so a run over a Stack already in sync states NOTHING of either
    // provenance: no re-establishment, no withdrawal, no backfilled repair.
    expect(await rowsSince(afterDropped), "an in-sync run states no fact").toEqual([]);
  },
  240_000,
);

it.skipIf(!reachable)(
  "states a link GENERATION typed into a page the resolver was HANDED and did NOT rewrite (F10)",
  async () => {
    await clearStack();
    await compileCorpus(BASE_BODIES, true);
    const before = await countEvents();
    const printed = await compileCorpus(BACKSTOP_BODIES, false);

    // THE POPULATION F10 IS ABOUT, asserted rather than assumed: the link resolver wrote NO page in
    // this run, so every fact below is about a page that was handed to the gate and handed back with
    // the bytes it already had. `changedSlugs` membership is not a resolver write, and this line is
    // what keeps the two from being confused.
    expect(printed, "the link resolver rewrote nothing in this run").not.toContain("Resolved links in");
    // And the SOURCE states beta's typed edge anyway: the fact compares the gate's approved link set
    // against the LOG, and it is an OBSERVATION of this run — never a backfill of the tables.
    expect(await addedEdges(before)).toEqual([["LinkEstablished", wikiPageId("beta-topic"), wikiPageId("gamma-topic"), false]]);
  },
  240_000,
);
