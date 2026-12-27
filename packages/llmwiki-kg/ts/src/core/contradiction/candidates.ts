/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/candidates.ts
 * @description The free pair grouping over retrieved edges: same subject, same
 * predicate, different object, one side inside the compile's change set (S1, S6, S9).
 *
 * ## The rule, in one sentence
 *
 * Two edges are a candidate when they share the same `fromEntityId` AND the same `type` AND either
 * name DIFFERENT `toEntityId` values, or name the SAME object with an ASSERTED OPPOSITION between
 * their stored forces. Nothing else is required and nothing else is consulted: no allowlist, no
 * cardinality declaration, no confidence threshold.
 *
 * The second class exists because the first one could not express a denial: `opposed_polarity`
 * (`core/semantic/guards.ts`) decides `direct_contradiction` for same-subject + same-predicate +
 * same-OBJECT claims, so a selector that only paired different objects kept the decisive arm
 * unreachable on a real compile. It is admitted on the STRENGTH OF A DECLARATION — the two rows'
 * `modality:polarity` pair is one the guard's opposition table lists — never on names, spelling or
 * similarity, and a row that states no force is not opposed.
 *
 * ## Why this replaces `core/lint/contradiction-pairs.ts`
 *
 * That module already groups assertions by subject and predicate — and it cannot
 * emit a single pair today. `declaredContradictionPairs`
 * (`core/lint/contradiction-pairs.ts:111`) reads `FUNCTIONAL_RELATION_TYPES`
 * (`core/lint/functional-relation-types.ts:28`), which is EMPTY by human decision,
 * and its grouping rule keeps only types declared functionally single-valued. With
 * an empty declaration its result is empty BY CONSTRUCTION (S6). Seeding the
 * allowlist is a domain decision about which relations are single-valued, and no
 * relation type is declared single-valued today, so this unit does not seed it.
 *
 * The two modules therefore answer different questions. That one applies a
 * FORMAL rule: two objects for a declared single-valued predicate is a violation.
 * This one retrieves a CANDIDATE: the same subject and predicate with differing
 * objects is the functional-collision SHAPE, and whether it actually contradicts is
 * a judgement this module is not entitled to make — the classifier (phase 3B, JEV)
 * decides. Retrieval may be broader than the formal rule precisely because it is
 * not a verdict; what it must not be is unbounded, which is what S1's neighbourhood
 * scope and {@link DEFAULT_MAX_CANDIDATE_PAIRS} enforce.
 *
 * ## Scope: the affected neighbourhood (S1)
 *
 * S1 fixes the input contract — the engine evaluates the graph diff, not the whole
 * knowledge graph, so retrieval runs over the affected neighbourhood rather than
 * all combinations. Two filters implement it, in this order:
 *
 * 1. only edges of `change.stackId` take part, because two stacks are two graphs
 *    and an edge from another stack shares no meaning with this one;
 * 2. at least one edge of a pair is INCIDENT to the change set: its `fromEntityId`
 *    or its `toEntityId` is a touched entity. The `to` side matters — a compile
 *    usually adds the object of an existing assertion, and the collision only
 *    appears when that object arrives.
 *
 * The result is a cascade trigger, not a scan: an untouched pair of edges that
 * collides is not retrieved here, because the compile that would have made it
 * relevant did not touch it.
 *
 * ## Cost (S9)
 *
 * This is a pure function over an in-memory edge list: no database, no client, no
 * I/O, no embeddings, and no billing. It is the reason the only billable call in
 * the engine is the single classifier request per candidate that a caller later
 * chooses to make — and an over-broad candidate set is therefore a cost defect as
 * well as a noise defect, which is what the pair bound is for.
 *
 * ## Determinism
 *
 * The same edges in a different input order produce the same candidates in the same
 * positions. {@link ContradictionCandidate.key} sorts the two objects, so the key of
 * a pair does not depend on which side was named first, and the output is sorted by
 * that key. Order is a property of the graph, never of the retrieval.
 *
 * The STATED total order (S16), component by component: lexicographic on
 * `(subjectId, predicate, lower object id, higher object id, id of the edge named
 * first, id of the edge named second)`. Every component is a stable string compared by
 * code unit, so the order cannot follow a `Map`'s insertion order, a `Set`'s iteration
 * order, or the order the source returned its rows in — which is what lets the cap
 * keep the SAME pairs on two runs, instead of an arbitrary prefix that would make a
 * contradiction re-report and a resolved one come back.
 *
 * ## Two pairing keys, and when the second one runs
 *
 * The FIRST pass is the current `from\0type` grouping (subject + predicate), unchanged and
 * byte-for-byte: same pairs, same order, same `pairKey` strings, same cap. Its candidate identity is
 * `${stackId}|${subject}|${type}|${lowerObject}|${higherObject}`, plus a sorted force suffix for a
 * same-object pair.
 *
 * The SECOND pass is the unordered endpoint-set key `{a,b}\0type`, and it is enabled ONLY for
 * relationship types the Stack's ontology declares antisymmetric (`antisymmetricRelationshipTypes`).
 * Absent or empty declaration leaves the pass off, so a graph with no axiom produces output
 * byte-identical to the first pass alone. Its grouping key is
 * `min(from,to) + GROUP_SEPARATOR + max(from,to) + GROUP_SEPARATOR + type`, over two distinct
 * endpoint entities (a self-loop is excluded from this pass).
 *
 * What the unordered pass admits inside one group:
 *
 * - a REVERSAL pair: two distinct edges with `e1.from === e2.to` and `e1.to === e2.from`. This is
 *   the new class, and it is the reason the pass exists — an opposite-direction pair of a declared
 *   antisymmetric type cannot be seen by the subject-grouped pass at all;
 * - a SAME-DIRECTION pair (same subject AND same object, since the group already fixes the unordered
 *   endpoint set) only on the existing asserted-opposition rule that `visitOfPair` uses. Identical-
 *   direction duplicate edges (for example two `activo PRECEDES firma` rows stating the same force,
 *   which is agreement rather than a contradiction) are NEVER candidates.
 *
 * DEDUPE RULE, on edge ids rather than key strings: the current pass runs first and collects the set
 * of emitted edge-id pairs, ordered by {@link compareEdges} and keyed `${idA}\0${idB}`; the unordered
 * pass skips any pair whose edge-id pair is already in that set. That suppresses the overlap class —
 * a force-opposed same-object pair the current pass already emitted — so a pair both keys produce is
 * reported once, under the current key it always had.
 *
 * The unordered pass key is {@link unorderedPairKey}:
 * `${stackId}|${type}|${lowerEndpoint}|${upperEndpoint}|${lowerEdgeId}|${upperEdgeId}` (six
 * `|`-separated segments: endpoints code-unit sorted, then the two edge ids in {@link compareEdges}
 * order, no force suffix). It is order-independent because both the endpoints and the edge ids are
 * sorted rather than read from the edge named first, and it cannot collide with the current pass's
 * five-segment different-object key or seven-segment force-suffixed same-object key. The edge ids are
 * load-bearing: a duplicate forward edge `A PRECEDES B` beside one reverse edge `B PRECEDES A` yields
 * two reversal pairs that would otherwise share one `stack|type|lower|upper` key, and
 * `(stack_id, candidate_key)` is the verdict store's primary key — they would overwrite each other.
 */

