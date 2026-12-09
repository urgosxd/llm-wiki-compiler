/**
 * @file T3 of `odd/tasks/wiki-event-sourced-topology.md` (S4, S6, D4): the wiki topology event
 * vocabulary and its emitter, proven against a REAL `public.graph_events`.
 *
 * ## Why the store is not mocked, and why the rows are read back with SQL
 *
 * Every rule this file pins is a rule the DATABASE enforces: `graph_kind`'s CHECK, the unique
 * `(stack_id, graph_kind, stream_kind, stream_key, stream_version)` constraint that arbitrates two
 * writers, the tenant policy an append runs under, and the fact that a rollback of the caller's
 * transaction takes the events with it (S8 / binding rule 5). A fake store would let this file pass
 * while the real append was refused, or while the emitter opened a transaction of its own — the two
 * defects the task exists to prevent. So the suite uses the same per-run database helper and the
 * same role discipline as `test/dimensions/wiki-page-links-vigencia.test.ts`, and every assertion
 * that is about storage reads `graph_events` directly rather than trusting a return value.
 *
 * The store is built over the harness's own connection, which BYPASSES row-level security: that is
 * what lets a fold and a row count see the whole Stack. Writes go through `asAppRole` with
 * `app.stack_id` bound in the SAME transaction as the append, because the insert policy is what
 * decides the Stack and a binding made outside the transaction is a binding the policy never sees.
 *
 * ## Why the version-collision case is a genuine RACE
 *
 * The task requires that "re-appending an already-used version is refused by the database as
 * `ConcurrencyError`", proving the constraint is the arbiter and the module pre-checks nothing. A
 * single-transaction attempt cannot demonstrate that: `store.append` reads the streams it is about
 * to touch inside the caller's transaction, so a version the SAME transaction already wrote is
 * refused as a version gap before any insert. The database only arbitrates where the store's read
 * cannot see the conflicting row — two concurrent writers — so the case runs two real transactions
 * and holds the first one uncommitted. The second one blocks on the unique index; the poll proves
 * it is blocked rather than merely slow before the first commits, so the case cannot pass by
 * accident of timing (and fails loudly, naming the wait, if it never blocks).
 *
 * ## The database, and when this file may skip
 *
 * Same three conditions as the sibling database suites: `createKgPostgresHarness` throws the
 * actionable "no database" failure unless `LLMWIKI_TEST_ALLOW_NO_DATABASE=1`, and the cases below
 * register themselves as SKIPPED when the harness reports the database unreachable rather than
 * asserting nothing. One case needs no database at all — the pure fact shape — and it is not gated.
 */
import { randomUUID } from "node:crypto";

import { sql, type SQL } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";
import { ConcurrencyError, createEventStore } from "@repo/foundation/graph-events";

import { createKgPostgresHarness } from "../../../../../test/fixtures/kg-postgres.js";
import { asAppRole } from "../../../../../test/dimensions/kg-runtime-app-role.js";
import {
  WIKI_TOPOLOGY_EVENT_TYPES,
  appendWikiTopology,
  loadWikiStreamVersions,
  wikiTopologyFact,
  type WikiTopologyBatch,
  type WikiTopologyFact,
  type WikiTopologyInput,
} from "./topology-events.js";
import { wikiEdgeStreamKey, wikiNodeStreamKey } from "./page-topology-identity.js";

const harness = await createKgPostgresHarness("wiki-topology-events");
const { db, stackId, reachable } = harness;

/** Reads and row counts run here, on the connection that bypasses row-level security. */
const store = createEventStore(db);

/** The instant the facts below became true. Fixed, so no assertion depends on the clock. */
const OCCURRED_AT = new Date("2026-03-01T00:00:00.000Z");

/** The producing job, which must land in both `job_id` and `metadata.jobId`. */
const JOB_ID = "job-topology-events";

