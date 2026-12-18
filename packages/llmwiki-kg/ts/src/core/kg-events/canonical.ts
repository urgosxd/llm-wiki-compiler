/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/canonical.ts
 * @description B2's compared surface, and the one canonical serialization the projection is
 * compared on.
 *
 * ## Why a compared surface is its own module
 *
 * The projection is compared with the LIVE tables (S7's first criterion) and with ITSELF across two
 * replays (the second, stronger one). Both comparisons need the same thing: the graph on the
 * identity the log can derive — `identity_key` for a node, `(from identity_key, to identity_key,
 * type, polarity, modality)` for an edge — with the clock and the tenant left out, because neither
 * is rebuildable, and with the row's `id` off the KEYED surface because it is an address and not a
 * domain identity (the canonical form still covers it: S26 makes it a stated fact). A comparison
 * that included `updated_at` would fail BECAUSE the log is faithful.
 *
 * ## Why the serializer is written by hand
 *
 * `JSON.stringify` of a `Map` and of a `Set` is `{}`, so the obvious "serialize and compare" is
 * blind to every node, every edge and every attribution the state holds — two different projections
 * would produce the same bytes and replay determinism would be trivially green. This module expands
 * every collection into a SORTED list, builds each record with a fixed field order, and sorts the
 * graph itself, so the string is a function of the projection and of nothing else. It is the same
 * discipline a checkpoint comparison needs later, which is why it is not a test helper.
 *
 * ## What is deliberately NOT on the compared surface
 *
 * `properties` is carried by the state (S3 puts it in the declaration) and it is in the canonical
 * form, but it is not in {@link KeyedNode}: B2's compared columns do not include it. `retired` is
 * on the state and in the canonical form for the same reason and is absent from the keyed surface
 * for the same one — the retirement columns are not among B2's. Both absences are stated rather than
 * discovered: a bug in a field nobody compares is invisible to a diff, and that is a limit of the
 * criterion, not of this module. `provenance` and `classification` are the third and fourth: S20a's
 * writers state them and B2 excludes their columns, so they are in the canonical form (replay
 * determinism covers them) and not on the keyed surface. `detached` is the fifth: S21's closure is a
 * fact about ATTRIBUTION, which B2's keyed surface does not carry at all, so it too is in the
 * canonical form and not in {@link KeyedNode} — and in the former it MUST be, because S21c's replay
 * claim is that the CLOSED attribution state is reproduced exactly. `forgottenDocuments` is the
 * sixth, added by S23: it is in the canonical form for the same replay claim (a rebuild has to
 * reproduce the document's mark), and off the keyed surface because B2's keyed surface is about
 * subjects and not about the image — the boundary compares that mark at the attribution grain in
 * `shadow-surfaces.ts`, against `stack_documents.forgotten_at`. `resolutions` is the seventh: it is
 * in the canonical form so a replay reproduces the decided record, and it has no compared surface
 * because no live table holds it — the reason and the actor are log-only (S2, `column-policy.ts`).
 * `superseded` and `supersededBy` follow `retired`'s own rule as the eighth: they are on the
 * canonical edge so the replay-twice claim covers the mark, and off {@link KeyedEdge} because B2's
 * compared surface does not carry them. `supersededDocuments` is the ninth and follows
 * `forgottenDocuments`/`resolutions`: S12's document mark is `stack_documents`, which B2's keyed
 * surface does not carry, so the decided record (the reference and its instant) is in the canonical
 * form for the replay claim and off every compared surface.
 */
import type { OntologyVerdict } from "../../schema.js";
import { deriveIdentityKey } from "../identity/key.js";
import type { RejectionReason } from "../ontology.js";
import type {
  KgDocumentSupersessionState,
  KgEdgeState,
  KgGraphState,
  KgNodeState,
  KgResolutionState,
} from "./state.js";
import type { JsonValue, KgProvenance } from "./vocabulary.js";

/** One node on B2's compared surface. No `id`, no clock, no tenant. */
export interface KeyedNode {
  readonly identityKey: string;
  readonly name: string;
  readonly type: string;
  readonly description: string | null;
  readonly confidence: number;
  readonly verdict: OntologyVerdict;
  readonly reason: RejectionReason | null;
  readonly offending: string | null;
}

/** One edge on B2's compared surface, keyed by its full identity tuple. */
export interface KeyedEdge {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly polarity: string | null;
  readonly modality: string | null;
  readonly predicate: string;
  readonly description: string | null;
  readonly confidence: number;
  readonly verdict: OntologyVerdict;
  readonly reason: RejectionReason | null;
  readonly offending: string | null;
}

/** A whole graph on the compared surface, canonically ordered. */
export interface KeyedGraph {
  readonly nodes: readonly KeyedNode[];
  readonly edges: readonly KeyedEdge[];
}

/**
 * A node as a read reports it: by NAME, which is how a document spells it.
 *
 * Declared structurally rather than imported from the merge-rule table so the dependency direction
 * stays `table → canon`: the projector's modules never learn the table's shapes.
 */
export interface ObservedNode {
  readonly name: string;
  readonly type: string;
  readonly description: string | null;
  readonly confidence: number;
  readonly verdict: OntologyVerdict;
  readonly reason: RejectionReason | null;
  readonly offending: string | null;
}

/**
 * An edge as a read reports it: endpoints by NAME, and no force columns.
 *
 * The force is `null` here because the pinned table's assertions state none and the write path binds
 * `polarity`/`modality` from the relationship as `?? null`. A future corpus that states a force has
 * to widen this shape — which is the honest way to learn the compared surface changed.
 */
export interface ObservedEdge {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly predicate: string;
  readonly description: string | null;
  readonly confidence: number;
  readonly verdict: OntologyVerdict;
  readonly reason: RejectionReason | null;
  readonly offending: string | null;
}

/** The canonical order's sort key for a node: its identity. */
function identityOrder(node: { readonly identityKey: string }): string {
  return node.identityKey;
}

/** The canonical order's sort key for an edge: its full identity tuple, encoded once. */
function edgeOrder(edge: {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly polarity: string | null;
  readonly modality: string | null;
}): string {
  // The FULL tuple, polarity and modality included: two claims about one pair of nodes with
  // different force are different edges, and a sort key that stopped at the type would leave their
  // order to `Map` insertion, which is the accident canonicality exists to remove.
  return JSON.stringify([edge.from, edge.to, edge.type, edge.polarity, edge.modality]);
}

/**
 * One string comparison, so every sort in this module orders the same way.
 *
 * @param left - First key.
 * @param right - Second key.
 * @returns Negative, zero or positive, as `Array.prototype.sort` expects.
 */
function compare(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/**
 * One node on the compared surface, from a row a read produced.
 *
 * @param row - The stored node, as the write path left it.
 * @returns The node keyed on the identity the log can derive.
 */
function keyedNodeOf(row: ObservedNode): KeyedNode {
  return {
    identityKey: deriveIdentityKey({ name: row.name }),
    name: row.name,
    type: row.type,
    description: row.description,
    confidence: row.confidence,
    verdict: row.verdict,
    reason: row.reason,
    offending: row.offending,
  };
}

/**
 * One edge on the compared surface, from a row a read produced.
 *
 * @param row - The stored edge, endpoints by name.
 * @returns The edge keyed on the full identity tuple, its endpoints as identity keys.
 */
function keyedEdgeOf(row: ObservedEdge): KeyedEdge {
  return {
    from: deriveIdentityKey({ name: row.from }),
    to: deriveIdentityKey({ name: row.to }),
    type: row.type,
    polarity: null,
    modality: null,
    predicate: row.predicate,
    description: row.description,
    confidence: row.confidence,
    verdict: row.verdict,
    reason: row.reason,
    offending: row.offending,
  };
}

/**
 * A graph a READ produced, on the compared surface, canonically ordered.
 *
 * @param nodes - Every stored node of the graph.
 * @param edges - Every stored edge of the graph.
 * @returns The identity-keyed graph.
 */
export function keyedGraphOfRows(
  nodes: readonly ObservedNode[],
  edges: readonly ObservedEdge[],
): KeyedGraph {
  return {
    nodes: nodes.map(keyedNodeOf).sort((left, right) => compare(identityOrder(left), identityOrder(right))),
    edges: edges.map(keyedEdgeOf).sort((left, right) => compare(edgeOrder(left), edgeOrder(right))),
  };
}

/**
 * The same surface, from the projection the fold produced.
 *
 * @param state - A folded projection.
 * @returns The identity-keyed graph, canonically ordered.
 */
export function keyedGraphOf(state: KgGraphState): KeyedGraph {
  const nodes: readonly KeyedNode[] = [...state.nodes.values()].map((node) => ({
    identityKey: node.identityKey,
    name: node.name,
    type: node.type,
    description: node.description,
    confidence: node.confidence,
    verdict: node.verdict,
    reason: node.reason,
    offending: node.offending,
  }));
  const edges: readonly KeyedEdge[] = [...state.edges.values()].map((edge) => ({
    from: edge.from,
    to: edge.to,
    type: edge.type,
    polarity: edge.polarity,
    modality: edge.modality,
    predicate: edge.predicate,
    description: edge.description,
    confidence: edge.confidence,
    verdict: edge.verdict,
    reason: edge.reason,
    offending: edge.offending,
  }));
  return {
    nodes: [...nodes].sort((left, right) => compare(identityOrder(left), identityOrder(right))),
    edges: [...edges].sort((left, right) => compare(edgeOrder(left), edgeOrder(right))),
  };
}

/**
 * A JSON value with every object's keys in sorted order.
 *
 * Arrays keep their order — an ordered list is data, not a set — and only the members of the
 * SET-LIKE collections in this state are sorted, because those are the ones whose insertion order is
 * an accident of which event arrived first.
 *
 * @param value - Any JSON value.
 * @returns The same value, canonically ordered.
 */
function sortedJson(value: JsonValue): JsonValue {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(sortedJson);
  const source = value as { readonly [key: string]: JsonValue };
  const sorted: { [key: string]: JsonValue } = {};
  for (const key of Object.keys(source).sort(compare)) {
    const member = source[key];
    sorted[key] = sortedJson(member ?? null);
  }
  return sorted;
}

/** The members of a set, sorted: the only canonical form an unordered collection has. */
function sortedMembers(members: ReadonlySet<string>): readonly string[] {
  return [...members].sort(compare);
}

/**
 * One record's catalog decision, in a fixed field order, or `null` when none was recorded.
 *
 * The readout's keys are listed rather than sorted through {@link sortedJson}, because the shape is
 * closed and a fixed order is what a byte comparison needs.
 *
 * @param classification - The decision the state holds, if any.
 * @returns Its canonical form.
 */
function canonicalClassification(classification: KgEdgeState["classification"] | KgNodeState["classification"]) {
  if (classification === null) return null;
  const readout = classification.readout;
  return {
    state: classification.state,
    canonicalType: classification.canonicalType,
    supportState: classification.supportState,
    compatibility: "compatibility" in classification ? classification.compatibility : null,
    readout: {
      choice: readout.choice,
      confidence: readout.confidence,
      topProbability: readout.topProbability,
      model: readout.model,
    },
    catalogVersion: classification.catalogVersion,
    classifierVersion: classification.classifierVersion,
  };
}

/**
 * One record's review markers, in a fixed field order, or `null` when its writer stated none.
 *
 * @param provenance - The markers the state holds, if any.
 * @returns Its canonical form.
 */
function canonicalProvenance(provenance: KgProvenance | null) {
  if (provenance === null) return null;
  return {
    verified: provenance.verified,
    sourceKind: provenance.sourceKind,
    pipeline: provenance.pipeline,
  };
}

/** One node as the canonical form states it, with every field in a fixed position. */
function canonicalNode(node: KgNodeState) {
  return {
    identityKey: node.identityKey,
    name: node.name,
    type: node.type,
    description: node.description,
    confidence: node.confidence,
    properties: sortedJson(node.properties),
    verdict: node.verdict,
    reason: node.reason,
    offending: node.offending,
    documents: sortedMembers(node.documents),
    contributors: sortedMembers(node.contributors),
    provenance: canonicalProvenance(node.provenance),
    classification: canonicalClassification(node.classification),
    retired: node.retired,
  };
}

/** One edge as the canonical form states it, with every field in a fixed position. */
function canonicalEdge(edge: KgEdgeState) {
  return {
    streamKey: edge.streamKey,
    from: edge.from,
    to: edge.to,
    type: edge.type,
    polarity: edge.polarity,
    modality: edge.modality,
    identityKey: edge.identityKey,
    predicate: edge.predicate,
    description: edge.description,
    confidence: edge.confidence,
    verdict: edge.verdict,
    reason: edge.reason,
    offending: edge.offending,
    documents: sortedMembers(edge.documents),
    provenance: canonicalProvenance(edge.provenance),
    classification: canonicalClassification(edge.classification),
    retired: edge.retired,
    superseded: edge.superseded,
    supersededBy: edge.supersededBy,
  };
}

/** One resolved pair, in a fixed field order, keyed by the finding that reported it. */
function canonicalResolution(findingId: string, resolution: KgResolutionState) {
  return {
    findingId,
    sides: resolution.sides.map((side) => ({ rowKind: side.rowKind, rowId: side.rowId })),
    decision: resolution.decision,
    reason: resolution.reason,
    actor: resolution.actor,
    occurredAt: resolution.occurredAt,
  };
}

/** One superseded document, in a fixed field order, keyed by the row it marks. */
function canonicalSupersededDocument(
  documentId: string,
  record: KgDocumentSupersessionState,
) {
  return {
    documentId,
    supersededBy: record.supersededBy,
    supersededAt: record.supersededAt,
  };
}

/**
 * The projection as a canonical string: fixed field order, collections expanded and sorted.
 *
 * Two projections that agree as data agree BYTE for BYTE through this function, which is what S7's
 * second criterion needs and what a `toEqual` on two `Map`s cannot give.
 *
 * @param state - A folded projection.
 * @returns Its canonical JSON.
 */
export function canonicalJson(state: KgGraphState): string {
  const nodes = [...state.nodes.values()].map(canonicalNode).sort((left, right) => compare(left.identityKey, right.identityKey));
  const edges = [...state.edges.values()].map(canonicalEdge).sort((left, right) => compare(left.streamKey, right.streamKey));
  const appliedVersions = [...state.appliedVersions.entries()]
    .map(([streamKey, version]) => ({ streamKey, version }))
    .sort((left, right) => compare(left.streamKey, right.streamKey));
  const resolutions = [...state.resolutions.entries()]
    .map(([findingId, resolution]) => canonicalResolution(findingId, resolution))
    .sort((left, right) => compare(left.findingId, right.findingId));
  const supersededDocuments = [...state.supersededDocuments.entries()]
    .map(([documentId, record]) => canonicalSupersededDocument(documentId, record))
    .sort((left, right) => compare(left.documentId, right.documentId));
  return JSON.stringify({
    appliedVersions,
    edges,
    forgottenDocuments: sortedMembers(state.forgottenDocuments),
    nodes,
    resolutions,
    supersededDocuments,
  });
}
