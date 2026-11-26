/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-policy.ts
 * @description The resolution policy: what this package would RECOMMEND for a stored contradiction,
 * and the one line saying why.
 *
 * ## A proposal, never a decision
 *
 * Nothing here writes, nothing here calls a model, and the resolver never consults it: a machine
 * does not close a disagreement two humans have not settled. The function answers a recommendation
 * and the caller — a human, a review surface, a report — decides what to do with it. That is also
 * why it takes a STORED finding: the only thing it reasons from is how many assessments have seen
 * the disagreement, which is what the row counts in `runs`.
 *
 * ## The three rules, and that they are DEFAULTS
 *
 *   runs >= 3   -> `human_review`          a contradiction that keeps recurring is not one a
 *                                          machine should close; the graph has now disagreed
 *                                          three separate times, so a human has to look
 *   runs === 1  -> `request_more_evidence` one observation is not enough to decide anything
 *   otherwise   -> `mark_disputed`         seen more than once and not yet recurring: the
 *                                          disagreement is real, and marking it disputed is the
 *                                          honest state while it is investigated
 *
 * They are pinned by `contradiction-policy.test.ts` as one table, and they are recorded in
 * `odd/tasks/node-contradiction-engine.md` as CHANGEABLE DEFAULTS rather than as a specification:
 * the thresholds are a judgement about attention, not a fact about the graph, so a human who wants
 * "two sightings is already recurring" moves one constant instead of reopening the design.
 */
import type { ContradictionResolutionStatus, StoredContradictionFinding } from "./contradiction-store.js";

/**
 * How many sightings of one disagreement make it RECURRING.
 *
 * Deliberately NOT exported: it is the policy's one tunable, and the way to move it is to edit this
 * line and the table in `contradiction-policy.test.ts` together, which is a change a reviewer sees
 * in the diff rather than a value a caller can pass and quietly disagree with the tests about.
 */
const RECURRING_RUNS = 3;

/** What the policy recommends for one finding, and the sentence a human reads beside it. */
export interface ResolutionProposal {
  /** The status this policy would record, which the caller is free to ignore. */
  readonly status: ContradictionResolutionStatus;
  /** One line naming the count it reasoned from, so a reader can check the arithmetic. */
  readonly reason: string;
}

/**
 * Recommend a status for one stored finding.
 *
 * Deterministic and total: every `runs` value — zero or negative included, which no writer produces
 * but a hand-edited row may carry — lands on exactly one branch, and the branches are ordered so
 * the recurring case is decided first.
 *
 * @param finding - The stored finding, of which only `runs` is read.
 * @returns The recommended status and its one-line reason.
 */
export function proposeResolution(
  finding: Pick<StoredContradictionFinding, "runs">,
): ResolutionProposal {
  if (finding.runs >= RECURRING_RUNS) {
    return {
      status: "human_review",
      reason: `seen ${String(finding.runs)} times: a contradiction that keeps recurring is one a human has to settle`,
    };
  }
  if (finding.runs === 1) {
    return {
      status: "request_more_evidence",
      reason: "seen 1 time: one observation is not enough evidence to decide, so ask for more",
    };
  }
  return {
    status: "mark_disputed",
    reason: `seen ${String(finding.runs)} times: real and not yet recurring, so record it as disputed`,
  };
}
