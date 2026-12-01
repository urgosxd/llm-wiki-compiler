/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts
 * @description S1, S3, S4: the KG lint's verdict, decided on its OWN transaction before a
 * compile spends a provider call or writes a row, so a refusal can keep the promise it makes —
 * and can be escaped, because a gate with no exit is worse than no gate.
 *
 * ## Where the decision is made, and why it is not injectable
 *
 * The seam here replaces the READ of the Stack's stored graph, never the decision. It supplies
 * FINDINGS ({@link FindingReader}), read by `core/lint/findings-on-transaction.ts`; the filter
 * that drops the findings this Stack has accepted, and the refold of the verdict over what
 * survives, happen below it in {@link readBoundVerdict} — production code no caller and no test
 * can switch off. A seam that answered a verdict would let the acceptance filter hide behind it,
 * and a test could then pass while production never consulted `kg_finding_acceptances` at all.
 * That is the failure this shape exists to make impossible.
 *
 * The READ itself is NOT private to this module, and the reason is visibility rather than taste:
 * a gate that opened its own transaction could only ever see committed state. A lint that has to
 * judge the rows a compile just wrote needs the same read on the transaction that wrote them, so
 * `core/lint/findings-on-transaction.ts` publishes it and this module consumes it. The acceptance
 * filter travels with the read; the verdict stays here, alone, where the confinement pin wants it.
 *
 * ## Why the evaluation has two entry points over one body
 *
 * {@link readBoundVerdict} opens its own short transaction and judges the STORED graph;
 * {@link evaluateVerdictOnTransaction} runs on a transaction the caller already owns and judges the
 * rows visible on it, which is what makes a lint able to read what a compile wrote in that same
 * transaction. They share one body because they are one decision — the same bind, the same
 * accepted-filtered read, the same `not-evaluated` exemption and the same fold. A second copy would
 * be a second definition of what this Stack's verdict is, free to disagree with the first.
 *
 * ## Why the accepted findings are FILTERED and the verdict RECOMPUTED
 *
 * An acceptance is a human's decision about one finding, not a decision about the graph, so the
 * only honest way to apply it is to remove that finding and let the one producer of a verdict
 * (`lintVerdict`, `packages/foundation/src/lint-verdict.ts`) decide again over what is left.
 * Dropping causes from a `review` verdict instead would leave `review` standing with no cause
 * the moment every blocking finding was accepted — a refusal that names nothing and cannot be
 * escaped. `mcp/lint-kg.ts` reports over the same filtered list for the same reason; this is the
 * ingest half of one rule, and the fold is the shared one.
 *
 * ## Why an unreadable declaration does not refuse a compile, and why that exemption is VISIBLE
 *
 * `lintKgStack` throws `OntologyError` when the Stack's stored declaration is present but
 * malformed (`core/lint/lint-stack.ts:127`). That is the right answer for a report — a lint that
 * skipped a declaration it could not read would publish a clean graph it never compared — but it
 * is not evidence about an INGEST. A declaration nobody can parse says nothing about whether a
 * document contradicts the graph, so {@link readBoundVerdict} answers `not-evaluated` with the
 * reason and the compile proceeds; every other error still propagates untouched. The consequence
 * is stated rather than hidden: for a Stack whose declaration cannot be read, this gate enforces
 * nothing, because it has no verdict to enforce.
 * That exemption used to be INVISIBLE: the read answered `undefined`, which travelled as "the
 * compile proceeds" and was indistinguishable from an evaluated `proceed`. The outcome is
 * discriminated now ({@link VerdictOutcome}) and carried on the compile's result, so a caller can
 * tell a decision from the absence of one. `LintVerdict` already makes a block without a cause a
 * type error; this is the same discipline applied to the other wrong state — an enforcement that
 * silently did not happen.
 *
 * ## Why the read gets its own transaction, and why it re-binds the tenant
 *
 * The port is called through the runner the request already carries, never on a bare handle: the
 * compile's other reads and writes are bounded transactions, and a lint read that escaped one
 * would hold a pooled connection with no boundary to release it at. A fresh transaction also
 * means a fresh connection, so `app.stack_id` is NOT set on it — every `lintKgStack` detector
 * queries a FORCE-RLS table, an unbound read matches nothing, and a lint that saw nothing would
 * report a clean graph it never inspected. The bind therefore happens here, exactly as
 * `compile.ts` does it in `finishCompile`.
 *
 * That binding is why the shared read cannot bind for itself: the setting is transaction-scoped,
 * so it belongs to whoever opened the transaction, and a second binding inside the read would be a
 * rival idea of the tenant rather than the same one.
 *
 * ## Why the refusal is a TYPED error and not a returned sentinel
 *
 * A refusal has to travel from the seam up to the route that owns the HTTP status, and it has to
 * arrive with its payload intact: the caller needs the finding id, the rule, the tier the refusal
 * is raised for, the subject and the sentence a human acts on. A `false` return or a prose `Error`
 * would either lose that payload on the way or force the route to parse a sentence back into
 * fields, so {@link IngestBlockedByVerdict} carries it as {@link VerdictRefusalCause} entries and
 * the route reads them instead of re-deriving them.
 *
 * ## Why the cause carries the TIER, and not only the finding's own words
 *
 * A block that does not say which tier it was raised for is a red light with no colour: the
 * sentence said `review`, and a reader could not tell whether a rule declared the blocking class
 * or the gate changed its mind. The tier is also the one field of a cause that is FILLED rather
 * than copied — `threatOf` resolves it, because a finding that declares none takes the default its
 * severity implies and reading the raw field would report `undefined` for every shipped rule.
 */
