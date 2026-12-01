/**
 * @file packages/llmwiki-kg/ts/src/core/lint/type-consistency.ts
 * @description A8's detector: the entity and relationship `type` values a Stack's rows actually
 * hold, compared in both directions with the type values the Stack's ontology declares, plus the
 * one finding that records the ontology's silence about acyclicity (S5a).
 *
 * ## Why this direction can fire at all
 *
 * The `type` columns are unconstrained text (`schema-kg-ontology.ts`, `type: text("type")
 * .notNull()` on both tables), and the ontology is a nullable, editable jsonb column. Write-time
 * enforcement (`rejectTriplet`) only ever judges a triplet against the declaration IN FORCE at
 * that moment: a row stored while the column was NULL, or before a declaration was tightened,
 * violates the CURRENT declaration with no code path ever crossing the guard. That drift is what
 * this rule reports — a used type the ontology cannot describe is a real defect, so it is a
 * `warning`, while a declared type nothing uses is only information, so it is `info`.
 *
 * ## Why the Stack's absence of a declaration emits NOTHING
 *
 * `readStackOntology` answers `undefined` for a Stack that declared nothing, and there is no
 * comparison to make: not "everything is undeclared", which would be a false accusation against
 * every row, and not a refusal finding, which would be a finding about a comparison that never
 * happened. The refusal belongs to A8's axis record, where `no-verificado` and its reason can
 * say so once. So the detector returns an empty list, and the operator learns the truth from the
 * axis rather than from a graph full of warnings nobody should act on.
 *
 * ## Why acyclicity is one finding per Stack, and only while nothing is declared
 *
 * A declaration may assert relationship types acyclic, per type and opt-in
 * (`Ontology.acyclicRelationshipTypes`, empty when the key is absent). While it names none, nothing
 * selects which types a cycle could be judged over, so cycle validation over graph data is
 * unavailable — a fact about the DECLARATION, stated once. One finding per relationship type would
 * say the same thing N times and would grow with the Stack rather than with the defect, so the
 * subject is the declaration (`ontology:acyclicity`), never a type.
 *
 * The finding is therefore CONDITIONAL on that emptiness, not unconditional: once a type is
 * declared acyclic, `no relationship type is declared acyclic` is false, and a report cannot say it
 * in the same breath as `A10` measuring the declaration. Nothing positive is emitted in its place:
 * the affirmative fact about a declaration already reaches the report through `A10`, and a second
 * claim about the same declaration here would be two reports of one fact, free to disagree.
 *
 * ## Why the reads are exported
 *
 * A8's axis records measure THIS detector's findings (S7), and a measurement needs the two
 * populations: the distinct type values present, and the types declared. Both are reads of the
 * same substrate the detector read, not a second detection, so the reads live here once and the
 * axis module calls them rather than writing its own SQL. A second copy of the column name or the
 * class-to-table mapping is how two modules start disagreeing about what A8 counted.
 *
 * ## Why the ontology is read through the caller's handle
 *
 * `loadStoredOntology` exists and is the package's standalone reader, but it opens its own client
 * from `config.DATABASE_URL` and therefore sits outside the request's transaction — and outside
 * the tenant binding the routes apply for row-level security. A lint that ran inside a request
 * must read the row the request can see, through the handle it was given, so the column is read
 * here with the same statement idiom the package already uses inside a transaction
 * (`routes/backfeed/ontology-gate.ts`, `core/catalog/stack-catalog.ts`) and the meaning of the
 * column is left where it belongs: `readStackOntology`.
 *
 * ## Why matching is exact, and why there is no fold here
 *
 * `validateOntology` already normalises every DECLARED type to upper case, and the write paths
 * store what it approved. A value that differs by case is therefore a value the ontology does not
 * describe, and folding the two sides together would be a second name fold — the class of bug
 * this campaign already paid for once (`normalizeCatalogName` is the one real fold, and a SQL copy
 * of it disagreed on 5 of 25 inputs while every test was green). The comparison is exact, and a
 * finding names the value as stored so the operator can see it.
 *
 * Read-only and deterministic (S1): every statement is a `select`, and the result depends only on
 * the rows present.
 */
import { sql } from "drizzle-orm";

import type { Threat } from "@repo/foundation";

import type { Database } from "../../db.js";
import type { Ontology } from "../ontology.js";
import { readStackOntology } from "../stack_ontology.js";
import { CLASS_TABLES } from "./classes.js";
import {
  sortFindings,
  type KgFinding,
  type KgFindingClass,
  type KgSeverity,
  type KgTier,
} from "./findings.js";

