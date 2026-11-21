/**
 * @file packages/llmwiki-kg/ts/src/core/health/missing-relation.ts
 * @description Axis A6 of the graph health report: how many entity pairs of one Stack
 * co-occur in the SAME source chunk while no relationship row joins them.
 *
 * ## Resolution is exact ref equality, and that is not a detail
 *
 * An `entity` evidence row carries the identity key of the entity it was extracted for:
 * `entity:<documentId>:<identityKey>` (`routes/ingest/candidates.ts:94-97`, persisted verbatim
 * by the ingest path). So the row is reconnected by REBUILDING that ref and comparing it
 * exactly — `e.candidate_ref = 'entity:' || e.document_id::text || ':' || en.identity_key`,
 * inside the same Stack — and nothing is parsed or inverted.
 *
 * Suffix equality, which A1c uses (`core/health/attribution.ts:236-248`), is NOT sound here.
 * Identity keys carry colons by design (`jordan#ctx:legal` disambiguates homonyms,
 * `db/schema.sql:519-521`), so an entity keyed `legal` compares equal to the TAIL of
 * `entity:<doc>:jordan#ctx:legal`. A1c can live with a suffix match because it starts from
 * relationship rows and never sees a document id; this axis starts from evidence rows, which
 * carry `document_id`, so exact equality is available and is what it uses. Suffix equality
 * would manufacture a pair out of a chunk neither of those two entities occupied.
 *
 * ## Grouping is chunk-level (D2)
 *
 * Co-occurrence is "the same evidence chunk named both entities", so the pair population is
 * built per `(document_id, chunk_index)`: two entities in the same document but in different
 * chunks are NOT a pair. Document-level grouping was the assignment's wider wording and is
 * deferred with its reason — its pair count is quadratic in a document's entity count with no
 * defensible cap, while a chunk bounds each group to what one retrieval window actually held.
 * `chunk_index` is nullable (`db/schema.sql:594-595`), so a row without it can co-occur with
 * nothing here; that is a measurement limit, not a zero wearing a different name.
 *
 * ## Pairs are unordered, and a refusal still links
 *
 * A pair is keyed by its two entity ids sorted, so `(a, b)` and `(b, a)` are one pair and it is
 * deduplicated across chunks; pairing inside a group is over distinct ids, so nothing is ever
 * paired with itself. `ontology_relationships` is DIRECTED, so a pair is linked if a row joins
 * it in EITHER orientation — direction is edge identity, not relatedness.
 *
 * Neither side of this axis filters by verdict, for the report's own reason: its scope
 * statement declares every figure to be the graph "before any verdict filter" and leaves the
 * split between the two classes to the class-composition axes. So a REFUSED edge is a stored
 * row and it LINKS its pair here — the refusal itself stays A4's finding — and a rejected
 * entity is co-observed like any other, free to be one half of a reported pair. Applying a
 * filter here would make this record disagree with A4 about one row, inside one report.
 *
 * ## Why a missing relation is an observation, and where that ruling lives
 *
 * There is no severity field in the shared record and its state union is closed to three
 * members (S6), so this axis cannot claim one. What carries "co-occurrence is not evidence of
 * a relation" is the axis id and the population label, which names the unit in words: entity
 * PAIRS sharing a source CHUNK, counted once each. No `reason` travels with the record — the
 * figure is not structurally zero and needs no explanation beyond the label and the items.
 *
 * Read-only, deterministic, no model call (S1): both statements are `select`s, the stored
 * relationship rows are read once rather than per pair, and the result depends only on the
 * rows present.
 */
import { sql } from "drizzle-orm";

import { measuredAxis } from "@repo/foundation/health-report";
import type { HealthAxisRecord, HealthNamedItem } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";

/** This axis's id in the report. One module per axis, so the id has exactly one home. */
export const MISSING_RELATION_AXIS = "A6-missing-relation";

/**
 * What the population counted, in words — the unit, the level and the dedup rule.
 *
 * A count without a named population is a lie by omission (S5), and this one has three things
 * worth stating: the unit is a PAIR (not an entity and not an edge), the co-occurrence level is
 * the source CHUNK, and an unordered pair is counted once however many chunks it shares. No
 * verdict filter is mentioned because none is applied: both classes of entity are co-observed,
 * as the report's scope statement promises of every figure.
 */
export const MISSING_RELATION_POPULATION_LABEL =
  "entity pairs sharing a source chunk in this Stack, each unordered pair counted once";

