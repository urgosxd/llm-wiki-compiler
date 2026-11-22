/**
 * @file packages/wiki/src/dimensions/review-hold.ts
 * @description S1 and S4: the value a `review` verdict hands to the caller that owns the decisions,
 * so a blocked ingest becomes a QUESTION instead of a dead end — without the coordinator ever
 * writing anything.
 *
 * ## Why this is a port and not a store
 *
 * The coordinator is dimension-agnostic on purpose: it knows `prepare`/`commit`/`discard` and a
 * `PreparedWrite` whose `handle` is `unknown`, and it names no storage. A pending-resolution store
 * does the opposite — it serializes a concrete prepared write, resolves a confined `.llmwiki`
 * directory and writes a file — so putting one inside the coordinator would import the wiki
 * dimension's artifact shape into the layer that must not know it, and would hand the report-only
 * half of the feature a write (S11: the linter classifies, the ingest enforces, the store
 * persists).
 *
 * So the seam is inverted: the coordinator BUILDS the hold out of what it already has (the
 * stamped findings, the derived keys, the prepared handles) and hands it to an injected function
 * that owns the durability. This module is that hold's shape plus the pure builder. It has no IO,
 * no filesystem and no database, and it imports nothing from the `kg` side.
 *
 * ## Why the token comes back and the durability does not
 *
 * S4: "the justification may arrive via api or mcp", so no transaction, no lock and no open handle
 * may survive the blocked response. The hook persists the record and answers with the token that
 * names it; the coordinator awaits that call and only then discards the prepared handles and
 * throws. That ordering is what makes a process restart between the block and the decision lose
 * nothing: the throw is the LAST thing that happens, after the record is already durable.
 *
 * ## Why one hold can carry SEVERAL keys
 *
 * One verdict can refuse an ingest for more than one `HIGH`, and two contradictions are two
 * decisions the human may answer differently. The keys therefore travel as a list in report order
 * with the primary finding's first, deduped: the same contradiction detected twice in one report
 * is ONE decision, and a store keyed on a single key could not express a second one at all.
 */
import { resolutionKey } from "../linter/contradiction-key.js";
import { stampLintFindingIds, type IdentifiedLintResult } from "../linter/finding-id.js";
import { remediationsFor, type FindingRemediation } from "../linter/remediation.js";
import type { LintResult } from "../linter/types.js";
import type { DimensionName, PreparedWrite } from "./types.js";

/**
 * One prepared write held on the human's behalf.
 *
 * `handle` is the same opaque value `commit` receives, and it is deliberately NOT inspected here:
 * this module is dimension-agnostic, so the only party that can turn a handle into JSON is the
 * dimension that produced it. `unchanged` travels beside it because a held write that would change
 * nothing is a different thing to report to the human than one that would.
 */
export interface HeldArtifact {
  /** Which dimension prepared this write. */
  readonly dimension: DimensionName;
  /** True when committing it would change nothing. */
  readonly unchanged: boolean;
  /** The opaque handle `commit` needs; interpreted only by the producing dimension. */
  readonly handle: unknown;
}

/**
 * What one dimension run contributed to the hold.
 *
 * Structural rather than the coordinator's own run record, which is private to that module and
 * mutable: everything a hold needs is the dimension's name and its prepared write, so this names
 * exactly those two and nothing else.
 */
export interface HeldRun {
  readonly dimension: { readonly name: DimensionName };
  readonly prepared: PreparedWrite | null;
}

/** Everything a store needs to make a blocked ingest resolvable, and nothing about how. */
export interface ReviewHold {
  /** The Stack this ingest was writing to; keys and records are scoped to it. */
  readonly stackId: string;
  /**
   * The findings that refused the run, in report order, each carrying its stamped `wf:` id.
   *
   * Stamped, not raw: the id is what the decision's remediation entries name and what the `wf:`
   * fallback resolves on, so a hook that received unstamped findings would have to re-derive
   * identity — a second definition of it (S6).
   */
  readonly findings: readonly IdentifiedLintResult[];
  /**
   * Every key this block is resolved by (S7), deduped, in report order, primary first.
   *
   * A contradiction resolves on its `cck:` key so a later compilation by another source finds the
   * decision; a `HIGH` with no contradiction resolves on its own `wf:` id, because the user is
   * always asked (S1) and a non-contradiction must not become an unresolvable dead end.
   */
  readonly resolutionKeys: readonly string[];
  /** Per-finding text naming the defect and the edit that clears it (S9), in report order. */
  readonly remediation: readonly FindingRemediation[];
  /** One artifact per run that prepared a write, in canonical run order. */
  readonly artifacts: readonly HeldArtifact[];
}

