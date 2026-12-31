/**
 * @file src/dimensions/kg.ts
 * @description The `kg` dimension: ingest into the Agent Knowledge Standard graph.
 *
 * The knowledge-graph implementation is **not authored here**. It is the
 * vendored reference server under `packages/llmwiki-kg`, consumed in process
 * through its library barrel. This module is the adapter: it sequences the
 * vendored core's steps and maps them onto the dimension contract.
 *
 * ## Why the write is split across `prepare` and `commit`
 *
 * The graph write is the expensive, fallible half of an ingest: it chunks and
 * embeds text, calls an extraction model, and consolidates entities and edges
 * into Postgres. Graph work runs as the **last** step, after the wiki write has
 * landed, so a graph failure never strands a source the wiki never received.
 *
 * `prepare` does chunking, embedding, and extraction without touching the graph
 * tables. `commit` performs the consolidation — the step that makes rows
 * visible. A prepared-but-uncommitted graph has nothing to undo, so `discard`
 * is a no-op and the outbox covers a `commit` that fails partway.
 *
 * ## Detect-only runs, and the two doors before the spend
 *
 * `prepare` is the only place where a run that must not cost money can still be stopped
 * for free, so BOTH doors are there and both are before the first request:
 *
 * - a detect-only run (`KgDimensionOptions.dryRun`) computes the chunk count with the
 *   section composer ALONE — the same `composeSectionChunks` call `chunkAndEmbed` makes
 *   internally — and returns a handle carrying what it WOULD have sent. It never reaches `embedTexts` and
 *   never reaches the extraction model. `commit` needs no knowledge of it: the handle
 *   holds no chunks, so its existing empty-write branch is the right outcome, and the
 *   summary it renders carries the report.
 * - a run whose chunk count exceeds the configured cap is REFUSED by name rather than
 *   truncated (`@repo/foundation/extraction-request-cap`). Extracting half a document and
 *   reporting success would read exactly like a complete run.
 *
 * Neither door changes the chunk boundaries a real run produces: both count with the same
 * chunker, the same default size and the same overlap.
 *
 * ## The third door: a chunk whose text was already extracted FOR THIS SOURCE
 *
 * `prepare` also skips the chunks this source has already paid for. Every chunk arrives with
 * the `content_hash` `chunkAndEmbed` computed, and the hashes already recorded for this Stack
 * and source are read through an injected reader ({@link
 * KgDimensionOptions.readExtractedChunkHashes}) before the extraction call. Only the chunks
 * whose hash is absent are sent, and a run whose every chunk was already extracted makes NO
 * extraction call at all. A first ingest is untouched by this, which is the only thing S2
 * allows to matter: same chunks, same order, same prompt.
 *
 * ## Credentials and database
 *
 * The vendored core reads provider credentials and `DATABASE_URL` from the
 * process environment through its own `config` module, exactly as when run as a
 * standalone server. This adapter adds no second configuration layer.
 *
 * What it does add is a door: the vendored config bridges the wiki dimension's
 * embedding credentials into that namespace, and `prepare` refuses a
 * configuration the bridge could not complete BEFORE any provider or database
 * call. A missing credential has to name the variable to set; a 401 from a
 * remote provider names nothing and costs a round trip.
 *
 * The bridge is the env-shaped half. The other half is the descriptor the wiki
 * dimension's own provider reports (`describeEmbeddingBackend`): endpoint,
 * credential and model as they were actually resolved, so the kg dimension
 * reaches the same OpenAI-compatible service whatever that service is, with no
 * provider table and no second endpoint convention. It is injected per call and
 * only fills what the KG side left blank.
 *
 * Extraction runs on the same two halves, deliberately kept apart: the env side
 * is the KG's own `EXTRACTION_*` namespace (never bridged from the wiki side),
 * and the descriptor side is the wiki provider's CHAT report
 * (`describeChatBackend`). A chat descriptor and an embedding descriptor are
 * different services in a real deployment — often on different hosts — so each
 * is installed around its own call and neither may supply the other's request.
 */

import { createHash } from "node:crypto";
import { defaultOntology, loadStoredOntology, withProsePass } from "@repo/kg";
import {
  admittedExtraction,
  chunkAndEmbed,
  composeSectionChunks,
  ConfigValidationError,
  configuresOwnChatBackend,
  configuresOwnEmbeddingBackend,
  consolidateEntityRows,
  consolidateRelationshipRows,
  createBlockEntities,
  registerDocumentRow,
  committedAssessmentAfterCommit, createClient,
  createDatabase,
  extractGraphFromChunks,
  findEmbeddingCredentialProblem,
  findEmbeddingModelProblem,
  findExtractionCredentialProblem,
  kgConfig,
  forgetDocumentRows,
  KG_LINT_RULES_RUN,
  prepareChatBackend,
  prepareEmbeddingBackend,
  readFindingsOnTransaction,
  readStackOntology,
  refusalForFindings,
  withChatBackend,
  withDefaultVocabulary,
  withEmbeddingBackend,
  type ChunkResult,
  type ChatBackendDescriptor,
  type ChatBackendRun,
  type EmbeddingBackendDescriptor,
  type EmbeddingBackendRun,
  type ExtractedEntity,
  type ExtractedRelationship,
  type ExtractionContract,
} from "@repo/kg";
import { type DatabaseHandle } from "@repo/foundation";
import {
  assertWithinExtractionRequestCap,
  resolveExtractionRequestCap,
} from "@repo/foundation/extraction-request-cap";
import { resolveProseCandidatesPort, type ProseCandidatesPort } from "@repo/foundation/prose-candidates-port";
import type { CompileChangeInput, ExtractionOutcome, ExtractionResult, KgIdentifiedFinding, Ontology } from "@repo/kg";

import { readBlockSource } from "./block-source-read.js";
import { persistHostChunks } from "./chunk-persist.js";
import { createLedgerReader, recordExtractedChunkHashes } from "./chunk-reuse.js";
import { KgCompileRefusal } from "./compile-refusal.js";
import { lintRunOf } from "../../services/ingest/jobs/types.js";
import type { ExtractedChunkHashesReader } from "./chunk-reuse.js";
import { dryRunReportFor, summaryFor } from "./summary-note.js";
import type { DryRunReport, RejectedRowCounts } from "./summary-note.js";

import { getEmbeddingProvider } from "../../utils/embedding-provider.js";
import { getProvider } from "../../utils/provider.js";
import type { LintResult } from "../../linter/types.js";
import { eligibleOf } from "../blocking-eligibility.js";
import type {
  AfterCommitContradictionOutcome, CommittedWrite,
  CompilePhaseObservation,
  Dimension,
  DimensionInput,
  PreparedWrite,
} from "../types.js";

/**
 * The KG's first compile step: the model work, quoted from `EXTRACTION_AUDIT_KEY`.
 *
 * Reported by the coordinator when the phase STARTS, because on this dimension the extraction is the
 * paid half and it runs in `prepare` -- before any transaction exists to write into.
 */
const KG_EXTRACTION_STAGE = "extraction";

/** The graph step, quoted from `ONTOLOGY_AUDIT_KEY`: what the write below fills. */
const KG_GRAPH_STAGE = "ontology";

