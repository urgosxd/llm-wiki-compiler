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
 *
 * ## Why the SYMMETRIC seam lives here too
 *
 * S5 asks that a resolved contradiction stop being reported, so the coordinator needs a second hook
 * beside the hold: a FILTER that removes the findings a human already decided. It is declared in
 * this module for the same reason the hold is — both are the coordinator's ports to the party that
 * owns storage — and it exists so the coordinator never learns what an acceptance is. The two
 * derivations a filter needs (the key a stamped finding resolves by, and the fingerprint it stands
 * on RIGHT NOW) are the ones this module already performs for the hold, exported rather than
 * re-derived, because a second definition of either would be free to disagree with the record the
 * human actually signed.
 */
import { evidenceFingerprint, resolutionKey } from "../linter/contradiction-key.js";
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
  /**
   * The `ev1:` fingerprint of the evidence each key stands on (S10), aligned index for index with
   * {@link ReviewHold.resolutionKeys}.
   *
   * Captured HERE, at block time, because a justify must never re-run the lint to find it out:
   * recomputing it later would mean classifying findings again, which is the compile S11 forbids.
   * The value travels into the pending record and, on justify, into the acceptance verbatim, so the
   * human's decision covers exactly the evidence the human was shown.
   *
   * A key derived from a finding that names no contradiction carries
   * {@link NO_CONTRADICTION_EVIDENCE_FINGERPRINT}: S10 fingerprints a CONTRADICTION's evidence, and
   * a `wf:` fallback has none to fingerprint. The sentinel is the empty string so it can never be
   * mistaken for a fingerprint, and the resolution action is what turns it into a real value when a
   * fallback decision is recorded.
   */
  readonly evidenceFingerprints: readonly string[];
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
 * What a filter is handed: the Stack, and its report with every finding already identified (S6).
 *
 * Stamped findings and not raw ones, because the filter's whole question is "was this decided"
 * and the answer is looked up by IDENTITY — the `cck:` key a contradiction resolves by, or the
 * `wf:` id of a finding that names none (S7). A hook handed unstamped findings would have to
 * re-derive identity, which would be a second definition of it.
 */
export interface SuppressionContext {
  /** The Stack the report belongs to; decisions are looked up inside it and no other. */
  readonly stackId: string;
  /** The report, in its own order, each finding carrying the id stamping gave it. */
  readonly findings: readonly IdentifiedLintResult[];
}

/**
 * Remove the findings a human has already resolved, and answer with the rest (S5).
 *
 * Supplied by the caller that owns the acceptance store: the coordinator is storage-agnostic and
 * names no decision, so the party that can read one is the party that answers. It must not WRITE,
 * commit or classify anything — it reads decisions that already exist and filters a list. It answers
 * with findings, and the coordinator reconciles that answer with its own stamped report by the
 * stable `id` each finding carries (never by object identity), so a hook may hand back copies.
 *
 * What it may NOT do is invent an origin: a survivor that names no finding of the report carries no
 * `dimension`, and a finding whose origin cannot be stated can never form a blocking verdict.
 */
export type SuppressResolved = (
  context: SuppressionContext,
) => Promise<readonly IdentifiedLintResult[]>;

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
 * Exported because the suppression seam must answer the SAME question for the same finding: a
 * filter that derived a key of its own could disagree with the record a justify wrote, and the
 * disagreement would be invisible — the finding would simply re-report.
 *
 * ## The wiki-side exclusion point, and why the branch is still here
 *
 * The guard below is where the wiki's origin rule is enforced at resolve time: a wiki finding names
 * no contradiction, so it resolves on its own `wf:` id and never on a `cck:` key. That is the
 * human's rule in one line — contradictions are `HIGH`, only the KG may report `HIGH`, so they are
 * DISABLED for the wiki and ENABLED for the KG — and `./linter/contradiction-surface.test.ts` is
 * the pin that fails if a wiki rule ever hands a finding with a `contradiction` through here.
 *
 * The contradiction branch is KEPT even though nothing fills that field in production today, and
 * the absence has one specific cause: there is no PAIR SOURCE, so the semantic engine has no input
 * and `portFindings` (`./kg/index.ts`) copies no contradiction across from a KG finding. Deleting
 * the branch would change no behaviour and would still foreclose the enabled-for-KG path — the only
 * path a KG-origin disagreement could ever be resolved by the human's decision rather than
 * re-reported — so it is declared here instead of removed. What is NOT vestigial is
 * {@link findingEvidenceFingerprint} below: `acceptanceState` compares its `ev1:` value to decide
 * `live` versus `stale`.
 *
 * @param stackId - The Stack the report belongs to.
 * @param stamped - One finding, already carrying its id.
 * @returns The `cck:` key for a contradiction, else the finding's `wf:` id.
 */
export function resolutionKeyOf(stackId: string, stamped: IdentifiedLintResult): string {
  if (stamped.contradiction === undefined) return stamped.id;
  return resolutionKey(stackId, stamped, 0);
}

