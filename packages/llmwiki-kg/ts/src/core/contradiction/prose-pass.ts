/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/prose-pass.ts
 * @description The DB-aware prose pass: the ONE entry point that reads wiki claim candidates through
 * the injected port, resolves each cited source's `stack_documents.id`, judges the pairs the prose
 * gate keeps, and persists the findings through the existing store path (S2, S3, S5; T5).
 *
 * ## What one pass does, in order
 *
 * 1. It asks `contradictionRuntime(env)` for the engine runtime. A disabled switch or a blank
 *    `TYPESAFE_API_KEY` answers `undefined`, and the pass answers a clean no-op summary
 *    (`engineOff: true`, zero candidates read, zero calls, zero writes) — never an error, and never
 *    a port read or database query for a deployment that configured no engine.
 * 2. It reads the Stack's candidates through the injected `ProseCandidatesPort`, forwarding the
 *    change set it was handed. The gate is the CALLER's: the compile trigger passes
 *    `{ scope: "changed", pageSlugs: [compiled page] }` and the explicit backfill passes
 *    `{ scope: "all" }`. Nothing here invents an "everything" list at compile time.
 * 3. ONE short read transaction on the runner: it reads the stored finding judgements, splits the
 *    candidates into pending and reused, and resolves `documentId` per candidate from LIVE
 *    `stack_documents` rows (`superseded_at is null`, lowest id first) by `storage_path` — the
 *    value chain `wiki.pages.source_identity` = `wiki.source_documents.source_identity` =
 *    `stack_documents.storage_path`. An absent row answers `null`, never an invented id.
 * 4. NO TRANSACTION OPEN: it calls `assessProseCandidates` with the runtime's `client`, `model`
 *    and `config.maxPairs`. A billed vendor call must never run inside an open transaction
 *    (`compile-lint.ts:21`, `committed-graph-assessment.ts:18-27`).
 * 5. A second short write transaction persists the kept findings through
 *    `persistContradictionFindings`, the same store path the KG assessment uses: a re-run upserts
 *    the same row, bumps `runs`, keeps `first_seen_at` and never resets a non-`reported` status.
 *
 * ## Idempotence without re-billing, and the limitation it carries
 *
 * A prose finding's id is derived from the candidate identity tuple (page slug, page line, cited
 * file, line span, `claimHash`) plus the rule, class, subject, message and the fixed `warning`
 * severity — NEVER from the vendor's confidence, classification or explanation (`buildProseFinding`,
 * `core/contradiction/prose-findings.ts`). So the pass derives the id BEFORE any call, through that
 * one builder, and asks the store which ids already exist.
 *
 * A pair whose derived finding id already exists for the Stack is NOT sent to the vendor: its stored
 * judgement (`classification` + `confidence`) is reused and the row is refreshed through the same
 * upsert, so an unchanged corpus re-audited costs ZERO calls and the row's `runs` still counts the
 * re-audit, `first_seen_at` stays, and a human's non-`reported` status is never reset.
 *
 * THE LIMITATION, stated rather than hidden: a pair that produced NO finding (a `SUPPORTED` or
 * `INSUFFICIENT_EVIDENCE` answer, or a `CONTRADICTED` one below the 0.7 floor) leaves NO row, so
 * there is nothing to skip on a later pass and that pair is RE-JUDGED (and re-billed) every time.
 * There is no negative cache in this unit.
 *
 * ## The compile-time hook, and why its failures never fail the compile
 *
 * `withProsePass` composes the prose pass around the after-commit assessment the KG dimension
 * already hands the coordinator, keeping the step's scope contract (the coordinator's `CommitScope`
 * is forwarded unchanged), so the prose trigger runs in the same post-commit step with no caller
 * transaction open. It resolves the runtime itself, opens its own short connection and hands the
 * pass its transaction runner (the pass opens two short transactions and holds none across the
 * billed call, the same pattern `committedAssessmentAfterCommit` uses), feeding the compiled page
 * as the `changed` gate. The assessment's report is returned UNCHANGED. A failure of the prose pass
 * — a provider refusal, a malformed answer, a database hiccup — writes no finding and is swallowed:
 * this runs after the caller's transaction committed, and a reporting extension must never turn a
 * committed compile into a failed run. The explicit backfill route calls
 * `runProseContradictionPass` directly instead, so ITS caller does see a failure.
 */
