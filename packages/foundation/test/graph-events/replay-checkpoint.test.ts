/**
 * @file packages/foundation/test/graph-events/replay-checkpoint.test.ts
 * @description The checkpointed projection wrapper, observed the only way a checkpoint may be: from
 * outside, through what a second run folds and what a rolled-back transaction left behind.
 *
 * ## Why the wrapper is proven twice, and neither proof through internals
 *
 * A checkpoint exists to make a rebuild resumable (spec S8), so three facts are asserted and each
 * one is an observation rather than an inspection:
 *
 * 1. **Resumption.** A second run folds only what was registered after the checkpoint, and its own
 *    `last_seq` moves to the last `seq` it folded. A checkpoint that never moved would re-fold
 *    everything -- visible as a duplicate row in a projection that appends, and as a `consumed`
 *    count that never drops.
 * 2. **Same transaction as the projection's own writes.** The projection's rows and the checkpoint
 *    row are written on the caller's `tx`, so a rollback leaves NEITHER. That is asserted with a
 *    transaction that deliberately throws after the replay: the projection's rows are then absent
 *    from the table and the checkpoint row does not exist at all. A checkpoint written in its own
 *    transaction would survive that rollback and report a projection that was never built.
 * 3. **Keying, not counting.** A rebuild whose checkpoint is reset re-reads the whole log, and the
 *    projection's rows are unchanged -- because the fold keys on the stream identity. A fold that
 *    appended per event would double the row count here, which is the corruption a checkpoint is
 *    supposed to be able to repair and must not cause.
 *
 * The probe table is created by this suite in the throwaway container: the store owns no projection
 * table, and a suite that borrowed a real dimension's table would be asserting on a shape some
 * other change owns.
 */
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";

import {
  createEventStore,
  replayFromCheckpoint,
  type CheckpointedProjection,
  type CheckpointedReplayOutcome,
  type EventStore,
} from "@repo/foundation/graph-events";
import type { DatabaseHandle } from "@repo/foundation";
import {
  CORPUS_COMMITTED,
  CORPUS_GRAPH_KIND,
  CORPUS_STREAMS,
  corpusProjector,
  seedEventCorpus,
  type CorpusState,
  type SeededCorpus,
} from "./event-corpus.js";
import {
  graphEvent,
  inStackTransaction,
  startEventStoreHarness,
  type EventStoreHarness,
} from "./event-store-harness.js";

/** The table this suite writes its projection into. Created and dropped with the container. */
const PROBE_TABLE = "public.replay_projection_probe";

/** The projection name the throwing transaction uses, so its absence is unmistakable. */
const ROLLED_BACK_PROJECTION = "corpus-positions-rolled-back";

/** The harness this suite owns, the store over it, and the seeded corpus. */
let harness: EventStoreHarness;
let store: EventStore;
let seeded: SeededCorpus;

beforeAll(async () => {
  harness = await startEventStoreHarness();
  store = createEventStore(harness.db);
  seeded = await seedEventCorpus(store, harness);
  await harness.db.execute(sql.raw(`create table ${PROBE_TABLE} (
    stack_id uuid not null,
    projection_name text not null,
    stream_key text not null,
    event_type text not null,
    primary key (stack_id, projection_name, stream_key))`));
}, 180_000);

afterAll(async () => {
  await harness.stop();
}, 60_000);

/**
 * The probe table's rows for one projection, keyed by stream, ordered so a comparison is stable.
 *
 * @param stackId - The Stack the rows belong to.
 * @param projectionName - The projection whose rows are wanted.
 * @returns `stream_key`/`event_type` pairs, alphabetically by stream key.
 */
async function probeRows(
  stackId: string,
  projectionName: string,
): Promise<readonly { stream_key: string; event_type: string }[]> {
  return harness.db.execute(sql`
    select stream_key, event_type from ${sql.raw(PROBE_TABLE)}
    where stack_id = ${stackId} and projection_name = ${projectionName}
    order by stream_key`);
}

/**
 * The checkpoint row a projection holds, or `null` when it has none.
 *
 * @param stackId - The Stack the row belongs to.
 * @param projectionName - The projection whose checkpoint is wanted.
 * @returns The `last_seq` as the driver's text, or `null`.
 */
async function checkpointOf(stackId: string, projectionName: string): Promise<string | null> {
  const rows = await harness.db.execute<{ last_seq: string }>(sql`
    select last_seq::text as last_seq from public.projection_checkpoints
    where stack_id = ${stackId} and projection_name = ${projectionName}`);
  return rows[0]?.last_seq ?? null;
}

/**
 * A checkpointed projection whose persisted state is its per-stream last event type.
 *
 * @param projectionName - The name the checkpoint row is keyed on.
 * @param stackId - The Stack the probe rows are written under.
 * @returns The wrapper {@link replayFromCheckpoint} takes.
 */
