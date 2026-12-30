/**
 * @file packages/llmwiki-kg/ts/src/core/graph-extraction.ts
 * @description Graph extraction: chunk batch → triplets → entities and edges.
 *
 * ## Three outcomes per chunk, three different answers
 *
 * A chunk yields no triplets for three reasons that an operator must be able to
 * tell apart, because the remedy differs for each:
 *
 * - the provider FAILED after every retry, reported in `failedChunks`;
 * - the provider answered, but with no usable envelope at all, reported in
 *   `mangledChunks`;
 * - the model legitimately found nothing, reported by neither counter.
 *
 * One bad chunk yields no triplets *for that chunk* and extraction continues,
 * mirroring the oracle's `except (ValueError, TypeError, AttributeError)` around
 * its structured predict. One bad chunk must not fail a document, and that
 * tolerance is what lets a forty-chunk document survive one odd response.
 *
 * But when EVERY chunk failed there is no partial result left to protect: either
 * the provider is down or the credential is wrong. Returning an empty result
 * there is how the `kg` dimension committed a document with an empty graph while
 * reporting success -- indistinguishable from a corpus with nothing to extract.
 * So all-failed raises, while a mangled response is only ever counted: a
 * mangled envelope is a degraded answer, not an outage, so even an all-mangled
 * run returns a result instead of throwing.
 *
 * ## A fourth number that is not a fourth outcome
 *
 * `schemaViolations` rides alongside those three without changing any of them. On
 * a provider that treats the tool schema's `enum` as a hint -- everything except
 * strict-capable OpenAI -- an invented type arrives untouched and is then
 * rejected for being undeclared, which reads exactly like the model choosing a
 * type the Stack does not use. Counting those `type` values (see
 * `llm/schema-validation.ts`) separates "the model drifted" from "this gateway
 * ignores `strict`", a distinction whose remedy is configuration, not a prompt.
 * Nothing is filtered by it: the triplet still travels `rejectTriplet`.
 */

import type {
  ChunkExtractionCacheSettings,
  ChunkExtractionRunReport,
} from "./chunk-extraction-cache.js";
import {
  chunkOutputWithCache,
  type ChunkOutput,
} from "./chunk-extraction-cache-replay.js";
import { extractionModel } from "./llm/endpoints.js";
import { ProviderUnavailableError } from "./llm/retry.js";
import type { TripletBudgetOptions, TripletTruncation } from "./graph-prompt.js";
import type { Triplet } from "./graph-parse.js";
import type {
  ClassifiedEndpoint,
  Ontology,
  OntologyClassification,
  RejectedTriplet,
} from "./ontology.js";
import type { CatalogMismatch, OpenRejection } from "./open-admission.js";
import {
  EXTRACTED_CONFIDENCE,
  EXTRACTION_PIPELINE,
  type ChunkResult,
  type ExtractedEntity,
  type ExtractedRelationship,
  type ExtractionResult,
} from "./extraction-types.js";

/** The result for a document that produced no chunks. */
function emptyResult(): ExtractionOutcome {
  return {
    entities: [],
    relationships: [],
    // The model this run ASKED, which is the one an injected chat backend
    // supplies: a result that reported the configured default would be the same
    // false provenance the consolidation writes were caught recording.
    model: extractionModel(),
    pipeline: EXTRACTION_PIPELINE,
  };
}

/**
 * Which admission contract the extractor asks the model with.
 *
 * - `strict`  the legacy contract: the caller's declaration is enforced, so a
 *   triplet outside it is classified `rejected` and reported. The extractor does NOT
 *   drop it: the row travels carrying its class, and removing it is the caller's
 *   decision, taken at the admission seam (`admittedExtraction`). This is the DEFAULT,
 *   because it is the oracle-parity behaviour every existing caller and suite depends
 *   on.
 * - `open`    the open contract: the declaration is orientation, so a candidate
 *   the catalog does not name is ADMITTED with the type and predicate the model
 *   proposed. The ingest pipeline selects this one explicitly.
 * - `persist` the enforcing contract that KEEPS what it refuses: the declaration is
 *   enforced exactly as `strict` enforces it, and the triplet is then stored with its
 *   class, its reason and the refused type instead of being dropped, so BOTH classes
 *   reach the graph. This is what the wiki `kg` dimension already does with no contract
 *   named, and the reason the value exists: the same document through both entry points
 *   must produce the same classes.
 *
 * The three sit on ONE axis — what happens to a triplet the ontology turns away. `open`
 * takes no verdict, `strict` takes it and refuses the triplet, `persist` takes it and
 * keeps it. So `persist` needs no third code path: it falls through the open-only guard
 * in {@link chunkTriplets} and runs the enforcing path, deliberately.
 *
 * The default stays `strict` on purpose. A function whose default silently changed
 * would move the behaviour of every caller nobody audited, and a default the
 * production path does not use is a trap in the other direction — so the pipeline
 * names `open` at its call site, which is where the choice belongs.
 */
