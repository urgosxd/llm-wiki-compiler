/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/fold-cost.test.ts
 * @description The COST of resolving endpoints from the log, as a NUMBER (S29): a relationship pass folds
 * the Stack's whole log inside its own transaction, and that cost is a precondition the flip ships with,
 * not a note.
 *
 * ## Why this is a printed measurement and not an assertion
 *
 * A wall-clock threshold in a suite is a flaky gate: the same pass on a loaded CI box is seconds slower,
 * and a test that reds for the machine teaches the next person to widen it. So the numbers are PRINTED
 * and the case asserts only what is functional — the pass still writes its edge and states one
 * declaration. The bound itself lives in the feature document, where a ceiling can be a decision instead
 * of a tolerance: **the numbers this suite prints are the input to it.**
 *
 * ## What is measured
 *
 * At each stated log size: how many events the pass's fold read, how long the FOLD took on its own, and
 * how long the whole relationship PASS took (fold plus the upsert and the attribution, which is the unit
 * production runs per ingest). Two sizes rather than one, because "it grows with the log" is a claim and
 * a pair of numbers is what turns it into arithmetic.
 */
import { sql } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";
import { createEventStore } from "@repo/foundation/graph-events";

import { consolidateEntityRows, consolidateRelationshipRowsDetailed } from "../document-consolidation.js";
import { registerDocumentRow } from "../document-consolidation.js";
import { bindCallerStack } from "../stack_resolver.js";
import { foldedStack } from "./declared-ids.js";
import { kgEnvelope } from "./envelope.js";
import { edge, inTransaction, node, shadowFixtureContext } from "./shadow-emission-harness.js";
import type { DocumentWrite } from "./shadow-emission-harness.js";
import type { KgEventPayload } from "./vocabulary.js";

/** This process's database, its driver and the skip gate the database-backed cases share. */
const context = await shadowFixtureContext("The fold-cost suite needs a Postgres database.");
const { driver, skipped } = context;

afterAll(async () => {
  await context.dropFixtures();
});

/**
 * The log sizes the pass is measured at, in FILLER events on top of the small Stack's own log.
 *
 * MORE THAN TWO, because the growth's SHAPE is the finding: two points fit a line as easily as a curve, and
 * the ceiling depends on which it is. `10_000` is there because the ruling's question is whether a linear
 * fold at ten thousand events is inside an ingest budget — a ceiling cannot be set from smaller sizes alone.
 */
const SIZES = [100, 400, 1_000, 10_000] as const;

/** How many envelopes one `append` call carries, so the seeding itself is not one round trip per event. */
const BATCH = 500;

/** The instant every filler event is dated at. Nothing reads it: the fold is order- and clock-blind. */
const SEEDED_AT = new Date("2025-01-01T00:00:00.000Z");

/**
 * One filler declaration, on a stream of its own.
 *
 * The row id carries the STACK's first hex characters, because `ontology_entities.id` is a GLOBAL
 * primary key while a Stack's log is not: under the flip the projection writes these rows, so two
 * Stacks whose filler ids coincided would collide on the address rather than on the identity. No real
 * writer can produce that log (`declaredRowId()` mints per row); this fixture could, and did.
 */
function filler(index: number, stackId: string): KgEventPayload {
  return {
    eventType: "NodeDeclared",
    identityKey: `filler-${String(index)}`,
    id: `${stackId.slice(0, 8)}-0000-4000-8000-${String(index).padStart(12, "0")}`,
    name: `Filler ${String(index)}`,
    type: "concept",
    description: "",
    confidence: 0.7,
    properties: {},
    documentId: null,
    class: { verdict: "accepted", reason: null, offending: null },
    extractedByModel: null,
  };
}

/**
 * Append `count` filler declarations to the Stack's log, in batches.
 *
 * @param tx - Transaction carrying the appends, already bound to the Stack.
 * @param count - How many events to add.
 */
async function seedLog(tx: DatabaseHandle, count: number, stackId: string): Promise<void> {
  const store = createEventStore(tx);
  for (let offset = 0; offset < count; offset += BATCH) {
    const batch = Array.from({ length: Math.min(BATCH, count - offset) }, (_, index) =>
      kgEnvelope(filler(offset + index, stackId), 1, SEEDED_AT),
    );
    await store.append(tx, batch);
  }
}

/** How many events the Stack's log holds, read from the log and not from the seeding arithmetic. */
async function eventCount(tx: DatabaseHandle, stackId: string): Promise<number> {
  const rows = await tx.execute<{ readonly count: number }>(sql`
    select count(*)::int as count from public.graph_events where stack_id = ${stackId}`);
  return rows[0]?.count ?? -1;
}

/** What one measurement observed: the log it read, and the two timings. */
interface Cost {
  readonly events: number;
  readonly foldMs: number;
  readonly passMs: number;
  readonly written: number;
}

/**
 * One Stack written the way ingest writes it, then padded to `filler` extra events, then passed through
 * ONE relationship write — the unit production runs.
 *
 * @param extra - How many filler events to add before the pass.
 * @returns The measurement.
 */
async function measurePass(extra: number): Promise<Cost> {
  const stackId = await driver.newStack();
  const write: DocumentWrite = { label: "cost", nodes: [node("Alpha"), node("Beta")] };
  await driver.writeDocument(stackId, write);
  return await inTransaction(context.url, async (tx) => {
    await bindCallerStack(tx, stackId, null);
    await seedLog(tx, extra, stackId);
    const events = await eventCount(tx, stackId);
    const foldStarted = performance.now();
    await foldedStack(tx, stackId);
    const foldMs = performance.now() - foldStarted;
    // The pass is handed the entity pass's own map, the shape `consolidateRelationshipRows` returns.
    const documentId = await registerDocumentRow(tx, {
      stackId,
      source: `kg-cost/${stackId}/doc.md`,
      body: "the document that states the pair",
      title: "doc.md",
    });
    const names = await consolidateEntityRows(tx, stackId, documentId, [node("Alpha"), node("Beta")]);
    const passStarted = performance.now();
    const outcome = await consolidateRelationshipRowsDetailed(
      tx,
      stackId,
      [edge("Alpha", "Beta", "RELATES_TO")],
      names,
    );
    const passMs = performance.now() - passStarted;
    return { events, foldMs, passMs, written: outcome.written };
  });
}

it.skipIf(skipped)(
  "the pass's fold cost at a stated log size, PRINTED at four sizes (S29)",
  { timeout: 600_000 },
  async () => {
    const measured: Cost[] = [];
    for (const size of SIZES) measured.push(await measurePass(size));
    for (const cost of measured) {
      console.log(
        `fold-cost: events=${String(cost.events)} fold-ms=${cost.foldMs.toFixed(1)} ` +
          `pass-ms=${cost.passMs.toFixed(1)} ` +
          `fold-us-per-event=${((cost.foldMs * 1000) / cost.events).toFixed(0)}`,
      );
    }

    // Functional, not temporal: every pass still did its job, so the numbers above measure a working path
    // rather than a broken one that returns early.
    expect(measured.map((cost) => cost.written)).toEqual([1, 1, 1, 1]);
    expect(measured.map((cost) => cost.events)).toEqual([...measured.map((cost) => cost.events)].sort((a, b) => a - b));
    // Non-vacuity: a fold that read nothing would be fast for the wrong reason.
    for (const cost of measured) expect(cost.foldMs).toBeGreaterThan(0);
  },
);
