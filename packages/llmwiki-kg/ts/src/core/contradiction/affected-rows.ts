/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/affected-rows.ts
 * @description Which stored rows a judged candidate affects: the entity row ids and the
 * relationship row ids the candidate itself already names (S3).
 *
 * ## Why the rows are READ OFF the candidate, never re-derived from the graph
 *
 * A candidate is built by retrieval, and the two elements it carries are the same values the
 * classifier was asked about: `ContradictionCandidate.touchedEdge`/`peerEdge` carry a stored
 * `ontology_relationships.id`, and `NodeCandidate.left`/`right` are claims built by `nodeClaimOf`
 * whose `id` IS the stored `ontology_entities.id`. The ids are therefore already in hand at the
 * moment the assessment is stored, and asking the graph again would answer a DIFFERENT question:
 * "which rows disagree NOW" instead of "which rows the judgement that was paid for was about".
 *
 * The finding's `evidence_fingerprint` cannot answer it either. That value is a hash of the change
 * set — a summary, not a list — so nothing downstream can recover the ids from it, which is the
 * whole reason this projection exists.
 *
 * ## Why a class is not a row
 *
 * A `node-ontology` pair compares a node against its DECLARED class, and the class side is not an
 * entity: `ontologyClaimOf` gives it `id = "class:<name>"` because no row exists to point at. Only
 * the node side of such a pair is recorded, and the exclusion is made by the CANDIDATE KIND rather
 * than by inspecting the id prefix, so a future class claim that happens to be spelled like a row
 * cannot be mistaken for one.
 *
 * ## Why duplicates are folded
 *
 * The join table's primary key would refuse the same `(finding, kind, row)` twice, and a pair whose
 * two elements resolved to one row is not an error here — it is one row affected once. Folding is
 * cheap and keeps the write a plain insert instead of an upsert nobody needs.
 */
import type { NodeCandidate } from "./node-candidates.js";
import type { ContradictionCandidate } from "./types.js";

/** Which table an affected row belongs to. */
export type AffectedRowKind = "entity" | "relationship";

/** One stored row a contradiction touches, as the join table records it. */
export interface AffectedRowInput {
  /** Which table the id names: `ontology_entities` or `ontology_relationships`. */
  readonly kind: AffectedRowKind;
  /** The stored row id, verbatim as the candidate carried it. */
  readonly rowId: string;
}

/**
 * Folds a projection onto distinct rows, keeping the order the elements were projected in.
 *
 * @param rows - The rows a candidate names, with repetition possible.
 * @returns Each `(kind, rowId)` once.
 */
function distinct(rows: readonly AffectedRowInput[]): readonly AffectedRowInput[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = `${row.kind}:${row.rowId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The rows an EDGE pair affects: the two stored relationship rows the pair was retrieved from.
 *
 * @param candidate - The pair the classifier judged.
 * @returns Both relationship ids, verbatim.
 */
export function affectedRowsOfPair(candidate: ContradictionCandidate): readonly AffectedRowInput[] {
  return distinct([
    { kind: "relationship", rowId: candidate.touchedEdge.id },
    { kind: "relationship", rowId: candidate.peerEdge.id },
  ]);
}

/**
 * The rows a NODE pair affects: every entity row of the pair, and never the declared class.
 *
 * @param candidate - The node pair the classifier judged.
 * @returns The node ids for `node-node`, the single node id for `node-ontology`.
 */
export function affectedRowsOfNodePair(
  candidate: NodeCandidate,
): readonly AffectedRowInput[] {
  const node = { kind: "entity", rowId: candidate.left.id } as const;
  // `node-ontology`'s right side is the class declaration, which names no row.
  if (candidate.kind !== "node-node") return [node];
  return distinct([node, { kind: "entity", rowId: candidate.right.id }]);
}
