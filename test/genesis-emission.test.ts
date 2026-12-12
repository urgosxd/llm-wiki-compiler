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
 * ## Where the cost numbers live
 *
 * The cost of the pass is a BOUND, not a preference, and it is MEASURED in
 * `test/topology-cost-bound.test.ts` — split out under the house rule that a test file over 400 lines
 * is split rather than compacted. This file keeps the behavioural cases: what a pass STATES, and what
 * it states nothing about.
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

import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, expect, it } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";
import { ConcurrencyError } from "@repo/foundation/graph-events";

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
  PageTopologyPageFacts,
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

/**
 * One page of the resolver's index, as the resolver hands it to reconciliation.
 *
 * The entry carries the BODY the page's current bytes hold, never the link set those bytes resolve
 * to. Which of a body's mentions is an EDGE belongs to the port, which answers it with its OWN
 * membership (`resolvedTargets`), so no stage can state a membership the port would have to take on
 * faith — the rule `PageTopologyRewrite` already carries since it lost its `known` field (S4).
 *
 * @param slug - The page's bare slug.
 * @param body - The prose its stored bytes hold, frontmatter stripped.
 * @returns The index entry.
 */
const indexEntry = (slug: string, body: string): PageTopologyIndexEntry => ({ slug, created: false, body });

/**
 * Run ONE emission scope the way the resolution seam builds it: the index is reconciled first, and
 * the handed page's own facts follow it in the SAME scope.
 *
 * The order is the contract and not a convenience: reconciliation is what establishes the membership
 * the handed body is judged with (`topology-emission.ts`), and a page's facts are stated after it so
 * a page the backstop just declared is not declared again.
 *
 * @param alphaBody - The body the index's `alpha` entry holds.
 * @param facts - The page's own facts request, when the case states one.
 */
async function scopeOverTwoPages(alphaBody: string, facts?: PageTopologyPageFacts): Promise<void> {
  await inBatch(async () => {
    const port = createPageTopologyEmitter(db, stackId);
    await port.reconcile({
      pages: [indexEntry("alpha", alphaBody), indexEntry("beta", "Beta Concept stands alone.")],
    });
    if (facts !== undefined) await port(facts);
  });
}

it.skipIf(!reachable)(
  "derives a page's edges from its approved BODY, and takes the rest of its set from the LOG",
  async () => {
    // `alpha`'s entry names no link, so the only edge this case can observe is the one the approved
    // body below states.
    await scopeOverTwoPages("Alpha Topic stands alone.", {
      slug: "alpha", created: false, body: "Alpha Topic cites [[beta|Beta Concept]].",
    });
    expect(await counts()).toEqual({ ConceptDeclared: 2, LinkEstablished: 1 });
    expect((await rows()).at(-1)).toMatchObject({ eventType: "LinkEstablished", streamKey: wikiEdgeStreamKey("alpha", "beta") });

    // AND THE LOG IS THE OTHER SIDE OF THE COMPARISON. The SAME approved body in a later run states
    // NOTHING, because the port subtracts the edges the log already holds: a caller states facts and
    // never the membership those facts should produce.
    await scopeOverTwoPages("Alpha Topic cites [[beta|Beta Concept]].", {
      slug: "alpha", created: false, body: "Alpha Topic cites [[beta|Beta Concept]].",
    });
    expect(await counts(), "the log already holds the edge, so the same body states nothing again")
      .toEqual({ ConceptDeclared: 2, LinkEstablished: 1 });
  },
);

