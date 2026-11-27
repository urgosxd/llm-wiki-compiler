/**
 * @file packages/llmwiki-kg/ts/src/core/stack_graph.ts
 * @description Reads one Stack's knowledge graph as a node-link payload.
 *
 * ## Why this module exists
 *
 * The KG dimension writes `ontology_entities` and `ontology_relationships`, and
 * every existing read path returns them in the **AKS** shape: an entity carries a
 * nested `source` block, an edge is keyed by `from_entity_id` / `to_entity_id`.
 * That shape is measured against the Python oracle and cannot move. A renderer,
 * though, wants `nodes` and `edges` with `source` / `target`, and a client that
 * adapts the bundle by hand re-implements the same projection once per consumer.
 *
 * So the projection lives here, once, on the server: the same rows, reshaped for
 * drawing, and nothing else.
 *
 * ## This is an extension, not a port
 *
 * Unlike `dto.ts`, which mirrors `app/models/api.py` field for field, this
 * response has no Python counterpart, so there is no oracle to measure against.
 * That is why the schemas below are plain Zod instead of the `pydantic*`
 * primitives: those exist to reproduce Pydantic's *error* vocabulary, and no
 * caller compares this endpoint's validation against FastAPI.
 *
 * ## Graph invariants the payload guarantees
 *
 * 1. **An edge never dangles.** Edges are selected by endpoint survival, so a
 *    truncated or filtered-out node cannot leave an edge pointing at an id the
 *    caller does not have. A renderer can therefore draw every edge it receives.
 * 2. **`truncated` means "there was more", never "the data is unreliable".** It
 *    is true only when the entity count exceeded `limit`; a `min_confidence`
 *    filter that removes rows is a filter, not a truncation.
 * 3. **Counts describe the payload, not the Stack.** `node_count` and
 *    `edge_count` are what this response carries, so they always equal the array
 *    lengths above them. A caller wanting Stack-wide totals asks the export.
 */

import { sql } from "drizzle-orm";
import { z } from "zod";

import {
  ONTOLOGY_CLASS_COLUMNS,
  ontologyClassification,
  toPostgresArrayLiteral,
} from "./aks_serializers.js";
import type { OntologyClassColumns } from "./aks_serializers.js";
import { quarantineClause } from "./lint/contradiction-quarantine-filter.js";
import { retirementClause } from "./retirement-filter.js";
import { resolveStackAuthority } from "./stack-authority.js";
import type { Database } from "../db.js";
import { AKSClassification } from "../dto.js";
import type { ApiError } from "../errors.js";

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

/**
 * One drawable entity.
 *
 * `label` rather than `name`, and `id`/`source`/`target` rather than
 * `from_entity_id`/`to_entity_id`: this is the vocabulary of node-link data, and
 * a renderer should not have to know that the rows came from an ontology table.
 *
 * `ontology_classification` is the same three-field block the AKS models carry, on
 * purpose: a renderer that draws a refused node as an ordinary one is drawing a claim
 * the ontology did not make, and the class is what lets it tell them apart without
 * asking a second endpoint.
 */
export const StackGraphNode = z.object({
  id: z.uuid(),
  label: z.string(),
  type: z.string(),
  confidence: z.number(),
  verified: z.boolean(),
  properties: z.record(z.string(), z.unknown()),
  ontology_classification: AKSClassification,
});

/** One drawable relationship: a directed edge between two node ids. */
export const StackGraphEdge = z.object({
  id: z.uuid(),
  source: z.uuid(),
  target: z.uuid(),
  type: z.string(),
  confidence: z.number(),
  verified: z.boolean(),
  ontology_classification: AKSClassification,
});

/** The whole payload. Declaration order is the JSON key order. */
export const StackGraph = z.object({
  stack_id: z.uuid(),
  node_count: z.number().int(),
  edge_count: z.number().int(),
  truncated: z.boolean(),
  nodes: z.array(StackGraphNode),
  edges: z.array(StackGraphEdge),
});

export type StackGraphDto = z.infer<typeof StackGraph>;

// ---------------------------------------------------------------------------
// Row shapes
// ---------------------------------------------------------------------------

/** An `ontology_entities` row as this module selects it. */
type NodeRow = OntologyClassColumns & {
  id: string;
  name: string;
  type: string;
  properties: unknown;
  confidence: number;
  verified: boolean;
};

/** An `ontology_relationships` row as this module selects it. */
type EdgeRow = OntologyClassColumns & {
  id: string;
  from_entity_id: string;
  to_entity_id: string;
  type: string;
  confidence: number;
  verified: boolean;
};

