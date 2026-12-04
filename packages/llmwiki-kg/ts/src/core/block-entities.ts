/**
 * @file packages/llmwiki-kg/ts/src/core/block-entities.ts
 * @description One KG entity per captured fenced block, created through the consolidation that
 * already exists — never through a second entity insert.
 *
 * ## Why this module exists, and what it is NOT allowed to do
 *
 * Phase 1 captured a source's fenced blocks into `wiki.fenced_blocks`; this is the step that makes
 * each of them a node of the graph (S1), with an identity derived from the block's own key (S2) and
 * a parent link to the page that holds it (S5). It deliberately owns no insert of its own:
 * `consolidateEntityRows` (`document-consolidation.ts:363-368`) is the ONE entity write in this
 * package, and going around it would fork the three invariants this feature needs and has no right
 * to re-implement — the trigger-derived identity (`db/schema.sql:585-586`), the
 * `entity_source_documents` contribution that makes a block supported by exactly one source
 * (`graph-support.ts:78-90`), and the class columns.
 *
 * It also does not read `wiki.*`. The wiki dimension queries its own block table and hands the
 * descriptors over ({@link FencedBlockDescriptor}), so this module keeps speaking the graph's
 * schema only — the boundary `@repo/wiki` is not allowed to cross in the other direction either.
 *
 * ## The class is EARNED here, and that is the whole reason {@link classify} exists
 *
 * `insertEntity` binds `${entity.ontologyVerdict ?? "accepted"}`
 * (`document-consolidation.ts:320`), so a caller that supplies no verdict stores `accepted`
 * whatever type it binds. A writer that stayed silent would therefore make S1's claim ("the row
 * lands `accepted`") true for the wrong reason, and would hide the case that matters: a Stack whose
 * declaration does not admit `CODE` must store a REFUSED row, not a silently accepted one. The
 * verdict is therefore computed from real admission of the FOLDED type against the very ontology
 * the document's extraction was enforced against — see {@link classify} for the entry point and the
 * line it compares on.
 *
 * ## Why the parent link is written here at all, and why its `graph_version` is the NARROW hash
 *
 * `entity_pages` is written by `storePage` (`page/cache.ts:101-121`) — lazily, from a READ, and its
 * `on conflict (entity_id) do update` (`:114-119`) overwrites `entity_name`. Ingest is not that
 * path, so writing the link at ingest means inserting the row ourselves with `entity_name` = the
 * holding page's slug and `markdown` = the block's verbatim bytes (S5). `graph_version` is
 * `NOT NULL` and is the generator's cache key, so the value written decides whether that row is
 * treated as a fresh page or replaced. It is stamped as the entity's OWN hash
 * ({@link entityOwnGraphVersion} — `page/graph-version.ts`, hashed over the entity alone) while the
 * generator hashes the entity TOGETHER with its edges and contributing documents
 * (`page/cache.ts:69-77`). The two therefore disagree by construction, the placeholder is not
 * mistakable for a generated page, and `getOrGeneratePage` replaces it — which is the behaviour S5
 * states and the test file pins.
 *
 * `properties` is NOT written (S4): the column default `{}` is what every reader of a block entity
 * must see, and a stored map would become a second author of `properties.kg_classification`
 * (`routes/aks/context.ts:296-300`), which the read path projects itself.
 */

import { sql } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";

import type { Database } from "../db.js";
import { consolidateEntityRows } from "./document-consolidation.js";
import type { ConsolidationEntity } from "./document-consolidation.js";
import type { EntityWriteMap } from "./graph-support.js";
import { deriveBlockEntityName } from "./identity/block-entity-name.js";
import { blockEntityType } from "./identity/block-entity-type.js";
import { admitStandaloneEntities } from "./ontology.js";
import type { Ontology, OntologyClassification } from "./ontology.js";
import { gatherEntityContext } from "./page/context-read.js";
import { computeGraphVersion } from "./page/graph-version.js";

/**
 * Confidence a block entity is created with.
 *
 * A fenced block is STATED by its source — it is the source's own bytes, not a model's reading of
 * them — so there is no model confidence to carry. 0.7 is the value this package's document-derived
 * rows start at (`consolidation.ts`'s `DEFAULT_CONFIDENCE` and every fixture), and a re-ingest raises
 * it through the existing corroboration bump rather than a second rule here.
 */
const BLOCK_ENTITY_CONFIDENCE = 0.7;

/**
 * One captured block, as the wiki dimension hands it over.
 *
 * These are `wiki.fenced_blocks`' own columns and nothing else: the block's key, its kind, and its
 * bytes. No page, no slug, no model title — the page is an ATTRIBUTE of the block, which is exactly
 * what S2 forbids an identity from depending on.
 */