export type ExtractionContract = "strict" | "open" | "persist";

/** Everything only an open run can report about what it answered. */
export interface OpenExtractionReport {
  /** Proposals the catalog does not name, KEPT with the model's own wording (S7). */
  readonly outsideCatalog?: readonly CatalogMismatch[];
  /** Triplets refused because they were not facts at all, never for the catalog. */
  readonly structuralRejections?: readonly OpenRejection[];
  /** Per-chunk caps that dropped something, so a bounded answer reads as bounded (S9). */
  readonly truncations?: readonly TripletTruncation[];
}

/** What {@link extractGraphFromChunks} returns: the oracle's result plus an open run's report. */
export interface ExtractionOutcome
  extends Omit<ExtractionResult, "entities" | "relationships">,
    OpenExtractionReport {
  readonly entities: ClassifiedEntity[];
  readonly relationships: ClassifiedRelationship[];
  /** Present only when a chunk cache was injected: how many chunks were reused or extracted. */
  readonly cache?: ChunkExtractionRunReport;
}

/**
 * An extracted node plus the ontology class its row must carry.
 *
 * Every entity this module produces carries one, including the ones nothing is wrong
 * with. That is deliberate and not ceremony: the column is `not null default
 * 'accepted'`, so a node whose class was never decided would be stored as accepted by
 * omission — the shape a reader could not tell from a real admission.
 */
export interface ClassifiedEntity extends ExtractedEntity, OntologyClassification {}

/** An extracted edge plus the ontology class its row must carry. */
export interface ClassifiedRelationship
  extends ExtractedRelationship,
    OntologyClassification {}

/** How one extraction run is asked: which contract, and how much one chunk may cost. */
export interface ExtractionOptions extends TripletBudgetOptions {
  /**
   * The admission contract — `strict`, `open` or `persist`; defaults to `strict`, the
   * oracle-parity behaviour.
   */
  readonly contract?: ExtractionContract;
  /**
   * Opt-in L2 chunk extraction cache. Absent keeps today's path untouched: no cache reads,
   * no cache writes and no `cache` report on the result.
   */
  readonly chunkCache?: ChunkExtractionCacheSettings;
}

/**
 * The row-level class of one endpoint, named the way the three columns are.
 *
 * The single place an endpoint's verdict becomes a row's verdict, so the two tables
 * cannot be fed by two different conventions: `rejected` always carries its reason and
 * the refused type, because a rejected row without a reason is refused by the
 * `ontology_rejection_reason_requires_rejected` CHECK and a refused type left off the
 * row would reduce the reason to a boolean.
 *
 * @param endpoint - One endpoint with the class the ontology gave it.
 * @returns The class to store, ready to spread onto the row.
 */
function classificationOf(endpoint: ClassifiedEndpoint): OntologyClassification {
  return endpoint.verdict === "accepted"
    ? { ontologyVerdict: "accepted" }
    : {
        ontologyVerdict: "rejected",
        ontologyRejectionReason: endpoint.reason,
        ontologyOffendingType: endpoint.type,
      };
}

/**
 * Folds one endpoint into the entity map, with the class its row must carry.
 *
 * Both endpoints of a triplet become entities; the oracle does the same, which is why
 * `entities_extracted` counts nodes, not triplet subjects. A rejected triplet's
 * endpoints arrive here too, and they are the reason the class is a required argument:
 * an endpoint whose class was never decided would reach the column's own default and be
 * stored as accepted, which is exactly the mistake a reader could not detect.
 *
 * ## A name the ontology admitted is not downgraded
 *
 * One name can be mentioned many times in a document, and only some of those mentions
 * may be at fault. An admitted mention therefore WINS: it supplies the declared type and
 * repairs a rejected row, while a rejected mention never overwrites an accepted one.
 * The reason is deleted with the verdict, not left beside it — the equivalence CHECK
 * refuses a reason on an accepted row.
 */
