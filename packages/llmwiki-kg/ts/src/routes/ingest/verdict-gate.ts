/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts
 * @description S1, S3, S4: the KG lint's verdict, decided on its OWN transaction before a
 * compile spends a provider call or writes a row, so a refusal can keep the promise it makes —
 * and can be escaped, because a gate with no exit is worse than no gate.
 *
 * ## Where the decision is made, and why it is not injectable
 *
 * The seam here replaces the READ of the Stack's stored graph, never the decision. It supplies
 * FINDINGS ({@link FindingReader}); the filter that drops the findings this Stack has accepted,
 * and the refold of the verdict over what survives, happen below it in
 * {@link readBoundVerdict} — production code no caller and no test can switch off. A seam that
 * answered a verdict would let the acceptance filter hide behind it, and a test could then pass
 * while production never consulted `kg_finding_acceptances` at all. That is the failure this
 * shape exists to make impossible.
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
 * ## Why an unreadable declaration does not refuse a compile
 *
 * `lintKgStack` throws `OntologyError` when the Stack's stored declaration is present but
 * malformed (`core/lint/lint-stack.ts:116`). That is the right answer for a report — a lint that
 * skipped a declaration it could not read would publish a clean graph it never compared — but it
 * is not evidence about an INGEST. A declaration nobody can parse says nothing about whether a
 * document contradicts the graph, so {@link readBoundVerdict} degrades it to "no verdict
 * available" and the compile proceeds; every other error still propagates untouched. The
 * consequence is stated rather than hidden: for a Stack whose declaration cannot be read, this
 * gate enforces nothing, because it has no verdict to enforce.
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
 * ## Why the refusal is a TYPED error and not a returned sentinel
 *
 * A refusal has to travel from the seam up to the route that owns the HTTP status, and it has to
 * arrive with its payload intact: the caller needs the finding id, the rule, the subject and the
 * sentence a human acts on. A `false` return or a prose `Error` would either lose that payload on
 * the way or force the route to parse a sentence back into fields, so
 * {@link IngestBlockedByVerdict} carries it as {@link VerdictRefusalCause} entries and the route
 * reads them instead of re-deriving them.
 */
import type { LintVerdict } from "@repo/foundation";
import { lintVerdict } from "@repo/foundation";

import { loadAcceptedFindingIds } from "../../core/lint/finding-acceptances.js";
import type { KgIdentifiedFinding } from "../../core/lint/findings.js";
import { lintKgStack } from "../../core/lint/lint-stack.js";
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
 * How a run obtains the findings the Stack's lint produced.
 *
 * A port rather than a direct call so a test can force the blocking tier: no shipped KG rule
 * emits a `HIGH` threat (`lint-stack.ts:95-98`), so it is reachable only from a fixture. The
 * port supplies EVIDENCE, not a decision — the acceptance filter and the refold run below it,
 * unconditionally, so no injected reader can skip them.
 *
 * @param tx - The transaction the read runs in; the caller has bound the tenant on it.
 * @param stackId - The Stack whose stored rows are judged.
 * @returns Every finding that lint run composed, in its own order, each carrying its id.
 */
export type FindingReader = (
  tx: Database,
  stackId: string,
) => Promise<readonly KgIdentifiedFinding[]>;

/**
 * The production read: the findings `lintKgStack` composes, and nothing else from it.
 *
 * @param tx - The transaction the read runs in.
 * @param stackId - The Stack whose stored rows are judged.
 * @returns The findings of that lint run.
 */
export const readStackFindings: FindingReader = async (tx, stackId) =>
  (await lintKgStack(tx, stackId)).findings;

/**
 * Reads one Stack's findings and decides what they mean, inside a fresh tenant-bound transaction.
 *
 * The order is the contract: read the findings, load the ids this Stack has accepted, drop the
 * accepted ones, and fold a verdict over the remainder. The acceptance read is not conditional
 * and not behind the port — a Stack that accepted nothing gets an empty set and the same verdict
 * the unfiltered list decides.
 *
 * The bind is unconditional and precedes the read for the reason in the file header: an unbound
 * read on an RLS table returns nothing, and a gate that refused or admitted based on nothing
 * would be worse than no gate.
 *
 * @param run - How this deployment opens a short transaction.
 * @param readFindings - The port that answers the findings.
 * @param stackId - The Stack named by the request path.
 * @returns What the accepted-filtered findings decide, or `undefined` when the Stack's stored
 *   declaration cannot be read and the gate therefore has no verdict to offer.
 */