/** The source a `SourceAttached` fact attributes. */
const SOURCE = "docs/topology-events.md";

/** One slug no other case can collide with, and that the identity module accepts. */
function probeSlug(label: string): string {
  return `probe-${label}-${randomUUID().slice(0, 8)}`;
}

/** One row of the log, narrowed to the columns this file reads. */
interface EventRow {
  readonly streamKind: string;
  readonly streamKey: string;
  readonly streamVersion: number;
  readonly eventType: string;
  readonly graphKind: string;
  readonly jobId: string | null;
  readonly schemaVersion: number;
  readonly payload: Record<string, unknown>;
  readonly metadata: Record<string, unknown>;
}

/** A settled promise, so a rejection can be asserted as a value instead of thrown at the runner. */
type Settled<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: unknown };

/** One `void` signal two concurrent transactions can wait on. */
interface Deferred {
  /** Resolved by {@link Deferred.resolve}. */
  readonly promise: Promise<void>;
  /** Release every waiter. */
  resolve(): void;
}

/**
 * Build a one-shot signal.
 *
 * @returns The deferred whose promise settles when `resolve` is called.
 */
function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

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
 * Run `work` as the application role, with this Stack bound, inside ONE transaction.
 *
 * `asAppRole` narrows its callback to `execute`, deliberately — the value it hands over IS the
 * transaction's full handle, which is what `store.append` takes by contract, so the cast is the
 * narrowing being undone in the one place that knows it.
 *
 * @param work - The unit of work, given the transaction's handle.
 * @returns Whatever `work` returned, after the commit.
 */
function inTenantTransaction<T>(work: (tx: DatabaseHandle) => Promise<T>): Promise<T> {
  return asAppRole(harness, async (tx) => {
    await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
    return await work(tx as unknown as DatabaseHandle);
  });
}

/**
 * Run one statement on the harness connection.
 *
 * @param query - Statement to run.
 * @returns Its rows.
 */
async function onHarness<T>(query: SQL): Promise<T[]> {
  // The driver's result type is a `RowList` of generic rows; each query names the shape it read.
  return (await db.execute(query)) as unknown as T[];
}

/** A batch carrying the file's fixed provenance and the caller's version cursor. */
function batchOf(
  facts: readonly WikiTopologyFact[],
  streamVersions: Map<string, number>,
): WikiTopologyBatch {
  return { occurredAt: OCCURRED_AT, jobId: JOB_ID, streamVersions, facts };
}

/** Rows this Stack holds, in registration order. */
function allRows(): Promise<EventRow[]> {
  return onHarness<EventRow>(sql`
    select stream_kind as "streamKind", stream_key as "streamKey",
           stream_version as "streamVersion", event_type as "eventType",
           graph_kind as "graphKind", job_id as "jobId", schema_version as "schemaVersion",
           payload, metadata
    from public.graph_events where stack_id = ${stackId}::uuid order by seq asc
  `);
}

/** Rows one stream holds, oldest version first. */
async function rowsForStream(streamKey: string): Promise<EventRow[]> {
  return (await allRows()).filter((row) => row.streamKey === streamKey);
}

/** How many events this Stack's log holds. */
async function countEvents(): Promise<number> {
  const rows = await onHarness<{ count: number }>(sql`
    select count(*)::int as count from public.graph_events where stack_id = ${stackId}::uuid
  `);
  return rows[0]?.count ?? -1;
}

/**
 * Assert the versions a stream ACTUALLY holds, oldest first.
 *
 * Read back from `graph_events` rather than from an append's return value: the claim these cases make
 * is about what the log holds, so a return value that disagreed with the rows would have to fail.
 *
 * @param fact - The fact whose stream is asserted.
 * @param versions - The versions the stream must hold, in order.
 */
