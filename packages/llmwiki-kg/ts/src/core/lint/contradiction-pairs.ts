/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-pairs.ts
 * @description The contradiction seam: one pure function that turns relationship assertions into
 * contradiction PAIRS, and one production entry point that reads this repository's declared
 * cardinality allowlist. Nothing here queries a database, calls a model or emits a finding.
 *
 * ## What a pair is, and what it is not
 *
 * A contradiction pair is two assertions about the SAME subject and the SAME attribute carrying
 * different objects (S1). That is the whole definition: no semantic similarity, no embedding, no
 * `assessSemanticConflict` model path, no tunable threshold. Detection later judges such a pair; the
 * kernel here only states which pairs exist.
 *
 * ## Why the declaration decides, and multiplicity alone does not
 *
 * Two objects under one subject contradict only if the ontology says that relationship is
 * SINGLE-VALUED. A graph that stores `billing uses gateway` and `billing uses ledger` is not thereby
 * contradicted — it is a subject with two objects, which the schema permits
 * (`packages/llmwiki-kg/db/schema.sql:203`). So an assertion group produces pairs only when its
 * relationship type appears in the caller's declaration, and today that declaration is empty:
 * {@link FUNCTIONAL_RELATION_TYPES} names no type, because nothing in this repository declares
 * cardinality (`core/lint/functional-relation-types.ts` recounts the evidence). An undeclared type
 * never produces a pair, which is the difference between reporting an unknown and inventing one.
 *
 * ## Why the output is sorted rather than merely deduplicated
 *
 * Two runs over the same rows must produce the same list, so nothing may depend on the order the
 * assertions arrived in. Objects are deduplicated per group and sorted, pairs are emitted in
 * lexicographic combination order, and the result is sorted by subject, then attributes, then object
 * ids. A caller diffing two reports is then comparing facts, not row arrival order.
 */
import {
  FUNCTIONAL_RELATION_TYPES,
  isDeclaredFunctionalRelationType,
} from "./functional-relation-types.js";

/** One stored relationship row, reduced to what the pair predicate reads. */
export interface RelationAssertion {
  /** The subject of the assertion, as stored. */
  readonly fromEntityId: string;
  /** The attribute the assertion states, in the ontology's own vocabulary. */
  readonly relationshipType: string;
  /** The object the assertion names, as stored. */
  readonly toEntityId: string;
}

/** Two different objects one declared single-valued subject carries for one attribute. */
export interface ContradictionPair {
  /** The subject both assertions agree on. */
  readonly fromEntityId: string;
  /** The attribute that is declared single-valued. */
  readonly relationshipType: string;
  /** The lexicographically smaller object id. */
  readonly firstToEntityId: string;
  /** The lexicographically larger object id. */
  readonly secondToEntityId: string;
}

/** The identity of a group: one subject, one attribute (S1's "same entity, same attribute"). */
interface GroupKey {
  readonly fromEntityId: string;
  readonly relationshipType: string;
}

/** One subject-and-attribute group, with the distinct objects its assertions named. */
interface Group {
  readonly key: GroupKey;
  readonly objects: readonly string[];
}

/** Two object ids that form one unordered combination. */
interface ObjectPair {
  readonly first: string;
  readonly second: string;
}

/**
 * Safe key separator: PostgreSQL `text` cannot store a NUL byte, so neither a subject id nor a
 * relationship type can contain it.
 */
const GROUP_KEY_SEPARATOR = "\u0000";

/**
 * Every contradiction pair in a set of assertions, read against the caller's declaration.
 *
 * @param assertions - The relationship assertions to read; order is irrelevant.
 * @param declaredFunctionalTypes - The relationship types the caller declares single-valued.
 * @returns One pair per unordered combination of two distinct objects in a declared group, sorted by
 * subject, then attribute, then object ids. Empty when the declaration is empty or no group qualifies.
 */
export function contradictionPairs(
  assertions: readonly RelationAssertion[],
  declaredFunctionalTypes: readonly string[],
): readonly ContradictionPair[] {
  return groupsFor(assertions, declaredFunctionalTypes)
    .flatMap((group) => pairsFor(group))
    .sort(comparePairs);
}

