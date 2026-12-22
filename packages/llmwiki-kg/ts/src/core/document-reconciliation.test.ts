/**
 * @file packages/llmwiki-kg/ts/src/core/document-reconciliation.test.ts
 * @description S4 as EVIDENCE: the shared per-document reconciliation detaches this document's stale
 * attributions and retires a node or edge only when NO other document still supports it.
 *
 * ## What each case measures, and why the numbers are read off the SERVED read
 *
 * A retirement is a mark on a kept row, so a test that only counted rows would pass for a delete. The
 * cases therefore read the graph back through `readStackGraph` — the public served read that splices
 * `retirementClause()` — so a retired edge or node is observed as ABSENT from what a caller is served
 * while its row is still there. The attribution rows are read off the tables because "only detach" is
 * a fact about `detached_at`, and the log is read back for `reason` and `actor` because those two are
 * log-only by design.
 */
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import type { ConsolidationRelationship } from "./document-consolidation.js";
import {
  NOTHING_SUPPORTED,
  edgeSubjectKey,
  reconcileDocumentAttributions,
} from "./document-reconciliation.js";
import type { ReconciliationAct, SupportedSubjects } from "./document-reconciliation.js";
import {
  edge,
  inTransaction,
  node,
  shadowFixtureContext,
} from "./kg-events/shadow-emission-harness.js";
import type { DocumentWrite } from "./kg-events/shadow-emission-harness.js";
import { readStackGraph } from "./stack_graph.js";

/** This process's database, the fixture driver and the skip gate, in one place. */
const context = await shadowFixtureContext(
  "The document-reconciliation suite needs a Postgres database.",
);
const { url, driver } = context;

afterAll(async () => {
  await context.dropFixtures();
});

/** The act the cases state unless one names another. */
const ACT: ReconciliationAct = { reason: "the source no longer states this", actor: "source-update" };

/** Document A: two nodes and the edge between them. */
const DOC_A: DocumentWrite = {
  label: "a",
  nodes: [node("Alpha"), node("Beta")],
  edges: [edge("Alpha", "Beta", "RELATES_TO")],
};

/** Document B: an unrelated subject, so it shares nothing A states. */
const DOC_B: DocumentWrite = { label: "b", nodes: [node("Gamma")] };

/** Document B corroborating A's edge slot: same two nodes, same claim. */
const DOC_B_SHARING: DocumentWrite = {
  label: "b",
  nodes: [node("Alpha"), node("Beta")],
  edges: [edge("Alpha", "Beta", "RELATES_TO")],
};

/** The edge key of `alpha RELATES_TO beta` with no force, as the reconciler expects it. */
const ALPHA_BETA_KEY = edgeSubjectKey({
  from: "alpha",
  to: "beta",
  type: "RELATES_TO",
  polarity: null,
  modality: null,
});

/** Both nodes supported, nothing about edges: the shape CAMINO 1 passes with a replaced edge set. */
function nodesOnly(...keys: string[]): SupportedSubjects {
  return { nodes: new Set(keys), edges: new Set() };
}

/** Document A with a third node and the two edges a case names, in the order it declares them. */
function docWithEdges(edges: readonly ConsolidationRelationship[]): DocumentWrite {
  return { label: "a", nodes: [node("Alpha"), node("Beta"), node("Gamma")], edges };
}

/** Run the reconciler in its own transaction, as the routes and the supersede path do. */
function reconcile(
  stackId: string,
  documentId: string,
  supported: SupportedSubjects,
  act: ReconciliationAct = ACT,
) {
  return inTransaction(url, (tx) =>
    reconcileDocumentAttributions(tx, stackId, documentId, supported, act),
  );
}

/** The graph the SERVED read answers: node labels and `from->to type` edges. */
async function servedGraph(stackId: string) {
  return inTransaction(url, async (tx) => {
    const result = await readStackGraph(tx, { stackId, minConfidence: 0, limit: 50 });
    if (!result.ok) throw new Error(`readStackGraph refused: ${result.error.body.detail}`);
    const labels = new Map(result.value.nodes.map((row) => [row.id, row.label]));
    return {
      nodes: result.value.nodes.map((row) => row.label),
      edges: result.value.edges.map(
        (row) => `${labels.get(row.source) ?? "?"}->${labels.get(row.target) ?? "?"} ${row.type}`,
      ),
    };
  });
}

/** One stored retirement event, as the log keeps it. */
type RetireEvent = { readonly eventType: string; readonly payload: Record<string, unknown> };

/** Every `NodeRetired` / `EdgeRetired` the Stack's log holds, in registration order. */
async function retirementEvents(stackId: string): Promise<readonly RetireEvent[]> {
  return inTransaction(url, (tx) =>
    tx.execute<RetireEvent>(sql`
      select event_type as "eventType", payload
      from public.graph_events
      where stack_id = ${stackId} and event_type in ('NodeRetired', 'EdgeRetired')
      order by seq
    `),
  );
}

