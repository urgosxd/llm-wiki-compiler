/**
 * @file packages/llmwiki-kg/ts/src/core/lint/relationship-consistency.ts
 * @description A9's detector: every relationship whose PAIR of endpoint types falls outside the
 * domain and range the Stack's ontology declares for that relationship type. The verdict is the
 * SHACL engine's, evaluated over the Stack's RDF projection; this module is the lint's door to it.
 *
 * ## Why the TypeScript comparison is gone rather than kept behind a flag
 *
 * S2: two validators for one rule is the fault class this repository has already shipped twice, and
 * a flag that can select either one is the same defect with a switch on it — the disagreement is
 * still possible, and only the default decides which side a Stack was judged by. The shapes and the
 * projection were compared against the TypeScript rule node for node over one shared corpus before
 * it was deleted (the differential, and its output, are in the commit body that removed both), so
 * the deletion is evidence-backed rather than hopeful. What remains is ONE implementation and one
 * contract: the cases in `relationship-consistency.test.ts` and the engine's own pins in
 * `core/rdf/validate.test.ts`.
 *
 * ## Why this module still exists at all, instead of its callers importing the adapter
 *
 * Because two names outlive the comparison and four call sites import them FROM HERE: the rule id
 * (`relationship-consistency-axis.ts`, `mcp/accept-finding.ts`, two suites) and
 * {@link readRelationshipRowCount} (the axis measurement, which owns the denominator). The rule id's
 * DEFINITION moved to `core/rdf/rules.ts` so the sentence exists once; the re-export below keeps the
 * import path that predates the migration. Keeping the detector itself here is what makes
 * `lint-stack.ts` read the same as it did — a migration that also rewrote every call site would
 * have made two changes reviewable at once, and only one of them is about validation.
 *
 * ## Why this rule can fire on rows the write path guarded
 *
 * `rejectTriplet` refuses a violating triplet before persistence, but it judges a triplet against
 * the declaration IN FORCE at that moment. The ontology is a nullable, editable jsonb column, so a
 * row stored while it was NULL (every entity and relationship type admitted), or stored before a
 * declaration was tightened, violates the CURRENT declaration with no code path ever crossing the
 * guard. That is the drift this rule reports: the graph on disk is read against the declaration on
 * disk, and the two are allowed to disagree.
 *
 * ## Why an unconstrained type produces NO finding
 *
 * The declaration's silence is not a prohibition. A relationship type absent from
 * `constraintsOf` is one the ontology says nothing about, so nothing can be violated, and the shapes
 * state that directly: `core/rdf/shapes.ts` emits a shape only for a type that declares a domain or
 * a range. Reporting the other types' rows would turn every unconstrained type into a wall of
 * warnings an operator cannot act on, and the honest statement about a declaration that constrains
 * nothing is A9's axis refusal (`relationship-consistency-axis.ts`), not a per-row finding.
 *
 * ## Why "inside the domains" is closure, and where that closure is stated now
 *
 * A type satisfies a requirement when it IS one of the declared types or descends from one through
 * `subtypes` (`core/ontology.ts`), which is the predicate the write-time guard uses. The shapes
 * express exactly that as `sh:class` over the hierarchy the declaration states — no second reading
 * of the contract, and no axiom beyond it (S5). Comparing raw strings instead would report a
 * violation the ontology itself permits, and the case that pins it is in the suite beside this file.
 *
 * ## Why the ontology is read through the caller's handle
 *
 * `loadStoredOntology` opens its own client from `config.DATABASE_URL`, so it sits outside the
 * request's transaction and outside the tenant binding the routes apply for row-level security. A
 * lint that ran inside a request must read the row the request can see, through the handle it was
 * given — `readStackDeclaration` is this package's lint-side reader of exactly that idiom, and A8
 * already shares it, so there is one reader of the column rather than two that can drift. The
 * adapter takes the same handle and reads through it, which is why this detector passes `tx` on.
 *
 * Read-only and deterministic (S1): every statement behind this module is a `select`, and the result
 * depends only on the rows present.
 */
import { sql } from "drizzle-orm";

import type { Database } from "../../db.js";
import { KG_RELATIONSHIP_DOMAIN_RANGE_RULE } from "../rdf/rules.js";
import { validateRelationshipsWithShapes } from "../rdf/validate.js";
import { retirementClause } from "../retirement-filter.js";
import type { KgFinding } from "./findings.js";

export { KG_RELATIONSHIP_DOMAIN_RANGE_RULE };

/**
 * Count the Stack's relationship rows — A9's denominator.
 *
 * Every row counts, whatever its verdict and whether or not its type is constrained, because the
 * population a rule ran over is the rows that exist and not the subset it happened to judge.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose rows are counted.
 * @returns How many relationship rows the Stack holds.
 */
export async function readRelationshipRowCount(tx: Database, stackId: string): Promise<number> {
  const rows = await tx.execute<{ total: number }>(sql`
    select count(*)::int as total from ontology_relationships where stack_id = ${stackId}
      ${retirementClause()}
  `);
  return rows[0]?.total ?? 0;
}

/**
 * Detect every A9 finding for one Stack.
 *
 * Findings only: this function builds no axis record, states no count and names no population —
 * `relationship-consistency-axis.ts` measures what this returns, so one detector and one set of
 * findings feed the whole axis (S7). It is also the ONLY path to a relationship verdict: the shapes
 * engine answers, and this function returns what the engine's adapter derived from its report.
 *
 * @param tx - Transaction or handle carrying the reads. Nothing is written through it.
 * @param stackId - The Stack whose stored rows are judged.
 * @returns The findings, ordered by rule, class, subject and message. Empty when the Stack declared
 *   no ontology, or when the declaration constrains no relationship type: the shapes graph is then
 *   empty and the engine conforms, so there is no pair to judge and the refusal belongs to the axis
 *   record rather than to a graph full of warnings.
 * @throws {OntologyError} When the stored declaration is present but malformed.
 */
export async function detectRelationshipConsistency(
  tx: Database,
  stackId: string,
): Promise<readonly KgFinding[]> {
  const outcome = await validateRelationshipsWithShapes(tx, stackId);
  return outcome.findings;
}
