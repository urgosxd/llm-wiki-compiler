/**
 * @file packages/llmwiki-kg/ts/src/core/lint/classes.ts
 * @description The one mapping from a finding's class to the table it is about — `entity` rows
 * live in `ontology_entities`, relationship rows in `ontology_relationships`.
 *
 * ## Why this is one declaration and not one per module
 *
 * The schema carries no discriminator column: a row's class IS its table, so a rule that wants to
 * speak about a class has to name a table, and the name is the same fact in every rule that does
 * it. Two copies of that map are two definitions of one thing — the moment one is corrected the
 * two rules disagree about which table a class is, and every count taken through the stale copy is
 * silently about the wrong rows. So the map is declared once here and imported by the rules that
 * read a class-specific column: A8's detector and A11's composition records.
 *
 * ## Why the values are string literals instead of identifiers
 *
 * The rows are read with `sql.raw`, which interpolates the identifier into the statement, so the
 * values must be exactly the names PostgreSQL expects: lower-case, unqualified, and in the same
 * schema the rest of the package reads. Nothing here is user input — the only caller-side value is
 * a `KgFindingClass`, whose union is two members — which is what keeps `sql.raw` safe at these two
 * call sites.
 */
import type { KgFindingClass } from "./findings.js";

/**
 * The table each class counts, written out so a caller cannot ask for a table no module read.
 *
 * Keyed by the class the finding carries (S2): the class is table identity, and this map is the
 * only place that identity is spelled.
 */
export const CLASS_TABLES = {
  entity: "ontology_entities",
  relationship: "ontology_relationships",
} as const satisfies Readonly<Record<KgFindingClass, string>>;