/** How many events the Stack's whole log holds. */
async function eventCount(stackId: string): Promise<number> {
  const rows = await inTransaction(url, (tx) =>
    tx.execute<{ n: number }>(sql`
      select count(*)::int as n from public.graph_events where stack_id = ${stackId}
    `),
  );
  return rows[0]?.n ?? -1;
}

/** One attribution row, whether it belongs to a node or an edge, and whether it is closed. */
type AttributionRow = {
  readonly subject: string;
  readonly documentId: string;
  readonly detached: boolean;
};

/** Every node attribution in the Stack, ordered deterministically. */
async function nodeAttributions(stackId: string): Promise<readonly AttributionRow[]> {
  return inTransaction(url, (tx) =>
    tx.execute<AttributionRow>(sql`
      select entity.identity_key as subject, support.document_id as "documentId",
             (support.detached_at is not null) as detached
      from entity_source_documents support
      join ontology_entities entity on entity.id = support.entity_id
      where support.stack_id = ${stackId}
      order by subject, detached, "documentId"
    `),
  );
}

/** Every edge attribution, named by its claim rather than by a uuid. */
async function edgeAttributions(
  stackId: string,
): Promise<readonly (AttributionRow & { readonly claim: string })[]> {
  return inTransaction(url, (tx) =>
    tx.execute<AttributionRow & { claim: string }>(sql`
      select source_entity.identity_key || '->' || target_entity.identity_key || ' ' || edge.type
               as claim,
             support.document_id as "documentId",
             (support.detached_at is not null) as detached
      from relationship_source_documents support
      join ontology_relationships edge on edge.id = support.relationship_id
      join ontology_entities source_entity on source_entity.id = edge.from_entity_id
      join ontology_entities target_entity on target_entity.id = edge.to_entity_id
      where support.stack_id = ${stackId}
      order by claim, detached, "documentId"
    `),
  );
}

describe("S4 — an edge whose only live attribution is this document is retired", () => {
  it("emits EdgeRetired, keeps the row and stops serving it", async () => {
    const stackId = await driver.newStack();
    const a = await driver.writeDocument(stackId, DOC_A);
    await driver.writeDocument(stackId, DOC_B);

    const outcome = await reconcile(stackId, a.documentId, nodesOnly("alpha", "beta"));

    expect(outcome.retiredEdges).toEqual([
      { from: "alpha", to: "beta", type: "RELATES_TO", polarity: null, modality: null },
    ]);
    expect(outcome.retiredNodes).toEqual([]);
    expect(await servedGraph(stackId)).toEqual({
      nodes: ["Alpha", "Beta", "Gamma"],
      edges: [],
    });
    expect((await retirementEvents(stackId)).map((event) => event.eventType)).toEqual([
      "EdgeRetired",
    ]);
    expect(await edgeAttributions(stackId)).toEqual([
      { claim: "alpha->beta RELATES_TO", documentId: a.documentId, detached: true },
    ]);
  });

  it("names the retired edges in deterministic order", async () => {
    const stackId = await driver.newStack();
    const a = await driver.writeDocument(
      stackId,
      docWithEdges([edge("Alpha", "Gamma", "MENTIONS"), edge("Alpha", "Beta", "RELATES_TO")]),
    );

    const outcome = await reconcile(stackId, a.documentId, nodesOnly("alpha", "beta", "gamma"));

    expect(outcome.retiredEdges.map((row) => `${row.from}->${row.to} ${row.type}`)).toEqual([
      "alpha->beta RELATES_TO",
      "alpha->gamma MENTIONS",
    ]);
  });
});

describe("S4 — an edge shared with another document keeps living", () => {
  it("only closes this document's attribution and retires nothing", async () => {
    const stackId = await driver.newStack();
    const a = await driver.writeDocument(stackId, DOC_A);
    const b = await driver.writeDocument(stackId, DOC_B_SHARING);

    const outcome = await reconcile(stackId, a.documentId, nodesOnly("alpha", "beta"));

    expect(outcome.retiredEdges).toEqual([]);
    expect(outcome).toMatchObject({ detachedEdges: 1, detachedNodes: 0 });
    expect((await retirementEvents(stackId)).length).toBe(0);
    expect(await servedGraph(stackId)).toEqual({
      nodes: ["Alpha", "Beta"],
      edges: ["Alpha->Beta RELATES_TO"],
    });
    expect(await edgeAttributions(stackId)).toEqual([
      { claim: "alpha->beta RELATES_TO", documentId: b.documentId, detached: false },
      { claim: "alpha->beta RELATES_TO", documentId: a.documentId, detached: true },
    ]);
  });
});

describe("S4 — an edge the NEW content still supports is untouched", () => {
  it("retires only the unsupported edge and leaves the supported one open and served", async () => {
    const stackId = await driver.newStack();
    const a = await driver.writeDocument(
      stackId,
      docWithEdges([edge("Alpha", "Beta", "RELATES_TO"), edge("Alpha", "Gamma", "MENTIONS")]),
    );

    const outcome = await reconcile(stackId, a.documentId, {
      nodes: new Set(["alpha", "beta", "gamma"]),
      edges: new Set([ALPHA_BETA_KEY]),
    });

    expect(outcome.retiredEdges.map((row) => row.type)).toEqual(["MENTIONS"]);
    expect(await servedGraph(stackId)).toEqual({
      nodes: ["Alpha", "Beta", "Gamma"],
      edges: ["Alpha->Beta RELATES_TO"],
    });
    expect(await edgeAttributions(stackId)).toEqual([
      { claim: "alpha->beta RELATES_TO", documentId: a.documentId, detached: false },
      { claim: "alpha->gamma MENTIONS", documentId: a.documentId, detached: true },
    ]);
  });
});

