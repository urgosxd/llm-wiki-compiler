/**
 * @file packages/llmwiki-kg/ts/src/routes/quarantine-harness.ts
 * @description The graph, the held rows and the five surfaces `quarantine-filter.test.ts` drives.
 *
 * Not a test file, so the runner does not collect it.
 *
 * ## Why this graph is seeded here instead of reusing `createFixture`
 *
 * The shared AKS fixture is a chain of three entities, and a quarantine case needs rows that can
 * disappear WITHOUT taking the rest of the answer with them: a held entity at the end of a held edge,
 * an unrelated edge to stay in the same answer, and one entity no edge touches (the per-row
 * property). A chain cannot express the third, and a middle node of a chain cannot be held without
 * emptying every answer it appears in.
 *
 * ## Why every hold goes through the production writers
 *
 * `persistContradictionFindings` is what records a finding, its affected rows and the block a grave
 * judgement opens; `resolveContradictionBlock` is what answers the block. A fixture that inserted
 * those rows directly would prove the predicate reads columns the test wrote, not that a real
 * judgement's rows stop being served.
 *
 * ## Why the three MCP surfaces reach their own API over a socket
 *
 * `query_stack`, `traverse_stack` and `get_entities` are HTTP clients of this server, so a tool
 * result can only be held back by the route they call. Both halves therefore run for real: the same
 * `Express` app on an ephemeral `127.0.0.1` port, and the same tool entry point a client uses.
 */
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { sql } from "drizzle-orm";
import type { Express } from "express";
import request from "supertest";

import type { AffectedRowInput } from "../core/contradiction/affected-rows.js";
import { contradictionEvidenceFingerprint } from "../core/lint/contradiction-evidence.js";
import { persistContradictionFindings } from "../core/lint/contradiction-store.js";
import type { ContradictionFindingInput } from "../core/lint/contradiction-store.js";
import { resolveContradictionBlock } from "../core/lint/contradiction-quarantine-store.js";
import type { ContradictionBlockResolution } from "../core/lint/contradiction-quarantine-store.js";
import type { Database } from "../db.js";
import { callTool } from "../mcp.js";
import { createTestApp, database } from "./aks-harness.js";
import { FixtureStacks, withFixtureTenant } from "./fixture-tenant.js";

/** The entities one seeded Stack holds; `orphan` is touched by no relationship. */
export interface QuarantineEntities {
  readonly gateway: string;
  readonly model: string;
  readonly limit: string;
  readonly quota: string;
  readonly orphan: string;
}

/** The three edges between them: one to hold, two to leave alone. */
export interface QuarantineEdges {
  readonly uses: string;
  readonly has: string;
  readonly limits: string;
}

/** One seeded Stack, ready to be held row by row. */
export interface QuarantineGraph {
  readonly stackId: string;
  readonly entities: QuarantineEntities;
  readonly edges: QuarantineEdges;
}

/** Stacks this file created, for per-tenant cleanup. */
const fixtureStacks = new FixtureStacks();

/** One entity row, named and weighted so the payload's order is stated rather than inherited. */
interface EntitySeed {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly confidence: number;
}

/** The five entities and the weights the answer's ordering keys on. */
function entitySeeds(ids: QuarantineEntities): readonly EntitySeed[] {
  return [
    { id: ids.gateway, name: "Gateway", type: "SYSTEM", confidence: 0.9 },
    { id: ids.model, name: "Embedding Model", type: "TECHNOLOGY", confidence: 0.6 },
    { id: ids.limit, name: "Rate Limit", type: "CONCEPT", confidence: 0.4 },
    { id: ids.quota, name: "Quota Policy", type: "CONCEPT", confidence: 0.3 },
    { id: ids.orphan, name: "Orphan", type: "CONCEPT", confidence: 0.2 },
  ];
}

/** Insert the Stack row itself, which every child row scopes to. */
async function insertStack(tx: Database, stackId: string, domain: string): Promise<void> {
  await tx.execute(sql`
    insert into stacks (id, name, domain, description, scope, compilation_strategy)
    values (${stackId}, ${"quarantine filter"}, ${domain}, ${"quarantine fixture"}, ${"stack"}, ${"incremental"})
  `);
}

/** Insert the five entities, in one statement, with the weights above. */
async function insertEntities(
  tx: Database,
  stackId: string,
  seeds: readonly EntitySeed[],
): Promise<void> {
  for (const seed of seeds) {
    await tx.execute(sql`
      insert into ontology_entities (
        id, stack_id, name, type, description, properties, confidence,
        verified, extracted_by_model, source_kind, pipeline
      )
      values (
        ${seed.id}, ${stackId}, ${seed.name}, ${seed.type}, ${null}, ${"{}"}::jsonb,
        ${seed.confidence}, ${true}, ${"model-a"}, ${"document"}, ${"llamaindex-schema-extraction"}
      )
    `);
  }
}