function probeProjection(
  projectionName: string,
  stackId: string,
): CheckpointedProjection<CorpusState> {
  const projector = { ...corpusProjector(), name: projectionName };
  const persist = async (state: CorpusState, tx: DatabaseHandle): Promise<void> => {
    for (const [streamKey, eventType] of Object.entries(state.lastEventType)) {
      await tx.execute(sql`
        insert into ${sql.raw(PROBE_TABLE)} (stack_id, projection_name, stream_key, event_type)
        values (${stackId}, ${projectionName}, ${streamKey}, ${eventType})
        on conflict (stack_id, projection_name, stream_key)
        do update set event_type = excluded.event_type`);
    }
  };
  return { projector, persist };
}

/**
 * Replay one projection inside a transaction bound to the corpus Stack, and let it commit.
 *
 * The committed case is the one most of these tests are about, so it is the shape they share; the
 * rollback case below deliberately builds its own transaction instead.
 *
 * @param projection - The projection to fold.
 * @returns What the wrapper reported.
 */
function runProjection(
  projection: CheckpointedProjection<CorpusState>,
): Promise<CheckpointedReplayOutcome<CorpusState>> {
  return inStackTransaction(harness, seeded.stackId, (tx) =>
    replayFromCheckpoint(store, projection, {
      tx,
      stackId: seeded.stackId,
      graphKind: CORPUS_GRAPH_KIND,
    }),
  );
}

it("folds the whole log on a first run and moves the checkpoint to its last seq", async () => {
  const projection = probeProjection("corpus-positions-first", seeded.stackId);
  const outcome = await runProjection(projection);
  const lastSeq = seeded.committedSeqs[seeded.committedSeqs.length - 1] ?? "0";

  expect(outcome.resumedFrom).toBe("0");
  expect(outcome.consumed).toBe(CORPUS_COMMITTED.length);
  expect(outcome.checkpoint).toBe(lastSeq);
  expect(await checkpointOf(seeded.stackId, "corpus-positions-first")).toBe(lastSeq);
  expect(await probeRows(seeded.stackId, "corpus-positions-first")).toHaveLength(5);
});

it("resumes after the checkpoint, folding only the events registered since it", async () => {
  const name = "corpus-positions-resume";
  const projection = probeProjection(name, seeded.stackId);
  const first = await runProjection(projection);
  const stored = await inStackTransaction(harness, seeded.stackId, (tx) =>
    store.append(tx, [graphEvent(CORPUS_STREAMS.ada, 2, { eventType: "node.retyped" })]),
  );
  const second = await runProjection(projection);

  expect(second.resumedFrom).toBe(first.checkpoint);
  expect(second.consumed).toBe(1);
  expect(second.checkpoint).toBe(stored[0]?.seq);
  expect(second.state.lastEventType[CORPUS_STREAMS.ada]).toBe("node.retyped");
});

it("folds nothing on a second run over an unchanged log, and leaves the checkpoint alone", async () => {
  const name = "corpus-positions-idle";
  const projection = probeProjection(name, seeded.stackId);
  const run = () => runProjection(projection);
  const first = await run();
  const rowsBefore = await probeRows(seeded.stackId, name);
  const second = await run();

  expect(second.consumed).toBe(0);
  expect(second.checkpoint).toBe(first.checkpoint);
  expect(await checkpointOf(seeded.stackId, name)).toBe(first.checkpoint);
  expect(await probeRows(seeded.stackId, name)).toEqual(rowsBefore);
});

it("leaves neither the projection nor the checkpoint when the caller's transaction rolls back", async () => {
  const projection = probeProjection(ROLLED_BACK_PROJECTION, seeded.stackId);
  const before = await checkpointOf(seeded.stackId, ROLLED_BACK_PROJECTION);

  await inStackTransaction(harness, seeded.stackId, async (tx) => {
    await replayFromCheckpoint(store, projection, {
      tx,
      stackId: seeded.stackId,
      graphKind: CORPUS_GRAPH_KIND,
    });
    throw new Error("the projection's transaction rolls back, so neither write may survive it");
  }).catch((error: unknown) => {
    expect((error as Error).message).toContain("neither write may survive it");
  });

  expect(before).toBeNull();
  expect(await checkpointOf(seeded.stackId, ROLLED_BACK_PROJECTION)).toBeNull();
  expect(await probeRows(seeded.stackId, ROLLED_BACK_PROJECTION)).toEqual([]);
});

it("leaves the same rows when a rebuild re-reads the whole log from a reset checkpoint", async () => {
  const name = "corpus-positions-rebuild";
  const projection = probeProjection(name, seeded.stackId);
  const run = () => runProjection(projection);
  const first = await run();
  const built = await probeRows(seeded.stackId, name);
  const log = await store.readFrom<Record<string, unknown>>(seeded.stackId, CORPUS_GRAPH_KIND, "0");
  await harness.db.execute(sql`
    update public.projection_checkpoints set last_seq = 0
    where stack_id = ${seeded.stackId} and projection_name = ${name}`);
  const rebuilt = await run();

  expect(rebuilt.resumedFrom).toBe("0");
  expect(rebuilt.consumed).toBe(log.length);
  expect(rebuilt.checkpoint).toBe(first.checkpoint);
  expect(await probeRows(seeded.stackId, name)).toEqual(built);
});
