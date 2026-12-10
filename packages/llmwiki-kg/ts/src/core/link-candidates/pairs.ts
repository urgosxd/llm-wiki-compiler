/**
 * @file packages/llmwiki-kg/ts/src/core/link-candidates/pairs.ts
 * @description Slice 1's read side: the mentions `kg_evidence` holds, folded into chunk units, then
 * into oriented pairs, then into the two counts a candidate's score is built from.
 *
 * ## The reads
 *
 * Two statements, both `select`, both scoped to one Stack:
 *
 * 1. every `entity` evidence mention of the Stack, resolved to the entity it names and LEFT JOINed
 *    to that entity's cached page row, so a mention of an entity without a page is still read and
 *    simply has no page slug;
 * 2. every `ontology_relationships` endpoint pair of the Stack, reduced to two ids, because a pair
 *    an edge already joins needs no link proposed.
 *
 * Nothing else is read: no chunk text, no embedding, no model. That is what makes the detector's
 * output a function of stored structure (S2).
 *
 * ## Why the ref is rebuilt and compared exactly
 *
 * An `entity` evidence row carries `entity:<document_id>:<identity_key>`
 * (`routes/ingest/candidates.ts:95-96`, the one production builder, stored verbatim by
 * `routes/ingest/persist-classification.ts:91-124`). Identity keys carry colons BY DESIGN
 * (`jordan#ctx:legal` disambiguates homonyms), so a suffix or prefix match would let an entity keyed
 * `legal` absorb the evidence of the anchored one. The join therefore rebuilds the string in SQL and
 * compares it with `=`, and {@link chunkUnits} re-checks the same equality in TypeScript through
 * {@link resolvesToEntity} — the SQL is the filter, the TypeScript is the invariant, and both use
 * the one template {@link evidenceRef} states.
 *
 * ## Why a repeated mention is one mention
 *
 * `kg_evidence` keeps one row per (candidate, source span), so the same entity mentioned twice in
 * one chunk arrives as two rows with two quotes. A chunk folds its mentions by entity id, and the
 * anchor text kept is the lexicographically lowest quote, so the fold does not depend on the order
 * the rows arrived in. The counts a score uses are counts of CHUNKS, never of rows.
 */

import { sql } from "drizzle-orm";

import type { Database } from "../../db.js";
import { compareText } from "../lint/findings.js";
import { retirementClause } from "../retirement-filter.js";

/**
 * One resolved evidence mention, as the read returns it.
 *
 * A `type` alias and not an `interface`: `tx.execute` constrains its row type to
 * `Record<string, unknown>`, and only an object type alias carries the implicit index signature
 * that satisfies it. `page_slug` is null when the entity has no `entity_pages` row in the Stack.
 */
type MentionRow = {
  readonly document_id: string;
  readonly chunk_index: number;
  readonly evidence_text: string;
  readonly candidate_ref: string;
  readonly entity_id: string;
  readonly identity_key: string;
  readonly entity_name: string;
  readonly page_slug: string | null;
};

/** One relationship row of the Stack, before its endpoints become an unordered key. */
type RelationshipRow = {
  readonly from_id: string;
  readonly to_id: string;
};

/** One entity mentioned in one chunk, with the page it could link to when it has one. */
export interface ChunkMention {
  /** `ontology_entities.id` of the mentioned entity. */
  readonly entityId: string;
  /** `ontology_entities.name`, carried for readability of the fold and its tests. */
  readonly entityName: string;
  /** `entity_pages.entity_name`, or `undefined` when the entity has no page in this Stack. */
  readonly pageSlug: string | undefined;
  /** The lowest quote this chunk stored for the entity: what a link would wrap. */
  readonly anchorText: string;
}

/** One chunk's distinct mentions: the unit a pair is formed inside. */
export interface ChunkUnit {
  /** `kg_evidence.document_id` of the chunk, as text. */
  readonly documentId: string;
  /** `kg_evidence.chunk_index` of the chunk. */
  readonly chunkIndex: number;
  /** The chunk's distinct entities, ordered by id. */
  readonly mentions: readonly ChunkMention[];
}

/** One oriented pair: the entity whose page hosts a link, and the entity that page would link to. */
export interface CandidatePair {
  /** The entity the reader is already on. */
  readonly host: ChunkMention;
  /** The entity being mentioned, i.e. the candidate link target. */
  readonly target: ChunkMention;
}

/** How widely a pair is mentioned: the two counts a candidate's score is a function of. */
export interface PairBreadth {
  /** How many chunks of the Stack mention both entities. */
  readonly occurrences: number;
  /** How many distinct documents those chunks belong to. */
  readonly documentCount: number;
}

/** One mention while its chunk is still being folded. */
interface UnfiledMention {
  readonly entityId: string;
  readonly entityName: string;
  readonly pageSlug: string | undefined;
  readonly anchorText: string;
}