/** Insert the three edges, so one answer can hold one and still carry the others. */
async function insertEdges(tx: Database, graph: QuarantineGraph): Promise<void> {
  const { stackId, entities, edges } = graph;
  await tx.execute(sql`
    insert into ontology_relationships (
      id, stack_id, from_entity_id, to_entity_id, type, description,
      confidence, verified, extracted_by_model, source_kind, pipeline
    )
    values
      (${edges.uses}, ${stackId}, ${entities.gateway}, ${entities.model}, ${"USED_BY"},
       ${null}, ${0.75}, ${false}, ${"model-a"}, ${"document"}, ${"llamaindex-schema-extraction"}),
      (${edges.has}, ${stackId}, ${entities.model}, ${entities.quota}, ${"HAS"},
       ${null}, ${0.55}, ${false}, ${"model-a"}, ${"document"}, ${"llamaindex-schema-extraction"}),
      (${edges.limits}, ${stackId}, ${entities.gateway}, ${entities.limit}, ${"LIMITS"},
       ${null}, ${0.35}, ${true}, ${"model-b"}, ${"document"}, ${"llamaindex-schema-extraction"})
  `);
}

/** One fresh Stack holding the five entities and the three edges. */
export async function seedGraph(): Promise<QuarantineGraph> {
  const graph: QuarantineGraph = {
    stackId: randomUUID(),
    entities: {
      gateway: randomUUID(),
      model: randomUUID(),
      limit: randomUUID(),
      quota: randomUUID(),
      orphan: randomUUID(),
    },
    edges: { uses: randomUUID(), has: randomUUID(), limits: randomUUID() },
  };
  const domain = `quarantine-${graph.stackId.slice(0, 8)}`;
  await withFixtureTenant(database(), { stackId: graph.stackId, domain }, async (tx) => {
    await insertStack(tx, graph.stackId, domain);
    await insertEntities(tx, graph.stackId, entitySeeds(graph.entities));
    await insertEdges(tx, graph);
  });
  fixtureStacks.add(graph.stackId);
  return graph;
}

/** Delete every Stack this file created, with each tenant bound. */
export async function deleteSeededStacks(): Promise<void> {
  await fixtureStacks.deleteAll(database());
}

/** One finding naming exactly `rows`, grave enough that answering it is what lifts the hold. */
function heldFinding(rows: readonly AffectedRowInput[]): ContradictionFindingInput {
  const id = `kgf:${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  return {
    id,
    rule: "kg.semantic-contradiction",
    severity: "error",
    threat: "HIGH",
    tier: "provider-judgement",
    class: rows[0]?.kind === "entity" ? "entity" : "relationship",
    subject: "cita",
    message: `the classifier judged the assertions behind ${id} contradictory`,
    affectedRows: rows,
  };
}

/**
 * Record one grave finding over `rows` and open the block that holds them.
 *
 * @param graph - The Stack the rows belong to.
 * @param rows - The stored rows the judgement names; the block is opened for all of them at once.
 * @returns The `res_` token the hold is answered with.
 */
export async function holdRows(
  graph: QuarantineGraph,
  rows: readonly AffectedRowInput[],
): Promise<string> {
  const finding = heldFinding(rows);
  const stored = await withFixtureTenant(database(), { stackId: graph.stackId }, async (tx) =>
    persistContradictionFindings(
      tx,
      graph.stackId,
      [finding],
      contradictionEvidenceFingerprint({
        stackId: graph.stackId,
        touchedEntityIds: [],
        writtenRelationships: 0,
      }),
    ),
  );
  const [block] = stored.openBlocks;
  if (block === undefined) throw new Error("the grave finding opened no block");
  return block.token;
}

/** Answer one block, which is the only thing that changes what a surface serves. */
export async function answerBlock(
  graph: QuarantineGraph,
  token: string,
  resolution: ContradictionBlockResolution,
): Promise<void> {
  await withFixtureTenant(database(), { stackId: graph.stackId }, async (tx) => {
    const outcome = await resolveContradictionBlock(
      tx,
      graph.stackId,
      token,
      resolution,
      "the harness answered this block to test what it unblocks",
      "harness@example.test",
    );
    if (outcome.kind !== "resolved") throw new Error(`block not resolved: ${outcome.kind}`);
  });
}

/** The app under test, and the socket its own MCP tools reach it on. */
interface Listening {
  readonly app: Express;
  readonly server: Server;
  readonly baseUrl: string;
}

let listening: Listening | undefined;

/** Boot the app once per test file, on an ephemeral loopback port. */
async function startSurfaces(): Promise<Listening> {
  if (listening !== undefined) return listening;
  const app = createTestApp();
  const server = createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  listening = { app, server, baseUrl: `http://127.0.0.1:${String(port)}` };
  return listening;
}