// @cite-anchor: unreadable-declaration-exemption
import type { LintVerdict, Threat, ThreatBearing } from "@repo/foundation";
import { lintVerdict, threatOf } from "@repo/foundation";

import type { KgIdentifiedFinding } from "../../core/lint/findings.js";
import type { FindingReader } from "../../core/lint/findings-on-transaction.js";
import {
  readFindingsOnTransaction,
  readStackFindings,
} from "../../core/lint/findings-on-transaction.js";
import { OntologyError } from "../../core/ontology.js";
import { bindCallerStack } from "../../core/stack_resolver.js";
import type { Database, TransactionRunner } from "../../db.js";

/**
 * What one Stack's stored graph decides about an ingest.
 *
 * `proceed` lets the compile run; `review` names at least one blocking cause and refuses;
 * `dismiss` is a human decision and also lets the run through, because the two decisions that
 * are not "a human has not ruled yet" both end the question.
 */
export type StackVerdict = LintVerdict<KgIdentifiedFinding>;

/**
 * What one gate read produced: a verdict, or the reason there is none.
 *
 * A discriminated outcome rather than `StackVerdict | undefined`, because the two states mean
 * completely different things and used to be indistinguishable: the absence travelled as "the
 * compile proceeds", exactly like an evaluated `proceed`. An exemption nobody can see is how a
 * gate rots into a no-op that still reports success.
 */
export type VerdictOutcome =
  | { readonly kind: "evaluated"; readonly verdict: StackVerdict }
  | { readonly kind: "not-evaluated"; readonly reason: string };

/**
 * The reason an unreadable declaration yields, spelled once so a caller and a test read the same
 * sentence.
 *
 * It names the cause (`the stored ontology cannot be parsed`), what the gate did about it (nothing:
 * it has no verdict), and the compile's own state (admitted, unevaluated), because those are the
 * three facts an operator needs to tell this apart from a graph that was judged and cleared.
 *
 * @param detail - The parse failure's own message, kept verbatim.
 * @returns The reason a `not-evaluated` outcome carries.
 */
export function unreadableDeclarationReason(detail: string): string {
  return (
    "the Stack's stored ontology is present but cannot be parsed, so this gate has no verdict " +
    `to enforce and admitted the compile unevaluated: ${detail}`
  );
}

/**
 * The finding port and the production reader, re-published here rather than declared here.
 *
 * They live in `core/lint/findings-on-transaction.ts` because that module's read is not this
 * gate's alone any more: a compile holding its own transaction needs the same read on that
 * transaction, and a gate that kept the port private would force a second one. Every existing
 * importer of this module keeps its path, and every one of them gets the one definition.
 */
export { readStackFindings };
export type { FindingReader };

