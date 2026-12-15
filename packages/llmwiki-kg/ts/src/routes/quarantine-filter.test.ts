/**
 * @file packages/llmwiki-kg/ts/src/routes/quarantine-filter.test.ts
 * @description S3's last clause: the rows an unresolved grave block names stop being served.
 *
 * ## What is driven
 *
 * The five surfaces an agent consults to reason — `query_stack`, `traverse_stack`,
 * `get_entities`, `GET /domain/kg/stacks/:stackId/graph` and `POST /aks/v1/context` — against one
 * Stack whose graph is held row by row. Every hold goes through the production writers
 * (`persistContradictionFindings`, then `resolveContradictionBlock`), so what is asserted is that a
 * REAL judgement's rows stop answering, not that a fixture's columns are read.
 *
 * ## Why the graph is seeded with an unrelated edge and an untouched entity
 *
 * A filter that empties every answer would pass a "the held row is gone" assertion. Each case
 * therefore states what must SURVIVE beside what must vanish, and the last one holds an entity no
 * edge touches, which is the difference between hiding a row and hiding a component.
 *
 * ## Why the no-block case pins a literal instead of comparing with itself
 *
 * The property that makes this change safe is that a Stack with no open block answers exactly what
 * it answered before the filter existed. A test that compared the answers of two runs would prove
 * only that the code is deterministic. The expectation below was therefore captured from the tree
 * that PREDATES the filter (base `b837a556`), and this file pins it unchanged.
 */
import { afterAll, beforeEach, expect, it, vi } from "vitest";

vi.mock("../core/retrieval.js", async () => (await import("./quarantine-seams.js")).retrievalSeam());
vi.mock("../core/llm_clients.js", async (importOriginal) =>
  (await import("./quarantine-seams.js")).llmSeam(await importOriginal()),
);

import { sql } from "drizzle-orm";

import type { AffectedRowInput } from "../core/contradiction/affected-rows.js";
import { database, state } from "./aks-harness.js";
import { withFixtureTenant } from "./fixture-tenant.js";
import {
  answerBlock,
  contextView,
  deleteSeededStacks,
  entityByName,
  getEntitiesText,
  graphView,
  holdRows,
  queryStackText,
  seedGraph,
  stopSurfaces,
  traverseStackText,
} from "./quarantine-harness.js";
import type { GraphView, QuarantineGraph } from "./quarantine-harness.js";

/** The database gate every case in this file shares. */
const skip = state.skipReason !== false;

/** The two rows the held cases name: `Quota Policy` and the edge that reaches it. */
function heldRows(graph: QuarantineGraph): readonly AffectedRowInput[] {
  return [
    { kind: "entity", rowId: graph.entities.quota },
    { kind: "relationship", rowId: graph.edges.has },
  ];
}

/** The render payload without its random ids: the shape a fixed expectation can pin. */
function pinnedGraph(view: GraphView): unknown {
  const labels = new Map(view.nodes.map((node) => [node.id, node.label]));
  return {
    node_count: view.node_count,
    edge_count: view.edge_count,
    truncated: view.truncated,
    nodes: view.nodes.map((node) => `${node.label} [${node.type}]`).sort(),
    edges: view.edges
      .map((edge) => `${labels.get(edge.source) ?? "?"} —[${edge.type}]→ ${labels.get(edge.target) ?? "?"}`)
      .sort(),
  };
}

beforeEach(async () => {
  if (!skip) await deleteSeededStacks();
});

afterAll(async () => {
  if (skip) return;
  await stopSurfaces();
  await deleteSeededStacks();
});

it.skipIf(skip)("hides a held entity and a held edge from query_stack", async () => {
  const graph = await seedGraph();
  await holdRows(graph, heldRows(graph));

  const text = await queryStackText(graph);

  expect(text).not.toContain("Quota Policy");
  expect(text).not.toContain("HAS");
  expect(text).toContain("Embedding Model");
  expect(text).toContain("Rate Limit");
  expect(text).toContain("USED_BY");
});

it.skipIf(skip)("stops crossing a held edge on traverse_stack and keeps the other branches", async () => {
  const graph = await seedGraph();
  await holdRows(graph, heldRows(graph));

  const text = await traverseStackText(graph);

  // `Quota Policy` was reachable only through the held edge, and the held edge is absent itself.
  expect(text).not.toContain("Quota Policy");
  expect(text).not.toContain("HAS");
  expect(text).toContain("Gateway —[USED_BY]→ Embedding Model");
  expect(text).toContain("Gateway —[LIMITS]→ Rate Limit");
});

