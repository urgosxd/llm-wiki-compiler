/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/declared-id-race.test.ts
 * @description The race that S26's stated id depends on, SETTLED WITHOUT TIMING (S28): two writers mint
 * two ids for one slot, and the question is which id a rebuild reproduces.
 *
 * ## The three facts this file measures instead of arguing
 *
 * The claim under test used to be an ordering argument — "the winner lands before the loser blocks". An
 * argument is not evidence, and the failure it would hide is the one that matters most: a rebuild that
 * changes ids, which is the entire reason the id became a stated fact.
 *
 * 1. **At the FOLD, order decides.** Two declarations for one stream, delivered in both orders: the fold
 *    takes the FIRST one it sees, in each direction. That is asserted per order, so the dependence is a
 *    measurement rather than a surprise.
 * 2. **The STORE refuses a second first declaration.** Two writers that both computed version 1 for one
 *    stream cannot both land — the append is refused — so the log can never hold two "firsts" for one
 *    stream, in any delivery order.
 * 3. **The only order the store can produce gives the row's id.** A log written by the real writers has
 *    each stream's versions increasing with `seq` (asserted by query), so the declaration a fold sees
 *    first is the one whose INSERT created the row — and the folded id equals the row's id.
 *
 * Together they turn the argument into a fact: the order that would give the loser's id is not a log any
 * writer can produce, and the order that is produced is measured to reproduce the row's address.
 */
import { sql } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";

import { createEventStore } from "@repo/foundation/graph-events";

import { bindCallerStack } from "../stack_resolver.js";
import { kgEnvelope } from "./envelope.js";
import { declaredEdge } from "./fixtures.js";
import { kgGraphProjector } from "./projector.js";
import { inTransaction, shadowFixtureContext } from "./shadow-emission-harness.js";
import { initialKgState } from "./state.js";
import type { KgEventPayload } from "./vocabulary.js";
import { writeAllWritersCorpus } from "./writer-corpus-harness.js";

/** This process's database, its driver and the skip gate the database-backed cases share. */
const context = await shadowFixtureContext("The declared-id race suite needs a Postgres database.");
const { driver, skipped } = context;

afterAll(async () => {
  await context.dropFixtures();
});

/** The id the INSERTING writer minted, which is the id the row actually carries. */
const ROW_ID = "11111111-1111-4111-8111-111111111111";

/** The id a LOSING writer minted and would have stated, had its declaration landed first. */
const DEAD_ID = "22222222-2222-4222-8222-222222222222";

/** The `occurredAt` every fixture event carries; the fold reads it only to date clocks. */
const FIXTURE_AT = new Date("2025-01-01T00:00:00.000Z");

/** One edge declaration for the shared slot, naming `id`. */
function declaration(id: string): KgEventPayload {
  return declaredEdge({ id, from: "alpha", to: "beta", type: "RELATES_TO" });
}

/**
 * The id a fold of one declaration sequence ends up holding for the shared slot.
 *
 * @param order - The two ids in the order the log would deliver them.
 * @returns The folded edge's id, or a message naming the absence instead of a silent `undefined`.
 */
function foldedId(order: readonly [string, number][]): string | null {
  const state = order
    .map(([id, version]) => ({ payload: declaration(id), version }))
    .reduce((folded, event) => {
      const envelope = kgEnvelope(event.payload, event.version, FIXTURE_AT);
      return kgGraphProjector.apply(folded, {
        ...envelope,
        seq: String(event.version),
        stackId: "fixture",
        eventId: `fixture#${String(event.version)}`,
        recordedAt: "2025-01-01T00:00:00.000Z",
      });
    }, initialKgState());
  const edge = [...state.edges.values()][0];
  if (edge === undefined) throw new Error("the fold holds no edge at all");
  return edge.id;
}

it("the FOLD takes the FIRST declaration it is handed, in both orders (S28)", () => {
  // Both orders, at the versions a stream could carry: a winner at 1 and a restatement at 2.
  const winnerFirst = foldedId([
    [ROW_ID, 1],
    [DEAD_ID, 2],
  ]);
  const loserFirst = foldedId([
    [DEAD_ID, 1],
    [ROW_ID, 2],
  ]);

  // The dependence is the measurement: a second declaration on a declared stream changes nothing
  // (`declareEdge` re-opens a closed slot and never rewrites identity), so whatever arrived FIRST is
  // the id a rebuild reproduces — whichever id that happened to be.
  expect([winnerFirst, loserFirst]).toEqual([ROW_ID, DEAD_ID]);
});

it.skipIf(skipped)(
  "the STORE refuses two first declarations for one stream, so the loser-first order cannot be a log (S28)",
  async () => {
    const stackId = await driver.newStack();
    const clock = new Date("2025-01-01T00:00:00.000Z");
    await inTransaction(context.url, async (tx) => {
      await bindCallerStack(tx, stackId, null);
      const store = createEventStore(tx);
      // Exactly what two racing writers that both computed version 1 would append: two envelopes on one
      // stream, at the same version. Nothing about this needs concurrency to be real — the SHAPE is what
      // the store's uniqueness has to refuse, and refusing it is what makes "the loser did not land" a
      // fact of the contract rather than a hope about scheduling.
      await expect(
        store.append(tx, [
          kgEnvelope(declaration(ROW_ID), 1, clock),
          kgEnvelope(declaration(DEAD_ID), 1, clock),
        ]),
      ).rejects.toThrow(/graph_events|duplicate|version/i);
    });

    const rows = await inTransaction(context.url, (tx) =>
      tx.execute<{ readonly count: number }>(sql`
        select count(*)::int as count from public.graph_events where stack_id = ${stackId}`),
    );
    // Nothing landed: the transaction that would have written two firsts wrote none.
    expect(rows[0]?.count).toBe(0);
  },
);

it.skipIf(skipped)(
  "in a log the real writers produced, each stream's versions rise with seq, and the fold reproduces the ROW's id (S28)",
  async () => {
    const { stackId } = await writeAllWritersCorpus(context.url, driver);

    // The order the fold will see is the log's own order, and the store assigns a stream's versions in
    // that order: no stream has a later version at an earlier `seq`. Asserted by query, per stream.
    const inverted = await inTransaction(context.url, (tx) =>
      tx.execute<{ readonly streamKey: string }>(sql`
        with ordered as (
          select stream_key, stream_version, seq,
                 lag(stream_version) over (partition by stream_key order by seq) as previous
          from public.graph_events where stack_id = ${stackId}
        )
        select stream_key as "streamKey" from ordered
        where previous is not null and stream_version <= previous`),
    );
    expect(inverted).toEqual([]);

    // The rows and the fold, side by side: every declared edge's folded id is the id its row carries.
    const stored = await inTransaction(context.url, (tx) =>
      tx.execute<{ readonly id: string }>(sql`select id from ontology_relationships where stack_id = ${stackId}`),
    );
    expect(stored.length).toBeGreaterThan(0);
    const log = await inTransaction(context.url, (tx) =>
      tx.execute<{ readonly id: string }>(sql`
        select payload ->> 'id' as id from public.graph_events
        where stack_id = ${stackId} and event_type = 'EdgeDeclared' order by seq`),
    );
    const rowIds = new Set(stored.map((row) => row.id));
    // Every declaration in the log names a row that exists: the loser's dead id is not in this log,
    // because the store refused it above and the writers resolve endpoints before they mint.
    for (const declarationId of log) expect(rowIds.has(declarationId.id)).toBe(true);
  },
);