/** The undeclared direction's rule id: a value the rows hold that the declaration does not name. */
export const KG_TYPE_UNDECLARED_RULE = "kg.type-undeclared";

/** The unused direction's rule id: a declared type no row of this Stack uses. */
export const KG_TYPE_UNUSED_RULE = "kg.type-unused";

/**
 * S5a's rule id: the ontology declares no relationship type acyclic, so cycles cannot be judged.
 *
 * Fires only while no type is declared acyclic — see {@link acyclicityFindings}. The id, the class,
 * the severity and the message are unchanged by that condition, so a consumer keyed on this rule
 * keeps the rule it already had.
 */
export const KG_ONTOLOGY_ACYCLICITY_RULE = "kg.ontology-acyclicity-undeclared";

/** The subject of S5a's finding: the DECLARATION, never a type, so it cannot repeat per type. */
export const ACYCLICITY_SUBJECT = "ontology:acyclicity";

/**
 * The severity the undeclared direction speaks at: a used type the ontology cannot describe is a
 * real defect, so it is louder than the unused direction below.
 */
export const KG_TYPE_UNDECLARED_SEVERITY: KgSeverity = "warning";

/** The undeclared direction's provenance tier: the stored values decide it, so it reproduces. */
export const KG_TYPE_UNDECLARED_TIER: KgTier = "deterministic";

/**
 * The threat the undeclared direction DECLARES, which is `MEDIUM`.
 *
 * A stored `type` value the index ontology does not declare is the graph asserting a class its own
 * model denies: every row keyed on that value claims to be something the declaration has no
 * definition for. That is the band for a graph contradicting itself, and it is why this direction is
 * louder here than the unused one below, which reports the opposite kind of fact.
 *
 * Typed `Threat` rather than `Threat | undefined` so a declared tier cannot be mistaken for the
 * omission beside it, and consumed by the builder as an ordinary property.
 */
export const KG_TYPE_UNDECLARED_THREAT: Threat = "MEDIUM";

/**
 * The severity the unused direction speaks at: nothing is wrong with the graph, the declaration is
 * simply ahead of it, so this direction is information rather than a defect.
 */
export const KG_TYPE_UNUSED_SEVERITY: KgSeverity = "info";

/** The unused direction's provenance tier: a comparison of two stored sets, so it reproduces. */
export const KG_TYPE_UNUSED_TIER: KgTier = "deterministic";

/**
 * The threat the unused direction DECLARES, which is `LOW`.
 *
 * A declared type no row uses asserts nothing false about the graph: it reports that the declaration
 * is ahead of the corpus. Information about the model, not a contradiction of it, which is the whole
 * difference between this row and the undeclared direction above.
 *
 * Typed `Threat` rather than `Threat | undefined` so a declared tier cannot be mistaken for the
 * omission beside it, and consumed by the builder as an ordinary property.
 */
export const KG_TYPE_UNUSED_THREAT: Threat = "LOW";

/** The severity S5a's silence speaks at: a fact about the DECLARATION, so it is information. */
export const KG_ONTOLOGY_ACYCLICITY_SEVERITY: KgSeverity = "info";

/** S5a's provenance tier: the stored declaration decides it, so re-running reproduces it. */
export const KG_ONTOLOGY_ACYCLICITY_TIER: KgTier = "deterministic";

/**
 * The threat S5a's silence DECLARES, which is `MEDIUM`.
 *
 * ## The ruling, recorded because it corrects the band criterion
 *
 * The criterion this unit started from — `HIGH` is "a property that makes the whole graph
 * untrustworthy" — was incomplete. In THIS system `HIGH` has a sharper meaning: it is the tier that
 * REFUSES AN INGEST (`BLOCKING_DIMENSIONS = ["kg"]`,
 * `packages/wiki/src/dimensions/blocking-eligibility.ts:40`), so writing `HIGH` on a rule is a
 * product decision about who stops the run. This finding fires on the COMMON CASE — every Stack
 * whose ontology declares no acyclic type — so `HIGH` would refuse every ingest into every such
 * Stack until a human edits the ontology. That makes the product unusable, and the remedy is not in
 * the document being ingested: no ruling on one ingest can fix a declaration. This rule reports that
 * cycle validation is INAPPLICABLE to the Stack, and there is nothing for a run-blocking human to
 * rule on.
 *
 * `MEDIUM` keeps it above its flat-list floor, which was the defect being fixed: it outranks
 * `kg.orphan-entity`'s `LOW`, so a Stack with no structural validation no longer renders with the
 * weight of an orphaned glossary term. `info` severity beside a `MEDIUM` threat is the correct
 * pairing — the quietest voice at the gravest tier available to it, because loudness and gravity are
 * independent axes (`packages/foundation/src/lint-threat.ts`).
 *
 * Typed `Threat` rather than `Threat | undefined` so a declared tier cannot be mistaken for the
 * omission beside it, and consumed by the builder as an ordinary property.
 */