/**
 * One resolved entity of one chunk: which chunk, and which entity its evidence named.
 *
 * A `type` alias and not an `interface`: `tx.execute` constrains its row type to
 * `Record<string, unknown>`, and only an object type alias carries the implicit index
 * signature that satisfies it. The sibling axis modules use the same form for the same reason.
 */
type CoOccurrenceRow = {
  readonly document_id: string;
  readonly chunk_index: number;
  readonly entity_id: string;
  readonly entity_name: string;
  readonly entity_type: string;
};

/** One entity, as the pair's detail names it. */
interface CoEntity {
  readonly id: string;
  readonly name: string;
  readonly type: string;
}

/** One unordered pair of co-occurring entities, canonically ordered by id. */
interface Pair {
  readonly first: CoEntity;
  readonly second: CoEntity;
}

/** One relationship row of the Stack, before its endpoints become an unordered key. */
type EdgeRow = {
  readonly from_id: string;
  readonly to_id: string;
};

/**
 * The key an unordered pair is deduplicated and looked up by: its two entity ids, sorted.
 *
 * Sorting is what makes `(a, b)` and `(b, a)` one key, which is simultaneously the dedup rule
 * across chunks and the reason one edge joins the pair in either orientation. Entity
 * ids are uuids, so the colon separator cannot occur inside one.
 *
 * @param left - One entity id.
 * @param right - The other entity id.
 * @returns The canonical key.
 */
function pairKey(left: string, right: string): string {
  return left < right ? `${left}:${right}` : `${right}:${left}`;
}

/**
 * Every `entity` evidence row of the Stack that resolves to an entity, chunk by chunk.
 *
 * The join is exact ref equality on the rebuilt ref — see the file header for why a suffix
 * match would be unsound here — and it also carries `entity.stack_id = e.stack_id`, so an
 * evidence row can only resolve to an entity of its own Stack. No verdict filter: a rejected
 * entity was extracted from that chunk just as an accepted one was, and whether the ontology
 * refused it is A4's statement. `distinct` collapses the repeats a chunk with several evidence
 * rows for one entity produces; the pair builder then collapses a chunk's entities to one entry
 * each, so no entity is ever paired with itself.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose entity evidence is read.
 * @returns One row per (document, chunk, entity), or none when nothing was co-observed.
 */
async function coOccurrenceRows(
  tx: Database,
  stackId: string,
): Promise<readonly CoOccurrenceRow[]> {
  return tx.execute<CoOccurrenceRow>(sql`
    select distinct e.document_id::text as document_id,
           e.chunk_index as chunk_index,
           entity.id::text as entity_id,
           entity.name::text as entity_name,
           entity.type::text as entity_type
    from kg_evidence e
    join ontology_entities entity
      on entity.stack_id = e.stack_id
     and e.candidate_ref = 'entity:' || e.document_id::text || ':' || entity.identity_key
    where e.stack_id = ${stackId}
      and e.candidate_kind = 'entity'
      and e.chunk_index is not null
  `);
}

/**
 * Order one pair's two entities by id, so the pair has one stored orientation.
 *
 * @param left - One entity of the pair.
 * @param right - The other.
 * @returns The pair, `first` being the lower id.
 */
function canonicalPair(left: CoEntity, right: CoEntity): Pair {
  return left.id < right.id ? { first: left, second: right } : { first: right, second: left };
}

/**
 * Every distinct pair of entities that shares a chunk, keyed by the canonical pair.
 *
 * Two levels of grouping, in one pass each: rows collapse into `(document, chunk)` groups of
 * distinct entity ids, then each group contributes every pair of DISTINCT members. Because the
 * result is a map keyed by {@link pairKey}, a pair appearing in several chunks lands once.
 *
 * @param rows - The resolved co-occurrence rows.
 * @returns Pair key → pair, for every co-occurring pair.
 */
function coOccurringPairs(rows: readonly CoOccurrenceRow[]): ReadonlyMap<string, Pair> {
  const groups = new Map<string, Map<string, CoEntity>>();
  for (const row of rows) {
    const groupKey = `${row.document_id}:${String(row.chunk_index)}`;
    const group = groups.get(groupKey) ?? new Map<string, CoEntity>();
    group.set(row.entity_id, {
      id: row.entity_id,
      name: row.entity_name,
      type: row.entity_type,
    });
    groups.set(groupKey, group);
  }
  const pairs = new Map<string, Pair>();
  for (const group of groups.values()) {
    const entities = [...group.values()].sort((left, right) => (left.id < right.id ? -1 : 1));
    for (const [index, entity] of entities.entries()) {
      for (const other of entities.slice(index + 1)) {
        pairs.set(pairKey(entity.id, other.id), canonicalPair(entity, other));
      }
    }
  }
  return pairs;
}

