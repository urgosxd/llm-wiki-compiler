/**
 * @file T12 — the projection's write side must also follow the REPAIR stage, not only the
 * resolution seam.
 *
 * ## The gap this file was written for
 *
 * T11 gave the compile a materializer, but it fired only where `resolveAndApplyLinks` runs with its
 * batch (`resolver.ts`). `finalizeWiki` runs THREE stages that state wiki facts — resolution, then
 * `repairAndApplyLinks` (`index.ts:2032`), then the reference review (`:2052`) — and the last two
 * appended facts on the ambient batch and materialized nothing (`link-repair.ts` `stateRepairs`,
 * `link-review.ts` `writeAndState`). So a compile that REPAIRED an edge left it in the log and absent
 * from `wiki.page_links`, and a viewer that booted after that compile served the graph without it —
 * the snapshot freezes at boot, so the gap was not self-healing until another compile ran.
 *
 * ## Why a staged repair and not a hand-inserted fact
 *
 * The edge under assertion is stated by PRODUCTION. The corpus is staged through the same seam every
 * other flip suite uses (the production sink, `resolveAndApplyLinks`, `createPageTopologyEmitter`),
 * and the repair is then run through `repairAndApplyLinks` — the very function `finalizeWiki` calls,
 * with the same port and a tenant-bound batch. Nothing here inserts a `graph_events` row or a
 * `wiki.page_links` row by hand: a hand-built log would be the answer rather than the check.
 *
 * The corpus makes one repair unavoidable and states it as a PREMISE first: `deployment` cites
 * `[[Argo CD]]`, which names no page exactly and is not a title, so resolution cannot state it; the
 * page `argo-cd-image-update-ownership-model` is the unique prefix the repair pass rewrites it to.
 * Before the repair runs, the case asserts the edge is in NEITHER the log NOR the tables, so the
 * repair is measurably what moves it.
 *
 * ## What the two directions are
 *
 * 1. the log holds the repaired edge — the fact was stated;
 * 2. `wiki.page_links` holds it too, with NO explicit rebuild anywhere in this file — the derivation
 *    followed the fact, which is the assertion that was RED before T12 and is the whole subject.
 *
 * Serves S3 (`wiki.page_nodes` / `wiki.page_links` are derived state written ONLY by the projector,
 * so nothing may state a fact and leave the read model behind) and S15 (`keep working wherever a
 * projection exists` — after a compile that repaired something, the served graph must hold it).
 *
 * ## No wall clock, nothing left behind
 *
 * Counts are asserted and no duration is. The corpus root is `mkdtemp` outside the worktree and
 * `useWikiCase`'s teardown removes it per case; the repair pass writes only inside the scratch Stack.
 */
import { sql } from "drizzle-orm";
import { expect, it, vi } from "vitest";

import { createEventStore } from "@repo/foundation/graph-events";

import { createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { inTenantScope, useWikiCase } from "./fixtures/wiki-case.js";
import { stageFlipCorpus, type CorpusPage } from "./fixtures/wiki-flip-surfaces.js";
import { repairAndApplyLinks } from "../packages/wiki/src/compiler/link-repair.js";
import { reviewEarlierPages } from "../packages/wiki/src/compiler/link-review.js";
import { callClaude } from "../packages/wiki/src/utils/llm.js";
import { createPageTopologyEmitter } from "../packages/wiki/src/dimensions/wiki/topology-emission.js";
import { createPageRemoveSink, createPageWriteSink } from "../packages/wiki/src/dimensions/wiki/page-write-sink.js";
import { createPageContentSource, createPageScanSource } from "../packages/wiki/src/dimensions/wiki/page-scan-source.js";
import { projectWikiTopology } from "../packages/wiki/src/dimensions/wiki/topology-projection.js";
import { wikiPageId } from "../packages/wiki/src/dimensions/wiki/page-topology-identity.js";
import { buildFrontmatter } from "../packages/wiki/src/utils/markdown.js";
import type { PageBatchTransaction } from "../packages/wiki/src/trust/page-apply.js";

// The review's MODEL is stubbed: what this file asserts is whether the stage that ACCEPTED a verdict
// let the derivation follow the fact it stated, never what a model would answer.
vi.mock("../packages/wiki/src/utils/llm.js", () => ({ callClaude: vi.fn() }));

const harness = await createKgPostgresHarness("wiki-topology-repair-materializes");
const rootOf = useWikiCase(harness, "wiki-topology-repair-");

/** The environment naming the Stack this case repairs inside: what production passes. */
const ENV = { AKS_STACK_ID: harness.stackId, AKS_DATABASE_URL: harness.url };

/** The page the repair pass rewrites the link TO: its slug is the unique prefix of the mention. */
const TARGET_SLUG = "argo-cd-image-update-ownership-model";

/** The page whose mention is repaired, and the identity the repaired edge starts from. */
const CITING_SLUG = "deployment";

/** The repair's edge, as the log's qualified ids spell it. */
const REPAIRED_EDGE: readonly [string, string] = [wikiPageId(CITING_SLUG), wikiPageId(TARGET_SLUG)];

/**
 * The corpus: two pages, one of which cites the other by an abbreviation only the repair pass knows.
 *
 * The mention is `[[Argo CD]]`, which is neither an existing slug nor a page title, so the resolution
 * seam states nothing for it and no other stage can either — a repair is the only way this edge can
 * reach the log, which is what makes the case a witness of the repair stage and not of resolution.
 */
const CORPUS: readonly CorpusPage[] = [
  { slug: TARGET_SLUG, title: "Argo CD Image Update Ownership Model", prose: "The ownership model." },
  { slug: CITING_SLUG, title: "Deployment", prose: "Managed by [[Argo CD]] end to end." },
];

/** The batch a stage joins: one tenant-bound transaction, as `createPageBatchTransaction` builds it. */
const batch: PageBatchTransaction = async (work) => await inTenantScope(harness, async () => await work());

/** The edges the LOG states as current, as `[from, to]` pairs, sorted. */
async function loggedEdges(): Promise<readonly string[]> {
  const projection = await projectWikiTopology(createEventStore(harness.db), harness.stackId);
  return projection.links
    .filter((row) => row.validTo === null)
    .map((row) => `${row.fromPageId} -> ${row.toPageId}`)
    .sort();
}

/** The edges `wiki.page_links` holds as current, as the same `[from, to]` spelling, sorted. */
async function projectedEdges(): Promise<readonly string[]> {
  const rows = (await harness.db.execute(sql`
    select from_page_id as "fromPageId", to_page_id as "toPageId" from wiki.page_links
    where stack_id = ${harness.stackId}::uuid and valid_to is null
  `)) as unknown as readonly { readonly fromPageId: string; readonly toPageId: string }[];
  return rows.map((row) => `${row.fromPageId} -> ${row.toPageId}`).sort();
}

/** The stored body of one page, as the run's own reader serves it, so the repair is observable. */
async function storedBodyOf(slug: string): Promise<string> {
  return (await createPageContentSource(harness.db, harness.stackId).read("concepts", slug)) ?? "";
}

const REPAIR_MATERIALIZES_CASE =
  "materializes the projection after the REPAIR stage states an edge, so no compile leaves the log ahead";

it(REPAIR_MATERIALIZES_CASE, async () => {
  expect(harness.reachable, "no database reached this case: the repair's write side is void").toBe(true);
  const root = rootOf();
  const edge = `${REPAIRED_EDGE[0]} -> ${REPAIRED_EDGE[1]}`;
  await stageFlipCorpus({ harness, root, corpus: CORPUS });
  expect(
    await loggedEdges(),
    "the premise: resolution cannot state an abbreviated mention, so the log does not hold this edge yet",
  ).not.toContain(edge);
  // THE PRODUCTION STAGE AND NOTHING ELSE: the same function `finalizeWiki` calls, with the same
  // port and the same kind of tenant-bound batch. No fixture-side rebuild appears in this file.
  await repairAndApplyLinks(
    root, ENV, createPageContentSource(harness.db, harness.stackId),
    createPageScanSource(harness.db, harness.stackId), createPageWriteSink(harness.db, harness.stackId),
    createPageRemoveSink(harness.db, harness.stackId), batch, createPageTopologyEmitter(harness.db, harness.stackId),
  );
  expect(
    await storedBodyOf(CITING_SLUG),
    "the repair pass rewrote the mention onto the page it names, so the gap is the repair's to close",
  ).toContain(`[[${TARGET_SLUG}|Argo CD]]`);
  expect(await loggedEdges(), "the repair stated the edge in the log").toContain(edge);
  expect(
    await projectedEdges(),
    "and the derivation followed the fact: a current row with no explicit rebuild anywhere",
  ).toContain(edge);
});

/** The article the review pass is told this run created, and the page an earlier body mentions. */
const ARTICLE_SLUG = "vector-db";

/** The earlier page whose plain mention the review turns into a link. */
const REVIEWED_SLUG = "caching";

/** The corpus the review stage runs over: the new article, and a page that mentions its title. */
const REVIEW_CORPUS: readonly CorpusPage[] = [
  { slug: ARTICLE_SLUG, title: "Vector Database", prose: "The article this run just wrote." },
  { slug: REVIEWED_SLUG, title: "Caching", prose: "Caching stores values." },
];

/**
 * The earlier page's markdown ONCE IT MENTIONS the new article, written after resolution had its say.
 *
 * The mention has to arrive after the resolution seam, or that seam resolves it itself and the review
 * finds nothing to add — measured: with the mention present during staging the log already held the
 * edge. So the body is written through the PRODUCTION sink, which writes a page and states no fact,
 * and the review is then the only stage of this case that can state anything.
 */
const MENTIONING_BODY =
  `${buildFrontmatter({ title: "Caching", summary: "Staged." })}\n\nCaching stores values. A Vector Database index keeps it fast.\n`;

const REVIEW_MATERIALIZES_CASE =
  "materializes the projection after the REVIEW stage states an edge, so the last fact of a compile is derived";

it(REVIEW_MATERIALIZES_CASE, async () => {
  expect(harness.reachable, "no database reached this case: the review's write side is void").toBe(true);
  const root = rootOf();
  const edge = `${wikiPageId(REVIEWED_SLUG)} -> ${wikiPageId(ARTICLE_SLUG)}`;
  await stageFlipCorpus({ harness, root, corpus: REVIEW_CORPUS });
  await createPageWriteSink(harness.db, harness.stackId)({
    directory: "concepts" as never, slug: REVIEWED_SLUG, body: MENTIONING_BODY,
  });
  expect(
    await storedBodyOf(REVIEWED_SLUG),
    "the premise: the mention is in the stored body and names no page yet",
  ).toContain("A Vector Database index");
  expect(
    await loggedEdges(),
    "the premise: a plain-text mention is not a link, so no stage before the review has stated this edge",
  ).not.toContain(edge);
  vi.mocked(callClaude).mockResolvedValue(
    JSON.stringify({ should_link: true, mention: "Vector Database" }),
  );
  // THE PRODUCTION STAGE AND NOTHING ELSE, with the seams `finalizeWiki` supplies it: the review is
  // the LAST stage of a compile that states facts, so a missing derivation here is a graph the run
  // could not serve until some later compile ran.
  await reviewEarlierPages(root, [{ slug: ARTICLE_SLUG, title: "Vector Database", aliases: [] }], {
    seams: {
      content: createPageContentSource(harness.db, harness.stackId),
      sink: createPageWriteSink(harness.db, harness.stackId),
      remover: createPageRemoveSink(harness.db, harness.stackId),
      transaction: batch,
      topologyEmission: createPageTopologyEmitter(harness.db, harness.stackId),
    },
  });
  expect(
    await storedBodyOf(REVIEWED_SLUG),
    "the review added the link to the earlier page, so the gap is the review's to close",
  ).toContain(`[[${ARTICLE_SLUG}|Vector Database]]`);
  expect(await loggedEdges(), "the review stated the edge in the log").toContain(edge);
  expect(
    await projectedEdges(),
    "and the derivation followed the compile's LAST fact, with no explicit rebuild anywhere",
  ).toContain(edge);
});