import { sql } from "drizzle-orm";

import { evidenceFingerprintOfIdentities } from "@repo/foundation";
import type {
  ProseCandidate,
  ProseCandidatesChangeSet,
  ProseCandidatesPort,
} from "@repo/foundation/prose-candidates-port";

import { createClient, createDatabase, createTransactionRunner } from "../../db.js";
import type { Database, TransactionRunner } from "../../db.js";
import type { JevEnv } from "../jev/config.js";
import type { CommittedAssessmentAfterCommit } from "../lint/committed-graph-assessment.js";
import { contradictionRuntime } from "../lint/contradiction-runtime.js";
import type { ContradictionRuntime } from "../lint/contradiction-runtime.js";
import {
  persistContradictionFindings,
  readContradictionFindingJudgements,
} from "../lint/contradiction-store.js";
import type { ContradictionFindingInput, StoredFindingJudgement } from "../lint/contradiction-store.js";
import { assessProseCandidates } from "../semantic/prose-assess.js";
import type { ProseAssessmentOutcome } from "../semantic/prose-assess.js";
import { bindTenant } from "../stack_resolver.js";
import { proseCandidatePairs } from "../semantic/prose-candidates.js";
import type { DroppedByClass } from "./candidates.js";
import { buildProseFinding, PROSE_CONTRADICTED_CLASSIFICATION } from "./prose-findings.js";
import type { ProseJudgement } from "./prose-findings.js";

/** Seconds to wait for a graph connection before giving up, matching the after-commit assessment. */
const DB_CONNECT_TIMEOUT_SECONDS = 10;

/** The tag that keeps a prose finding subject from hashing as another kind of evidence. */
const PROSE_EVIDENCE_KIND = "prose";

/** The explicit whole-Stack change set the backfill audit hands the port. */
export const PROSE_AUDIT_CHANGE_SET: ProseCandidatesChangeSet = { scope: "all" };

/**
 * The placeholder judgement the id derivation is probed with.
 *
 * `buildProseFinding` hashes only the candidate identity and the fixed band (severity `warning`,
 * threat `MEDIUM`); confidence, classification and explanation are never part of the id, so this
 * judgement never reaches a stored row and ANY contradicted judgement answers the same id.
 */
const ID_PROBE_JUDGEMENT: ProseJudgement = {
  classification: PROSE_CONTRADICTED_CLASSIFICATION,
  confidence: 1,
};

/** What one pass may override: its environment and its runtime (for deterministic suites). */
export interface ProsePassOptions {
  /** Environment the runtime is read from when no runtime is injected; defaults to `process.env`. */
  readonly env?: JevEnv | undefined;
  /** The engine runtime, injected when a caller already resolved it (or holds a scripted client). */
  readonly runtime?: ContradictionRuntime | undefined;
}

/** What one pass answers: the candidates it read, the pairs it billed and the findings it kept. */
export interface ProsePassSummary {
  /** The Stack the pass audited. */
  readonly stackId: string;
  /** How many candidates the port returned for the request's change set. */
  readonly candidatesRead: number;
  /** How many pairs this pass actually sent to the client (cache hits and skipped pairs excluded). */
  readonly pairsJudged: number;
  /** How many findings this pass handed the store (newly kept and refreshed from stored rows). */
  readonly findingsKept: number;
  /** `true` when the engine runtime was unconfigured, so nothing was read, judged or written. */
  readonly engineOff: boolean;
}

