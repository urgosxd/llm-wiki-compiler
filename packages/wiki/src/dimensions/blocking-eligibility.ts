/**
 * @file src/dimensions/blocking-eligibility.ts
 * @description WHICH findings may decide an ingest, and what the refusal says when they may not be
 * held: one module because it is one question, asked twice on the same report.
 *
 * ## Why this lives here and not in `coordinator.ts`
 *
 * The coordinator runs an ingest; this decides what a report is allowed to do to it. The two were
 * one file until that file reached the 399-effective-line cap (`scripts/lint-ratchet.ts`,
 * `max-lines`), and the answer is a split along the seam the concepts already had rather than a
 * squeeze: eligibility is a pure question over `LintResult`s, while a run needs a transaction, a
 * fallback record, a clock and a hook. Nothing here imports the coordinator, so the coordinator can
 * import this without a cycle.
 *
 * ## The two questions, and why they are not one
 *
 * `eligibleOf` answers PROVENANCE: the wiki dimension has no blocking tier, so only a `kg`-origin
 * finding may form a verdict, and a finding whose origin cannot be stated is ineligible — the safe
 * direction, because an unstated origin may be the wiki.
 *
 * `structuralRefusalMessageOf` answers REMEDY: given that a verdict refused the run, what does the
 * refusal tell a reader to do? A cause with no stored record behind it is answered by fixing the
 * document or the declaration, never by a decision record, so the sentence names those exits and the
 * one out-of-band route (`accept_finding`) instead of pointing at a token that does not exist.
 */
import { isHoldable, type LintVerdict } from "@repo/foundation";

import type { LintResult } from "../linter/types.js";
import { stampedDimensionOf } from "./provenance.js";
import type { DimensionName } from "./types.js";

/**
 * The dimensions whose findings may form a blocking verdict.
 *
 * ONE member, and it is the requirement: the wiki dimension has no `HIGH` tier, so only the KG can
 * report a finding that refuses an ingest. A dimension listed here can block; a dimension absent
 * from it is reported and never blocks, which is the safe side of the default to forget.
 */
// @cite-anchor: blocking-dimensions
const BLOCKING_DIMENSIONS: readonly DimensionName[] = ["kg"];

/**
 * The dimension a classifier's findings belong to.
 *
 * `classifyThreats` is the WIKI linter's output - `services/ingest/service.ts` forwards it, and its
 * default supplier is `classifyDocumentThreats` (`services/ingest/classify-document.ts`), which runs
 * ONE rule - `checkPageMalformedCitations` over a single page - and is not the whole wiki linter -
 * so its findings are wiki-origin: folded into the same report as a dimension's own, and ineligible
 * to form a verdict for the same reason. No wiki-side contradiction engine exists and the wiki
 * dimension cannot produce a contradiction finding at all, which is exactly why it is absent from
 * {@link BLOCKING_DIMENSIONS}: only the KG may emit `HIGH`. That is why the classifier's list can
 * no longer refuse anything, and why the pre-transaction refusal is gone rather than left
 * unreachable.
 *
 * It belongs in this module because it IS a provenance answer: `stampClassifierFindings`
 * (`./coordinator.ts`) stamps a classifier report with it, and the stamp is what makes the report
 * ineligible to block.
 */
// @cite-anchor: classifier-dimension
export const CLASSIFIER_DIMENSION: DimensionName = "wiki";

/**
 * Whether a finding carrying this provenance may form a blocking verdict.
 *
 * A finding that carries NO provenance - a hook that answered with an object it rebuilt from
 * nothing - is NOT eligible: a refusal whose origin cannot be stated is exactly what this gate
 * exists to prevent. That is the safe direction, because an unstated origin may be the wiki, and
 * the wiki dimension never blocks (S1).
 *
 * @param dimension - The dimension that produced the finding, or `undefined` when unknown.
 * @returns `true` only for a dimension in {@link BLOCKING_DIMENSIONS}.
 */
function mayFormBlockingVerdict(dimension: DimensionName | undefined): boolean {
  // @cite-anchor: may-form-blocking-verdict
  return dimension !== undefined && BLOCKING_DIMENSIONS.includes(dimension);
}

/**
 * The BLOCKABLE part of a report: the findings a verdict may be formed from.
 *
 * ONE rule, read by the two branches of `reviewedFindings` and by `classifierLintObservation` (both
 * in `./coordinator.ts`): a second spelling of "what may block" is a second gate.
 *
 * @param findings - The report, in its own order, each finding either stamped or not.
 * @returns The findings whose provenance is in {@link BLOCKING_DIMENSIONS}, in report order.
 */
export const eligibleOf = (findings: readonly LintResult[]): readonly LintResult[] =>
  findings.filter((finding) => mayFormBlockingVerdict(stampedDimensionOf(finding)));

/**
 * The clause appended when a STRUCTURAL refusal also carries a HOLDABLE cause.
 *
 * One sentence, and only about the judgement itself: the refusal has no token for it either, so a
 * client told nothing about it would believe the whole refusal was structural. It names no rule and
 * no id, because those are the causes' facts and this clause is about the missing token.
 */
const HELD_CAUSE_CLAUSE = " A stored judgement is also open, and it too has no token here.";

/**
 * The sentence a STRUCTURAL refusal carries: what refused the run, and every exit it has.
 *
 * The exits are the point, and they are exactly the ones a deterministic violation leaves: fix the
 * document the finding names, or correct the Stack's ontology declaration. `accept_finding` is the
 * third and it is OUT OF BAND — the finding is recomputed from the graph on every run, so a
 * reviewer's acceptance is recorded against its `kgf:` id and read back by the next compile, which
 * is why the sentence names the tool rather than a token this door has none of.
 *
 * It deliberately does not offer a pending resolution: a token here would name nothing
 * (`odd/tasks/wiki-hold-structural-refusal.md` S1, S2), and telling a client to answer a refusal it
 * cannot answer is worse than telling it the truth.
 *
 * ONLY THE STRUCTURAL CAUSES ARE NAMED AS THE REASON. The refusal is reached when `blockOnVerdict`
 * finds a cause `isHoldable` refuses, and a report may carry that cause BESIDE a stored judgement;
 * naming the judgement in the `refused by` list would claim this door refused something it holds,
 * and would claim a structural remedy for a decision only a token can record. So the judgement is
 * filtered out of that list and answered by exactly one clause instead. With no judgement in the
 * verdict the sentence is byte-identical to the one this door always sent.
 *
 * @param verdict - The `review` verdict the run reached.
 * @returns One sentence naming every STRUCTURAL cause and the remedies, in report order.
 */
export function structuralRefusalMessageOf(verdict: LintVerdict<LintResult>): string {
  const structural = verdict.causes.filter((cause) => !isHoldable(cause));
  const named = structural.map((cause) => `${cause.rule} (${cause.file})`).join("; ");
  const held = structural.length === verdict.causes.length ? "" : HELD_CAUSE_CLAUSE;
  return (
    `ingest blocked: refused by ${named} — a structural cause, reproducible from stored rows and ` +
    `not a stored judgement, so no token is minted and nothing here is waiting to be resolved. Fix ` +
    `the document so the finding stops recurring, or correct the Stack's ontology declaration; a ` +
    `reviewer who accepts it out of band can record that with the accept_finding MCP tool, by the ` +
    `finding's kgf: id.${held}`
  );
}
