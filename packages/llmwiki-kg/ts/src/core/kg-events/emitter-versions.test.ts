/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/emitter-versions.test.ts
 * @description The one claim no other suite can make: a stream's versions CONTINUE ACROSS
 * transactions, because the emitter seeds them from `graph_events` on the caller's own `tx`.
 *
 * ## Why the parity suite cannot prove this
 *
 * `shadow-emission.test.ts` pins the versions inside a SINGLE ingestion, where the in-memory map is
 * what answers every version after the first. Delete the seed read entirely and that whole suite
 * stays green: within one transaction the map alone is sufficient. So the seed — the statement that
 * makes a stream continue across commits — had no observer until this file.
 *
 * The case that catches it is the second one. A stream committed at versions 1 and 2, then touched
 * by a NEW transaction: the emitter's map starts empty there, so only a read of the log on that
 * transaction can know the next version is 3. A map that seeded itself from `1` would state 1 again,
 * and the stream would either lose the append to `graph_events_graph_stream_version_key` or, one
 * step earlier, be refused by the store's own chain check — an append that looks like a lost race
 * between two writers when there is only one.
 *
 * ## Why the tuples are compared WHOLE
 *
 * Each expected row is `[eventType, streamKind, streamKey, streamVersion]`, never a version alone: a
 * wrong version on the right event type, or the right version on the wrong stream, is precisely the
 * class of defect this file exists to catch, and a partial comparison would let either pass on a
 * coincidental match.
 *
 * ## What this file is not
 *
 * It does not drive the write path: the consolidation suites own that mapping, and this file is about
 * the emitter's version arithmetic only. The transactions are built here rather than in the harness
 * because the harness's two conflicts are staged on purpose (`repeatVersionOne`, `raceOneStream`);
 * an ordinary commit-then-continue is three lines and reads better beside the case that needs it.
 */
import { afterAll, expect, it } from "vitest";

import { nodeStreamKey } from "@repo/foundation/graph-events";

import { createClient, createDatabase } from "../../db.js";
import type { Database } from "../../db.js";
import { withClient } from "../../testing/per-run-database.js";
import { suiteDatabase } from "../../testing/suite-database.js";
import { bindCallerStack } from "../stack_resolver.js";
import { createKgEmitter } from "./emitter.js";
import { nodeAttachment, nodeDeclaration } from "./emissions.js";
import { node, shadowDriver, traceOf } from "./shadow-emission-harness.js";
import type { KgEventPayload } from "./vocabulary.js";

/** This process's database, and the gate every case below shares. */
const probe = await suiteDatabase("The emitter version suite needs a Postgres database.");

/** The observer for this process's database, and the fixtures it owns. */
const driver = shadowDriver(probe.url);

/** `true` when there is no database to observe, which is a declared skip and never a pass. */
const skipped = probe.skipReason !== false;

afterAll(async () => {
  if (!skipped) await driver.dropFixtureStacks();
});

/** The two node streams these cases write. */
const ALPHA = nodeStreamKey("alpha");
const BETA = nodeStreamKey("beta");

/** The document these events name. `graph_events.payload` is jsonb, so it constrains nothing. */
const DOCUMENT = "document-under-test";

/** The node both streams declare. */
const ALPHA_NODE = node("Alpha");

/** The class one accepted write states, as its own event (the write path always states one). */
function classified(identityKey: string): KgEventPayload {
  return { eventType: "NodeTypeClassified", identityKey, type: "concept" };
}

/** A declaration for one identity, as `stateEntity` would build it. */
function declared(name: string, identityKey: string): KgEventPayload {
  return nodeDeclaration(node(name), identityKey, DOCUMENT);
}

/**
 * Run `work` inside one transaction bound to the Stack, the shape every production caller has.
 *
 * A client of its own per call, so two calls are two COMMITTED transactions — which is what the
 * seed case needs and what a single pooled handle cannot state.
 *
 * @param stackId - The Stack to bind.
 * @param work - The unit of work.
 * @returns Whatever `work` returned, after the commit.
 * @typeParam T - The unit of work's result.
 */
function inTransaction<T>(stackId: string, work: (tx: Database) => Promise<T>): Promise<T> {
  return withClient(probe.url, (client) =>
    createDatabase(client).transaction(async (tx) => {
      await bindCallerStack(tx, stackId, null);
      return await work(tx);
    }),
  );
}

it.skipIf(skipped)("gives two events on one stream the versions 1 and 2 in ONE transaction", async () => {
  const stackId = await driver.newStack();
  await inTransaction(stackId, async (tx) => {
    const emitter = createKgEmitter(tx, stackId);
    await emitter.emit(declared("Alpha", "alpha"));
    await emitter.emit(classified("alpha"));
  });

  expect(traceOf(await driver.eventsOf(stackId))).toEqual([
    ["NodeDeclared", "node", ALPHA, 1],
    ["NodeTypeClassified", "node", ALPHA, 2],
  ]);
});

it.skipIf(skipped)("continues a COMMITTED stream at 3 in a new transaction, from the log", async () => {
  const stackId = await driver.newStack();
  await inTransaction(stackId, async (tx) => {
    const emitter = createKgEmitter(tx, stackId);
    await emitter.emit(declared("Alpha", "alpha"));
    await emitter.emit(classified("alpha"));
  });

  // A NEW transaction and a NEW emitter: the map starts empty, so the next version can only come
  // from reading this stream's committed history on the caller's own transaction.
  await inTransaction(stackId, async (tx) => {
    await createKgEmitter(tx, stackId).emit(nodeAttachment("alpha", DOCUMENT));
  });

  expect(traceOf(await driver.eventsOf(stackId))).toEqual([
    ["NodeDeclared", "node", ALPHA, 1],
    ["NodeTypeClassified", "node", ALPHA, 2],
    ["DocumentAttached", "node", ALPHA, 3],
  ]);
});

it.skipIf(skipped)("seeds two streams in one transaction as [1,1,2,2]", async () => {
  const stackId = await driver.newStack();
  await inTransaction(stackId, async (tx) => {
    const emitter = createKgEmitter(tx, stackId);
    await emitter.emit(declared("Alpha", "alpha"));
    await emitter.emit(declared("Beta", "beta"));
    await emitter.emit(classified("alpha"));
    await emitter.emit(classified("beta"));
  });

  // One version per stream per step, in registration order: the map is keyed by stream, so the
  // second Beta event must not continue Alpha's count and vice versa.
  expect(traceOf(await driver.eventsOf(stackId))).toEqual([
    ["NodeDeclared", "node", ALPHA, 1],
    ["NodeDeclared", "node", BETA, 1],
    ["NodeTypeClassified", "node", ALPHA, 2],
    ["NodeTypeClassified", "node", BETA, 2],
  ]);
});
