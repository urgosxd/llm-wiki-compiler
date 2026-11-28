/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-stages.ts
 * @description The two phase bodies of a compile that touch the decision stage and the store: the
 * classification questions and the transaction that persists their answers.
 *
 * ## Why this module exists: the seam hit its ceiling
 *
 * `compile-chunks.ts` sits against `max-lines: 399` (398 effective lines before
 * `odd/tasks/lint-triggers-the-engine.md`), and that change ADDS a phase contract rather than
 * removing one: the seam now hands its bodies to `core/lint/compile-lint.ts` instead of opening the
 * transactions itself, so the bodies have to be named somewhere. Nothing was compressed and no
 * limit was raised — the two bodies below are MOVED, whole, out of the seam. Every statement of the
 * decision stage and of tx2 is the same statement, in the same order, with the same arguments.
 *
 * ## What lives here, and what deliberately does not
 *
 * 1. the decision stage (`classifyStage`) — the classification questions, asked with NO transaction
 *    open, and the audit section built from whatever they decided;
 * 2. tx2 (`commitStage`) — the classification persistence, the contradiction findings and verdicts
 *    the assessment reported, and the caller's own last step, in ONE transaction.
 *
 * What does NOT live here is the ORDER of those phases or the transaction boundaries around them:
 * that is `core/lint/compile-lint.ts`, which is the point of the change that produced this file. A
 * body here is told which transaction it runs in; it never opens one.
 *
 * The classification and the contradiction write share a transaction on purpose: a caller that
 * writes its own audit blob there keeps it atomic with the decisions that describe it, and a
 * finding is stored with the decisions about the same graph, or not at all.
 */

import type { Database } from "../../db.js";
import { reportedBaseUrl } from "../../core/jev/redact.js";
import type { LintPhaseResults } from "../../core/lint/compile-lint.js";
import { contradictionEvidenceFingerprint } from "../../core/lint/contradiction-evidence.js";
import { persistContradictionFindings } from "../../core/lint/contradiction-store.js";
import type { PersistedContradictionFindings } from "../../core/lint/contradiction-store.js";
import { persistContradictionVerdicts } from "../../core/lint/contradiction-verdict-store.js";
import { buildClassificationAudit, buildUnconfiguredClassificationAudit } from "./audit.js";
import type { ClassificationAudit } from "./audit.js";
import { CLASSIFIER_VERSION, classifySpans, stateCounts } from "./classify-stage.js";
import type { ClassificationOutcome, ClassificationRuntime } from "./classify-stage.js";
import type { CompileChunksRequest, PreparedIngest } from "./compile-chunks.js";
import { persistClassification } from "./persist-classification.js";

/** What the decision phase produced: the decisions, the model they were asked of, and the audit. */
export interface ClassificationStage {
  readonly outcome: ClassificationOutcome | undefined;
  /** The model the decisions were asked of; empty when classification is unconfigured. */
  readonly jevModel: string;
  /** The audit section for this run, in whichever of its two shapes applies. */
  readonly report: ClassificationAudit;
}

/**
 * The decision stage over one prepared document, outside any transaction.
 *
 * @param prepared - What the candidate write produced.
 * @param runtime - The decision client and its configuration.
 * @returns The validated decisions.
 */
async function classifyDocument(
  prepared: PreparedIngest,
  runtime: ClassificationRuntime,
): Promise<ClassificationOutcome> {
  return classifySpans({
    spans: prepared.spans,
    catalog: prepared.catalog,
    runtime,
  });
}

/**
 * The audit section for this run, in whichever of its two shapes applies.
 *
 * It is never absent: a deployment with no credential must be able to learn, from the
 * document it just ingested, that nothing was classified and what that costs a
 * `?type=` filter. The unconfigured shape carries that consequence, plus a structured
 * warning whenever the run actually left candidates undecided.
 *
 * @param outcome - What the decision stage produced, or `undefined` when skipped.
 * @param classification - The runtime, or `undefined` when unconfigured.
 * @param prepared - The run, for the candidate count the warning names.
 * @returns The validated section.
 */