/** What a caller may narrow. `stackId` has already been validated as a UUID. */
export interface StackGraphRequest {
  readonly stackId: string;
  /** Inclusive lower bound on entity confidence, in `[0, 1]`. */
  readonly minConfidence: number;
  /** Maximum number of nodes; edges follow their endpoints. */
  readonly limit: number;
  /**
   * When `true`, nodes and edges the ontology REJECTED are omitted.
   *
   * The default is the wide graph, and `min_confidence` is not a substitute for this:
   * it bounds confidence on NODES only and carries no meaning about validity. Optional
   * so a caller that predates the flag keeps the payload it always got.
   */
  readonly acceptedOnly?: boolean;
}

/** A payload, or the error the transport should render instead. */
export type StackGraphResult =
  | { readonly ok: true; readonly value: StackGraphDto }
  | { readonly ok: false; readonly error: ApiError };

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

/**
 * Columns every node read selects.
 *
 * `description` and the provenance columns are deliberately absent: a renderer
 * draws a label, a type and a weight, and the rest would inflate every payload
 * for callers that never look at it. A caller needing them reads `/aks/v1`.
 */
const NODE_COLUMNS = `id, name, type, properties, confidence, verified, ${ONTOLOGY_CLASS_COLUMNS}`;

/** Columns every edge read selects. */
const EDGE_COLUMNS = `id, from_entity_id, to_entity_id, type, confidence, verified, ${ONTOLOGY_CLASS_COLUMNS}`;

/** True when `value` is a plain JSON object, which is what `properties` must be. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The ontology-verdict predicate, or nothing at all for the wide default.
 *
 * Both tables use this one fragment: the node reads and the edge reads filter the
 * same column, so a caller that narrows gets a graph whose nodes AND edges are the
 * accepted ones. Returning `sql.empty()` on the default keeps the statement — and
 * therefore the payload — identical to the one this module produced before the flag
 * existed.
 *
 * @param acceptedOnly - The caller's flag; absent and `false` are the same answer.
 * @returns The conjunction to splice in, or an empty fragment.
 */
function verdictClause(acceptedOnly: boolean | undefined): ReturnType<typeof sql> {
  return acceptedOnly === true ? sql`and ontology_verdict = 'accepted'` : sql.empty();
}

/**
 * Counts the entities a filter selects, ignoring `limit`.
 *
 * A separate statement rather than `rows.length === limit`, because those two
 * agree only by accident: at exactly `limit` matching rows the page is complete
 * and `truncated` must be false, while one more row makes it true. Comparing the
 * count is the only reading that distinguishes them.
 */
async function countNodes(
  tx: Database,
  stackId: string,
  minConfidence: number,
  acceptedOnly: boolean | undefined,
): Promise<number> {
  const rows = await tx.execute<{ total: number }>(sql`
    select count(*)::int as total
    from ontology_entities
    where stack_id = ${stackId}
      and confidence >= ${minConfidence}
      ${verdictClause(acceptedOnly)}
      ${quarantineClause(stackId, "entity")}
      ${retirementClause()}
  `);
  return rows[0]?.total ?? 0;
}

/**
 * Loads at most `limit` nodes, most confident first.
 *
 * `order by confidence desc, name` is the same deterministic order
 * `/aks/v1/entities` uses, and it matters more here than there: which nodes
 * survive truncation decides which edges survive with them, so an unstable order
 * would make two identical requests return two different graphs. `id` is the final
 * tie-break because `name` alone stopped being unique once the open-classification
 * schema replaced `unique (stack_id, name)` with the identity key: two homonyms may
 * now share a name, and without `id` the truncation boundary would silently depend
 * on the plan for exactly those rows.
 */
async function loadNodes(
  tx: Database,
  stackId: string,
  minConfidence: number,
  limit: number,
  acceptedOnly: boolean | undefined,
): Promise<NodeRow[]> {
  return tx.execute<NodeRow>(sql`
    select ${sql.raw(NODE_COLUMNS)}
    from ontology_entities
    where stack_id = ${stackId}
      and confidence >= ${minConfidence}
      ${verdictClause(acceptedOnly)}
      ${quarantineClause(stackId, "entity")}
      ${retirementClause()}
    order by confidence desc, name, id
    limit ${limit}
  `);
}

