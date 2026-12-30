/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts
 * @description The compile seam: everything that turns a document's CHUNKS into
 * graph rows, extraction included, with the chunks handed in as an argument.
 *
 * ## Why this module exists
 *
 * The KG pipeline is split the way the wiki already is: an ingest STORES a document's
 * chunks, and a compile READS those chunks and runs the LLM pipeline over them.
 * {@link compileChunks} is the seam that makes that split a move rather than a rewrite,
 * because it does not produce its own chunks: the compile route hands it the rows read
 * back out of `document_chunks` (`document_id, stack_id, chunk_index, content`).
 *
 * Phase one (`pipeline.ts`) does not call it at all. Its only work is chunking,
 * embedding and writing `document_chunks`, which it does through {@link persistChunks}
 * — the same upsert, over the same columns, against the same conflict target as before.
 *
 * ## What this module may read from a chunk
 *
 * Only what a stored `document_chunks` row carries: {@link CompileChunk} is
 * `document_id`, `stack_id`, `chunk_index` and `content`, and that is the type the
 * request takes. Extraction reads `content` and `chunkIndex` and nothing else
 * (`core/graph-extraction.ts`), and evidence is located in `chunk.content` with
 * offsets into that string (`candidates.ts`).
 *
 * The fields a chunk carries only because it came from memory — `embedding`,
 * `tokenCount`, `contentHash`, `chunkerStrategy` — are written by exactly one place
 * here: {@link persistChunks}, which phase one calls with the rows `chunkAndEmbed` just
 * produced. This seam never writes a chunk row: the chunks it is handed were READ BACK
 * from `document_chunks` and hold no embedding, token count or hash, so rewriting those
 * columns with placeholders would corrupt stored rows. Persisting chunks lives in this
 * module only because phase one's write is the same upsert, against the same columns and
 * the same conflict target.
 *
 * ## The stages that live here, and who owns the transactions around them
 *
 * This module supplies the BODIES. {@link lintCompile} (`core/lint/compile-lint.ts`) owns the phase
 * order and every transaction boundary, so the compile calls ONE lint entry point and the linter
 * decides when a transaction is open — that is what makes the model "the compile triggers the
 * linter, and the linter triggers its gate and its engine" true rather than merely renamed. What
 * each phase does is unchanged:
 *
 * 1. provider stage — extraction (`extractGraphFromChunks`) and the optional description
 *    synthesis. NO transaction is open, so no connection is held across an external call (S44).
 *    It runs FIRST, because the gate below has to judge what it produced.
 * 2. VERDICT and WRITE, in ONE transaction — `prepareIngest` writes the graph (identity
 *    resolution, the evidence spans, the `pending` candidate rows) and the linter evaluates the
 *    Stack's DETERMINISTIC lint verdict on that same transaction, over the rows just written, then
 *    COMMITS. One transaction is the point: a second one is a different snapshot, and under READ
 *    COMMITTED it cannot see this one's uncommitted rows, so a lint on its own connection would
 *    report a clean Stack over rows that are about to land. A `review` verdict throws out of the
 *    callback, which rolls the whole write back, and the callers above translate that one refusal
 *    into their status. Because the decision sits INSIDE this transaction and the phases below are
 *    outside it, a refusal cannot reach a classifier or a vendor either.
 * 3. ASSESSMENT, with NO transaction open — the semantic contradiction engine judges the change set
 *    this compile just COMMITTED (see the section below).
 * 4. decision stage — the support questions and then the classification questions, with nothing
 *    open.
 * 5. WRITE — the classification persistence, the contradiction findings the assessment reported,
 *    and whatever the caller's `commitWith` step adds, committed in ONE transaction. It runs in the
 *    SAME transaction on purpose: a caller that writes its own audit blob there keeps it atomic
 *    with the decisions that describe it, which is the shape the compile route has.
 *
 * What the gate decided — and, when it could not decide at all, why — travels back on
 * {@link CompiledChunks.verdict}, because a proceed that was never evaluated must not look like
 * one that was.
 *
 * ## The semantic contradiction engine judges the COMMITTED diff, with NO transaction open
 *
 * The engine bills one HTTP request per candidate pair, so it may not run inside a transaction
 * (S44); and it cannot run BEFORE the write either, because the entity row ids its change set names
 * are minted by the candidate write (`gen_random_uuid()` defaults on the entity rows). Hence two
 * transactions with the assessment between them, and the order is the whole design:
 *
 *   tx1  writes the graph and evaluates the DETERMINISTIC verdict, then COMMITS ({@link lintCompile}
 *        opens it around this module's `write` and `refuse` bodies).
 *   run  reads the neighbourhood — the incident edges AND the entity rows the change set names — in
 *        ONE short transaction and closes it; the billed calls happen on the committed change set
 *        with no transaction held (`assessCommittedContradictions`,
 *        `core/lint/semantic-contradiction.ts`). The nodes are a READ of the rows the diff names,
 *        never an inference from `prepared.entityIds`, which is a folded name→id map with no class
 *        in it — a node without a class cannot be paired with another node or with its own class.
 *   tx2  persists the classification and the findings the assessment reported, then COMMITS
 *        ({@link lintCompile} opens it around this module's `persist` body).
 *
 * The consequence is stated rather than softened: a contradiction NO LONGER refuses an ingest. The
 * document lands and a HIGH finding is reported afterwards. `kg.relationship-cycle` is `MEDIUM` and
 * `kg.semantic-contradiction` is the only rule that declares `HIGH`, so the deterministic verdict
 * carries no contradiction and an enabled deployment has no KG lint finding left that can answer
 * `409`. What replaced the refusal is a persisted finding
 * (`core/lint/contradiction-store.ts`) a human or an agent resolves after the fact.
 *
 * Persistence is not decoration. `lintKgStack` takes `[Database, string]` and that arity is pinned
 * by a type test, so no later lint pass can reach the engine and recompute a contradiction; without
 * the row the finding would live in one response body and be unreachable afterwards. The row also
 * carries the `ev1:` fingerprint of the change set it was judged against
 * (`core/lint/contradiction-evidence.ts`), because the `kgf:` id hashes only the finding's own
 * fields and would otherwise outlive the contradiction it names.
 *
 * An unconfigured deployment opens no transaction for the assessment at all: the rule answers
 * `not-assessed`/`engine-unconfigured` before it touches the neighbourhood port, so nothing is
 * queried and nothing is billed (S4). A deployment that configured the engine but whose assessment
 * fails reports `not-assessed` with a reason and writes NO finding — a failed assessment must never
 * present as zero findings.
 */

import { sql } from "drizzle-orm";

import { LlmError } from "../../core/llm/errors.js";
import { EMBEDDING_COLUMN_DIMENSIONS } from "../../schema.js";

import {
  extractGraphFromChunks,
  synthesizeEntityDescriptions,
} from "../../core/extraction.js";
import { canonicalEntityName } from "../../core/catalog/canonical-entity.js";
import { normalizeCatalogName } from "../../core/catalog/names.js";
import { graphChangeFromCompile } from "../../core/contradiction/changeset.js";
import { lintCompile } from "../../core/lint/compile-lint.js";
import { contradictionRuntime } from "../../core/lint/contradiction-runtime.js";
import type { ContradictionRuntime } from "../../core/lint/contradiction-runtime.js";
import type { PersistedContradictionFindings } from "../../core/lint/contradiction-store.js";
import type {
  CommittedAssessmentDeps,
  ContradictionAssessedFindings,
  ContradictionNotAssessed,
} from "../../core/lint/semantic-contradiction.js";
import type { StackCatalogResolution } from "../../core/catalog/stack-catalog.js";
import type { TypeCatalog } from "../../core/catalog/types.js";
import {
  buildExtractionAudit,
  buildOntologyAudit,
  buildOpenAudit,
  writeVerdictDisagreements,
} from "./audit.js";
import type { ClassificationAudit, ExtractionAudit, OntologyAudit, OpenAudit } from "./audit.js";
import { buildCandidateSpans, originalPredicate, relationRef } from "./candidates.js";
import type { CandidateSpan } from "./candidates.js";
import { appendClassificationLog } from "./classification-log.js";
import type { ClassificationLogEntry } from "./classification-log.js";
import { CLASSIFIER_VERSION } from "./classify-stage.js";
import type { ClassificationRuntime } from "./classify-stage.js";
import { classifyStage, commitStage } from "./compile-stages.js";
import type { ClassificationStage, CommitOutcome } from "./compile-stages.js";
import { withheldCompileRefusal } from "./compile-block-refusal.js";
import { refuseUnlessClear } from "./verdict-gate.js";
import type { FindingReader, VerdictOutcome } from "./verdict-gate.js";
import type { ChunkExtractionCacheSettings, ChunkExtractionRunReport } from "../../core/chunk-extraction-cache.js";
import { contradictionOutcomeFor, extractionOptionsFor, isCleanForLedger, shouldSynthesizeWithUnchanged, skippedAssessmentForUnchanged, type ContradictionSkipped } from "../../core/chunk-extraction-cache-compile.js";
import type { ChunkResult, ExtractionResult } from "../../core/extraction-types.js";
import type { ExtractionContract, ExtractionOutcome } from "../../core/graph-extraction.js";
import { deriveIdentityKey } from "../../core/identity/key.js";
import { resolveIdentities } from "../../core/identity/resolve.js";
import type { KnownIdentity } from "../../core/identity/types.js";
import {
  resolveOntologyContract,
  resolveStackOntology,
} from "./ontology-contract.js";
import {
  consolidateEntityRows,
  consolidateRelationshipRowsDetailed,
} from "../../core/document-consolidation.js";
import type {
  ConsolidationEntity,
  ConsolidationRelationship,
  RelationCollision,
  RelationshipWriteOutcome,
} from "../../core/document-consolidation.js";
import type { Database } from "../../db.js";
import { loadKnownIdentities, toVectorLiteral } from "./request.js";
import type { DocumentRow, IngestParams } from "./request.js";

/**
 * Re-exported so the callers of the old seam keep importing it from this module.
 * The resolver itself lives in `ontology-contract.ts`, beside the contract it feeds.
 */
export { ontologyArgument } from "./ontology-contract.js";

/**
 * Presents stored chunks as the `ChunkResult` shape the core extractor declares.
 *
 * The core functions take `ChunkResult` because ingest is their original caller and
 * really holds every column, but they READ only `content` and `chunkIndex`
 * (`core/graph-extraction.ts`, `core/description-synthesis.ts`, and the evidence
 * locator in `candidates.ts`). A compile holds exactly those two columns, so the type
 * is widened here — once, in one place — instead of fabricating an embedding, a token
 * count or a hash to satisfy a signature.
 *
 * The invariant this narrowing rests on: nothing downstream may read a column a stored
 * chunk does not have. If the core ever starts reading one, it has to narrow its own
 * parameter type first, which is exactly the check this cast defers to.
 *
 * @param chunks - The document's chunks, in order.
 * @returns The same chunks, typed for the core extractor.
 */
function extractionChunks(chunks: readonly CompileChunk[]): readonly ChunkResult[] {
  return chunks as readonly ChunkResult[];
}

/**
 * Runs one unit of work inside one short transaction.
 *
 * Injected instead of a connection on purpose: the stages decide WHERE the
 * boundaries are, and the router decides how a transaction is opened. That is what
 * lets the same code run under the pool's runner (bounded transactions) and under a
 * request-scoped wrapper (one), with no second copy of the stage order.
 */
export type TransactionRunner = <T>(work: (tx: Database) => Promise<T>) => Promise<T>;

/** The state the candidate rows record, before any classifier has been asked anything. */
const PENDING_STATE = "pending";

/**
 * What the semantic assessment of one compile's committed diff produced, and what tx2 stored.
 *
 * Two arms, three observable outcomes: `assessed` with no findings (the graph was judged and
 * cleared), `assessed` with findings (they were persisted in tx2, `persisted` says how many), and
 * `not-assessed` with a reason. A failed assessment is NEVER an empty `assessed`: the failure is
 * reported as itself, no finding is invented and no row is written for it.
 *
 * `openBlocks` is the ANSWER surface, and it travels with the count for the reason this type exists:
 * a compile that persisted a grave judgement has to refuse with the handles that answer it, and a
 * caller reading only `persisted` would know a block was opened and not which one.
 */
export type ContradictionOutcome =
  | (ContradictionAssessedFindings & PersistedContradictionFindings)
  | ContradictionNotAssessed
  | ContradictionSkipped;

/**
 * The fields of a chunk one run actually reads.
 *
 * Exactly the columns a `document_chunks` row carries that this seam consumes:
 * extraction walks `content` per `chunkIndex`, and evidence is located as offsets into
 * `content`. Nothing here is an embedding, a token count or a hash, which is what lets
 * the compile phase feed stored rows without fabricating columns it never loaded.
 */
export interface CompileChunk {
  readonly documentId: string;
  readonly stackId: string;
  readonly chunkIndex: number;
  readonly content: string;
  /** The stored `document_chunks.content_hash`; optional so a hand-built fixture keeps working. */
  readonly contentHash?: string;
}

/**
 * What a run needs to know about the document it is compiling, before any provider
 * call is made.
 *
 * Deliberately WITHOUT the document body. A compile never reads the file: its input is
 * the chunks the ingest phase stored, so a body here would be a field one caller could
 * fill and the other could only fake. The three facts that do travel are the `stacks`
 * columns extraction and synthesis read (inside {@link DocumentRow}), the resolved
 * catalog the classifier is asked against, and whether the read stage truncated the
 * text — a read-stage fact ingest reports and compile never observes.
 */
export interface CompileInput {
  readonly document: DocumentRow;
  /** The Stack's resolved vocabulary: catalog, version and which column it came from. */
  readonly catalog: StackCatalogResolution;
  /** Whether the text ingest read from disk was truncated. Compile never observes it. */
  readonly truncated: boolean;
}

/** What the provider stage produced, plus the audit sections built from it. */
export interface ProcessedIngest {
  readonly chunks: readonly CompileChunk[];
  readonly extraction: ExtractionResult;
  readonly shouldSynthesize: boolean;
  readonly ontologyAudit: OntologyAudit;
  /** The declared antisymmetric relationship types of the resolved Stack ontology. */
  readonly antisymmetricRelationshipTypes: readonly string[];
  /** Absent when the extraction degraded nothing. */
  readonly extractionAudit?: ExtractionAudit;
  /** Absent when the run kept nothing outside the catalog and capped nothing. */
  readonly openAudit?: OpenAudit;
  /** Present only when the L2 chunk cache was injected: reused versus extracted chunk count. */
  readonly cache?: ChunkExtractionRunReport;
}

/** Everything the candidate write hands to the classifier, and what the audit needs. */
export interface PreparedIngest {
  readonly params: IngestParams;
  readonly processed: ProcessedIngest;
  /** One span per candidate: the evidence stage's output. */
  readonly spans: readonly CandidateSpan[];
  /** The catalog version the decisions will be made under. */
  readonly catalogVersion: string;
  /** The catalog itself, so the decision stage is asked against what the Stack declares. */
  readonly catalog: TypeCatalog;
  /** Folded entity name → entity row id, from consolidation. */
  readonly entityIds: ReadonlyMap<string, string>;
  /** How many relationship rows the candidate write attempted. */
  readonly writtenRelationships: number;
  /** The declared antisymmetric relationship types of the resolved Stack ontology. */
  readonly antisymmetricRelationshipTypes: readonly string[];
  readonly truncated: boolean;
}

/**
 * Everything one compile run is given.
 *
 * The chunks arrive as an argument — that is the whole point of the seam — and the
 * rest is the context a run needs to persist, classify and report. There is no
 * `writeChunkRows` flag: this seam compiles chunks that are ALREADY stored and never
 * writes one, because the rows it receives carry no embedding, token count or hash to
 * write. Phase one owns the chunk write ({@link persistChunks}).
 */
export interface CompileChunksRequest<TCommitted> {
  /** The document's chunks, in order, read back from `document_chunks`. */
  readonly chunks: readonly CompileChunk[];
  /** What the read stage resolved: the document row, the catalog and the truncation fact. */
  readonly input: CompileInput;
  /** The validated request, which carries the stack, the document and the options. */
  readonly params: IngestParams;
  /** How this deployment opens a short transaction. */
  readonly run: TransactionRunner;
  /**
   * How this run reads the Stack's lint findings, on the transaction the candidate write uses.
   *
   * Required, not optional: the gate is not a per-request option, and a caller that could
   * omit it would silence the enforcement by construction. The router resolves the
   * production read (`readStackFindings`) and a test may inject the findings of its own
   * fixture; the accepted-filter and the verdict refold run below the port either way.
   */
  readonly readFindings: FindingReader;
  /**
   * The contradiction engine's runtime, or absent when the deployment configured none.
   *
   * Injected so a suite can hand it a scripted double, and defaulted to the environment's own
   * answer ({@link contradictionRuntime}) so the production path needs no second wiring: an
   * unconfigured deployment resolves `undefined` and the rule answers no findings at zero cost.
   */
  readonly contradictions?: ContradictionRuntime | undefined;
  /** The decision runtime, or absent when classification is unconfigured. */
  readonly classification?: ClassificationRuntime;
  /**
   * The caller's own last step, run INSIDE the transaction that persists the
   * classification.
   *
   * It exists so a caller can keep its audit write atomic with the decisions that
   * describe it — the compile route writes its audit blob and builds its payload
   * there.
   */
  readonly commitWith: (tx: Database, prepared: PreparedIngest, classification: ClassificationAudit) => Promise<TCommitted>;
  /**
   * The caller's ledger write, run INSIDE tx2 after the decisions and findings persisted, and only
   * when the run was not withheld by a grave contradiction — so a refused, failed or withheld
   * compile never records a ledger row.
   */
  readonly recordLedger?: (tx: Database) => Promise<void>;
  /** Opt-in L2 chunk extraction cache, injected from the route layer in `mode:"changed"`. */
  readonly chunkCache?: ChunkExtractionCacheSettings;
  /**
   * Whether the L1 document ledger marks this document unchanged for its current chunk hashes and
   * version tuple (`mode:"changed"` only). Only an unchanged document skips description synthesis
   * and semantic assessment; a document with no ledger hit is assessed and synthesized as today
   * even when every chunk replays from L2.
   */
  readonly documentUnchanged?: boolean;
}

/** What one compile run produced, including whatever the caller's last step returned. */
export interface CompiledChunks<TCommitted> {
  /** The candidate write's output, which is what a response is assembled from. */
  readonly prepared: PreparedIngest;
  /** The audit section for this run, in whichever of its two shapes applies. */
  readonly classification: ClassificationAudit;
  /** What `commitWith` returned. */
  readonly committed: TCommitted;
  /**
   * What the gate decided over the graph this run wrote — or why it could not decide.
   *
   * Carried on the RESULT rather than only consumed inside the seam, because a `proceed` that was
   * never evaluated used to be indistinguishable from one that was: a Stack whose stored
   * declaration cannot be parsed is exempted from the gate on purpose, and an exemption nobody can
   * observe is a gate that silently stopped running. A caller holding this value can tell the two
   * apart without re-reading the gate's source or the database.
   */
  readonly verdict: VerdictOutcome;
  /**
   * What the semantic assessment of the committed diff produced, or why it produced nothing.
   *
   * The contradiction rule is NOT part of {@link verdict} any more: it is assessed after tx1 commits
   * and persisted in tx2, so its outcome cannot be a gate decision. A caller that reported only the
   * verdict would therefore tell a user "proceed" while a HIGH finding had just been stored.
   */
  readonly contradictions: ContradictionOutcome;
}

/**
 * Turns one document's CHUNKS into graph rows: extract, write and judge, classify, persist.
 *
 * This is the phase-two seam. It takes the chunks it processes instead of producing
 * them, so a compile needs no original document body: the compile route reads the
 * stored rows and hands them over, and nothing here ever chunks anything.
 *
 * It performs, in this order, with the transaction boundaries owned by {@link lintCompile} and
 * written down in the module header: `extractGraphFromChunks`, the optional
 * `synthesizeEntityDescriptions`, then — in ONE transaction — the candidate persistence (identity
 * resolution, evidence spans, `pending` entities and relationships with their consolidation) and
 * the Stack's DETERMINISTIC lint verdict over the rows it just wrote; then, with NO transaction
 * open, the semantic assessment of the committed change set; then classification when a runtime is
 * configured, and the classification persistence together with the contradictions the assessment
 * reported.
 *
 * @param request - The chunks, the resolved context, the request, the runner and the
 *   caller's last step.
 * @returns The prepared run, its audit section, what `commitWith` returned, what the gate decided
 *   (or why it could not), and what the semantic assessment reported (or why it reported nothing).
 * @throws {IngestBlockedByVerdict} When the DETERMINISTIC verdict over the graph this run wrote is
 *   `review`: the candidate write is rolled back with the exception, so no graph row, evidence row
 *   or classification row survives the refusal and no classifier and no vendor was ever asked. A
 *   contradiction does not raise it — it is assessed after the commit and persisted as a finding.
 */
export async function compileChunks<TCommitted>(
  request: CompileChunksRequest<TCommitted>,
): Promise<CompiledChunks<TCommitted>> {
  // @cite-anchor: compile-chunks
  const { chunks, input, params, run, classification, commitWith, readFindings } = request;
  const engine = request.contradictions ?? contradictionRuntime();
  // Provider stage: extraction, and the synthesis when it is asked for. No transaction is open
  // here, and none may be: the gate now needs what this produced, so it runs first.
  const processed = await extractAndSynthesize(params, chunks, input.document, request);
  const skipAssessment = skippedAssessmentForUnchanged(request.documentUnchanged === true);
  // ONE call into the lint layer. `core/lint/compile-lint.ts` owns the three phases below AND the
  // transaction boundaries they run in, which is what makes this seam a caller of the linter
  // instead of the thing that orchestrates it: the write and the DETERMINISTIC verdict share tx1,
  // where a `review` throws and rolls every row back; the BILLED assessment runs with NO
  // transaction open (S44 — a transaction held across a vendor call holds its locks across an HTTP
  // request) and its own short READ stays its own; the classification questions run with nothing
  // open; and the persistence runs in tx2. The BODIES below are this seam's; the boundaries are
  // not, and that is the point of the call.
  const linted = await lintCompile<PreparedIngest, ClassificationStage, CommitOutcome<TCommitted>>({
    run,
    stackId: params.stackId,
    readFindings,
    write: (tx) => prepareIngest(tx, { params, input }, processed),
    refuse: (verdict) => refuseUnlessClear(verdict, params.stackId, params.docId),
    changeOf: (prepared) => graphChangeFromCompile(prepared, params.stackId),
    assess: (prepared) => assessmentDeps(prepared, run, skipAssessment ? undefined : engine),
    between: (prepared) => classifyStage(prepared, classification),
    persist: async (tx, phases) => {
      const outcome = await commitStage(tx, phases, commitWith);
      const run: ContradictionOutcome = phases.assessment.kind === "assessed" ? { ...phases.assessment, ...outcome.stored } : phases.assessment;
      if (request.recordLedger !== undefined && isCleanForLedger(processed.extraction) &&
          withheldCompileRefusal(params.stackId, run) === undefined) {
        await request.recordLedger(tx);
      }
      return outcome;
    },
  });
  const { prepared, verdict, assessment } = linted;
  const { committed, stored } = linted.persisted;
  const contradictions = contradictionOutcomeFor(skipAssessment, assessment, stored);
  return { prepared, classification: linted.between.report, committed, verdict, contradictions };
}

/**
 * What the committed assessment needs from this seam: the runner, the engine's runtime when the
 * deployment configured one, and the Stack's own catalog as the node rules' ontology side.
 *
 * The catalog reaches the node pass AS-IS: `TypeCatalog` satisfies `NodeClassVocabulary`
 * structurally, so no conversion, no second resolution and no widening of the port is needed — and
 * `prepared.catalog` is the same vocabulary the decision stage is asked against, which is what
 * makes a node and the class it is measured against the same Stack's declaration.
 *
 * @param prepared - What the candidate write produced; its `catalog` is the vocabulary.
 * @param run - How this deployment opens a short transaction.
 * @param engine - The contradiction runtime, or `undefined` when the deployment configured none.
 * @returns The dependencies `assessCommittedContradictions` takes.
 */
function assessmentDeps(
  prepared: PreparedIngest,
  run: TransactionRunner,
  engine: ContradictionRuntime | undefined,
): CommittedAssessmentDeps {
  return {
    run,
    classVocabulary: prepared.catalog,
    antisymmetricRelationshipTypes: prepared.antisymmetricRelationshipTypes,
    ...(engine === undefined ? {} : { runtime: engine }),
  };
}

/**
 * The provider stage: extraction over the chunks, and the optional synthesis.
 *
 * Every call in this function is external — the extraction completion and the
 * description synthesis — so it takes NO database handle at all, which is what makes
 * it impossible to run inside a transaction by accident (S44). The chunking and
 * embedding that produce the chunks happen before this, for the same reason.
 *
 * A per-call `synthesize_descriptions` override wins over the Stack's own column.
 *
 * @param params - The validated request.
 * @param chunks - The chunks to extract from.
 * @param document - The row whose Stack name, ontology and synthesis default apply.
 * @param request - The compile request slice carrying the L2 cache and the L1 unchanged flag.
 * @returns The extraction, its audit sections, and the chunks it read.
 */
async function extractAndSynthesize(
  params: IngestParams,
  chunks: readonly CompileChunk[],
  document: DocumentRow,
  request: Pick<CompileChunksRequest<unknown>, "chunkCache" | "documentUnchanged">,
): Promise<ProcessedIngest> {
  // ONE resolution of the Stack's declaration feeds every consumer below: the extractor,
  // the admission filter and the audit's `declared` flag, so they cannot disagree.
  const resolved = resolveStackOntology(document.stack_ontology);
  const contract = resolveOntologyContract(params.ontologyContract, resolved.declared);
  const extracted = await extractGraphFromChunks(
    extractionChunks(chunks),
    document.stack_name,
    resolved.ontology,
    extractionOptionsFor(contract, request.chunkCache),
  );
  // Admission is applied HERE, on what the extraction produced, rather than in the
  // extractor: the contract is a property of this request, and this is the seam that
  // turns an extraction into this document's rows.
  const extraction = admittedExtraction(extracted, contract);
  const requestedSynthesis = params.synthesizeDescriptions ?? document.stack_synthesize_default;
  const shouldSynthesize = shouldSynthesizeWithUnchanged(requestedSynthesis, request.documentUnchanged === true);
  if (shouldSynthesize) {
    await synthesizeEntityDescriptions(extraction, extractionChunks(chunks));
  }
  const extractionAudit = buildExtractionAudit(extraction);
  const openAudit = buildOpenAudit(extraction);
  return {
    chunks,
    extraction,
    shouldSynthesize,
    ontologyAudit: buildOntologyAudit(resolved.declared, extraction.rejected ?? []),
    antisymmetricRelationshipTypes: resolved.ontology.antisymmetricRelationshipTypes,
    ...(extractionAudit === undefined ? {} : { extractionAudit }),
    ...(openAudit === undefined ? {} : { openAudit }),
    ...(extracted.cache === undefined ? {} : { cache: extracted.cache }),
  };
}

/**
 * What the requested admission contract lets into the graph.
 *
 * ## STRICT WINS, and it is the only value that removes anything
 *
 * `?ontology_contract=strict` is an explicit opt-in to a CLOSED graph, so a caller who
 * asked for it must not receive rows the ontology refused as a side effect of a feature
 * it never invoked — the closed contract is the contract. It is the only value that
 * removes a row: `open` refuses nothing, and `persist` keeps what it refuses.
 *
 * So under `strict` every refused row is removed before anything is written, while the
 * extraction's own `rejected` report is kept untouched: the document's `audit.ontology`
 * still counts what the ontology turned away, because counting a refusal and writing a
 * row for it are two different questions (S6).
 *
 * `open` — the default — removes nothing, and refuses nothing for the declaration's sake:
 * the catalog ORIENTS an open run, so the same input reaches the graph as an admitted row
 * with its `audit.open` mismatch recorded beside it, never as a refused one. The `rejected`
 * class this filter reads is produced by the enforcing side of `rejectTriplet`, which the
 * endpoint reaches only through `strict` or `persist`.
 *
 * `persist` — the third value — removes nothing either, deliberately: it takes the verdict
 * `strict` takes and then KEEPS the triplet, so both classes reach the graph each carrying
 * its class, reason and refused type. The filter below is a negative guard keyed on
 * `strict` alone, and `persist` falls through it untouched for exactly that reason.
 *
 * The verdict itself is NOT re-decided here, under any of the three: `rejectTriplet` and
 * the four checks that produce these classes are untouched (S9). This function only
 * removes what they already refused, and only when the caller asked for that.
 *
 * ## One copy of the rule, two entry points
 *
 * Exported, and republished through the package barrel, because the graph's own ingest
 * route is no longer the only path that turns an extraction into rows: the compiler's `kg`
 * dimension applies the same contract over `extractGraphFromChunks`' answer
 * (`packages/wiki/src/dimensions/kg/index.ts`). A second copy of "what strict removes" on
 * that side would be a rule free to disagree with this one about the same contract.
 *
 * @param extraction - What the provider stage produced, every row carrying its class.
 * @param contract - The admission contract this request selected.
 * @returns The same extraction on `open`; on `strict`, one without any refused row.
 */
export function admittedExtraction(
  extraction: ExtractionOutcome,
  contract: ExtractionContract,
): ExtractionOutcome {
  // A negative guard keyed on ONE value, not a switch: `persist` deliberately falls
  // through here. It keeps the rows the ontology refused so both classes are stored
  // with their class, reason and refused type — the behaviour its name describes.
  if (contract !== "strict") return extraction;
  return {
    ...extraction,
    entities: extraction.entities.filter((entity) => entity.ontologyVerdict !== "rejected"),
    relationships: extraction.relationships.filter(
      (relationship) => relationship.ontologyVerdict !== "rejected",
    ),
  };
}

/** The key an existing identity holds for the raw name derivation, when one matches (D3). */
function existingRawKey(name: string, known: readonly KnownIdentity[]): string | undefined {
  const rawKey = deriveIdentityKey({ name });
  return known.find((identity) => identity.identityKey === rawKey)?.identityKey;
}

/**
 * Identity resolution: one key per extracted mention.
 *
 * A `matched` resolution echoes the EXISTING row's key, so a re-ingest updates that
 * row instead of opening a sibling (S28, S43). An `undecided` mention — a name the
 * Stack holds under more than one key — falls back to its own bare name key rather
 * than to a guess: the pipeline has no mention-context evidence to disambiguate
 * with, and inventing an anchor would fork an identity out of nothing. Under D3 the
 * fallback also honours a pre-existing raw-key identity before minting a canonical key.
 *
 * @param extraction - The folded extraction result.
 * @param known - Every identity the Stack already holds.
 * @returns Folded entity name → the key its row must carry.
 */
export function resolveIdentityKeys(
  extraction: ExtractionResult,
  known: readonly KnownIdentity[],
): Map<string, string> {
  const mentions = extraction.entities.map((entity, index) => ({
    ref: `mention:${String(index)}`,
    name: entity.name,
  }));
  const resolutions = resolveIdentities(mentions, { known });
  const keys = new Map<string, string>();
  extraction.entities.forEach((entity, index) => {
    const resolution = resolutions[index];
    keys.set(
      normalizeCatalogName(entity.name),
      resolution === undefined || resolution.status === "undecided"
        ? (existingRawKey(entity.name, known) ??
          deriveIdentityKey({ name: canonicalEntityName(entity.name) }))
        : resolution.identityKey,
    );
  });
  return keys;
}

/**
 * The history entries for the assertions one document could not keep apart.
 *
 * A collision is a decision about which fact the graph keeps — the first predicate,
 * never the last writer's — so it belongs in the same append-only table as every
 * other classification decision instead of disappearing into a count that did not
 * change (S43). `new_state` is `pending` because that is the honest state of the
 * absorbed assertion: the classifier was never asked about it, and no row holds its
 * answer. The `reason` names the predicate that survived, so the two assertions stay
 * distinguishable to a reader.
 *
 * @param documentId - The document that carried the absorbed assertion.
 * @param collisions - What consolidation reported.
 * @returns One entry per absorbed assertion.
 */
function collisionEntries(
  documentId: string,
  collisions: readonly RelationCollision[],
): readonly ClassificationLogEntry[] {
  return collisions.map((collision) => ({
    candidateKind: "relationship" as const,
    candidateRef: relationRef(documentId, collision.fromName, collision.predicate, collision.toName),
    previousState: null,
    newState: PENDING_STATE,
    previousCanonicalType: null,
    newCanonicalType: null,
    readout: null,
    catalogVersion: null,
    classifierVersion: null,
    reason: `relation_collision:${collision.storedPredicate}`,
  }));
}

/**
 * Writes the candidate rows the extraction produces, BEFORE anything classifies them.
 *
 * They are written as `pending`, which is the schema's "the classifier has not
 * answered yet". That order is what makes the transaction boundary honest — the rows
 * are committed before the classifier is called — and what makes an interrupted run
 * recoverable instead of invisible.
 *
 * ## The refused-but-kept verdicts are recorded HERE, and not by the audit report
 *
 * `ACCEPTED_WINS_SET` keeps a stored acceptance when a recompile refuses the same
 * identity, and clears the reason with it, so the row cannot carry the disagreement (S9).
 * The two consolidation passes report it — `disagreements`, keyed by row id — and it is
 * written in THIS transaction, beside the rows it describes, so the record cannot outlive
 * them and does not depend on a classifier running. It is written on every run, because
 * the writer removes a previous run's key: a record that survived a run which agreed
 * everywhere would be a claim about a graph that no longer exists.
 *
 * @param tx - The transaction the candidate write runs in.
 * @param params - The ingest request.
 * @param extraction - The folded extraction result.
 * @param identityKeys - The identity stage's output, keyed by folded entity name.
 * @param catalogVersion - The vocabulary this run extracts and will classify under.
 * @returns Folded entity name → entity row id, and the relationship count.
 */
async function persistCandidates(
  tx: Database,
  params: IngestParams,
  extraction: ExtractionResult,
  identityKeys: ReadonlyMap<string, string>,
  catalogVersion: string,
): Promise<{ entityIds: Map<string, string>; writtenRelationships: number }> {
  const entities = consolidationEntities(extraction, identityKeys);
  const entityIds = await consolidateEntityRows(tx, params.stackId, params.docId, entities);
  const relationships = consolidationRelationships(extraction);
  const outcome = await consolidateRelationshipRowsDetailed(
    tx,
    params.stackId,
    relationships,
    entityIds,
  );
  // A folded `type` can absorb a second assertion; the survivor keeps the FIRST
  // predicate, and the loss is recorded instead of being left to a count that did
  // not change. Written in the same transaction as the rows, so the record cannot
  // outlive what it describes.
  await appendClassificationLog(
    tx,
    {
      stackId: params.stackId,
      catalogVersion,
      classifierVersion: CLASSIFIER_VERSION,
      jevModel: "",
    },
    collisionEntries(params.docId, outcome.collisions),
  );
  await writeVerdictDisagreements(tx, params.docId, disagreementCounts(entityIds, outcome));
  return { entityIds, writtenRelationships: outcome.written };
}

/** The entity pass's return value, with the counts only its writes could answer riding on it. */
type EntityWriteMap = ReadonlyMap<string, string> & { readonly disagreements?: number };

/**
 * The per-table disagreement counts one candidate write reported, shaped for the audit.
 *
 * A projection rather than two inline expressions, because the two counts come from two
 * different return values and the fallback is the same decision in both cases: a caller
 * that only constructs a partial value need not state the member, while every value these
 * two functions return does.
 *
 * @param entityIds - What the entity pass returned, carrying its disagreement count.
 * @param outcome - What the relationship pass returned, carrying its own.
 * @returns The record `writeVerdictDisagreements` stores, keyed by table.
 */
function disagreementCounts(
  entityIds: EntityWriteMap,
  outcome: RelationshipWriteOutcome,
): { readonly entity: number; readonly relationship: number } {
  return { entity: entityIds.disagreements ?? 0, relationship: outcome.disagreements ?? 0 };
}

/**
 * The relationship rows the candidate write consolidates, still `pending`.
 *
 * The predicate is the verb the model read, not the folded label identity uses:
 * `type` keeps the fold for the projection column, and this column keeps the
 * original wording so "deja sin efecto" survives ingestion verbatim (S2, S30,
 * S31).
 *
 * @param extraction - The folded extraction result.
 * @returns One consolidation row per extracted relationship.
 */
export function consolidationRelationships(
  extraction: ExtractionResult,
): ConsolidationRelationship[] {
  return extraction.relationships.map((relationship) => ({
    ...relationship,
    predicate: originalPredicate(relationship),
    classificationState: PENDING_STATE,
  }));
}

/**
 * The entity rows one extraction declares, carrying the identity each mention resolved to.
 *
 * Exported because the replacement route declares an extraction's entities too: the mapping from a
 * mention to a `ConsolidationEntity` (its resolved key, its proposed type, its pending state) is one
 * rule, and a second copy on the replacement path would be a second place a mention could be given
 * a different key than a compile gives it.
 *
 * @param extraction - What the extraction folded.
 * @param identityKeys - The identity resolver's mention → key map.
 * @returns One row per entity mention.
 */
export function consolidationEntities(
  extraction: ExtractionResult,
  identityKeys: ReadonlyMap<string, string>,
): ConsolidationEntity[] {
  return extraction.entities.map((entity) => {
    const identityKey = identityKeys.get(normalizeCatalogName(entity.name));
    return {
      ...entity,
      ...(identityKey === undefined ? {} : { identityKey }),
      proposedType: entity.type,
      classificationState: PENDING_STATE,
    };
  });
}

/** What the candidate write is given, besides the transaction and the extraction. */
interface PrepareRequest {
  /** The validated request. */
  readonly params: IngestParams;
  /** What the read stage resolved. */
  readonly input: CompileInput;
}

/**
 * The evidence stage plus the `pending` rows, in one short write transaction.
 *
 * No chunk row is written here, and none is written anywhere else in this seam: the
 * chunks were stored by phase one and this run holds only `content` and `chunkIndex` for
 * them. The candidate rows are written as `pending`, committed, and only then is a
 * classifier asked anything.
 *
 * @param tx - The transaction the runner opened.
 * @param request - The validated request and what the read stage resolved.
 * @param processed - What the provider stage produced.
 * @returns Everything the classification stages need.
 */
async function prepareIngest(
  tx: Database,
  request: PrepareRequest,
  processed: ProcessedIngest,
): Promise<PreparedIngest> {
  // @cite-anchor: prepare-ingest
  const { params, input } = request;
  const identityKeys = resolveIdentityKeys(
    processed.extraction,
    await loadKnownIdentities(tx, params.stackId),
  );
  // Evidence is verified against the chunks this transaction just wrote, so the
  // offsets are into the stored text rather than into a pre-trim split.
  const spans = buildCandidateSpans({
    documentId: params.docId,
    extraction: processed.extraction,
    chunks: extractionChunks(processed.chunks),
    identityKeys,
    catalogVersion: input.catalog.version,
  });
  const { entityIds, writtenRelationships } = await persistCandidates(
    tx,
    params,
    processed.extraction,
    identityKeys,
    input.catalog.version,
  );
  return {
    params,
    processed,
    spans,
    catalogVersion: input.catalog.version,
    catalog: input.catalog.catalog,
    entityIds,
    writtenRelationships,
    antisymmetricRelationshipTypes: processed.antisymmetricRelationshipTypes,
    truncated: input.truncated,
  };
}

/**
 * The label the width refusal names the column with; also the `LlmError` endpoint the route's
 * refusal mapping strips, so the client-facing detail names the widths and no column path.
 */
const EMBEDDING_COLUMN_LABEL = "document_chunks.embedding";

/**
 * Refuses any chunk whose vector cannot be stored in `document_chunks.embedding`.
 *
 * The width is the column's — {@link EMBEDDING_COLUMN_DIMENSIONS}, the same constant the column
 * definition itself uses — and NOT `config.EMBEDDING_DIM` (default 1536, which does not move the
 * column). This is the PERSISTING boundary, so the rule is judged by every writer of a chunk row
 * and by no consumer that merely embeds text: the host ingest path calls `chunkAndEmbed` for the
 * chunk TEXTS only and never stores a vector, and a check upstream of here aborted that job over a
 * width nothing was going to store.
 *
 * Thrown as the same status-less `LlmError` the provider stage raises, so the class-II `PUT` still
 * answers `503 provider_unavailable` and the write fails before the first row is touched.
 *
 * @param chunks - The rows about to be written.
 * @throws {LlmError} when any chunk's embedding width is not the column's.
 */
function assertStorableWidths(chunks: readonly ChunkResult[]): void {
  const expected = EMBEDDING_COLUMN_DIMENSIONS;
  for (const chunk of chunks) {
    const width = chunk.embedding.length;
    if (width !== expected) {
      throw new LlmError(
        `${EMBEDDING_COLUMN_LABEL} returned a ${String(width)}-dimensional embedding ` +
          `where ${String(expected)} were expected`,
        EMBEDDING_COLUMN_LABEL,
      );
    }
  }
}

/**
 * Writes every chunk of one document.
 *
 * Split from the chunking itself on purpose: a chunk's text and its embedding come
 * from provider calls, so producing them may not happen inside the transaction that
 * writes them (S44).
 *
 * Every vector is judged BEFORE the first upsert: a width the `vector(768)` column cannot store is
 * refused as a provider-shape fault with zero rows written, instead of failing inside the INSERT
 * that already began the write.
 *
 * `on conflict (document_id, chunk_index) do update` makes a re-ingest rewrite a
 * chunk in place instead of failing the unique index.
 */
export async function persistChunks(
  tx: Database,
  chunks: readonly ChunkResult[],
): Promise<void> {
  assertStorableWidths(chunks);
  for (const chunk of chunks) {
    await upsertChunk(tx, chunk);
  }
}

/**
 * Writes one chunk.
 *
 * Module-private: phase one's chunk write goes through {@link persistChunks}, and nothing
 * outside this module writes a chunk row.
 *
 * pgvector's accepted text form is `[1,2,3]`. It must be passed as a string and
 * cast explicitly: handing postgres-js the JavaScript array makes it expand into a
 * 768-placeholder row constructor, which Postgres rejects as a type error rather
 * than coercing to `vector`.
 */
async function upsertChunk(tx: Database, chunk: ChunkResult): Promise<void> {
  await tx.execute(sql`
    insert into document_chunks (
      document_id, stack_id, chunk_index, content,
      content_hash, token_count, embedding, chunker_strategy
    )
    values (
      ${chunk.documentId}, ${chunk.stackId}, ${chunk.chunkIndex},
      ${chunk.content}, ${chunk.contentHash}, ${chunk.tokenCount},
      ${toVectorLiteral(chunk.embedding)}::vector, ${chunk.chunkerStrategy}
    )
    on conflict (document_id, chunk_index) do update set
      content = excluded.content,
      content_hash = excluded.content_hash,
      token_count = excluded.token_count,
      embedding = excluded.embedding
  `);
}