function classificationReport(
  outcome: ClassificationOutcome | undefined,
  classification: ClassificationRuntime | undefined,
  prepared: PreparedIngest,
): ClassificationAudit {
  if (outcome === undefined || classification === undefined) {
    return buildUnconfiguredClassificationAudit({ candidateCount: prepared.spans.length });
  }
  return buildClassificationAudit({
    states: stateCounts(outcome),
    model: classification.config.model,
    baseUrl: reportedBaseUrl(classification.redactedBaseUrl, classification.config.baseUrl),
    catalogVersion: outcome.catalogVersion,
    classifierVersion: CLASSIFIER_VERSION,
  });
}

/**
 * The classification questions, with nothing open: the support questions are already answered, so
 * this asks the decision stage and builds the audit section from whatever it decided.
 *
 * @param prepared - What the candidate write produced.
 * @param classification - The decision runtime, or `undefined` when unconfigured.
 * @returns The decisions, the model, and the audit section for this run.
 */
export async function classifyStage(
  prepared: PreparedIngest,
  classification: ClassificationRuntime | undefined,
): Promise<ClassificationStage> {
  const outcome =
    classification === undefined ? undefined : await classifyDocument(prepared, classification);
  return {
    outcome,
    jevModel: classification?.config.model ?? "",
    report: classificationReport(outcome, classification, prepared),
  };
}

/** What tx2 committed, plus how many finding rows it stored on the way. */
export interface CommitOutcome<TCommitted> {
  readonly committed: TCommitted;
  readonly stored: PersistedContradictionFindings;
}

/** The caller's own last step, declared by the seam's request and injected into tx2 here. */
type CommitWith<TCommitted> = CompileChunksRequest<TCommitted>["commitWith"];

/**
 * tx2, in the transaction the orchestrator opened: the classification, the findings the assessment
 * reported, and the caller's last step, in ONE transaction — a finding is stored with the
 * decisions about the same graph, or not at all.
 *
 * What `run` hands back is exactly what tx2 COMMITTED, so the number of finding rows it stored
 * travels on the RETURN VALUE rather than through a variable assigned inside the callback: the two
 * are different facts, and a caller that read only the committed value would know a block was
 * opened and not which one.
 *
 * @param tx - The transaction the orchestrator opened for this phase.
 * @param phases - What the phases above produced; `prepared` carries this request's own params.
 * @param commitWith - The caller's last step, run inside this transaction.
 * @returns What the caller's step answered, and what the finding write reported.
 */
export async function commitStage<TCommitted>(
  tx: Database,
  phases: LintPhaseResults<PreparedIngest, ClassificationStage>,
  commitWith: CommitWith<TCommitted>,
): Promise<CommitOutcome<TCommitted>> {
  const { prepared, assessment, between, change } = phases;
  const { params } = prepared;
  await persistClassification(
    tx,
    {
      stackId: params.stackId,
      catalogVersion: prepared.catalogVersion,
      classifierVersion: CLASSIFIER_VERSION,
      jevModel: between.jevModel,
    },
    prepared.entityIds,
    prepared.spans,
    between.outcome,
  );
  // An empty list writes nothing and touches no row: what "not assessed" and "assessed, clean"
  // both have to look like on this table.
  const assessed = assessment.kind === "assessed" ? assessment : undefined;
  const stored = await persistContradictionFindings(tx, params.stackId, assessed?.findings ?? [], contradictionEvidenceFingerprint(change), params.docId);
  // Every BILLED evaluation gets its row in THIS transaction, a withheld one included, so a
  // rollback loses the audit trail with the findings it describes and the two cannot disagree.
  await persistContradictionVerdicts(tx, params.stackId, assessed?.verdicts ?? []);
  return { committed: await commitWith(tx, prepared, between.report), stored };
}
