/**
 * @file packages/llmwiki-kg/ts/src/routes/synthesize/description.ts
 * @description Grounding one entity's description in its source passages.
 *
 * Split out of `routes/synthesize.ts` as its own unit because it is the concern
 * both endpoints share: the prompt, the shortest-passages chunk search, and the
 * write-back. The backfill and the single-entity route are only selection and
 * response shaping around it.
 *
 * ## The prompt states the classification status
 *
 * The prompt shows the model `ENTITY:` and `TYPE:`. For an entity the catalog never
 * classified, that "TYPE" is only the extractor's proposal, and prose written as if
 * it were a catalog type presents uncertain knowledge as confirmed (S42).
 * {@link buildSynthesisPrompt} therefore accepts the entity's classification and
 * appends one `CLASSIFICATION:` line saying what the label really is. A classified
 * entity adds nothing, and a row with no recorded decision produces the byte-identical
 * prompt it always produced — the pinned prompt tests remain the contract.
 */

import { sql } from "drizzle-orm";

import { complete } from "../../core/llm_clients.js";
import { foldedStack } from "../../core/kg-events/declared-ids.js";
import { createKgEmitter } from "../../core/kg-events/emitter.js";
import { projectStack } from "../../core/kg-events/live-projection.js";
import type { KgGraphState } from "../../core/kg-events/state.js";
import { synthesizedDescription } from "../../core/kg-events/writer-emissions.js";
import { compareCodePoints } from "../../core/page_generator.js";
import { retirementClause } from "../../core/retirement-filter.js";
import { bindCallerStack } from "../../core/stack_resolver.js";
import type { Database } from "../../db.js";

// ---------------------------------------------------------------------------
// Description synthesis (shared by both endpoints)
// ---------------------------------------------------------------------------

/** Response budget for one description. `complete(prompt, max_tokens=300)`. */
export const SYNTHESIS_MAX_TOKENS = 300;

/**
 * How many grounding chunks one description may see.
 *
 * `order by length(dc.content) asc limit 3` in Python: the three *shortest*
 * passages that mention the entity, because short passages are the densely
 * relevant ones. The order is visible in the prompt, so it is reproduced exactly
 * — including the join, which yields one row per (chunk, source-document) pair
 * and can therefore repeat a chunk.
 */
export const SYNTHESIS_CHUNK_LIMIT = 3;

/** How the prompt is told about one entity's classification status. */
export interface SynthesisClassification {
  /** The recorded state: one of `CLASSIFICATION_STATES`. */
  readonly state: string;
  /** The canonical type when the state is `classified`; otherwise `null`. */
  readonly canonicalType: string | null;
  /** The label the extractor proposed, which is what `TYPE:` shows. */
  readonly proposedType: string | null;
}

/**
 * The `CLASSIFICATION:` clause per state that is not `classified`.
 *
 * The shared middle sentence keeps the meaning of `TYPE:` unambiguous in every
 * case: it is the extractor's proposal, not a canonical type of the catalog.
 */
const SYNTHESIS_NOTICE_CLAUSES: Readonly<Record<string, string>> = {
  free_no_match: "no canonical type in this Stack's catalog matched it",
  free_uncertain: "the classifier could not decide a canonical type",
  pending: "no classifier decision has been recorded yet",
  failed: "the classifier failed, so no canonical type was assigned",
};

/**
 * The `CLASSIFICATION:` line to add to the prompt, or `""` when none is due.
 *
 * @param classification - The entity's classification, or `null`/absent.
 * @param proposedType - The label shown on the `TYPE:` line.
 * @returns One line ending in a newline, or the empty string.
 */
export function classificationPromptLine(
  classification: SynthesisClassification | null | undefined,
  proposedType: string,
): string {
  if (classification === null || classification === undefined) return "";
  const clause = SYNTHESIS_NOTICE_CLAUSES[classification.state];
  if (clause === undefined) return "";
  const label =
    classification.state === "pending" || classification.state === "failed"
      ? classification.state
      : `unclassified (${classification.state})`;
  return (
    `CLASSIFICATION: ${label} — "${proposedType}" is the extractor's proposal; ` +
    `${clause}. Do not present it as a settled type.\n`
  );
}

