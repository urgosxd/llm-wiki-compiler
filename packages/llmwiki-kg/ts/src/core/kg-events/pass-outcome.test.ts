/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/pass-outcome.test.ts
 * @description The two counters a consolidation pass reports, measured TWICE: once from the write
 * path (which reads the statement's `returning ontology_verdict`) and once from the log
 * (`pass-outcome.ts`). Agreement is the evidence that the flip keeps reporting the same numbers; a
 * disagreement is a fact the log cannot state, and it is reported as such instead of being smoothed.
 *
 * ## Why the two answers are computed independently
 *
 * The point of the comparison is that neither side derives from the other: the write path's numbers come
 * out of PostgreSQL's own rows, and the fold's come out of the events the same transaction appended. A
 * test that recomputed one from the other would prove nothing about the log.
 */
import { sql } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import { withClient } from "../../testing/per-run-database.js";
import { consolidateRelationshipRowsDetailed, consolidateEntityRows, registerDocumentRow } from "../document-consolidation.js";
import type { ConsolidationEntity, ConsolidationRelationship } from "../document-consolidation.js";
import { KG_EVENT_SAMPLES, fixtureEvent } from "./fixtures.js";
import { passOutcome } from "./pass-outcome.js";
import { readKgLog } from "./shadow-diff.js";
import { kgGraphProjector } from "./projector.js";
import { documentSourceOf, shadowFixtureContext } from "./shadow-emission-harness.js";
import { initialKgState } from "./state.js";
import type { KgGraphState } from "./state.js";

/** This process's database, its observer and the skip gate, in one place. */
const context = await shadowFixtureContext("The pass-outcome suite needs a Postgres database.");
const { driver, skipped } = context;

afterAll(async () => {
  await context.dropFixtures();
});

/** One entity, on the two columns the class rules read plus the ones the statement binds. */
function entity(name: string, verdict: "accepted" | "rejected"): ConsolidationEntity {
  return verdict === "accepted"
    ? { name, type: "concept", description: "", confidence: 0.7, sourceChunkIndices: [] }
    : {
        name,
        type: "concept",
        description: "",
        confidence: 0.7,
        sourceChunkIndices: [],
        ontologyVerdict: "rejected",
        ontologyRejectionReason: "UNKNOWN_ENTITY_TYPE",
        ontologyOffendingType: "concept",
      };
}

/** The relations one edge slot needs, refused or accepted. */
function edge(): ConsolidationRelationship {
  return {
    fromEntityName: "Alpha",
    toEntityName: "Beta",
    type: "RELATES_TO",
    predicate: "relates to",
    description: "",
    confidence: 0.7,
    sourceChunkIndices: [],
    ontologyVerdict: "rejected",
    ontologyRejectionReason: "UNKNOWN_RELATIONSHIP_TYPE",
    ontologyOffendingType: "RELATES_TO",
  };
}

/** Every event the Stack's log holds, in log order — through the ONE rebuild reader. */
function eventsOf(stackId: string) {
  return readKgLog(context.url, stackId);
}

/** The projection folded from everything the Stack has committed so far. */
async function foldedUpTo(stackId: string): Promise<KgGraphState> {
  const events = await eventsOf(stackId);
  return events.reduce((state, event) => kgGraphProjector.apply(state, event), initialKgState());
}

/**
 * Write one document and answer BOTH readings of its two counters.
 *
 * @param stackId - The Stack the pass runs in.
 * @param write - The entities and the edges the document asserts.
 * @param label - The document's label inside the Stack; the default makes every pass a NEW document.
 * @returns The counters the statements answered and the counters the log states.
 */
async function countersOf(
  stackId: string,
  write: {
    readonly entities: readonly ConsolidationEntity[];
    readonly edges: readonly ConsolidationRelationship[];
  },
  label?: string,
): Promise<{
  readonly sql: { readonly rejectedRows: number; readonly disagreements: number };
  readonly log: { readonly rejectedRows: number; readonly disagreements: number };
}> {
  const before = await foldedUpTo(stackId);
  const seen = (await eventsOf(stackId)).length;
  const answered = await withClient(context.url, (client) =>
    createDatabase(client).transaction(async (tx) => {
      const documentId = await registerDocumentRow(tx, {
        stackId,
        source: documentSourceOf(stackId, label ?? `pass-${String(seen)}`),
        body: `body ${label ?? String(seen)}`,
        title: "pass.md",
      });
      const names = await consolidateEntityRows(tx, stackId, documentId, write.entities);
      const edges = await consolidateRelationshipRowsDetailed(tx, stackId, write.edges, names);
      return {
        rejectedRows: (names.rejectedRows ?? 0) + edges.rejectedRows,
        disagreements: (names.disagreements ?? 0) + (edges.disagreements ?? 0),
      };
    }),
  );
  const all = await eventsOf(stackId);
  return { sql: answered, log: passOutcome(before, all.slice(seen)) };
}

it.skipIf(skipped)(
  "the counters read off `returning ontology_verdict` are a FUNCTION OF THE LOG (S25 step 7)",
  async () => {
    const stackId = await driver.newStack();

    // A pass that refuses nothing: one accepted node and one accepted edge.
    expect(await countersOf(stackId, { entities: [entity("Alpha", "accepted"), entity("Beta", "accepted")], edges: [] }))
      .toEqual({ sql: { rejectedRows: 0, disagreements: 0 }, log: { rejectedRows: 0, disagreements: 0 } });

    // A pass that refuses a NEW node and a NEW edge: the row and the slot end `rejected` on both
    // sides, and the two endpoints it names are declared in the SAME pass because the edge pass only
    // resolves endpoints the entity pass wrote (a fact about the writer, not about the log).
    expect(
      await countersOf(stackId, {
        entities: [entity("Alpha", "accepted"), entity("Beta", "accepted"), entity("Zed", "rejected")],
        edges: [edge()],
      }),
    ).toEqual({ sql: { rejectedRows: 2, disagreements: 0 }, log: { rejectedRows: 2, disagreements: 0 } });

    // A pass that refuses an identity the graph already stored ACCEPTED: the direction R5 keeps
    // silently. The row stays accepted, so `rejectedRows` is 0 and `disagreements` is 1 — and the log
    // states the same two numbers from the class the assertion carried.
    expect(await countersOf(stackId, { entities: [entity("Alpha", "rejected")], edges: [] })).toEqual({
      sql: { rejectedRows: 0, disagreements: 1 },
      log: { rejectedRows: 0, disagreements: 1 },
    });

    // The stored class really is still accepted: the disagreement is a fact about the DECISION, not
    // about the row, which is why it cannot be read back off the tables.
    const stored = await withClient(context.url, (client) =>
      createDatabase(client).transaction((tx) =>
        tx.execute<{ verdict: string }>(sql`
          select ontology_verdict as verdict from ontology_entities
          where stack_id = ${stackId} and identity_key = 'alpha'`),
      ),
    );
    expect(stored[0]?.verdict).toBe("accepted");
  },
);

it.skipIf(skipped)(
  "a REPLAYED pass states no event, so its disagreement is the one number the log cannot state (S25 step 7)",
  async () => {
    // The counter the log cannot answer, measured rather than argued. `noteRefusal` runs BEFORE any
    // write and for every entity the pass handles, so a pass that writes NOTHING — a re-ingest of a
    // document whose contribution is already recorded — still reports a disagreement when its verdict
    // refuses a stored acceptance. No event exists for it, because no fact was written: a decision with
    // no fact is exactly the shape the log has no vocabulary for, and under the flip the honest answer
    // is that this arm counts DECISIONS the graph cannot see. Reported, not smoothed: the two numbers
    // below disagree by exactly the replay.
    const stackId = await driver.newStack();
    const label = "replayed-pass";
    const accepted = await countersOf(stackId, { entities: [entity("Alpha", "accepted")], edges: [] }, label);
    expect(accepted).toEqual({ sql: { rejectedRows: 0, disagreements: 0 }, log: { rejectedRows: 0, disagreements: 0 } });

    const before = (await eventsOf(stackId)).length;
    const replay = await countersOf(stackId, { entities: [entity("Alpha", "rejected")], edges: [] }, label);
    console.log(`replayed pass: sql=${JSON.stringify(replay.sql)} log=${JSON.stringify(replay.log)}`);
    expect(replay.sql).toEqual({ rejectedRows: 0, disagreements: 1 });
    expect(replay.log).toEqual({ rejectedRows: 0, disagreements: 0 });
    // The pass appended nothing at all — that is WHY the log answers zero.
    expect((await eventsOf(stackId)).length).toBe(before);
  },
);

it("reads EVERY kind of event, so no arm of the vocabulary dispatch is dead (S25 step 7)", () => {
  // `subjectOf` and `statedClass` are closed switches over the vocabulary, which is the shape the
  // fold's own dispatch has. Their uncovered arms would be exactly the kinds a future event type
  // could hide in, so the samples that must cover the union drive them all: the two counters are
  // read over every payload the vocabulary declares, and a class-bearing kind that stopped naming
  // its subject would change the numbers below.
  const samples = Object.values(KG_EVENT_SAMPLES);
  const events = samples.map((payload, index) => fixtureEvent(payload, index + 1));
  const outcome = passOutcome(initialKgState(), events);
  expect(Object.keys(KG_EVENT_SAMPLES).length).toBeGreaterThanOrEqual(16);
  expect(outcome.rejectedRows).toBeGreaterThanOrEqual(0);
  expect(outcome.disagreements).toBe(0);
});