describe("S4 — the same rule at node level", () => {
  it("retires a sole-attribution node and only detaches a node another document still states", async () => {
    const stackId = await driver.newStack();
    const a = await driver.writeDocument(stackId, {
      label: "a",
      nodes: [node("Alpha"), node("Beta")],
    });
    const b = await driver.writeDocument(stackId, { label: "b", nodes: [node("Beta")] });

    const outcome = await reconcile(stackId, a.documentId, NOTHING_SUPPORTED);

    expect(outcome.retiredNodes).toEqual(["alpha"]);
    expect(outcome.retiredEdges).toEqual([]);
    expect(await servedGraph(stackId)).toEqual({ nodes: ["Beta"], edges: [] });
    expect(await nodeAttributions(stackId)).toEqual([
      { subject: "alpha", documentId: a.documentId, detached: true },
      { subject: "beta", documentId: b.documentId, detached: false },
      { subject: "beta", documentId: a.documentId, detached: true },
    ]);
    expect((await retirementEvents(stackId)).map((event) => event.eventType)).toEqual([
      "NodeRetired",
    ]);
  });
});

describe("S4 — idempotence", () => {
  it("emits nothing and retires nothing new on a second run", async () => {
    const stackId = await driver.newStack();
    const a = await driver.writeDocument(stackId, DOC_A);
    await driver.writeDocument(stackId, DOC_B);

    const first = await reconcile(stackId, a.documentId, NOTHING_SUPPORTED);
    const eventsAfterFirst = await eventCount(stackId);
    const second = await reconcile(stackId, a.documentId, NOTHING_SUPPORTED);

    expect(first).toMatchObject({ detachedEdges: 1, detachedNodes: 2 });
    expect(first.retiredNodes).toEqual(["alpha", "beta"]);
    expect(second).toEqual({
      retiredEdges: [],
      retiredNodes: [],
      detachedEdges: 0,
      detachedNodes: 0,
    });
    expect(await eventCount(stackId)).toBe(eventsAfterFirst);
    expect((await retirementEvents(stackId)).length).toBe(3);
  });
});

describe("S4 — no other document's graph is touched", () => {
  it("leaves a sibling document's edge and attributions exactly as they were", async () => {
    const stackId = await driver.newStack();
    const a = await driver.writeDocument(stackId, DOC_A);
    const b = await driver.writeDocument(stackId, {
      label: "b",
      nodes: [node("Gamma"), node("Delta")],
      edges: [edge("Gamma", "Delta", "MENTIONS")],
    });

    await reconcile(stackId, a.documentId, NOTHING_SUPPORTED);

    expect(await servedGraph(stackId)).toEqual({
      nodes: ["Delta", "Gamma"],
      edges: ["Gamma->Delta MENTIONS"],
    });
    expect(await edgeAttributions(stackId)).toEqual([
      { claim: "alpha->beta RELATES_TO", documentId: a.documentId, detached: true },
      { claim: "gamma->delta MENTIONS", documentId: b.documentId, detached: false },
    ]);
    expect(
      (await nodeAttributions(stackId)).filter((row) => row.documentId === b.documentId),
    ).toEqual([
      { subject: "delta", documentId: b.documentId, detached: false },
      { subject: "gamma", documentId: b.documentId, detached: false },
    ]);
  });
});

describe("S4 — the act's reason and actor ride the retirement events", () => {
  it("records both on EdgeRetired and NodeRetired, log only", async () => {
    const stackId = await driver.newStack();
    const a = await driver.writeDocument(stackId, DOC_A);
    const act = { reason: "the replacement source dropped this claim", actor: "PUT /documents" };

    await reconcile(stackId, a.documentId, NOTHING_SUPPORTED, act);

    const events = await retirementEvents(stackId);
    expect(events.map((event) => event.eventType)).toEqual([
      "NodeRetired",
      "NodeRetired",
      "EdgeRetired",
    ]);
    for (const event of events) {
      expect(event.payload).toMatchObject(act);
    }
  });

  it("refuses a blank reason before writing anything", async () => {
    const stackId = await driver.newStack();
    const a = await driver.writeDocument(stackId, DOC_A);
    const before = await eventCount(stackId);

    await expect(
      reconcile(stackId, a.documentId, NOTHING_SUPPORTED, { reason: "  ", actor: "x" }),
    ).rejects.toThrow("document reconciliation requires a reason");

    expect(await eventCount(stackId)).toBe(before);
    expect(await servedGraph(stackId)).toEqual({
      nodes: ["Alpha", "Beta"],
      edges: ["Alpha->Beta RELATES_TO"],
    });
  });
});