/**
 * What one pass measured beyond the served summary (S3): pages and claims evaluated, created vs
 * updated findings, pairs the pair ceiling dropped by class, and errors (0 on a settled pass).
 *
 * The prose pass shares the engine's pair ceiling: at most
 * `min(LLMWIKI_CONTRADICTION_MAX_PAIRS, unique pending pairs post-dedupe)` vendor calls per pass,
 * default 200, lowered by configuring `LLMWIKI_CONTRADICTION_MAX_PAIRS`.
 */
export interface ProsePassCounters {
  /** Distinct `pageSlug` values among the candidates the port read. */
  readonly pagesEvaluated: number;
  /** Claim occurrences the port read for the change set. */
  readonly claimsEvaluated: number;
  /** Unique claim x span pairs after `claimHash` dedupe, across all candidates read. */
  readonly pairsDeduped: number;
  /** Pending pairs the pair ceiling removed before any vendor call. */
  readonly pairsDroppedByCap: number;
  /** The dropped pairs split the way `CandidateSelection` reports them; prose pairs are undecidable. */
  readonly droppedByClass: DroppedByClass;
  /** Findings whose derived id was not stored before this pass. */
  readonly findingsCreated: number;
  /** Findings that refreshed an already-stored row (billed or reused). */
  readonly findingsUpdated: number;
  /** Errors captured by a caller driving this pass; a settled pass reports 0. */
  readonly errors: number;
}

/** What the detailed entry point answers: the served summary plus the measured counters. */
export interface ProsePassOutcome {
  readonly summary: ProsePassSummary;
  readonly counters: ProsePassCounters;
}

/** What the compile-time hook needs: the Stack, connection, compiled page and the injected port. */
export interface ProseCompilePassRequest {
  /** The Stack whose compiled page is audited. */
  readonly stackId: string;
  /** The connection the pass opens its short transaction on. */
  readonly databaseUrl: string;
  /** Slug of the page the compile touched, or `null` when the source produced no page. */
  readonly pageSlug: string | null;
  /** The wiki-side port the composition root injected. */
  readonly port: ProseCandidatesPort;
  /** Environment the runtime is read from when none is injected; defaults to `process.env`. */
  readonly env?: JevEnv | undefined;
  /** The runtime, injected by a caller that already resolved one. */
  readonly runtime?: ContradictionRuntime | undefined;
}

/** The empty summary: the engine is off, or the port answered no candidate at all. */
function noOpSummary(stackId: string, engineOff: boolean): ProsePassSummary {
  return { stackId, candidatesRead: 0, pairsJudged: 0, findingsKept: 0, engineOff };
}

/** The zero counters a no-op pass reports. */
function emptyCounters(): ProsePassCounters {
  return {
    pagesEvaluated: 0,
    claimsEvaluated: 0,
    pairsDeduped: 0,
    pairsDroppedByCap: 0,
    droppedByClass: { decidable: 0, undecidable: 0 },
    findingsCreated: 0,
    findingsUpdated: 0,
    errors: 0,
  };
}

/** The outcome for a pass that read, judged and wrote nothing. */
function noOpOutcome(stackId: string, engineOff: boolean): ProsePassOutcome {
  return { summary: noOpSummary(stackId, engineOff), counters: emptyCounters() };
}

/** The runtime this pass runs with: the injected one, or the environment's own decision. */
function runtimeOf(options: ProsePassOptions): ContradictionRuntime | undefined {
  return options.runtime ?? contradictionRuntime(options.env ?? process.env);
}

/**
 * The finding id one candidate derives, without judging it.
 *
 * Reuses `buildProseFinding` instead of re-deriving the message or the hash input: the id hashes
 * the candidate identity tuple and the fixed band only, so the probe judgement cannot change it.
 *
 * @param stackId - The Stack the finding belongs to.
 * @param candidate - The occurrence the finding names.
 * @returns The `kgf:` id a stored row for this occurrence carries.
 */