/**
 * The evidence fingerprint of a finding that names no contradiction.
 *
 * Empty by construction, so it can never be read as an `ev1:` value: S10 fingerprints a
 * contradiction's evidence set, and a finding without one has nothing to fingerprint. The
 * resolution action replaces it with the empty-set fingerprint when a fallback decision is
 * recorded, which is where an acceptance needs a value a human decision can actually cover.
 * Deliberately NOT exported: the sentinel is this module's own encoding, and the resolution action
 * identifies it by its shape (no `ev1:` prefix) rather than by importing a constant it would then
 * have to keep in step with.
 */
const NO_CONTRADICTION_EVIDENCE_FINGERPRINT = "";

/**
 * The `ev1:` fingerprint of an EMPTY evidence set.
 *
 * What a `wf:` fallback stands on, and therefore what BOTH ends of a fallback decision must agree
 * on: a justify records this for a key that names no contradiction, and a suppression lookup
 * compares a later report against it. Declared once so the two ends cannot agree by coincidence on
 * a hash they each computed.
 */
export const EMPTY_EVIDENCE_FINGERPRINT = evidenceFingerprint({
  sides: [
    { identity: "", evidence: [] },
    { identity: "", evidence: [] },
  ],
});

/**
 * The fingerprint a stamped finding stands on RIGHT NOW (S10).
 *
 * Derived from the contradiction in hand and never from the one stored: the record's fingerprint is
 * the evidence the human's decision COVERED, so comparing it with itself would answer "was this
 * accepted" and never "is it still accepted". Comparing the CURRENT value with the recorded one is
 * what makes a grown evidence population re-report instead of hiding behind an older decision.
 *
 * @param stamped - One finding, already carrying its id and its contradiction when it has one.
 * @returns Its `ev1:` fingerprint, or the empty-set fingerprint for a `wf:` fallback.
 */
export function findingEvidenceFingerprint(stamped: IdentifiedLintResult): string {
  // @cite-anchor: finding-evidence-fingerprint
  if (stamped.contradiction === undefined) return EMPTY_EVIDENCE_FINGERPRINT;
  return evidenceFingerprint(stamped.contradiction);
}

/** What one report resolves by: its keys and each key's evidence fingerprint, aligned. */
interface ReportResolutions {
  readonly keys: readonly string[];
  readonly evidenceFingerprints: readonly string[];
}

/**
 * The evidence fingerprint one stamped finding stands on (S10).
 *
 * @param stamped - One finding, already carrying its id and its contradiction when it has one.
 * @returns Its `ev1:` fingerprint, or {@link NO_CONTRADICTION_EVIDENCE_FINGERPRINT}.
 */
function fingerprintOf(stamped: IdentifiedLintResult): string {
  if (stamped.contradiction === undefined) return NO_CONTRADICTION_EVIDENCE_FINGERPRINT;
  return evidenceFingerprint(stamped.contradiction);
}

/**
 * Every key a report is resolved by, deduped, with each key's evidence fingerprint aligned to it.
 *
 * Deduped because one report may detect the same contradiction twice (two pages of one source
 * disagreeing), and that is ONE decision the human has to take, not two. The order is the report's
 * own, so the primary finding's key comes first and a caller reading the list sees the block's
 * main reason before its siblings. The fingerprints are collected in the SAME pass, so a key and
 * its fingerprint cannot drift apart: the first finding that contributes a key also contributes the
 * evidence the decision will cover.
 *
 * @param stackId - The Stack the report belongs to.
 * @param stamped - The report's findings, already identified, in report order.
 * @returns The distinct keys, primary first, and their fingerprints.
 */
function resolutionsOf(stackId: string, stamped: readonly IdentifiedLintResult[]): ReportResolutions {
  const keys: string[] = [];
  const evidenceFingerprints: string[] = [];
  const seen = new Set<string>();
  for (const finding of stamped) {
    const key = resolutionKeyOf(stackId, finding);
    if (seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
    evidenceFingerprints.push(fingerprintOf(finding));
  }
  return { keys, evidenceFingerprints };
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
  // @cite-anchor: build-review-hold
  return buildReviewHoldFromStamped(stackId, stampLintFindingIds(stackId, findings), runs);
}

/**
 * Build the hold out of findings that ALREADY carry their ids.
 *
 * The shape a suppression pass leaves behind: the report was stamped once, before the filter ran,
 * and the survivors must keep the ids and occurrences that stamping gave them. Stamping the
 * survivors again would re-count occurrences within a SUBSET, so a kept finding that shared its
 * content with a filtered one would arrive under the id of the finding nobody was shown — an
 * identity the human's decision could then never match.
 *
 * @param stackId - The Stack this ingest was writing to.
 * @param stamped - The findings that refused the run, already identified, in report order.
 * @param runs - Dimensions this ingest touched, in canonical run order.
 * @returns The hold a store can persist; see {@link ReviewHold}.
 */
export function buildReviewHoldFromStamped(
  stackId: string,
  stamped: readonly IdentifiedLintResult[],
  runs: readonly HeldRun[],
): ReviewHold {
  // @cite-anchor: build-review-hold-from-stamped
  const resolutions = resolutionsOf(stackId, stamped);
  return {
    stackId,
    findings: stamped,
    resolutionKeys: resolutions.keys,
    remediation: remediationsFor(stackId, stamped),
    evidenceFingerprints: resolutions.evidenceFingerprints,
    artifacts: artifactsOf(runs),
  };
}
