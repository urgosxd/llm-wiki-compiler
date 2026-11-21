/**
 * @file packages/llmwiki-kg/ts/src/core/lint/relationship-consistency.ts
 * @description A9's detector: every relationship row whose PAIR of endpoint types falls outside
 * the domain and range the Stack's ontology declares for that row's relationship type.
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
 * The declaration's silence is not a prohibition. `constraintsOf` is a map keyed by the types that
 * DO declare a pair, and a relationship type absent from it is unconstrained — the ontology says
 * nothing about what it may connect, so nothing can be violated. Reporting its rows would turn
 * every unconstrained type into a wall of warnings an operator cannot act on, and the honest
 * statement about a declaration that constrains nothing is A9's axis refusal
 * (`relationship-consistency-axis.ts`), not a per-row finding.
 *
 * ## Why "inside the domains" means `isEntityTypeAllowed`, not a string comparison
 *
 * The declaration's own reading of "falls inside" is the predicate the write-time guard uses: a
 * type satisfies a requirement when it IS one of the declared types or descends from one through
 * `subtypes` (`core/ontology.ts`). Comparing the raw strings instead would report a violation the
 * ontology itself permits — `STARTUP` joining an `EMPLOYS` whose domain is `COMPANY` — a false
 * accusation produced by a lint that re-implemented the contract instead of calling it.
 *
 * What is NOT reused is `endpointViolates`, which owns the other half of the rule: an EMPTY domains
 * or ranges list means "any declared type", so an unconstrained side passes without a lookup. That
 * function is private to `core/ontology.ts` and this module may not edit that file, so the four-line
 * guard is stated here once, beside the read that needs it.
 *
 * ## Why the comparison is exact, and why there is no fold here
 *
 * `validateOntology` normalises every DECLARED type through `normalizeType`, and the write paths
 * store what it approved, so a stored value differing by case is a value the ontology does not
 * describe and folding the two sides would be a second name fold — the class of bug this campaign
 * already paid for once (`normalizeCatalogName` is the one real fold). The comparison is exact and
 * case-sensitive, and the finding names the endpoint types as stored so an operator can find them.
 *
 * ## Why one finding per distinct pair, not one per row
 *
 * A finding carries no row identity: two rows joining the same pair of TYPES would produce two
 * byte-identical sentences, which is noise rather than a second fact — a reader cannot act on the
 * difference because there is none. The read is therefore DISTINCT over `(type, from type, to
 * type)`, which states the rule's actual subject: this relationship type connects these two kinds
 * of thing, and the declaration forbids it. Which individual rows did so is A4's statement about
 * the rows themselves.
 *
 * ## Why the ontology is read through the caller's handle
 *
 * `loadStoredOntology` opens its own client from `config.DATABASE_URL`, so it sits outside the
 * request's transaction and outside the tenant binding the routes apply for row-level security. A
 * lint that ran inside a request must read the row the request can see, through the handle it was
 * given — `readStackDeclaration` is this package's lint-side reader of exactly that idiom, and A8
 * already shares it, so there is one reader of the column rather than two that can drift.
 *
 * Read-only and deterministic (S1): every statement is a `select`, and the result depends only on
 * the rows present.
 */
import { sql } from "drizzle-orm";

import type { Database } from "../../db.js";
import type { Ontology, RelationshipConstraint } from "../ontology.js";
import { isEntityTypeAllowed } from "../ontology.js";
import type { KgFinding } from "./findings.js";
import { readStackDeclaration } from "./type-consistency.js";

/** S4's rule id: a pair the ontology does not permit for that relationship type. */
export const KG_RELATIONSHIP_DOMAIN_RANGE_RULE = "kg.relationship-domain-range";

/** One relationship row reduced to what the rule judges: its type and its endpoints' types. */
interface RelationshipPair {
  /** The relationship type the row holds, as stored. */
  readonly type: string;
  /** The entity type of `from_entity_id`, as stored. */
  readonly fromType: string;
  /** The entity type of `to_entity_id`, as stored. */
  readonly toType: string;
}

/**
 * Read one distinct pair of endpoint types per relationship type, in the Stack.
 *
 * The endpoints' types come from `ontology_entities`, never from the relationship row: the row
 * carries two ids and nothing that says what kind of thing each one is. `distinct` in SQL so the
 * pairs compared are exactly the pairs stored, and the ordering so PostgreSQL's heap order cannot
 * reach the report.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose rows are read.
 * @returns Every distinct `(type, from type, to type)` triple, ordered.
 */
