/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/declared-row-id.test.ts
 * @description The row id as a STATED FACT (S26): the birth event names the id the row carries, the
 * fold reads it back, and an edge whose endpoint the log never declared is REFUSED BY NAME instead of
 * resolved from a `select` naming another row.
 *
 * ## Why these three cases, and what each one is able to fail on
 *
 * 1. **The id is stated, on both tables.** The write path mints the id, binds it into the row and
 *    states it on `NodeDeclared` / `EdgeDeclared`; the case reads the row id off the TABLE and the id
 *    off the LOG and compares them, then folds the log and compares a third time. A one-sided change
 *    — the column bound twice, the event named by a second derivation — reds exactly one of the
 *    three comparisons, which is the point of measuring all three rather than "the log says
 *    something".
 * 2. **The refusal is reachable, and it is a refusal.** A replay of a SUBSET that begins after the
 *    declarations and still reaches the edge cannot state `from_entity_id` / `to_entity_id` from the
 *    subset, so it fails NAMING the endpoint it cannot resolve. The same case also replays the WHOLE
 *    log and requires `total=0`, so the refusal is a property of a deficient subset and not of a
 *    stricter resolver that reds a faithful log.
 * 3. **Absence is refused, never materialized as NULL.** A declaration written before the field
 *    existed states no id (the upcast keeps absence absent, S25c's rule); an edge over such an
 *    endpoint is refused by name rather than given a NULL key — the difference between a rebuild that
 *    reports a hole and one that silently invents a row.
 *
 * The write path's half of the refusal is pinned here too: an endpoint row that exists in the table
 * but was never declared in the log is refused BY NAME, which is the measurement that the resolver
 * reads the log and not the table it is about to write.
 */
import { sql } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";

import { consolidateRelationshipRows } from "../document-consolidation.js";
import { bindCallerStack } from "../stack_resolver.js";
import { createKgEmitter } from "./emitter.js";
import { kgGraphProjector } from "./projector.js";
import { replayAgainstLive, replaySubset } from "./replay-writer.js";
import { readKgLog } from "./shadow-diff.js";
import { edge, inTransaction, node, shadowFixtureContext } from "./shadow-emission-harness.js";
import { initialKgState } from "./state.js";
import { ACCEPTED_CLASS } from "./vocabulary.js";

/** This process's database, its driver and the skip gate the database-backed cases share. */
const context = await shadowFixtureContext("The declared-row-id suite needs a Postgres database.");
const { driver, skipped } = context;

afterAll(async () => {
  await context.dropFixtures();
});

/** One live entity row, on the two columns this suite compares. */
type StoredEntityRow = { readonly id: string; readonly identity_key: string };

/** The entities one Stack holds, by identity. */
async function entityIds(stackId: string): Promise<ReadonlyMap<string, string>> {
  const rows = await inTransaction(context.url, (tx) =>
    tx.execute<StoredEntityRow>(sql`
      select id, identity_key from ontology_entities where stack_id = ${stackId}`),
  );
  return new Map(rows.map((row) => [row.identity_key, row.id]));
}

/** The edge row ids one Stack holds, in a stable order. */
async function edgeRowIds(stackId: string): Promise<readonly string[]> {
  const rows = await inTransaction(context.url, (tx) =>
    tx.execute<{ readonly id: string }>(sql`
      select id from ontology_relationships where stack_id = ${stackId} order by id`),
  );
  return rows.map((row) => row.id);
}

it.skipIf(skipped)(
  "the birth events state the ids the rows carry, and the fold reads the same value back (S26)",
  async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, {
      label: "declared-ids",
      nodes: [node("Alpha"), node("Beta")],
      edges: [edge("Alpha", "Beta", "RELATES_TO")],
    });

    const rows = await entityIds(stackId);
    const edges = await edgeRowIds(stackId);
    // Non-vacuity: a comparison over an empty graph would agree with anything.
    expect([rows.size, edges.length]).toEqual([2, 1]);

    const events = await readKgLog(context.url, stackId);
    const folded = events.reduce(
      (state, event) => kgGraphProjector.apply(state, event),
      initialKgState(),
    );
    const declarations = events.flatMap((event) =>
      event.payload.eventType === "NodeDeclared" ? [event.payload] : [],
    );
    expect(declarations.length).toBe(2);

    for (const declaration of declarations) {
      const stored = rows.get(declaration.identityKey);
      expect(stored).toBeDefined();
      // The event STATES the id the row carries: one derivation, bound and named.
      expect(declaration.id).toBe(stored);
      // And the fold holds the same value, so a rebuild does not need to read the row back.
      expect(folded.nodes.get(declaration.identityKey)?.id).toBe(stored);
    }

    const declaredEdges = events.flatMap((event) =>
      event.payload.eventType === "EdgeDeclared" ? [event.payload] : [],
    );
    expect(declaredEdges.length).toBe(1);
    expect(declaredEdges[0]?.id).toBe(edges[0]);
    const foldedEdge = [...folded.edges.values()][0];
    expect(foldedEdge?.id).toBe(edges[0]);
  },
);

