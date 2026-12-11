/**
 * @file F12 and R1/R2 of `odd/tasks/wiki-event-sourced-topology.md` (S6, S7): IDENTITY IS INDEX
 * MEMBERSHIP, and the two places that assumption was still a claim rather than a measurement.
 *
 * ## F12 — an UNTOUCHED source loses an edge when its TARGET leaves the index
 *
 * `resolvedTargets` is a membership test (`filter(slug => known.has(slug))`) and `known` is the
 * resolver's INDEX, so orphaning a target empties a page A's resolved link set without a single byte
 * of A moving — and merging B into B' does not retarget A either, because A's body still names B and
 * nothing re-resolves it against the canonical page. A is not HANDED to the resolver in that run, so
 * the SOURCE states nothing about it; `reconcile` does, because it is handed the WHOLE index and
 * derives `vanished` from `log \ index`.
 *
 * That is the claim, and it was established BY READING. This file is where it becomes a measurement,
 * and the mutant it carries is the point of it: disconnect reconciliation's withdrawal sweep and the
 * withdrawal assertion must go RED. Without that, "the backstop covers it" is the same class of green
 * this feature has refused six times.
 *
 * ## R1/R2 — the membership a post-seam rewrite is judged against was a CALLER'S set
 *
 * `link-repair` supplied `known` from the page SCAN, which keeps ORPHANED rows on purpose
 * (`page-scan-source.ts:83-91`), and the reference review supplied `pageSet.ids`. The resolver's
 * index drops orphans, so a repair that canonicalises a link onto an orphaned page's slug used to
 * state an edge the index does not hold. The membership now belongs to the PORT — derived from the
 * same rows and the same rule the index is built with (`index-membership.ts`) — so no stage supplies
 * a set and none can supply a different one. The two cases below pin that from both ends: one where
 * the repair really would have leaked the edge, and one where the review provably cannot.
 *
 * ## Why every case asserts the BODY as well
 *
 * F12's whole content is that A's BYTES did not move, so a case that only compared the log against
 * the index would prove the diff and not the mechanism. Each case reads the stored body, and the
 * byte-identity assertion is the reason a coercion into "maybe the page was rewritten" is visible.
 *
 * ## T5 (S7) — the membership decides what a mention NAMES, never what a page may SAY
 *
 * Two arms, and BOTH are needed, which is why each is its own case: the SOURCE is never narrowed (a
 * page whose own slug is absent from the membership still states the edges its body approves), and
 * TARGETS are narrowed (a body mentioning a page that is not a member states no edge to it). Arm 1
 * alone is "no narrowing at all"; arm 2 alone is the phantom edge this feature exists to remove.
 * Neither arm was asked to be RED first: both rules hold in the code as it stands, so their evidence
 * is the MUTATION recorded in L7, and a mutation that only bites one arm is why the split is real.
 */
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";