it.skipIf(!reachable)(
  "states NO edge for a body mention that names no page of the index",
  async () => {
    // `[[gamma|Gamma Concept]]` names a page this index does NOT hold, so it is a mention and not an
    // edge (S6). The port narrows the body itself, with the membership of the index it reconciled
    // against; no caller-supplied set takes part in the decision.
    await scopeOverTwoPages("Alpha Topic stands alone.", {
      slug: "alpha", created: false,
      body: "Alpha Topic cites [[gamma|Gamma Concept]] and [[beta|Beta Concept]].",
    });
    const edges = (await rows()).filter((row) => row.eventType === "LinkEstablished" || row.eventType === "LinkWithdrawn");
    expect(edges.map((row) => [row.eventType, row.streamKey]), "one edge, and it is the one the index holds")
      .toEqual([["LinkEstablished", wikiEdgeStreamKey("alpha", "beta")]]);
    expect(await counts()).toEqual({ ConceptDeclared: 2, LinkEstablished: 1 });
  },
);

it.skipIf(!reachable)(
  "reconciles an index whose entries state BODIES, and derives their edges from them",
  async () => {
    await scopeOverTwoPages("Alpha Topic cites [[beta|Beta Concept]].");
    expect(await counts(), "two declarations and the one edge the bodies resolve")
      .toEqual({ ConceptDeclared: 2, LinkEstablished: 1 });
    const edge = (await rows()).filter((row) => row.eventType === "LinkEstablished");
    expect(edge.map((row) => [row.streamKey, row.metadata.genesis]))
      .toEqual([[wikiEdgeStreamKey("alpha", "beta"), true]]);
  },
);

it.skipIf(!reachable)(
  "states NO edge for an INDEX body's mention that names no page the index holds (S4)",
  async () => {
    // The narrowing that applies to a handed page's body applies to an INDEX entry's body too:
    // `[[gamma|Gamma Concept]]` names no page this index holds, so reconciliation states no edge for
    // it — the caller states bytes, and the port decides which of their mentions are edges.
    await inBatch(async () => {
      const port = createPageTopologyEmitter(db, stackId);
      await port.reconcile({
        pages: [indexEntry("alpha", "Alpha Topic cites [[gamma|Gamma Concept]]."), indexEntry("beta", "Beta Concept stands alone.")],
      });
    });
    expect(await counts()).toEqual({ ConceptDeclared: 2 });
    expect((await rows()).filter((row) => row.eventType === "LinkEstablished")).toEqual([]);
  },
);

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

    // `beta` gained a link to delta at GENERATION time and is ALSO handed to the resolver this run,
    // which writes it for the prose (the second mention of Gamma). Under F10 the SOURCE states
    // beta→delta, because the fact compares the gate's approved set against the LOG rather than the
    // page's previous body; `gamma` is rewritten and gains a link the resolver itself establishes. The
    // backfill that remains is the declaration of the page that appeared.
    const corpus = [
      concept("alpha", "Alpha cites [[beta|Beta]] here."),
      concept("beta", "Beta cites [[gamma|Gamma]] and [[delta|Delta]]. Gamma is relevant."),
      concept("gamma", "Gamma mentions Alpha in passing."), concept("delta", "Delta stands alone."),
    ];
    await run(corpus, ["beta", "gamma"], createPageTopologyEmitter(db, stackId));

    const added = (await rows()).slice(before);
    // Three facts, and NO stream stated twice: one backfilled declaration and the two edges this run
    // resolved from the bodies it was handed, in the resolver's index order.
    expect(new Set(added.map((row) => row.streamKey)).size, `double-stated in ${JSON.stringify(added)}`).toBe(added.length);
    expect(added.filter((row) => row.metadata.genesis !== true).map((row) => row.streamKey)).toEqual([wikiEdgeStreamKey("beta", "delta"), wikiEdgeStreamKey("gamma", "alpha")]);
    expect(added.filter((row) => row.metadata.genesis === true).map((row) => `${row.eventType}:${row.streamKey}`))
      .toEqual([`ConceptDeclared:${wikiNodeStreamKey("delta")}`]);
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
    const entries: PageTopologyIndexEntry[] = [indexEntry("alpha", "Alpha Topic cites [[beta|Beta Concept]]."), indexEntry("beta", "Beta Concept stands alone.")];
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