import { opposesStatedForce } from "../semantic/guards.js";
import type { ClaimForce } from "../claim-force.js";
import type { ContradictionCandidate, GraphChange, RelationshipEdge } from "./types.js";

/**
 * How many candidates one change set may hand to the classifier by default.
 *
 * A bound rather than a policy: candidate retrieval is free and the classifier is
 * not, so the number of requests one ingest can cause has to have a ceiling even
 * when the graph is large. 200 is generous for a single compile's neighbourhood and
 * small enough that one pathological diff cannot turn into thousands of requests.
 */
export const DEFAULT_MAX_CANDIDATE_PAIRS = 200;

/** The separator inside the internal subject-and-predicate group key. */
const GROUP_SEPARATOR = "\u0000";

/**
 * Compare two strings by code unit, never by `localeCompare`.
 *
 * `localeCompare` follows the host's collation, so two machines could order the same
 * pair differently, mint two keys for one disagreement, and let a resolved
 * contradiction re-report.
 *
 * @param left - One string.
 * @param right - The other.
 * @returns A negative number, zero, or a positive number, as `sort` expects.
 */
function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/**
 * Order two edges of one pair, so "both touched" has one answer.
 *
 * The id is the edge's identity in the graph, so it is the only stable tiebreaker
 * available; the endpoints are compared after it only to keep the order total for
 * inputs that reuse an id.
 *
 * @param left - One edge.
 * @param right - The other.
 * @returns A negative number, zero, or a positive number, as `sort` expects.
 */