export const KG_ONTOLOGY_ACYCLICITY_THREAT: Threat = "MEDIUM";

/**
 * The engine and the assumption all three of A8's findings carry, stated once.
 *
 * One constant rather than three literal pairs because the three findings are one rule family over
 * one read, so three copies could drift into three claims about where they were produced. What it
 * says: `deterministic`, because a declared constraint settles all three and no model or entailment
 * is consulted, and `closed-world`, because each direction reads a value the rows or the
 * declaration do not hold as a defect (an undeclared type, an unused declaration, a silence about
 * acyclicity). An open-world reading would report none of them, since the missing side may exist
 * where this graph cannot look.
 */
const DECLARATION_ENGINE = { engine: "deterministic", assumption: "closed-world" } as const;

/** The distinct `type` values one Stack's rows hold, per class. */
export interface UsedTypes {
  /** Every distinct entity type present, sorted, whatever the row's verdict. */
  readonly entity: readonly string[];
  /** Every distinct relationship type present, sorted, whatever the row's verdict. */
  readonly relationship: readonly string[];
}

/**
 * Read one table's distinct type values for a Stack.
 *
 * The table comes from {@link CLASS_TABLES}, the package's one class-to-table declaration: a map
 * written out again here would be a second definition of which table a class is.
 *
 * `distinct` in SQL rather than in JavaScript so the values compared are exactly the ones stored,
 * and `order by type` so the row order PostgreSQL happens to return cannot reach the report.
 * No verdict filter is applied: a refused row is a STORED row, and its type is a value the graph
 * holds — which is the same premise every axis of the health report states.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param entityClass - Which table to read.
 * @param stackId - The Stack whose rows are read.
 * @returns The distinct values, ascending.
 */
async function distinctTypes(
  tx: Database,
  entityClass: KgFindingClass,
  stackId: string,
): Promise<readonly string[]> {
  const rows = await tx.execute<{ type: string }>(sql`
    select distinct type
    from ${sql.raw(CLASS_TABLES[entityClass])}
    where stack_id = ${stackId}
    order by type
  `);
  return rows.map((row) => row.type);
}

/**
 * Read every distinct type value the Stack's rows hold, per class.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack to read.
 * @returns Both classes' distinct values, ascending.
 */
export async function readUsedTypes(tx: Database, stackId: string): Promise<UsedTypes> {
  return {
    entity: await distinctTypes(tx, "entity", stackId),
    relationship: await distinctTypes(tx, "relationship", stackId),
  };
}

/**
 * Read the Stack's declaration as an ontology, or `undefined` when it declared none.
 *
 * The column is read raw and handed to `readStackOntology`, which is the one place that decides
 * what a NULL column means and the one place that validates a stored document.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose declaration is read.
 * @returns The validated ontology, or `undefined` when the column is NULL.
 * @throws {OntologyError} When a declaration is present but malformed: a lint that silently
 *   skipped an unreadable declaration would report a clean graph it never compared.
 */
export async function readStackDeclaration(
  tx: Database,
  stackId: string,
): Promise<Ontology | undefined> {
  const rows = await tx.execute<{ ontology: unknown }>(
    sql`select ontology from stacks where id = ${stackId}`,
  );
  return readStackOntology(rows[0]?.ontology ?? null);
}

/**
 * One value of `values` that `others` does not hold, in the order `values` states them.
 *
 * @param values - The side whose leftovers are wanted.
 * @param others - The side it is compared with.
 * @returns The values absent from `others`.
 */
function difference(values: readonly string[], others: readonly string[]): readonly string[] {
  const present = new Set(others);
  return values.filter((value) => !present.has(value));
}

/**
 * The finding for a type value a row holds and the declaration does not name.
 *
 * @param entityClass - Which table holds it, and therefore which class the finding belongs to.
 * @param type - The stored value, quoted verbatim so the reader can find the row.
 * @returns A `warning`: the graph contains something the ontology cannot describe.
 */
