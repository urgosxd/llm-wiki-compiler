/**
 * @file packages/llmwiki-kg/ts/src/core/health/orphan-entity.ts
 * @description Axis A5 of the graph health report: how many entities of one Stack appear in
 * no relationship row on EITHER side.
 *
 * ## The two directions are the whole check
 *
 * `ontology_relationships` is DIRECTED — `from_entity_id` and `to_entity_id` are two separate
 * foreign keys into `ontology_entities` (`db/schema.sql:185-186`) — so an entity that is only
 * ever the target of an edge is connected, and an entity that is only ever its source is
 * connected too. Counting one side does not report a smaller number: it reports the graph
 * upside down, turning every sink into an orphan while every source looks healthy. The
 * existence test below therefore takes a row on either side, and nothing else will do.
 *
 * ## Why neither side filters by verdict
 *
 * This record reports the STORED graph — every entity row, every relationship row — because
 * that is what the report it belongs to says every one of its figures is: the scope statement
 * declares the graph "before any verdict filter", and the split between the two classes is
 * stated by the class-composition axes rather than applied by any axis here. The six shipped
 * axes obey that premise, and an axis that filtered its own population would put two notions
 * of "in the graph" into one report — worse than the intra-record defect it was meant to
 * avoid, because a reader can then compare A4's refused edge against A5's silence and has no
 * way to tell which one is lying.
 *
 * So which rows an ontology verdict refused is A4's statement, not this axis's excuse. An
 * entity whose only edge was REFUSED is CONNECTED here, and that refused edge stays A4's
 * finding. The same rule read the other way: a rejected entity belongs to this population and
 * is an orphan only when no row at all touches it.
 *
 * ## Why a missing relationship is an observation, and where that ruling lives
 *
 * There is no severity field in the shared record, and its state union is closed to three
 * members (S6), so this axis cannot — and must not — claim one. What carries the ruling is the
 * axis id, which names a missing relationship rather than a broken one, and the population
 * label, which says which class was counted in words: entities, not relationship rows. A count
 * whose class is unnamed is a lie by omission, which is why the label is that specific.
 *
 * No `reason` is supplied. On a measured axis `reason` explains why the FIGURE is what it is,
 * and an orphan count needs no such explanation: it is neither structurally zero nor a refusal
 * — it is the number of entities nobody wrote an edge to.
 *
 * ## What it counts, and what it does not
 *
 * Population: the Stack's entities. Count: those of them with no relationship row in the SAME
 * Stack on either side (an edge stored under another Stack cannot connect them, even though
 * the foreign key would let such a row name their id). Each orphan travels NAMED, with its
 * name and type in the detail, so a reader can act on it without a second query.
 *
 * Read-only, deterministic, no model call (S1): both statements are `select`s, and the result
 * depends only on the rows present.
 */
import { sql } from "drizzle-orm";

import { measuredAxis } from "@repo/foundation/health-report";
import type { HealthAxisRecord, HealthNamedItem } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";

/** This axis's id in the report. One module per axis, so the id has exactly one home. */
export const ORPHAN_ENTITY_AXIS = "A5-orphan-entity";

/**
 * What the population counted, in words — the class, the absence of a verdict filter, and the
 * unit.
 *
 * A count without a named population is a lie by omission (S5), so this states three things:
 * the class is ENTITIES (not relationship rows, which is the other table's unit), NO verdict
 * filter is applied — both classes are in the population, as the report's scope statement
 * promises of every figure — and every entity is counted once and looked at on both sides, the
 * direction of the edge being the one thing this axis must never forget.
 */
export const ORPHAN_ENTITY_POPULATION_LABEL =
  "ontology entities in this Stack, every verdict class, counted once each and checked for a " +
  "relationship row on either side";

/** One row of the counting statement: the whole population and how many of it is orphaned. */
type OrphanTotals = {
  population: number;
  orphans: number;
};

/** One orphaned entity, with the name and type a reader needs to act on it. */
type OrphanRow = {
  id: string;
  name: string;
  type: string;
};