function compareEdges(left: RelationshipEdge, right: RelationshipEdge): number {
  return (
    compareCodeUnits(left.id, right.id) ||
    compareCodeUnits(left.toEntityId, right.toEntityId) ||
    compareCodeUnits(left.fromEntityId, right.fromEntityId)
  );
}

/**
 * Whether an edge is incident to the change set, through either endpoint (S1).
 *
 * @param edge - The edge to test.
 * @param touched - The compile's touched entity row ids.
 * @returns `true` when the edge's subject or object is a touched entity.
 */
function isIncidentTo(edge: RelationshipEdge, touched: ReadonlySet<string>): boolean {
  return touched.has(edge.fromEntityId) || touched.has(edge.toEntityId);
}

/**
 * The force one edge states, or `undefined` when the row states none.
 *
 * Half a pair is treated as no force: the store refuses a half-stated force at the write side
 * (`core/claim-force.ts`), so a half here can only be a hand-built edge, and completing it would be
 * the guess this engine does not make.
 *
 * @param edge - The projected row.
 * @returns The force both halves present, or `undefined`.
 */
function statedForceOf(edge: RelationshipEdge): ClaimForce | undefined {
  if (edge.polarity === undefined || edge.modality === undefined) return undefined;
  return { polarity: edge.polarity, modality: edge.modality };
}

/**
 * Whether two edges about ONE object ARE an asserted opposition.
 *
 * The criterion, in one sentence: the pair is admitted because a DECLARATION ON THE ROW says the two
 * assertions oppose — their stored `modality:polarity` pair is one the guard's own opposition table
 * lists — and nothing is inferred from names, spelling or similarity. That is what makes this
 * admission precise instead of permissive, and it is why `core/semantic/guards.ts` exports the
 * lookup rather than this module keeping a second copy of the table.
 *
 * A row that states no force is NOT opposed, and it is stated here rather than left to a comparison:
 * `undefined !== undefined` is false, but so is `undefined !== "negative"`, and a rule written as a
 * polarity INEQUALITY would admit a pair whose only difference is which side stayed silent.
 *
 * @param left - One edge of the pair.
 * @param right - The other.
 * @returns `true` only for a pair the opposition table lists.
 */
function assertsOpposition(left: RelationshipEdge, right: RelationshipEdge): boolean {
  const leftForce = statedForceOf(left);
  const rightForce = statedForceOf(right);
  if (leftForce === undefined || rightForce === undefined) return false;
  return opposesStatedForce(leftForce, rightForce);
}

/**
 * Whether this visit is the ONE visit of an unordered pair, and whether the pair is admitted.
 *
 * Two classes, and they are not symmetric:
 *
 * - DIFFERENT objects is the functional-collision shape this module has always retrieved: same
 *   subject, same predicate, two objects, admitted whoever settles it, visited once by the code-unit
 *   order of the object ids.
 * - The SAME object is admitted only for the asserted opposition above — and it has to be, or the
 *   guard's decisive arm (`opposed_polarity`) can never see the pair it exists to decide. Visited
 *   once by {@link compareEdges}, which also keeps an edge from pairing with itself.
 *
 * @param edge - One edge of the group.
 * @param peer - The other.
 * @returns `true` when the pair is admitted and this is its single visit.
 */