function absorbEndpoint(
  entityMap: Map<string, ClassifiedEntity>,
  endpoint: ClassifiedEndpoint,
  chunkIndex: number,
): void {
  const key = endpoint.name.trim().toLowerCase();
  const existing = entityMap.get(key);
  if (existing === undefined) {
    entityMap.set(key, {
      name: endpoint.name,
      type: endpoint.type,
      description: "",
      confidence: EXTRACTED_CONFIDENCE,
      sourceChunkIndices: [chunkIndex],
      ...classificationOf(endpoint),
    });
    return;
  }
  if (EXTRACTED_CONFIDENCE > existing.confidence) {
    existing.description = "";
    existing.confidence = EXTRACTED_CONFIDENCE;
    existing.type = endpoint.type;
  }
  if (existing.ontologyVerdict === "rejected" && endpoint.verdict === "accepted") {
    existing.type = endpoint.type;
    existing.ontologyVerdict = "accepted";
    delete existing.ontologyRejectionReason;
    delete existing.ontologyOffendingType;
  }
  existing.sourceChunkIndices.push(chunkIndex);
}

/** Folds both endpoints of an admitted triplet into the entity map. */
function absorbEndpoints(
  entityMap: Map<string, ClassifiedEntity>,
  triplet: Triplet,
  chunkIndex: number,
): void {
  absorbEndpoint(
    entityMap,
    { name: triplet.subjectName, type: triplet.subjectType, verdict: "accepted" },
    chunkIndex,
  );
  absorbEndpoint(
    entityMap,
    { name: triplet.objectName, type: triplet.objectType, verdict: "accepted" },
    chunkIndex,
  );
}

/** One triplet as an extracted relationship, carrying its class. */
function tripletRelationship(
  triplet: Triplet,
  chunkIndex: number,
  classification: OntologyClassification,
): ClassifiedRelationship {
  return {
    fromEntityName: triplet.subjectName,
    toEntityName: triplet.objectName,
    // Consolidation lowercases this again; keeping the uppercase form here
    // matches the Python value that reaches it.
    type: triplet.relationType,
    // The verb the model read, byte for byte after a trim. It travels beside the
    // folded label so the stored `predicate` keeps its original wording (S2, S31)
    // while identity, dedup and the `type` projection keep using the fold.
    predicate: triplet.rawRelationType,
    // The force the model stated, carried verbatim: absent stays absent, because a triplet whose
    // document said nothing about how the relation holds must not be stored as an affirmation
    // (S4, S10). The value was already validated by the parser against the closed vocabularies.
    ...(triplet.polarity === undefined || triplet.modality === undefined
      ? {}
      : { polarity: triplet.polarity, modality: triplet.modality }),
    description: "",
    confidence: EXTRACTED_CONFIDENCE,
    sourceChunkIndices: [chunkIndex],
    ...classification,
  };
}

/** The dedupe key: endpoints, type and FORCE, case-insensitively, NUL-separated. */
function relationshipKey(relationship: ExtractedRelationship): string {
  // Keyed on the FOLDED label, deliberately: two spellings of one verb are one
  // relationship, and the merged entry keeps the first spelling's raw predicate.
  // The class is NOT part of the key: the uniqueness rules admit one row per identity, so the two
  // classes of a collision cannot both persist.
  //
  // The FORCE IS part of the key, and that is the same fact seen from the other side: two
  // assertions that differ only in force are two assertions ("requires X" and "does not require
  // X"), the schema admits both rows, and folding them here would silently pick one — the collapse
  // `db/migration_relationship_polarity.sql` removes at the database.
  return [
    relationship.fromEntityName.toLowerCase(),
    relationship.type.toLowerCase(),
    relationship.toEntityName.toLowerCase(),
    relationship.polarity ?? "",
    relationship.modality ?? "",
  ].join("\u0000");
}

/**
 * Merges duplicate relationships, keeping the highest confidence per key.
 *
 * ## ACCEPTED WINS: a collision is resolved, never decided by fold order
 *
 * `unique_edge_per_stack (stack_id, from_entity_id, to_entity_id, type)` — the constraint
 * the migration KEPT rather than replaced — admits ONE row per identity, so an accepted
 * triplet and a rejected one naming the same subject, relation and object cannot both
 * persist. Which class survives must therefore be a rule:
 *
 * 1. **An acceptance beats a rejection in either direction.** `absorbEndpoint` already
 *    repairs a node the same way; here the edge's reason and refused type are DELETED
 *    with the verdict, because `ontology_rejection_reason_requires_rejected` refuses a
 *    reason on an accepted row, so clearing the class without clearing the prose would
 *    be an update the CHECK rejects.
 * 2. **A collision between two rejections keeps the FIRST one.** `merged` is fed in
 *    extraction order and a kept rejection is never rewritten below, so the survivor is
 *    the first refusal the document produced — never whichever record a `Map` happened
 *    to yield, which a `for…of` over the merged entries would have made unstable.
 *
 * Fold order alone would give the right answer only by luck: this module folds a chunk's
 * admitted triplets before its refusals, so "accepted then rejected" survives and
 * "rejected then accepted" silently stores the refusal. That asymmetry is what this
 * function removes.
 */