/**
 * Count the Stack's entities, and how many of them no edge touches.
 *
 * One statement rather than two: a separate population read and a separate orphan read would
 * be two snapshots of a table another writer can change between them, and the report would
 * then state a numerator from one instant beside a denominator from another.
 *
 * The existence test is `not exists` on BOTH endpoint columns of the same Stack, and it is
 * written that way on purpose: an inner join would only ever see connected entities and could
 * not report a single orphan, while a one-sided comparison would report the graph reversed.
 * Neither side carries a verdict filter: a refused row is a stored row, and its verdict is
 * A4's finding rather than this axis's reason to look away.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose entities are measured.
 * @returns The entities and the orphaned subset, both as whole numbers.
 */
async function countOrphans(tx: Database, stackId: string): Promise<OrphanTotals> {
  const rows = await tx.execute<OrphanTotals>(sql`
    select count(*)::int as population,
           count(*) filter (
             where not exists (
               select 1
               from ontology_relationships relationship
               where relationship.stack_id = entity.stack_id
                 and (
                   relationship.from_entity_id = entity.id
                   or relationship.to_entity_id = entity.id
                 )
             )
           )::int as orphans
    from ontology_entities entity
    where entity.stack_id = ${stackId}
  `);
  return rows[0] ?? { population: 0, orphans: 0 };
}

/**
 * Name every orphaned entity of the Stack.
 *
 * Only asked when the count is nonzero: a report that settled for the aggregate would be a
 * number nobody can act on, and a Stack with no orphans has nothing to name.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose entities are measured.
 * @returns One named item per orphan, ordered by name so the list is stable across reads.
 */
async function orphanItems(tx: Database, stackId: string): Promise<readonly HealthNamedItem[]> {
  const rows = await tx.execute<OrphanRow>(sql`
    select entity.id::text as id,
           entity.name as name,
           entity.type as type
    from ontology_entities entity
    where entity.stack_id = ${stackId}
      and not exists (
        select 1
        from ontology_relationships relationship
        where relationship.stack_id = entity.stack_id
          and (
            relationship.from_entity_id = entity.id
            or relationship.to_entity_id = entity.id
          )
      )
    order by entity.name, entity.id
  `);
  return rows.map((row) => ({ id: row.id, detail: orphanDetail(row) }));
}

/**
 * Say which entity is orphaned, in words, from the row alone.
 *
 * The name leads because it is what a reader recognizes; the type follows because it is what
 * decides who should look. The id is the item's key and is not repeated here.
 *
 * @param row - The orphaned entity.
 * @returns A sentence naming the entity and the absence that makes it an orphan.
 */
function orphanDetail(row: OrphanRow): string {
  return `${row.name} (${row.type}) has no relationship row on either side`;
}

/**
 * Measure A5 over one Stack: entities that no relationship row touches, on either side.
 *
 * @param tx - Transaction or handle carrying the read. Nothing is written through it.
 * @param stackId - The Stack to measure; the population is that Stack's entities.
 * @returns The axis record, carrying the orphan count beside the entity population it was
 *   measured over, the class named in words, and one named item per orphan. A Stack with no
 *   entity row is `measured-empty`, never a refusal — the axis WAS measured and the population
 *   is empty, and those are different facts. No `reason` travels with it: the figure needs no
 *   explanation beyond what the label and the items already say.
 * @throws {Error} Never for an empty or unknown Stack; an unknown id measures an empty
 *   population, because "no rows" is an answer this axis can state honestly. A malformed
 *   identifier reaches PostgreSQL and surfaces as its own error, which is not swallowed here:
 *   a query that could not run must not render as a clean zero.
 */
export async function measureOrphanEntities(
  tx: Database,
  stackId: string,
): Promise<HealthAxisRecord> {
  const totals = await countOrphans(tx, stackId);
  const items = totals.orphans === 0 ? [] : await orphanItems(tx, stackId);
  return measuredAxis({
    axis: ORPHAN_ENTITY_AXIS,
    count: totals.orphans,
    population: totals.population,
    populationLabel: ORPHAN_ENTITY_POPULATION_LABEL,
    items,
  });
}
