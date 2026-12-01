/**
 * @file packages/llmwiki-kg/ts/src/core/lint/orphan-entity.ts
 * @description A5's detector: every entity row of one Stack that no ACCEPTED relationship row of
 * the same Stack names on EITHER side, reported as one finding per entity — the orphan rule when
 * no row names it at all, the rejected-only rule when every row naming it was refused.
 *
 * ## Why this is a port and not a second idea
 *
 * The health report already answers this question as `A5-orphan-entity`, and this detector is now
 * its only home: the predicate — the existence tests over `ontology_relationships` on both
 * endpoint columns, scoped to the same Stack — is the definition of a connection, stated once.
 * Only the OUTPUT is new here: the report states a count with named items, the lint states
 * findings, and the axis record is re-derived from these findings rather than measured a second
 * time (S7). One predicate, two rules over two states of it, one set of findings, one measurement.
 *
 * ## The two directions are the whole check
 *
 * `ontology_relationships` is DIRECTED — `from_entity_id` and `to_entity_id` are two separate
 * foreign keys into `ontology_entities` (`db/schema.sql:185-186`) — so an entity that is only
 * ever the target of an edge is connected, and one that is only ever its source is connected
 * too. A predicate over one column does not report a smaller list: it reports the graph upside
 * down, turning every sink into an orphan while every source looks clean. The existence test
 * therefore takes a row on either side, and nothing else will do.
 *
 * ## Why the verdict decides the STATE and never the population
 *
 * The graph reported here is the STORED graph: `ontology_entities` and `ontology_relationships`
 * as they are on disk. Every entity row of the Stack is the population, whatever its own verdict
 * carries, and a refused edge is a stored edge — so the POPULATION has no verdict filter and must
 * never grow one.
 *
 * What the verdict does decide is which of THREE mutually exclusive states an entity is in:
 *
 * 1. an `accepted` edge names it → connected, and the lint says nothing;
 * 2. no edge names it at all → {@link KG_ORPHAN_ENTITY_RULE}, the orphan;
 * 3. edges name it and NONE of them is accepted → {@link KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE}.
 *
 * Before the third state existed, the existence test asked only whether a row existed, so an
 * entity whose every edge the ontology REFUSED was reported as connected — the graph claiming a
 * connection out of facts its own ontology denies. The fix is not a filter on the population and
 * not a redefinition of the orphan: it is a rule for the state that used to produce silence. The
 * two rules PARTITION the entities no accepted edge names (state 2 is "no edge" and state 3 is
 * "edges, none accepted"), so nothing falls in two states and nothing falls in none, and the
 * orphan rule keeps reporting exactly the entities it always reported.
 *
 * ## Why the subject is the name, and why the two rules speak at two severities
 *
 * The name is what a reader recognizes and what an operator acts on; an opaque uuid would need a
 * second query to be useful, and the id is not part of the finding's identity anywhere in this
 * lint. Both rules therefore take the entity's stored name as their subject.
 *
 * Their severities differ because their facts differ, and that is the whole reason the third state
 * is a rule of its own. The orphan rule is `info`: an entity nothing links is an OBSERVATION — the
 * graph is incomplete rather than wrong — and the health report's ruling on the same fact is not
 * re-litigated by giving it a louder voice here. The rejected-only rule is `warning`: that graph
 * CLAIMS a connection, and every stored fact under the claim is one the ontology refused. A reader
 * who trusts it is misled, not merely under-informed. Neither rule declares a threat, so neither
 * can reach the blocking class by being louder than the other.
 *
 * ## Why the messages scope the claim to this Stack
 *
 * The claim is about THIS Stack's rows. An edge stored under another Stack can name this Stack's
 * entity id, because the foreign key points at `ontology_entities(id)` and not at the
 * `(stack_id, id)` pair — and it must not count as a connection, which is why both existence tests
 * carry `relationship.stack_id = entity.stack_id`. The orphan's message states the scope as "in
 * this index", and the rejected-only rule's as "this ontology": the declaration every refused row
 * was judged against is the Stack's own, so either way a global claim is never made.
 *
 * Read-only and deterministic (S1): the statements are `select`s, and the result depends only on
 * the rows present.
 */
import { sql } from "drizzle-orm";

import type { Threat } from "@repo/foundation";

import type { Database } from "../../db.js";
import { retirementClause } from "../retirement-filter.js";
import { sortFindings, type KgFinding, type KgSeverity, type KgTier } from "./findings.js";

/** The rule's stable id: an entity row of this Stack that no relationship row names. */
export const KG_ORPHAN_ENTITY_RULE = "kg.orphan-entity";

/**
 * The third state's stable id: every edge naming this entity was refused by the ontology.
 *
 * Named as a variant of the orphan rule rather than as a new subject, because it is the same
 * question — is this entity connected? — answered about a different set of rows, and the catalog's
 * convention is `kg.<subject>-<qualifier>` (`kg.type-undeclared`, `kg.relationship-required-missing`).
 */
export const KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE = "kg.orphan-entity-rejected-only";

