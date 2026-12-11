/**
 * @file The per-case rig the row-backed topology suites share: one Stack emptied per case, one
 * scratch project root removed after it, the tenant-bound batch scope the production seams build,
 * and the two reads every case makes of what was stored.
 *
 * ## Why a fixture and not a copy per suite
 *
 * Four suites state a page through the REAL writer and then ask two questions of it: what bytes do
 * the rows hold, and what facts did the log gain. Restating that rig per suite is duplication the
 * gate charges for, and — worse — it lets one suite's `inScope` drift from another's, which is the
 * shape that silently disables a row-level policy in exactly one file. The pattern is the one
 * `stack-tables.ts` already established for the teardown.
 *
 * ## What is deliberately NOT here
 *
 * The cases' ASSERTIONS. A shared `expectLogAgreesWithBody` would have to know which claims a case
 * is making, and the whole point of this feature's tests is that each claim is stated as its own
 * assertion so a merged equality cannot hide which one broke.
 */
import { mkdir, mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";

import { createKgPostgresHarness } from "./kg-postgres.js";
import { clearStackTables, teardownCase } from "./stack-tables.js";
import { asAppRole, sqlStateOf } from "../dimensions/kg-runtime-app-role.js";
import { withPageBatchTransaction } from "../../packages/wiki/src/dimensions/wiki/page-batch-transaction.js";
import { upsertStoredPage } from "../../packages/wiki/src/dimensions/wiki/page-store.js";
import { extractWikilinkSlugs } from "../../packages/wiki/src/wiki/collect.js";
import type { Page } from "../../packages/wiki/src/pages/list.js";

/** The harness these helpers run against, as `createKgPostgresHarness` builds it. */
export type WikiCaseHarness = Awaited<ReturnType<typeof createKgPostgresHarness>>;

/** One page as a case stages it: identity, prose, and whether the identity is retired. */
export interface StagedPage {
  /** Bare slug. */
  readonly slug: string;
  /** The page's title. */
  readonly title: string;
  /** Markdown body, frontmatter excluded. */
  readonly body: string;
  /** Whether the identity is retired, which is how this wiki ends one (D3). */
  readonly orphaned?: boolean;
}

/**
 * Register the per-case lifecycle, and hand the case the root it runs against.
 *
 * The root is OUTSIDE the worktree (`mkdtemp` in the system temp directory), and it is removed by
 * {@link teardownCase} whatever the case did, so a failing assertion leaves nothing behind.
 *
 * @param harness - The database harness the suite created.
 * @param prefix - The scratch directory's prefix, so a stray root names its suite.
 * @returns A getter for the current case's root.
 */
export function useWikiCase(harness: WikiCaseHarness, prefix: string): () => string {
  let root = "";
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), prefix));
    await mkdir(path.join(root, "wiki", "concepts"), { recursive: true });
    if (harness.reachable) await clearStackTables(harness.db as unknown as DatabaseHandle, harness.stackId);
  });
  afterEach(async () => {
    await teardownCase(root);
  });
  afterAll(async () => {
    await harness.cleanup();
  });
  return () => root;
}

/**
 * Run one unit inside the page batch scope, as the production seam builds it.
 *
 * The role is dropped to the application role and the tenant is bound in the SAME transaction,
 * which is the shape `wiki.page_links`' policy and `public.graph_events`' insert policy both
 * require: the harness connects as a superuser, under which every policy is inert.
 *
 * @param harness - The database harness the suite created.
 * @param work - The unit of work, given the tenant-bound handle.
 * @returns Whatever the unit returned, after the commit.
 */
export async function inTenantScope<T>(
  harness: WikiCaseHarness,
  work: (tx: DatabaseHandle) => Promise<T>,
): Promise<T> {
  return await asAppRole(harness as never, async (tx) => {
    await tx.execute(sql`select set_config('app.stack_id', ${harness.stackId}, true)`);
    const handle = tx as unknown as DatabaseHandle;
    return await withPageBatchTransaction(handle, () => work(handle));
  });
}

