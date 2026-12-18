/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/live-rows.ts
 * @description One folded record as the ROW it projects to: every live column of the four graph tables,
 * filled from the fold where `column-policy.ts` says the fold owns it, and omitted where the policy
 * says nobody may state it.
 *
 * ## Why the columns come from the policy and not from a second list
 *
 * The policy is the declaration of who may produce each column, and it is asserted against
 * `information_schema` by `column-policy.test.ts`. A writer that listed its own columns would be a
 * second answer to the same question, and the drift would show up as a column that silently stops
 * being written — which is indistinguishable, in the tables, from a column nobody ever stated. So the
 * rows here are BUILT from `COLUMN_POLICY`: a column labelled `folded-state`, `event-clock` or
 * `writer-constant` is written, and the label that forbids a writer (`ceases-to-be-stored`) is LEFT OUT
 * of the statement entirely so the database keeps its own default.
 *
 * ## Why `id` is inserted and never updated
 *
 * The row id is a stated fact (S26), so it is part of the INSERT. It is deliberately absent from the
 * update arm: it is the address every foreign key and every external consumer points at, and an upsert
 * that could move it would rewrite those references on a rebuild. The conflict target is the row's
 * DOMAIN identity, so a re-projection reaches the same row and leaves its address alone.
 *
 * ## Why the foreign keys are resolved from the fold
 *
 * `from_entity_id` / `to_entity_id` / `entity_id` / `relationship_id` are ids, and the log names ids
 * because the declarations minted them. They are read from the folded state and NEVER from a table:
 * reading one back would make the projection depend on a row some other statement wrote, which is the
 * order coupling S26 removed. An endpoint whose declaration states no id is refused before this module
 * runs (`assertEndpointsDeclared`), so a NULL foreign key cannot be produced here.
 */
import { clockValues } from "./clock-projection.js";
import type { PolicyTable } from "./column-policy.js";
import { columnsOf } from "./column-policy.js";
import type { KgEdgeState, KgGraphState, KgNodeState } from "./state.js";
import { openDocuments } from "./state.js";
import { edgeKeyOf } from "./streams.js";

/** One value bound into a live row: the shapes the four tables' columns hold. */
export type LiveCell =
  | string
  | number
  | boolean
  | null
  | Readonly<Record<string, unknown>>;

/** One row, keyed by live column name. */
export type LiveRow = Readonly<Record<string, LiveCell>>;

/** Everything the writer needs to state one table: the rows and the conflict it settles them on. */
export interface LiveWrite {
  readonly table: PolicyTable;
  /** The unique constraint the upsert settles on, as its column list. */
  readonly conflict: readonly string[];
  /** Columns bound as JSON text, so the statement casts them. */
  readonly jsonColumns: readonly string[];
  /** Columns the INSERT binds and the update arm leaves alone. */
  readonly immutable: readonly string[];
  readonly rows: readonly LiveRow[];
}

/** The columns a writer may produce: everything but the two labels that forbid one. */
const WRITTEN_LABELS: ReadonlySet<string> = new Set([
  "folded-state",
  "event-clock",
  "writer-constant",
]);

/** `source_kind` / `pipeline` for a record whose writer stated no provenance (the table's defaults). */
const DEFAULT_SOURCE_KIND = "document";
const DEFAULT_PIPELINE = "llamaindex-schema-extraction";

/** The node table's clock columns, in the order `clock-projection.ts` states them. */
const NODE_CLOCKS = [
  "created_at",
  "extracted_at",
  "updated_at",
  "last_seen_at",
  "jev_classified_at",
  "classification_updated_at",
] as const;

/** The edge table's clock columns: an edge row carries neither `updated_at` nor `last_seen_at`. */
const EDGE_CLOCKS = [
  "created_at",
  "extracted_at",
  "jev_classified_at",
  "classification_updated_at",
] as const;

/**
 * The clock values the fold holds, indexed for a row builder.
 *
 * The index is built from {@link clockValues} — the SAME function the determinism instrument compares
 * between two replays — so the writer cannot date a column by a rule the instrument does not measure.
 *
 * @param state - A folded projection.
 * @returns `table|key|column` → the instant, or `null` while no fact dated it.
 */
function clockIndex(state: KgGraphState): ReadonlyMap<string, string | null> {
  return new Map(clockValues(state).map((entry) => [`${entry.table}|${entry.key}|${entry.column}`, entry.value]));
}

/** One clock column's value for one record. */
function clockOf(
  index: ReadonlyMap<string, string | null>,
  table: string,
  key: string,
  column: string,
): LiveCell {
  return index.get(`${table}|${key}|${column}`) ?? null;
}

/** The nine catalog cells, which the two classification events state and nothing else does. */
function classificationCells(
  classification: KgNodeState["classification"] | KgEdgeState["classification"],
): LiveRow {
  if (classification === null) {
    return {
      classification_state: null,
      canonical_type: null,
      support_state: null,
      jev_choice: null,
      jev_confidence: null,
      jev_top_probability: null,
      jev_model: null,
      catalog_version: null,
      classifier_version: null,
    };
  }
  return {
    classification_state: classification.state,
    canonical_type: classification.canonicalType,
    support_state: classification.supportState,
    jev_choice: classification.readout.choice,
    jev_confidence: classification.readout.confidence,
    jev_top_probability: classification.readout.topProbability,
    jev_model: classification.readout.model,
    catalog_version: classification.catalogVersion,
    classifier_version: classification.classifierVersion,
  };
}