/**
 * The decision step, quoted from `CLASSIFICATION_AUDIT_KEY`.
 *
 * The third member of the published `KgCompileStage` union, ADMITTED since that union existed and
 * written by NOBODY on this path until now: the wiki-side compile observation emitted `extraction`
 * and `ontology` and stopped there. A compile that really classifies is that member's first writer --
 * a first USE of a published name, never a new member.
 */
const KG_DECISION_STAGE = "classification";


/**
 * How this dimension obtains the semantic assessment of the graph change it just committed.
 *
 * A port rather than a direct call, for the same reason {@link KgDimensionOptions.loadOntology} and
 * {@link KgDimensionOptions.readExtractedChunkHashes} are ports: the production answer opens a graph
 * connection and bills a vendor, and a suite that must observe the REPORT without paying for the
 * engine hands in its own answer here. The port supplies EVIDENCE about a run that happened, never a
 * decision, so no injected assessor can widen what the record claims.
 *
 * @param request - The change set, the Stack's vocabulary, the runtime and the Stack id.
 * @param databaseUrl - The resolved connection this deployment writes the graph to.
 * @returns What the assessment reported, or `undefined` when nothing was measured.
 */
export type CommittedGraphAssessor = (request: Parameters<typeof committedAssessmentAfterCommit>[0]) => ReturnType<typeof committedAssessmentAfterCommit>;

/** One triplet rejection, derived from the core's own result shape. */
type KgRejection = NonNullable<ExtractionResult["rejected"]>[number];

/** Seconds to wait for the graph database before giving up. */
const DB_CONNECT_TIMEOUT_SECONDS = 10;

/** No chunk text has been extracted for this source, so every chunk is pending. */
const NOTHING_REUSED: ReadonlySet<string> = new Set<string>();

/**
 * The extraction a fully-reused run reports: nothing was sent, so nothing came back.
 *
 * Deliberately NOT `extractGraphFromChunks` with an empty list: that call is free (it
 * early-returns before any request) but the vendored early return answers a document that
 * produced no CHUNKS, which is a different fact from every chunk having been reused. `model`
 * and `pipeline` are empty because this run asked no model; nothing reads either field.
 */
/**
 * The extraction a fully-reused run reports: nothing was sent, so nothing came back.
 *
 * Deliberately NOT `extractGraphFromChunks` with an empty list: that call is free (it
 * early-returns before any request) but the vendored early return answers a document that
 * produced no CHUNKS, which is a different fact from every chunk having been reused. `model`
 * and `pipeline` are empty because this run asked no model; nothing reads either field.
 */
const NO_CHUNKS_EXTRACTED: ExtractionOutcome = { entities: [], relationships: [], model: "", pipeline: "" };

/** Chars of a source digest kept in an in-memory chunk label. */
const SOURCE_LABEL_CHARS = 32;

/**
 * Stable per-source label for in-memory chunk metadata.
 *
 * Deliberately independent of the body: editing a source must not change which
 * source its chunks are labelled as. This is metadata only — it never becomes a
 * database key.
 *
 * @param source - Source identity (URL or path).
 * @returns A 32-char hex digest of the source alone.
 */
function sourceLabel(source: string): string {
  return createHash("sha256").update(source).digest("hex").slice(0, SOURCE_LABEL_CHARS);
}

/** Handle carried between `prepare` and `commit` for the graph dimension. */
interface KgHandle {
  /**
   * Document id, assigned by Postgres during `commit`.
   *
   * It is NOT known at prepare time and cannot be derived: `stack_documents.id`
   * defaults to `gen_random_uuid()` and the row does not exist yet. The earlier
   * adapter synthesized a 32-hex id from source+body, which happened to cast to
   * UUID but matched no row, so the `entity_source_documents.document_id`
   * foreign key rejected every consolidation.
   */
  documentId: string;
  /** Source identity and body, kept so `commit` can register the row. */
  readonly registration: { readonly source: string; readonly body: string; readonly title: string };
  /**
   * The declaration `prepare` resolved, carried so the post-commit assessment judges classes against
   * the SAME vocabulary the extraction was enforced against.
   *
   * Re-resolving it in `afterCommit` would read the Stack a second time, after the transaction
   * committed, and could answer a different declaration than the one the rows were written under.
   * Absent on a handle whose run wrote nothing (detect-only, cap refusal, everything reused), where
   * there is no change set to assess either.
   */
  readonly ontology?: Ontology;
  /**
   * The change set this compile produced, assigned by `writeGraphRows`.
   *
   * It is the compile's OWN report — the folded name→id map the relationship write resolved its
   * endpoints with, and the count that write reported — never a second query answering "which rows
   * exist now". Absent on a run that wrote nothing, where there is nothing to assess either.
   */
  change?: CompileChangeInput;
  /**
   * Slug of the compiled page that holds this source's blocks, assigned by `writeGraphRows`.
   *
   * It is the page `wiki.pages.source_identity = source` names — the compile's OWN touched page,
   * which is what feeds the prose pass's `changed` change-set gate; `null` when the source produced
   * no page, so the pass judges nothing for it rather than falling back to the whole corpus.
   */
  pageSlug?: string | null;
  readonly chunks: readonly ChunkResult[];
  readonly entities: readonly ExtractedEntity[];
  readonly relationships: readonly ExtractedRelationship[];
  /** Triplets the declared ontology turned away; empty when none was supplied. */
  readonly rejected: readonly KgRejection[];
  /**
   * Rows `commit` left stored with class `rejected`, one count per table.
   *
   * Assigned by the writes, never computed from {@link KgHandle.relationships} or
   * {@link KgHandle.entities}: the class a collision decided lives in SQL, so only the write
   * can report it — for entity rows the same as for edges. Absent on a run that wrote
   * nothing at all, which is why the summary reads it as zero.
   */
  storedRejectedRows?: RejectedRowCounts;
  /**
   * Chunks whose extraction failed after every retry was spent.
   *
   * Carried so the commit summary can say a document was extracted from SOME of
   * its chunks. The all-failed case never gets here: it raises inside
   * `extractGraphFromChunks`, which fails `prepare` and therefore the ingest.
   */
  readonly failedChunks: number;
  /**
   * Chunks that answered with no usable envelope at all.
   *
   * Carried for the same reason as {@link failedChunks}, and kept separate from
   * it because the two read differently to an operator: a failed chunk names a
   * provider problem, while a mangled one names a response the model should
   * never have produced. Neither is fatal, and neither makes the ingest fail.
   */
  readonly mangledChunks: number;
  /** Chunks whose hash was already extracted for this source, so no model saw them. */
  readonly reusedChunks: number;
  /** Chunks this run actually sent to the model, and therefore the failed-count's base. */
  readonly extractedChunks: number;
  /**
   * Hashes of {@link KgHandle.extractedChunks}, recorded by `commit` in its transaction.
   *
   * A reused chunk's hash is NEVER here: it is already recorded, and writing it again would
   * make the ledger read as if the work had been redone.
   */
  readonly extractedHashes: readonly string[];
  /**
   * `type` values the model emitted outside the schema its Stack declared.
   *
   * Carried for the same reason as {@link mangledChunks} and kept separate from
   * {@link KgHandle.rejected}: a triplet whose type the model invented and a
   * triplet the ontology turned away are usually the same triplet, but only the
   * first one names a provider that did not enforce the schema — which is the
   * difference between "fix the prompt" and "this gateway ignores `strict`".
   */
  readonly schemaViolations: number;
  /**
   * What a detect-only run would have sent; absent for a run that extracted for real.
   *
   * Present only on the handle a dry run returns, which holds no chunks and no entities.
   * `commit` renders it through {@link summaryFor} without asking whether the run was a
   * dry one, so the mode stays a property of `prepare` alone.
   */
  readonly dryRunReport?: DryRunReport;
}