import { DATABASE_URL, createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { stubCompileProvider } from "./fixtures/compile-provider.js";
import {
  edgeFactsOfStack,
  inTenantScope,
  stageStoredPage,
  storedRowOf,
  useWikiCase,
} from "./fixtures/wiki-case.js";
import type { PageBatchTransaction, PageTopologyIndexEntry } from "../packages/wiki/src/trust/page-apply.js";
import { resolveAndApplyLinks, type ResolverPage, type ResolverPageSource } from "../packages/wiki/src/compiler/resolver.js";
import { repairAndApplyLinks } from "../packages/wiki/src/compiler/link-repair.js";
import { reviewEarlierPages } from "../packages/wiki/src/compiler/link-review.js";
import { createPageWriteSink } from "../packages/wiki/src/dimensions/wiki/page-write-sink.js";
import { createPageTopologyEmitter } from "../packages/wiki/src/dimensions/wiki/topology-emission.js";
import { loadWikiStreamVersions } from "../packages/wiki/src/dimensions/wiki/topology-events.js";
import {
  createIndexMembershipSource,
  createResolverPageSource,
  type PageContentSource,
  type PageScanSource,
} from "../packages/wiki/src/dimensions/wiki/page-scan-source.js";
import { resolvePageSeams } from "../packages/wiki/src/dimensions/wiki/page-source-seam.js";
import { rebuildWikiPageLinks } from "../packages/wiki/src/dimensions/wiki/topology-projection.js";
import { wikiPageId } from "../packages/wiki/src/dimensions/wiki/page-topology-identity.js";
import { resolvedTargets } from "../packages/wiki/src/compiler/resolved-targets.js";
import { buildFrontmatter } from "../packages/wiki/src/utils/markdown.js";
import { createEventStore } from "@repo/foundation/graph-events";

const harness = await createKgPostgresHarness("wiki-index-membership");
const { db, stackId, reachable } = harness;

/** The environment every case runs with: a Stack, a stubbed model, and no embeddings. */
const ENV: NodeJS.ProcessEnv = {
  AKS_DATABASE_URL: DATABASE_URL,
  AKS_STACK_ID: stackId,
  LLMWIKI_PROVIDER: "anthropic",
  ANTHROPIC_API_KEY: "offline-key",
  LLMWIKI_EMBEDDINGS: "off",
};

/** The untouched source, the target it names, the page that absorbs it, and an unrelated page. */
const SOURCE = "alpha-topic";
const TARGET = "beta-topic";
const CANONICAL = "vector-database";
const OTHER = "delta-topic";

/** Every page of the corpus: the field set the row writer needs, nothing derived. */
const CORPUS = [
  { slug: SOURCE, title: "Alpha Topic", body: "Alpha Topic cites [[beta-topic|Beta Topic]] here." },
  { slug: TARGET, title: "Beta Topic", body: "Beta Topic stands alone." },
  { slug: CANONICAL, title: "Vector Database", body: "Vector Database stands alone." },
] as const;

/** The scratch root the current case runs against, outside the worktree. */
const project = useWikiCase(harness, "index-membership-");

/**
 * Store one page through the REAL writer, at the state a previous run would have left it in.
 *
 * @param slug - The page's slug.
 * @param title - Its title.
 * @param body - Its markdown body, frontmatter excluded.
 * @param orphaned - Whether the identity is retired, which is how this wiki ends one (D3).
 */
async function stagePage(slug: string, title: string, body: string, orphaned = false): Promise<void> {
  await stageStoredPage(harness, { slug, title, body, orphaned });
}

/** Every EDGE fact this Stack's log holds, oldest first. */
async function edgeFacts(): ReturnType<typeof edgeFactsOfStack> {
  return await edgeFactsOfStack(harness);
}

/**
 * EVERY fact this Stack's wiki log holds, oldest first, as `eventType subject`, provenance marked.
 *
 * The whole sequence and not a per-type tally, because the claim F14 states is about ORDER and
 * ABOUT WHAT IS ABSENT: a redundant withdrawal is a fact that exists at a position where nothing
 * happened, and a count of `LinkWithdrawn` rows would also pass if one were traded for another.
 * `(backfilled)` marks a fact the reconciliation net stated from the tables rather than observed.
 */
async function factSequence(): Promise<readonly string[]> {
  const rows = (await harness.db.execute(sql`
    select event_type as "eventType", stream_kind as "streamKind",
           payload->>'pageId' as "pageId", payload->>'aliasPageId' as "aliasPageId",
           payload->>'fromPageId' as "fromPageId", payload->>'toPageId' as "toPageId",
           coalesce((metadata->>'genesis')::boolean, false) as "genesis"
    from public.graph_events
    where stack_id = ${harness.stackId}::uuid and graph_kind = 'wiki'
    order by seq
  `)) as unknown as readonly {
    readonly eventType: string; readonly streamKind: string; readonly pageId: string | null;
    readonly aliasPageId: string | null; readonly fromPageId: string | null;
    readonly toPageId: string | null; readonly genesis: boolean;
  }[];
  return rows.map((row) => {
    const subject = row.streamKind === "edge"
      ? `${row.fromPageId} -> ${row.toPageId}`
      : `${row.pageId ?? row.aliasPageId}`;
    return `${row.eventType} ${subject}${row.genesis ? " (backfilled)" : ""}`;
  });
}

/** The batch seam a resolution joins, in the shape `createPageBatchTransaction` builds. */
const batch: PageBatchTransaction = async (work) => await inTenantScope(harness, async () => await work());

/** Stage the whole corpus, all identities live. */
async function stageCorpus(): Promise<void> {
  for (const entry of CORPUS) {
    await stagePage(entry.slug, entry.title, `\n\n${entry.body}\n`);
  }
}

/** The corpus as the resolver's row-backed source reports it, narrowed to `members`. */
function corpusSource(members: readonly string[]): ResolverPageSource {
  const present = new Set(members);
  return {
    listConcepts: async () => CORPUS.filter((entry) => present.has(entry.slug)).map((entry) => {
      const body = `\n\n${entry.body}\n`;
      return {
        slug: entry.slug, title: entry.title, body,
        content: `${buildFrontmatter({ title: entry.title, summary: "Staged." })}\n${body}`,
      } satisfies ResolverPage;
    }),
  };
}

/**
 * Run the REAL resolution seam with the production port, handing it `members` as its index.
 *
 * @param members - The pages this run's resolver can see, i.e. the index it resolves against.
 * @param changed - The slugs this run hands to the resolver.
 * @param port - The topology port; defaults to the production one on this file's handle.
 * @returns How many pages the resolver wrote.
 */
async function resolveRun(
  members: readonly string[],
  changed: readonly string[],
  port = createPageTopologyEmitter(db, stackId),
): Promise<number> {
  const sink = createPageWriteSink(db, stackId);
  let writes = 0;
  await resolveAndApplyLinks(project(), {}, [...changed], [], corpusSource(members),
    async (request) => { writes += 1; await sink(request); }, undefined, batch, undefined, undefined, port);
  return writes;
}

/** The page the writer stored, through the shared read. */
async function storedPage(slug: string): ReturnType<typeof storedRowOf> {
  return await storedRowOf(harness, slug);
}

/** The edges the log CURRENTLY holds, per the emitter's own fold. */
async function logEdges(): Promise<readonly (readonly [string, string])[]> {
  const fold = await loadWikiStreamVersions(createEventStore(db), stackId);
  return [...fold.edges.values()]
    .filter((edge) => edge.valid)
    .map((edge) => [wikiPageId(edge.fromSlug), wikiPageId(edge.toSlug)] as const);
}

/** The edges the projection holds as CURRENT, after a rebuild from the log. */
async function projectedEdges(): Promise<readonly (readonly [string, string])[]> {
  const projection = await inTenantScope(harness, (tx) => rebuildWikiPageLinks(createEventStore(db), tx, stackId));
  return projection.links
    .filter((row) => row.validTo === null)
    .map((row) => [row.fromPageId, row.toPageId] as const);
}

/** The edges the RESOLVER'S index states, through the production source and the index's own rule. */
async function indexEdges(): Promise<readonly (readonly [string, string])[]> {
  const pages = await createResolverPageSource(db, stackId).listConcepts();
  const known = await createIndexMembershipSource(db, stackId).membership();
  return pages.flatMap((page) =>
    [...resolvedTargets(page.body, known)].map((to) => [wikiPageId(page.slug), wikiPageId(to)] as const));
}

/** The two edge sets' symmetric difference, labelled by the direction that holds the row. */
function differenceOf(
  log: readonly (readonly [string, string])[],
  index: readonly (readonly [string, string])[],
): { readonly direction: string; readonly edge: string }[] {
  const label = (edge: readonly [string, string]): string => `${edge[0]} -> ${edge[1]}`;
  const inIndex = new Set(index.map(label));
  const inLog = new Set(log.map(label));
  return [
    ...[...inLog].filter((edge) => !inIndex.has(edge)).map((edge) => ({ direction: "log_not_in_index", edge })),
    ...[...inIndex].filter((edge) => !inLog.has(edge)).map((edge) => ({ direction: "index_not_in_log", edge })),
  ].sort((one, other) => (one.edge < other.edge ? -1 : one.edge > other.edge ? 1 : 0));
}

/** One edge's newest fact on the log, or undefined when the log never states that edge. */
async function newestFactOf(
  from: string,
  to: string,
): Promise<{ readonly type: string; readonly genesis: boolean } | undefined> {
  const wanted = `${wikiPageId(from)} -> ${wikiPageId(to)}`;
  const found = (await edgeFacts()).filter((fact) => fact[1] === wanted).at(-1);
  return found === undefined ? undefined : { type: found[0], genesis: found[2] };
}

/**
 * The page's stored body, asserted BYTE-IDENTICAL to the bytes staged before the run.
 *
 * @param slug - The page to compare.
 * @param before - The body the page held when the case began.
 */
async function expectBytesUnmoved(slug: string, before: string): Promise<void> {
  expect((await storedPage(slug)).body, `F12: ${slug}'s bytes did not move`).toBe(before);
}

/** The body a page is staged with, so the case can hold the exact bytes it must still read. */
const bodyOf = (slug: string): string => `\n\n${CORPUS.find((entry) => entry.slug === slug)?.body ?? ""}\n`;

/**
 * The SAME-SCOPE merge setup the F12-merge and F14 cases share: corpus stated and edge established, the
 * alias merged through a port the run AFTER it still uses (ONE emission scope), the merged-away row
 * ORPHANED, and the source resolved against the index that lost it. It ASSERTS NOTHING: the establishing
 * run's facts and both runs' write counts come back, so each case asserts its own claim in its own words.
 */
async function stageSameScopeMerge() {
  await stageCorpus();
  const establishingWrites = await resolveRun([SOURCE, TARGET, CANONICAL], [SOURCE, TARGET, CANONICAL]);
  const setup = await factSequence();
  const port = createPageTopologyEmitter(db, stackId);
  await inTenantScope(harness, async () => {
    await port.merge({ aliasSlug: TARGET, canonicalSlug: CANONICAL });
  });
  await stagePage(TARGET, "Beta Topic", bodyOf(TARGET), true);
  const untouchedWrites = await resolveRun([SOURCE, CANONICAL], [CANONICAL], port);
  return { setup, establishingWrites, untouchedWrites };
}

it.skipIf(!reachable)(
  "withdraws an UNTOUCHED page's edge when its TARGET is ORPHANED by the run (F12)",
  async () => {
    await stageCorpus();
    // THE ESTABLISHING RUN hands both pages, so the edge exists in the log before anything is orphaned.
    expect(await resolveRun([SOURCE, TARGET, CANONICAL], [SOURCE, TARGET, CANONICAL]), "no page needs rewriting").toBe(0);
    expect(await logEdges(), "the log holds the edge this case removes").toEqual([
      [wikiPageId(SOURCE), wikiPageId(TARGET)],
    ]);

    // THE CASE: the target's identity is RETIRED — the row is orphaned and the index drops it — while
    // the source is NOT handed at all, so nothing reads or rewrites its bytes.
    await stagePage(TARGET, "Beta Topic", bodyOf(TARGET), true);
    expect(await resolveRun([SOURCE, CANONICAL], [CANONICAL]), "the untouched page is never written").toBe(0);
    const withdrawal = await newestFactOf(SOURCE, TARGET);
    console.log(`[f12-orphan] A's edge to the orphaned B, newest fact: ${JSON.stringify(withdrawal)} | index=${JSON.stringify(await indexEdges())}`);
    expect(withdrawal, "A's WITHDRAWAL is in the log, and it is the backstop's, not a rewrite's")
      .toEqual({ type: "LinkWithdrawn", genesis: true });
    const projected = await projectedEdges();
    const index = await indexEdges();
    console.log(`[f12-orphan] projection=${projected.length} current edge(s) | index=${index.length} | rows=${JSON.stringify(differenceOf(projected, index))}`);
    expect(differenceOf(projected, index), "A's projected set equals the resolver's index, BOTH directions").toEqual([]);
    await expectBytesUnmoved(SOURCE, bodyOf(SOURCE));
  },
  180_000,
);

it.skipIf(!reachable)(
  "CLOSES an UNTOUCHED page's edge when its TARGET is MERGED away, without retargeting it (F12)",
  async () => {
    // THE SETUP is shared with the F14 case and ASSERTS NOTHING (see `stageSameScopeMerge`).
    const { establishingWrites, untouchedWrites } = await stageSameScopeMerge();
    expect(establishingWrites, "nothing to rewrite").toBe(0);
    expect(untouchedWrites, "the untouched page is never written").toBe(0);
    // THE LOG'S OWN STATE, not the newest EDGE fact: L25(h) records why this measurement moved.
    const held = await logEdges();
    const projected = await projectedEdges();
    const index = await indexEdges();
    console.log(`[f12-merge] A→B newest edge fact: ${JSON.stringify(await newestFactOf(SOURCE, TARGET))} | log=${JSON.stringify(held)} | projection=${projected.length} | index=${index.length} | rows=${JSON.stringify(differenceOf(projected, index))}`);
    expect(held, "the log no longer holds A's edge to the merged-away B").not.toContainEqual(
      [wikiPageId(SOURCE), wikiPageId(TARGET)],
    );
    expect(differenceOf(projected, index), "A's projected set equals the resolver's index, BOTH directions").toEqual([]);
    expect(projected, "A is NOT silently retargeted onto the page that absorbed B").not.toContainEqual(
      [wikiPageId(SOURCE), wikiPageId(CANONICAL)],
    );
    await expectBytesUnmoved(SOURCE, bodyOf(SOURCE));
  },
  180_000,
);

it.skipIf(!reachable)(
  "advances the scope's held state on a SAME-SCOPE merge, so the run states ONE fact (F14)",
  async () => {
    // THE MERGE and the run that follows it share ONE emission scope, which is the whole case.
    const { setup, untouchedWrites } = await stageSameScopeMerge();
    expect(untouchedWrites, "the untouched page is never written").toBe(0);
    const stated = (await factSequence()).slice(setup.length);
    const log = await logEdges();
    const projected = await projectedEdges();
    console.log(`[f14-merge] the establishing run's facts: ${JSON.stringify(setup)}`);
    console.log(`[f14-merge] the run's facts, in order: ${JSON.stringify(stated)} | log=${JSON.stringify(log)} | projection=${JSON.stringify(projected)}`);
    expect(stated, "one state change advances the log STATE once: the merge, and NO redundant withdrawal")
      .toEqual(["ConceptMerged concepts/beta-topic"]);
    expect(log, "the merge closed A's edge in the log's own state, so nothing is left to withdraw").toEqual([]);
    expect(projected, "and the projection closed the same interval in the same state change").toEqual([]);
  },
  180_000,
);

it.skipIf(!reachable)(
  "states NO edge when a repaired link names an ORPHANED page, because the port derives the index's membership (R1)",
  async () => {
    // `[[Gamma]]` is the shape repair exists for: it names `gamma-topic` too briefly to resolve, and
    // that page is ORPHANED — present in the scan listing, absent from the resolver's index.
    await stagePage("gamma-topic", "Gamma Topic", "\n\nGamma Topic stands alone.\n", true);
    await stagePage(SOURCE, "Alpha Topic", "\n\nAlpha Topic cites [[Gamma]] here.\n");
    const seams = resolvePageSeams(db as never, ENV);
    const source: PageContentSource | undefined = seams.content;
    const scan: PageScanSource | undefined = seams.scan;
    await repairAndApplyLinks(project(), ENV, source, scan, seams.sink, seams.remover, seams.transaction, seams.topologyEmission);

    const repaired = await storedPage(SOURCE);
    console.log(`[r1-repair] repaired body=${JSON.stringify(repaired.body)} | artefact=${JSON.stringify(repaired.links)} | facts=${JSON.stringify(await edgeFacts())}`);
    // THE PRE-EXISTING HALF, as its own claim: repair still canonicalises the written target.
    expect(repaired.body, "repair still writes the slug and keeps the label").toContain("[[gamma-topic|Gamma]]");
    expect(repaired.links, "the page's own artefact holds the link the body has").toEqual(["gamma-topic"]);
    // THE CLAIM: the log states NOTHING, because `gamma-topic` is not in the index (S6).
    expect(await edgeFacts(), "no edge for a target the index does not hold").toEqual([]);
    expect(differenceOf(await projectedEdges(), await indexEdges()), "the log's topology and the index agree").toEqual([]);
  },
  180_000,
);

it.skipIf(!reachable)(
  "states only the ARTICLE's edge when the review edits a page that already links an ORPHANED page (R2)",
  async () => {
    await stagePage("orphan-page", "Orphaned Page", "\n\nOrphaned Page stands alone.\n", true);
    await stagePage(OTHER, "Delta Topic", "\n\nDelta Topic stands alone.\n");
    await stagePage(SOURCE, "Alpha Topic", "\n\nAlpha Topic cites [[orphan-page|Orphaned Page]] and leans on Delta Topic.\n");
    stubCompileProvider({ extraction: () => "", body: () => "", review: () => JSON.stringify({ should_link: true, mention: "Delta Topic" }) });
    await reviewEarlierPages(project(), [{ slug: OTHER, title: "Delta Topic", aliases: [] }],
      { seams: resolvePageSeams(db as never, ENV) });

    const reviewed = await storedPage(SOURCE);
    console.log(`[r2-review] reviewed body=${JSON.stringify(reviewed.body)} | facts=${JSON.stringify(await edgeFacts())}`);
    expect(reviewed.links, "the edit added the article and left the orphan link in the body").toEqual(["orphan-page", OTHER]);
    // THE CLAIM: the orphan is on BOTH sides of the derived delta (or in neither, once membership is
    // the port's), so the only edge this stage can state is the article's — and it states it unflagged.
    expect(await edgeFacts(), "the review states the article's edge and never the orphan's").toEqual([
      ["LinkEstablished", `${wikiPageId(SOURCE)} -> ${wikiPageId(OTHER)}`, false],
    ]);
  },
  180_000,
);

/** T5's source: an identity RETIRED by a merge, so its own slug is not an index member. */
const NON_MEMBER_SOURCE = "retired-source";
/** The live page both T5 bodies name, and the one target either case may state an edge to. */
const MEMBER_TARGET = "live-target";
/** A second retired identity, so ONE body can name a member and a non-member side by side. */
const NON_MEMBER_TARGET = "retired-target";
/** The member page that does the naming in the TARGET arm. */
const MEMBER_SOURCE = "live-source";
/** The source's body in the SOURCE arm: one mention, naming a MEMBER. */
const ONE_MEMBER_MENTION = `\n\nRetired Source cites [[${MEMBER_TARGET}|Live Target]].\n`;
/** The source's body in the TARGET arm: two mentions, one naming a member and one naming a non-member. */
const TWO_MENTIONS = `\n\nLive Source cites [[${MEMBER_TARGET}|Live Target]] and [[${NON_MEMBER_TARGET}|Retired Target]].\n`;

/**
 * Stage the page set BOTH T5 cases read, so neither can pass over a corpus it did not build.
 *
 * `retired-*` rows are ORPHANED, which is how this wiki ends an identity (D3) and therefore the
 * realistic way a page is absent from the membership while still existing as a row and a body.
 */
async function stageT5Corpus(): Promise<void> {
  await stagePage(MEMBER_TARGET, "Live Target", "\n\nLive Target stands alone.\n");
  await stagePage(NON_MEMBER_TARGET, "Retired Target", "\n\nRetired Target stands alone.\n", true);
  await stagePage(NON_MEMBER_SOURCE, "Retired Source", ONE_MEMBER_MENTION, true);
  await stagePage(MEMBER_SOURCE, "Live Source", TWO_MENTIONS);
}

/**
 * Emit one page's facts through the PRODUCTION port, in ONE tenant-bound page batch.
 *
 * The request carries a BODY and no declared delta, which is the form whose edges the port derives
 * itself: what it states is the answer to "which of these mentions are edges", not the caller's.
 *
 * @param slug - The page whose facts are being stated.
 * @param body - The gate-approved body, which is the ONLY thing the port reads to decide them.
 */
async function emitBody(slug: string, body: string): Promise<void> {
  const port = createPageTopologyEmitter(db, stackId);
  await inTenantScope(harness, async () => {
    await port({ slug, created: false, body });
  });
}

it.skipIf(!reachable)(
  "states a NON-MEMBER source's edge, because the membership never narrows the SOURCE (S7)",
  async () => {
    await stageT5Corpus();
    const membership = await createIndexMembershipSource(db, stackId).membership();
    // THE PREMISE, asserted rather than assumed: the SOURCE is not a member, its target IS.
    expect([membership.has(NON_MEMBER_SOURCE), membership.has(MEMBER_TARGET)],
      "the source's own slug is absent from the membership and the page it names is present")
      .toEqual([false, true]);
    await emitBody(NON_MEMBER_SOURCE, ONE_MEMBER_MENTION);
    const facts = await edgeFacts();
    console.log(`[t5-source] membership=${JSON.stringify([...membership].sort())} | facts=${JSON.stringify(facts)}`);
    expect(facts, "the page STATES the edge its body approves, whatever its own identity is").toEqual([
      ["LinkEstablished", `${wikiPageId(NON_MEMBER_SOURCE)} -> ${wikiPageId(MEMBER_TARGET)}`, false],
    ]);
  },
  180_000,
);

it.skipIf(!reachable)(
  "states NO edge to a NON-MEMBER target, while the SAME body's member mention is stated (S7)",
  async () => {
    await stageT5Corpus();
    const membership = await createIndexMembershipSource(db, stackId).membership();
    // THE PREMISE: the body's two mentions differ in exactly one way — their target's membership.
    expect([membership.has(NON_MEMBER_TARGET), membership.has(MEMBER_TARGET)],
      "one mention names a non-member and the other names a member").toEqual([false, true]);
    await emitBody(MEMBER_SOURCE, TWO_MENTIONS);
    const facts = await edgeFacts();
    console.log(`[t5-target] membership=${JSON.stringify([...membership].sort())} | facts=${JSON.stringify(facts)}`);
    // The member's edge is asserted so this cannot pass by stating nothing at all: the body WAS read,
    // and the only mention missing from the log is the one naming a page the index does not hold.
    expect(facts, "the body states the member's edge and NEVER the non-member's").toEqual([
      ["LinkEstablished", `${wikiPageId(MEMBER_SOURCE)} -> ${wikiPageId(MEMBER_TARGET)}`, false],
    ]);
  },
  180_000,
);

it.skipIf(!reachable)(
  "folds the same membership the resolver's index holds, so the two derivations are ONE (R1/R2)",
  async () => {
    await stageCorpus();
    await stagePage("gamma-topic", "Gamma Topic", "\n\nGamma Topic stands alone.\n", true);
    const membership = await createIndexMembershipSource(db, stackId).membership();
    // The index's own page set, read through the production source, IS the membership.
    expect([...membership].sort(), "the port's membership is the index's, orphans excluded").toEqual(
      (await createResolverPageSource(db, stackId).listConcepts()).map((page) => page.slug).sort(),
    );
    // And the population that makes the two sets differ is REAL here: an orphaned row exists.
    expect(membership.has("gamma-topic"), "the orphaned row is in the listing and not in the membership").toBe(false);
    const ontoOrphan = (await indexEdges()).filter((edge) => edge[1] === wikiPageId("gamma-topic"));
    expect(ontoOrphan, "so the index resolves no edge onto the orphan").toEqual([]);
  },
  180_000,
);
