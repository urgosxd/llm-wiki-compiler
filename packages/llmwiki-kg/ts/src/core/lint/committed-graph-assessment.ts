/**
 * @file packages/llmwiki-kg/ts/src/core/lint/committed-graph-assessment.ts
 * @description The post-commit semantic assessment as a CALLABLE seam: the engine over one
 * compile's change set, its findings stored, and nothing held open across the billed request.
 *
 * ## Why this exists, and why it lives HERE
 *
 * The engine used to run on ONE surface — the graph's own compile route, through
 * `core/lint/compile-lint.ts` — so an ingest that writes through the dimensions port (the async
 * job, the MCP `ingest_source`) judged the change set NOWHERE and reported nothing about it.
 *
 * The compiler's `kg` dimension needs to run the same assessment after its commit, and it cannot
 * import this package's internals: the topology keeps `wiki <-> kg` closed, and the boundary ratchet
 * counts every `@repo/kg` specifier per file. So the orchestration lives with the engine it
 * orchestrates and is published through the barrel as ONE function — the same direction the corpus
 * lint takes, where the caller composes a capability and the dimension decides when to invoke it.
 *
 * ## No transaction is open across the billed call, and that is structural
 *
 * `compile-lint.ts:21` states the rule the compile route keeps: the billed assessment runs with NO
 * transaction open, because a transaction held across a network request holds its connection and its
 * locks for the whole round trip (S44). Here it is a property of the seam rather than a discipline:
 *
 *   1. the neighbourhood read the engine performs opens ONE short transaction on the runner and
 *      closes it before the first request;
 *   2. the persistence of the findings it kept is a second, separate write transaction.
 *
 * A caller passes the change set and a connection string; the two transactions are this module's, and
 * no phase of it can hand the engine a transaction it opened itself.
 *
 * ## What a caller learns, and what absence means
 *
 * A report is answered only when the engine RAN and produced a result, or when it could not and the
 * cause class is known. An unconfigured deployment (`contradictionRuntime()` answering `undefined`)
 * and a graph this seam could not even connect to answer `undefined` — NOT MEASURED, never "the graph
 * disagrees nowhere". Every OTHER failure answers the `failed` arm of
 * {@link CommittedGraphAssessmentReport}, carrying the cause class its reason names: a vendor that
 * refused the credential, one that outlived its budget, an exhausted ceiling, or a step of this seam
 * that could not complete. A caller that receives `{ findings: [] }` instead is receiving a
 * measurement ("judged and clear"), which is a different claim and is spelled differently on purpose.
 *
 * ## A failure here never fails the caller's commit
 *
 * This runs AFTER the caller's transaction committed, so its rows are real. Throwing would turn a
 * committed write into a failed ingest over a reporting extension, so both the connection and the
 * assessment are guarded — and a guarded failure is REPORTED as such rather than answering silence
 * that a reader cannot tell from a clean graph.
 */
import type { Database } from "../../db.js";
import { createClient, createDatabase, createTransactionRunner } from "../../db.js";
import { contradictionEvidenceFingerprint } from "./contradiction-evidence.js";
import { persistContradictionFindings } from "./contradiction-store.js";
import type { OpenContradictionBlock } from "./contradiction-store.js";
import { contradictionRuntime } from "./contradiction-runtime.js";
import type { ContradictionRuntime } from "./contradiction-runtime.js";
import { assessCommittedContradictions } from "./semantic-contradiction.js";
import { CONTRADICTION_ENGINE_UNCONFIGURED } from "./semantic-contradiction.js";
import { failureReasonOf } from "./assessment-failure-cause.js";
import type { ContradictionFindingRecord } from "./semantic-contradiction.js";
import type { TransactionRunner } from "../../db.js";
import { graphChangeFromCompile } from "../contradiction/changeset.js";
import type { CompileChangeInput } from "../contradiction/changeset.js";
import type { NodeClassVocabulary } from "../contradiction/node-candidates.js";
import { defaultOntology } from "../default_ontology.js";
import type { Threat } from "@repo/foundation";