/** How this dimension is bound to one knowledge stack. */
export interface KgDimensionOptions {
  /** Knowledge stack the document belongs to. */
  readonly stackId: string;
  /** Stack name passed to the extraction prompt for context. */
  readonly stackName: string;
  /** Postgres connection string; defaults to the vendored core's own config. */
  readonly databaseUrl?: string;
  /**
   * Detect-only mode: report what extraction WOULD send, and send none of it.
   *
   * A dry run makes zero provider requests — no embedding batch and no completion — and
   * still answers with the chunk count, the chat requests and the embedding batch the
   * real run would cost, judged against the configured request cap. It opens no database
   * connection for the write and holds no entities. Counted, not guessed: every number
   * comes from the chunker the real path uses, so the report describes the real run's
   * boundaries exactly.
   */
  readonly dryRun?: boolean;
  /**
   * Declared entity and relationship types this Stack's graph may contain.
   *
   * Omitted means the oracle's behaviour: the model sees the default type hints
   * and whatever it emits is accepted, because `strict=False`. Supplied means
   * the declaration is enforced — the types go into the tool schema and every
   * triplet outside them is dropped and reported.
   *
   * An explicit value takes precedence over {@link loadOntology} and stops it
   * from being called at all, which is what lets a caller override the database
   * without editing it.
   */
  readonly ontology?: Ontology;
  /**
   * How this document's graph extraction treats a candidate the ontology refuses.
   *
   * Absent is the CONDITIONAL default: `open` when a declared ontology is in play (the
   * Stack declared one, or the caller supplied one through {@link ontology}) and `strict`
   * when the Stack declared none, so an unconfigured run is admitted against the documented
   * default vocabulary. `strict` additionally REMOVES the refused rows
   * (`admittedExtraction`), `open` selects the extractor's open contract where the
   * declaration orients the model instead of admitting (`graph-extraction.ts:264`), and
   * `persist` enforces it and KEEPS the refused rows carrying their class.
   */
  readonly contract?: ExtractionContract;
  /**
   * Reads this Stack's stored declaration, called once per `prepare`.
   *
   * Injected rather than imported so the two consumers can differ: the compiler
   * supplies the Postgres reader, while tests and detect-only runs supply a stub
   * and stay free of a database. Omitted means "no stored declaration", which is
   * the oracle's behaviour — NOT a silent default, because there is nothing to
   * read.
   */
  readonly loadOntology?: (stackId: string, databaseUrl?: string) => Promise<unknown>;
  /**
   * Reads the chunk hashes already extracted for one source, called once per `prepare`.
   *
   * Injected for the same reason as {@link loadOntology}: the compiler supplies the Postgres
   * reader, a test supplies a stub. Omitted means the PRODUCTION reader -- never "nothing was
   * ever extracted", a default that would ship a mechanism no run can observe.
   */
  readonly readExtractedChunkHashes?: ExtractedChunkHashesReader;
  /**
   * Describes the embedding backend the wiki dimension resolved, called once per
   * `prepare`.
   *
   * Injected for the same reason as {@link loadOntology}: the compiler supplies
   * the host's real resolution, while tests supply a stub. Omitted means the
   * host's own resolution is used, so a caller never has to know how the wiki
   * side builds its provider.
   */
  readonly describeEmbeddingBackend?: () => EmbeddingBackendDescriptor | undefined;
  /**
   * Describes the CHAT backend the wiki dimension resolved, called once per step
   * that needs it: the extraction call in `prepare`, and the graph write in
   * `commit` that records which model produced each row.
   *
   * Injected for the same reason as {@link describeEmbeddingBackend}, and kept a
   * separate member for a stronger one: the wiki's chat and embedding services
   * are different hosts in a real deployment, so the two descriptors must be
   * independently replaceable — and independently observable.
   */
  readonly describeChatBackend?: () => ChatBackendDescriptor | undefined;
  /**
   * The post-commit semantic assessment this dimension builds, when a caller supplies one.
   *
   * Omitted means {@link committedAssessmentAfterCommit}: the real engine over the real graph, in
   * transactions of its own, with no transaction open across the billed call and an unconfigured
   * deployment answering NOT MEASURED at zero cost. Injected ONLY so a suite can observe what the
   * surface reports — and what it is handed — without paying for a provider.
   */
  readonly assessAfterCommit?: CommittedGraphAssessor;
  /**
   * The prose-candidate port the compile-time prose pass reads through.
   *
   * Constructed by the wiki side (`proseCandidatesPortFor` in `activation.ts`) over its own reader
   * and handed to this dimension, because the KG side may never import the wiki's reader. Omitted
   * means `noProseCandidates`, the named no-op default for a caller with no wiki corpus.
   */
  readonly proseCandidates?: ProseCandidatesPort;
}

/**
 * Resolves the ontology this run must enforce, reading the Stack if needed.
 *
 * ## Why an unreadable declaration fails the run
 *
 * A malformed declaration could be swallowed into `undefined`, and the run would
 * proceed with the oracle's permissive behaviour. That is the one outcome this
 * feature must never produce: an operator who declared a schema and silently got
 * default extraction would believe the graph is constrained when it is not. The
 * error propagates, and `prepare` fails before a single triplet is extracted.
 *
 * ## Why the explicit option short-circuits
 *
 * Reading the database to discard the answer would make an override depend on a
 * reachable database it does not actually need.
 *
 * A Stack with no stored declaration is enforced against the documented default,
 * not left permissive. `readStackOntology` still returns `undefined` for a null
 * column — that is the reader's honest answer to "what is stored" — so the
 * default is applied here, at the boundary that knows a Stack exists.
 *
 * The answer carries the admission CONTRACT this run resolved, because the conditional
 * default turns on whether the Stack declared an ontology: a declared ontology resolves an
 * absent contract to `open`, and a Stack with none resolves it to `strict`. Explicit values
 * pass through. One resolution, read once, is what makes the extraction options and the
 * admission filter read the same decision.
 *
 * @param options - Stack binding, optional override, optional loader.
 * @returns The ontology to enforce and the contract this run admits under; never `undefined`.
 * @throws {OntologyError} When the stored declaration is present but invalid.
 */
async function resolveOntology(options: KgDimensionOptions): Promise<{ ontology: Ontology; contract: ExtractionContract }> {
  // The default vocabulary is a FLOOR under whatever this Stack resolved, override
  // included: an ontology that omits `CODE`/`DIAGRAM` would reject every block entity,
  // and it would do so silently, since the row is still storable. The floor belongs to
  // ADMISSION, which is why `readStackOntology` stays verbatim and the merge is here.
  // An explicitly supplied ontology COUNTS as declared, so absent still resolves to `open`.
  if (options.ontology !== undefined) return { ontology: withDefaultVocabulary(options.ontology), contract: options.contract ?? "open" };
  const load = options.loadOntology ?? loadStoredOntology;
  const stored = readStackOntology(await load(options.stackId, options.databaseUrl));
  const declared = stored === undefined ? "strict" : "open";
  return { ontology: withDefaultVocabulary(stored ?? defaultOntology()), contract: options.contract ?? declared };
}