/**
 * One node as a row.
 *
 * @param node - The folded node.
 * @param stackId - The caller's Stack, which is the tenant the policy calls a writer constant.
 * @param index - The clock index.
 * @returns Every column a writer may produce, keyed by its live name.
 */
function nodeRow(node: KgNodeState, stackId: string, index: ReadonlyMap<string, string | null>): LiveRow {
  const provenance = node.provenance;
  const clocks: Record<string, LiveCell> = {};
  for (const column of NODE_CLOCKS) {
    clocks[column] = clockOf(index, "ontology_entities", node.identityKey, column);
  }
  return {
    id: node.id,
    stack_id: stackId,
    name: node.name,
    type: node.type,
    description: node.description,
    confidence: node.confidence,
    properties: node.properties,
    verified: provenance?.verified ?? false,
    source_kind: provenance?.sourceKind ?? DEFAULT_SOURCE_KIND,
    pipeline: provenance?.pipeline ?? DEFAULT_PIPELINE,
    extracted_by_model: node.extractedByModel,
    identity_key: node.identityKey,
    // Birth-only, and stated by the declaration's own `type` (see `KgNodeState.proposedType`): the
    // pre-flip writer bound this on the INSERT and never on the UPDATE, which is why the write's
    // `immutable` list carries it.
    proposed_type: node.proposedType,
    // The mark and the boolean are ONE fact: a record a revival re-opened writes NULL, whatever
    // instant an earlier retirement dated, because the row it describes is open again.
    retired_at: node.retired ? node.retiredAt ?? null : null,
    ontology_verdict: node.verdict,
    ontology_rejection_reason: node.reason,
    ontology_offending_type: node.offending,
    ...classificationCells(node.classification),
    ...clocks,
  };
}

/**
 * The edge row's validity and supersession marks, read from the fold and nothing else.
 *
 * @param edge - The folded edge.
 * @returns `retired_at`, `superseded_at` and `superseded_by`.
 */
function edgeMarks(edge: KgEdgeState): LiveRow {
  return {
    retired_at: edge.retired ? edge.retiredAt ?? null : null,
    // The supersession mark the projector writes from `EdgeSuperseded`: the reference is projected
    // while the reason is log-only, so `superseded_reason` is left out of the statement entirely.
    superseded_at: edge.superseded ? edge.supersededAt ?? null : null,
    superseded_by: edge.superseded ? edge.supersededBy : null,
  };
}

/**
 * One edge as a row, with both foreign keys resolved from the fold.
 *
 * @param edge - The folded edge.
 * @param stackId - The caller's Stack.
 * @param nodeIds - Identity key → the id its declaration minted.
 * @param index - The clock index.
 * @returns Every column a writer may produce.
 * @throws {Error} Naming the endpoint whose declaration states no id, which no rebuild reproduces.
 */
function edgeRow(
  edge: KgEdgeState,
  stackId: string,
  nodeIds: ReadonlyMap<string, string>,
  index: ReadonlyMap<string, string | null>,
): LiveRow {
  const fromId = endpointId(edge.from, nodeIds);
  const toId = endpointId(edge.to, nodeIds);
  const provenance = edge.provenance;
  const clocks: Record<string, LiveCell> = {};
  const key = edge.identityKey;
  for (const column of EDGE_CLOCKS) {
    clocks[column] = clockOf(index, "ontology_relationships", edgeKeyOf(edge), column);
  }
  return {
    id: edge.id,
    stack_id: stackId,
    from_entity_id: fromId,
    to_entity_id: toId,
    type: edge.type,
    polarity: edge.polarity,
    modality: edge.modality,
    predicate: edge.predicate,
    identity_key: key,
    description: edge.description,
    confidence: edge.confidence,
    verified: provenance?.verified ?? false,
    source_kind: provenance?.sourceKind ?? DEFAULT_SOURCE_KIND,
    pipeline: provenance?.pipeline ?? DEFAULT_PIPELINE,
    extracted_by_model: edge.extractedByModel,
    ...edgeMarks(edge),
    compatibility: edge.classification === null ? null : edge.classification.compatibility,
    ontology_verdict: edge.verdict,
    ontology_rejection_reason: edge.reason,
    ontology_offending_type: edge.offending,
    ...classificationCells(edge.classification),
    ...clocks,
  };
}

/**
 * The id one endpoint's declaration minted.
 *
 * @param identityKey - The endpoint's identity, as the edge claim states it.
 * @param nodeIds - Identity key → id.
 * @returns The row id.
 * @throws {Error} When the fold holds no address for the endpoint.
 */