/** Interpolates the description prompt from its inputs. */
export function buildSynthesisPrompt(
  entityName: string,
  entityType: string,
  domainContextNames: readonly string[],
  chunkText: string,
  classification?: SynthesisClassification | null,
): string {
  // `", ".join(sorted(names))` — a code-point sort, then a comma-space join.
  const domainContext = [...domainContextNames].sort(compareCodePoints).join(", ");
  // Empty for a classified or undecided entity, so those prompts are unchanged.
  const classificationLine = classificationPromptLine(classification, entityType);

  return `You are writing a compiled description for one entity in a knowledge graph.

ENTITY: ${entityName}
TYPE: ${entityType}
${classificationLine}
OTHER ENTITIES IN THIS DOMAIN (reference them naturally if relevant):
${domainContext}

SOURCE PASSAGES THAT MENTION THIS ENTITY:
${chunkText}

Write a description that is 2-4 sentences, reflects what the passages
say, references siblings naturally when relevant, and contains no
filler. Return ONLY the description as plain prose.`;
}

/** One `ontology_entities` row as the synthesis reads it. */
export type SynthesisEntityRow = {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly classification_state: string | null;
  readonly proposed_type: string | null;
  readonly canonical_type: string | null;
};

/** The entity being described, or `undefined` when the row is gone. */
async function readSynthesisEntity(
  tx: Database,
  entityId: string,
): Promise<SynthesisEntityRow | undefined> {
  const rows = await tx.execute<SynthesisEntityRow>(sql`
    select name, type, classification_state, proposed_type, canonical_type
    from ontology_entities where id = ${entityId}
      ${retirementClause()}
  `);
  return rows[0];
}

/**
 * The entity's classification as the prompt needs it, or `null` when there is
 * nothing to state: no decision recorded, or a confirmed catalog type.
 *
 * @param entity - The row being described.
 * @returns The classification to state, or `null`.
 */
function classificationOf(entity: SynthesisEntityRow): SynthesisClassification | null {
  const state = entity.classification_state;
  if (state === null || state === "classified") return null;
  return { state, canonicalType: entity.canonical_type, proposedType: entity.proposed_type };
}

/**
 * The shortest passages that mention the entity, in the oracle's order.
 *
 * `order by length(dc.content) asc limit 3`: the three *shortest* passages,
 * because short passages are the densely relevant ones. The join yields one row
 * per (chunk, source-document) pair and can therefore repeat a chunk — that is
 * the oracle's behaviour and it is preserved.
 *
 * A CLOSED attribution grounds nothing (S21, S21a): a document that left the Stack is no longer a
 * source of the entity, so its chunks cannot be the passages the description is compiled from. The
 * document's own row is filtered too (S21e), so a chunk whose document is forgotten cannot ground a
 * description even if an attribution to it were still open.
 */
async function readGroundingChunks(
  tx: Database,
  stackId: string,
  entityId: string,
  entityName: string,
): Promise<string[]> {
  const rows = await tx.execute<{ readonly content: string }>(sql`
    select dc.content
    from document_chunks dc
    join entity_source_documents esd
      on esd.document_id = dc.document_id
      and esd.entity_id = ${entityId}
      and esd.detached_at is null
    join stack_documents sd on sd.id = dc.document_id
    where dc.stack_id = ${stackId}
      and sd.forgotten_at is null
      and dc.content ilike ${`%${entityName}%`}
    order by length(dc.content) asc
    limit ${SYNTHESIS_CHUNK_LIMIT}
  `);
  return rows.map((row) => row.content);
}

