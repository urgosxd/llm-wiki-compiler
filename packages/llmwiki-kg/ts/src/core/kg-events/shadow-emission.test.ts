/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/shadow-emission.test.ts
 * @description T5's parity claim, observed: the log states, event by event and in order, the writes
 * `document-consolidation.ts` performs — and the LIVE read path keeps serving the same graph.
 *
 * ## What "parity of the log with the writes" means here
 *
 * Every case writes a document through the PUBLIC path (`registerDocumentRow` →
 * `consolidateEntityRows` → `consolidateRelationshipRowsDetailed`) and then reads
 * `public.graph_events` back for that Stack. What is compared is the whole sequence — event type,
 * stream kind, stream key and stream version — because a log that states the right FACTS on the
 * wrong streams is not a log this projection could be rebuilt from. The payloads are compared
 * where the vocabulary's own rule is the point: the declaration states the facts the INSERT bound,
 * and a corroboration states the INCOMING confidence rather than the merged one.
 *
 * ## Why the replay case is in this file and not a separate one
 *
 * A replay is not a corner: it is the case where the write path runs NO statement for a node
 * (`recordContribution` reports the contribution already exists) and DOES run the edge upsert. One
 * case therefore proves both halves of the rule at once — no node event and no version bump, and
 * exactly one corroboration on the edge.
 *
 * ## Why the cases are `it.skipIf` and not one `describe.skipIf`
 *
 * The database gate is per case, exactly as the suites above this one gate it; the house
 * `max-lines-per-function` cap applies to a `describe` callback too, and seven cases inside one
 * would be a single 130-line function.
 *
 * Nothing here reads internal storage: the log and the projected rows are what the acceptance
 * criterion is stated on, and the live read path is `readEntities`, the same helper the AKS routes
 * serve from. The one id this file reads off a TABLE is the declaration's own row id, and it is read
 * for S26's reason: the event must name the address the row actually carries, so the comparison the
 * case makes is against the row and not against a value the test invented.
 */
import { afterAll, expect, it } from "vitest";

import { sql } from "drizzle-orm";

import { edgeStreamKey, nodeStreamKey } from "@repo/foundation/graph-events";

import { suiteDatabase } from "../../testing/suite-database.js";
import { extractionModel } from "../llm/endpoints.js";
import { edge, inTransaction, node, shadowDriver, traceOf } from "./shadow-emission-harness.js";

/** This process's database, and the gate every case below shares. */
const probe = await suiteDatabase("The shadow-emission parity suite needs a Postgres database.");

/** The observer for this process's database, and the fixtures it owns. */
const driver = shadowDriver(probe.url);

/** `true` when there is no database to observe, which is a declared skip and never a pass. */
const skipped = probe.skipReason !== false;

afterAll(async () => {
  if (!skipped) await driver.dropFixtureStacks();
});

/** The two node streams every case declares. */
const ALPHA = nodeStreamKey("alpha");
const BETA = nodeStreamKey("beta");

/** The one edge stream, named by the identity the log must rebuild it from (B2). */
const EDGE = edgeStreamKey({
  from: "alpha",
  to: "beta",
  type: "RELATES_TO",
  polarity: null,
  modality: null,
});

/** The two endpoints both the node and the edge cases declare. */
const ENDPOINTS = [node("Alpha"), node("Beta")];

/** The one edge both the edge cases assert. */
const RELATING = [edge("Alpha", "Beta", "RELATES_TO")];

/** The events one first ingest of {@link ENDPOINTS} plus {@link RELATING} must state, in order. */
const FIRST_INGEST = [
  ["NodeDeclared", "node", ALPHA, 1],
  ["NodeTypeClassified", "node", ALPHA, 2],
  ["DocumentAttached", "node", ALPHA, 3],
  ["NodeDeclared", "node", BETA, 1],
  ["NodeTypeClassified", "node", BETA, 2],
  ["DocumentAttached", "node", BETA, 3],
  ["EdgeDeclared", "edge", EDGE, 1],
  ["DocumentAttached", "edge", EDGE, 2],
];

/** The node stream of the refused identity, and the pair of verdicts that replaces its class. */
const ACME = nodeStreamKey("acme");
const REFUSAL_THEN_UPGRADE = [
  ["NodeDeclared", "node", ACME, 1],
  ["NodeTypeRejected", "node", ACME, 2],
  ["DocumentAttached", "node", ACME, 3],
  ["DocumentAttached", "node", ACME, 4],
  ["NodeCorroborated", "node", ACME, 5],
  ["NodeTypeClassified", "node", ACME, 6],
];

/** Every event type this write path is allowed to state. No edge verdict event is among them. */
const VOCABULARY_IN_USE = [
  "NodeDeclared",
  "NodeTypeClassified",
  "NodeTypeRejected",
  "NodeCorroborated",
  "EdgeDeclared",
  "EdgeCorroborated",
  "DocumentAttached",
];

it.skipIf(skipped)(
  "states one declaration, one class and one attribution per node, and the same for the edge",
  async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, { label: "first", nodes: ENDPOINTS, edges: RELATING });

    expect(traceOf(await driver.eventsOf(stackId))).toEqual(FIRST_INGEST);
  },
);

/** The id the entity row of one identity actually carries, which is what `NodeDeclared` must name. */
async function storedEntityId(stackId: string, identityKey: string): Promise<string> {
  const rows = await inTransaction(probe.url, (tx) =>
    tx.execute<{ readonly id: string }>(sql`
      select id from ontology_entities where stack_id = ${stackId} and identity_key = ${identityKey}`),
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`the graph holds no entity "${identityKey}"`);
  return id;
}