function mergeRelationships(
  relationships: readonly ClassifiedRelationship[],
): Map<string, ClassifiedRelationship> {
  const merged = new Map<string, ClassifiedRelationship>();
  for (const relationship of relationships) {
    const key = relationshipKey(relationship);
    const existing = merged.get(key);
    if (existing === undefined) {
      merged.set(key, relationship);
      continue;
    }
    if (relationship.confidence > existing.confidence) {
      existing.description = relationship.description;
      existing.confidence = relationship.confidence;
    }
    if (relationship.ontologyVerdict === "accepted" && existing.ontologyVerdict === "rejected") {
      existing.ontologyVerdict = "accepted";
      delete existing.ontologyRejectionReason;
      delete existing.ontologyOffendingType;
    }
    existing.sourceChunkIndices.push(...relationship.sourceChunkIndices);
  }
  return merged;
}

/**
 * Everything one extraction run accumulates across its chunks.
 *
 * Grouped rather than kept as five locals so the per-chunk fold can be its own
 * function: the fold is what a reader has to understand — it is where one
 * chunk's answer becomes entities, edges, and counters — and naming it is what
 * keeps `extractGraphFromChunks` a readable end-to-end sequence.
 */
interface ExtractionTally {
  readonly entities: Map<string, ClassifiedEntity>;
  readonly relationships: ClassifiedRelationship[];
  readonly rejected: RejectedTriplet[];
  readonly failures: unknown[];
  /** Chunks that answered with no usable envelope, however many they were. */
  mangledChunks: number;
  /** Type positions the model put outside the schema's `enum`s, on any chunk. */
  schemaViolations: number;
  /** Open runs only: proposals kept although the catalog does not name them. */
  outsideCatalog: CatalogMismatch[];
  /** Open runs only: triplets refused for being structurally incomplete. */
  structuralRejections: OpenRejection[];
  /** Open runs only: every per-chunk cap that dropped something. */
  truncations: TripletTruncation[];
}

/** The tally every run starts from: nothing counted, nothing merged. */
function emptyTally(): ExtractionTally {
  return {
    entities: new Map(),
    relationships: [],
    rejected: [],
    failures: [],
    mangledChunks: 0,
    schemaViolations: 0,
    outsideCatalog: [],
    structuralRejections: [],
    truncations: [],
  };
}

/**
 * Folds one chunk's output into the running tally.
 *
 * Order matters three times here: triplet endpoints are absorbed before standalone
 * entities, so the type a relationship already constrains wins the dedupe; the open
 * contract's rescued endpoints follow the entities they came beside, as they always
 * did; and a rejected triplet is folded LAST, so when the same name or the same edge
 * identity is both admitted and refused within one chunk, the admitted record reaches
 * the merge first.
 *
 * @param tally - The run so far; mutated in place.
 * @param batch - What one chunk contributed.
 * @param chunkIndex - The chunk's index, recorded on every row it produces.
 */
function foldBatch(tally: ExtractionTally, batch: ChunkOutput, chunkIndex: number): void {
  if (batch.failure !== undefined) tally.failures.push(batch.failure);
  // Counted separately from a failure on purpose: the provider answered, so the
  // remedy is the prompt or the parser, not the endpoint.
  if (batch.shapeMangled) tally.mangledChunks += 1;
  tally.schemaViolations += batch.schemaViolations;
  if (batch.open !== undefined) {
    tally.outsideCatalog.push(...batch.open.outsideCatalog);
    tally.structuralRejections.push(...batch.open.rejections);
    if (batch.open.truncation !== undefined) tally.truncations.push(batch.open.truncation);
  }
  tally.rejected.push(...batch.rejected);
  for (const triplet of batch.triplets) {
    absorbEndpoints(tally.entities, triplet, chunkIndex);
    tally.relationships.push(
      tripletRelationship(triplet, chunkIndex, { ontologyVerdict: "accepted" }),
    );
  }
  // A standalone entity is absorbed by name, so a node the model reported in
  // both shapes stays one row. The triplet endpoints were absorbed first and
  // `absorbEndpoint` only rewrites a type when confidence strictly increases,
  // which it never does here — so the triplet's type wins, and it is the one a
  // relationship already constrains.
  for (const entity of batch.standalone) {
    absorbEndpoint(
      tally.entities,
      { name: entity.name, type: entity.type, verdict: "accepted" },
      chunkIndex,
    );
  }
  // A triplet the ontology refused used to stop at this line: the count grew and the
  // rows never existed. Under two classes it is written like any other — both endpoints
  // with their own classes, and the EDGE with the verdict and the specific reason — and
  // it is folded LAST so an admitted mention of the same name or identity is seen first.
  for (const detail of batch.rejectedDetails) {
    for (const endpoint of detail.endpoints) {
      absorbEndpoint(tally.entities, endpoint, chunkIndex);
    }
    tally.relationships.push(
      tripletRelationship(detail.triplet, chunkIndex, {
        ontologyVerdict: "rejected",
        ontologyRejectionReason: detail.rejection.reason,
        ontologyOffendingType: detail.rejection.offendingType,
      }),
    );
  }
}