it.skipIf(skip)("hides the held entity from the get_entities listing", async () => {
  const graph = await seedGraph();
  await holdRows(graph, heldRows(graph));

  const text = await getEntitiesText(graph);

  expect(text).not.toContain("Quota Policy");
  expect(text).toContain("Found 4 entities");
  expect(text).toContain("Rate Limit");
});

it.skipIf(skip)("drops the held node and the held edge from the render payload", async () => {
  const graph = await seedGraph();
  await holdRows(graph, heldRows(graph));

  const view = await graphView(graph);

  expect(view.nodes.map((node) => node.label)).toEqual([
    "Gateway",
    "Embedding Model",
    "Rate Limit",
    "Orphan",
  ]);
  expect(view.edges.map((edge) => edge.type)).toEqual(["USED_BY", "LIMITS"]);
  expect([view.node_count, view.edge_count]).toEqual([4, 2]);
});

it.skipIf(skip)("drops the held entity and the held edge from POST /aks/v1/context", async () => {
  const graph = await seedGraph();
  await holdRows(graph, heldRows(graph));

  const view = await contextView(graph);

  expect(view.entities).toEqual(["Embedding Model", "Gateway", "Orphan", "Rate Limit"]);
  expect(view.relationships).toEqual(["LIMITS", "USED_BY"]);
  expect(view.traversal_path).toEqual(["Embedding Model", "Gateway", "Orphan", "Rate Limit"]);
});

it.skipIf(skip)("serves the rows again on all five surfaces once the block is justified", async () => {
  const graph = await seedGraph();
  const token = await holdRows(graph, heldRows(graph));
  await answerBlock(graph, token, "justified");

  const [query, traverse, entities, view, context] = await Promise.all([
    queryStackText(graph),
    traverseStackText(graph),
    getEntitiesText(graph),
    graphView(graph),
    contextView(graph),
  ]);

  expect({
    query_stack: query,
    traverse_stack: traverse,
    get_entities: entities,
    graph: pinnedGraph(view),
    context,
  }).toEqual(PINNED_ANSWERS);
});

it.skipIf(skip)("keeps serving nothing on all five surfaces after the block is rejected", async () => {
  const graph = await seedGraph();
  const token = await holdRows(graph, heldRows(graph));
  await answerBlock(graph, token, "rejected");

  const [query, traverse, entities, view, context] = await Promise.all([
    queryStackText(graph),
    traverseStackText(graph),
    getEntitiesText(graph),
    graphView(graph),
    contextView(graph),
  ]);

  expect([query, traverse, entities].every((text) => !text.includes("Quota Policy"))).toBe(true);
  expect(view.nodes.map((node) => node.label)).not.toContain("Quota Policy");
  expect(context.entities).not.toContain("Quota Policy");
  expect(context.relationships).not.toContain("HAS");
});

/**
 * Overwrite one block's status with a value OUTSIDE this build's vocabulary.
 *
 * `kg_contradiction_blocks.status` carries no CHECK, deliberately (`db/schema.sql`: the closed
 * vocabulary lives in TypeScript, and a constraint over live rows is a migration failure waiting
 * for the first unexpected value an older derivation left). Its only writer,
 * `resolveContradictionBlock`, refuses anything outside the three, so the value has to be written
 * here directly — which is exactly the situation the predicate must survive in production.
 */
async function writeUnknownBlockStatus(graph: QuarantineGraph, status: string): Promise<void> {
  await withFixtureTenant(database(), { stackId: graph.stackId }, async (tx) => {
    await tx.execute(sql`
      update kg_contradiction_blocks set status = ${status} where stack_id = ${graph.stackId}
    `);
  });
}

it.skipIf(skip)("fails CLOSED on a block status this build does not know", async () => {
  const graph = await seedGraph();
  await holdRows(graph, heldRows(graph));
  // `escalated` is not one of `open | justified | rejected`. The predicate reads "not justified"
  // rather than "open or rejected" so that this row STAYS HIDDEN: a status this build cannot
  // interpret must never publish held content. Fails closed BY DESIGN, not by accident.
  await writeUnknownBlockStatus(graph, "escalated");

  const [entities, view] = await Promise.all([getEntitiesText(graph), graphView(graph)]);

  expect(entities).not.toContain("Quota Policy");
  expect(view.nodes.map((node) => node.label)).toEqual([
    "Gateway",
    "Embedding Model",
    "Rate Limit",
    "Orphan",
  ]);
  expect(view.edges.map((edge) => edge.type)).toEqual(["USED_BY", "LIMITS"]);
  expect([view.node_count, view.edge_count]).toEqual([4, 2]);
});