export async function readBoundVerdict(
  run: TransactionRunner,
  readFindings: FindingReader,
  stackId: string,
): Promise<StackVerdict | undefined> {
  return run(async (tx) => {
    // A fresh transaction, so the tenant binding has to be made again.
    await bindCallerStack(tx, stackId, null);
    const findings = await findingsOrNothing(tx, readFindings, stackId);
    if (findings === undefined) return undefined;
    const accepted = await loadAcceptedFindingIds(tx, stackId);
    return lintVerdict(findings.filter((finding) => !accepted.has(finding.id)));
  });
}

/**
 * The Stack's findings, or `undefined` when its stored declaration cannot be read.
 *
 * ONLY `OntologyError` is answered with `undefined`: it is the one failure that says the lint
 * could not compare anything, which is a reason to withhold a verdict rather than to refuse an
 * unrelated document. Every other error — a lost connection, a permission failure — is a real
 * fault and keeps travelling.
 *
 * @param tx - The bound transaction the read runs in.
 * @param readFindings - The port that answers the findings.
 * @param stackId - The Stack whose stored rows are judged.
 * @returns The findings, or `undefined` when the declaration is present but malformed.
 */
async function findingsOrNothing(
  tx: Database,
  readFindings: FindingReader,
  stackId: string,
): Promise<readonly KgIdentifiedFinding[] | undefined> {
  try {
    return await readFindings(tx, stackId);
  } catch (error) {
    if (!(error instanceof OntologyError)) throw error;
    return undefined;
  }
}

/**
 * One blocking cause, in the words a caller can act on.
 *
 * The finding's own id, rule, subject and message, and nothing invented: the id is what a
 * further acceptance names, the rule is what a reader filters on, the subject is the row a
 * human edits, and the message is the sentence the rule wrote. No remediation field travels
 * here because no KG rule produces one — `core/lint/findings.ts` declares no counterpart to the
 * wiki's `FindingRemediation`, so a refusal cannot claim to carry what the finding does not
 * have.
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
}

/**
 * The refusal a `review` verdict raises, carrying every cause it was decided by.
 *
 * Typed so the route can tell a block apart from a fault and answer the right status without
 * reading prose, and so a caller inside this process keeps the structured causes instead of the
 * sentence they were rendered into.
 */
export class IngestBlockedByVerdict extends Error {
  /** The blocking findings, in report order, each naming its id, rule, subject and message. */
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
 * finding that caused it, and the two actions that actually end the block. The last part is the
 * actionable half: a caller told only "review" has to run the lint again to learn why, and one
 * told only why would still be stuck. "Accept it or fix the graph" is the whole resolution
 * vocabulary this system has — there is no per-finding remediation to offer, and a held artifact
 * to commit later does not exist on this side (see `odd/tasks/kg-ingest-enforcement.md`, S3).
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
        `${cause.findingId} (${cause.rule}, subject "${cause.subject}"): ${cause.message}`,
    )
    .join("; ");
  return (
    `Refused to compile document ${documentId} in Stack ${stackId}: the Stack's lint verdict ` +
    `is review, so a human must decide before this document is ingested. Nothing was written ` +
    `and no extraction request was sent. Blocking findings: ${named}. To proceed, either accept ` +
    `a blocking finding by id with the accept_finding MCP tool (stackId ${stackId} and that ` +
    `findingId) and compile again, or fix the graph so the finding stops recurring.`
  );
}

/**
 * Projects a blocking finding onto the payload a refusal carries.
 *
 * @param finding - The finding the verdict named as a cause.
 * @returns Its id, its rule, its subject and its message.
 */
function causeOf(finding: KgIdentifiedFinding): VerdictRefusalCause {
  return {
    findingId: finding.id,
    rule: finding.rule,
    subject: finding.subject,
    message: finding.message,
  };
}

/**
 * Refuses a compile whose Stack's verdict wants a human decision.
 *
 * `proceed` and `dismiss` both let the run through: the first says nothing blocks, and the
 * second says a human already ruled. `undefined` also lets it through — it is the answer for a
 * Stack whose declaration cannot be read, where there is no verdict to act on. Only `review` —
 * the decision that means "nobody has ruled yet" — stops it.
 *
 * @param verdict - What the Stack's filtered findings decided, or `undefined` when unreadable.
 * @param stackId - The Stack whose lint decided it.
 * @param documentId - The document about to be compiled.
 * @throws {IngestBlockedByVerdict} When the verdict is `review`.
 */
export function refuseUnlessClear(
  verdict: StackVerdict | undefined,
  stackId: string,
  documentId: string,
): void {
  if (verdict === undefined || verdict.decision !== "review") return;
  throw new IngestBlockedByVerdict(verdict.causes.map(causeOf), stackId, documentId);
}
