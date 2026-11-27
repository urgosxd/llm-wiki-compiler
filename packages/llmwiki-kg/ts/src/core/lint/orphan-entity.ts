/**
 * @file packages/llmwiki-kg/ts/src/core/lint/orphan-entity.ts
 * @description A5's detector: every entity row of one Stack that no relationship row of the same
 * Stack names on EITHER side, reported as one finding per orphan naming the entity.
 *
 * ## Why this is a port and not a second idea
 *
 * The health report already answers this question as `A5-orphan-entity`, and this detector is now
 * its only home: the predicate — the `not exists` over `ontology_relationships` on both endpoint
 * columns, scoped to the same Stack — is the definition of an orphan, stated once. Only the OUTPUT
 * is new here: the report states a count with named items, the lint states findings, and the axis
 * record is re-derived from these findings rather than measured a second time (S7). One predicate,
 * one severity, one set of findings, one measurement.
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
 * ## Why neither side filters by verdict
 *
 * The graph reported here is the STORED graph: `ontology_entities` and `ontology_relationships`
 * as they are on disk, before any verdict filter. A refused row is a stored row, so an entity
 * whose only edge was refused is CONNECTED here and that refusal stays A4's finding; an entity
 * whose only problem is its own rejected verdict is still in this population and is an orphan
 * only when no row at all touches it. An axis that filtered its own population would put two
 * notions of "in the graph" into one report, and a reader could no longer tell which figure was
 * lying.
 *
 * ## Why the subject is the name, and why the severity is `info`
 *
 * The name is what a reader recognizes and what an operator acts on; an opaque uuid would need a
 * second query to be useful, and the id is not part of the finding's identity anywhere in this
 * lint. The severity is `info` because an entity nothing links is an OBSERVATION, not a violation:
 * the graph is incomplete rather than wrong, and the health report's ruling on the same fact —
 * an observation, never a defect — is not re-litigated by giving it a louder voice here.
 *
 * ## Why the message says "in this index"
 *
 * The claim is about THIS Stack's rows. An edge stored under another Stack can name this Stack's
 * entity id, because the foreign key points at `ontology_entities(id)` and not at the
 * `(stack_id, id)` pair — and it must not count as a connection, which is why the predicate
 * carries `relationship.stack_id = entity.stack_id`. The message states the scope for the same
 * reason: a global claim would be false.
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
 * The severity A5's finding speaks at, and the ruling behind it: an OBSERVATION, not a violation.
 *
 * The graph is incomplete rather than wrong when nothing links an entity, and the health report's
 * ruling on the same fact is not re-litigated by giving it a louder voice here.
 */
export const KG_ORPHAN_ENTITY_SEVERITY: KgSeverity = "info";

/** A5's provenance tier: the stored rows decide it, so re-running the lint reproduces it. */
export const KG_ORPHAN_ENTITY_TIER: KgTier = "deterministic";

/**
 * The threat A5 writes, which is NONE: `info` derives `LOW` through `threatForSeverity`.
 *
 * Typed `Threat | undefined` rather than omitted so the census reads the decision, and consumed by
 * the builder through a spread of the empty object — see A9's constant for why not `undefined`.
 */
export const KG_ORPHAN_ENTITY_THREAT: Threat | undefined = undefined;

/**
 * Name every entity of the Stack that no relationship row touches, on either side.
 *
 * `order by entity.name` so the row order PostgreSQL happens to return cannot reach the report
 * before the findings are sorted; the ordering inside SQL is the same courtesy the health module
 * pays its items. No verdict filter is applied, and the existence test names BOTH endpoint
 * columns of the SAME Stack. The existence test counts LIVE edges only, so the clause reaches
 * into the subquery too: a retired edge is not an edge.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose entities are read; the population is that Stack's own.
 * @returns The orphaned entities' stored names, ascending.
 */
async function readOrphanNames(tx: Database, stackId: string): Promise<readonly string[]> {
  const rows = await tx.execute<{ name: string }>(sql`
    select entity.name as name
    from ontology_entities entity
    where entity.stack_id = ${stackId}
      ${retirementClause("entity")}
      and not exists (
        select 1
        from ontology_relationships relationship
        where relationship.stack_id = entity.stack_id
          ${retirementClause("relationship")}
          and (
            relationship.from_entity_id = entity.id
            or relationship.to_entity_id = entity.id
          )
      )
    order by entity.name, entity.id
  `);
  return rows.map((row) => row.name);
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
    ...(KG_ORPHAN_ENTITY_THREAT === undefined ? {} : { threat: KG_ORPHAN_ENTITY_THREAT }),
  };
}

/**
 * Detect every A5 finding for one Stack.
 *
 * Findings only: this function builds no axis record, states no count and names no population —
 * `orphan-entity-axis.ts` measures what this returns, so one detector and one set of findings
 * feed the whole axis (S7).
 *
 * @param tx - Transaction or handle carrying the reads. Nothing is written through it.
 * @param stackId - The Stack whose stored rows are judged.
 * @returns One finding per orphan, ordered by rule, class and subject; empty when every entity is
 *   named by at least one relationship row. A Stack with no entity row, and a Stack whose every
 *   entity is connected, both produce the same empty list — telling those two apart is the axis
 *   record's job, because it states the population beside the count.
 */
export async function detectOrphanEntities(
  tx: Database,
  stackId: string,
): Promise<readonly KgFinding[]> {
  const names = await readOrphanNames(tx, stackId);
  return sortFindings(names.map((name) => orphanFinding(name)));
}
