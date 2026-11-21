/**
 * @file packages/llmwiki-kg/ts/src/core/lint/axis-identity.ts
 * @description The axis identities `A5`, `A6` and `A7` are SERVED under — the id, the population
 * label and the refusal reason — in one place, because the graph health report and this lint are
 * two producers of one record's identity.
 *
 * ## Why these strings live here and not beside each rule
 *
 * Each of these records is already live on the health route, and S7 re-points it at the
 * measurement this package builds. A record whose `axis` or `populationLabel` changed on the way
 * would be a SECOND record in the same position of the same report: a consumer keyed on
 * `A6-missing-relation` would stop finding it, and the report would carry two names for one
 * question. So the strings are declared once, here, and every module that emits or measures one
 * of these records imports them. Nothing retypes them.
 *
 * The strings are byte-exact copies of the ones the report served before this module existed.
 * They are data, not prose: an em dash, a double space or a reordered clause is a different
 * identity, and a test beside each axis pins the served value verbatim so a copy that drifted
 * fails instead of shipping.
 *
 * ## Why the refusal reason sits beside the ids
 *
 * `A7` is a refusal, and its reason is the entire content of the record — with the figures fixed
 * at `0` by the shared constructor, the sentence is the only thing a reader can act on. Two
 * wordings of one refusal would make one report state two different reasons for the same
 * absence, which reads as two different absences. So there is one reason, here, and the lint and
 * the report use it.
 *
 * Read-only data: this module issues no statement, imports no database handle and holds nothing
 * that can change between two runs.
 */

/** A5's id in the report: entities no relationship row names on either side. */
export const ORPHAN_ENTITY_AXIS = "A5-orphan-entity";

/**
 * What A5's population counted, in words: the class, the absence of a verdict filter, and the
 * unit, so the digits beside it cannot be read as some other table's count.
 */
export const ORPHAN_ENTITY_POPULATION_LABEL =
  "ontology entities in this Stack, every verdict class, counted once each and checked for a " +
  "relationship row on either side";

/** A6's id in the report: entity pairs that co-occur in a source chunk with no edge joining them. */
export const MISSING_RELATION_AXIS = "A6-missing-relation";

/**
 * What A6's population counted, in words: the unit is a PAIR sharing a CHUNK, and an unordered
 * pair counts once however many chunks it shares.
 */
export const MISSING_RELATION_POPULATION_LABEL =
  "entity pairs sharing a source chunk in this Stack, each unordered pair counted once";

/** A7's id in the report: whether any two entities of one Stack are the same thing. */
export const DUPLICATE_ENTITY_AXIS = "A7-duplicate-entity";

/**
 * Why duplicate identity cannot be counted — the constraint and the trigger, named, then the
 * false zero this refusal exists to prevent.
 *
 * The first clause is the ruling's own words, because the ruling is what changed this axis from
 * a deferred check into a refused record: duplication here is unrepresentable, not unbuilt. It
 * quotes the constraint AND the trigger rather than describing them, so a reader can check the
 * claim without trusting this comment, and it names `db/schema.sql:519-521` for the homonym case
 * so the one representable duplicate is not left looking like an oversight. It ends on the
 * consequence, because a refusal whose reason stops at "impossible" still leaves a consumer free
 * to read the carried `0` as a clean result.
 */
export const DUPLICATE_ENTITY_REASON =
  "an exact duplicate entity is unrepresentable under the unique identity constraint, so no " +
  "query over stored rows can find one. The constraint is `unique_identity_per_stack UNIQUE " +
  "(stack_id, identity_key)` (db/schema.sql:524-525), and the `fill_identity_key` trigger " +
  "(db/schema.sql:572-574) sets that key to `lower(btrim(name))` whenever a writer leaves it " +
  "empty (db/schema.sql:550-559), so two entities whose names differ only by case or " +
  "surrounding whitespace cannot both exist in one Stack: the second row is refused by " +
  "PostgreSQL before any reader could count the pair. The only duplicate this schema CAN " +
  "represent is a disambiguated homonym — two rows sharing a folded name while carrying " +
  "distinct identity keys — and db/schema.sql:519-521 records that as the deliberate fix " +
  "rather than a defect, because `unique (stack_id, name)` merged homonyms and the identity " +
  "key replaced it. Counting those would report a design decision as a defect and would " +
  "still never report the exact duplication this check names. A count of zero here would " +
  "claim a search that could not have found anything.";
