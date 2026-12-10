/**
 * @file packages/llmwiki-kg/ts/src/core/lint/missing-relation.ts
 * @description S7, A6's detector: every unordered entity pair that shares one source CHUNK in
 * `kg_evidence` while no relationship row joins the pair — one finding per distinct
 * (pair, document, chunk), reproducible from stored rows alone.
 *
 * ## The predicate is a set comparison over rows that already exist
 *
 * Two `select`s decide this rule: the entity evidence rows of the Stack, and the relationship rows
 * of the Stack. A pair is missing a relation when it appears in one chunk's evidence and in no
 * edge of either orientation. There is no embedding, no similarity score, no threshold and no model
 * here — a threshold would be a magic number, and the campaign rejects it by rule. What the rule
 * states is a fact about the stored graph, so every finding it emits is `deterministic`.
 *
 * ## Why resolution is exact ref equality
 *
 * An `entity` evidence row carries the ref of the entity it was extracted for,
 * `entity:<documentId>:<identityKey>` (`routes/ingest/candidates.ts`), and `entityRef` is the one
 * builder of that string. The row is reconnected by REBUILDING the ref in SQL and comparing it
 * exactly, never by parsing it and never by matching its tail: identity keys carry colons BY DESIGN
 * (`jordan#ctx:legal` disambiguates homonyms), so a suffix match lets an entity keyed `legal`
 * absorb the evidence of the anchored one and manufactures a pair out of a chunk neither occupied.
 *
 * ## Why the finding is per (pair, document, chunk), and why the pair is unordered
 *
 * A reader acts on a finding by opening the chunk it names, so the document and the chunk are part
 * of the finding and a pair that co-occurs in two chunks is two facts about two places. Grouping is
 * therefore chunk-level: two entities in the same document but in different chunks are NOT a pair.
 * Inside a chunk the pair is unordered and deduplicated by entity id, so `(a, b)` and `(b, a)` are
 * one pair and no entity is ever paired with itself. `chunk_index` is nullable, so a row without it
 * can co-occur with nothing — a measurement limit stated, not a zero wearing another name.
 *
 * ## Why an edge in either direction links the pair, and why verdicts do not filter
 *
 * `ontology_relationships` is DIRECTED, but relatedness is not: one row in either orientation
 * joins the pair, so direction is edge identity rather than relatedness. No verdict filter is
 * applied on either side: a refused row is a STORED row, a rejected entity was extracted from its
 * chunk like any other, and the split between verdict classes belongs to the class-composition
 * axes. Filtering here would make this rule disagree with the rest of the report about one row.
 *
 * ## Why the subject is sorted, and why the pair is not re-folded
 *
 * The subject is the pair sorted lexicographically, `<A> and <B>`, so it is stable whatever order
 * the rows arrived in. The comparison is exact and case-sensitive: the one real name fold in this
 * repository is `normalizeCatalogName`, and a second fold is the class of bug this campaign already
 * paid for once, with a structural pin to catch it.
 *
 * Read-only and deterministic (S1): every statement is a `select`, and the result depends only on
 * the rows present.
 */
import type { Threat } from "@repo/foundation";
import { sql } from "drizzle-orm";

import type { Database } from "../../db.js";
import { retirementClause } from "../retirement-filter.js";
import {
  compareText,
  sortFindingsByMessage,
  type KgFinding,
  type KgSeverity,
  type KgTier,
} from "./findings.js";

/** S7's rule id: a pair that shares a chunk with no relationship joining it. */
export const KG_MISSING_RELATION_RULE = "kg.missing-relation";

/**
 * The severity A6's finding speaks at: an OBSERVATION, not a violation.
 *
 * Two entities sharing a chunk and no edge is the graph being incomplete, not wrong, which is why
 * this rule reads quietly and why its threat is `LOW` rather than anything louder.
 */
export const KG_MISSING_RELATION_SEVERITY: KgSeverity = "info";

/** A6's provenance tier: the stored evidence rows decide it, so re-running reproduces it. */
export const KG_MISSING_RELATION_TIER: KgTier = "deterministic";

/**
 * The threat A6 DECLARES, which is `LOW`: an absent edge is a possibility, never a false claim.
 *
 * Two entities sharing a chunk is evidence that an edge MAY exist; the finding reports that none is
 * stored, which is information about the corpus. Nothing in the graph asserts the opposite, so this
 * rule cannot belong to the band for a graph denying its own declaration.
 *
 * Typed `Threat` rather than `Threat | undefined` so a declared tier cannot be mistaken for the
 * omission beside it, and consumed by the builder as an ordinary property.
 */
export const KG_MISSING_RELATION_THREAT: Threat = "LOW";

/**
 * One resolved entity of one chunk: which chunk, and which entity its evidence named.
 *
 * A `type` alias and not an `interface`: `tx.execute` constrains its row type to
 * `Record<string, unknown>`, and only an object type alias carries the implicit index signature
 * that satisfies it. The sibling modules use the same form for the same reason.
 */