/** Folds every chunk through the cache-aware output stage and counts reuse versus extraction. */
async function foldChunkOutputs(
  chunks: readonly ChunkResult[],
  stackName: string,
  ontology: Ontology | undefined,
  options: ExtractionOptions,
  tally: ExtractionTally,
): Promise<ChunkExtractionRunReport | undefined> {
  const report = options.chunkCache === undefined
    ? undefined
    : { extractedChunks: 0, reusedChunks: 0 };
  for (const chunk of chunks) {
    const { output, reused } = await chunkOutputWithCache(chunk, stackName, ontology, options);
    if (report !== undefined) {
      if (reused) report.reusedChunks += 1;
      else report.extractedChunks += 1;
    }
    foldBatch(tally, output, chunk.chunkIndex);
  }
  return report;
}

export async function extractGraphFromChunks(
  chunks: readonly ChunkResult[],
  stackName: string,
  ontology?: Ontology,
  options: ExtractionOptions = {},
): Promise<ExtractionOutcome> {
  if (chunks.length === 0) {
    return emptyResult();
  }

  const tally = emptyTally();
  const report = await foldChunkOutputs(chunks, stackName, ontology, options, tally);

  // EVERY chunk failed: there is no partial result to protect, so this is an
  // outage rather than a thin extraction. Throwing here is what makes the kg
  // dimension's `prepare` fail, which is what stops the coordinator committing a
  // document whose graph is empty. Every failure travels with the error, so the
  // operator sees the endpoint and status rather than only a count.
  if (tally.failures.length === chunks.length) {
    throw new ProviderUnavailableError(
      `extraction failed for all ${chunks.length} chunk(s)`,
      tally.failures,
    );
  }

  return {
    entities: [...tally.entities.values()],
    relationships: [...mergeRelationships(tally.relationships).values()],
    model: extractionModel(),
    pipeline: EXTRACTION_PIPELINE,
    // Reported only when an ontology was enforced, so a default run keeps the
    // oracle's result shape instead of carrying a permanently empty array.
    ...(ontology === undefined ? {} : { rejected: tally.rejected }),
    // Absent when nothing failed, so the healthy path keeps the oracle's shape.
    ...(tally.failures.length === 0 ? {} : { failedChunks: tally.failures.length }),
    // Absent when every chunk's envelope was readable, for the same reason.
    ...(tally.mangledChunks === 0 ? {} : { mangledChunks: tally.mangledChunks }),
    // Absent when the model never left the declared schema -- which is every
    // strict-provider run, so that path's result shape does not move either.
    ...(tally.schemaViolations === 0 ? {} : { schemaViolations: tally.schemaViolations }),
    // Absent when the catalog named every proposal, so a run that stayed inside
    // its vocabulary keeps the strict path's exact shape. Present only on an open
    // run that kept something the catalog does not name (S7).
    ...(tally.outsideCatalog.length === 0 ? {} : { outsideCatalog: tally.outsideCatalog }),
    // Absent when nothing was refused for structure -- the common case, and the
    // only refusal an open run makes.
    ...(tally.structuralRejections.length === 0
      ? {}
      : { structuralRejections: tally.structuralRejections }),
    // Absent when no per-chunk cap dropped anything (S9).
    ...(tally.truncations.length === 0 ? {} : { truncations: tally.truncations }),
    // Present only when the route opted into the L2 cache.
    ...(report === undefined ? {} : { cache: report }),
  };
}