async function readRelationshipPairs(
  tx: Database,
  stackId: string,
): Promise<readonly RelationshipPair[]> {
  const rows = await tx.execute<{ type: string; from_type: string; to_type: string }>(sql`
    select distinct rel.type, src.type as from_type, dst.type as to_type
    from ontology_relationships rel
    join ontology_entities src on src.id = rel.from_entity_id
    join ontology_entities dst on dst.id = rel.to_entity_id
    where rel.stack_id = ${stackId}
    order by rel.type, from_type, to_type
  `);
  return rows.map((row) => ({ type: row.type, fromType: row.from_type, toType: row.to_type }));
}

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
  `);
  return rows[0]?.total ?? 0;
}

/**
 * Whether one endpoint type falls outside a declared domain or range list.
 *
 * An empty list means "any declared type" — the declaration's own reading, which `rejectTriplet`
 * applies — so an unconstrained side passes without a lookup. A constrained side is judged by
 * {@link isEntityTypeAllowed}, which admits a declared subtype of a required type.
 *
 * @param ontology - The ontology supplying the subtype hierarchy.
 * @param type - The endpoint's stored entity type.
 * @param allowed - The declared domains or ranges for this relationship type.
 * @returns True when the endpoint is outside the declaration.
 */
function endpointOutside(
  ontology: Ontology,
  type: string,
  allowed: readonly string[],
): boolean {
  if (allowed.length === 0) return false;
  return !isEntityTypeAllowed(ontology, type, allowed);
}

/**
 * The finding for one pair the declaration forbids, in S4's exact words.
 *
 * @param pair - The relationship type and the two endpoint types it joins.
 * @param constraint - The declaration the pair was judged against.
 * @returns A `warning` in the relationship class, subject the relationship type.
 */
function violationFinding(pair: RelationshipPair, constraint: RelationshipConstraint): KgFinding {
  return {
    rule: KG_RELATIONSHIP_DOMAIN_RANGE_RULE,
    severity: "warning",
    tier: "deterministic",
    class: "relationship",
    subject: pair.type,
    message:
      `relationship type "${pair.type}" connects ${pair.fromType} to ${pair.toType}, ` +
      `which the ontology does not permit: "${pair.type}" allows domains ` +
      `[${constraint.domains.join(", ")}] and ranges [${constraint.ranges.join(", ")}]`,
  };
}

/**
 * Compare two strings by code unit, so the order is a property of the data and not of a locale.
 *
 * @param left - First string.
 * @param right - Second string.
 * @returns A negative, zero or positive number, as a comparator requires.
 */
function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * Put findings in the one order the lint reports them.
 *
 * Sorted by rule, then class, then subject — never by the order rows arrived in, which is a
 * property of PostgreSQL's heap and not of the graph. One subject is deliberately NOT unique here:
 * a single relationship type may connect several pairs the declaration forbids, so the message is
 * the final key and two runs over unchanged data still produce the same list, which is what makes a
 * diff between two lints mean something.
 *
 * @param findings - The findings to order.
 * @returns A new, ordered list.
 */
function sorted(findings: readonly KgFinding[]): readonly KgFinding[] {
  return [...findings].sort(
    (left, right) =>
      compareText(left.rule, right.rule) ||
      compareText(left.class, right.class) ||
      compareText(left.subject, right.subject) ||
      compareText(left.message, right.message),
  );
}

/**
 * Detect every A9 finding for one Stack.
 *
 * Findings only: this function builds no axis record, states no count and names no population —
 * `relationship-consistency-axis.ts` measures what this returns, so one detector and one set of
 * findings feed the whole axis (S7).
 *
 * @param tx - Transaction or handle carrying the reads. Nothing is written through it.
 * @param stackId - The Stack whose stored rows are judged.
 * @returns The findings, ordered by rule, class, subject and message. Empty when the Stack declared
 *   no ontology, or when the declaration constrains no relationship type: there is no pair to judge
 *   and the refusal belongs to the axis record, not to a graph full of warnings.
 * @throws {OntologyError} When the stored declaration is present but malformed.
 */
export async function detectRelationshipConsistency(
  tx: Database,
  stackId: string,
): Promise<readonly KgFinding[]> {
  const ontology = await readStackDeclaration(tx, stackId);
  if (ontology === undefined || ontology.constraintsOf.size === 0) return [];
  const findings: KgFinding[] = [];
  for (const pair of await readRelationshipPairs(tx, stackId)) {
    const constraint = ontology.constraintsOf.get(pair.type);
    if (constraint === undefined) continue;
    const outsideDomain = endpointOutside(ontology, pair.fromType, constraint.domains);
    const outsideRange = endpointOutside(ontology, pair.toType, constraint.ranges);
    if (outsideDomain || outsideRange) findings.push(violationFinding(pair, constraint));
  }
  return sorted(findings);
}
