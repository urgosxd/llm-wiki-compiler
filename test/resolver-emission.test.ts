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
import { afterAll, afterEach, beforeEach, expect, it } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";

import { createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { asAppRole } from "./dimensions/kg-runtime-app-role.js";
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
  "emits NOTHING for a page rewritten with the same link set, and still writes the page",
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
    // THIS ASSERTS A BACKSTOP REPAIR, NOT A DELTA: the log still holds alpha→beta as WITHDRAWN,
    // because the case above withdrew it and this suite's sink CAPTURES writes instead of storing
    // them, so the fixture source still reports the link the log says is gone. What the REWRITE states
    // is therefore nothing — and that is the rule this case pins — while reconciliation states the one
    // fact the log was missing. Isolating or reordering this suite must break here, visibly.
    const rows = await rowsSince(before);
    expect(rows.filter((row) => row.metadata.genesis !== true), "no fact changed, so no fact is written").toEqual([]);
    expect(rows.map((row) => row.eventType), "reconciliation re-established the edge the log held as withdrawn").toEqual(["LinkEstablished"]);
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
  // THIS ASSERTS A BACKSTOP REPAIR, NOT A DELTA: the log still holds alpha→beta as CURRENT, because
  // nothing withdrew it, while this index no longer holds `beta` at all — so reconciliation closes the
  // edge the log was still carrying. The resolver's own delta states nothing, which is the rule here.
  const rows = await rowsSince(before);
  expect(rows.filter((row) => row.metadata.genesis !== true), "the resolver's own delta states nothing").toEqual([]);
  expect(rows.map((row) => [row.eventType, row.streamKey]), "a target the index does not hold is not an edge").toEqual([["LinkWithdrawn", wikiEdgeStreamKey("alpha", "beta")]]);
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