type CoOccurrenceRow = {
  readonly document_id: string;
  readonly chunk_index: number;
  readonly entity_id: string;
  readonly entity_name: string;
};

/** One entity, as the finding names it. */
export interface CoEntity {
  readonly id: string;
  readonly name: string;
}

/**
 * One chunk's co-observed entities: the unit a pair is formed inside.
 *
 * Exported because {@link missingRelationFinding} takes it: a caller that holds the pair can state
 * the rule's finding without a store, which is how the census observes this rule at all.
 */
export interface ChunkUnit {
  readonly documentId: string;
  readonly chunkIndex: number;
  readonly entities: readonly CoEntity[];
}

/** One chunk while it is still being built: its coordinates, and the entities found so far. */
interface UnfiledUnit {
  readonly documentId: string;
  readonly chunkIndex: number;
  readonly held: Map<string, CoEntity>;
}

/** One unordered pair of co-occurring entities, canonically ordered by id. */
export interface Pair {
  readonly first: CoEntity;
  readonly second: CoEntity;
}

/** One relationship row of the Stack, before its endpoints become an unordered key. */
type EdgeRow = {
  readonly from_id: string;
  readonly to_id: string;
};

/**
 * Every `entity` evidence row of the Stack that resolves to an entity, with its chunk.
 *
 * The join rebuilds the ref ingest writes and compares it exactly, and also carries
 * `entity.stack_id = e.stack_id`, so an evidence row can only resolve to an entity of its own
 * Stack. `distinct` collapses the repeats a chunk with several evidence rows for one entity
 * produces; the grouping below then collapses a chunk's entities to one entry each, so a repeated
 * evidence row can never become a second finding.
 *
 * ## Why a FORGOTTEN document's mentions are not read (S21f)
 *
 * This read serves no text — a finding names two entities and the chunk they were co-observed in —
 * but the FINDING it produces is still "these two were mentioned together in that document", so a
 * mention from a document the Stack no longer holds would motivate a finding no live source supports:
 * a false positive a reader would have to disprove by opening a source that is gone. The baseline
 * could not produce one (its document delete erased the evidence rows with the cascade), so the join
 * RESTORES the baseline's answer rather than adding a rule. A finding is regenerated on every run
 * (S2), so filtering here is how it disappears instead of being stored as a stale one.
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
           entity.name::text as entity_name
    from kg_evidence e
    join ontology_entities entity
      on entity.stack_id = e.stack_id
     and e.candidate_ref = 'entity:' || e.document_id::text || ':' || entity.identity_key
      ${retirementClause("entity")}
    join stack_documents document
      on document.id = e.document_id
     and document.stack_id = e.stack_id
     and document.forgotten_at is null
    where e.stack_id = ${stackId}
      and e.candidate_kind = 'entity'
      and e.chunk_index is not null
  `);
}

/**
 * Fold the rows into one unit per (document, chunk), each holding its distinct entities.
 *
 * @param rows - The resolved co-occurrence rows.
 * @returns The units, ordered by document and chunk so nothing downstream depends on heap order.
 */
function chunkUnits(rows: readonly CoOccurrenceRow[]): readonly ChunkUnit[] {
  const units = new Map<string, UnfiledUnit>();
  for (const row of rows) {
    const key = `${row.document_id}:${String(row.chunk_index)}`;
    const unit = units.get(key) ?? {
      documentId: row.document_id,
      chunkIndex: row.chunk_index,
      held: new Map<string, CoEntity>(),
    };
    unit.held.set(row.entity_id, { id: row.entity_id, name: row.entity_name });
    units.set(key, unit);
  }
  return [...units.values()]
    .sort((left, right) =>
      compareText(left.documentId, right.documentId) || left.chunkIndex - right.chunkIndex,
    )
    .map((unit) => ({
      documentId: unit.documentId,
      chunkIndex: unit.chunkIndex,
      entities: [...unit.held.values()].sort((left, right) => compareText(left.id, right.id)),
    }));
}

/**
 * Every pair of DISTINCT entities one chunk holds, canonically ordered by id.
 *
 * Pairing is over the chunk's deduplicated entities, so nothing is ever paired with itself, and
 * the canonical order gives the pair one stored orientation whatever the evidence named first.
 *
 * @param unit - The chunk whose entities are paired.
 * @returns One pair per combination of two distinct entities.
 */
function pairsOf(unit: ChunkUnit): readonly Pair[] {
  const pairs: Pair[] = [];
  for (const [index, entity] of unit.entities.entries()) {
    for (const other of unit.entities.slice(index + 1)) {
      pairs.push(
        entity.id < other.id
          ? { first: entity, second: other }
          : { first: other, second: entity },
      );
    }
  }
  return pairs;
}

/**
 * The key an unordered pair is looked up by: its two entity ids, sorted.
 *
 * Sorting is what makes `(a, b)` and `(b, a)` one key, which is why one edge joins the pair in
 * either orientation. Entity ids are uuids, so the colon separator cannot occur inside one.
 *
 * @param left - One entity id.
 * @param right - The other entity id.
 * @returns The canonical key.
 */