function visitOfPair(edge: RelationshipEdge, peer: RelationshipEdge): boolean {
  if (!admitsPair(edge, peer)) return false;
  if (edge.toEntityId !== peer.toEntityId) {
    return compareCodeUnits(edge.toEntityId, peer.toEntityId) < 0;
  }
  return compareEdges(edge, peer) < 0;
}

/**
 * Whether two edges form an admitted pair under the grouping rule: same Stack, subject and
 * predicate, and either different objects or one object with asserted opposition.
 *
 * @param left - One edge of the pair.
 * @param right - The other edge.
 * @returns `true` when the pair is admitted.
 */
function admitsPair(left: RelationshipEdge, right: RelationshipEdge): boolean {
  if (left.stackId !== right.stackId) return false;
  if (left.fromEntityId !== right.fromEntityId) return false;
  if (left.type !== right.type) return false;
  return left.toEntityId !== right.toEntityId || assertsOpposition(left, right);
}

/**
 * The force suffix of one edge, `polarity:modality`, as the key spells it.
 *
 * @param edge - The edge.
 * @returns The stated force, or empty text for a row that states none.
 */
function forceSuffixOf(edge: RelationshipEdge): string {
  const force = statedForceOf(edge);
  return force === undefined ? "" : `${force.polarity}:${force.modality}`;
}

/**
 * The pair's stable identity: stack, subject, predicate, and the two objects sorted.
 *
 * A pair about ONE object appends both forces, sorted, and that suffix is load-bearing rather than
 * decoration: `(stack_id, candidate_key)` is the PRIMARY KEY of the verdict store
 * (`db/migration_contradiction_verdicts.sql`), so two distinct same-object pairs — "required"
 * against "not required", and "prohibited" against "asserted" — would otherwise share one key and
 * one of the two verdicts would overwrite the other. Only this class carries the suffix, so every
 * key written for a different-object pair is byte-identical to what it was before.
 *
 * @param left - One edge of the pair.
 * @param right - The other edge.
 * @returns The key, identical for `(left, right)` and `(right, left)`.
 */
function pairKey(left: RelationshipEdge, right: RelationshipEdge): string {
  const [objectA, objectB] =
    compareCodeUnits(left.toEntityId, right.toEntityId) <= 0
      ? [left.toEntityId, right.toEntityId]
      : [right.toEntityId, left.toEntityId];
  const base = `${left.stackId}|${left.fromEntityId}|${left.type}|${objectA}|${objectB}`;
  if (objectA !== objectB) return base;
  const [forceA, forceB] =
    compareCodeUnits(forceSuffixOf(left), forceSuffixOf(right)) <= 0
      ? [forceSuffixOf(left), forceSuffixOf(right)]
      : [forceSuffixOf(right), forceSuffixOf(left)];
  return `${base}|${forceA}|${forceB}`;
}

/**
 * One candidate, with the touched side named as the pair's starting point (S1).
 *
 * @param left - One edge of the pair; the two edges must name different objects.
 * @param right - The other edge of the pair.
 * @param touched - The compile's touched entity row ids.
 * @returns The candidate, or `undefined` when the pair is outside the neighbourhood.
 */
function pairFor(
  left: RelationshipEdge,
  right: RelationshipEdge,
  touched: ReadonlySet<string>,
  key: string,
): ContradictionCandidate | undefined {
  const leftTouched = isIncidentTo(left, touched);
  const rightTouched = isIncidentTo(right, touched);
  if (!leftTouched && !rightTouched) return undefined;
  const touchedEdge = leftTouched && (!rightTouched || compareEdges(left, right) <= 0) ? left : right;
  const peerEdge = touchedEdge === left ? right : left;
  return { touchedEdge, peerEdge, key };
}

