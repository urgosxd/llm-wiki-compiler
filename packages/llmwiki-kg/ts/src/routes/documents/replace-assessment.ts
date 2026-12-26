/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-assessment.ts
 * @description The post-commit step of `PUT /stacks/:stackId/documents/:documentId`: the semantic
 * contradiction assessment and the classification of the AFFECTED DOCUMENT, run after the
 * replacement's write transaction committed, so the findings appear without a second call.
 *
 * ## Why after the commit, and why the phases are the compile's own
 *
 * The billed assessment runs with NO transaction open, because a transaction held across a vendor
 * call holds its connection and its locks across a network request. The compile answers that with
 * two transactions and the assessment between them (`core/lint/compile-lint.ts`); the replacement's
 * write transaction is already its first, so this step runs the exact remaining three phases:
 *
 * 1. the assessment (`assessCommittedContradictions`) over the change set the write declared, its
 *    neighbourhood read in its own short transaction and closed before the first billed call;
 * 2. the decision stage (`classifySpansStage`, the compiler's own body) over the candidate spans the
 *    committed declaration produced, with nothing open;
 * 3. ONE write transaction (`persistCompileDecisions`) storing the classification, the findings the
 *    assessment reported and the verdicts it recorded — the same seam the compile's tx2 calls, so a
 *    finding is stored with the decisions about the same graph on both paths.
 *
 * Nothing here is a second engine or a second classifier: the rows the replacement wrote are read
 * off the write's own declaration, and every question is asked by the module that owns the rule.
 *
 * ## What absence means, and what a failure means
 *
 * A deployment that configured neither the contradiction engine nor the classifier has nothing to
 * measure: this step writes NOTHING and answers `undefined`, which the route omits from the 200
 * body (the same meaning `undefined` keeps on the wiki dimension's post-commit seam: NOT MEASURED).
 * A configured engine or classifier that FAILED is reported as `{status:"failed", error}` on a 200
 * response — the replacement already committed, so its failure must not turn the answer into a 5xx —
 * and the caught failure is logged beside it. `findingsCreated` is present only when an engine
 * actually ran: an unconfigured engine measured nothing, and an optional field means unknown rather
 * than zero.
 *
 * ## Why the runtimes are resolved INSIDE the guard
 *
 * Both runtimes come from the environment (`classificationRuntime`, `contradictionRuntime`), and
 * READING that environment can itself raise: a malformed JEV value makes `parseJevConfig` throw
 * `JevConfigError` before any client exists. Resolving the factories outside the guard would turn
 * that configuration fault into a 5xx answered AFTER the replacement committed, which is the one
 * shape this step exists to prevent — so the factories are called inside the guarded step, and a
 * deployment whose configuration cannot even be read is reported as the `failed` arm like any other
 * failure of this step. A deployment that configured nothing still answers `undefined` and writes
 * nothing, and the same-hash no-op never reaches this module at all.
 */
import type { ChunkResult } from "../../core/extraction-types.js";
import type { ExtractionOutcome } from "../../core/graph-extraction.js";
import { loadStackCatalog } from "../../core/catalog/stack-catalog.js";
import { graphChangeFromCompile } from "../../core/contradiction/changeset.js";
import { redactEnvSecrets } from "../../core/jev/redact.js";
import type { ContradictionRuntime } from "../../core/lint/contradiction-runtime.js";
import type { PersistedContradictionFindings } from "../../core/lint/contradiction-store.js";
import {
  assessCommittedContradictions,
  CONTRADICTION_ENGINE_UNCONFIGURED,
} from "../../core/lint/semantic-contradiction.js";
import type { ContradictionAssessment } from "../../core/lint/semantic-contradiction.js";
import type { TransactionRunner } from "../../db.js";
import type { ReplaceAssessmentDto, ReplaceAssessmentStatus } from "../../dto.js";
import { buildCandidateSpans } from "../ingest/candidates.js";
import type { ClassificationRuntime } from "../ingest/classify-stage.js";
import { classifySpansStage, persistCompileDecisions } from "../ingest/compile-stages.js";
import { resolveStackOntology } from "../ingest/ontology-contract.js";
import type { ReplacementDeclaration } from "../ingest/replace-extraction.js";

/** The longest failure sentence the 200 body and the server log carry, matching the 5xx log's bound. */
const ERROR_TEXT_LIMIT = 200;

/** Everything the post-commit step reads: what the write declared and what the deployment configured. */
export interface ReplacementAssessmentRequest {
  /** The Stack the replaced document belongs to. */
  readonly stackId: string;
  /** The document whose source was replaced — the finding's provenance and the spans' owner. */
  readonly documentId: string;
  /** How this deployment opens its short transactions. */
  readonly run: TransactionRunner;
  /** What the committed write declared: the change set the assessment judges. */
  readonly declaration: ReplacementDeclaration;
  /** What the replacement extracted: the candidates the classification asks about. */
  readonly extraction: ExtractionOutcome;
  /** The chunks the replacement persisted, in `chunk_index` order. */
  readonly chunks: readonly ChunkResult[];
  /** The Stack's stored `ontology` column, resolved for the antisymmetric declaration. */
  readonly ontology: unknown;
  /**
   * How the deployment resolves the decision runtime, called when the step runs.
   *
   * A factory and not a resolved value: reading the environment can throw (`JevConfigError` on a
   * malformed value), and that throw has to happen inside the guarded step rather than in the route.
   */
  readonly resolveClassification: () => ClassificationRuntime | undefined;
  /** How the deployment resolves the contradiction engine's runtime, called when the step runs. */
  readonly resolveContradictions: () => ContradictionRuntime | undefined;
}

/** The two runtimes one run resolved; either may be unconfigured. */
interface ReplacementRuntimes {
  readonly classification: ClassificationRuntime | undefined;
  readonly contradictions: ContradictionRuntime | undefined;
}

/** The Stack's resolved catalog and version, read once for the two phases that need them. */
type CatalogResolution = Awaited<ReturnType<typeof loadStackCatalog>>;

/** The error message of whatever was thrown, scrubbed and bounded for a public body. */
function boundedMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const scrubbed = redactEnvSecrets(raw, process.env);
  return scrubbed.length > ERROR_TEXT_LIMIT ? `${scrubbed.slice(0, ERROR_TEXT_LIMIT)}…` : scrubbed;
}

/**
 * One `assessment` member: the published status union plus whatever that arm carries.
 *
 * @param status - The arm the measurement landed in, as the DTO publishes it.
 * @param extra - The optional members of that arm; absent ones stay absent.
 * @returns The member in its declared key order.
 */
function assessmentMember(
  status: ReplaceAssessmentStatus,
  extra: Omit<ReplaceAssessmentDto, "status"> = {},
): ReplaceAssessmentDto {
  return { status, ...extra };
}

/**
 * The `failed` member of the 200 body: bounded, scrubbed and logged.
 *
 * @param documentId - The document whose assessment failed, for the log line only.
 * @param error - What was thrown or reported.
 * @returns The member to publish; never raises.
 */
function failedMember(documentId: string, error: unknown): ReplaceAssessmentDto {
  const message = boundedMessage(error);
  console.warn(`[documents.replace] assessment of document ${documentId} failed: ${message}`);
  return assessmentMember("failed", { error: message });
}

/**
 * Resolves both runtimes the moment the step runs; a misconfigured deployment throws HERE.
 *
 * @param request - What the deployment configured, as its factories.
 * @returns The two runtimes, either of which may be `undefined`.
 */
function resolveRuntimes(request: ReplacementAssessmentRequest): ReplacementRuntimes {
  return {
    classification: request.resolveClassification(),
    contradictions: request.resolveContradictions(),
  };
}

/**
 * The 200 member one measurement produced.
 *
 * @param assessment - What the engine reported, or why it reported nothing.
 * @param persisted - How many finding rows the persistence transaction stored.
 * @returns The validated member in its declared key order.
 */
function reportOf(assessment: ContradictionAssessment, persisted: number): ReplaceAssessmentDto {
  if (assessment.kind === "assessed") {
    return assessmentMember("succeeded", { findingsCreated: persisted });
  }
  if (assessment.reason === CONTRADICTION_ENGINE_UNCONFIGURED) {
    return assessmentMember("succeeded");
  }
  return assessmentMember("failed", { error: assessment.detail ?? assessment.reason });
}

/**
 * The assessment of the committed change set, with no transaction held across its billed calls.
 *
 * @param request - What the write declared and the deployment's runtimes.
 * @param runtimes - The resolved runtimes, either of which may be unconfigured.
 * @param catalog - The Stack's resolved catalog: the node rules' vocabulary.
 * @param change - The change set the write reported.
 * @returns What the engine reported, or why it reported nothing.
 */
async function assessmentOf(
  request: ReplacementAssessmentRequest,
  runtimes: ReplacementRuntimes,
  catalog: CatalogResolution,
  change: ReturnType<typeof graphChangeFromCompile>,
): Promise<ContradictionAssessment> {
  const { ontology } = resolveStackOntology(request.ontology);
  return await assessCommittedContradictions(change, {
    run: request.run,
    classVocabulary: catalog.catalog,
    antisymmetricRelationshipTypes: ontology.antisymmetricRelationshipTypes,
    ...(runtimes.contradictions === undefined ? {} : { runtime: runtimes.contradictions }),
  });
}

/**
 * The decision stage and the one persistence transaction: the classification, the findings and the
 * verdicts, committed together.
 *
 * @param request - What the write declared.
 * @param runtimes - The resolved runtimes, either of which may be unconfigured.
 * @param catalog - The Stack's resolved catalog and version.
 * @param change - The change set the assessment judged.
 * @param assessment - What the assessment reported.
 * @returns How many finding rows the transaction stored.
 */
async function persistAssessment(
  request: ReplacementAssessmentRequest,
  runtimes: ReplacementRuntimes,
  catalog: CatalogResolution,
  change: ReturnType<typeof graphChangeFromCompile>,
  assessment: ContradictionAssessment,
): Promise<PersistedContradictionFindings> {
  const spans = buildCandidateSpans({
    documentId: request.documentId,
    extraction: request.extraction,
    chunks: request.chunks,
    identityKeys: request.declaration.identityKeys,
    catalogVersion: catalog.version,
  });
  const stage = await classifySpansStage(spans, catalog.catalog, runtimes.classification);
  return await request.run((tx) =>
    persistCompileDecisions(tx, {
      stackId: request.stackId,
      catalogVersion: catalog.version,
      jevModel: stage.jevModel,
      entityIds: request.declaration.entityIds,
      spans,
      outcome: stage.outcome,
      assessment,
      change,
      documentId: request.documentId,
    }),
  );
}

/**
 * The measurement itself: the three phases the commit left to run.
 *
 * @param request - What the write declared.
 * @param runtimes - The resolved runtimes, at least one of which is configured.
 * @returns The 200 member.
 */
async function measureReplacement(
  request: ReplacementAssessmentRequest,
  runtimes: ReplacementRuntimes,
): Promise<ReplaceAssessmentDto> {
  const catalog = await request.run((tx) => loadStackCatalog(tx, request.stackId));
  const change = graphChangeFromCompile(
    {
      entityIds: request.declaration.entityIds,
      writtenRelationships: request.declaration.writtenRelationships,
    },
    request.stackId,
  );
  const assessment = await assessmentOf(request, runtimes, catalog, change);
  const stored = await persistAssessment(request, runtimes, catalog, change, assessment);
  return reportOf(assessment, stored.persisted);
}

/**
 * Runs the post-replacement assessment and classification of the affected document.
 *
 * Never rejects: the replacement already committed, so a failure of this reporting step — the
 * runtime factories throwing on a malformed JEV value included — is captured as the `failed` arm of
 * the member and logged, never raised into the response or the error handler.
 *
 * @param request - What the write declared and the deployment's runtime factories.
 * @returns The member to publish, or `undefined` when the deployment configured nothing to measure.
 */
export async function assessReplacement(
  request: ReplacementAssessmentRequest,
): Promise<ReplaceAssessmentDto | undefined> {
  try {
    const runtimes = resolveRuntimes(request);
    if (runtimes.classification === undefined && runtimes.contradictions === undefined) {
      return undefined;
    }
    return await measureReplacement(request, runtimes);
  } catch (error) {
    return failedMember(request.documentId, error);
  }
}