/**
 * The severity A5's finding speaks at, and the ruling behind it: an OBSERVATION, not a violation.
 *
 * The graph is incomplete rather than wrong when nothing links an entity, and the health report's
 * ruling on the same fact is not re-litigated by giving it a louder voice here.
 */
export const KG_ORPHAN_ENTITY_SEVERITY: KgSeverity = "info";

/** A5's provenance tier: the stored rows decide it, so re-running the lint reproduces it. */
export const KG_ORPHAN_ENTITY_TIER: KgTier = "deterministic";

/**
 * The severity the rejected-only state speaks at, and the ruling behind it.
 *
 * An orphan is an OBSERVATION — the graph is incomplete — which is why that rule is `info` and
 * stays `info`. This state is not incompleteness: the graph claims a connection and its own
 * ontology denies every fact the claim rests on, so a reader who trusts the figure is MISLED
 * rather than merely under-informed. That is the difference the two severities state, and it is
 * fixed here, in the rule, like every other rule's severity: no caller chooses it.
 *
 * `info` was rejected for exactly that reason: this finding exists because silence was wrong.
 */
export const KG_ORPHAN_ENTITY_REJECTED_ONLY_SEVERITY: KgSeverity = "warning";

/** The rejected-only rule's provenance: the stored verdicts decide it, reproducibly. */
export const KG_ORPHAN_ENTITY_REJECTED_ONLY_TIER: KgTier = "deterministic";

/**
 * The threat the rejected-only rule DECLARES, which is `MEDIUM`.
 *
 * The middle band is "the graph asserts something its own model denies", and this finding is that
 * sentence stated over a whole set of edges: the entity is named by stored relationships, so the
 * graph CLAIMS it is connected, while every one of those rows carries the verdict its own ontology
 * refused. Nothing about the claim survives contact with the declaration.
 *
 * It is deliberately NOT the `LOW` its sibling `{@link KG_ORPHAN_ENTITY_RULE}` declares, and the
 * difference is the reason the two rules were split: an orphan is a graph that says nothing, this
 * is a graph that says something false. It is also not `HIGH`: `HIGH` is a property that makes the
 * WHOLE graph untrustworthy (`kg.ontology-acyclicity-undeclared` removes all structural
 * validation), whereas this row is a claim about one entity that a reader can act on directly.
 *
 * Typed `Threat` rather than `Threat | undefined` so a declared tier cannot be mistaken for the
 * omission beside it, and consumed by the builder as an ordinary property.
 */
export const KG_ORPHAN_ENTITY_REJECTED_ONLY_THREAT: Threat = "MEDIUM";

/**
 * The threat A5 DECLARES, which is `LOW`: an entity nothing names is a gap, not a false claim.
 *
 *
 * The band this rule belongs to is the one for information about the corpus: the graph is
 * incomplete, and the finding asserts nothing the graph's own model denies. That is what separates
 * it from `kg.type-undeclared` (which reports a value the declaration does not contain) and from
 * `kg.ontology-acyclicity-undeclared` (which reports that no structural check can run at all).
 *
 * Typed `Threat` rather than `Threat | undefined` so a declared tier cannot be mistaken for the
 * omission beside it, and consumed by the builder as an ordinary property.
 */
export const KG_ORPHAN_ENTITY_THREAT: Threat = "LOW";

/**
 * One entity no ACCEPTED edge of the Stack names, and whether any edge names it at all.
 *
 * `connected` is the discriminator between the two rules: false is the orphan, true is the
 * rejected-only state. It is read in the SAME statement as the filter, so the two findings can
 * never disagree about which entities the population holds.
 */
interface UnacceptedEntity {
  /** The entity's stored name. */
  readonly name: string;
  /** True when at least one LIVE edge names this entity on either side, whatever its verdict. */
  readonly connected: boolean;
}

/**
 * Name every entity of the Stack that no accepted relationship row touches, and say which of them
 * any live edge names at all.
 *
 * The `where` clause is the ONE definition of the population these two rules partition: an entity
 * no LIVE `accepted` edge names. The select list then asks the second question — does ANY live edge
 * name it — and answers both states from one snapshot, so the partition cannot be broken by a write
 * landing between two statements.
 *
 * `order by entity.name` so the row order PostgreSQL happens to return cannot reach the report
 * before the findings are sorted; the ordering inside SQL is the same courtesy the health module
 * pays its items. Neither existence test filters by the ENTITY's verdict (the population is every
 * row), both name BOTH endpoint columns of the SAME Stack, and both count LIVE edges only, so the
 * clause reaches into each subquery too: a retired edge is not an edge.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose entities are read; the population is that Stack's own.
 * @returns Every entity no accepted edge names, ascending, with whether any edge names it.
 */