export interface FencedBlockDescriptor {
  /** `source_identity`: the source this block was captured from. */
  readonly sourceIdentity: string;
  /** `content_hash`: `SHA-256 (hex) of block`, as stored. */
  readonly contentHash: string;
  /** `occurrence`: 1-based position among identical blocks within the source. */
  readonly occurrence: number;
  /** `kind`: the fence's kind, lower case (`code` or `diagram`) — folded by the writer. */
  readonly kind: string;
  /** `block`: the block's bytes, verbatim, which become the parent page's `markdown`. */
  readonly text: string;
}

/** Everything one document's block write needs. */
export interface BlockEntityWrite {
  /** Stack the document and its blocks belong to. */
  readonly stackId: string;
  /** `stack_documents.id` of the source the blocks were captured from. */
  readonly documentId: string;
  /**
   * Slug of the compiled page that HOLDS these blocks — the wiki page the source compiled into —
   * or `null` when this source produced no page, in which case no parent link is written.
   */
  readonly pageSlug: string | null;
  /** The declaration this document's extraction was enforced against. */
  readonly ontology: Ontology;
  /** The source's live blocks, in any order; the identity is each block's own key. */
  readonly blocks: readonly FencedBlockDescriptor[];
}

/**
 * Create one entity per captured block, link each to the page that holds it, and report the write.
 *
 * @param tx - The caller's transaction. Every row below commits or rolls back with it.
 * @param write - The document, its blocks and the page that holds them.
 * @returns The name→id map the consolidation pass produced, with its rejected-row count — the same
 *   shape every other entity write in this package returns.
 */
export async function createBlockEntities(
  tx: DatabaseHandle,
  write: BlockEntityWrite,
): Promise<EntityWriteMap> {
  // A source with no fence is the ordinary case, and it must cost one branch rather than a bind and
  // an empty consolidation pass: the graph transaction is shared with the extraction's own writes.
  if (write.blocks.length === 0) {
    return Object.assign(new Map<string, string>(), {
      rejectedRows: 0,
      disagreements: 0,
      documentId: write.documentId,
    });
  }

  const rows = write.blocks.map((block) => ({ block, entity: blockEntityOf(block, write.ontology) }));
  const written = await consolidateEntityRows(
    tx,
    write.stackId,
    write.documentId,
    rows.map((row) => row.entity),
  );

  // The parent link is written only for a block whose entity this pass reported. A missing id means
  // the row the pass was handed did not land, and inventing a link for it would attach a page to
  // nothing.
  if (write.pageSlug !== null) {
    for (const { block, entity } of rows) {
      const entityId = written.get(entity.name.toLowerCase());
      if (entityId !== undefined) await writeParentLink(tx, write.stackId, entityId, write.pageSlug, block.text);
    }
  }
  return written;
}

/**
 * The entity one block becomes: its derived name, its folded type, and its EARNED class.
 *
 * @param block - The captured block.
 * @param ontology - The declaration to admit the folded type against.
 * @returns The row to hand to `consolidateEntityRows`, carrying no identity key.
 */
function blockEntityOf(block: FencedBlockDescriptor, ontology: Ontology): ConsolidationEntity {
  const name = deriveBlockEntityName(block);
  const type = blockEntityType(block.kind);
  return {
    name,
    type,
    // Nothing describes a block beyond its own bytes, and this column is not a page: the bytes go
    // to `entity_pages.markdown`, where they stay verbatim.
    description: "",
    confidence: BLOCK_ENTITY_CONFIDENCE,
    // A block is not a chunk: it was captured, never extracted, so no chunk index produced it.
    sourceChunkIndices: [],
    // NO `identityKey`: the trigger derives it as `lower(btrim(name))` (`db/schema.sql:585-586`) and
    // the derived name is already that function's fixed point (S2). Supplying one would be a second
    // identity to keep in step with the first.
    ...classify(name, type, ontology),
  };
}

/**
 * The class the ontology gives this block entity — asked of the SAME admission the extraction path
 * asks, on the FOLDED type.
 *
 * `admitStandaloneEntities` (`ontology.ts:731`) is the entry point `extractGraphFromChunks` consumes
 * for entities that take part in no relationship (`graph-extraction.ts:399`), and it decides through
 * `isEntityTypeAllowed`'s literal comparison (`ontology.ts:556`, `required.includes(type)`). It
 * FILTERS rather than refusing, so its answer is read as a verdict here and the refusal is spelled
 * the way the row's three columns require: reason `UNKNOWN_ENTITY_TYPE` (`ontology.ts:599-601`) and
 * the refused type beside it, which is the same triple `classificationOf`
 * (`graph-extraction.ts:405-421`) writes for a refused row. Supplying that verdict is what keeps
 * `insertEntity`'s `?? "accepted"` (`document-consolidation.ts:320`) from answering "accepted" for a
 * type the Stack never declared.
 *
 * @param name - The block entity's derived name, which admission reads as a standalone entity.
 * @param type - The FOLDED type (`CODE`/`DIAGRAM`), never the raw lower-case kind.
 * @param ontology - The declaration the extraction was enforced against.
 * @returns The class columns to bind on the entity.
 */