it.skipIf(skipped)("carries the declaring document's own facts, not a merged value", async () => {
  const stackId = await driver.newStack();
  const { documentId } = await driver.writeDocument(stackId, {
    label: "first",
    nodes: ENDPOINTS,
    edges: RELATING,
  });

  const events = await driver.eventsOf(stackId);
  expect(events[0]?.payload).toEqual({
    eventType: "NodeDeclared",
    identityKey: "alpha",
    // S26: the id the command layer minted, bound into the row and stated here — the row's own value.
    id: await storedEntityId(stackId, "alpha"),
    name: "Alpha",
    type: "concept",
    description: "",
    confidence: 0.7,
    properties: {},
    documentId,
    class: { verdict: "accepted", reason: null, offending: null },
    // S25: the declaration states the model the INSERT bound, derived ONCE by the pass.
    extractedByModel: extractionModel(),
  });
  expect(events[2]?.payload).toEqual({
    eventType: "DocumentAttached",
    subject: { kind: "node", identityKey: "alpha" },
    documentId,
  });
});

it.skipIf(skipped)(
  "states nothing for a node a replayed document re-states, and corroborates the edge",
  async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, { label: "first", nodes: ENDPOINTS, edges: RELATING });
    const before = await driver.eventsOf(stackId);
    await driver.writeDocument(stackId, { label: "first", nodes: ENDPOINTS, edges: RELATING });
    const after = await driver.eventsOf(stackId);

    expect(before).toHaveLength(FIRST_INGEST.length);
    expect(traceOf(after.slice(before.length))).toEqual([["EdgeCorroborated", "edge", EDGE, 3]]);
  },
);

it.skipIf(skipped)(
  "corroborates a node from a second document, stating the incoming confidence",
  async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, { label: "first", nodes: ENDPOINTS, edges: RELATING });
    const before = await driver.eventsOf(stackId);
    const { documentId } = await driver.writeDocument(stackId, {
      label: "second",
      nodes: [node("Alpha")],
    });

    const appended = (await driver.eventsOf(stackId)).slice(before.length);
    expect(traceOf(appended)).toEqual([
      ["DocumentAttached", "node", ALPHA, 4],
      ["NodeCorroborated", "node", ALPHA, 5],
      ["NodeTypeClassified", "node", ALPHA, 6],
    ]);
    expect(appended[1]?.payload).toEqual({
      eventType: "NodeCorroborated",
      identityKey: "alpha",
      confidence: 0.7,
      description: "",
      documentId,
    });
  },
);

it.skipIf(skipped)(
  "states a refusal and then the upgrade that replaced it, as the class the row carries (R5)",
  async () => {
    const stackId = await driver.newStack();
    const refused = node("Acme", {
      type: "ALIEN",
      ontologyVerdict: "rejected",
      ontologyRejectionReason: "UNKNOWN_ENTITY_TYPE",
      ontologyOffendingType: "ALIEN",
    });
    await driver.writeDocument(stackId, { label: "first", nodes: [refused] });
    await driver.writeDocument(stackId, {
      label: "second",
      nodes: [node("Acme", { type: "COMPANY" })],
    });

    const events = await driver.eventsOf(stackId);
    expect(traceOf(events)).toEqual(REFUSAL_THEN_UPGRADE);
    expect(events[0]?.payload["class"]).toEqual({
      verdict: "rejected",
      reason: "UNKNOWN_ENTITY_TYPE",
      offending: "ALIEN",
    });
    expect(events[1]?.payload).toEqual({
      eventType: "NodeTypeRejected",
      identityKey: "acme",
      type: "ALIEN",
      reason: "UNKNOWN_ENTITY_TYPE",
    });
    expect(events[5]?.payload).toEqual({
      eventType: "NodeTypeClassified",
      identityKey: "acme",
      type: "COMPANY",
    });
  },
);

it.skipIf(skipped)("carries an edge's class on the edge event, and adds no edge verdict event", async () => {
  const stackId = await driver.newStack();
  const refused = edge("Alpha", "Beta", "RELATES_TO", {
    ontologyVerdict: "rejected",
    ontologyRejectionReason: "SUBJECT_TYPE_NOT_IN_DOMAIN",
    ontologyOffendingType: "PERSON",
  });
  await driver.writeDocument(stackId, { label: "one", nodes: ENDPOINTS, edges: [refused] });
  const before = await driver.eventsOf(stackId);
  await driver.writeDocument(stackId, { label: "one", nodes: ENDPOINTS, edges: RELATING });

  const appended = (await driver.eventsOf(stackId)).slice(before.length);
  expect(before[6]?.payload["class"]).toEqual({
    verdict: "rejected",
    reason: "SUBJECT_TYPE_NOT_IN_DOMAIN",
    offending: "PERSON",
  });
  expect(traceOf(appended)).toEqual([["EdgeCorroborated", "edge", EDGE, 3]]);
  expect(appended[0]?.payload["class"]).toEqual({ verdict: "accepted", reason: null, offending: null });
  const types = new Set((await driver.eventsOf(stackId)).map((event) => event.eventType));
  expect([...types].filter((type) => !VOCABULARY_IN_USE.includes(type))).toEqual([]);
});

it.skipIf(skipped)(
  "keeps the live read path serving the graph while the log is written beside it (S12)",
  async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, { label: "first", nodes: ENDPOINTS, edges: RELATING });

    const entities = await driver.entitiesOf(stackId);
    expect(entities.map((entity) => [entity.name, entity.type])).toEqual([
      ["Alpha", "concept"],
      ["Beta", "concept"],
    ]);
    expect((await driver.countsOf(stackId)).events).toBe(FIRST_INGEST.length);
  },
);
