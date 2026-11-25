/**
 * @file packages/llmwiki-kg/ts/src/core/lint/functional-relation-types.ts
 * @description The relationship types this repository KNOWS to be single-valued, and the predicate
 * that reads that declaration. The list is EMPTY — because nothing in this repository declares
 * relationship cardinality, not because the answer is "none".
 *
 * ## Why empty means unknown, and never "no type is single-valued"
 *
 * The two readings are not the same claim and only one of them is evidence-backed. "No type here is
 * known to be single-valued" is what the survey found; "no type is single-valued" would be an axiom
 * nothing states. The difference is the whole reason this file exists as a declaration instead of a
 * literal `[]` at a call site: an empty declaration can be filled by a human decision, while a
 * predicate that guesses turns absence of evidence into a verdict.
 *
 * The in-repo precedent for that split is `Ontology.acyclicRelationshipTypes`
 * (`packages/llmwiki-kg/ts/src/core/ontology.ts:90-104`), which states it for the neighbouring
 * question: *"Empty means nothing is declared acyclic, which is the DEFAULT and not a permission"*,
 * and *"Every consumer must treat an absent type as unknown, never as acyclic."* This allowlist
 * inherits both sentences unchanged.
 *
 * ## The evidence, and what it does not say
 *
 * - `type` is FREE TEXT: `type text not null` with no CHECK and no enum
 *   (`packages/llmwiki-kg/db/schema.sql:188`; the table is `:181-204`). Any verb phrase an extractor
 *   emits is a legal relationship type, so no closed set exists to annotate.
 * - The catalog declares DOMAIN AND RANGE only (`core/catalog/default_catalog.ts:80-120`), and
 *   `CONSTRAINTS` pins one `(from, relation, to)` type pairing per relation (`:129-135`). Neither
 *   field says how many objects one subject may carry.
 * - `core/rdf/rules.ts` states A9's sentence — a forbidden domain/range PAIR — and the shapes engine
 *   behind it declares no cardinality term at all: `maxCount`, `minCount` and every other
 *   at-most-one vocabulary appear nowhere in `core/rdf/shapes.ts`, `core/rdf/validate.ts` or
 *   `core/rdf/projection.ts`. A9 enforces domain and range, and never at-most-one.
 * - The unique constraint is `unique_edge_per_stack (stack_id, from_entity_id, to_entity_id, type)`
 *   (`packages/llmwiki-kg/db/schema.sql:203`). It forbids the SAME edge twice; it permits MANY
 *   objects per `(subject, type)`.
 * - No fixture in this repository has ever inserted two relationship rows of one type from one
 *   subject, so multiplicity is unobserved for every type. Unobserved is not forbidden.
 *
 * The survey that recorded this per-relationship-type is `odd/tasks/contradiction-channel.md`
 * (`## Survey evidence`), including the blocker: *which relationship types are single-valued in this
 * ontology* is a domain decision, not a code question.
 *
 * ## Adding a type here is a design act
 *
 * An entry asserts that this ontology forbids a second object for that subject and type — the claim
 * a contradiction finding then makes about a graph that holds two. So an entry requires a human
 * decision naming a real cardinality source, never a plausible guess, never a list of the relation
 * names that "look" functional. Until such a decision exists, this constant stays empty and an
 * undeclared type must never produce a pair: silence is the honest report of an unknown, while a
 * guessed allowlist reports contradictions the ontology never asserted.
 */

/**
 * The relationship types declared single-valued. Empty: see this file's header for the survey and
 * for why an empty declaration is unknown rather than "none".
 */
export const FUNCTIONAL_RELATION_TYPES: readonly string[] = [];

/**
 * Whether the caller's declaration says this relationship type is single-valued.
 *
 * Takes the declaration as a parameter so a caller can be tested against a synthetic declaration
 * without editing the production allowlist, and so the empty default above can never be mistaken for
 * a predicate that "does not work".
 *
 * @param declared - The declaration to read, normally {@link FUNCTIONAL_RELATION_TYPES}.
 * @param relationshipType - The relationship type the assertion carries, as stored.
 * @returns `true` only when the declaration names this exact type.
 */
export function isDeclaredFunctionalRelationType(
  declared: readonly string[],
  relationshipType: string,
): boolean {
  return declared.includes(relationshipType);
}
