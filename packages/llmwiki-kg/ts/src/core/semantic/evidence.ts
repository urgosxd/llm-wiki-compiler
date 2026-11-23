/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/evidence.ts
 * @description The evidence an assessment stands on, selected from the caller's
 * validated set and never beyond it (S9).
 *
 * ## Rejected, not filtered
 *
 * S9 is explicit about the failure mode it wants and the one it forbids. Filtering —
 * keeping the ids that happen to be in the caller's set and dropping the rest —
 * produces an assessment that LOOKS correct: the evidence list contains only
 * validated ids, so nothing downstream can tell that the classifier tried to name
 * evidence nobody retrieved. That is a silent lie with a clean shape.
 *
 * Rejection produces no assessment at all. The caller sees a throw naming every id
 * that was invented, so the defect surfaces where it can be fixed — at the selector
 * or at the vendor — instead of being laundered into a plausible recommendation.
 * "The model may not invent `evidenceIds`" is therefore a structural fact about this
 * module rather than a convention every later caller has to remember.
 *
 * ## Why the selection is not sorted or de-duplicated here
 *
 * The order of a selection is the caller's statement about which evidence mattered,
 * and the caller already validated these ids. Re-ordering or collapsing them here
 * would be a second opinion on evidence this module did not retrieve; the assessment
 * carries the selection as it arrived, and the request state sorts its own copy for
 * determinism elsewhere.
 */

/**
 * Raised when an assessment names evidence the caller never validated (S9).
 *
 * Carries every offending id in `inventedIds`, sorted by the order they were named,
 * so a caller can report the defect without re-running the check. It is an `Error`
 * rather than a returned value on purpose: a rejected assessment has no result to
 * return, and a partial list would be the filtering S9 forbids.
 */
export class InventedEvidenceIdError extends Error {
  /** The ids the selection named that the caller's validated set does not contain. */
  readonly inventedIds: readonly string[];

  /**
   * @param inventedIds - The ids outside the caller's validated set, in the order named.
   */
  constructor(inventedIds: readonly string[]) {
    super(`the assessment named evidence ids the caller never validated: ${inventedIds.join(", ")}`);
    this.name = "InventedEvidenceIdError";
    this.inventedIds = Object.freeze([...inventedIds]);
  }
}

/**
 * Returns the candidate evidence ids, or refuses the whole selection (S9).
 *
 * All-or-nothing by construction: the function either returns the candidate list or
 * throws, and there is no representable value holding "the valid part of it".
 *
 * @param candidateIds - The ids the assessment wants to stand on.
 * @param providedEvidenceIds - The ids the caller already retrieved and validated.
 * @returns The candidate ids, unchanged and in the order given.
 * @throws {InventedEvidenceIdError} when any candidate id is outside the provided set.
 */
export function selectAssessmentEvidence(
  candidateIds: readonly string[],
  providedEvidenceIds: readonly string[],
): readonly string[] {
  const provided: ReadonlySet<string> = new Set(providedEvidenceIds);
  const inventedIds = candidateIds.filter((candidateId) => !provided.has(candidateId));
  if (inventedIds.length > 0) throw new InventedEvidenceIdError(inventedIds);
  return Object.freeze([...candidateIds]);
}