/**
 * Reads one Stack's findings and decides what they mean, inside a fresh tenant-bound transaction.
 *
 * This is the entry point for a caller judging the STORED graph — one that holds no transaction of
 * its own. A caller already inside the transaction that wrote the rows to be judged uses
 * {@link evaluateVerdictOnTransaction} directly, so that the lint sees those rows instead of a
 * different, committed snapshot.
 *
 * @param run - How this deployment opens a short transaction.
 * @param readFindings - The port that answers the findings.
 * @param stackId - The Stack named by the request path.
 * @returns What the accepted-filtered findings decide, or `not-evaluated` with the reason when the
 *   Stack's stored declaration cannot be read and the gate therefore has no verdict to offer.
 */
export async function readBoundVerdict(
  run: TransactionRunner,
  readFindings: FindingReader,
  stackId: string,
): Promise<VerdictOutcome> {
  return run((tx) => evaluateVerdictOnTransaction(tx, readFindings, stackId));
}

/**
 * The same decision, on a transaction the CALLER owns.
 *
 * The order is the contract, and it is one order for both entry points: bind the tenant, read the
 * accepted-filtered findings, fold the verdict over what survives.
 *
 * The bind is unconditional and precedes the read for the reason in the file header: an unbound
 * read on an RLS table returns nothing, and a gate that refused or admitted based on nothing would
 * be worse than no gate. Called on the transaction a compile is writing in, it sees that compile's
 * uncommitted rows — which is the whole point of the entry point existing.
 *
 * @param tx - The caller's transaction; this function binds `app.stack_id` on it.
 * @param readFindings - The port that answers the findings.
 * @param stackId - The Stack whose stored rows are judged.
 * @returns What the accepted-filtered findings decide, or `not-evaluated` with the reason when the
 *   Stack's stored declaration cannot be read and the gate therefore has no verdict to offer.
 */
export async function evaluateVerdictOnTransaction(
  tx: Database,
  readFindings: FindingReader,
  stackId: string,
): Promise<VerdictOutcome> {
  // @cite-anchor: evaluate-verdict-on-transaction
  await bindCallerStack(tx, stackId, null);
  const read = await findingsOrReason(tx, readFindings, stackId);
  if (read.kind === "unreadable") return { kind: "not-evaluated", reason: read.reason };
  return { kind: "evaluated", verdict: lintVerdict(read.findings) };
}

/** What a findings read produced: the findings, or why there are none to fold a verdict over. */
type FindingsRead =
  | { readonly kind: "read"; readonly findings: readonly KgIdentifiedFinding[] }
  | { readonly kind: "unreadable"; readonly reason: string };

/**
 * The Stack's accepted-filtered findings, or the reason its stored declaration could not be read.
 *
 * ONLY `OntologyError` is answered with a `not-evaluated` reason: it is the one failure that says
 * the lint could not compare anything, which is a reason to withhold a verdict rather than to
 * refuse an unrelated document. Every other error — a lost connection, a permission failure — is a
 * real fault and keeps travelling.
 *
 * The acceptance filter runs inside {@link readFindingsOnTransaction}, and the declaration is read
 * before it: a malformed declaration throws out of the finding read, so the acceptance query is
 * never reached on that path — the same order this module had when it held the filter itself.
 *
 * @param tx - The bound transaction the read runs in.
 * @param readFindings - The port that answers the findings.
 * @param stackId - The Stack whose stored rows are judged.
 * @returns The findings, or the reason the declaration is present but malformed.
 */
async function findingsOrReason(
  tx: Database,
  readFindings: FindingReader,
  stackId: string,
): Promise<FindingsRead> {
  try {
    return { kind: "read", findings: await readFindingsOnTransaction(tx, stackId, readFindings) };
  } catch (error) {
    if (!(error instanceof OntologyError)) throw error;
    return { kind: "unreadable", reason: unreadableDeclarationReason(error.message) };
  }
}

/**
 * One blocking cause, in the words a caller can act on.
 *
 * The finding's own id, rule, subject and message, the tier the refusal is raised for, and nothing
 * invented: the id is what a further acceptance names, the rule is what a reader filters on, the
 * subject is the row a human edits, the tier is what makes the block a block, and the message is
 * the sentence the rule wrote. No remediation field travels here because no KG rule produces one —
 * `core/lint/findings.ts` declares no counterpart to the wiki's `FindingRemediation`, so a refusal
 * cannot claim to carry what the finding does not have.
 */