function pairKey(left: string, right: string): string {
  return left < right ? `${left}:${right}` : `${right}:${left}`;
}

/**
 * The canonical keys of every pair the Stack's relationship rows join, in either orientation.
 *
 * Read ONCE for the whole Stack rather than per candidate pair: a per-pair query would be one round
 * trip per pair, and the edge set is small enough to hold. No verdict filter — a refused row is
 * still a row asserting the two entities are related.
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
      ${retirementClause("relationship")}
  `);
  return new Set(rows.map((row) => pairKey(row.from_id, row.to_id)));
}

/**
 * The pair's two names in the subject's order: lexicographic by name, then by id.
 *
 * The name decides so the subject reads alphabetically for a human; the id breaks the tie two
 * identically-named entities create, which keeps the subject a function of the pair and not of the
 * row order.
 *
 * @param pair - The pair to name.
 * @returns Its two names, lowest first.
 */
function orderedNames(pair: Pair): readonly [string, string] {
  const { first, second } = pair;
  if (first.name === second.name) {
    return first.id < second.id
      ? [first.name, second.name]
      : [second.name, first.name];
  }
  return first.name < second.name
    ? [first.name, second.name]
    : [second.name, first.name];
}

/**
 * The finding for one unlinked pair in one chunk, in S7's exact words.
 *
 * Exported as well as used: the census reads this rule's row from its own module and then compares
 * it with the finding this function emits, which needs a `ChunkUnit` and a `Pair` and nothing else.
 * Constructing one here starts no detector and touches no store.
 *
 * @param unit - The chunk both entities were observed in.
 * @param pair - The pair no relationship joins.
 * @returns An `info` in the relationship class, subject the sorted pair, message naming the chunk.
 */
export function missingRelationFinding(unit: ChunkUnit, pair: Pair): KgFinding {
  const [left, right] = orderedNames(pair);
  return {
    rule: KG_MISSING_RELATION_RULE,
    severity: KG_MISSING_RELATION_SEVERITY,
    tier: KG_MISSING_RELATION_TIER,
    class: "relationship",
    subject: `'${left}' and '${right}'`,
    message:
      `entities "${left}" and "${right}" co-occur in document ${unit.documentId} chunk ` +
      `${String(unit.chunkIndex)} but no relationship connects them`,
    // `deterministic` because a declared constraint settles this rule, and `closed-world` because
    // the finding IS an absence: the pair is co-observed and no edge joins it. An open-world
    // reading would say the edge may exist elsewhere and report nothing, which is the opposite of
    // what A6 is for.
    engine: "deterministic",
    assumption: "closed-world",
    threat: KG_MISSING_RELATION_THREAT,
  };
}

/**
 * Count the distinct unordered pairs this rule was drawn from — the population A6 publishes.
 *
 * The denominator is read from the same substrate the detector read rather than from its findings:
 * a pair an edge already joins produces no finding and still counts here, because a population is
 * a property of the rows a rule ran over. The fold is this module's own — one `chunkUnits` pass and
 * one `pairsOf` pass, keyed by {@link pairKey} — so a pair seen in two chunks is ONE pair, which is
 * exactly what the shipped label says (`each unordered pair counted once`). There is no second pair
 * definition anywhere in the package: this is the one the detector uses as well.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose co-occurring pairs are counted.
 * @returns How many distinct unordered pairs the Stack's evidence co-observes in a source chunk.
 */
export async function readCoOccurringPairCount(tx: Database, stackId: string): Promise<number> {
  const units = chunkUnits(await coOccurrenceRows(tx, stackId));
  const keys = new Set<string>();
  for (const unit of units) {
    for (const pair of pairsOf(unit)) keys.add(pairKey(pair.first.id, pair.second.id));
  }
  return keys.size;
}

/**
 * Detect every A6 finding for one Stack.
 *
 * Findings only: this function builds no axis record, states no count and names no population —
 * `missing-relation-axis.ts` measures what this returns, so one detector and one set of findings
 * feed the whole axis (S7).
 *
 * @param tx - Transaction or handle carrying the reads. Nothing is written through it.
 * @param stackId - The Stack whose stored rows are judged.
 * @returns One finding per unlinked pair per chunk, ordered by rule, class, subject and message.
 *   Empty when no relationship row of the Stack is missing, which is a measured silence and not a
 *   refusal: the axis record states the population it was silent over.
 */
export async function detectMissingRelations(
  tx: Database,
  stackId: string,
): Promise<readonly KgFinding[]> {
  const units = chunkUnits(await coOccurrenceRows(tx, stackId));
  if (units.length === 0) return [];
  const linked = await linkedPairKeys(tx, stackId);
  const findings: KgFinding[] = [];
  for (const unit of units) {
    for (const pair of pairsOf(unit)) {
      if (linked.has(pairKey(pair.first.id, pair.second.id))) continue;
      findings.push(missingRelationFinding(unit, pair));
    }
  }
  return sortFindingsByMessage(findings);
}