/**
 * Loads the edges whose **both** endpoints are in `nodeIds`.
 *
 * Filtering on both ends is what makes the "no dangling edge" guarantee hold.
 * It also means an edge is dropped when either endpoint was truncated away,
 * which is the intended reading: an edge to a node the caller cannot draw is not
 * drawable data. `nodeIds` empty short-circuits so the statement never builds an
 * `any({})` literal.
 *
 * The ORDER BY is the same determinism argument as {@link loadNodes}, applied to
 * edges: this statement had none, so the edge list (and therefore `edges[0]`, which
 * the graph suite reads) was whatever plan Postgres picked. The open-classification
 * migration added `unique_edge_identity_per_stack`, changed that plan, and silently
 * reordered the graph response.
 *
 * `confidence desc` leads for the same reason it leads on nodes: this is a rendered
 * graph, and the most confident edge is the one a reader should see first. The
 * remaining keys make it a TOTAL order — `(type, from, to)` is unique inside a Stack
 * because `unique_edge_per_stack` already forbids a repeated triple.
 */
async function loadEdges(
  tx: Database,
  stackId: string,
  nodeIds: readonly string[],
  acceptedOnly: boolean | undefined,
): Promise<EdgeRow[]> {
  if (nodeIds.length === 0) return [];
  return tx.execute<EdgeRow>(sql`
    select ${sql.raw(EDGE_COLUMNS)}
    from ontology_relationships
    where stack_id = ${stackId}
      and from_entity_id = any(${toPostgresArrayLiteral(nodeIds)}::uuid[])
      and to_entity_id = any(${toPostgresArrayLiteral(nodeIds)}::uuid[])
      ${verdictClause(acceptedOnly)}
      ${quarantineClause(stackId, "relationship")}
      ${retirementClause()}
    order by confidence desc, type, from_entity_id, to_entity_id
  `);
}

// ---------------------------------------------------------------------------
// Projections
// ---------------------------------------------------------------------------

/**
 * Maps an entity row onto a node.
 *
 * `properties` falls back to `{}` for SQL NULL, the same rule `rowToEntity`
 * applies: a node whose `properties` were `null` would force every renderer to
 * null-check a field the column defaults to an empty object anyway.
 *
 * The ontology block is stated EXPLICITLY from the row, never left to the schema's
 * default, so a refused node cannot reach a renderer labelled as accepted.
 */
function rowToNode(row: NodeRow): StackGraphDto["nodes"][number] {
  return {
    id: row.id,
    label: row.name,
    type: row.type,
    confidence: Number(row.confidence),
    verified: Boolean(row.verified),
    properties: isPlainObject(row.properties) ? row.properties : {},
    ontology_classification: ontologyClassification(row),
  };
}

/** Maps a relationship row onto an edge. */
function rowToEdge(row: EdgeRow): StackGraphDto["edges"][number] {
  return {
    id: row.id,
    source: row.from_entity_id,
    target: row.to_entity_id,
    type: row.type,
    confidence: Number(row.confidence),
    verified: Boolean(row.verified),
    ontology_classification: ontologyClassification(row),
  };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Reads one Stack's graph, filtered and bounded.
 *
 * The Stack is resolved first, which under row-level security is also what binds
 * the tenant: an unknown id therefore produces its 404 from the same resolver
 * every other Stack route uses, rather than from a guard here that could
 * disagree with it.
 *
 * Everything after resolution runs inside the caller's transaction, so the count,
 * the page and the edges describe one consistent snapshot — without that, a
 * concurrent ingest between the count and the page would report `truncated: true`
 * on a graph that is complete.
 *
 * @param tx - Request transaction, tenant unbound until resolution runs.
 * @param request - A validated Stack id plus the two narrowing bounds.
 * @returns The payload, or the resolver's error for the transport to render.
 */
export async function readStackGraph(
  tx: Database,
  request: StackGraphRequest,
): Promise<StackGraphResult> {
  const resolved = await resolveStackAuthority(tx, { stackId: request.stackId, domain: null });
  if (!resolved.ok) return { ok: false, error: resolved.error };

  const stackId = resolved.stack.id;
  const total = await countNodes(tx, stackId, request.minConfidence, request.acceptedOnly);
  const nodeRows = await loadNodes(
    tx,
    stackId,
    request.minConfidence,
    request.limit,
    request.acceptedOnly,
  );
  const edgeRows = await loadEdges(
    tx,
    stackId,
    nodeRows.map((row) => row.id),
    request.acceptedOnly,
  );

  // Parsed, not hand-built: the schema fixes key order, so the wire contract is
  // declared in exactly one place instead of being implied by this literal.
  const value = StackGraph.parse({
    stack_id: stackId,
    node_count: nodeRows.length,
    edge_count: edgeRows.length,
    truncated: total > nodeRows.length,
    nodes: nodeRows.map(rowToNode),
    edges: edgeRows.map(rowToEdge),
  });

  return { ok: true, value };
}