/** Seconds a graph connection may take to establish, matching the compiler dimension's own path. */
const DB_CONNECT_TIMEOUT_SECONDS = 10;

/**
 * One judged contradiction, as a report carries it: the fields a list renders and nothing else.
 *
 * A projection of the engine's own record, never a re-derivation. `message` already quotes BOTH
 * stored assertions verbatim (`statementOf` of each edge, sorted by code unit), so this seam neither
 * parses it apart nor builds a second sentence a reader would have to reconcile with the stored one.
 * `subject` is the pair's order-independent candidate key — the identity the two assertions share.
 */
export interface CommittedContradictionFinding {
  /** The stable `kgf:` id of the stored row, and the handle a resolver names it by. */
  readonly findingId: string;
  /** The rule that raised it: `kg.semantic-contradiction` or a node rule. */
  readonly rule: string;
  /** The identity a reader recognizes: the subject the two assertions share. */
  readonly subject: string;
  /** The judged sentence, quoting both stored assertions. */
  readonly message: string;
  /** The blocking class the judgement declared. This engine answers `HIGH` or `MEDIUM`. */
  readonly threat: Threat;
}

/**
 * An assessment that RAN: the findings it kept, and the blocks a grave one left OPEN.
 *
 * The two travel together because they are one run. A finding with no block is not "not blocking" —
 * it may be a `MEDIUM`, or a `HIGH` a human already answered — so a reader pairs them by `findingId`
 * rather than reading the block list as a severity axis.
 */
export interface CommittedGraphAssessmentFindings {
  /** The engine ran to a result. Empty lists here mean judged and CLEAR, never "not looked at". */
  readonly status: "evaluated";
  /** Every finding the assessment kept. An empty list means judged and CLEAR. */
  readonly findings: readonly CommittedContradictionFinding[];
  /** The open blocks of its grave judgements; empty when nothing is waiting for a human. */
  readonly openBlocks: readonly OpenContradictionBlock[];
}

/**
 * An assessment that could not produce a judgement, and the cause class that stopped it.
 *
 * A separate arm rather than an empty findings list, because the two are opposite facts about the
 * same graph: `evaluated` with nothing is a VERIFIED clear, and this is a graph nobody looked at.
 * `reason` is one bounded line naming the class — never a stack and never vendor text (see
 * `assessment-failure-cause.ts`).
 */
export interface CommittedGraphAssessmentFailure {
  /** No judgement was produced. The lists this report would carry do not exist. */
  readonly status: "failed";
  /** One bounded line naming the cause class: `credentials`, `timeout`, `provider-error`, etc. */
  readonly reason: string;
}

/**
 * What one assessment answers: the judgement it produced, or why it produced none.
 *
 * `undefined` — the absence of either arm — keeps its meaning: NOT MEASURED, because the deployment
 * configured no engine or this seam could not reach the graph at all. A CONFIGURED engine that failed
 * is the `failed` arm, so "nobody told me" is no longer an answer this seam can give about a failure.
 */
export type CommittedGraphAssessmentReport =
  | CommittedGraphAssessmentFindings
  | CommittedGraphAssessmentFailure;