/**
 * How many chunks the chunker would produce for `body`, without embedding anything.
 *
 * The SAME composition `chunkAndEmbed` performs before it calls `embedTexts`: a blank
 * body yields nothing, the text is split by ATX sections with the header prepended per
 * chunk (title and bounded preamble included). Boundaries and counts are therefore
 * byte-identical to the paid path's, which S2 requires, and the cost is a tokenisation
 * pass instead of a provider request.
 *
 * On the real path this runs IN ADDITION to `chunkAndEmbed`'s own composition. That second
 * pass is the price of refusing a cap breach before the embedding batch has been paid for,
 * and it is CPU only: it performs no network call and reads no credential.
 *
 * @param body - Document body, exactly as `chunkAndEmbed` receives it.
 * @param title - Document title carried in the chunk header, as the paid path receives it.
 * @returns The number of chunks `chunkAndEmbed` would return rows for; `0` for a blank body.
 */
function chunkCountFor(body: string, title: string): number {
  if (body.trim() === "") return 0;
  return composeSectionChunks(body, { title }).length;
}

/**
 * The two doors that must close before any provider is paid, in one place.
 *
 * Both are decided from {@link chunkCountFor}, which counts with the chunker alone, so
 * neither costs a request and neither can change the boundaries a real run would produce.
 *
 * @param options - Stack binding, carrying the detect-only flag.
 * @param input - The document about to be extracted.
 * @param chunkLabel - Placeholder document id for a detect-only handle.
 * @returns The prepared write a detect-only run must return, or `undefined` to extract for real.
 * @throws {ConfigValidationError} When the configured cap is not a positive whole number.
 * @throws {ExtractionRequestCapError} When the document needs more chat requests than the cap.
 */
function beforeProviderSpend(
  options: KgDimensionOptions,
  input: DimensionInput,
  chunkLabel: string,
): PreparedWrite | undefined {
  const capRun = resolveExtractionRequestCap(process.env);
  // The class is thrown HERE, not in the cap module: that module now lives in
  // `@repo/foundation`, the bottom layer, which may not name the KG core this class comes
  // from — so the adapter that already knows the class raises it.
  if (capRun.kind === "invalid") throw new ConfigValidationError(capRun.problem);
  const plannedChunks = chunkCountFor(input.body, input.title);
  assertWithinExtractionRequestCap(plannedChunks, capRun.cap);
  if (options.dryRun !== true) return undefined;
  return {
    unchanged: plannedChunks === 0,
    handle: detectOnlyHandle(chunkLabel, input, dryRunReportFor(plannedChunks, capRun.cap)),
  };
}

/**
 * The handle a detect-only run returns: coherent, and deliberately empty.
 *
 * No chunks means no embeddings and no entities, which is what makes `commit`'s existing
 * empty-write branch the correct outcome for a dry run without `commit` having to know
 * the run was one. The report rides on the handle because the summary is the only
 * per-document signal a caller sees, and `commit` renders it from the handle alone.
 *
 * @param chunkLabel - Placeholder document id, the same one the real path carries.
 * @param input - The document, kept for the same reason the real path keeps it.
 * @param dryRunReport - What this run would have sent.
 * @returns A handle `commit` can render and `discard` can ignore.
 */
function detectOnlyHandle(
  chunkLabel: string,
  input: DimensionInput,
  dryRunReport: DryRunReport,
): KgHandle {
  return {
    documentId: chunkLabel,
    registration: { source: input.source, body: input.body, title: input.title },
    chunks: [],
    entities: [],
    relationships: [],
    rejected: [],
    // A detect-only handle records nothing, so `storedRejectedRows` stays absent.
    failedChunks: 0,
    mangledChunks: 0,
    schemaViolations: 0,
    // A detect-only run sends nothing, so it reuses nothing: the ledger is not even read,
    // which is what keeps a dry run free of the database as well as of the provider.
    reusedChunks: 0,
    extractedChunks: 0,
    extractedHashes: [],
    dryRunReport,
  };
}

/**
 * The post-commit step this commit hands the coordinator, built from the run it just made.
 *
 * The change set comes off the handle — `writeGraphRows` assigns it from the two writes that just
 * happened, so it is the compile's OWN report of what it touched and never a second query answering
 * "which rows exist now". The Stack's resolved declaration travels with it so the node rules judge
 * classes against the SAME vocabulary the extraction was enforced against, and the engine's runtime is
 * resolved INSIDE the step, at the moment it runs.
 *
 * @param options - Stack binding, connection and the optional injected assessment.
 * @param handle - The run that just wrote, carrying its own change set.
 * @returns The step the coordinator invokes after its transaction committed.
 */
function afterCommitOf(options: KgDimensionOptions, handle: KgHandle): ReturnType<typeof committedAssessmentAfterCommit> {
  const change = handle.change ?? { entityIds: new Map<string, string>(), writtenRelationships: 0 };
  const step = options.assessAfterCommit ?? committedAssessmentAfterCommit;
  return withProsePass(step({ stackId: options.stackId, documentId: handle.documentId, change, databaseUrl: options.databaseUrl ?? kgConfig.DATABASE_URL, ...(handle.ontology === undefined ? {} : { classVocabulary: handle.ontology, antisymmetricRelationshipTypes: handle.ontology.antisymmetricRelationshipTypes }) }), { stackId: options.stackId, databaseUrl: options.databaseUrl ?? kgConfig.DATABASE_URL, pageSlug: handle.pageSlug ?? null, port: resolveProseCandidatesPort(options.proseCandidates) });
}

/**
 * The graph statements themselves, on whichever handle carries the transaction.
 *
 * Split out so the connection decision above and the write below cannot drift: the
 * document row, the entities and the relationships must all land on the SAME
 * handle (v3 rule), or the foreign key from `entity_source_documents` to
 * `stack_documents` sees a parent that does not exist yet on that connection.
 *
 * @param tx - Transaction bound to this dimension's Stack.
 * @param options - Stack binding.
 * @param handle - Prepared chunks and extraction; gains the assigned document id.
 */
