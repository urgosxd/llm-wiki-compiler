/**
 * @file packages/wiki/src/services/resolution/suppression.ts
 * @description S5 and S10: the filter the ingest service hands the coordinator, so a contradiction a
 * human already justified is not reported again by a later compilation of ANOTHER source.
 *
 * ## Why the filter lives in the service layer and not in the coordinator
 *
 * The coordinator is dimension-agnostic and storage-agnostic: it owns a transaction, a retry and a
 * verdict, and it names no decision. An acceptance store does the opposite — it resolves a confined
 * `.llmwiki` directory, reads a JSON document and answers questions about human decisions — so it
 * cannot be reached from there without teaching the report-only half of the feature what a decision
 * is. This module is the other end of that seam: the ingest service, which already owns the pending
 * store and the project root, supplies it as `suppressResolved`, and the coordinator runs the
 * verdict on whatever comes back.
 *
 * ## Why the CURRENT fingerprint decides, and not the stored one
 *
 * An acceptance records the evidence population it covered (S10). The finding in hand carries the
 * evidence population as it stands NOW, so the comparison is stored-versus-current: equal means the
 * human approved exactly this disagreement and the finding stays silent (S5); different means the
 * evidence has moved since the decision, the acceptance is stale, and the finding re-reports. Reading
 * the record's own value twice, or comparing keys, would answer "was this accepted once" — which is
 * the blanket silence an accept must never become.
 *
 * ## What this module deliberately does NOT do
 *
 * It never writes. Nothing here records a decision, creates a record or touches the wiki: it reads
 * acceptances and filters a list of findings the coordinator already stamped, which is the read-only
 * half of S11's "the linter classifies, the ingest enforces, the store persists".
 *
 * It also never widens a lookup beyond the Stack. `listAcceptances` is asked for ONE Stack's
 * decisions, because the same contradiction key legitimately exists in several Stacks and a decision
 * taken in one says nothing about the other (S7): a cross-stack match would suppress a finding
 * nobody in that Stack ever accepted, with no error and no trace.
 */
import {
  findingEvidenceFingerprint,
  resolutionKeyOf,
  type SuppressResolved,
} from "../../dimensions/review-hold.js";
import type { IdentifiedLintResult } from "../../linter/finding-id.js";
import { acceptanceState, listAcceptances } from "./acceptance-store.js";
import type { AcceptanceRecord } from "./types.js";

/**
 * The suppression hook the ingest service supplies, bound to one project root.
 *
 * @param root - Absolute project root the acceptance document lives under.
 * @returns The filter the coordinator awaits before it computes a verdict.
 */
export function suppressAccepted(root: string): SuppressResolved {
  return (context) => unresolvedOnly(root, context.stackId, context.findings);
}

/**
 * The findings no live acceptance covers, in report order.
 *
 * The decisions are read ONCE for the whole report rather than once per finding: the store is a
 * single document, so a per-finding lookup would read and parse the same file once per finding of
 * every ingest. A damaged document reads as no decisions at all, which makes every finding report —
 * the fail-closed direction, since a filter that guessed "accepted" would silence findings nobody
 * had decided about.
 *
 * @param root - Absolute project root.
 * @param stackId - The Stack the report belongs to.
 * @param findings - The report, already stamped by the coordinator.
 * @returns The findings still to be judged, in the order they arrived.
 */
async function unresolvedOnly(
  root: string,
  stackId: string,
  findings: readonly IdentifiedLintResult[],
): Promise<readonly IdentifiedLintResult[]> {
  // @cite-anchor: unresolved-only
  const decisions = await listAcceptances(root, stackId);
  const kept: IdentifiedLintResult[] = [];
  for (const finding of findings) {
    const record = decisionFor(decisions, resolutionKeyOf(stackId, finding));
    const state = acceptanceState(record, findingEvidenceFingerprint(finding));
    // `stale` and `absent` both re-report: only a decision that covered exactly this evidence
    // population has anything to say about it.
    if (state !== "live") kept.push(finding);
  }
  return kept;
}

/**
 * This Stack's decision about one key, or `null` when there is none.
 *
 * `listAcceptances` already filtered by Stack, so the only remaining question is the key. `null`
 * rather than `undefined` because `acceptanceState` speaks in terms of a record it may not have.
 *
 * @param decisions - The decisions read for this Stack.
 * @param resolutionKey - The `cck:` key, or the `wf:` fallback key, of the finding in hand.
 * @returns The matching decision, or `null`.
 */
function decisionFor(
  decisions: readonly AcceptanceRecord[],
  resolutionKey: string,
): AcceptanceRecord | null {
  return decisions.find((record) => record.resolutionKey === resolutionKey) ?? null;
}