/** One chunk while it is still being folded: its coordinates, and the mentions found so far. */
interface UnfiledUnit {
  readonly documentId: string;
  readonly chunkIndex: number;
  readonly held: Map<string, UnfiledMention>;
}

/** One pair while its breadth is still being accumulated. */
interface BreadthTally {
  occurrences: number;
  readonly documents: Set<string>;
}

/**
 * The `kg_evidence.candidate_ref` of one entity mention, in the single template the writer uses.
 *
 * Byte-identical to `entityRef` (`routes/ingest/candidates.ts:95-96`), which the ingest writer's
 * output proves: this is the string the SQL below rebuilds and the string {@link resolvesToEntity}
 * compares against.
 *
 * @param documentId - The document the mention was read from.
 * @param identityKey - The entity's identity within that document's Stack.
 * @returns The ref an `entity` evidence row of that mention carries.
 */
export function evidenceRef(documentId: string, identityKey: string): string {
  return `entity:${documentId}:${identityKey}`;
}

/**
 * Whether a stored ref names exactly this entity of this document.
 *
 * Exact string equality and nothing else: a prefix, suffix or separator-free match would let one
 * identity key capture another's evidence, because identity keys contain colons.
 *
 * @param ref - The stored `kg_evidence.candidate_ref`.
 * @param documentId - The document the row names.
 * @param identityKey - The candidate entity's identity key.
 * @returns True when the row's ref is exactly this entity's ref.
 */
export function resolvesToEntity(ref: string, documentId: string, identityKey: string): boolean {
  return ref === evidenceRef(documentId, identityKey);
}

/**
 * Every `entity` evidence mention of the Stack, resolved to its entity and its cached page.
 *
 * The join rebuilds the ref and compares it exactly, and also carries `entity.stack_id = e.stack_id`,
 * so a mention can only resolve to an entity of its own Stack. `distinct` collapses the rows a
 * repeated mention produces, and `chunk_index is not null` is required because a mention without a
 * chunk coordinate could be linked from nowhere.
 *
 * ## Why a FORGOTTEN document's mentions are not read (S21f)
 *
 * `anchorText` in the answer is `kg_evidence.evidence_text` VERBATIM, so this read serves a source's
 * text to a client. A forgotten document keeps its rows (S21e) — and the cascade that used to erase
 * its evidence rows is gone — so without this join the endpoint hands back the exact sentence a
 * source no longer holds, which is the erasure's text coming back through the side door that S21
 * forbids. S2 keeps `kg_evidence` out of the PROJECTION (it is derived provenance and gains no
 * event); that is a statement about what the log carries, not permission for a SERVED read to publish
 * a forgotten source's words. The join is on the document's own validity mark, the same predicate
 * every served document read applies.
 *
 * `kg_evidence.document_id` is a foreign key onto `stack_documents.id`, so the join adds no
 * multiplicity: one evidence row still yields one row.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose mentions are read.
 * @returns One row per distinct (document, chunk, entity, quote), or none when nothing was observed.
 */
export async function readMentionRows(
  tx: Database,
  stackId: string,
): Promise<readonly MentionRow[]> {
  return tx.execute<MentionRow>(sql`
    select distinct e.document_id::text as document_id,
           e.chunk_index as chunk_index,
           e.evidence_text as evidence_text,
           e.candidate_ref as candidate_ref,
           entity.id::text as entity_id,
           entity.identity_key as identity_key,
           entity.name::text as entity_name,
           page.entity_name as page_slug
    from kg_evidence e
    join ontology_entities entity
      on entity.stack_id = e.stack_id
     and e.candidate_ref = 'entity:' || e.document_id::text || ':' || entity.identity_key
      ${retirementClause("entity")}
    join stack_documents document
      on document.id = e.document_id
     and document.stack_id = e.stack_id
     and document.forgotten_at is null
    left join entity_pages page
      on page.entity_id = entity.id
     and page.stack_id = e.stack_id
    where e.stack_id = ${stackId}
      and e.candidate_kind = 'entity'
      and e.chunk_index is not null
  `);
}

/**
 * The canonical keys of every pair the Stack's relationship rows join, in either orientation.
 *
 * Read ONCE for the whole Stack rather than per candidate pair: a per-pair query would be one round
 * trip per pair. No verdict filter — a refused row is still a row asserting two entities are related,
 * so the pair needs no link proposed.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose edges are read.
 * @returns The pair keys an edge covers.
 */
export async function readLinkedPairKeys(
  tx: Database,
  stackId: string,
): Promise<ReadonlySet<string>> {
  const rows = await tx.execute<RelationshipRow>(sql`
    select relationship.from_entity_id::text as from_id,
           relationship.to_entity_id::text as to_id
    from ontology_relationships relationship
    where relationship.stack_id = ${stackId}
      ${retirementClause("relationship")}
  `);
  return new Set(rows.map((row) => pairKey(row.from_id, row.to_id)));
}