/** What one assessment needs: whose graph, what changed, the vocabulary, and the runtime. */
export interface CommittedGraphAssessmentRequest {
  /** The Stack whose graph was written. */
  readonly stackId: string;
  /** The document row this compile produced, when the write assigned one. */
  readonly documentId?: string;
  /** What the write touched: folded entity name to row id, and how many relationships it wrote. */
  readonly change: CompileChangeInput;
  /**
   * The Stack's resolved declaration, which the node rules judge classes against.
   *
   * Optional like the engine's own deps: absent means the class rules are not evaluated, which is
   * honest for a caller holding no vocabulary — and an `Ontology` satisfies it as-is.
   */
  readonly classVocabulary?: NodeClassVocabulary | undefined;
  /**
   * The Stack's declared antisymmetric relationship types, when the caller holds them.
   *
   * Explicit list wins. Absent, the effective ontology answers: `defaultOntology()` when no
   * `classVocabulary` was handed (so the default's `PRECEDES` applies), or the vocabulary's own
   * declaration when it carries one; an explicit vocabulary without an antisymmetric list declares no axiom.
   */
  readonly antisymmetricRelationshipTypes?: readonly string[] | undefined;
  /** The graph connection this deployment writes to, used only when the caller owns no runner. */
  readonly databaseUrl: string;
  /** The engine's runtime, or `undefined` when this deployment configured none. */
  readonly runtime: ContradictionRuntime | undefined;
  /**
   * How a short transaction opens, when the caller already owns one.
   *
   * Production omits it: this module opens the connection and both transactions. It exists so a
   * suite can hand in the fixture database's runner, which is the only way to observe that no
   * transaction is open while the vendor is called.
   */
  readonly run?: TransactionRunner;
}

/**
 * Project one engine record onto the shape a report carries.
 *
 * @param finding - One finding the assessment kept.
 * @returns Its wire shape.
 */
function portFinding(finding: ContradictionFindingRecord): CommittedContradictionFinding {
  return {
    findingId: finding.id,
    rule: finding.rule,
    subject: finding.subject,
    message: finding.message,
    threat: finding.threat,
  };
}

/**
 * Assess one committed change set and store its findings.
 *
 * Pure orchestration: the engine decides what a contradiction is, the store decides how one is
 * written, and this function only sequences them with the transaction boundaries the file header
 * states.
 *
 * @param request - The change set, the vocabulary, the runtime and the runner.
 * @returns The findings and the blocks still waiting for a human, or `undefined` when nothing was
 *   measured (see the file header). Never rejects.
 */
export async function assessCommittedGraphChange(
  request: CommittedGraphAssessmentRequest,
): Promise<CommittedGraphAssessmentReport | undefined> {
  if (request.run !== undefined) return await guarded(request, request.run);
  // The connection is opened HERE and closed in the `finally`, so a vendor failure still releases it
  // and a failure to connect still answers NOT MEASURED.
  let client: ReturnType<typeof createClient> | undefined;
  try {
    client = createClient(request.databaseUrl, DB_CONNECT_TIMEOUT_SECONDS);
    return await guarded(request, createTransactionRunner(createDatabase(client)));
  } catch {
    return undefined;
  } finally {
    await client?.end({ timeout: DB_CONNECT_TIMEOUT_SECONDS });
  }
}

/**
 * The shape a caller's post-commit step answers: the report, stamped with the dimension that made it.
 *
 * `dimension` is minted HERE and not by the caller because this report IS the `kg` dimension's own
 * judgement; a caller that had to add the stamp would be re-stating a fact this module knows.
 */
export type CommittedAssessmentContradictions =
  | (CommittedGraphAssessmentFindings & { readonly dimension: "kg" })
  | (CommittedGraphAssessmentFailure & { readonly dimension: "kg" });

/** What the post-commit step resolves to, or `undefined` when nothing was measured. */
export type CommittedAssessmentAfterCommit = () => Promise<
  { readonly contradictions: CommittedAssessmentContradictions } | undefined
>;

/**
 * Build the post-commit step for one compile, so a caller can hand it straight to its own hook.
 *
 * The returned function opens its own connection and both transactions when it runs, which is what
 * keeps the billed request outside every transaction: the caller invokes it AFTER its commit, with no
 * handle to give it.
 *
 * @param request - The change set, the vocabulary, the Stack and the connection it writes to.
 * @returns A step that assesses when called, and answers NOT MEASURED only when nothing was asked.
 */
