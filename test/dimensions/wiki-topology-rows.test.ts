/**
 * @file test/dimensions/wiki-topology-rows.test.ts
 * @description T2 of `odd/tasks/wiki-topology-flip.md` (S3, S5): the row store that reads the wiki
 * topology projection — `wiki.page_links` (live rows) and `wiki.page_nodes` (live rows) — as VALUES,
 * under the surface declaration T1 published.
 *
 * ## What each case discriminates, in the declaration's own terms
 *
 * Surface A is `wiki.page_links`, key `(stack_id, from_page_id, to_page_id)`, compared column
 * `valid_to is null`; Surface B is `wiki.page_nodes`, key `(stack_id, page_id)`, compared column
 * `retired_at is null`. The VALUE of `valid_from` / `retired_at` is excluded on purpose — a timestamp
 * is not content, and a read that returned one would make every consumer's comparison depend on the
 * wall clock (S9). So:
 *
 *  - a live edge row comes back, and a withdrawn row (`valid_to` set) does not;
 *  - a live node comes back, and a retired one (`retired_at` set) does not;
 *  - another Stack's rows never appear, on EITHER surface — asserted as full equality of the value,
 *    so a leak has nowhere to hide behind a subset matcher;
 *  - ids come back in the projection's own spelling (`concepts/<slug>`), never a bare slug: no
 *    normalizer is minted, because the projection already writes that spelling;
 *  - a Stack holding nothing answers two empty sets and does not throw — an empty topology is a
 *    state, not a failure;
 *  - two reads of the same rows answer the same SEQUENCE, so a later diff of two projections cannot
 *    be perturbed by row order.
 *
 * There is no "include expired" case, and that is deliberate: no such option exists to test. An
 * option that could widen the read back to dead rows is the flag S2 bans.
 *
 * ## The rows are WRITTEN here rather than projected
 *
 * The projector's own write path is `topology-projection.ts` and is pinned by its own suites; what
 * this file has to prove is what a READER sees. So each case inserts the row shape the projector
 * materialises (`insertEdge` / `insertNode` below), which also makes the "another Stack" and "empty
 * Stack" cases expressible at all — a fold cannot be asked for nothing.
 *
 * ## Avoidance of the clock
 *
 * Both validity marks are FIXED instants far in the past, never `now()`: no assertion here depends on
 * when the suite runs, and the read is asserted not to return either mark.
 */
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";

import { withStack } from "../fixtures/stack-harness.js";
import type { KgPostgresHarness } from "../fixtures/kg-postgres.js";
import { readWikiTopologyRows } from "../../packages/wiki/src/dimensions/wiki/topology-rows.js";

/** The instants a bounded row is written with. Fixed, so nothing here depends on the clock. */
const EARLY = "2026-01-01T00:00:00.000Z";
const LATE = "2026-02-01T00:00:00.000Z";

/** One `wiki.page_links` row, as the projector writes it. */
async function insertEdge(
  harness: KgPostgresHarness,
  fromPageId: string,
  toPageId: string,
  validTo: string | null,
): Promise<void> {
  await harness.db.execute(sql`
    insert into wiki.page_links (stack_id, from_page_id, to_page_id, valid_from, valid_to)
    values (${harness.stackId}::uuid, ${fromPageId}, ${toPageId},
            ${EARLY}::timestamptz, ${validTo}::timestamptz)
  `);
}

/** One `wiki.page_nodes` row, as the projector writes it. */
async function insertNode(
  harness: KgPostgresHarness,
  pageId: string,
  retiredAt: string | null,
): Promise<void> {
  await harness.db.execute(sql`
    insert into wiki.page_nodes (stack_id, page_id, declared_at, retired_at)
    values (${harness.stackId}::uuid, ${pageId}, ${EARLY}::timestamptz, ${retiredAt}::timestamptz)
  `);
}

it("returns a live edge and omits a withdrawn one", async () => {
  await withStack("topology-rows-edges", async (harness) => {
    await insertEdge(harness, "concepts/alpha", "concepts/beta", null);
    await insertEdge(harness, "concepts/alpha", "concepts/gamma", LATE);
    const rows = await readWikiTopologyRows(harness.db, harness.stackId);
    expect(rows.edges).toEqual([{ fromPageId: "concepts/alpha", toPageId: "concepts/beta" }]);
  });
}, 60_000);

it("returns a live node and omits a retired one", async () => {
  await withStack("topology-rows-nodes", async (harness) => {
    await insertNode(harness, "concepts/alpha", null);
    await insertNode(harness, "concepts/retired", LATE);
    const rows = await readWikiTopologyRows(harness.db, harness.stackId);
    expect(rows.pageIds).toEqual(["concepts/alpha"]);
  });
}, 60_000);