/**
 * The production entry point: pairs read against this repository's declared allowlist.
 *
 * With today's empty {@link FUNCTIONAL_RELATION_TYPES} this returns `[]` BY CONSTRUCTION, for any
 * input: no type is declared single-valued, so no group qualifies. That is the intended state of a
 * seam built before the domain decision (`odd/tasks/contradiction-channel.md`, `## Survey evidence`),
 * and the reason an empty declaration is not the same statement as "no type is single-valued".
 *
 * @param assertions - The relationship assertions to read; order is irrelevant.
 * @returns The contradiction pairs the declared allowlist admits.
 */
export function declaredContradictionPairs(
  assertions: readonly RelationAssertion[],
): readonly ContradictionPair[] {
  return contradictionPairs(assertions, FUNCTIONAL_RELATION_TYPES);
}

/**
 * The declared groups that carry at least one object, deduplicated per subject-and-attribute.
 *
 * @param assertions - The assertions to filter and group.
 * @param declaredFunctionalTypes - The relationship types the caller declares single-valued.
 * @returns The groups in first-seen order, each with its distinct object ids sorted.
 */
function groupsFor(
  assertions: readonly RelationAssertion[],
  declaredFunctionalTypes: readonly string[],
): readonly Group[] {
  const objectsByKey = new Map<string, { key: GroupKey; objects: Set<string> }>();
  for (const assertion of assertions) {
    const { fromEntityId, relationshipType, toEntityId } = assertion;
    if (!isDeclaredFunctionalRelationType(declaredFunctionalTypes, relationshipType)) continue;
    const key: GroupKey = { fromEntityId, relationshipType };
    const id = groupIdOf(key);
    const group = objectsByKey.get(id) ?? { key, objects: new Set<string>() };
    group.objects.add(toEntityId);
    objectsByKey.set(id, group);
  }
  return [...objectsByKey.values()].map(({ key, objects }) => ({ key, objects: [...objects].sort() }));
}

/**
 * The group's identity as a map key.
 *
 * @param key - The subject and attribute the group is keyed by.
 * @returns A string no other `(subject, attribute)` pair can produce.
 */
function groupIdOf(key: GroupKey): string {
  return `${key.fromEntityId}${GROUP_KEY_SEPARATOR}${key.relationshipType}`;
}

/**
 * One pair per unordered combination of two distinct objects in the group.
 *
 * @param group - The group, whose object ids are already distinct and sorted.
 * @returns The group's pairs, sorted by their object ids.
 */
function pairsFor(group: Group): readonly ContradictionPair[] {
  return combinationsOf(group.objects).map(({ first, second }) => ({
    fromEntityId: group.key.fromEntityId,
    relationshipType: group.key.relationshipType,
    firstToEntityId: first,
    secondToEntityId: second,
  }));
}

/**
 * The unordered pairs of a sorted list: each object with every object after it.
 *
 * @param objects - Distinct, sorted object ids.
 * @returns Every combination of two distinct objects, in lexicographic order.
 */
function combinationsOf(objects: readonly string[]): readonly ObjectPair[] {
  return objects.flatMap((first, index) =>
    objects.slice(index + 1).map((second) => ({ first, second })),
  );
}

/**
 * Order two pairs deterministically, so output never depends on input order.
 *
 * @param left - The first pair.
 * @param right - The second pair.
 * @returns A negative, zero or positive number, in the conventional comparator sense.
 */
function comparePairs(left: ContradictionPair, right: ContradictionPair): number {
  return (
    compareText(left.fromEntityId, right.fromEntityId) ||
    compareText(left.relationshipType, right.relationshipType) ||
    compareText(left.firstToEntityId, right.firstToEntityId) ||
    compareText(left.secondToEntityId, right.secondToEntityId)
  );
}

/**
 * Order two ids lexicographically.
 *
 * @param left - The first id.
 * @param right - The second id.
 * @returns -1, 0 or 1.
 */
function compareText(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}
