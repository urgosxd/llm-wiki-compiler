/**
 * @file src/dimensions/wiki/not-measured-detail.ts
 * @description The ONE place a caught lint failure becomes the bounded `detail` a
 * `DimensionNotMeasured` carries on the wire.
 *
 * ## Why this is its own module rather than a helper of either caller
 *
 * Two places catch a failing corpus lint and both must report it in the SAME shape: the shipped
 * runner (`corpus-lint.ts`, which turns a throw and an exhausted budget into data) and the wiki
 * dimension's composition guard (`store-dimension.ts`, which catches a runner that rejects despite
 * its contract). Both call {@link rejectionDetail} for exactly that reason: two guards reporting the
 * SAME failure, including one where the rejection carried no value, must state the same words. They
 * cannot share code by importing each other: `corpus-lint.ts` reaches the linter
 * orchestrator, and an edge from the dimension back to it closes the twenty import cycles the
 * injected-runner design exists to avoid — observed, not feared, when the dimension imported the
 * linter directly. A module that imports NOTHING is the only shared home that costs no edge, which is
 * why the bound lives here and each caller keeps a one-line call.
 *
 * ## One path, and now one module-private one
 *
 * {@link detailOf} bounds a caught message and {@link rejectionDetail} is the whole answer, including the
 * rejection that carried nothing; {@link RESOLVED_WITHOUT_RESULT_DETAIL} is the answer for a lint that
 * RESOLVED with nothing. Only the second two are exported, because only they have callers:
 * the bounding step is an implementation detail of this module now that BOTH guards ask for the
 * shared sentence rather than each formatting one itself. An export with no consumer is dead code
 * the repository's own gate reports, and an unused export kept alive by a suppression would be a
 * worse answer than making it private.
 *
 * A second, hand-rolled truncation would be worse than an extra file: `detail` is read by an
 * operator, and two formats for one field is a contract the wire has to reconcile for no reason.
 */

/**
 * How much of a caught message a `DimensionNotMeasured.detail` carries, in characters.
 *
 * Bounded because `detail` travels inside a job record that has no size bound, and generous enough
 * that the messages these paths actually produce (a thrown error's `message`, the budget sentence)
 * fit whole rather than being cut at the part that identifies the cause.
 */
const DETAIL_LIMIT = 500;

/**
 * One bounded line describing a caught failure.
 *
 * The MESSAGE rather than the stack, because the stack is the part of an error nobody can act on
 * from a job record; a non-`Error` rejection is spelled with `String` so a throwing lint that
 * rejects with a string still says something. Truncation is marked with `...` rather than being
 * silent, so a reader can tell a long message from a complete one.
 *
 * @param error - Whatever the lint rejected with.
 * @returns Its message, truncated to {@link DETAIL_LIMIT} characters.
 */
function detailOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length <= DETAIL_LIMIT ? message : `${message.slice(0, DETAIL_LIMIT)}...`;
}

/**
 * The bounded `detail` for a rejection, including one that carried no value at all.
 *
 * {@link detailOf} is and stays the one bounding path, so a real error keeps its limit and its
 * format. A rejection that carried `undefined` or `null` has no message for it to bound, and
 * `String(undefined)` would put the word `"undefined"` on the wire as though it were a message --
 * so that case is stated in words instead, and the page still reports `lint-failed` rather than a
 * complete measurement.
 *
 * Shared rather than copied because BOTH guards reach this state: the shipped runner's rejection
 * and the dimension's injected runner rejecting with nothing are the same failure to an operator,
 * and a second spelling here would be a wire contract two places have to reconcile.
 *
 * @param error - What the lint rejected with.
 * @returns A bounded, non-empty description of the failure.
 */
export function rejectionDetail(error: unknown): string {
  return error === undefined || error === null
    ? "the corpus lint rejected with no value"
    : detailOf(error);
}

/**
 * The `detail` for a lint that RESOLVED without a result -- a failure, not a measurement.
 *
 * A `lint()` whose promise resolves with `undefined`, or with an object carrying no `results` array,
 * has measured nothing, and answering it with zero findings renders a NOT MEASURED page as a clean
 * one. There is no message to bound here (nothing was thrown), so this is a fixed sentence; it sits
 * beside {@link rejectionDetail} because both are the SAME convention -- the words that stand in for
 * a failure the lint did not describe itself -- and two spellings of it would be a contract the wire
 * has to reconcile for no reason.
 */
export const RESOLVED_WITHOUT_RESULT_DETAIL = "the corpus lint resolved without a result";