it.skipIf(skipped)(
  "a SUBSET replay refuses BY NAME for an endpoint it never declared, and the full log still rebuilds (S26b)",
  async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, {
      label: "subset",
      nodes: [node("Alpha"), node("Beta")],
      edges: [edge("Alpha", "Beta", "RELATES_TO")],
    });

    // The whole log states both endpoints and the edge, so nothing is refused: the criterion is met
    // where the log is complete, which is what makes the refusal below attributable to the subset.
    expect((await replayAgainstLive(context.url, [stackId])).total).toBe(0);

    const log = await readKgLog(context.url, stackId);
    const edgesOnly = log.filter((event) => event.streamKind === "edge");
    // Non-vacuity: the subset really begins AFTER the declarations and really reaches the edge.
    expect(edgesOnly.length).toBeGreaterThan(0);
    expect(edgesOnly.every((event) => event.streamKind === "edge")).toBe(true);

    await expect(
      replaySubset(context.url, stackId, (event) => event.streamKind === "edge"),
    ).rejects.toThrow(/the edge endpoint "alpha"/);
  },
);

it.skipIf(skipped)(
  "a declaration that states NO id is refused by name, never rebuilt as a NULL key (S26c)",
  async () => {
    const stackId = await driver.newStack();
    // A pre-S26 declaration: the event exists and names the identity, and states no row id at all —
    // which is what every event in an older log looks like (absence stays absent, S25c's rule).
    await inTransaction(context.url, async (tx) => {
      await bindCallerStack(tx, stackId, null);
      const emitter = createKgEmitter(tx, stackId);
      await emitter.emit({
        eventType: "NodeDeclared",
        identityKey: "alpha",
        name: "Alpha",
        type: "concept",
        description: "",
        confidence: 0.7,
        properties: {},
        documentId: null,
        class: ACCEPTED_CLASS,
      });
      await emitter.emit({
        eventType: "EdgeDeclared",
        from: "alpha",
        to: "beta",
        type: "RELATES_TO",
        polarity: null,
        modality: null,
        predicate: "RELATES_TO",
        identityKey: "relates_to",
        description: "",
        confidence: 0.7,
        documentId: null,
        class: ACCEPTED_CLASS,
        id: "minted-edge-id",
      });
    });

    await expect(replayAgainstLive(context.url, [stackId])).rejects.toThrow(
      /the edge endpoint "alpha" was declared without a row id/,
    );
  },
);

it.skipIf(skipped)(
  "the write path refuses an endpoint the log never declared, naming it instead of selecting it (S26b)",
  async () => {
    const stackId = await driver.newStack();
    // The row EXISTS in the table and states no fact in the log: the exact state a resolver that
    // reads the table answers for and a rebuild cannot. It is refused rather than guessed.
    const seeded = await inTransaction(context.url, (tx) =>
      tx.execute<StoredEntityRow>(sql`
        insert into ontology_entities (stack_id, name, type) values
          (${stackId}, 'Alpha', 'concept'),
          (${stackId}, 'Beta', 'concept')
        returning id, identity_key`),
    );
    const names = new Map(seeded.map((row) => [row.identity_key, row.id]));

    await expect(
      inTransaction(context.url, (tx) =>
        consolidateRelationshipRows(tx, stackId, [edge("Alpha", "Beta", "RELATES_TO")], names),
      ),
    ).rejects.toThrow(/the edge endpoint "Alpha"/);
  },
);
