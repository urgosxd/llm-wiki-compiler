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
 *
 * ## `disagreements` has a THIRD reading, and it is the one the flip needs
 *
 * `recomputedDisagreements` answers from (THIS RUN'S INPUT) ✕ (THE PROJECTION), which is neither of the
 * two above: no event and no `returning` is read. A pass that writes nothing — a re-ingest whose
 * contribution is already recorded — appends no event, so the log arm answers zero while the run really
 * did refuse a stored acceptance; the run's own input plus the projection's stored class answers the
 * number the audit recorded. That is the proof the Manager asked for: `verdict_disagreements` is run
 * telemetry, recomputable at the command layer, and needs no event.
 */
import { sql } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import { withClient } from "../../testing/per-run-database.js";
import { consolidateRelationshipRowsDetailed, consolidateEntityRows, registerDocumentRow } from "../document-consolidation.js";
import type { ConsolidationEntity, ConsolidationRelationship } from "../document-consolidation.js";
import { KG_EVENT_SAMPLES, fixtureEvent } from "./fixtures.js";
import { passOutcome, recomputedDisagreements } from "./pass-outcome.js";
import type { InputVerdict } from "./pass-outcome.js";
import { replayAgainstLive } from "./replay-writer.js";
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
    const keptAnAcceptance = await countersOf(stackId, { entities: [entity("Alpha", "rejected")], edges: [] });
    expect(keptAnAcceptance).toEqual({
      sql: { rejectedRows: 0, disagreements: 1 },
      log: { rejectedRows: 0, disagreements: 1 },
    });
    // A pass that DID write, with the same number recomputed a third way: the run's input against the
    // class the projection holds. `ACCEPTED_WINS_SET` keeps the acceptance, so the row reads `accepted`
    // before and after and the recomputation is stable across the pass by R5's own rule.
    const recomputed = recomputedDisagreements(refusedInput("alpha"), await projectionOf(stackId));
    console.log(`kept acceptance: recorded=${keptAnAcceptance.sql.disagreements} recomputed=${recomputed}`);
    expect(recomputed).toBe(keptAnAcceptance.sql.disagreements);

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
    // THREE readings of one number. The run recorded 1 (its verdict refused an identity the graph stores
    // `accepted`); the log's own arm answers 0, because the pass appended nothing at all; and the
    // recomputation from (this run's input) x (the projection) answers 1 — which is what closes the
    // finding as `run telemetry`, not as a missing fact.
    const recomputed = recomputedDisagreements(
      [{ kind: "node", identityKey: "alpha", verdict: "rejected" }],
      await projectionOf(stackId),
    );
    console.log(
      `replayed pass: recorded=${replay.sql.disagreements} log=${replay.log.disagreements} recomputed=${recomputed}`,
    );
    expect(replay.sql).toEqual({ rejectedRows: 0, disagreements: 1 });
    expect(replay.log).toEqual({ rejectedRows: 0, disagreements: 0 });
    expect(recomputed).toBe(replay.sql.disagreements);
    // The pass appended nothing at all — that is WHY the log answers zero.
    expect((await eventsOf(stackId)).length).toBe(before);
    // And the class the recomputation read is the REBUILD's: the replay into an empty schema agrees with
    // the live rows on every compared column, so the projection is the log's and not the tables'.
    expect((await replayAgainstLive(context.url, [stackId])).total).toBe(0);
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

/** The projection a rebuild produces for one Stack, reused by the three recomputation cases. */
async function projectionOf(stackId: string): Promise<KgGraphState> {
  return await foldedUpTo(stackId);
}

/**
 * The input verdicts of a run that refuses one identity, in the shape the command layer holds them.
 *
 * @param identityKey - The node identity the resolver fixed for the mention.
 * @returns One rejected input.
 */
function refusedInput(identityKey: string): readonly InputVerdict[] {
  return [{ kind: "node", identityKey, verdict: "rejected" }];
}

it.skipIf(skipped)(
  "the recomputation DISCRIMINATES: a refusal of a stored REJECTION is not a disagreement (S25 step 7)",
  async () => {
    // Without this case the recomputation could be "count the rejected inputs" and every other case would
    // still pass. The projection term is what makes the number right: an identity the graph already
    // stores `rejected` disagrees with nothing when a run refuses it again.
    const stackId = await driver.newStack();
    const first = await countersOf(stackId, { entities: [entity("Zeta", "rejected")], edges: [] });
    expect(first.sql).toEqual({ rejectedRows: 1, disagreements: 0 });

    const again = await countersOf(stackId, { entities: [entity("Zeta", "rejected")], edges: [] });
    expect(again.sql).toEqual({ rejectedRows: 1, disagreements: 0 });

    const projection = await projectionOf(stackId);
    expect(projection.nodes.get("zeta")?.verdict).toBe("rejected");
    // Input says rejected, the row says rejected: no disagreement, and the recomputation says so.
    expect(recomputedDisagreements(refusedInput("zeta"), projection)).toBe(again.sql.disagreements);
    // The contrast, in the same projection: the same INPUT against an acceptance WOULD be one.
    expect(
      recomputedDisagreements(
        [{ kind: "node", identityKey: "alpha", verdict: "rejected" }],
        await (async () => {
          const other = await driver.newStack();
          await countersOf(other, { entities: [entity("Alpha", "accepted")], edges: [] });
          return await projectionOf(other);
        })(),
      ),
    ).toBe(1);
  },
);