function proseFindingIdOf(stackId: string, candidate: ProseCandidate): string {
  return buildProseFinding({ stackId, candidate, judgement: ID_PROBE_JUDGEMENT }).id;
}

/** The stored judgement read back when it can refresh a prose row without a vendor call. */
function storedJudgementOf(entry: StoredFindingJudgement | undefined): ProseJudgement | undefined {
  if (entry === undefined || entry.classification !== PROSE_CONTRADICTED_CLASSIFICATION) {
    return undefined;
  }
  if (typeof entry.confidence !== "number") return undefined;
  return { classification: PROSE_CONTRADICTED_CLASSIFICATION, confidence: entry.confidence };
}

/**
 * The Stack's live `stack_documents` rows indexed by `storage_path`, resolving each source identity.
 *
 * Only live rows (`superseded_at is null`) are eligible, so a superseded document that shares a path
 * with its replacement never supplies an id. When two live documents share one path the lowest id
 * wins, so two audits over the same rows answer the same `documentId` for every cited source. A
 * source identity with no live row stays absent from the map and the finding carries
 * `documentId: null`, never an invented id.
 *
 * @param tx - The caller's transaction, tenant-bound by this read.
 * @param stackId - The Stack whose documents are read.
 * @returns `storage_path` to `stack_documents.id`.
 */
async function readDocumentIdsBySourceIdentity(
  tx: Database,
  stackId: string,
): Promise<ReadonlyMap<string, string>> {
  await bindTenant(tx, stackId, null);
  const rows = await tx.execute<{ readonly id: string; readonly storage_path: string }>(sql`
    select id, storage_path
      from stack_documents
     where stack_id = ${stackId}
       and superseded_at is null
     order by id asc
  `);
  const ids = new Map<string, string>();
  for (const row of rows) if (!ids.has(row.storage_path)) ids.set(row.storage_path, row.id);
  return ids;
}

/** The `ev1:` fingerprint of the findings this pass persisted, over their claim subjects. */
function proseEvidenceFingerprint(findings: readonly ContradictionFindingInput[]): string {
  return evidenceFingerprintOfIdentities(
    findings.map((finding) => JSON.stringify([PROSE_EVIDENCE_KIND, finding.subject])),
  );
}

/** Judge the pending candidates with the runtime's client, model and pair ceiling. */
async function judgePending(
  pending: readonly ProseCandidate[],
  stackId: string,
  runtime: ContradictionRuntime,
  documentIdBySourceIdentity: ReadonlyMap<string, string>,
): Promise<ProseAssessmentOutcome> {
  if (pending.length === 0) return { findings: [], judgedPairs: 0 };
  return await assessProseCandidates({
    stackId,
    candidates: pending,
    client: runtime.client,
    model: runtime.model,
    maxPairs: runtime.config.maxPairs,
    documentIdBySourceIdentity,
  });
}

/** Rebuild an already-stored finding from the judgement the row itself keeps. */
function refreshFinding(
  stackId: string,
  candidate: ProseCandidate,
  judgement: ProseJudgement,
  documents: ReadonlyMap<string, string>,
): ContradictionFindingInput {
  return buildProseFinding({
    stackId,
    candidate,
    judgement,
    documentId: documents.get(candidate.citedSourceIdentity) ?? null,
  });
}

/** A candidate whose stored judgement lets a re-run refresh its row without a vendor call. */
interface ReusedCandidate {
  readonly candidate: ProseCandidate;
  readonly judgement: ProseJudgement;
}

/** What the short read transaction establishes before any vendor call. */
interface PassPlan {
  readonly pending: readonly ProseCandidate[];
  readonly reused: readonly ReusedCandidate[];
  readonly documents: ReadonlyMap<string, string>;
  /** Every finding id already stored for the Stack, so created vs updated is measured exactly. */
  readonly storedIds: ReadonlySet<string>;
}

