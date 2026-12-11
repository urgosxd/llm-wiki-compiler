/**
 * @file packages/llmwiki-kg/ts/src/core/retirement-filter.ts
 * @description The ONE predicate that makes a retired graph row absent from every read (S3).
 *
 * ## The rule, in one sentence
 *
 * A graph row is LIVE while its own `retired_at` column is NULL, and a row whose mark is set is
 * absent from every read of `ontology_entities` and `ontology_relationships` — exactly as if the row
 * had been deleted, which is what retraction used to do to it. Nothing else decides visibility: no
 * hold table, no status column, no second axis.
 *
 * ## Why the predicate is stated once, here
 *
 * Forty-six of the forty-eight production read statements that name `ontology_entities` or
 * `ontology_relationships` serve this graph: the whole census, minus the two `core/source-forget.ts`
 * counts, which are deferred to the retraction work (T3) because those statements are replaced by the
 * marking update and spliced then. The reads span the AKS entity list, the name
 * lookup, the recursive walk, the render payload, the page context, the RDF projection, the health
 * and lint denominators, and the consolidation lookups that decide whether a row already exists.
 * Every one of them answers a question about the same two tables, so a hand-written `retired_at is
 * null` in each is forty-six places for the rule to drift — the entity list hiding a row the
 * export still ships, or a lint denominator counting a row no other read admits. The predicate is
 * therefore exported from here and spliced, the same discipline `quarantineClause`
 * (`core/lint/contradiction-quarantine-filter.ts`) holds for the contradiction hold.
 *
 * ## Why it is a column test and not an anti-join
 *
 * The quarantine predicate is an anti-join because the fact it asks about lives in ANOTHER row — a
 * finding's block row. Retirement is the opposite shape: the mark is a column ON the row being
 * served, so the question "is this row retired?" is answerable from the row itself, and the whole
 * fragment is a predicate over that row.
 *
 * An anti-join here would need a second relation to join against: either a self-join back onto the
 * same table (paying a second scan to learn what the first one already read) or a mark table
 * mirroring the column, which is a SECOND source of truth for one axis and has to be kept in step
 * with the column by every write. The partial indexes `idx_entities_live` and `idx_rels_live`
 * (`db/schema.sql`) are built on the column, `on (stack_id) where retired_at is null`, so the index's
 * own predicate and this fragment are the same sentence — which is the version of the question
 * PostgreSQL can answer without touching the heap for a retired row.
 *
 * ## Why there is no empty-fragment case
 *
 * `quarantineClause` answers `sql.empty()` when nothing applies, because "no open block" is a state
 * the predicate itself detects. This clause has no such state to detect: the row's mark IS the
 * answer, so the fragment is unconditional and the callers are the ones that know which alias they
 * used.
 *
 * That does not make it a no-op by convention. Nothing marks a row yet (retraction still deletes),
 * so every row in every Stack carries `retired_at is null` today, and the fragment is TRUE for every
 * one of them by SQL's own semantics: `is null` is a TOTAL predicate — it answers TRUE or FALSE and
 * never UNKNOWN, unlike `retired_at = null`, which answers UNKNOWN for every row and would empty
 * every read the moment it was spliced. A Stack with nothing to hide therefore answers exactly what
 * it answered before this predicate existed, and that is guaranteed by the column's nullability
 * rather than by anyone remembering to skip the fragment.
 *
 * ## What this module does NOT filter
 *
 * - **Supersession.** The supersession columns are a different axis on the same row — a confirmed contradiction
 *   retiring a CLAIM, not a source withdrawing its support — and it keeps its own reader
 *   (`core/lint/graph-cycles.ts` filters it itself). Folding it in here would make one clause answer
 *   two questions.
 * - **The label joins.** A `left join ontology_entities` that exists only to resolve a name for an
 *   outer row is NOT filtered: a retired endpoint would otherwise turn a visible relationship row
 *   into a row with a null name instead of a row that is simply there, unnamed. The deciding row for
 *   such a statement is the outer one.
 * - **Rows that are not graph rows.** Attribution (`entity_source_documents`), evidence (`kg_evidence`)
 *   and the contradiction records keep their own statements; retirement does not reach through them.
 *
 * ## Tenancy
 *
 * Nothing here binds a Stack: the column is per row and every statement that splices this fragment
 * already narrows by `stack_id` (or reads one row by id). That matters because row-level security is
 * NOT this feature's enforcement mechanism — the shipped DSN connects as a role with `rolbypassrls`,
 * so a policy would filter nothing while reading like enforcement. The visibility rule is this
 * WHERE-clause predicate, and it is the only one.
 */
import { sql } from "drizzle-orm";

/**
 * The table qualifiers the spliced statements use for the two graph tables.
 *
 * A closed union rather than a free string because the value is spliced into a statement with
 * `sql.raw`: a caller cannot hand this function arbitrary text, so the fragment has no injection
 * surface to guard. Every member is one an in-scope statement actually declares, spelled as that
 * statement spells it:
 *
 * - `"entity"` — `join ontology_entities entity` (`core/link-candidates/pairs.ts`,
 *   `core/lint/missing-relation.ts`, `contradiction/neighbourhood-on-transaction.ts`);
 * - `"relationship"` — `from ontology_relationships relationship` (the health, lint and candidate reads);
 * - `"r"` — the recursive walk's `join ontology_relationships r` and the page context's edges;
 * - `"e"` — the page context's `join ontology_entities e`;
 * - `"from_entity"` / `"to_entity"` — the two inner endpoint joins in `core/health/attribution.ts`;
 * - `"ef"` / `"et"` — the two inner endpoint joins in `routes/reclassify/select.ts`, which reads the
 *   relationship table as `r` and resolves each endpoint beside it.
 *
 * `edge` is here because `core/source-forget.ts` SELECTS the slots a source alone stated (the flip
 * moved its closure out of the `update` that used to join nothing), so that statement declares the
 * alias and must qualify the column like every other.
 */
export type RetirementAlias =
  | "entity"
  | "edge"
  | "relationship"
  | "r"
  | "e"
  | "from_entity"
  | "to_entity"
  | "ef"
  | "et";

/**
 * The conjunction that makes a retired row absent.
 *
 * Spliced into a statement's `where` when the statement's own `from` is the graph table, and into a
 * join's `on` when an INNER join reaches it — the two placements PostgreSQL treats as the same
 * filter, so the rule has one home per site either way. It must NOT be spliced against a label join.
 *
 * @param alias - The statement's own qualifier for the graph table, when it declares one.
 * @returns The `and [alias.]retired_at is null` fragment to compose inside another `sql` template.
 */
export function retirementClause(alias?: RetirementAlias): ReturnType<typeof sql> {
  const column = sql.raw(alias === undefined ? "retired_at" : `${alias}.retired_at`);
  return sql`and ${column} is null`;
}