/**
 * The key an unordered pair is looked up by: its two entity ids, sorted.
 *
 * Sorting is what makes `(a, b)` and `(b, a)` one key, which is why one edge of either orientation
 * suppresses the pair. Entity ids are uuids, so the colon separator cannot occur inside one.
 *
 * @param left - One entity id.
 * @param right - The other entity id.
 * @returns The canonical key.
 */
export function pairKey(left: string, right: string): string {
  return left < right ? `${left}:${right}` : `${right}:${left}`;
}

/**
 * Fold the mention rows into one unit per (document, chunk), each holding its distinct entities.
 *
 * A row whose ref does not name its own entity is dropped rather than trusted: the SQL join already
 * guarantees it, and this is the same invariant stated where it can be read without a database.
 *
 * @param rows - The resolved mention rows.
 * @returns The units, ordered by document and chunk, each entity list ordered by id.
 */
export function chunkUnits(rows: readonly MentionRow[]): readonly ChunkUnit[] {
  const units = new Map<string, UnfiledUnit>();
  for (const row of rows) {
    if (!resolvesToEntity(row.candidate_ref, row.document_id, row.identity_key)) continue;
    const key = `${row.document_id}:${String(row.chunk_index)}`;
    const unit = units.get(key) ?? {
      documentId: row.document_id,
      chunkIndex: row.chunk_index,
      held: new Map<string, UnfiledMention>(),
    };
    unit.held.set(row.entity_id, foldedMention(unit.held.get(row.entity_id), row));
    units.set(key, unit);
  }
  return [...units.values()]
    .sort(
      (left, right) =>
        compareText(left.documentId, right.documentId) || left.chunkIndex - right.chunkIndex,
    )
    .map((unit) => ({
      documentId: unit.documentId,
      chunkIndex: unit.chunkIndex,
      mentions: [...unit.held.values()].sort((left, right) =>
        compareText(left.entityId, right.entityId),
      ),
    }));
}

/**
 * The mention a row contributes, combined with what the chunk already holds for that entity.
 *
 * The anchor kept is the lexicographically lowest quote, so a repeated mention yields one entry
 * whatever order the rows arrived in.
 *
 * @param known - What the chunk already holds for this entity, if anything.
 * @param row - The row being folded.
 * @returns The mention to store.
 */
function foldedMention(known: UnfiledMention | undefined, row: MentionRow): UnfiledMention {
  const mention: UnfiledMention = known ?? {
    entityId: row.entity_id,
    entityName: row.entity_name,
    pageSlug: row.page_slug ?? undefined,
    anchorText: row.evidence_text,
  };
  if (mention.anchorText <= row.evidence_text) return mention;
  return { ...mention, anchorText: row.evidence_text };
}

/**
 * Every ordered pair of DISTINCT entities one chunk holds, so either end can be the target.
 *
 * Pairing is over the chunk's deduplicated entities, so nothing is ever paired with itself, and both
 * orientations are emitted because the host's page and the target's page are different questions.
 *
 * @param unit - The chunk whose entities are paired.
 * @returns Two oriented pairs per combination of two distinct entities.
 */
export function pairsOf(unit: ChunkUnit): readonly CandidatePair[] {
  const pairs: CandidatePair[] = [];
  for (const [index, mention] of unit.mentions.entries()) {
    for (const other of unit.mentions.slice(index + 1)) {
      pairs.push({ host: mention, target: other }, { host: other, target: mention });
    }
  }
  return pairs;
}

/**
 * How many chunks mention each unordered pair, and across how many documents.
 *
 * The counts are of CHUNKS, not of evidence rows: a chunk that mentions the pair three times still
 * counts once, which is what makes the score reproducible from the stored graph alone.
 *
 * @param units - The Stack's chunk units.
 * @returns Occurrence and document breadth per canonical pair key.
 */
export function pairBreadth(units: readonly ChunkUnit[]): ReadonlyMap<string, PairBreadth> {
  const tally = new Map<string, BreadthTally>();
  for (const unit of units) {
    for (const [index, mention] of unit.mentions.entries()) {
      for (const other of unit.mentions.slice(index + 1)) {
        const key = pairKey(mention.entityId, other.entityId);
        const entry = tally.get(key) ?? { occurrences: 0, documents: new Set<string>() };
        entry.occurrences += 1;
        entry.documents.add(unit.documentId);
        tally.set(key, entry);
      }
    }
  }
  return new Map(
    [...tally].map(([key, entry]) => [
      key,
      { occurrences: entry.occurrences, documentCount: entry.documents.size },
    ]),
  );
}