it.skipIf(skip)("hides an entity no edge touches and leaves every neighbour served", async () => {
  const graph = await seedGraph();
  // `Orphan` is the endpoint of no relationship, so this is a held ROW and not a held component.
  await holdRows(graph, [{ kind: "entity", rowId: graph.entities.orphan }]);

  const [entities, view] = await Promise.all([getEntitiesText(graph), graphView(graph)]);

  expect(entities).not.toContain("Orphan");
  expect(view.nodes.map((node) => node.label)).toEqual([
    "Gateway",
    "Embedding Model",
    "Rate Limit",
    "Quota Policy",
  ]);
  expect(view.edges.map((edge) => edge.type)).toEqual(["USED_BY", "HAS", "LIMITS"]);
});

it.skipIf(skip)("refuses a held entity by name, which is where the walk anchors itself", async () => {
  const graph = await seedGraph();
  await holdRows(graph, [{ kind: "entity", rowId: graph.entities.quota }]);

  const lookup = await entityByName(graph, "Quota Policy");
  const anchored = await traverseStackText(graph, "Quota Policy", 1);

  expect(lookup.status).toBe(404);
  expect(lookup.body).toEqual({ detail: "Entity 'Quota Policy' not found in Stack" });
  expect(anchored).toContain("Entity 'Quota Policy' not found in Stack");
});

it.skipIf(skip)("answers exactly what it answered before this change while nothing is held", async () => {
  const graph = await seedGraph();

  const answers = {
    query_stack: await queryStackText(graph),
    traverse_stack: await traverseStackText(graph),
    get_entities: await getEntitiesText(graph),
    graph: pinnedGraph(await graphView(graph)),
    context: await contextView(graph),
  };

  expect(answers).toEqual(PINNED_ANSWERS);
});

/**
 * What the five surfaces answered on the tree that predates the quarantine filter.
 *
 * Captured by running the body of the last case against base `b837a556`, where no read path knows
 * the two quarantine tables. Nothing here is produced by the filter, and nothing is derived from
 * the code under test: it is the pre-change answer, frozen.
 */
const PINNED_ANSWERS = {
  query_stack:
    "Query: how are refunds handled?\nConfidence: HIGH\nReasoning: every compiled entity\n\n" +
    "Relevant entities (5):\n  • Embedding Model [TECHNOLOGY, conf 0.60]\n  • Gateway [SYSTEM, conf 0.90]\n" +
    "  • Orphan [CONCEPT, conf 0.20]\n  • Quota Policy [CONCEPT, conf 0.30]\n  • Rate Limit [CONCEPT, conf 0.40]\n\n" +
    "Relationships (3):\n  • Embedding Model —[HAS]→ Quota Policy\n  • Gateway —[LIMITS]→ Rate Limit\n" +
    "  • Gateway —[USED_BY]→ Embedding Model",
  traverse_stack:
    "Traversal from: Gateway\nMax depth: 3\nEntities reached: 4\n\nPath (3 steps):\n" +
    "  • Gateway —[USED_BY]→ Embedding Model (depth 1, conf 0.75)\n" +
    "  • Gateway —[LIMITS]→ Rate Limit (depth 1, conf 0.35)\n" +
    "    • Embedding Model —[HAS]→ Quota Policy (depth 2, conf 0.55)",
  get_entities:
    "Found 5 entities:\n\n• Gateway [SYSTEM, conf 0.90] ✓\n• Embedding Model [TECHNOLOGY, conf 0.60] ✓\n" +
    "• Rate Limit [CONCEPT, conf 0.40] ✓\n• Quota Policy [CONCEPT, conf 0.30] ✓\n• Orphan [CONCEPT, conf 0.20] ✓",
  graph: {
    node_count: 5,
    edge_count: 3,
    truncated: false,
    nodes: [
      "Embedding Model [TECHNOLOGY]",
      "Gateway [SYSTEM]",
      "Orphan [CONCEPT]",
      "Quota Policy [CONCEPT]",
      "Rate Limit [CONCEPT]",
    ],
    edges: [
      "Embedding Model —[HAS]→ Quota Policy",
      "Gateway —[LIMITS]→ Rate Limit",
      "Gateway —[USED_BY]→ Embedding Model",
    ],
  },
  context: {
    entities: ["Embedding Model", "Gateway", "Orphan", "Quota Policy", "Rate Limit"],
    relationships: ["HAS", "LIMITS", "USED_BY"],
    traversal_path: ["Embedding Model", "Gateway", "Orphan", "Quota Policy", "Rate Limit"],
  },
} as const;
