/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/replace-extraction.ts
 * @description The extraction seam `PUT /stacks/:stackId/documents/:documentId` reuses (S3, S4): the
 * provider stage over the replacement bytes, and the declaration of what those bytes state.
 *
 * ## Why the replacement extracts at all
 *
 * The reconciliation of S4 compares what a document still supports against what it used to state, and
 * the "still supports" half is a claim only the NEW content can make. Reusing the ingest path is
 * therefore not an optimization: without the new content's extraction there is no supported set, and
 * an empty one would retire every subject the document ever stated, including the ones its new
 * content still declares.
 *
 * ## Where the supported set comes from, and why not from the projection
 *
 * It is read off THIS run's extraction — the entities it absorbed and the relationships whose both
 * endpoints it resolved — and never off `entity_source_documents` / `relationship_source_documents`.
 * The old attributions are still OPEN at this point (the reconciliation is what closes them), so a
 * projected read would report every stale subject as supported and retire nothing. The node key is
 * the identity key the entity pass writes (`identity_key`), and the edge key is
 * `edgeSubjectKey(claim)` over the same five components the projection stores, so the supported set
 * and the reconciler's read name each subject the same way.
 *
 * ## What it deliberately does NOT do
 *
 * No evidence spans, no classification, no contradiction assessment, no audit rewrite: inside the
 * write transaction the replacement re-declares the graph rows and nothing else. What it DOES hand
 * back is the change it made — the folded name → row id map, the relationship count and the
 * identity keys it resolved — because the assessment and the classification of the affected
 * document run AFTER that transaction committed (with no transaction open across the billed calls,
 * as in a compile) and they need the very rows this declaration wrote. The two consolidation
 * passes, their row mapping and the identity resolver are the compile path's own
 * (`consolidateEntityRows`, `consolidateRelationshipRowsDetailed`, `consolidationEntities`,
 * `consolidationRelationships`, `resolveIdentityKeys`), so a replacement cannot disagree with a
 * compile about what a mention means or which predicate a row carries.
 */
import { normalizeCatalogName } from "../../core/catalog/names.js";
import { chunkAndEmbed, extractGraphFromChunks } from "../../core/extraction.js";
import type { ChunkResult, ExtractedRelationship } from "../../core/extraction-types.js";
import {
  consolidateEntityRows,
  consolidateRelationshipRowsDetailed,
} from "../../core/document-consolidation.js";
import { edgeSubjectKey } from "../../core/document-reconciliation.js";
import type { SupportedSubjects } from "../../core/document-reconciliation.js";
import type { ExtractionOutcome } from "../../core/graph-extraction.js";
import { forceColumnsOf } from "../../core/relationship-edge-slot.js";
import type { Database } from "../../db.js";
import {
  admittedExtraction,
  consolidationEntities,
  consolidationRelationships,
  ontologyArgument,
  resolveIdentityKeys,
} from "./compile-chunks.js";
import { loadKnownIdentities } from "./request.js";

/** What the provider stage produced for the replacement bytes. */
export interface ReplacementExtraction {
  /** The chunk rows the new bytes produced, embedding included, in `chunk_index` order. */
  readonly chunks: readonly ChunkResult[];
  /** What the new content declares, every row carrying its ontology class. */
  readonly extraction: ExtractionOutcome;
}

/** What the provider stage reads: the replacement text and the Stack whose prompt orients it. */
export interface ReplacementSource {
  readonly stackId: string;
  readonly documentId: string;
  /** The document's stored filename, carried on the chunk header's `document:` line. */
  readonly filename: string;
  readonly text: string;
  readonly stackName: string;
  /** The Stack's stored `ontology` column, or `null`; resolved to the default by the extractor. */
  readonly ontology: unknown;
}

/**
 * The provider stage: chunk, embed and extract the replacement bytes with NO transaction open (S44).
 *
 * @param source - The replacement text and the Stack it belongs to.
 * @returns The produced chunks and the admitted extraction.
 */
