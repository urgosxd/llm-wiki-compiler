/**
 * @file src/dimensions/projections.ts
 * @description The post-commit phase: every dimension's `afterCommit` effect, merged into the facts
 * the coordinator hands back.
 *
 * ## Why this is a module and not a function inside `coordinator.ts`
 *
 * Moved out unchanged when the coordinator hit the house file-size ratchet (`max-lines: 399`) adding
 * the contradiction reports below. Nothing about the phase moved: the scope still carries
 * `tx: undefined`, the effects still merge with `??=` where one value is wanted and as LISTS where
 * each dimension owns its own, and the order is still the run order.
 *
 * ## The two channels, and why they are two
 *
 * {@link AfterCommitEffect.lint} is what a dimension's post-commit LINT found, and it is folded into
 * the job record's counts. {@link AfterCommitEffect.contradictions} is what its post-commit semantic
 * ASSESSMENT judged, and it is carried on a member of its own — a judged contradiction is a disjoint
 * set from the deterministic findings, and counting one with the other would move `findingCount` and
 * the reconciliation that number owes. Merging them into one list here is exactly the defect the
 * separate members exist to prevent.
 *
 * ## A projection failure is not "nothing landed"
 *
 * The transaction committed before any of this runs, so the rows are real. A throw here still
 * propagates, because a caller that received no saved path would otherwise believe the source is on
 * disk. A projection that needs to write rows must say so and join the transaction instead; the one
 * shipped projection writes a file and ignores the scope.
 */
import type {
  AfterCommitContradictionOutcome,
  AfterCommitEffect,
  AfterCommitHooks,
  AfterCommitLintOutcome,
  CommittedWrite,
  CorpusLintRunner,
} from "./types.js";

/** What the phase produced: one path, one write status, and one report per dimension that ran. */
export interface ProjectedReports {
  readonly artifactPath?: string;
  readonly writeStatus?: AfterCommitEffect["writeStatus"];
  readonly lint: readonly AfterCommitLintOutcome[];
  readonly contradictions: readonly AfterCommitContradictionOutcome[];
}

/**
 * Run the post-commit projections and merge what they report.
 *
 * @param runs - Dimensions whose commits reported an `afterCommit` effect.
 * @param lintCorpus - The corpus lint this run may invoke, or absent when the route composed none.
 * @returns The artifact path and write status the projections produced, plus every post-commit lint
 *   and contradiction report they returned, attributed by dimension.
 */
export async function runProjections(
  runs: readonly { readonly committed: CommittedWrite | null }[],
  lintCorpus: CorpusLintRunner | undefined,
): Promise<ProjectedReports> {
  const scope = { tx: undefined };
  // Carried even when absent: `hooks.lintCorpus` then reads `undefined`, and a dimension that would
  // have measured reports itself NOT MEASURED instead of staying silent.
  const hooks: AfterCommitHooks = { lintCorpus };
  let artifactPath: string | undefined;
  let writeStatus: AfterCommitEffect["writeStatus"];
  const lint: AfterCommitLintOutcome[] = [];
  const contradictions: AfterCommitContradictionOutcome[] = [];
  for (const run of runs) {
    const effect = await run.committed?.afterCommit?.(scope, hooks);
    if (effect == null) continue;
    // Two channels, appended to their own lists: see the file header for why they never merge.
    if (effect.lint !== undefined) lint.push(effect.lint);
    if (effect.contradictions !== undefined) contradictions.push(effect.contradictions);
    artifactPath ??= effect.artifactPath;
    writeStatus ??= effect.writeStatus;
  }
  // The two projection fields merge with `??=` because a caller reads ONE artifact path, and the lint
  // reports do NOT: each belongs to the dimension that produced it. Absent and `undefined` are the
  // same claim for those two -- every reader checks for `undefined` -- so they are written plainly.
  return { artifactPath, writeStatus, lint, contradictions };
}