it("never returns another Stack's rows, on either surface", async () => {
  await withStack("topology-rows-tenant", async (mine) => {
    await withStack("topology-rows-tenant-other", async (other) => {
      await insertEdge(other, "concepts/theirs", "concepts/their-target", null);
      await insertNode(other, "concepts/theirs", null);
      await insertEdge(mine, "concepts/mine", "concepts/my-target", null);
      await insertNode(mine, "concepts/mine", null);
      // Full equality rather than a subset check: the reader's whole answer is the one Stack's rows.
      expect(await readWikiTopologyRows(mine.db, mine.stackId)).toEqual({
        edges: [{ fromPageId: "concepts/mine", toPageId: "concepts/my-target" }],
        pageIds: ["concepts/mine"],
      });
    });
  });
}, 60_000);

it("returns ids in the projection's spelling rather than a bare slug", async () => {
  await withStack("topology-rows-spelling", async (harness) => {
    await insertEdge(harness, "concepts/alpha", "concepts/beta", null);
    await insertNode(harness, "concepts/beta", null);
    const rows = await readWikiTopologyRows(harness.db, harness.stackId);
    expect(rows.edges).toEqual([{ fromPageId: "concepts/alpha", toPageId: "concepts/beta" }]);
    expect(rows.pageIds).toEqual(["concepts/beta"]);
    // The bare slug is what a normalizer would have produced; it must appear nowhere.
    expect(JSON.stringify(rows)).not.toContain('"alpha"');
  });
}, 60_000);

it("answers two empty sets for a Stack that holds nothing, and does not throw", async () => {
  await withStack("topology-rows-empty", async (harness) => {
    await expect(readWikiTopologyRows(harness.db, harness.stackId)).resolves.toEqual({
      edges: [],
      pageIds: [],
    });
  });
}, 60_000);

it("answers the same sequence on two reads of the same rows", async () => {
  await withStack("topology-rows-order", async (harness) => {
    // Inserted out of key order, so a reader that returned rows as the planner handed them over would
    // be free to answer differently on the second call.
    await insertEdge(harness, "concepts/zulu", "concepts/alpha", null);
    await insertEdge(harness, "concepts/alpha", "concepts/zulu", null);
    await insertEdge(harness, "concepts/alpha", "concepts/beta", null);
    await insertNode(harness, "concepts/zulu", null);
    await insertNode(harness, "concepts/alpha", null);
    const first = await readWikiTopologyRows(harness.db, harness.stackId);
    const second = await readWikiTopologyRows(harness.db, harness.stackId);
    expect(second).toEqual(first);
    expect(first.edges).toEqual([
      { fromPageId: "concepts/alpha", toPageId: "concepts/beta" },
      { fromPageId: "concepts/alpha", toPageId: "concepts/zulu" },
      { fromPageId: "concepts/zulu", toPageId: "concepts/alpha" },
    ]);
    expect(first.pageIds).toEqual(["concepts/alpha", "concepts/zulu"]);
  });
}, 60_000);

it("carries no timestamp: the payload is exactly the key columns", async () => {
  await withStack("topology-rows-keys", async (harness) => {
    await insertEdge(harness, "concepts/alpha", "concepts/beta", null);
    await insertNode(harness, "concepts/alpha", null);
    const rows = await readWikiTopologyRows(harness.db, harness.stackId);
    // S5: valid_from/declared_at/valid_to/retired_at are excluded; a returned mark is a defect.
    expect(Object.keys(rows).sort()).toEqual(["edges", "pageIds"]);
    expect(Object.keys(rows.edges[0]!).sort()).toEqual(["fromPageId", "toPageId"]);
    expect(JSON.stringify(rows)).not.toMatch(/(valid_to|valid_from|retired_at|declared_at|20\d\d-)/);
  });
}, 60_000);

it("does not narrow to isWikiPageId: a non-page id row still comes back", async () => {
  await withStack("topology-rows-nonarrow", async (harness) => {
    await insertEdge(harness, "notes/misc", "concepts/beta", null);
    // S7/T6: narrowing a reader to P_stack would delete rows the surface declares compared.
    expect((await readWikiTopologyRows(harness.db, harness.stackId)).edges).toEqual([
      { fromPageId: "notes/misc", toPageId: "concepts/beta" },
    ]);
  });
}, 60_000);

it("has no include-expired switch: a third argument cannot widen the read", async () => {
  await withStack("topology-rows-noflag", async (harness) => {
    await insertEdge(harness, "concepts/alpha", "concepts/beta", null);
    await insertEdge(harness, "concepts/alpha", "concepts/gamma", LATE);
    const widened = (readWikiTopologyRows as unknown as (
      db: KgPostgresHarness["db"], s: string, o: unknown,
    ) => Promise<unknown>)(harness.db, harness.stackId, { includeExpired: true });
    // S2: a read that can be widened back to dead rows is the banned flag.
    expect(await widened).toEqual({ edges: [{ fromPageId: "concepts/alpha", toPageId: "concepts/beta" }], pageIds: [] });
  });
}, 60_000);