export async function extractReplacement(
  source: ReplacementSource,
): Promise<ReplacementExtraction> {
  const chunks = await chunkAndEmbed(source.text, source.stackId, source.documentId, {
    title: source.filename,
  });
  const extracted = await extractGraphFromChunks(
    chunks,
    source.stackName,
    ontologyArgument(source.ontology),
    { contract: "open" },
  );
  return { chunks, extraction: admittedExtraction(extracted, "open") };
}

/** The edge stream key of one extracted relationship, or `undefined` when an endpoint has no key. */
function claimKeyOf(
  relationship: ExtractedRelationship,
  identityKeys: ReadonlyMap<string, string>,
): string | undefined {
  const from = identityKeys.get(normalizeCatalogName(relationship.fromEntityName));
  const to = identityKeys.get(normalizeCatalogName(relationship.toEntityName));
  if (from === undefined || to === undefined) return undefined;
  const force = forceColumnsOf(relationship.polarity, relationship.modality);
  return edgeSubjectKey({
    from,
    to,
    type: relationship.type,
    polarity: force.polarity,
    modality: force.modality,
  });
}

/**
 * The subjects THIS extraction states, keyed the two ways the reconciler reads them.
 *
 * @param extraction - What the new content declared.
 * @param identityKeys - The resolved mention → identity key map the entity pass wrote with.
 * @returns The supported node keys and edge keys.
 */
function supportedSubjects(
  extraction: ExtractionOutcome,
  identityKeys: ReadonlyMap<string, string>,
): SupportedSubjects {
  const nodes = new Set(identityKeys.values());
  const edges = new Set<string>();
  for (const relationship of extraction.relationships) {
    const key = claimKeyOf(relationship, identityKeys);
    if (key !== undefined) edges.add(key);
  }
  return { nodes, edges };
}

/**
 * What the declaration wrote, for the reconciliation that follows and the assessment after the
 * commit.
 *
 * `supported` is the reconciler's input (what the new content still states); the other three are
 * the change set's own report — the same three facts a compile hands its assessment and its
 * classifier — so the post-commit step reads the rows this transaction wrote instead of asking a
 * second query which rows exist now.
 */
export interface ReplacementDeclaration {
  /** The subjects the new content states, keyed the two ways the reconciler reads them. */
  readonly supported: SupportedSubjects;
  /** Folded entity name → entity row id, for every entity this declaration touched. */
  readonly entityIds: ReadonlyMap<string, string>;
  /** How many relationship rows this declaration wrote. */
  readonly writtenRelationships: number;
  /** Folded entity name → identity key, the map the candidate refs and spans were built with. */
  readonly identityKeys: ReadonlyMap<string, string>;
}

/**
 * Declares the new content's subjects for this document and answers what it supports (S3, S4).
 *
 * Writes only through the consolidation passes, which state their facts as events and project once;
 * nothing here touches `ontology_*`, and `graph_events` stays append-only.
 *
 * @param tx - The replacement's write transaction.
 * @param stackId - Stack the document and its subjects belong to.
 * @param documentId - The document whose source was replaced.
 * @param extraction - What the new content declares.
 * @returns What the new content supports, and the change the declaration made.
 */
export async function declareReplacement(
  tx: Database,
  stackId: string,
  documentId: string,
  extraction: ExtractionOutcome,
): Promise<ReplacementDeclaration> {
  const identityKeys = resolveIdentityKeys(extraction, await loadKnownIdentities(tx, stackId));
  const entityIds = await consolidateEntityRows(
    tx,
    stackId,
    documentId,
    consolidationEntities(extraction, identityKeys),
  );
  const outcome = await consolidateRelationshipRowsDetailed(
    tx,
    stackId,
    consolidationRelationships(extraction),
    entityIds,
  );
  return {
    supported: supportedSubjects(extraction, identityKeys),
    entityIds,
    writtenRelationships: outcome.written,
    identityKeys,
  };
}