function classify(name: string, type: string, ontology: Ontology): OntologyClassification {
  if (admitStandaloneEntities([{ name, type }], ontology).length === 1) {
    return { ontologyVerdict: "accepted" };
  }
  return {
    ontologyVerdict: "rejected",
    ontologyRejectionReason: "UNKNOWN_ENTITY_TYPE",
    ontologyOffendingType: type,
  };
}

/**
 * Insert the parent link — or refresh it, when the same block is written again.
 *
 * The upsert shape is `storePage`'s (`page/cache.ts:114-119`) minus the two columns a placeholder
 * does not own: this row was not generated by a model, so `generated_by_model` stays NULL and
 * `generated_at` keeps the timestamp of the insert that created the link. `stack_id` and
 * `source_type` are not updated for the same reason the generator leaves them alone — an entity
 * never moves between Stacks.
 *
 * A re-ingest of unchanged bytes runs this again with the same key, which is why it must be an
 * upsert: two rows for one entity are refused by the primary key, and a failing write would take the
 * whole compile down.
 *
 * @param tx - The caller's transaction.
 * @param stackId - Stack the entity and the page live in.
 * @param entityId - The entity this block became.
 * @param pageSlug - The holding page's slug, which is a NAME, not a foreign key (S5).
 * @param markdown - The block's bytes, verbatim.
 */
async function writeParentLink(
  tx: DatabaseHandle,
  stackId: string,
  entityId: string,
  pageSlug: string,
  markdown: string,
): Promise<void> {
  const graphVersion = await entityOwnGraphVersion(tx, entityId);
  // The row the pass just wrote cannot be absent; a `null` here means the read and the write
  // disagreed about the tenant, and a link written anyway would be attached to something unknown.
  if (graphVersion === null) return;
  await tx.execute(sql`
    insert into entity_pages (entity_id, stack_id, entity_name, markdown, graph_version)
    values (${entityId}, ${stackId}, ${pageSlug}, ${markdown}, ${graphVersion})
    on conflict (entity_id) do update set
      entity_name = excluded.entity_name,
      markdown = excluded.markdown,
      graph_version = excluded.graph_version
  `);
}

/**
 * The entity's OWN graph version: `compute_graph_version` over the entity's state alone.
 *
 * `computeGraphVersion` (`page/graph-version.ts:33-58`) hashes the entity's name, description,
 * confidence and properties, then every relationship and every contributing document id. The
 * generator calls it with all four parts (`page/cache.ts:69-77`); this call passes the entity and
 * NOTHING else. That difference is deliberate and is the mechanism S5 relies on: the row written at
 * ingest is a placeholder (`markdown` is the block's bytes, not a page anyone generated), and a
 * placeholder may not claim to be the page for the entity's current state. Because the generator's
 * key covers the support rows the placeholder leaves out, the two disagree and
 * `getOrGeneratePage` regenerates over this row instead of answering `cached: true` — measured, and
 * pinned in `block-entities.test.ts`.
 *
 * The alternative — stamping the generator's full hash — was measured as well and makes the row look
 * fresh: `getOrGeneratePage` then returns the block's raw bytes as the entity's page forever, and the
 * parent link is never refreshed. It is not used. The generator's key therefore disagrees by
 * construction, which is the intended cost: this row is regenerated on demand rather than served from
 * cache, so the block's verbatim bytes are the placeholder they are meant to be.
 *
 * @param tx - The caller's transaction.
 * @param entityId - The entity whose own state is hashed.
 * @returns The 16-char hash, or `null` when no live row has that id.
 */
async function entityOwnGraphVersion(tx: DatabaseHandle, entityId: string): Promise<string | null> {
  // The page reads are typed against the drizzle handle rather than this package's narrow seam, and
  // the object is the same transaction at runtime — the cast is the one `page-store.ts:186` already
  // makes for the same typing gap, and it adds no capability.
  const context = await gatherEntityContext(tx as unknown as Database, entityId);
  if (context === null) return null;
  return computeGraphVersion(context.entity, [], []);
}