/** Stop the socket this file opened, so the runner can exit. */
export async function stopSurfaces(): Promise<void> {
  if (listening === undefined) return;
  const { server } = listening;
  listening = undefined;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
}

/** One MCP tool result's single text block, which every graph tool answers with. */
function mcpText(result: unknown): string {
  const content = (result as { content?: readonly { text?: string }[] }).content;
  const [first] = content ?? [];
  if (first?.text === undefined) throw new Error("expected one text content block");
  return first.text;
}

/** `query_stack` — the MCP face of `POST /aks/v1/context`. */
export async function queryStackText(graph: QuarantineGraph): Promise<string> {
  const { baseUrl } = await startSurfaces();
  return mcpText(
    await callTool(
      "query_stack",
      { query: "how are refunds handled?", stackId: graph.stackId, max_entities: 8 },
      { baseUrl },
    ),
  );
}

/** `traverse_stack` — the MCP face of `GET /aks/v1/traverse`, walking from `start` (default `Gateway`). */
export async function traverseStackText(
  graph: QuarantineGraph,
  start = "Gateway",
  maxDepth = 3,
): Promise<string> {
  const { baseUrl } = await startSurfaces();
  return mcpText(
    await callTool(
      "traverse_stack",
      { start, stackId: graph.stackId, max_depth: maxDepth },
      { baseUrl },
    ),
  );
}

/**
 * `GET /aks/v1/entities/:name` — the one-entity lookup, as its status and body.
 *
 * The lookup is the walk's own anchor resolution (`pickEntityIdByName`), so a held entity has to be
 * absent here for `traverse_stack` to be honest about a start it cannot serve.
 */
export async function entityByName(
  graph: QuarantineGraph,
  name: string,
): Promise<{ readonly status: number; readonly body: unknown }> {
  const { app } = await startSurfaces();
  const response = await request(app)
    .get("/aks/v1/entities/" + encodeURIComponent(name))
    .query({ stackId: graph.stackId });
  return { status: response.status, body: response.body as unknown };
}

/** `get_entities` — the MCP face of `GET /aks/v1/entities`. */
export async function getEntitiesText(graph: QuarantineGraph): Promise<string> {
  const { baseUrl } = await startSurfaces();
  return mcpText(
    await callTool("get_entities", { stackId: graph.stackId, limit: 100 }, { baseUrl }),
  );
}

/** One node of the render payload, reduced to what a renderer draws. */
export interface GraphNodeView {
  readonly id: string;
  readonly label: string;
  readonly type: string;
}

/** One edge of the render payload, reduced to its endpoints and type. */
export interface GraphEdgeView {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly type: string;
}

/** The render payload as a client reads it, its two busy arrays reduced. */
export interface GraphView {
  readonly node_count: number;
  readonly edge_count: number;
  readonly truncated: boolean;
  readonly nodes: readonly GraphNodeView[];
  readonly edges: readonly GraphEdgeView[];
}

/** `GET /domain/kg/stacks/:stackId/graph` — the render payload. */
export async function graphView(graph: QuarantineGraph): Promise<GraphView> {
  const { app } = await startSurfaces();
  const response = await request(app)
    .get(`/domain/kg/stacks/${graph.stackId}/graph`)
    .expect(200);
  const body = response.body as {
    node_count: number;
    edge_count: number;
    truncated: boolean;
    nodes: GraphNodeView[];
    edges: GraphEdgeView[];
  };
  return {
    node_count: body.node_count,
    edge_count: body.edge_count,
    truncated: body.truncated,
    nodes: body.nodes.map((node) => ({ id: node.id, label: node.label, type: node.type })),
    edges: body.edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      type: edge.type,
    })),
  };
}

/** What the context answer publishes: the entity names and the edge types between them. */
export interface ContextView {
  readonly entities: readonly string[];
  readonly relationships: readonly string[];
  readonly traversal_path: readonly string[];
}

/** `POST /aks/v1/context` — retrieval and the model's selection are stubbed by the test file. */
export async function contextView(graph: QuarantineGraph): Promise<ContextView> {
  const { app } = await startSurfaces();
  const response = await request(app)
    .post("/aks/v1/context")
    .send({ query: "how are refunds handled?", stackId: graph.stackId })
    .expect(200);
  const body = response.body as {
    entities: { name: string }[];
    relationships: { type: string }[];
    traversal_path: string[];
  };
  return {
    entities: body.entities.map((entity) => entity.name),
    relationships: body.relationships.map((relationship) => relationship.type),
    traversal_path: body.traversal_path,
  };
}
