/**
 * @file T11 — the PRICE of the projection's write side, as two asserted counts.
 *
 * ## What is measured, and why these two numbers
 *
 * The compile seam materializes the projection on every run that resolves, so the cost is a fact about
 * production and not an implementation detail: one `rebuildWikiPageLinks` folds the whole `wiki` log,
 * deletes both tables for the Stack and re-inserts what the fold states. On the corpus this feature's
 * cost measurements use — 200 pages, one link each, 399 facts — that is:
 *
 * - **5 statements**: one log fold (`readFrom`, `seq > 0`), the two deletes (one per table) and the two
 *   chunked inserts (199 edge rows and 200 node rows, each under `INSERT_CHUNK = 200`);
 * - **399 rows read back**: `projection.links.length + projection.nodeRows.length`, i.e. exactly what
 *   the fold states and the tables then hold.
 *
 * The arithmetic is `1 + 2 + ceil(edges/200) + ceil(nodes/200)` in `rebuildWikiPageLinks`, so these two
 * numbers are the whole price of the self-healing rule on this population — stated rather than
 * smoothed, and asserted rather than printed. No duration is asserted anywhere: a millisecond is a fact
 * about the host, and a case that depended on one would be the flake this repository forbids.
 *
 * ## Why the counter wraps the TRANSACTION
 *
 * The sibling cost suite's counter sits on the pooled handle and is therefore blind to everything
 * issued inside `db.transaction` (L6's addendum), which is exactly where the rebuild's work happens —
 * that is why its unchanged `1 statement(s)` is NOT this number. Here the counting handle wraps the
 * very transaction the rebuild issues through, so the five statements below are the rebuild's own and
 * nothing else's.
 *
 * ## How the corpus reaches the log
 *
 * Through the PRODUCTION seam — `resolveAndApplyLinks` with `createPageTopologyEmitter` on a
 * tenant-bound batch — so the 399 facts are the emitter's own artefact and no row is inserted by hand.
 * The rebuild is then called on a NEW tenant-bound transaction, exactly as the port's own
 * implementation does, and nothing is staged between the two. The per-case rig is the sibling
 * fixture's (`useWikiCase`, `inTenantScope`), not a copy of it.
 */
import { expect, it } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";
import { createEventStore } from "@repo/foundation/graph-events";
import { sql } from "drizzle-orm";

import { createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { inTenantScope, useWikiCase } from "./fixtures/wiki-case.js";
import {
  resolveAndApplyLinks,
  type ResolverPage,
  type ResolverPageSource,
} from "../packages/wiki/src/compiler/resolver.js";
import type { PageBatchTransaction } from "../packages/wiki/src/trust/page-apply.js";
import { createPageTopologyEmitter } from "../packages/wiki/src/dimensions/wiki/topology-emission.js";
import { rebuildWikiPageLinks } from "../packages/wiki/src/dimensions/wiki/topology-projection.js";
import { buildFrontmatter } from "../packages/wiki/src/utils/markdown.js";

const harness = await createKgPostgresHarness("wiki-topology-materialize-cost");
const { db, stackId, reachable } = harness;
const rootOf = useWikiCase(harness, "t11-cost-");

/** How many pages the measured corpus holds, so the two counts below are over a stated population. */
const PAGE_COUNT = 200;

/** The facts that population states: one declaration per page and one edge per adjacent pair. */
const FACT_COUNT = 399;

/** The statements one rebuild of that log is asserted to cost — see the file header's arithmetic. */
const REBUILD_STATEMENTS = 5;

/** The corpus's slug prefix, and the one slug a resolution is told it rewrote. */
const PREFIX = "gen-p";
const REWRITTEN_SLUG = `${PREFIX}199`;

/** The batch a resolution joins: one tenant-bound transaction, as `createPageBatchTransaction` builds it. */
const batch: PageBatchTransaction = async (work) => await inTenantScope(harness, async () => await work());

/**
 * The measured corpus: `count` pages in a chain, each citing the next, the last citing nothing.
 *
 * The piped form names the target's REAL title, so the final link gate keeps the link and the pass
 * states the page's edges without the run rewriting anything.
 *
 * @param count - How many pages the chain holds.
 * @returns The pages, in the resolver's index order.
 */
function oneLinkCorpus(count: number): ResolverPage[] {
  const slugAt = (index: number): string => `${PREFIX}${String(index).padStart(3, "0")}`;
  return Array.from({ length: count }, (_unused, index) => {
    const slug = slugAt(index);
    const cited = index + 1 < count ? slugAt(index + 1) : undefined;
    const body = cited === undefined ? "" : `Cites [[${cited}|Gen ${cited}]].\n`;
    const title = `Gen ${slug}`;
    return { slug, title, content: `${buildFrontmatter({ title, summary: "cost" })}\n\n${body}`, body };
  });
}

/** How many rows one statement returns, on the harness connection. */
async function countOf(statement: ReturnType<typeof sql>): Promise<number> {
  return ((await db.execute(statement as never)) as unknown as readonly unknown[]).length;
}

/**
 * Stage the measured corpus through the PRODUCTION seam, so the log is a compile's own artefact.
 *
 * Nothing is inserted by hand and no fixture materializes anything: the 399 facts are what
 * `resolveAndApplyLinks` and `createPageTopologyEmitter` state, and the premise is asserted here rather
 * than assumed at the case's call site.
 *
 * @param root - The scratch root the corpus is staged into.
 */
async function stageMeasuredCorpus(root: string): Promise<void> {
  const corpus = oneLinkCorpus(PAGE_COUNT);
  const source: ResolverPageSource = { listConcepts: async () => [...corpus] };
  await resolveAndApplyLinks(
    root, {}, [REWRITTEN_SLUG], [], source, async () => {}, undefined, batch, undefined, undefined,
    createPageTopologyEmitter(db, stackId),
  );
  expect(
    await countOf(sql`select 1 from public.graph_events where stack_id = ${stackId}::uuid`),
    "the premise: the PRODUCTION seam stated the corpus's whole topology, 200 declarations and 199 links",
  ).toBe(FACT_COUNT);
}

/**
 * Rebuild the projection on a COUNTING handle that wraps the transaction the rebuild issues through.
 *
 * The counter has to sit there and not on the pooled handle, for the reason the header gives; and the
 * rebuild joins a NEW tenant-bound transaction, exactly as the port's own implementation does.
 *
 * @returns The statements the rebuild issued, and the rows its fold stated.
 */
async function rebuildCounting(): Promise<{ statements: number; rows: number }> {
  let statements = 0;
  const projection = await inTenantScope(harness, async (tx) => {
    const counted: DatabaseHandle = {
      execute: (statement) => { statements += 1; return tx.execute(statement as never); },
      transaction: (work) => tx.transaction(work),
    };
    return await rebuildWikiPageLinks(createEventStore(counted), counted, stackId);
  });
  return { statements, rows: projection.links.length + projection.nodeRows.length };
}

const MEASURED_CASE =
  "costs 5 statements and 399 rows to materialize the projection of a 200-page, 399-fact log";

it.skipIf(!reachable)(MEASURED_CASE, async () => {
  const root = rootOf();
  await stageMeasuredCorpus(root);
  const { statements, rows } = await rebuildCounting();
  expect(
    statements,
    "one fold, two deletes, and one chunked insert per table: the measured price of the write side",
  ).toBe(REBUILD_STATEMENTS);
  expect(
    rows,
    "and it states exactly the 199 edges and 200 nodes the log holds",
  ).toBe(FACT_COUNT);
});