/**
 * Stores the synthesized description. `updated_at` is written here, not by a trigger.
 *
 * The statement states its fact on the caller's transaction (S20a): a compiled description REPLACED
 * the stored one, which is `NodeDescriptionSynthesized` — not a corroboration, because this write
 * carries no source document, no confidence and no length comparison, and it wins whatever it
 * replaced.
 *
 * Exported because it IS the writer the inventory names (`writeDescription`), and a measurement of
 * what the log says about a synthesis has to drive the same statement production drives. Reaching
 * it through {@link synthesizeOne} is not an option a suite has: that path needs grounding chunks
 * and a live completion.
 *
 * @param tx - The write transaction.
 * @param stackId - Stack the node belongs to, for the tenant the append runs under.
 * @param entityId - The row whose description is replaced.
 * @param description - The compiled text, verbatim; an empty result replaces too.
 */
export async function writeSynthesizedDescription(
  tx: Database,
  stackId: string,
  entityId: string,
  description: string,
): Promise<void> {
  await bindCallerStack(tx, stackId, null);
  // The row's identity comes from the LOG's declaration (S26), not from a `returning` clause: the id
  // is a stated fact, and the `update` this replaces both decided it and wrote it in one statement —
  // the coupling the flip removes (S13).
  const state = await foldedStack(tx, stackId);
  const node = nodeDeclaredById(state, entityId);
  // A subject the log does not declare states nothing: emitting here would record a replacement that
  // never happened, which is the class of fabrication every fold in `kg-events/` refuses.
  if (node === undefined) return;
  await createKgEmitter(tx, stackId).emit(synthesizedDescription(node.identityKey, description));
  await projectStack(tx, stackId);
}

/**
 * The node whose declaration minted one row id, from the projection.
 *
 * The same lookup `persist-classification.ts` makes, and for the same reason: the id is a stated fact
 * (S26), so the subject it names is in the log rather than in a row this command reads back.
 *
 * @param state - The folded projection.
 * @param entityId - The row id the caller holds.
 * @returns The record, or `undefined` when no declaration states that address.
 */
function nodeDeclaredById(state: KgGraphState, entityId: string) {
  for (const node of state.nodes.values()) {
    if (node.id === entityId) return node;
  }
  return undefined;
}

/**
 * `_synthesize_one` — ground one entity's description in its source passages.
 *
 * Returns `true` when a description was written and `false` when there was
 * nothing to ground in (no chunks mention the entity, or the entity is gone).
 * A `false` still commits, which is why the caller counts it as *skipped* rather
 * than as a failure.
 *
 * The chunk search is `content ilike '%<name>%'` against chunks of documents that
 * contributed to the entity, scoped to the Stack. The name is interpolated into
 * the pattern verbatim, so a `%` in an entity name acts as a wildcard — that is
 * the oracle's behaviour and it is preserved, not corrected.
 */
export async function synthesizeOne(
  tx: Database,
  stackId: string,
  entityId: string,
  domainContextNames: readonly string[],
): Promise<boolean> {
  const entity = await readSynthesisEntity(tx, entityId);
  if (entity === undefined) {
    return false;
  }
  const chunks = await readGroundingChunks(tx, stackId, entityId, entity.name);
  if (chunks.length === 0) {
    return false;
  }

  const chunkText = chunks.join("\n\n---\n\n");
  const newDescription = await complete(
    buildSynthesisPrompt(
      entity.name,
      entity.type,
      domainContextNames,
      chunkText,
      classificationOf(entity),
    ),
    SYNTHESIS_MAX_TOKENS,
  );
  await writeSynthesizedDescription(tx, stackId, entityId, newDescription);
  return true;
}
/**
 * Every entity name in the Stack, in the order the domain context uses.
 *
 * Ordered by `name, id` because the ORDER is now part of what the prompt is built
 * from: an unstated order made the model's reference list depend on the plan, and
 * `id` breaks the tie homonyms made possible.
 */
export async function fetchEntityNames(tx: Database, stackId: string): Promise<string[]> {
  const rows = await tx.execute<{ readonly name: string }>(sql`
    select name from ontology_entities where stack_id = ${stackId}
      ${retirementClause()}
    order by name, id
  `);
  return rows.map((row) => row.name);
}

