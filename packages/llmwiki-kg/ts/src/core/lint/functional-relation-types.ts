/**
 * @file packages/llmwiki-kg/ts/src/core/lint/functional-relation-types.ts
 * @description The relationship types this repository KNOWS to be single-valued, and the predicate
 * that reads that declaration. The list is EMPTY — because a HUMAN DECIDED that no relationship type
 * is functionally single-valued today. That is **decided none**, not pending discovery.
 *
 * ## Empty here is a decision, not an absence
 *
 * The survey behind this file (`odd/tasks/contradiction-channel.md`, `## Survey evidence`) recorded
 * every relationship type as `unknown`, and it was right to: no source in this repository declared
 * cardinality either way. That open question has since been answered by the human — **no relationship
 * type is functionally single-valued today** — and that answer is a DECISION, not an absence of one.
 * So this constant reads "decided none": it is no longer a placeholder for a survey still running,
 * and a reader must not treat its emptiness as "nobody has looked yet".
 *
 * What has NOT changed is the mechanism, and the distinction still matters: the predicate must never
 * infer functionality from a graph. "No type is declared functional" and "this type is not
 * functional" produce the same silence for a given type, and only a declaration may speak. The
 * difference is the whole reason this file exists as a declaration instead of a literal `[]` at a
 * call site: a declared "none" can be revised by a human decision in one line, while a predicate that
 * guesses turns absence of evidence into a verdict, and a guess cannot be reviewed.
 *
 * The in-repo precedent for that split is `Ontology.acyclicRelationshipTypes`
 * (`packages/llmwiki-kg/ts/src/core/ontology.ts:90-104`), which states it for the neighbouring
 * question: *"Empty means nothing is declared acyclic, which is the DEFAULT and not a permission"*,
 * and *"Every consumer must treat an absent type as unknown, never as acyclic."* This allowlist
 * inherits both sentences unchanged as the rule for how a caller READS this declaration.
 *
 * ## Where a future declaration belongs
 *
 * If functionality is ever declared, it belongs beside `acyclicRelationshipTypes` in the per-stack
 * ontology declaration (`packages/llmwiki-kg/ts/src/core/ontology.ts:104`), not in a module constant:
 * cardinality is a property of one stack's ontology, exactly like acyclicity, and a module constant
 * can only ever describe every stack at once.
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
 * The per-relationship-type record of all of the above is `odd/tasks/contradiction-channel.md`
 * (`## Survey evidence`), together with the human's ruling that *which relationship types are
 * single-valued in this ontology* is a domain decision, not a code question — and that the answer is
 * "none today".
 *
 * ## Adding a type here is a design act
 *
 * An entry asserts that this ontology forbids a second object for that subject and type — the claim
 * a contradiction finding then makes about a graph that holds two. So an entry requires a human
 * decision naming a real cardinality source, never a plausible guess, never a list of the relation
 * names that "look" functional. The current decision names no such source, so this constant stays
 * empty and an undeclared type must never produce a pair: silence is the honest report of "none
 * declared", while a guessed allowlist reports contradictions the ontology never asserted.
 */

/**
 * The relationship types declared single-valued. Empty: decided none, by human decision — see this
 * file's header, and never read this emptiness as "pending discovery".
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