/**
 * The canonical keys of every pair the Stack's relationship rows join, in either orientation.
 *
 * Read ONCE for the whole Stack rather than per candidate pair: a per-pair query would be one
 * round trip per pair, and the edge set is small enough to hold. No verdict filter — a refused
 * row is still a row that asserts the two entities are related, and the refusal is A4's finding
 * to state.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose edges are read.
 * @returns The pair keys an edge covers.
 */
async function linkedPairKeys(tx: Database, stackId: string): Promise<ReadonlySet<string>> {
  const rows = await tx.execute<EdgeRow>(sql`
    select relationship.from_entity_id::text as from_id,
           relationship.to_entity_id::text as to_id
    from ontology_relationships relationship
    where relationship.stack_id = ${stackId}
  `);
  return new Set(rows.map((row) => pairKey(row.from_id, row.to_id)));
}

/**
 * Name one unlinked pair in words, from the pair alone.
 *
 * Both endpoints are named with their type, and the shared-chunk claim is stated, so a reader
 * needs no second query to know which two entities to connect and why the axis believes they
 * co-occur. The ids are the item's key and are not repeated here.
 *
 * @param pair - The co-occurring pair.
 * @returns A sentence naming both entities and the absence that makes the pair a finding.
 */
function pairDetail(pair: Pair): string {
  return (
    `${pair.first.name} (${pair.first.type}) and ${pair.second.name} (${pair.second.type}) ` +
    "share a source chunk and carry no relationship"
  );
}

/**
 * Order the named findings so a report is stable across reads.
 *
 * By the sentence, which begins with an endpoint's name, so the list reads alphabetically for
 * a human; the id breaks the tie a pair of identically-named-and-typed entities could create.
 * Plain code-unit comparison, not a locale collation, so the order cannot change with the
 * runtime's locale.
 *
 * @param left - One named item.
 * @param right - The other.
 * @returns A negative, zero or positive comparison result.
 */
function compareItems(left: HealthNamedItem, right: HealthNamedItem): number {
  if (left.detail !== right.detail) return left.detail < right.detail ? -1 : 1;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

/**
 * Name every co-occurring pair no relationship row joins, sorted deterministically.
 *
 * @param pairs - Every co-occurring pair, keyed canonically.
 * @param linked - The keys the Stack's relationship rows already cover.
 * @returns One item per missing relation; its id is the pair key, which is stable.
 */
function missingPairItems(
  pairs: ReadonlyMap<string, Pair>,
  linked: ReadonlySet<string>,
): readonly HealthNamedItem[] {
  const items: HealthNamedItem[] = [];
  for (const [key, pair] of pairs) {
    if (linked.has(key)) continue;
    items.push({ id: `missing-relation:${key}`, detail: pairDetail(pair) });
  }
  items.sort(compareItems);
  return items;
}

/**
 * Measure A6 over one Stack: entity pairs sharing a source chunk with no relationship row
 * between them.
 *
 * @param tx - Transaction or handle carrying the read. Nothing is written through it.
 * @param stackId - The Stack to measure; the population is its co-occurring entity pairs.
 * @returns The axis record, carrying the missing-relation count beside the pair population it
 *   was measured over, the unit named in words, and one named item per unlinked pair. A Stack
 *   whose evidence co-observes no pair of entities is `measured-empty`, never a refusal — the
 *   axis WAS measured and the population is empty, and those are different facts. No `reason`
 *   travels with it.
 * @throws {Error} Never for an empty or unknown Stack; an unknown id measures an empty
 *   population, because "no rows" is an answer this axis can state honestly. A malformed
 *   identifier reaches PostgreSQL and surfaces as its own error, which is not swallowed here:
 *   a query that could not run must not render as a clean zero.
 */
export async function measureMissingRelations(
  tx: Database,
  stackId: string,
): Promise<HealthAxisRecord> {
  const pairs = coOccurringPairs(await coOccurrenceRows(tx, stackId));
  const items =
    pairs.size === 0 ? [] : missingPairItems(pairs, await linkedPairKeys(tx, stackId));
  return measuredAxis({
    axis: MISSING_RELATION_AXIS,
    count: items.length,
    population: pairs.size,
    populationLabel: MISSING_RELATION_POPULATION_LABEL,
    items,
  });
}