export interface VerdictRefusalCause {
  /** The stamped finding id (`kgf:…`) the report serves, and the only way to accept it. */
  readonly findingId: string;
  /** The rule that produced it, e.g. `kg.contradiction`. */
  readonly rule: string;
  /** What the rule judged: the type value, or a relationship's type and endpoints. */
  readonly subject: string;
  /** What the rule found, in one sentence, naming the subject it judged. */
  readonly message: string;
  /**
   * The tier this block was raised for, as the finding states it.
   *
   * `HIGH` is the only tier a `review` verdict is produced for — `lintVerdict` blocks on nothing
   * else — so this field is what lets a refusal SAY that it is red instead of only that it is a
   * refusal. It is the one field of a cause that is READ rather than copied verbatim from the
   * finding, so it goes through `threatOf` (`@repo/foundation`) — the one door to the axis, which
   * now fills nothing: a finding that declares no tier has none. A cause is by CONSTRUCTION a finding
   * the verdict blocked on, and `blocks` is `threatOf(finding) === "HIGH"`, so the declaration is
   * there and {@link refusalThreatOf} reads it instead of restating the constant.
   *
   * Required, and required rather than optional because a cause that could omit it is exactly the
   * defect this field exists to remove: a refusal carries the tier or it is not a cause this system
   * can produce. The one projection production has always fills it, and the renderer below has no
   * branch for a cause without one — so there is no path on which a red block stays silent about
   * being red, and none on which a tier nobody read could be stated.
   */
  readonly threat: Threat;
}

/**
 * The refusal a `review` verdict raises, carrying every cause it was decided by.
 *
 * Typed so the route can tell a block apart from a fault and answer the right status without
 * reading prose, and so a caller inside this process keeps the structured causes instead of the
 * sentence they were rendered into.
 */
export class IngestBlockedByVerdict extends Error {
  /** The blocking findings, in report order, each naming its id, rule, tier, subject and message. */
  readonly causes: readonly VerdictRefusalCause[];

  /**
   * @param causes - The blocking findings the verdict named, in report order.
   * @param stackId - The Stack whose lint decided the refusal.
   * @param documentId - The document that was not compiled.
   */
  constructor(causes: readonly VerdictRefusalCause[], stackId: string, documentId: string) {
    super(verdictRefusalDetail(causes, stackId, documentId));
    this.name = "IngestBlockedByVerdict";
    this.causes = causes;
  }
}

/**
 * The operator-facing sentence one refusal reports.
 *
 * It states the decision, what it means for this document, what the refusal did NOT do, every
 * finding that caused it — with the TIER that made each one blocking, because a red block has to
 * say that it is red — and the two actions that actually end the block. The last part is the
 * actionable half: a caller told only "review" has to run the lint again to learn why, and one
 * told only why would still be stuck. "Accept it or fix the graph" is the whole resolution
 * vocabulary this system has — there is no per-finding remediation to offer, and a held artifact
 * to commit later does not exist on this side (see `odd/tasks/kg-ingest-enforcement.md`, S3).
 *
 * Nothing the finding is NAMED by moves: the `kgf:` id, the rule and the rule's own sentence are
 * interpolated exactly as they were, because the id is the resolution token a human submits and
 * the sentence is the rule's statement rather than this gate's.
 *
 * What it did NOT do is stated as two different facts, because they no longer coincide: nothing
 * was WRITTEN (the transaction that carried the graph write is rolled back), and the extraction
 * WAS already spent (the gate judges the graph the compile produced, so the provider stage ran
 * first). Told only the first, a caller billed for that extraction would be told nothing was sent.
 *
 * @param causes - The blocking findings the verdict named.
 * @param stackId - The Stack whose lint decided the refusal.
 * @param documentId - The document that was not compiled.
 * @returns The sentence the refusal reports.
 */
export function verdictRefusalDetail(
  causes: readonly VerdictRefusalCause[],
  stackId: string,
  documentId: string,
): string {
  const named = causes
    .map(
      (cause) =>
        `${cause.findingId} (${cause.rule}, ${cause.threat} threat, ` +
        `subject "${cause.subject}"): ${cause.message}`,
    )
    .join("; ");
  return (
    `Refused to compile document ${documentId} in Stack ${stackId}: the Stack's lint verdict ` +
    `is review, so a human must decide before this document is ingested. Nothing was written — ` +
    `the rows this compile produced were rolled back — but the compile's extraction had already ` +
    `run, so this refusal is not free. Blocking findings: ${named}. To proceed, either accept ` +
    `a blocking finding by id with the accept_finding MCP tool (stackId ${stackId} and that ` +
    `findingId) and compile again, or fix the graph so the finding stops recurring.`
  );
}

