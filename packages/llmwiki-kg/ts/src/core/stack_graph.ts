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
 * 4. **A served edge says whether it was JUDGED contradictory, and nothing weaker.**
 *    `contested` is an assertion and only `contested` is: an edge with no evaluation
 *    behind it reads `unknown`, never "clean", because nothing in this tree can tell
 *    "never considered" from "considered and found compatible". See
 *    {@link StackGraphEdgeMark}.
 * 5. **A withheld row is announced, not explained away.** `withheld` reports how many
 *    rows of each kind the Stack holds under a non-justified block and which judgements
 *    hold them — Stack-wide, never a per-page diff — and it never names a row. Absence
 *    stops being silent; it does not become a disclosure.
 */

import { sql } from "drizzle-orm";
import { z } from "zod";

import {
  ONTOLOGY_CLASS_COLUMNS,
  ontologyClassification,
  toPostgresArrayLiteral,
} from "./aks_serializers.js";
import type { OntologyClassColumns } from "./aks_serializers.js";
import { CONTRADICTORY_CLASSIFICATIONS } from "./contradiction/severity.js";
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

/**
 * What one judgement asserts about a served edge, as a NAMED state rather than a flag.
 *
 * `contested` is the only assertion this payload makes, and it means exactly "a stored
 * verdict says a pair this edge belongs to is contradictory". `unknown` is everything else,
 * and it is `unknown` on purpose in BOTH of its cases:
 *
 * - **No verdict row names the edge.** The linter buys an evaluation per CANDIDATE PAIR, so
 *   an edge carries a row only if some pair involving it was judged. Zero rows therefore does
 *   not mean the edge is clean; it means the system cannot tell "never considered" from
 *   "considered and found compatible". A `resolution: "uncontested"` here — or a `?? 0`
 *   behind it — would be a clean bill of health nobody issued, which is the exact false green
 *   this mark exists to stop emitting.
 * - **Rows name the edge and none of them asserts a conflict.** A clean evaluation of ONE pair
 *   is not a clean EDGE: an edge participates in many pairs and each is judged separately, so
 *   the pair that was never evaluated is still unevaluated. Calling that edge `contested`
 *   would be the opposite lie, and calling it `uncontested` the first one again.
 *
 * A verdict whose finding the assessment sweep auto-retired (`kg_contradiction_findings.status =
 * 'auto_retired'`) is excluded: the pair was judged, then stopped being a candidate, so it asserts
 * nothing about the edge any more. The verdict row itself stays stored (append-only).
 *
 * NODES CARRY NO MARK AT ALL. A verdict anchors `ontology_relationships` rows and nothing else,
 * so inferring a node's state from its incident edges would manufacture a claim the data does
 * not contain. The node half is recorded as undeliverable rather than faked.
 */
export const StackGraphEdgeMark = z.discriminatedUnion("resolution", [
  z.object({ resolution: z.literal("contested"), rules: z.array(z.string()) }),
  z.object({ resolution: z.literal("unknown") }),
]);

/** One drawable relationship: a directed edge between two node ids. */
export const StackGraphEdge = z.object({
  id: z.uuid(),
  source: z.uuid(),
  target: z.uuid(),
  type: z.string(),
  confidence: z.number(),
  verified: z.boolean(),
  ontology_classification: AKSClassification,
  contested: StackGraphEdgeMark,
});

/**
 * One judgement that removed rows from this Stack's graph, and how many it removed.
 *
 * It names the FINDING — never the row. The finding id is opaque (`kgf:` plus sixteen hex),
 * so a client can take it to `list_contradiction_blocks` and ask what is being held, while the
 * payload itself discloses nothing about the rows it withheld. That is the line the scope
 * ruling draws: answerable, not visible.
 */
export const StackGraphWithheldReason = z.object({
  finding_id: z.string(),
  rule: z.string(),
  count: z.number().int(),
});

/**
 * What a non-justified block holds of ONE row kind.
 *
 * `count` is DISTINCT ROWS, while `reasons` is per judgement, so the two do not add up when one
 * row is held by two findings: the row was withheld once and is attributable twice. Stating the
 * number and stating why are different questions and this shape answers both.
 */
export const StackGraphWithheldKind = z.object({
  count: z.number().int(),
  reasons: z.array(StackGraphWithheldReason),
});

/**
 * The rows of this Stack that a non-justified block holds, per row kind.
 *
 * The two kinds are separate because the graph serves both and `row_kind` already distinguishes
 * them: folding entities and relationships into one number would make "the graph is missing
 * something" a question the payload could not answer more precisely than the silence it replaces.
 *
 * A ZERO HERE IS A MEASUREMENT, NOT A FABRICATION. Every field of this payload is built inside
 * the request transaction AFTER `resolveStackAuthority` succeeded, so an unread Stack answers the
 * resolver's 404 and never reaches this object at all; a served Stack therefore always comes from
 * a statement that ran. `0` means "read and found none" and cannot mean "not read", which is why
 * the counters are bare integers rather than an optional field.
 */