/**
 * One short read transaction: stored judgements, the pending/reused split and the live document ids.
 *
 * @param tx - The transaction the runner handed this phase.
 * @param stackId - The Stack to audit.
 * @param candidates - The candidates the port returned for the change set.
 * @returns The pending candidates, the reused ones and the source-identity document map.
 */
async function planPass(
  tx: Database,
  stackId: string,
  candidates: readonly ProseCandidate[],
): Promise<PassPlan> {
  const stored = await readContradictionFindingJudgements(tx, stackId);
  const pending: ProseCandidate[] = [];
  const reused: ReusedCandidate[] = [];
  for (const candidate of candidates) {
    const judgement = storedJudgementOf(stored.get(proseFindingIdOf(stackId, candidate)));
    if (judgement === undefined) pending.push(candidate);
    else reused.push({ candidate, judgement });
  }
  const documents = await readDocumentIdsBySourceIdentity(tx, stackId);
  return { pending, reused, documents, storedIds: new Set(stored.keys()) };
}

/** Split the kept findings into created and refreshed rows by the ids stored before the pass. */
function findingsSplit(
  kept: readonly ContradictionFindingInput[],
  storedIds: ReadonlySet<string>,
): { readonly created: number; readonly updated: number } {
  let created = 0;
  let updated = 0;
  for (const finding of kept) {
    if (storedIds.has(finding.id)) updated += 1;
    else created += 1;
  }
  return { created, updated };
}

/** Measure the counters from the candidates read, the plan and the findings the pass kept. */
function countersOf(
  candidates: readonly ProseCandidate[],
  plan: PassPlan,
  maxPairs: number,
  kept: readonly ContradictionFindingInput[],
): ProsePassCounters {
  const pendingPairs = proseCandidatePairs(plan.pending).length;
  const dropped = Math.max(0, pendingPairs - Math.max(0, maxPairs));
  const split = findingsSplit(kept, plan.storedIds);
  return {
    pagesEvaluated: new Set(candidates.map((candidate) => candidate.pageSlug)).size,
    claimsEvaluated: candidates.length,
    pairsDeduped: proseCandidatePairs(candidates).length,
    pairsDroppedByCap: dropped,
    droppedByClass: { decidable: 0, undecidable: dropped },
    findingsCreated: split.created,
    findingsUpdated: split.updated,
    errors: 0,
  };
}

/**
 * Run one prose pass on the caller's transaction runner: read, gate, skip, judge, persist, report.
 *
 * The billed phase runs with NO transaction open: a read transaction resolves the stored judgements
 * and document ids, the vendor calls happen between transactions, and a second short transaction
 * persists the findings that survived the gate.
 *
 * @param run - The transaction runner; the pass opens two short transactions on it and holds none
 *   across the billed call.
 * @param stackId - The Stack to audit.
 * @param port - The injected candidate port (the wiki reader in production, the no-op default in a
 *   KG-only deployment).
 * @param changeSet - The gate: `changed` at compile time, `all` for the backfill audit.
 * @param options - Optional environment and runtime overrides.
 * @returns The summary the backfill route serves and the compile hook ignores.
 */
export async function runProseContradictionPass(
  run: TransactionRunner,
  stackId: string,
  port: ProseCandidatesPort,
  changeSet: ProseCandidatesChangeSet,
  options: ProsePassOptions = {},
): Promise<ProsePassSummary> {
  return (await runProseContradictionPassDetailed(run, stackId, port, changeSet, options)).summary;
}

/**
 * Run one prose pass and answer both the served summary and the measured counters (S3).
 *
 * Same phases, billing bound and failure propagation as `runProseContradictionPass`: the legacy
 * entry point delegates here and returns only `summary`, so its shape and the backfill route stay
 * unchanged. The pair ceiling bounds billed calls to `min(maxPairs, unique pending pairs)` and the
 * dropped remainder is reported by class (`droppedByClass`).
 *
 * @param run - The transaction runner; two short transactions and none across the billed call.
 * @param stackId - The Stack to audit.
 * @param port - The injected candidate port.
 * @param changeSet - The gate: `changed` at compile time, `all` for recompile-all and backfill.
 * @param options - Optional environment and runtime overrides.
 * @returns The legacy summary plus the measured counters.
 */