async function expectStreamVersions(
  fact: WikiTopologyFact,
  versions: readonly number[],
): Promise<void> {
  const stored = (await rowsForStream(fact.streamKey)).map((row) => row.streamVersion);
  expect(stored, `${fact.eventType} on ${fact.streamKey} must hold versions ${versions.join(", ")}`).toEqual(
    versions,
  );
}

/**
 * Wait until a writer is blocked on another transaction's lock.
 *
 * This is the handshake that makes the collision case deterministic: the held transaction may only
 * commit once the second one is provably WAITING on it, so the second one's version chain check
 * cannot have seen the row it is about to collide with.
 *
 * @throws When no writer is waiting within ten seconds, naming the wait that never happened.
 */
async function waitForBlockedWriter(): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const rows = await onHarness<{ waiting: number }>(sql`
      select count(*)::int as waiting from pg_locks
      where locktype = 'transactionid' and not granted
    `);
    if ((rows[0]?.waiting ?? 0) > 0) return;
    if (Date.now() > deadline) {
      throw new Error("no writer reached the unique index within 10s, so the race never happened");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

afterAll(async () => {
  // Hygiene, not isolation: this process owns its database, and the delete cascades to every row
  // keyed by the Stack this file created, `public.graph_events` included.
  await harness.cleanup();
});

it("states the six S4 names, once, in S4's order, and frozen", () => {
  expect([...WIKI_TOPOLOGY_EVENT_TYPES]).toEqual([
    "ConceptDeclared",
    "ConceptMerged",
    "ConceptDeprecated",
    "LinkEstablished",
    "LinkWithdrawn",
    "SourceAttached",
  ]);
  expect(Object.isFrozen(WIKI_TOPOLOGY_EVENT_TYPES), "the vocabulary must not be mutable at runtime").toBe(true);
});

it("derives every stream kind and key through the identity module, with one node and one edge pinned literally", () => {
  const node = wikiTopologyFact({ type: "ConceptDeclared", slug: "identity-pin" });
  // Pinned to the encoded bytes as well as to the module, so the two cannot drift together: a
  // change that moved BOTH the module and this expectation would still fail the literal below.
  expect(node.streamKey).toBe('["concepts/identity-pin"]');
  expect(node.streamKey).toBe(wikiNodeStreamKey("identity-pin"));
  expect(node.streamKind).toBe("node");

  const edge = wikiTopologyFact({ type: "LinkEstablished", from: "identity-pin", to: "identity-target" });
  expect(edge.streamKey).toBe('["concepts/identity-pin","concepts/identity-target","links-to",null,null]');
  expect(edge.streamKey).toBe(wikiEdgeStreamKey("identity-pin", "identity-target"));
  expect(edge.streamKind).toBe("edge");
});

it("puts every event on the stream kind its own subject has", () => {
  const cases: readonly [WikiTopologyInput, string, string][] = [
    [{ type: "ConceptDeclared", slug: "k1" }, "node", '["concepts/k1"]'],
    [{ type: "ConceptDeprecated", slug: "k2" }, "node", '["concepts/k2"]'],
    [{ type: "SourceAttached", slug: "k3", sourceIdentity: SOURCE }, "node", '["concepts/k3"]'],
    [
      { type: "ConceptMerged", aliasSlug: "k4", canonicalSlug: "k5" },
      "node",
      '["concepts/k4"]',
    ],
    [
      { type: "LinkEstablished", from: "k6", to: "k7" },
      "edge",
      '["concepts/k6","concepts/k7","links-to",null,null]',
    ],
    [
      { type: "LinkWithdrawn", from: "k8", to: "k9" },
      "edge",
      '["concepts/k8","concepts/k9","links-to",null,null]',
    ],
  ];
  for (const [input, streamKind, streamKey] of cases) {
    const fact = wikiTopologyFact(input);
    expect(fact.eventType, `${input.type}: the fact keeps its own name`).toBe(input.type);
    expect(fact.streamKind, `${input.type}: the subject decides the stream kind`).toBe(streamKind);
    expect(fact.streamKey, `${input.type}: the identity module decides the key`).toBe(streamKey);
  }
});

it.skipIf(!reachable)("appends one wiki row per fact, with the payload and provenance it was built with", async () => {
  const declared = probeSlug("declared");
  const merged = probeSlug("merged");
  const canonical = probeSlug("canonical");
  const deprecated = probeSlug("deprecated");
  const from = probeSlug("from");
  const to = probeSlug("to");
  const withdrawnTo = probeSlug("withdrawn-to");
  const attached = probeSlug("attached");
  const facts = (
    [
      { type: "ConceptDeclared", slug: declared },
      { type: "ConceptMerged", aliasSlug: merged, canonicalSlug: canonical },
      { type: "ConceptDeprecated", slug: deprecated },
      { type: "LinkEstablished", from, to },
      { type: "LinkWithdrawn", from, to: withdrawnTo },
      { type: "SourceAttached", slug: attached, sourceIdentity: SOURCE },
    ] as readonly WikiTopologyInput[]
  ).map(wikiTopologyFact);

  const stored = await inTenantTransaction((tx) =>
    appendWikiTopology(store, tx, batchOf(facts, new Map())),
  );
  expect(stored).toHaveLength(6);

  const rows = (await allRows()).filter((row) => facts.some((fact) => fact.streamKey === row.streamKey));
  expect(rows, "every fact must have exactly one row").toHaveLength(6);
  expect(rows.map((row) => row.eventType), "rows are in registration order").toEqual(
    WIKI_TOPOLOGY_EVENT_TYPES.map((name) => name),
  );
  expect(rows.every((row) => row.graphKind === "wiki"), "S4's vocabulary is the wiki graph").toBe(true);
  expect(rows.every((row) => row.streamVersion === 1), "each fact is on its own stream").toBe(true);
  expect(rows.every((row) => row.jobId === JOB_ID), "the job is the batch's").toBe(true);
  expect(rows.every((row) => row.metadata.jobId === JOB_ID), "metadata carries the job too").toBe(true);
  expect(rows.map((row) => row.payload), "the payloads round-trip as built").toEqual(
    facts.map((fact) => fact.payload),
  );
  // One payload pinned WITHOUT the module, so the body's content is not asserted against itself:
  // a declared concept's payload is the qualified page id, never the bare slug.
  expect(rows[0]?.payload).toEqual({ pageId: `concepts/${declared}` });
});

it.skipIf(!reachable)("continues a stream in a later batch of the same session", async () => {
  const fact = wikiTopologyFact({ type: "ConceptDeclared", slug: probeSlug("chain") });
  const cursor = new Map<string, number>();
  await inTenantTransaction((tx) => appendWikiTopology(store, tx, batchOf([fact], cursor)));
  await inTenantTransaction((tx) => appendWikiTopology(store, tx, batchOf([fact], cursor)));
  await expectStreamVersions(fact, [1, 2]);
});

it.skipIf(!reachable)("numbers two facts on one stream in one batch 1 and 2 instead of colliding", async () => {
  // The same edge resolved twice inside one compile: the second fact must not re-state version 1,
  // which the unique constraint would refuse and which a per-call fold would produce.
  const fact = wikiTopologyFact({
    type: "LinkEstablished",
    from: probeSlug("pair-from"),
    to: probeSlug("pair-to"),
  });
  const stored = await inTenantTransaction((tx) =>
    appendWikiTopology(store, tx, batchOf([fact, fact], new Map())),
  );
  // The append's own answer, then the LOG: a returned version the rows do not agree with is not a
  // version.
  expect(stored.map((event) => event.streamVersion)).toEqual([1, 2]);
  await expectStreamVersions(fact, [1, 2]);
});

it.skipIf(!reachable)("lets the database refuse a re-used stream version, as ConcurrencyError", async () => {
  const fact = wikiTopologyFact({ type: "ConceptDeclared", slug: probeSlug("race") });
  const release = deferred();
  const winnerAppended = deferred();
  const winner = settle(
    inTenantTransaction(async (tx) => {
      const stored = await appendWikiTopology(store, tx, batchOf([fact], new Map()));
      winnerAppended.resolve();
      await release.promise;
      return stored;
    }),
  );
  await winnerAppended.promise;
  // The loser folds its OWN empty map, exactly as a second session would: its chain check cannot see
  // the winner's uncommitted row, so only the unique constraint can refuse it.
  const loser = settle(inTenantTransaction((tx) => appendWikiTopology(store, tx, batchOf([fact], new Map()))));
  try {
    await waitForBlockedWriter();
  } finally {
    release.resolve();
  }
  const winnerOutcome = await winner;
  const loserOutcome = await loser;
  expect(winnerOutcome.ok, "the first writer must commit its version").toBe(true);
  if (loserOutcome.ok) throw new Error("the duplicate version was ACCEPTED, so nothing arbitrated it");
  expect(loserOutcome.error).toBeInstanceOf(ConcurrencyError);
  if (!(loserOutcome.error instanceof ConcurrencyError)) throw new Error("not a ConcurrencyError");
  expect(loserOutcome.error.streamKey).toBe(fact.streamKey);
  expect(loserOutcome.error.streamVersion).toBe(1);
  expect(loserOutcome.error.sqlState, "the verdict must be the database's own").toBe("23505");
  expect(await rowsForStream(fact.streamKey), "a refused append must store nothing").toHaveLength(1);
});

it.skipIf(!reachable)("folds the highest version per stream and omits a stream with no rows", async () => {
  const fact = wikiTopologyFact({ type: "ConceptDeclared", slug: probeSlug("fold") });
  const cursor = new Map<string, number>();
  await inTenantTransaction((tx) => appendWikiTopology(store, tx, batchOf([fact], cursor)));
  await inTenantTransaction((tx) => appendWikiTopology(store, tx, batchOf([fact], cursor)));
  const versions = await loadWikiStreamVersions(store, stackId);
  // A MAX over `stream_version`, not a count of rows: the Stack's `seq` gaps do not move a version.
  expect(versions.get(fact.streamKey)).toBe(2);
  const absent = wikiTopologyFact({ type: "ConceptDeclared", slug: probeSlug("never-written") });
  expect(versions.has(absent.streamKey), "a stream with no history is ABSENT, not zero").toBe(false);
  expect(versions.get(absent.streamKey)).toBeUndefined();
});

it.skipIf(!reachable)("performs no write at all for an empty batch", async () => {
  const before = await countEvents();
  const stored = await inTenantTransaction((tx) => appendWikiTopology(store, tx, batchOf([], new Map())));
  expect(stored).toHaveLength(0);
  expect(await countEvents(), "an empty batch states nothing and must write nothing").toBe(before);
});

it.skipIf(!reachable)("writes nothing when the caller's transaction rolls back", async () => {
  // S8 / binding rule 5's proof: the emitter joins the caller's transaction, so a rollback takes the
  // events with it. An emitter that opened its own transaction would leave the rows behind.
  const fact = wikiTopologyFact({ type: "ConceptDeclared", slug: probeSlug("rollback") });
  const before = await countEvents();
  const sentinel = new Error("the caller rolled this unit back");
  const outcome = await settle(
    inTenantTransaction(async (tx) => {
      await appendWikiTopology(store, tx, batchOf([fact], new Map()));
      throw sentinel;
    }),
  );
  expect(outcome.ok, "the sentinel must abort the transaction").toBe(false);
  if (outcome.ok) throw new Error("the transaction committed");
  expect(outcome.error).toBe(sentinel);
  expect(await countEvents(), "a rolled-back append must leave the log unchanged").toBe(before);
  expect(await rowsForStream(fact.streamKey)).toHaveLength(0);
});