function endpointId(identityKey: string, nodeIds: ReadonlyMap<string, string>): string {
  const id = nodeIds.get(identityKey);
  if (id === undefined) {
    throw new Error(
      `the edge endpoint "${identityKey}" has no declared row id, so the projection cannot write the ` +
        "edge's foreign key: run the genesis backfill for the Stack (backfillGenesis)",
    );
  }
  return id;
}

/** Identity key → row id, for every node whose declaration stated one. */
function nodeIdsOf(state: KgGraphState): ReadonlyMap<string, string> {
  const ids = new Map<string, string>();
  for (const node of state.nodes.values()) {
    if (node.id !== null) ids.set(node.identityKey, node.id);
  }
  return ids;
}

/**
 * The attribution rows of one subject: EVERY document that stated it, closed ones included.
 *
 * A closed attribution is a ROW, not a filter (S21a): the fold keeps the member in `documents` and marks
 * it in `detached`, so this module writes the row with its closure instant and the reader's
 * {@link openDocuments} decides what is presented. Writing only the open ones was measured as a LOSS
 * and not as a harmless omission: on an estate the log built from scratch — which is exactly what a
 * replay into an empty schema produces — the closed rows were never inserted, because the statement
 * that applies a closure is an `UPDATE` and there was no row for it to reach. The certificate's scratch
 * replay reported it as `relationship_source_documents[…]: expected-only`, one row of the frozen estate
 * the rebuild could not produce. Before the flip the pre-flip writer had inserted those rows itself, so
 * the omission could not show; under the flip it is silent attrition of exactly the rows a forget is
 * supposed to PRESERVE.
 *
 * `detached_at` therefore comes from the fold's own instant (S35c) instead of being left NULL for a
 * second statement to fill. The writer still applies the closure afterwards
 * (`live-projection.ts`'s `applyClosures`), which is what re-dates a row that a pre-log estate closed
 * at a wall clock the log cannot state.
 *
 * @param keys - The subject's key columns, already resolved to ids.
 * @param record - The folded node or edge.
 * @param stackId - The caller's Stack.
 * @returns One row per attribution, closed or open.
 */
function attributionRows(
  keys: LiveRow,
  record: KgNodeState | KgEdgeState,
  stackId: string,
): LiveRow[] {
  const born = record.clocks?.bornAt ?? null;
  return [...record.documents].map((documentId) => ({
    ...keys,
    document_id: documentId,
    stack_id: stackId,
    detached_at: record.detached.has(documentId) ? record.detachedAt?.get(documentId) ?? null : null,
    contributed_at: record.contributedAt?.get(documentId) ?? born,
  }));
}

/**
 * Every row the projection states, table by table, with the conflict each table settles on.
 *
 * A record whose declaration stated no id is SKIPPED rather than written with a hole: its row address is
 * a fact no log states, so the row it already occupies (if any) is left exactly as it is. Nothing is
 * deleted here, ever — a row the log does not state is not the projection's to remove.
 *
 * @param state - The folded projection.
 * @param stackId - The caller's Stack.
 * @returns The four tables' rows, in the order the policy declares them.
 */
export function liveWrites(state: KgGraphState, stackId: string): readonly LiveWrite[] {
  const index = clockIndex(state);
  const ids = nodeIdsOf(state);
  const nodes = [...state.nodes.values()].filter((node) => node.id !== null);
  const edges = [...state.edges.values()].filter((edge) => edge.id !== null);
  return [
    {
      table: "ontology_entities",
      conflict: ["stack_id", "identity_key"],
      jsonColumns: ["properties"],
      immutable: ["id", "stack_id", "proposed_type"],
      rows: nodes.map((node) => nodeRow(node, stackId, index)),
    },
    {
      table: "ontology_relationships",
      conflict: ["stack_id", "from_entity_id", "to_entity_id", "type", "polarity", "modality"],
      jsonColumns: [],
      immutable: ["id", "stack_id"],
      rows: edges.map((edge) => edgeRow(edge, stackId, ids, index)),
    },
    {
      table: "entity_source_documents",
      conflict: ["entity_id", "document_id"],
      jsonColumns: [],
      immutable: ["entity_id", "document_id", "stack_id"],
      rows: nodes.flatMap((node) => attributionRows({ entity_id: node.id }, node, stackId)),
    },
    {
      table: "relationship_source_documents",
      conflict: ["relationship_id", "document_id"],
      jsonColumns: [],
      immutable: ["relationship_id", "document_id", "stack_id"],
      rows: edges.flatMap((edge) => attributionRows({ relationship_id: edge.id }, edge, stackId)),
    },
  ];
}

/**
 * The columns one write actually binds: the row's own keys, minus everything the policy leaves to the
 * database.
 *
 * Derived from the ROW and the policy together, so a column the policy forbids a writer to state can
 * never be smuggled in by a row builder that happened to fill it.
 *
 * @param write - One table's rows.
 * @returns The column names the statement may name, in policy order.
 */
export function writtenColumns(write: LiveWrite): readonly string[] {
  const [first] = write.rows;
  const declared = columnsOf(write.table).filter((column) => WRITTEN_LABELS.has(column.label));
  if (first === undefined) return declared.map((column) => column.column);
  return declared.map((column) => column.column).filter((column) => column in first);
}