/** What a statement that had to be REFUSED reported, as the case that reads it names the verdict. */
export interface RefusalOutcome {
  /** The SQLSTATE the failure carried, or `undefined` when the statement was let through. */
  readonly sqlState: string | undefined;
  /** The verdict a case's own message spells, so an ACCEPTED write can never be a silence. */
  readonly verdict: "ACCEPTED" | "refused";
}

/**
 * Run one statement that must be REFUSED, and report what refused it.
 *
 * The failure is the observation, and its SQLSTATE is what separates one kind of refusal from another:
 * drizzle wraps the driver failure, so the outer message cannot tell a check violation (`23514`) from a
 * policy refusal (`42501`). Both halves are captured together because a case needs both in ONE sentence —
 * the code it asserts, and the word ACCEPTED for the run where nothing was refused at all — and deriving
 * them at each call site is the copy this helper exists to remove.
 *
 * It asserts NOTHING: which claim a case makes stays in the case, as everywhere else in this rig.
 *
 * @param refuse - The statement, as a thunk, so the refusal is caught rather than thrown at the caller.
 * @returns The SQLSTATE, and the verdict the caller states in its message.
 */
export async function captureRefusal(refuse: () => PromiseLike<unknown>): Promise<RefusalOutcome> {
  const failure = await refuse().then(() => undefined, (error: unknown) => error);
  return { sqlState: sqlStateOf(failure), verdict: failure === undefined ? "ACCEPTED" : "refused" };
}

/**
 * Store one page through the REAL writer, so its body and `links` are the compiler's own artefact.
 *
 * @param harness - The database harness the suite created.
 * @param page - The page to store.
 */
export async function stageStoredPage(harness: WikiCaseHarness, page: StagedPage): Promise<void> {
  const row: Page = {
    slug: page.slug, pageDirectory: "concepts", title: page.title, summary: "Staged.", tags: [],
    links: extractWikilinkSlugs(page.body), body: page.body, orphaned: page.orphaned === true, archived: false,
  };
  await upsertStoredPage(harness.db as never, harness.stackId, row);
}

/**
 * The page the writer stored: the bytes a reader sees, and the artefact derived from them.
 *
 * @param harness - The database harness the suite created.
 * @param slug - The page to read.
 * @returns Its stored body and rendered link list.
 */
export async function storedRowOf(
  harness: WikiCaseHarness,
  slug: string,
): Promise<{ readonly body: string; readonly links: readonly string[] }> {
  const rows = (await harness.db.execute(sql`
    select body, links from wiki.pages where stack_id = ${harness.stackId}::uuid and slug = ${slug}
  `)) as unknown as readonly { readonly body: string; readonly links: readonly string[] }[];
  const found = rows[0];
  if (found === undefined) throw new Error(`no page ${slug} was stored`);
  return found;
}

/**
 * Every EDGE fact the Stack's log holds, as `[eventType, from -> to, backfilled]`, oldest first.
 *
 * The `genesis` flag is what tells a fact BACKFILLED from the tables apart from one a run OBSERVED,
 * so both suites that read this need it carried rather than folded away.
 *
 * @param harness - The database harness the suite created.
 * @returns One tuple per fact, in registration order.
 */
export async function edgeFactsOfStack(
  harness: WikiCaseHarness,
): Promise<readonly (readonly [string, string, boolean])[]> {
  const rows = (await harness.db.execute(sql`
    select event_type as "eventType", payload->>'fromPageId' as "fromPageId",
           payload->>'toPageId' as "toPageId",
           coalesce((metadata->>'genesis')::boolean, false) as "genesis"
    from public.graph_events
    where stack_id = ${harness.stackId}::uuid and graph_kind = 'wiki' and stream_kind = 'edge'
    order by seq
  `)) as unknown as readonly { readonly eventType: string; readonly fromPageId: string; readonly toPageId: string; readonly genesis: boolean }[];
  return rows.map((row) => [row.eventType, `${row.fromPageId} -> ${row.toPageId}`, row.genesis] as const);
}