/**
 * The candidates inside one subject-and-predicate group.
 *
 * Every unordered pair is visited once: the objects are compared by code unit and an
 * ordering that is not ascending is skipped, which is also what makes an edge
 * unable to pair with itself.
 *
 * @param group - Edges sharing one subject and one predicate.
 * @param touched - The compile's touched entity row ids.
 * @returns The candidates of this group, in input order.
 */
function candidatesWithin(
  group: readonly RelationshipEdge[],
  touched: ReadonlySet<string>,
): readonly ContradictionCandidate[] {
  return pairCandidates(group, touched, visitOfPair, (edge, peer) => pairKey(edge, peer));
}

/**
 * Visits every unordered pair of one group once and builds the candidates the caller admits.
 *
 * @param group - Edges sharing one grouping key.
 * @param touched - The compile's touched entity row ids.
 * @param admit - Whether a visit is an admitted pair's single visit.
 * @param keyOf - How the admitted pair is identified.
 * @param emitted - Edge-id pairs already emitted by the current pass, when deduping.
 * @returns The candidates of this group.
 */
function pairCandidates(
  group: readonly RelationshipEdge[],
  touched: ReadonlySet<string>,
  admit: (edge: RelationshipEdge, peer: RelationshipEdge) => boolean,
  keyOf: (edge: RelationshipEdge, peer: RelationshipEdge) => string,
  emitted?: ReadonlySet<string>,
): readonly ContradictionCandidate[] {
  const candidates: ContradictionCandidate[] = [];
  for (const edge of group) {
    for (const peer of group) {
      if (!admit(edge, peer)) continue;
      if (emitted?.has(edgeIdPairKey(edge, peer)) === true) continue;
      const candidate = pairFor(edge, peer, touched, keyOf(edge, peer));
      if (candidate !== undefined) candidates.push(candidate);
    }
  }
  return candidates;
}

/**
 * The two endpoints of one edge, code-unit sorted, for the unordered pass.
 *
 * @param edge - The edge.
 * @returns The lower and higher endpoint ids.
 */
function sortedEndpointsOf(edge: RelationshipEdge): readonly [string, string] {
  return compareCodeUnits(edge.fromEntityId, edge.toEntityId) <= 0
    ? [edge.fromEntityId, edge.toEntityId]
    : [edge.toEntityId, edge.fromEntityId];
}

/**
 * Whether this visit is the ONE visit of an unordered group pair, and whether it is admitted.
 *
 * Reversal and same-direction are the only two shapes a group with a fixed unordered endpoint set
 * and distinct endpoints can hold. Reversal is the new antisymmetry class and needs no force;
 * same-direction collapses to the existing same-object rule and is admitted only on asserted
 * opposition, which keeps identical-direction duplicates (agreement) out.
 *
 * @param edge - One edge of the group.
 * @param peer - The other.
 * @returns `true` when the pair is admitted and this is its single visit.
 */
function visitOfUnorderedPair(edge: RelationshipEdge, peer: RelationshipEdge): boolean {
  const reversal = edge.fromEntityId === peer.toEntityId && edge.toEntityId === peer.fromEntityId;
  if (reversal) return compareEdges(edge, peer) < 0;
  const sameDirection =
    edge.fromEntityId === peer.fromEntityId && edge.toEntityId === peer.toEntityId;
  return sameDirection && assertsOpposition(edge, peer) && compareEdges(edge, peer) < 0;
}

/**
 * The unordered pass's stable identity: stack, predicate, both endpoints sorted, and both edge ids.
 *
 * The two edge ids are sorted by {@link compareEdges}, so the key is identical whichever edge was
 * named first but distinct for two different edge pairs over the same endpoint set (for example two
 * forward edges against one reverse edge), which the persistence primary key requires.
 *
 * @param left - One edge of the pair; both share the unordered endpoint set and the type.
 * @param right - The other edge of the pair.
 * @returns The six-segment key, identical for `(left, right)` and `(right, left)` and distinct from {@link pairKey}.
 */