export function committedAssessmentAfterCommit(
  request: Omit<CommittedGraphAssessmentRequest, "run" | "runtime">,
): CommittedAssessmentAfterCommit {
  return async () => {
    const report = await assessCommittedGraphChange({
      ...request,
      runtime: contradictionRuntime(),
    });
    return report === undefined ? undefined : { contradictions: { dimension: "kg", ...report } };
  };
}

/**
 * The effective antisymmetric declaration for one assessment request.
 *
 * The request's explicit list wins. Absent, the ontology the request actually judges against
 * answers: the default ontology when no vocabulary was handed (so its `PRECEDES` applies), or a
 * handed ontology's own declaration; an explicit vocabulary that carries no such field declares no
 * axiom, which is the empty list rather than the default's.
 *
 * @param request - The assessment request.
 * @param vocabulary - The effective vocabulary the request resolves to.
 * @returns The relationship types the unordered candidate pass may pair.
 */
function effectiveAntisymmetricTypes(
  request: CommittedGraphAssessmentRequest,
  vocabulary: NodeClassVocabulary,
): readonly string[] {
  if (request.antisymmetricRelationshipTypes !== undefined) {
    return request.antisymmetricRelationshipTypes;
  }
  const declared = (vocabulary as { readonly antisymmetricRelationshipTypes?: readonly string[] })
    .antisymmetricRelationshipTypes;
  return declared ?? [];
}

/**
 * Run {@link assessOn}, turning a failure of THIS seam's own steps into a reported failure.
 *
 * The catch is not allowed to answer silence any more. A throw here comes from the projection or the
 * store write — the judgement may well exist — and `undefined` would read to every consumer as "no
 * engine configured", which is the one confusion the status exists to end. `assessOn`'s OWN
 * not-measured answers still pass through untouched: only a throw is a failure.
 *
 * @param request - What to assess.
 * @param run - How a short transaction opens.
 * @returns The report, or the failure this seam could not complete.
 */
async function guarded(
  request: CommittedGraphAssessmentRequest,
  run: TransactionRunner,
): Promise<CommittedGraphAssessmentReport | undefined> {
  try {
    return await assessOn(request, run);
  } catch {
    return { status: "failed", reason: failureReasonOf("assessment-failed") };
  }
}

/**
 * The assessment itself, on a runner this function may own.
 *
 * @param request - What to assess.
 * @param run - How a short transaction opens.
 * @returns The report, the failure it could not complete, or `undefined` when nothing was measured.
 */
async function assessOn(
  request: CommittedGraphAssessmentRequest,
  run: TransactionRunner,
): Promise<CommittedGraphAssessmentReport | undefined> {
  const change = graphChangeFromCompile(request.change, request.stackId);
  const vocabulary = request.classVocabulary ?? defaultOntology();
  const assessment = await assessCommittedContradictions(change, {
    run,
    ...(request.runtime === undefined ? {} : { runtime: request.runtime }),
    classVocabulary: vocabulary,
    antisymmetricRelationshipTypes: effectiveAntisymmetricTypes(request, vocabulary),
  });
  if (assessment.kind !== "assessed") {
    // NOT MEASURED is reserved for the deployment that asked nothing: an unconfigured engine is a
    // fact about the environment and absence already states it. Every OTHER arm produced no
    // judgement over a diff this deployment DID wire, and answering silence for it is the residue
    // this status closes.
    if (assessment.reason === CONTRADICTION_ENGINE_UNCONFIGURED) return undefined;
    return { status: "failed", reason: failureReasonOf(assessment.cause ?? "assessment-failed") };
  }
  const closed =
    assessment.findings.length === 0
      ? { persisted: 0, openBlocks: [] as readonly OpenContradictionBlock[] }
      : await run((tx: Database) =>
          persistContradictionFindings(
            tx,
            request.stackId,
            assessment.findings,
            contradictionEvidenceFingerprint(change),
            request.documentId,
          ),
        );
  return {
    status: "evaluated",
    findings: assessment.findings.map(portFinding),
    openBlocks: closed.openBlocks,
  };
}