/**
 * The tier a refusal is raised for: the one the verdict actually blocked on.
 *
 * A cause is by CONSTRUCTION a finding whose declared threat is `HIGH` — `blocks`
 * (`packages/foundation/src/lint-verdict.ts`), the only test a `review` is formed by — so this reads
 * the declaration instead of restating the constant, and a cause can never claim a tier its finding
 * does not carry. Naming no tier is a broken invariant rather than a quiet case: the refusal is loud
 * here, because the alternative is a block that cannot say what it is blocking for.
 *
 * @param finding - The finding the verdict named as a cause.
 * @returns The threat that finding declares.
 * @throws When the finding declares no threat, which cannot be a blocking cause.
 */
function refusalThreatOf(finding: KgIdentifiedFinding): Threat {
  const threat = threatOf(finding);
  if (threat === undefined) {
    throw new Error(`the verdict named ${finding.id} as a cause, and ${finding.rule} declares no threat`);
  }
  return threat;
}

/**
 * Projects a blocking finding onto the payload a refusal carries.
 *
 * @param finding - The finding the verdict named as a cause.
 * @returns Its id, its rule, its subject, its message, and the tier it threatens.
 */
function causeOf(finding: KgIdentifiedFinding): VerdictRefusalCause {
  return {
    findingId: finding.id,
    rule: finding.rule,
    subject: finding.subject,
    message: finding.message,
    // Read, not restated: a cause carries the tier its own finding declares, and the finding that
    // reaches here declared the one `blocks` tested for.
    threat: refusalThreatOf(finding),
  };
}

/**
 * Refuses a compile whose Stack's verdict wants a human decision.
 *
 * `proceed` and `dismiss` both let the run through: the first says nothing blocks, and the
 * second says a human already ruled. `not-evaluated` also lets it through — it is the answer for a
 * Stack whose declaration cannot be read, where there is no verdict to act on. Only an EVALUATED
 * `review` — the decision that means "nobody has ruled yet" — stops it, and the `evaluated` half
 * of that condition is what keeps a reason from being read as a decision.
 *
 * @param outcome - What the Stack's filtered findings decided, or why there is no decision.
 * @param stackId - The Stack whose lint decided it.
 * @param documentId - The document about to be compiled.
 * @throws {IngestBlockedByVerdict} When the outcome is evaluated and its verdict is `review`.
 */
export function refuseUnlessClear(
  outcome: VerdictOutcome,
  stackId: string,
  documentId: string,
): void {
  // @cite-anchor: refuse-unless-clear
  if (outcome.kind !== "evaluated" || outcome.verdict.decision !== "review") return;
  throw new IngestBlockedByVerdict(outcome.verdict.causes.map(causeOf), stackId, documentId);
}

/**
 * The findings a compile's OWN transaction must be refused for, or none.
 *
 * The compiler's `kg` dimension writes a graph and judges it on the SAME transaction, so it needs
 * the decision this module owns and must not restate the fold. `lintVerdict` and the blocking class
 * stay here, which is the confinement `core/lint/lint-verdict.test.ts` pins BY NAME: a dimension
 * that folded the verdict itself was the violation that pin was re-raised for.
 *
 * The caller keeps its own refusal type, so this answers WHICH findings refuse the compile and
 * says nothing about how a caller should report one. Generic over the finding for the same reason
 * `lintVerdict` is: this package names no dimension's finding shape, and the caller's own type
 * travels back to it unchanged.
 *
 * @param findings - The findings the compile's lint produced, already filtered to the ones this
 *   Stack may block on.
 * @returns The blocking findings, in input order; empty means the compile proceeds.
 */
export function refusalForFindings<T extends ThreatBearing>(findings: readonly T[]): readonly T[] {
  const verdict = lintVerdict(findings);
  return verdict.decision === "review" ? verdict.causes : [];
}
