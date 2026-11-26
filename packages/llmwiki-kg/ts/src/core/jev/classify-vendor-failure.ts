/**
 * @file packages/llmwiki-kg/ts/src/core/jev/classify-vendor-failure.ts
 * @description Turns a failed System One call into the ONE sentence an operator can act
 * on: which integration failed, and what class of problem it was.
 *
 * ## Why it lives in the source tree and not beside the opt-in suite
 *
 * It was first written under `ts/vendor/`, beside the suite that spends the money, and
 * that placement could not be type-checked by the KG project: `tsconfig.json` there
 * includes the `src` tree with `rootDir: "src"`, so a file in `src/` that imports
 * `vendor/` puts a source file outside its own project's rootDir and the gate reports a
 * new `TS6059`. The lesson is worth keeping: an imported file joins a TypeScript program
 * REGARDLESS of `include`, so "the vendor directory is outside every tsconfig" is true of
 * inclusion and false of import. Here it is ordinary package code, covered by both
 * `typecheck:kg` and `typecheck:tests`, and reached by two entry points — the offline
 * test beside it and the opt-in vendor suite.
 *
 * ## Why a class at all, when the adapter already typed the failure
 *
 * `JevProviderError` carries a transport-level `kind` — `provider_answered`,
 * `invalid_response`, `provider_failed` — and that taxonomy answers a different
 * question: whether retrying could help. It cannot separate a refused credential from
 * an exhausted quota, because both arrive as `provider_answered`, and those two demand
 * opposite reactions: rotate the key, or wait. The classes here are the operator's
 * question, derived from the adapter's kind plus the HTTP status it carried, and nothing
 * else is added to them: a fifth guess would identify the wrong system.
 *
 * ## The mapping, and where each arm comes from
 *
 * | Adapter fact | Class | What the operator must do |
 * | --- | --- | --- |
 * | `provider_answered` + `401`/`403` | `auth` | the credential is absent, refused or unentitled |
 * | `provider_answered` + `429` | `quota` | the account is rate-limited or out of budget |
 * | `provider_failed`, no status | `network` | the request never completed: DNS, TLS, timeout, proxy |
 * | `invalid_response` | `malformed` | the vendor answered `2xx` outside the documented shape |
 * | anything else | `other` | undiagnosed: the cause's own text is preserved for a human |
 *
 * `provider_answered` with any other status — `400`, `500`, `503` past the retry budget —
 * is `other` on purpose. It is not a credential problem and not a quota problem, and
 * naming it either would send an operator to fix the wrong thing. `other` is also where a
 * CONSUMER-side refusal lands: a `2xx` body that parses but names a label outside the
 * declared vocabulary is rejected by the engine, not by the adapter, and mapping it to
 * `malformed` here would mean importing the semantic engine into a redaction helper.
 *
 * ## The second redaction, not the only one
 *
 * The cause of a failure is text this module did not author: a vendor error body, a
 * transport exception, a proxy's echo of the request. Any of them can carry the
 * credential, and `client.ts` already scrubs each one on its way out (`scrub()` in that
 * file). That is the reason this module can quote a cause at all, and NOT a reason to
 * skip its own pass: a message that is re-raised, wrapped, logged or pasted is a new
 * carrier, and one forgotten call site is a published secret. So every message goes
 * through the repository's single scrubber, {@link redactSecrets}, with the caller's
 * secrets — no second redaction scheme is introduced here.
 *
 * The scrubbing is also why this function is worth testing WITHOUT a credential: a
 * synthetic key in a synthetic error proves the second layer works, in the default test
 * tier, with no vendor spend. See `./vendor-failure-classification.test.ts`.
 *
 * ## Pure, and deliberately not an Error
 *
 * It returns a value rather than throwing, so a caller decides how to fail: the vendor
 * suite rethrows it as its own error, and a caller that only logs can do that instead.
 * Nothing here reads `process.env`, a clock or a socket — the secrets are a parameter —
 * which is what keeps it usable from a test, from a CLI and from the vendor suite alike.
 */

import { redactSecrets } from "./redact.js";
import { JevProviderError } from "./types.js";

/** The integration name every message carries, so a report names the failing system. */
const VENDOR_INTEGRATION_NAME = "TypeSafe System One (JEV)";

/**
 * The classes a failed vendor call can belong to.
 *
 * Closed on purpose: a report is read by an operator, and an open string would let two
 * call sites describe one condition differently.
 */
export type VendorFailureClass = "auth" | "quota" | "network" | "malformed" | "other";

/** One classified failure: the class, and the sentence that names both facts. */
export interface VendorFailure {
  /** Which class of problem the call hit. */
  readonly failureClass: VendorFailureClass;
  /** The reportable sentence. Names the integration, the class and the cause; never the credential. */
  readonly message: string;
}

/** Statuses that mean the credential itself was refused. */
const AUTH_STATUSES: ReadonlySet<number> = new Set([401, 403]);

/** The status that means the account is rate-limited or out of budget. */
const QUOTA_STATUS = 429;

/** The text used when a thrown value carries no message at all. */
const NO_DETAIL = "no detail was carried by the error";

/**
 * Derives the class from the adapter's own failure taxonomy.
 *
 * @param error - The error a call threw.
 * @returns The operator-facing class.
 */
function classOf(error: unknown): VendorFailureClass {
  if (error instanceof JevProviderError) {
    if (error.kind === "invalid_response") return "malformed";
    if (error.kind === "provider_failed") return "network";
    if (error.status !== undefined && AUTH_STATUSES.has(error.status)) return "auth";
    if (error.status === QUOTA_STATUS) return "quota";
  }
  return "other";
}

/**
 * Reads the cause's own text, whatever was thrown.
 *
 * @param error - The thrown value: an `Error`, or anything else a `catch` can hold.
 * @returns The raw cause text, unredacted.
 */
function causeTextOf(error: unknown): string {
  if (error instanceof Error) return error.message === "" ? NO_DETAIL : error.message;
  return typeof error === "string" ? error : NO_DETAIL;
}

/**
 * Renders the status of a provider refusal, when there was one.
 *
 * @param error - The thrown value.
 * @returns `" (status 401)"`, or an empty string.
 */
function statusSuffixOf(error: unknown): string {
  const status = error instanceof JevProviderError ? error.status : undefined;
  return status === undefined ? "" : ` (status ${String(status)})`;
}

/**
 * Classifies a failed vendor call into the sentence a report carries.
 *
 * @param error - Whatever the call threw; any value is accepted.
 * @param secrets - Credential values that must not survive into the message.
 * @returns The class, and a message naming the integration, the class and the cause.
 */
export function classifyVendorFailure(error: unknown, secrets: readonly string[]): VendorFailure {
  const failureClass = classOf(error);
  const detail = redactSecrets(causeTextOf(error), secrets);
  const message = `${VENDOR_INTEGRATION_NAME} call failed: class=${failureClass}${statusSuffixOf(error)} — ${detail}`;
  return { failureClass, message };
}
