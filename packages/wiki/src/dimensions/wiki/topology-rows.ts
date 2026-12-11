/**
 * @file src/dimensions/wiki/topology-rows.ts
 * @description The wiki topology PROJECTION, read back as values: the live edges of
 * `wiki.page_links` and the live page ids of `wiki.page_nodes`, for one Stack.
 *
 * ## This is the first production READER of those two tables
 *
 * Both tables exist and both are written today, and until this module nothing in production read
 * them: `wiki.page_nodes` / `wiki.page_links` are materialised by
 * `src/dimensions/wiki/topology-projection.ts` (`projectWikiTopology`, `rebuildWikiPageLinks`), and
 * their only other readers were the reconciliation and vigencia suites. So this module has an
 * ANALOGY rather than an ancestor -- `src/dimensions/wiki/curated-links-row-store.ts`, whose tenant
 * binding, row mapping and header convention it copies -- and it is the read half of S3: the log is
 * the write model, these two tables are the derived state, and this is how a consumer outside the
 * projector reaches that derived state without issuing SQL of its own.
 *
 * ## What it returns, and what it deliberately does not
 *
 * VALUES, never a port handle: two read-only collections and nothing a caller could query, write or
 * bind with. A handle handed to the viewer graph would move the tenant decision out of this layer and
 * make "which Stack am I reading" a caller's problem.
 *
 * NO TIMESTAMP IS EVER RETURNED AS CONTENT. The compared surface S5 declares for these tables is row
 * PRESENCE plus the live-row predicate -- `valid_to is null` on `wiki.page_links`, `retired_at is
 * null` on `wiki.page_nodes` -- and it excludes the VALUES of `valid_from` / `declared_at` /
 * `valid_to` / `retired_at` on purpose: a timestamp is not content, and a value that carried one
 * would let every consumer's comparison depend on the wall clock. The row interfaces below carry the
 * keys and the compared columns only, so a caller cannot accumulate a timestamp it was never given.
 *
 * ## Live rows only, with no way to ask for the dead ones
 *
 * An expired edge and a retired node are HISTORY -- the log's business, not this read's -- so the
 * predicate is in the statement rather than in an option. There is deliberately NO "include expired"
 * parameter, flag, environment variable or configuration: a read that can be widened back to dead
 * rows is the flag S2 exists to forbid, and the wrong shape is made unrepresentable here instead of
 * validated against.
 *
 * ## Ids are already the projection's own spelling, so nothing is normalized
 *
 * `from_page_id`, `to_page_id` and `page_id` hold `concepts/<slug>`
 * (`migration_wiki_page_links.sql`, `migration_wiki_page_nodes.sql`), the same spelling
 * `wiki.curated_links` carries. This module HANDS THEM BACK UNCHANGED: no slug minting, no directory
 * stripping, no re-qualifying. A normalizer here would be a second spelling of one fact, and the
 * first consumer to compare this value against a projected one would have to undo it.
 *
 * ## Tenancy: the policy governs the app role, and the PREDICATE carries the read
 *
 * Both tables have row level security enabled AND forced with a `tenant_isolation` policy, so for the
 * application role a statement that forgot the bind would see no rows rather than another Stack's.
 * That is a statement about the POLICY, and this module's suite cannot demonstrate it: the test
 * harness connects with a role that BYPASSES row level security, under which the policy is inert. The
 * prohibition is therefore LOAD-BEARING in the harness, not decorative -- with `where stack_id` removed
 * but the bind kept, a bypassing connection returns another Stack's edge, which is exactly what
 * `test/dimensions/wiki-topology-rows.test.ts`'s tenant case pins as absent. The predicate is stated
 * in the statement for that reason, and `withTenant` is what makes one read address one Stack. Both
 * surfaces are read in ONE bound transaction, so the two halves of the value below are the topology
 * of the same instant rather than of two instants that merely looked close.
 *
 * ## The ordering is a function of the set
 *
 * Edges come back by `(from_page_id, to_page_id)` and page ids by `page_id`, applied by SQL so the
 * read agrees with the tables' own keys. Two reads of the same rows therefore answer the same
 * SEQUENCE, which is what lets a later diff of two projections be a comparison of content instead of
 * a comparison that first has to sort whatever the planner produced.
 */