function unorderedPairKey(left: RelationshipEdge, right: RelationshipEdge): string {
  const [lower, upper] = sortedEndpointsOf(left);
  const [first, second] = compareEdges(left, right) <= 0 ? [left, right] : [right, left];
  return `${left.stackId}|${left.type}|${lower}|${upper}|${first.id}|${second.id}`;
}

/**
 * The edge-id identity the dedupe set keys on, ordered by the module's edge comparator.
 *
 * @param left - One edge of the pair.
 * @param right - The other.
 * @returns Both edge ids joined by the group separator, in {@link compareEdges} order.
 */
function edgeIdPairKey(left: RelationshipEdge, right: RelationshipEdge): string {
  const [first, second] = compareEdges(left, right) <= 0 ? [left, right] : [right, left];
  return `${first.id}${GROUP_SEPARATOR}${second.id}`;
}

/**
 * The edges of one stack with a declared antisymmetric type, grouped by unordered endpoint set.
 *
 * @param edges - The retrieved edges, in any order.
 * @param stackId - The stack the compile wrote into.
 * @param declaredTypes - The declaration's antisymmetric relationship types.
 * @returns One group per distinct `{from,to}` set and type, self-loops and other stacks dropped.
 */
function unorderedGroupsOfStack(
  edges: readonly RelationshipEdge[],
  stackId: string,
  declaredTypes: ReadonlySet<string>,
): readonly (readonly RelationshipEdge[])[] {
  return groupsInStack(edges, stackId, (edge) => {
    if (!declaredTypes.has(edge.type)) return undefined;
    if (edge.fromEntityId === edge.toEntityId) return undefined;
    const [lower, upper] = sortedEndpointsOf(edge);
    return `${lower}${GROUP_SEPARATOR}${upper}${GROUP_SEPARATOR}${edge.type}`;
  });
}

/**
 * The candidates one unordered endpoint-set group contributes, after the edge-id dedupe.
 *
 * @param group - Edges sharing one unordered endpoint set and one declared antisymmetric type.
 * @param touched - The compile's touched entity row ids.
 * @param emitted - Edge-id pairs the current pass already emitted.
 * @returns The candidates of this group the current pass did not already produce.
 */
function unorderedCandidatesWithin(
  group: readonly RelationshipEdge[],
  touched: ReadonlySet<string>,
  emitted: ReadonlySet<string>,
): readonly ContradictionCandidate[] {
  return pairCandidates(
    group,
    touched,
    visitOfUnorderedPair,
    (edge, peer) => unorderedPairKey(edge, peer),
    emitted,
  );
}

/**
 * Groups one stack's edges by a caller-chosen key, dropping edges the key declines.
 *
 * @param edges - The retrieved edges, in any order.
 * @param stackId - The stack the compile wrote into.
 * @param keyOf - The grouping key, or `undefined` to drop the edge.
 * @returns One group per distinct key, other stacks dropped.
 */
function groupsInStack(
  edges: readonly RelationshipEdge[],
  stackId: string,
  keyOf: (edge: RelationshipEdge) => string | undefined,
): readonly (readonly RelationshipEdge[])[] {
  const groups = new Map<string, RelationshipEdge[]>();
  for (const edge of edges) {
    if (edge.stackId !== stackId) continue;
    const key = keyOf(edge);
    if (key === undefined) continue;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [edge]);
    else group.push(edge);
  }
  return [...groups.values()];
}

/**
 * The edges of one stack, grouped by subject and predicate (S1's first filter).
 *
 * @param edges - The retrieved edges, in any order.
 * @param stackId - The stack the compile wrote into.
 * @returns One group per distinct subject-and-predicate, other stacks dropped.
 */
function groupsOfStack(
  edges: readonly RelationshipEdge[],
  stackId: string,
): readonly (readonly RelationshipEdge[])[] {
  return groupsInStack(
    edges,
    stackId,
    (edge) => `${edge.fromEntityId}${GROUP_SEPARATOR}${edge.type}`,
  );
}