export const StackGraphWithheld = z.object({
  nodes: StackGraphWithheldKind,
  edges: StackGraphWithheldKind,
});

/** The whole payload. Declaration order is the JSON key order. */
export const StackGraph = z.object({
  stack_id: z.uuid(),
  node_count: z.number().int(),
  edge_count: z.number().int(),
  truncated: z.boolean(),
  nodes: z.array(StackGraphNode),
  edges: z.array(StackGraphEdge),
  withheld: StackGraphWithheld,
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

/** One verdict row that anchors served edges, as the mark read selects it. */
type VerdictAnchorRow = {
  claim_a_id: string | null;
  claim_b_id: string | null;
  rule: string;
};

/** One (held row, judgement) pair, as the withheld read selects it. */
type HeldRow = {
  kind: string;
  row_id: string;
  finding_id: string;
  rule: string;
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

/**
 * Which verdict rules judged rows in `edgeIds` contradictory, per edge id.
 *
 * ONE statement for the whole page, never one per edge: the page is served from a single request
 * transaction and an N+1 read here would put the statement count on the size of the graph rather
 * than on the size of the response.
 *
 * The predicate is text equality against the rendered uuid — `claim_a_id = any(<ids>::text[])`,
 * the cast on the PARAMETER and never on the stored column — for the two reasons
 * `db/migration_contradiction_case_claim_indexes.sql` records: a cast on a text column is
 * non-sargable, so it defeats `idx_verdicts_claim_a` / `idx_verdicts_claim_b`, and it THROWS on a
 * stored value that is not a uuid, which a read path must not acquire from a value it merely
 * stored. The columns are deliberately bare `text` with no foreign key, so such a value can exist.
 *
 * `classification` is filtered here rather than after the read, so a Stack's clean evaluations
 * never enter the payload's reasoning at all. A NULL classification — the model answered nothing —
 * is not a contradiction either, and it is excluded by the same predicate. The set it filters by
 * is `CONTRADICTORY_CLASSIFICATIONS`, IMPORTED from `core/contradiction/severity.ts` so this
 * surface classifies by the same vocabulary the judgement does instead of a second copy of it.
 *
 * @param tx - The request transaction, tenant already bound to `stackId`.
 * @param stackId - The Stack whose verdicts are read.
 * @param edgeIds - The served edge ids; empty short-circuits so no `any({})` literal is built.
 * @returns Each contested edge id mapped to its distinct rules, in the read's own order.
 */
async function loadEdgeMarks(
  tx: Database,
  stackId: string,
  edgeIds: readonly string[],
): Promise<Map<string, readonly string[]>> {
  if (edgeIds.length === 0) return new Map();
  const anchors = toPostgresArrayLiteral(edgeIds);
  const rows = await tx.execute<VerdictAnchorRow>(sql`
    select verdict.claim_a_id, verdict.claim_b_id, verdict.rule
    from kg_contradiction_verdicts verdict
    where verdict.stack_id = ${stackId}
      and verdict.classification = any(${toPostgresArrayLiteral(CONTRADICTORY_CLASSIFICATIONS)}::text[])
      and (
        verdict.claim_a_id = any(${anchors}::text[])
        or verdict.claim_b_id = any(${anchors}::text[])
      )
      and not exists (
        select 1 from kg_contradiction_findings finding
        where finding.stack_id = verdict.stack_id
          and finding.finding_id = verdict.finding_id
          and finding.status = 'auto_retired'
      )
  `);
  return rulesByEdge(rows, new Set(edgeIds));
}

/**
 * Folds the anchor rows onto the edges that are actually being served.
 *
 * A verdict names TWO claims and either one may be on this page, so both columns are attributed
 * and an id outside `served` is dropped: the statement selects by id and the page selects by
 * endpoint survival, and the second one decides what the payload can say.
 */
function rulesByEdge(
  rows: readonly VerdictAnchorRow[],
  served: ReadonlySet<string>,
): Map<string, readonly string[]> {
  const rules = new Map<string, string[]>();
  for (const row of rows) {
    for (const id of [row.claim_a_id, row.claim_b_id]) {
      if (id === null || !served.has(id)) continue;
      const found = rules.get(id) ?? [];
      if (!found.includes(row.rule)) found.push(row.rule);
      rules.set(id, found);
    }
  }
  return rules;
}

/**
 * The rows a non-justified block holds in this Stack, one entry per (row, judgement).
 *
 * THIS STATEMENT IS THE COMPLEMENT OF `quarantineClause`, AND THE TWO MUST STAY IN STEP. The
 * clause splices `and not exists (<this join>)` into the node and edge reads; this read selects the
 * rows that join satisfies. `core/lint/contradiction-quarantine-filter.ts` is NOT edited, wrapped or
 * re-spelled — the same three tables, the same `stack_id` scope, the same `finding_id` join and the
 * same `status <> 'justified'` predicate are written here — so the chapter is a choice of what to do
 * with a match rather than a second opinion about what a match is. If either side grows a condition
 * the other does not have, the count starts disagreeing with what was filtered out and this summary
 * becomes a number nobody can reproduce.
 *
 * `<> 'justified'` rather than a list of known statuses, for the reason that file gives: a status
 * this build does not know stays HIDDEN, and it must therefore also be COUNTED, or the summary would
 * go quiet about exactly the rows it cannot explain.
 *
 * `kg_contradiction_findings` is joined for its `rule`, which is the vocabulary the `rule` field of
 * a finding already speaks. The finding id alone would be answerable but unreadable, and the row it
 * names is deliberately absent from the result.
 */
async function loadHeldRows(tx: Database, stackId: string): Promise<readonly HeldRow[]> {
  return tx.execute<HeldRow>(sql`
    select held_row.row_kind as kind, held_row.row_id, held_row.finding_id, held_finding.rule
    from kg_contradiction_affected_rows held_row
    join kg_contradiction_blocks held_block
      on held_block.stack_id = held_row.stack_id
     and held_block.finding_id = held_row.finding_id
    join kg_contradiction_findings held_finding
      on held_finding.stack_id = held_row.stack_id
     and held_finding.finding_id = held_row.finding_id
    where held_row.stack_id = ${stackId}
      and held_block.status <> 'justified'
    order by held_row.row_kind, held_row.finding_id, held_finding.rule, held_row.row_id
  `);
}

/**
 * Reduces one kind's held rows to distinct rows plus the judgements that held them.
 *
 * Insertion order is the statement's `order by`, so nothing here sorts: the wire order is decided
 * once, by the read, instead of twice by two places that could drift.
 */
function withheldOf(rows: readonly HeldRow[]): StackGraphDto["withheld"]["nodes"] {
  const held = new Set<string>();
  const reasons = new Map<string, { finding_id: string; rule: string; rows: Set<string> }>();
  for (const row of rows) {
    held.add(row.row_id);
    const key = `${row.finding_id}|${row.rule}`;
    const entry = reasons.get(key) ?? { finding_id: row.finding_id, rule: row.rule, rows: new Set() };
    entry.rows.add(row.row_id);
    reasons.set(key, entry);
  }
  const reported = [...reasons.values()].map((entry) => ({
    finding_id: entry.finding_id,
    rule: entry.rule,
    count: entry.rows.size,
  }));
  return { count: held.size, reasons: reported };
}

/**
 * What this response withheld, per row kind.
 *
 * The population is every held row of the Stack, NOT a diff against the page: a row the caller's
 * `limit` would have dropped anyway is still a row a block withheld, and subtracting the page's own
 * bounds here would make the number depend on a query parameter that has nothing to do with the
 * hold. Read it as "this Stack's graph refused to serve N rows of this kind", never as "caller, you
 * are missing N rows from the page in front of you".
 */
function withheldSummary(rows: readonly HeldRow[]): StackGraphDto["withheld"] {
  return {
    nodes: withheldOf(rows.filter((row) => row.kind === "entity")),
    edges: withheldOf(rows.filter((row) => row.kind === "relationship")),
  };
}

/** The mark one edge carries, given the contradictory rules that named it. */
function edgeMark(rules: readonly string[]): StackGraphDto["edges"][number]["contested"] {
  return rules.length === 0
    ? { resolution: "unknown" }
    : { resolution: "contested", rules: [...rules] };
}

/** Maps a relationship row onto an edge, with the contradiction mark it earned. */
function rowToEdge(row: EdgeRow, contestedRules: readonly string[]): StackGraphDto["edges"][number] {
  return {
    id: row.id,
    source: row.from_entity_id,
    target: row.to_entity_id,
    type: row.type,
    confidence: Number(row.confidence),
    verified: Boolean(row.verified),
    ontology_classification: ontologyClassification(row),
    contested: edgeMark(contestedRules),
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
  const marks = await loadEdgeMarks(tx, stackId, edgeRows.map((row) => row.id));
  const withheld = withheldSummary(await loadHeldRows(tx, stackId));

  // Parsed, not hand-built: the schema fixes key order, so the wire contract is
  // declared in exactly one place instead of being implied by this literal.
  const value = StackGraph.parse({
    stack_id: stackId,
    node_count: nodeRows.length,
    edge_count: edgeRows.length,
    truncated: total > nodeRows.length,
    nodes: nodeRows.map(rowToNode),
    edges: edgeRows.map((row) => rowToEdge(row, marks.get(row.id) ?? [])),
    withheld,
  });

  return { ok: true, value };
}