async function writeGraphRows(
  tx: DatabaseHandle,
  options: KgDimensionOptions,
  handle: KgHandle,
): Promise<void> {
  handle.documentId = await registerDocumentRow(tx, {
    stackId: options.stackId, source: handle.registration.source,
    body: handle.registration.body, title: handle.registration.title,
  });
  // THE CHUNK ROWS (Option B), in the SAME transaction as the document they belong to: the host
  // already computed these chunks in `prepare`, and persisting them here is what lets the compile
  // read paths find them. Rows are keyed to the REAL id above, never the prepare placeholder.
  await persistHostChunks(tx, handle.documentId, options.stackId, handle.chunks);
  const nameToId = await consolidateEntityRows(tx, options.stackId, handle.documentId, handle.entities);
  const outcome = await consolidateRelationshipRows(tx, options.stackId, handle.relationships, nameToId);
  // THE BLOCKS OF THIS SOURCE, as entities of their own kind (S1, S2, S5): phase 1 captured them into
  // the wiki rows this same compile already wrote, and they are read HERE for the same reason the
  // document is registered here -- one handle, one transaction, so a rolled-back compile leaves no
  // block entity and no parent link behind. The descriptors cross the boundary as data: the KG module
  // never reads `wiki.*`. A handle with no resolved declaration is one `prepare` never produced (it
  // always resolves one) and a block entity's class cannot be guessed, so nothing is created from it.
  const blocks = await readBlockSource(tx, options.stackId, handle.registration.source);
  handle.pageSlug = blocks.pageSlug;
  const blockEntities = handle.ontology === undefined ? undefined : await createBlockEntities(tx, { stackId: options.stackId, documentId: handle.documentId, pageSlug: blocks.pageSlug, ontology: handle.ontology, blocks: blocks.blocks });
  // The block entities join the change set the assessment reads, by the same name→id rule every other
  // entity row arrives with.
  for (const [name, id] of blockEntities ?? []) nameToId.set(name, id);
  // THE CHANGE SET, off the writes above: the rows this compile touched, and how much of it. Read here
  // because this is the only frame that holds both answers, and stored on the handle because the
  // post-commit assessment runs after this transaction is gone.
  handle.change = { entityIds: nameToId, writtenRelationships: outcome.written };
  // Carried from the writes, for the summary in {@link summaryFor}: the class a collision
  // decided is only observable in the row Postgres returned, and an entity's class is decided
  // the same way. Both numbers are the graph's own, so a reader can check them against it. The
  // block write is a second entity pass, so its refusals ride here rather than being dropped.
  handle.storedRejectedRows = {
    relationships: outcome.rejectedRows,
    entities: nameToId.rejectedRows + (blockEntities?.rejectedRows ?? 0),
  };
  // LAST, and in the SAME transaction: the graph write and the record of what was
  // extracted for this source cannot disagree, and a rolled-back commit leaves no hash
  // claiming an extraction that never landed.
  await recordExtractedChunkHashes(tx, options.stackId, handle.registration.source, handle.extractedHashes);
}

/**
 * Delete every document row for a source, letting the foreign keys cascade.
 *
 * WHY `storage_path` AND NOT AN ID: the compiler registers a document with the
 * SOURCE IDENTITY in `storage_path` (a URL or path), because it has no filename to
 * give the graph. That column is therefore the only thing connecting a source
 * string to its rows, and it is what `forget` can match on.
 *
 * WHY A DELETE RATHER THAN A TOMBSTONE: chunk and
 * `entity_source_documents` rows cascade from `stack_documents`, and the compiled rows this
 * source ALONE supported are retired by `forgetDocumentRows` itself, so a delete retires the
 * source's trace rather than only its text. Soft delete would require every one of the six readers
 * of `stack_documents` to learn a new filter, and those readers are measured against the Python
 * oracle, which has no such concept — the fidelity guarantee would stop holding for deleted
 * documents. The crash this would have protected against is already covered: the source file is
 * still on disk, and the outbox retains `document` and `body`, so a re-ingest reconstructs the
 * graph.
 *
 * WHAT ONE DELETE DOES NOT RETIRE, stated here because this comment claimed twice that it could not
 * reach an edge whose endpoints survived: an entity this source alone supported is deleted, and its
 * edges leave with it through the `on delete cascade` on `ontology_relationships`. An edge this source
 * alone STATED is deleted too, whatever became of its endpoints: `relationship_source_documents`
 * attributes every edge row to the documents that stated it, written at the same seam as the edge, and
 * `forgetDocumentRows` retires an edge this source alone supports BEFORE the entity delete — the order
 * the support rows require, since the entity delete cascades them away. What a retraction cannot reach
 * is an edge with NO attribution at all: every edge written before that table existed carries none,
 * and so does any edge a path holding no document wrote. Absence of attribution is UNKNOWN, never
 * ownership, so such an edge is NEVER retired. The rules are `core/source-forget.ts`'s, which
 * `forgetDocumentRows` composes.
 *
 * Deleting by source removes EVERY generation of that source, which is what
 * retirement means: a source whose content changed is a different `source_hash`
 * and therefore a different row, and forgetting the source must retire all of
 * them, not just the newest.
 *
 * @param options - Stack binding and connection override.
 * @param source - Source identity recorded at ingest time.
 */
async function deleteGraphRows(options: KgDimensionOptions, source: string): Promise<void> {
  // No row is not an error: forgetting an unknown or already-forgotten source is the desired
  // end state, and a reconciler retry must not fail on it.
  await withGraphTransaction(options.databaseUrl ?? kgConfig.DATABASE_URL, (tx) =>
    forgetDocumentRows(tx, options.stackId, source),
  );
}

/**
 * Retire one source's graph rows on the transaction the CALLER owns.
 *
 * WHY THIS EXISTS BESIDE {@link deleteGraphRows}. That function opens the unit, because the
 * retirement it serves is the whole operation. This one belongs to an operation it does not own:
 * the wiki's page-removal batch deletes a retracted source's pages, its block index and its graph
 * rows as ONE commit (S3 of `odd/tasks/fenced-block-kg-entities.md`), so a version of the same
 * routine that opened a transaction here would commit an entity deletion while the pages it died
 * with were still pending — the split the batch exists to prevent.
 *
 * It is `forgetDocumentRows` and not a statement of its own: the entity half
 * (`retireGraphRowsOnlySupportedBy`) and the edge half (`retireRelationshipsOnlySupportedBy`) are
 * ordered and attributed there, and a second sweep written here would be the drift that routine
 * exists to prevent.
 *
 * @param tx - The caller's transaction, already bound to `stackId`.
 * @param stackId - Stack the source belongs to.
 * @param source - Source identity recorded in `stack_documents.storage_path` at ingest time.
 */
export async function retireSourceGraphRows(tx: DatabaseHandle, stackId: string, source: string): Promise<void> {
  await forgetDocumentRows(tx as unknown as GraphTransaction, stackId, source);
}

/**
 * Describe the embedding backend the active embedding provider resolved.
 *
 * The default for {@link KgDimensionOptions.describeEmbeddingBackend}: this is
 * the provider the wiki dimension embeds with, so its report is the endpoint,
 * credential and model that dimension will actually use.
 *
 * @returns The descriptor, or `undefined` for a provider that reports none.
 * @throws {Error} Whatever the provider factory throws for an unusable provider.
 */
function describeActiveEmbeddingBackend(): EmbeddingBackendDescriptor | undefined {
  return getEmbeddingProvider().describeEmbeddingBackend?.();
}

/** What a backend resolver reported: its descriptor, or why it could not answer. */
interface BackendResolution {
  readonly backend: EmbeddingBackendDescriptor | undefined;
  readonly problem: string | null;
}

/**
 * Ask the injected (or default) resolver for the backend, keeping its MESSAGE
 * when it throws.
 *
 * A stack trace from a provider factory tells an operator nothing about which
 * variable to set, so only the message is kept.
 *
 * @param options - Stack binding carrying the injected resolver, if any.
 * @returns The reported backend, or the resolver's message.
 */