/**
 * Order two candidates by the stated total order (S16).
 *
 * The pair's key already carries the stack, the subject, the predicate and both sorted
 * object ids; the two edge ids are the tiebreak that makes the order TOTAL for two
 * pairs of edges sharing both objects (a duplicate assertion with a distinct row id),
 * so no comparator returns 0 for two different candidates and `sort` is never left to
 * break a tie with insertion order. {@link compareEdges} is reused for it, so the edge
 * id stays the primary component of that tiebreak.
 *
 * @param left - One candidate.
 * @param right - The other.
 * @returns A negative number, zero, or a positive number, as `sort` expects.
 */
function compareCandidates(left: ContradictionCandidate, right: ContradictionCandidate): number {
  return (
    compareCodeUnits(left.key, right.key) ||
    compareEdges(left.touchedEdge, right.touchedEdge) ||
    compareEdges(left.peerEdge, right.peerEdge)
  );
}

/**
 * Whether a DECLARATION marks this candidate decidable, rather than one a model must settle.
 *
 * It is the same-object comparison and nothing else: {@link visitOfPair} admits a pair about ONE
 * object only when the two stored forces are an opposition the guard's table lists, so a candidate
 * whose endpoints name the same object IS a pair the guard decides (`opposed_polarity`), and one
 * whose endpoints differ is the functional-collision shape that asks a model. The two facts are the
 * same fact read from two sides, which is why this is a comparison and not a second predicate.
 *
 * @param candidate - One candidate.
 * @returns `true` for the class the guard decides.
 */
function isDeclaredDecidable(candidate: ContradictionCandidate): boolean {
  return candidate.touchedEdge.toEntityId === candidate.peerEdge.toEntityId;
}

/**
 * Orders the candidate set so the decidable pairs come FIRST, then the stated total order (S16).
 *
 * ## Why ranking happens before the ceiling
 *
 * The ceiling exists to bound what a compile COSTS, never to decide which facts are looked at. With
 * a key-only order a full window could keep a hundred pairs nobody can decide and drop the one pair
 * a declaration settles — a lost contradiction dressed as a budget. Ranking first means the ceiling
 * still bounds the bill and stops choosing the evidence: the pairs that CAN be decided are examined,
 * and the ones a model must judge fill whatever the ceiling has left.
 *
 * The rank is two-valued on purpose: it is not a score, not a confidence and not a cost model. An
 * undecidable pair is not worth less; it is simply not the pair this repository can settle from the
 * data it already holds. Inside each rank the order is {@link compareCandidates}, unchanged, so a
 * graph with no decidable pair orders EXACTLY as it did before this function existed.
 *
 * @param left - One candidate.
 * @param right - The other.
 * @returns A negative number, zero, or a positive number, as `sort` expects.
 */
function compareByDecidability(left: ContradictionCandidate, right: ContradictionCandidate): number {
  const leftRank = isDeclaredDecidable(left) ? 0 : 1;
  const rightRank = isDeclaredDecidable(right) ? 0 : 1;
  if (leftRank !== rightRank) return leftRank - rightRank;
  return compareCandidates(left, right);
}

/**
 * Counts a dropped slice by the class each member belongs to.
 *
 * @param dropped - The candidates the ceiling removed, in ranked order.
 * @returns The two counts, whose sum is the number of dropped candidates.
 */
function countByClass(dropped: readonly ContradictionCandidate[]): DroppedByClass {
  let decidable = 0;
  for (const candidate of dropped) {
    if (isDeclaredDecidable(candidate)) decidable += 1;
  }
  return { decidable, undecidable: dropped.length - decidable };
}

/**
 * What a ceiling removed, BY CLASS.
 *
 * A single dropped count is a zero with extra steps: it cannot tell "the cap removed twelve pairs
 * nobody could decide" from "the cap removed the one pair the guard could". The two numbers below
 * are those two facts, and `decidable + undecidable` is the `droppedCandidates` total rather than a
 * second account of it.
 */