import { sql } from "drizzle-orm";
import type { DatabaseHandle } from "@repo/foundation";
import { withTenant } from "./page-store.js";

/** One live directed edge of one Stack's wiki topology, as the projection stores it. */
export interface WikiTopologyEdge {
  /** The linking page's qualified id, `concepts/<slug>`. */
  readonly fromPageId: string;
  /** The linked page's qualified id, `concepts/<slug>`. */
  readonly toPageId: string;
}

/**
 * One Stack's live wiki topology: the two halves of the projection, as a value.
 *
 * Both collections are already ordered (see the header) and both are read-only from a caller's
 * point of view; there is nothing here to pass back in.
 */
export interface WikiTopologyRows {
  /** Every currently valid edge, `valid_to is null`, ordered by `(fromPageId, toPageId)`. */
  readonly edges: readonly WikiTopologyEdge[];
  /** Every page that is currently a node, `retired_at is null`, ordered by `pageId`. */
  readonly pageIds: readonly string[];
}

/** One `wiki.page_links` row, as Postgres returns it: the key columns, and no validity mark. */
interface PageLinkRow extends Record<string, unknown> {
  readonly from_page_id: string;
  readonly to_page_id: string;
}

/** One `wiki.page_nodes` row, as Postgres returns it: the key column, and no validity mark. */
interface PageNodeRow extends Record<string, unknown> {
  readonly page_id: string;
}

/**
 * Every currently valid edge of one Stack.
 *
 * `valid_to is null` is the whole of "currently valid": a withdrawal records the instant in that
 * column and keeps the row (so a replay and this table cannot disagree), which is why the predicate
 * belongs in the statement rather than in a caller's filter. The selected columns are the copy's key
 * and nothing else -- see the header on why the marks are not read.
 *
 * @param tx - Handle bound to one Stack.
 * @param stackId - The Stack whose edges to read.
 * @returns The live edges, ordered, empty when the Stack has none.
 */
async function readEdges(tx: DatabaseHandle, stackId: string): Promise<WikiTopologyEdge[]> {
  const rows = await tx.execute<PageLinkRow>(sql`
    select from_page_id, to_page_id
    from wiki.page_links
    where stack_id = ${stackId}
      and valid_to is null
    order by from_page_id asc, to_page_id asc
  `);
  return rows.map((row) => ({ fromPageId: row.from_page_id, toPageId: row.to_page_id }));
}

/**
 * Every page id that is currently a node of one Stack.
 *
 * Same rule as {@link readEdges}, on the node half: `retired_at is null` means "currently a node",
 * a retirement marks the row instead of deleting it, and a node re-declared afterwards clears the
 * mark. `declared_at` is selected by nothing, because a node's instants are the log's.
 *
 * @param tx - Handle bound to one Stack.
 * @param stackId - The Stack whose nodes to read.
 * @returns The live page ids, ordered, empty when the Stack has none.
 */
async function readPageIds(tx: DatabaseHandle, stackId: string): Promise<string[]> {
  const rows = await tx.execute<PageNodeRow>(sql`
    select page_id
    from wiki.page_nodes
    where stack_id = ${stackId}
      and retired_at is null
    order by page_id asc
  `);
  return rows.map((row) => row.page_id);
}

/**
 * Read one Stack's live wiki topology as values.
 *
 * ONE entry point for BOTH tables, for the reason `rebuildWikiPageLinks` gives for its own name:
 * `wiki.page_nodes` and `wiki.page_links` are two halves of ONE projection folded from ONE log, so a
 * second function would be two ways to read the same state and a caller could read half of it without
 * noticing. A Stack that holds nothing -- one whose log has never stated a wiki fact, or a Stack that
 * simply has no pages yet -- answers two empty collections; an empty topology is a state, not a
 * failure, and this never throws for it.
 *
 * @param db - The database handle.
 * @param stackId - The Stack whose topology to read.
 * @returns The live edges and live page ids of that Stack.
 */
export async function readWikiTopologyRows(
  db: DatabaseHandle,
  stackId: string,
): Promise<WikiTopologyRows> {
  return await withTenant(db, stackId, async (tx) => {
    const edges = await readEdges(tx, stackId);
    const pageIds = await readPageIds(tx, stackId);
    return { edges, pageIds };
  });
}