/** What the hook answers with: the token that names the durable record it just wrote. */
export interface ReviewHoldResult {
  /** The pending-resolution token; it identifies the held artifact on the wire. */
  readonly token: string;
}

/**
 * Persist a held block and name it, or fail.
 *
 * Supplied by the caller that owns the store — the only party that can serialize a concrete
 * prepared write and reach durable storage. It must have DURABLY written the record by the time it
 * resolves: the coordinator discards the prepared handles and throws immediately afterwards, so a
 * lazily-persisted record would be lost by exactly the restart S4 is about.
 */
export type HoldForReview = (hold: ReviewHold) => Promise<ReviewHoldResult>;

/**
 * What the refusal carries beside its verdict, so a caller can show and later resolve the block.
 *
 * Derived from {@link ReviewHold} and {@link ReviewHoldResult} rather than re-declared: the token
 * is the hook's answer and the keys and remediation are the hold's own fields, so a second
 * spelling of them would be free to drift from the record on disk.
 */
export type ReviewHoldPending = Pick<ReviewHold, "resolutionKeys" | "remediation"> &
  Pick<ReviewHoldResult, "token">;

/**
 * The key one stamped finding is resolved by.
 *
 * `resolutionKey`'s fallback IS the stamped id — `deriveLintFindingId` over the very occurrence
 * stamping already counted — so the fallback reads the id stamping produced instead of re-counting
 * the ordinal here: a second occurrence counter would be a second definition of identity, and two
 * content-identical findings would collapse onto one key. The ordinal is passed as `0` for the
 * contradiction branch, where `resolutionKey` ignores it by definition.
 *
 * @param stackId - The Stack the report belongs to.
 * @param stamped - One finding, already carrying its id.
 * @returns The `cck:` key for a contradiction, else the finding's `wf:` id.
 */
function keyOf(stackId: string, stamped: IdentifiedLintResult): string {
  if (stamped.contradiction === undefined) return stamped.id;
  return resolutionKey(stackId, stamped, 0);
}

/**
 * Every key a report is resolved by, deduped, in report order.
 *
 * Deduped because one report may detect the same contradiction twice (two pages of one source
 * disagreeing), and that is ONE decision the human has to take, not two. The order is the report's
 * own, so the primary finding's key comes first and a caller reading the list sees the block's
 * main reason before its siblings.
 *
 * @param stackId - The Stack the report belongs to.
 * @param stamped - The report's findings, already identified, in report order.
 * @returns The distinct keys, primary first.
 */
function keysOf(stackId: string, stamped: readonly IdentifiedLintResult[]): readonly string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const finding of stamped) {
    const key = keyOf(stackId, finding);
    if (seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

/**
 * One held artifact per run that has something prepared to hold.
 *
 * A run whose `prepare` produced nothing has no artifact to commit later, so it contributes no
 * entry: an artifact with a `null` handle would be an entry a justify could only fail on.
 *
 * @param runs - Dimensions this ingest touched, in canonical run order.
 * @returns The artifacts, in the same order.
 */
function artifactsOf(runs: readonly HeldRun[]): readonly HeldArtifact[] {
  const artifacts: HeldArtifact[] = [];
  for (const run of runs) {
    if (run.prepared === null) continue;
    const { unchanged, handle } = run.prepared;
    artifacts.push({ dimension: run.dimension.name, unchanged, handle });
  }
  return artifacts;
}

/**
 * Build the hold one `review` verdict hands to its store hook (S1, S4).
 *
 * Pure: it stamps the findings, derives their keys, looks up their remediation text and collects
 * the prepared handles. Nothing is written, nothing is committed and no handle is interpreted
 * here, which is what lets the coordinator stay report-only while a blocked ingest becomes
 * resolvable.
 *
 * @param stackId - The Stack this ingest was writing to.
 * @param findings - The findings that refused the run, in report order.
 * @param runs - Dimensions this ingest touched, in canonical run order.
 * @returns The hold a store can persist; see {@link ReviewHold}.
 */
export function buildReviewHold(
  stackId: string,
  findings: readonly LintResult[],
  runs: readonly HeldRun[],
): ReviewHold {
  const stamped = stampLintFindingIds(stackId, findings);
  return {
    stackId,
    findings: stamped,
    resolutionKeys: keysOf(stackId, stamped),
    remediation: remediationsFor(stackId, stamped),
    artifacts: artifactsOf(runs),
  };
}