export interface DroppedByClass {
  /** Pairs a DECLARATION marks decidable: same subject, same predicate, same object, opposed force. */
  readonly decidable: number;
  /** Every other pair: the functional-collision shape, which asks a model rather than a table. */
  readonly undecidable: number;
}

/**
 * What one retrieval selected: the candidates the cap admitted, and how many existed (S16).
 *
 * The total is reported alongside the kept list because a cap that says nothing about
 * what it removed is indistinguishable from a neighbourhood that held nothing else — and it now
 * also says WHICH KIND it removed, for the reason {@link DroppedByClass} gives.
 */
export interface CandidateSelection {
  /** The candidates handed to the classifier, in the RANKED stated order (decidable first). */
  readonly candidates: readonly ContradictionCandidate[];
  /** How many candidates the ordering produced BEFORE the cap. */
  readonly totalCandidates: number;
  /** The cap that was applied; never negative. */
  readonly maxPairs: number;
  /** What the cap removed, by class. */
  readonly droppedByClass: DroppedByClass;
}

/**
 * The candidates one compile's change set retrieves, with what the cap removed (S1, S9, S16).
 *
 * @param edges - The retrieved relationship edges, in any order.
 * @param change - The compile's change set, which scopes retrieval to its stack and neighbourhood.
 * @param options - `maxPairs` bounds the output after RANKING; defaults to
 * {@link DEFAULT_MAX_CANDIDATE_PAIRS}, and a non-positive value retrieves nothing.
 * @returns The kept candidates in the ranked order, the pre-cap total, the cap, and what it removed
 *   by class.
 */
export function selectCandidatePairs(
  edges: readonly RelationshipEdge[],
  change: GraphChange,
  options: {
    readonly maxPairs?: number;
    readonly antisymmetricRelationshipTypes?: readonly string[];
  } = {},
): CandidateSelection {
  const touched = new Set(change.touchedEntityIds);
  const declaredAntisymmetric = new Set(options.antisymmetricRelationshipTypes ?? []);
  const current = groupsOfStack(edges, change.stackId).flatMap((group) =>
    candidatesWithin(group, touched),
  );
  const emitted = new Set(
    current.map((candidate) => edgeIdPairKey(candidate.touchedEdge, candidate.peerEdge)),
  );
  const unordered =
    declaredAntisymmetric.size === 0
      ? []
      : unorderedGroupsOfStack(edges, change.stackId, declaredAntisymmetric).flatMap((group) =>
          unorderedCandidatesWithin(group, touched, emitted),
        );
  const ordered = [...current, ...unordered].sort(compareByDecidability);
  const maxPairs = Math.max(0, options.maxPairs ?? DEFAULT_MAX_CANDIDATE_PAIRS);
  const kept = ordered.slice(0, maxPairs);
  return {
    candidates: kept,
    totalCandidates: ordered.length,
    maxPairs,
    droppedByClass: countByClass(ordered.slice(maxPairs)),
  };
}

/**
 * The candidates one compile's change set retrieves, capped (S1, S6, S9).
 *
 * The candidate list alone, for callers that do not report truncation. The count they
 * are not asking for still exists: see {@link selectCandidatePairs}.
 *
 * @param edges - The retrieved relationship edges, in any order.
 * @param change - The compile's change set, which scopes retrieval to its stack and neighbourhood.
 * @param options - `maxPairs` bounds the output after sorting; defaults to
 * {@link DEFAULT_MAX_CANDIDATE_PAIRS}, and a non-positive value retrieves nothing.
 * @returns One candidate per unordered pair of edges asserting the same thing about
 * different objects, sorted by key.
 */
export function candidatePairs(
  edges: readonly RelationshipEdge[],
  change: GraphChange,
  options: {
    readonly maxPairs?: number;
    readonly antisymmetricRelationshipTypes?: readonly string[];
  } = {},
): readonly ContradictionCandidate[] {
  return selectCandidatePairs(edges, change, options).candidates;
}
