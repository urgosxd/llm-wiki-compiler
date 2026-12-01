/**
 * @file packages/llmwiki-kg/ts/src/core/lint/assessment-failure-cause.ts
 * @description The ONE place a failed semantic assessment becomes the bounded, secret-free sentence
 * a caller can publish as the REASON its contradictions were not evaluated.
 *
 * ## Why a failure needs a sentence of its own
 *
 * An empty `contradictions` list used to mean two opposite things: the engine ran and found nothing,
 * or the assessment could not run and nobody was told. Telling them apart needs a third fact — WHY
 * the assessment produced no judgement — and that fact has to survive a trip into
 * `wiki.ingest_job.payload`, which is a record a panel renders and an operator reads.
 *
 * So the answer is a CLASS, not a stack: the words below are the closed vocabulary the wire may
 * carry, and {@link failureReasonOf} renders them as one bounded line. A raw `error.message` is
 * deliberately not on that path — the cause of a failure is text this package did not author (a
 * vendor body, a transport exception, a proxy's echo of the request), and one forgotten redaction is
 * a stored and published credential (`core/jev/redact.ts` states the same rule for the vendor path).
 * The sentence names the class and, where the error carried one, the HTTP status — a number, never
 * text — and nothing else.
 *
 * ## Why it lives here and not inside the seam
 *
 * Two callers answer the same question from two places: the assessment's own catch
 * (`semantic-contradiction.ts`) sees the vendor failure and tags it, and the seam
 * (`committed-graph-assessment.ts`) renders the tag plus its own failures. A classifier inlined in
 * either would make the other re-derive the class, and two derivations of one class is how a panel
 * ends up calling the same outage `provider-error` and `assessment-failed` on two runs.
 *
 * ## The mapping, and why each arm is where it is
 *
 * | What was caught | Class | What an operator does |
 * | --- | --- | --- |
 * | `JevProviderError` with `401`/`403` | `credentials` | the credential is absent, refused or unentitled |
 * | a timeout (`TimeoutError`, `AbortError`) | `timeout` | the call outlived its budget: raise it or look at the vendor |
 * | any other provider condition (`quota`, `malformed`, `provider_failed`, 5xx) | `provider-error` | the provider is unhealthy or answered outside its contract |
 * | a ceiling that admitted no candidate | `budget-exhausted` | raise `LLMWIKI_CONTRADICTION_MAX_PAIRS` |
 * | everything else (a read, the store write, a consumer-side refusal) | `assessment-failed` | read the job's own detail; the class alone cannot say more |
 *
 * The three words the human asked for are the first three. `budget-exhausted` and
 * `assessment-failed` are NOT new requirements dressed as classes: both are arms the assessment
 * already had (`ContradictionNotAssessedReason`), and folding them into one of the three would report
 * an exhausted ceiling as a vendor outage and a failed write as a bad credential.
 *
 * ## Timeouts are recognized by TYPE, never by text
 *
 * `AbortSignal.timeout` rejects with a `DOMException` whose `name` is `TimeoutError`, and an aborted
 * request rejects with `AbortError`; both are read here by `name`, which is a typed field, and never
 * by matching the message. A transport timeout the vendor adapter has already wrapped into
 * `JevProviderError("provider_failed")` keeps its abort type no longer, and is answered
 * `provider-error` — the same class the house's own vendor classifier gives a request that never
 * completed (`core/jev/classify-vendor-failure.ts`: `provider_failed`, no status ⇒ `network`).
 */
import { JevProviderError } from "../jev/types.js";
import { ProviderUnavailableError } from "../llm/retry.js";

/**
 * The closed set of classes a failed assessment reports.
 *
 * Closed on purpose — a record is rendered by a panel and read by an operator, and an open string
 * would let two runs describe one condition in two words.
 */
export type ContradictionFailureCause =
  | "credentials"
  | "timeout"
  | "provider-error"
  | "budget-exhausted"
  | "assessment-failed";

/** Statuses that mean the credential itself was refused. */
const AUTH_STATUSES: ReadonlySet<number> = new Set([401, 403]);

/** Error names an aborted or outlived request carries, per `AbortSignal`. */
const TIMEOUT_NAMES: ReadonlySet<string> = new Set(["TimeoutError", "AbortError"]);

/**
 * Whether a thrown value is a timeout, by TYPE.
 *
 * Structural on purpose: `AbortSignal.timeout` rejects with a `DOMException`, which is NOT an
 * `instanceof Error` in Node, so an `instanceof` guard here would answer `false` for the one value
 * this check exists for. Nothing is read but the value's own `name` field.
 *
 * @param error - Whatever was caught.
 * @returns `true` when the value names itself a timeout or an abort.
 */
function isTimeout(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name: unknown = Reflect.get(error, "name");
  return typeof name === "string" && TIMEOUT_NAMES.has(name);
}

/**
 * Whether any of a retry run's failures was a timeout.
 *
 * @param error - The retry run's own error, which keeps every failure it saw.
 * @returns `true` when one of them outlived its budget.
 */
function heldATimeout(error: ProviderUnavailableError): boolean {
  return error.failures.some((failure) => isTimeout(failure));
}

/**
 * Derives the cause class of a caught assessment failure.
 *
 * @param error - Whatever the assessment caught.
 * @returns The cause class its reason must name.
 */
export function assessmentFailureCauseOf(error: unknown): ContradictionFailureCause {
  if (isTimeout(error)) return "timeout";
  if (error instanceof ProviderUnavailableError) {
    return heldATimeout(error) ? "timeout" : "provider-error";
  }
  if (error instanceof JevProviderError) {
    // A refused credential is the one provider condition an operator fixes by rotating a key, and
    // the status is the only typed evidence of it — never the message, which quotes the vendor.
    return error.status !== undefined && AUTH_STATUSES.has(error.status)
      ? "credentials"
      : "provider-error";
  }
  return "assessment-failed";
}

/** One bounded sentence per class, with the optional detail each may carry. */
const SENTENCES: Readonly<Record<ContradictionFailureCause, string>> = {
  credentials: "the provider refused the credential",
  timeout: "the provider did not answer within the call's time budget",
  "provider-error": "the provider did not produce a usable judgement",
  "budget-exhausted": "the candidate ceiling admitted none of this diff's candidates, so nothing was judged",
  "assessment-failed": "the assessment could not complete (a read, the store write, or a consumer-side refusal)",
};

/**
 * How much of a rendered reason a record carries, in characters.
 *
 * Bounded for the same reason `measurement.detail` is bounded: the reason travels inside a job record
 * that has no size bound. Every sentence above fits whole — none of them interpolates anything a
 * caller supplied — and the bound is enforced rather than assumed, so a sentence added later cannot
 * grow the wire field silently.
 */
const REASON_LIMIT = 200;

/**
 * The reason a failed assessment publishes: one bounded line naming the cause class.
 *
 * No stack, no vendor body, no credential: the class and its fixed sentence, and nothing that was
 * caught. A reader who needs the vendor's own words reads them where they are already stored (the
 * compile route's `contradiction_detail`); this field is the one a job panel renders, and it is the
 * one a redaction mistake would publish forever.
 *
 * @param cause - The cause class `assessmentFailureCauseOf` answered.
 * @returns The one-line reason, bounded to {@link REASON_LIMIT} characters.
 */
export function failureReasonOf(cause: ContradictionFailureCause): string {
  const reason = `${cause}: ${SENTENCES[cause]}`;
  return reason.length <= REASON_LIMIT ? reason : `${reason.slice(0, REASON_LIMIT)}...`;
}