function undeclaredFinding(entityClass: KgFindingClass, type: string): KgFinding {
  return {
    rule: KG_TYPE_UNDECLARED_RULE,
    severity: KG_TYPE_UNDECLARED_SEVERITY,
    tier: KG_TYPE_UNDECLARED_TIER,
    class: entityClass,
    subject: type,
    message: `${entityClass} type "${type}" is not declared in the index ontology`,
    ...DECLARATION_ENGINE,
    threat: KG_TYPE_UNDECLARED_THREAT,
  };
}

/**
 * The finding for a declared type that no row of this Stack uses.
 *
 * @param entityClass - Which declaration field named it, and therefore its class.
 * @param type - The declared value, quoted verbatim.
 * @returns An `info`: nothing is wrong with the graph, the declaration is simply ahead of it.
 */
function unusedFinding(entityClass: KgFindingClass, type: string): KgFinding {
  return {
    rule: KG_TYPE_UNUSED_RULE,
    severity: KG_TYPE_UNUSED_SEVERITY,
    tier: KG_TYPE_UNUSED_TIER,
    class: entityClass,
    subject: type,
    message: `ontology declares ${entityClass} type "${type}" but no ${entityClass} in this index uses it`,
    ...DECLARATION_ENGINE,
    threat: KG_TYPE_UNUSED_THREAT,
  };
}

/**
 * The one finding recording that the ontology declares no relationship type acyclic.
 *
 * @returns An `info` in the relationship class, whose subject is the declaration.
 */
function acyclicityFinding(): KgFinding {
  return {
    rule: KG_ONTOLOGY_ACYCLICITY_RULE,
    severity: KG_ONTOLOGY_ACYCLICITY_SEVERITY,
    tier: KG_ONTOLOGY_ACYCLICITY_TIER,
    class: "relationship",
    subject: ACYCLICITY_SUBJECT,
    message: "no relationship type is declared acyclic, so cycle validation is unavailable",
    ...DECLARATION_ENGINE,
    threat: KG_ONTOLOGY_ACYCLICITY_THREAT,
  };
}

/**
 * The acyclicity silence, emitted only while the declaration names no acyclic relationship type.
 *
 * The condition is the emptiness of `acyclicRelationshipTypes`, and it is not a judgement about the
 * graph: a type the declaration leaves undeclared is unknown, never acyclic (S1), so silence about
 * acyclicity is reported verbatim — and the moment one type IS declared, the same sentence becomes
 * a false statement about a declaration `A10` is measuring. Empty list and absent key are one state,
 * because `validateOntology` fills an absent key with `[]`.
 *
 * @param ontology - The validated declaration this Stack stored.
 * @returns The one silence finding when nothing is declared acyclic, otherwise no finding — never a
 *   positive one in its place.
 */
function acyclicityFindings(ontology: Ontology): readonly KgFinding[] {
  return ontology.acyclicRelationshipTypes.length === 0 ? [acyclicityFinding()] : [];
}

/**
 * Detect every A8 finding for one Stack, plus the ontology's acyclicity silence (S5a).
 *
 * Findings only: this function builds no axis record, states no count and names no population —
 * `type-consistency-axis.ts` measures what this returns, so one detector and one set of findings
 * feed the whole axis (S7).
 *
 * @param tx - Transaction or handle carrying the reads. Nothing is written through it.
 * @param stackId - The Stack whose stored rows are judged.
 * @returns The findings, ordered by rule, class and subject; an empty list when the Stack
 *   declared no ontology, because there is nothing to compare and no silence to report about a
 *   declaration that does not exist. The acyclicity silence appears only when the declaration names
 *   no acyclic relationship type.
 * @throws {OntologyError} When the stored declaration is present but malformed.
 */
export async function detectTypeConsistency(
  tx: Database,
  stackId: string,
): Promise<readonly KgFinding[]> {
  const ontology = await readStackDeclaration(tx, stackId);
  if (ontology === undefined) return [];
  const used = await readUsedTypes(tx, stackId);
  return sortFindings([
    ...difference(used.entity, ontology.entityTypes).map((type) => undeclaredFinding("entity", type)),
    ...difference(used.relationship, ontology.relationshipTypes).map((type) =>
      undeclaredFinding("relationship", type),
    ),
    ...difference(ontology.entityTypes, used.entity).map((type) => unusedFinding("entity", type)),
    ...difference(ontology.relationshipTypes, used.relationship).map((type) =>
      unusedFinding("relationship", type),
    ),
    ...acyclicityFindings(ontology),
  ]);
}