async function readUnacceptedNames(
  tx: Database,
  stackId: string,
): Promise<readonly UnacceptedEntity[]> {
  const rows = await tx.execute<{ name: string; connected: boolean }>(sql`
    select entity.name as name,
      exists (
        select 1
        from ontology_relationships relationship
        where relationship.stack_id = entity.stack_id
          ${retirementClause("relationship")}
          and (
            relationship.from_entity_id = entity.id
            or relationship.to_entity_id = entity.id
          )
      ) as connected
    from ontology_entities entity
    where entity.stack_id = ${stackId}
      ${retirementClause("entity")}
      and not exists (
        select 1
        from ontology_relationships relationship
        where relationship.stack_id = entity.stack_id
          ${retirementClause("relationship")}
          and relationship.ontology_verdict = 'accepted'
          and (
            relationship.from_entity_id = entity.id
            or relationship.to_entity_id = entity.id
          )
      )
    order by entity.name, entity.id
  `);
  return rows.map((row) => ({ name: row.name, connected: row.connected }));
}

/**
 * Count the Stack's entity rows — the denominator the axis states beside its findings.
 *
 * The population is every `ontology_entities` row of the Stack, whatever its verdict and whether
 * or not an edge touches it, because the population a rule ran over is the rows that exist and
 * not the subset it happened to flag. It lives here, beside the read that produces the findings,
 * so the axis module has no statement of its own about this table.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose entity rows are counted.
 * @returns How many entity rows the Stack holds.
 */
export async function readEntityRowCount(tx: Database, stackId: string): Promise<number> {
  const rows = await tx.execute<{ total: number }>(sql`
    select count(*)::int as total from ontology_entities where stack_id = ${stackId}
      ${retirementClause()}
  `);
  return rows[0]?.total ?? 0;
}

/**
 * The finding for one orphaned entity, in the rule's exact words.
 *
 * @param name - The entity's stored name, quoted verbatim so a reader can find the row.
 * @returns An `info` in the entity class, subject the entity name.
 */
function orphanFinding(name: string): KgFinding {
  return {
    rule: KG_ORPHAN_ENTITY_RULE,
    severity: KG_ORPHAN_ENTITY_SEVERITY,
    tier: KG_ORPHAN_ENTITY_TIER,
    class: "entity",
    subject: name,
    message: `entity "${name}" has no relationship in this index`,
    // `deterministic` because a declared constraint settles this rule, and `closed-world` because
    // "no relationship row names this entity" is absence read as evidence — the graph is trusted
    // to be complete about its own edges, which is exactly what an open-world reading would refuse
    // to conclude. That this file rather than a shape evaluates the constraint is not an engine
    // difference: one deterministic engine, two expressions of it.
    engine: "deterministic",
    assumption: "closed-world",
    threat: KG_ORPHAN_ENTITY_THREAT,
  };
}

/**
 * The finding for one entity whose every stored edge the ontology refused, in the rule's words.
 *
 * The message says CONNECTED and says REFUSED, in that order, because that is the fact: the entity
 * is not isolated — rows name it — and every one of those rows is a claim this ontology denies. A
 * sentence that called it unconnected would be the same lie this rule exists to stop the graph from
 * telling, only louder.
 *
 * @param name - The entity's stored name, quoted verbatim so a reader can find the row.
 * @returns A `warning` in the entity class, subject the entity name.
 */
function rejectedOnlyFinding(name: string): KgFinding {
  return {
    rule: KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE,
    severity: KG_ORPHAN_ENTITY_REJECTED_ONLY_SEVERITY,
    tier: KG_ORPHAN_ENTITY_REJECTED_ONLY_TIER,
    class: "entity",
    subject: name,
    message: `entity "${name}" is connected only by relationships this ontology rejected`,
    // `deterministic` for the orphan rule's reason: one declared constraint, one closed set of
    // stored rows. `closed-world` because the claim includes an absence — "not one accepted edge
    // names it" — which is only evidence in a graph trusted to be complete about its own edges.
    engine: "deterministic",
    assumption: "closed-world",
    threat: KG_ORPHAN_ENTITY_REJECTED_ONLY_THREAT,
  };
}

/**
 * Detect every A5 finding for one Stack: the orphans, and the entities refused out of every edge.
 *
 * Findings only: this function builds no axis record, states no count and names no population —
 * `orphan-entity-axis.ts` measures what this returns, so one detector and one set of findings
 * feed the whole axis (S7).
 *
 * @param tx - Transaction or handle carrying the reads. Nothing is written through it.
 * @param stackId - The Stack whose stored rows are judged.
 * @returns One finding per entity no accepted edge names, ordered by rule, class and subject: the
 *   orphan rule for an entity no edge names at all, the rejected-only rule for one whose edges are
 *   all refused. Empty when every entity is named by at least one ACCEPTED relationship row. A
 *   Stack with no entity row, and a Stack whose every entity is connected, both produce the same
 *   empty list — telling those two apart is the axis record's job, because it states the population
 *   beside the count.
 */
export async function detectOrphanEntities(
  tx: Database,
  stackId: string,
): Promise<readonly KgFinding[]> {
  const entities = await readUnacceptedNames(tx, stackId);
  return sortFindings(
    entities.map((entity) =>
      entity.connected ? rejectedOnlyFinding(entity.name) : orphanFinding(entity.name),
    ),
  );
}