export async function runProseContradictionPassDetailed(
  run: TransactionRunner,
  stackId: string,
  port: ProseCandidatesPort,
  changeSet: ProseCandidatesChangeSet,
  options: ProsePassOptions = {},
): Promise<ProsePassOutcome> {
  const runtime = runtimeOf(options);
  if (runtime === undefined) return noOpOutcome(stackId, true);
  const candidates = await port.read({ stackId, changeSet });
  if (candidates.length === 0) return noOpOutcome(stackId, false);
  const plan = await run((tx) => planPass(tx, stackId, candidates));
  const outcome = await judgePending(plan.pending, stackId, runtime, plan.documents);
  const refreshed = plan.reused.map(({ candidate, judgement }) =>
    refreshFinding(stackId, candidate, judgement, plan.documents),
  );
  const kept = [...outcome.findings, ...refreshed];
  if (kept.length > 0) {
    const fingerprint = proseEvidenceFingerprint(kept);
    await run((tx) => persistContradictionFindings(tx, stackId, kept, fingerprint));
  }
  const summary: ProsePassSummary = {
    stackId,
    candidatesRead: candidates.length,
    pairsJudged: outcome.judgedPairs,
    findingsKept: kept.length,
    engineOff: false,
  };
  return { summary, counters: countersOf(candidates, plan, runtime.config.maxPairs, kept) };
}

/** Run the compile-time pass in its own short transaction, swallowing every failure. */
async function runCompileProsePass(request: ProseCompilePassRequest): Promise<void> {
  const runtime = runtimeOf(request);
  if (runtime === undefined) return;
  const changeSet: ProseCandidatesChangeSet = {
    scope: "changed",
    pageSlugs: request.pageSlug === null ? [] : [request.pageSlug],
  };
  let client: ReturnType<typeof createClient> | undefined;
  try {
    client = createClient(request.databaseUrl, DB_CONNECT_TIMEOUT_SECONDS);
    const run = createTransactionRunner(createDatabase(client));
    await runProseContradictionPass(run, request.stackId, request.port, changeSet, { runtime });
  } catch {
    // A post-commit reporting extension never fails the committed compile; see the file header.
  } finally {
    await client?.end({ timeout: DB_CONNECT_TIMEOUT_SECONDS });
  }
}

/**
 * The commit scope the coordinator hands an after-commit step.
 *
 * Structurally the wiki-side `CommitScope` (`{ tx: unknown }`): the KG package may not import the
 * wiki's port types, and the step only forwards the scope it is handed.
 */
export interface ProsePassCommitScope {
  /** The coordinator hands no transaction to a post-commit step (`tx: undefined`). */
  readonly tx: unknown;
}

/** The after-commit step shape `withProsePass` wraps and returns: the coordinator calls it with a scope. */
export type ProsePassStep = (
  scope?: ProsePassCommitScope,
) => ReturnType<CommittedAssessmentAfterCommit>;

/**
 * Compose the prose pass around an after-commit assessment, for the compile-time trigger.
 *
 * The returned step keeps the wrapped assessment's exact signature: it receives the coordinator's
 * commit scope, forwards it unchanged to the assessment, then runs the prose pass and returns the
 * assessment's own report unchanged.
 *
 * @param assessment - The graph assessment step the coordinator already invokes.
 * @param request - The compiled Stack, page, connection and injected port.
 * @returns A step with the same scope contract that runs the assessment, then the prose pass.
 */
export function withProsePass(
  assessment: ProsePassStep,
  request: ProseCompilePassRequest,
): ProsePassStep {
  return async (scope) => {
    const report = await assessment(scope);
    await runCompileProsePass(request);
    return report;
  };
}