function describeBackend(options: KgDimensionOptions): BackendResolution {
  const describe = options.describeEmbeddingBackend ?? describeActiveEmbeddingBackend;
  try {
    return { backend: describe(), problem: null };
  } catch (error) {
    return {
      backend: undefined,
      problem: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * The backend this run should install, and the reason it cannot run at all.
 *
 * WHY THE PROVIDER IS NOT BUILT WHEN THE KG SIDE CONFIGURED ITSELF: resolving a
 * provider can fail for reasons that have nothing to do with this run — the wiki
 * side's own credential, say — and a deployment already working on its KG-side
 * variables must not start failing because of the wiki side.
 *
 * WHY THE RESOLVER'S FAILURE COMES LAST: when the env-derived rules explain the
 * refusal, that explanation names the variable to set. Only when they are
 * satisfied does the factory's own reason become the useful answer.
 *
 * @param options - Stack binding carrying the injected resolver, if any.
 * @returns The descriptor to install, or the message to raise before any request.
 */
function resolveEmbeddingBackendRun(options: KgDimensionOptions): EmbeddingBackendRun {
  const credentialProblem = findEmbeddingCredentialProblem(kgConfig, process.env);
  if (configuresOwnEmbeddingBackend(process.env)) {
    // Nothing to install, but the width rule still applies: a KG-side key with no
    // provider of its own is still a provider derived from the wiki side.
    return { backend: undefined, problem: credentialProblem ?? modelProblem() };
  }
  const resolution = describeBackend(options);
  if (resolution.backend !== undefined) {
    const run = prepareEmbeddingBackend(resolution.backend, process.env);
    if (run.backend !== undefined || run.problem !== null) return run;
  }
  return {
    backend: undefined,
    problem: credentialProblem ?? resolution.problem ?? modelProblem(),
  };
}

/**
 * The width refusal for the model the KG config would ask for, or `null`.
 *
 * Judged LAST: it presumes a configuration that can embed at all, so a missing
 * credential or a provider that cannot serve embeddings outranks a width worry.
 *
 * @returns The exact message, or `null` when the model may be sent.
 */
function modelProblem(): string | null {
  return findEmbeddingModelProblem(kgConfig.EMBEDDING_MODEL, process.env);
}

/**
 * Describe the chat backend the active CHAT provider resolved.
 *
 * The default for {@link KgDimensionOptions.describeChatBackend}: this is the
 * provider the wiki dimension generates with, so its report is the endpoint,
 * credential and model that dimension will actually use for extraction.
 *
 * @returns The descriptor, or `undefined` for a provider that reports none.
 * @throws {Error} Whatever the provider factory throws for an unusable provider.
 */
function describeActiveChatBackend(): ChatBackendDescriptor | undefined {
  return getProvider().describeChatBackend?.();
}

/** What a chat-backend resolver reported: its descriptor, or why not. */
interface ChatResolution {
  readonly backend: ChatBackendDescriptor | undefined;
  readonly problem: string | null;
}

/**
 * Ask the injected (or default) chat resolver, keeping its MESSAGE when it
 * throws.
 *
 * A stack trace from a provider factory tells an operator nothing about which
 * variable to set, so only the message is kept.
 *
 * @param options - Stack binding carrying the injected resolver, if any.
 * @returns The reported backend, or the resolver's message.
 */
function describeChat(options: KgDimensionOptions): ChatResolution {
  const describe = options.describeChatBackend ?? describeActiveChatBackend;
  try {
    return { backend: describe(), problem: null };
  } catch (error) {
    return {
      backend: undefined,
      problem: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * The chat backend this run should install, and the reason it cannot extract.
 *
 * Same shape and same reasons as {@link resolveEmbeddingBackendRun}: a KG-side
 * configuration already working on its own variables must not start failing
 * because the wiki side cannot resolve one, and when the env-derived rules
 * explain the refusal that explanation names the variable to set, so it outranks
 * the factory's own reason.
 *
 * @param options - Stack binding carrying the injected resolver, if any.
 * @returns The descriptor to install, or the message to raise before any request.
 */
function resolveChatBackendRun(options: KgDimensionOptions): ChatBackendRun {
  const credentialProblem = findExtractionCredentialProblem(kgConfig);
  if (configuresOwnChatBackend(process.env)) {
    return { backend: undefined, problem: credentialProblem };
  }
  const resolution = describeChat(options);
  if (resolution.backend !== undefined) {
    const run = prepareChatBackend(resolution.backend, process.env);
    if (run.backend !== undefined || run.problem !== null) return run;
  }
  return { backend: undefined, problem: credentialProblem ?? resolution.problem };
}

/**
 * The two backend runs this `prepare` may install, or a refusal naming what to set.
 *
 * Judged FIRST, before the ontology read and before any provider call: a missing or partial
 * embedding credential must fail closed with the variable to set, never surface as a
 * provider 401 or a stack trace. The extraction side is judged here too, and still before
 * any request, because a missing chat credential discovered after the embedding calls have
 * been paid for is the same defect in a more expensive place.
 *
 * @param options - Stack binding carrying the injected resolvers, if any.
 * @returns Each half separately, because each is installed around its own call alone.
 * @throws {ConfigValidationError} When either half cannot be resolved.
 */
function resolveBackendRuns(options: KgDimensionOptions): {
  readonly embedding: EmbeddingBackendRun;
  readonly chat: ChatBackendRun;
} {
  const embedding = resolveEmbeddingBackendRun(options);
  if (embedding.problem !== null) throw new ConfigValidationError(embedding.problem);
  const chat = resolveChatBackendRun(options);
  if (chat.problem !== null) throw new ConfigValidationError(chat.problem);
  return { embedding, chat };
}

/**
 * Open the graph database, run `work` in ONE transaction, and close it again.
 *
 * The one place this adapter opens the graph database, so the three callers (the graph write,
 * the forget, and the ledger read the skip makes) cannot disagree about the timeout, the
 * connection override, or whether a failure still closes the client.
 *
 * @param databaseUrl - Resolved connection string.
 * @param work - The statements to run on the transaction's handle.
 * @returns Whatever `work` returned, once the transaction committed.
 */
async function withGraphTransaction<T>(
  databaseUrl: string,
  work: (tx: GraphTransaction) => Promise<T>,
): Promise<T> {
  const client = createClient(databaseUrl, DB_CONNECT_TIMEOUT_SECONDS);
  try {
    return await createDatabase(client).transaction(work);
  } finally {
    await client.end({ timeout: DB_CONNECT_TIMEOUT_SECONDS });
  }
}

/** The transaction handle the vendored database type hands a callback. */
type GraphTransaction = Parameters<typeof forgetDocumentRows>[0];

/**
 * The default reuse reader: the ledger, over a connection this adapter opens and closes.
 *
 * The connection is here rather than in `./chunk-reuse.ts` because opening the graph database
 * is a `@repo/kg` import and the lint ratchet allows no NEW file to hold one; the statements
 * themselves live there.
 */
const REUSE_READER_FROM_LEDGER: ExtractedChunkHashesReader = createLedgerReader(
  async (databaseUrl, work) =>
    await withGraphTransaction(databaseUrl ?? kgConfig.DATABASE_URL, work),
);

/**
 * The extraction this run must pay for: only the chunks whose hash is absent from the ledger.
 *
 * The contract is always passed: it arrives RESOLVED from the conditional default, so a run
 * that named none still sends `open` or `strict` explicitly and the extractor's own default
 * is never what decides this dimension's graph.
 *
 * @param pending - Chunks this source has not been extracted for yet.
 * @param options - Stack binding, for the name the prompt is contextualised with.
 * @param ontology - The declaration to enforce.
 * @param contract - The resolved admission contract for this run.
 * @param chatBackend - The override to install around the call alone.
 * @returns The model's answer, or the empty extraction a fully-reused run carries.
 */
async function extractPendingChunks(
  pending: readonly ChunkResult[],
  options: KgDimensionOptions,
  ontology: Ontology,
  contract: ExtractionContract,
  chatBackend: ChatBackendDescriptor | undefined,
): Promise<ExtractionOutcome> {
  if (pending.length === 0) return NO_CHUNKS_EXTRACTED;
  return await withChatBackend(chatBackend, () =>
    extractGraphFromChunks(pending, options.stackName, ontology, { contract }),
  );
}

/**
 * How a graph finding travels on the dimension port.
 *
 * A graph row has no file, so the finding's SUBJECT — the identity a reader recognises: the type
 * value, or a relationship's type and endpoints — travels in `file`, prefixed with the class it
 * belongs to. Nothing is dropped but `tier`, `engine` and `assumption`: those answer how far to
 * trust the finding, which is a question this dimension already answered by running a
 * deterministic rule, and the port's shape is the wiki's, which has no place for them.
 *
 * `threat` is passed THROUGH and never defaulted here: an absent value means "the default for my
 * severity", and `threatOf` (`@repo/foundation`) is the one place that default is filled. This
 * dimension computes no verdict and names no decision (S4) — the coordinator folds what it is
 * handed.
 *
 * @param findings - What this Stack's lint reported, in its own order.
 * @returns The same findings in the port's shape, in the same order.
 */
function portFindings(findings: readonly KgIdentifiedFinding[]): readonly LintResult[] {
  return findings.map((finding) => ({
    rule: finding.rule,
    severity: finding.severity,
    file: `${finding.class}:${finding.subject}`,
    message: finding.message,
    ...(finding.threat === undefined ? {} : { threat: finding.threat }),
  }));
}

/**
 * How many detectors one Stack lint dispatches, or `undefined` when the registry cannot answer.
 *
 * Guarded, and the guard is NOT protection against a throw from the `@repo/kg` registry: `lint-stack.ts`
 * derives this from the array it walks, so a live binding is a plain number. It protects the ONE case
 * that matters here, MEASURED rather than assumed -- a suite that replaces `@repo/kg` wholesale with a
 * factory omitting this name. Vitest's mock proxy THROWS on an export the factory did not return
 * (`No "KG_LINT_RULES_RUN" export is defined on the "@repo/kg" mock`), it does not answer `undefined`,
 * so removing this `try/catch` failed seven cases across `test/dimensions/kg-dimension.test.ts` and
 * `test/dimensions/kg-core-ontology-flow.test.ts` -- see `odd/tasks/lint-run-ledger.md` L6.
 *
 * A LEDGER ROW IS A REPORT and a report may never be the reason an ingest fails: a read that threw here
 * would fail a commit whose graph rows were already written, turning a `kg` finding-count into a lost
 * ingest. Such a caller gets NO row rather than a fabricated count, and the findings and the report are
 * unaffected.
 *
 * @returns The dispatched-entry count, or `undefined` when it could not be read.
 */
function dispatchedRuleEntries(): number | undefined {
  try {
    return KG_LINT_RULES_RUN;
  } catch {
    return undefined;
  }
}

/**
 * How many rule entries one Stack lint dispatches, for a reader that may not name `@repo/kg`.
 *
 * DERIVED, never written as a number: it answers {@link dispatchedRuleEntries}, which reads the
 * constant `@repo/kg` derives from `LINT_DETECTORS`, the array the Stack lint dispatches. Exposed
 * because the ledger row's
 * `rulesRun` is this dimension's own fact, and a wiki-side consumer (a test under `test/`, which the
 * boundary gate forbids from naming the KG package at all) must compare against the derivation
 * instead of pinning a literal that drifts the first time a detector is added.
 *
 * An ACCESSOR and not a re-exported constant, MEASURED: a module-scope `export const ... =
 * KG_LINT_RULES_RUN` throws for every caller that replaces `@repo/kg` wholesale, because vitest's mock
 * proxy raises on an absent export at ACCESS time -- the same failure the guard above documents.
 */
export const kgDispatchedRuleEntries = dispatchedRuleEntries;

/**
 * Build the graph dimension.
 *
 * @param options - Stack binding and an optional database override.
 */
export function createKgDimension(options: KgDimensionOptions): Dimension {
  return {
    name: "kg",

    async prepare(input: DimensionInput): Promise<PreparedWrite> {
      const backends = resolveBackendRuns(options);
      // Chunk labels carry the source identity only. The authoritative document
      // id does not exist yet — Postgres assigns it during `commit` — and chunks
      // stay in memory, so nothing depends on this placeholder matching a row.
      const chunkLabel = sourceLabel(input.source);
      // Resolved BEFORE embedding: a malformed declaration should fail the run
      // before the expensive half spends a provider call, and it must fail rather
      // than degrade to permissive extraction. The same call resolves the admission
      // contract — explicit, or `open`/`strict` by whether the Stack declared one —
      // so the extraction options and the admission seam below read one decision.
      const { ontology, contract } = await resolveOntology(options);
      // THE MONEY DOOR, and the only place where "refused" is still free: the cap and
      // the detect-only answer are both decided here, before a single request leaves the
      // process. See {@link beforeProviderSpend}.
      const detectOnly = beforeProviderSpend(options, input, chunkLabel);
      if (detectOnly !== undefined) return detectOnly;
      // Installed around this call alone: the override decides the endpoint,
      // credential and model of the requests chunking makes, and is cleared
      // again even when embedding fails.
      const chunks = await withEmbeddingBackend(backends.embedding.backend, () =>
        chunkAndEmbed(input.body, options.stackId, chunkLabel, { title: input.title }),
      );
      // THE SKIP. Chunks this source was already extracted for are not sent again, and the
      // read happens strictly BEFORE the extraction call: a ledger read after the spend
      // would be a report, not a saving. A reader that fails fails the run, because a
      // silent empty set here would look exactly like "nothing was ever extracted".
      const readReuse = options.readExtractedChunkHashes ?? REUSE_READER_FROM_LEDGER;
      // Nothing chunked means nothing to look up, and no reason to open a database.
      const known =
        chunks.length === 0
          ? NOTHING_REUSED
          : await readReuse(options.stackId, input.source, options.databaseUrl);
      const pendingChunks = chunks.filter((chunk) => !known.has(chunk.contentHash));
      // Installed around this call alone, exactly as before: the override decides the
      // extraction endpoint, credential and model, and is cleared again even when
      // extraction throws. A fully-reused run installs nothing.
      const extraction = await extractPendingChunks(pendingChunks, options, ontology, contract, backends.chat.backend);
      // Admission is applied HERE, on what the extraction produced, rather than in the
      // extractor: `strict` is the ONE contract that removes a row, and this is the seam
      // that turns an extraction into this document's rows — the same shared rule the
      // graph's own ingest route applies, never a second copy of it. The value is the one
      // resolved above, so the filter cannot disagree with the schema the model was shown.
      const admitted = admittedExtraction(extraction, contract);
      const handle: KgHandle = {
        documentId: chunkLabel,
        registration: { source: input.source, body: input.body, title: input.title },
        chunks,
        entities: admitted.entities,
        relationships: admitted.relationships,
        rejected: extraction.rejected ?? [],
        failedChunks: extraction.failedChunks ?? 0,
        mangledChunks: extraction.mangledChunks ?? 0,
        schemaViolations: extraction.schemaViolations ?? 0,
        reusedChunks: chunks.length - pendingChunks.length,
        extractedChunks: pendingChunks.length,
        extractedHashes: pendingChunks.map((chunk) => chunk.contentHash),
        ontology,
      };
      return { unchanged: chunks.length === 0, handle };
    },

    async commit(prepared: PreparedWrite): Promise<CommittedWrite> {
      const handle = prepared.handle as KgHandle;
      // THE INGEST'S HALF IS OVER AT THE SOURCE (`odd/tasks/kg-compile-phase.md` S3.b): this
      // dimension's contribution to the ingest transaction is now NOTHING -- the chunking and the
      // extraction happened in `prepare`, which is where the money was already spent, and the graph
      // is the compile phase's. So the commit reports what it prepared and writes no row.
      //
      // It keeps a summary and an idempotency key because the port requires both, and the summary is
      // still true: it describes the work this dimension DID on this document, which is the
      // extraction the compile is about to write. `afterCommit` is absent on purpose -- the
      // assessment bills against a graph, and there is no graph until the compile produced one.
      return {
        idempotencyKey: `kg:${handle.documentId}`,
        summary:
          options.dryRun === true || handle.chunks.length === 0
            ? summaryFor("dry-run", handle)
            : summaryFor("commit", handle),
      };
    },

    /**
     * The KG's own COMPILE phase: the graph write, the lint over it, and the refusal it may reach.
     *
     * ## Why the transaction is opened HERE
     *
     * The ingest's transaction has already committed by the time this runs, and that separation is
     * the feature: `ingest.status` says whether the SOURCE is stored, this phase's status says
     * whether the GRAPH exists, and neither is derived from the other (S6). One transaction, opened
     * by the phase, holding the document registration, the entity and relationship consolidation, the
     * chunk-hash ledger row and the finding read -- so a refusal or a throw rolls the whole graph back
     * and leaves the stored source exactly where it is (S8.a, option (ii)).
     *
     * ## The gate, and the one thing it may refuse
     *
     * The findings are read on THIS transaction (a second snapshot cannot see the rows just written),
     * and the decision is the gate's: `refusalForFindings` folds it over the `kg`-origin findings
     * alone. A refusal throws, and the throw IS the rollback: the graph does not exist, the source
     * still does, and the run is not refused as an ingest -- which is the ingest-side block's own
     * meaning, kept intact one layer down. That meaning is stated here and its SYMBOL is not,
     * because `core/lint/lint-verdict.test.ts` scans this tree's source TEXT for the verdict
     * vocabulary and allows it in the gate module alone.
     *
     * ## What stays outside
     *
     * The assessment. `afterCommit` travels on the returned write and the coordinator invokes it after
     * the projections, with no transaction open -- the billed-call rule (S7), which this move must not
     * break, and which is why the returned write is built only once this transaction has committed.
     */
    async compile(prepared: PreparedWrite, observe: CompilePhaseObservation): Promise<CommittedWrite> {
      const handle = prepared.handle as KgHandle;
      if (options.dryRun === true || handle.chunks.length === 0) {
        // Nothing to write and nothing to judge: a detect-only handle holds no chunks, and an empty
        // one produced no entities. Reported as the dry-run line it always was, and NOT as a graph.
        observe.stage(KG_GRAPH_STAGE);
        observe.stage(KG_DECISION_STAGE);
        return { idempotencyKey: `kg:${handle.documentId}`, summary: summaryFor("dry-run", handle) };
      }
      let findings: readonly LintResult[] = [];
      let rulesRun: number | undefined;
      let lintStartedAt = Date.now();
      await withGraphTransaction(options.databaseUrl ?? kgConfig.DATABASE_URL, async (tx) => {
        // THE STEP BEFORE the work that fills it: `ontology` names the graph write below, which is
        // the ontology section the write fills.
        observe.stage(KG_GRAPH_STAGE);
        // `writeGraphRows` replaces the placeholder with the id Postgres assigned and stamps
        // `extracted_by_model` from the same override the extraction used. The descriptor has to be
        // installed for the WRITE as well: the scope in `prepare` is closed by now, and a row stamped
        // with the configured default names a model that never ran (L15). Re-resolved here rather
        // than carried on the handle, so no credential outlives the call that needed it; `prepare`
        // already refused any unusable backend, so a problem at this point leaves today's env-derived
        // path in place.
        const writeRun = resolveChatBackendRun(options);
        await withChatBackend(writeRun.backend, () => writeGraphRows(tx, options, handle));
        // THE DECISION STEP, reported before the read that performs it, and read on THIS transaction
        // because that is the only snapshot that can see the rows above.
        observe.stage(KG_DECISION_STAGE);
        lintStartedAt = Date.now();
        findings = portFindings(await readFindingsOnTransaction(tx, options.stackId));
        rulesRun = dispatchedRuleEntries();
        // THE GATE, inside the transaction it can undo. `eligibleOf` is asked about findings stamped
        // with THIS dimension's origin, which is every one of them: this phase runs one dimension's
        // linter over one dimension's graph. A wiki-origin finding never reaches this handle at all.
        // The DECISION is the gate's (`refusalForFindings`, `@repo/kg`), not this adapter's: the
        // verdict vocabulary stays confined to the modules `core/lint/lint-verdict.test.ts` names,
        // and what this phase does with the answer is throw its OWN refusal.
        const blocking = refusalForFindings(eligibleOf(findings.map((finding) => ({ ...finding, dimension: "kg" as const }))));
        if (blocking.length > 0) throw new KgCompileRefusal(blocking);
      });
      return {
        // Keyed on the real row id, so the outbox replay targets the same document rather than the
        // label it was prepared under. Read AFTER the transaction, because that is the write which
        // assigns it -- computing it before the write named the placeholder label instead.
        idempotencyKey: `kg:${handle.documentId}`,
        summary: summaryFor("commit", handle),
        findings,
        // The run's OWN account of itself, written HERE because this is the site that knows when the
        // lint started and how many detectors it dispatched. `completed` with no reason, because a
        // stack lint cannot outlive a budget and a throw here fails the compile instead of settling
        // it. ABSENT when the detector count could not be read.
        ...(rulesRun === undefined ? {} : { lintRun: lintRunOf({ dimension: "kg", scope: "corpus", rulesRun }, lintStartedAt, { outcome: "completed", findings: findings.length }) }),
        // THE ASSESSMENT, and the only place on this surface that can run it: it happens AFTER this
        // transaction committed, which is what `afterCommit` IS. The coordinator hands it
        // `{ tx: undefined }`, so the billed request cannot be inside a transaction -- the rule
        // `compile-lint.ts:21` states holds here by construction rather than by discipline.
        afterCommit: afterCommitOf(options, handle),
      };
    },

    async discard(): Promise<void> {
      // `prepare` writes no graph rows, so there is nothing to undo. A `commit`
      // that fails partway is handled by the outbox replay, which re-runs the
      // consolidation under its idempotency key rather than deleting rows.
    },

    async forget(source: string): Promise<void> {
      if (options.dryRun === true) return;
      await deleteGraphRows(options, source);
    },
  };
}
