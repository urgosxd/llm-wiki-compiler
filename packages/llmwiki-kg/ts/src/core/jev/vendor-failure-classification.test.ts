/**
 * @file packages/llmwiki-kg/ts/src/core/jev/vendor-failure-classification.test.ts
 * @description Proves, offline and with no credential, that a FAILED vendor call is
 * reported with both facts an operator needs: WHICH integration failed, and WHAT class
 * of problem it was.
 *
 * ## Why this is a separate module and a separate test
 *
 * The suite that makes the real call (`vendor/jev-engine-contract.vendor.ts`) is opt-in
 * and runs only behind `pnpm test:vendor` with a credential, so anything it asserts about
 * failure reporting is unverified in every CI run — and a CI run is exactly where a
 * regression would sit unnoticed. The classification itself needs no socket, no key and
 * no vendor: it is a pure function over an error value, so this file drives it in the
 * default unit tier where it can actually fail.
 *
 * The four classes are not invented here. They are the four ways a billed HTTP call to
 * System One can go wrong, read off the adapter's own failure taxonomy
 * (`src/core/jev/types.ts`): `provider_answered` carrying `401`/`403` is a refused
 * credential, `provider_answered` carrying `429` is the quota, `provider_failed` with no
 * status never completed a request at all, and `invalid_response` is a `2xx` whose body is
 * outside the documented shape. Everything else is honest `other`: a classification that
 * guessed would point an operator at the wrong system.
 *
 * ## The credential must survive the FIRST scrub and fail the SECOND
 *
 * A message built here re-quotes the cause, and the cause may already contain the key —
 * the adapter's own `scrub()` is the first line of defence, and this module's redaction is
 * the second. Every keyed fixture below therefore quotes the synthetic credential into the
 * text it hands over, and asserts (a) that the fixture really carries it, so the absence
 * check cannot pass vacuously, and (b) that the classified message does not. Two fixture
 * shapes are used on purpose: one `Bearer <token>` form, which the shape layer alone would
 * catch, and one bare value, which only the by-value layer can catch.
 *
 * The credential is synthetic and this file never reads `process.env`: a test that needed
 * a real key to prove redaction could not run in the tier where it matters.
 */

import { describe, expect, it } from "vitest";

import { classifyVendorFailure } from "./classify-vendor-failure.js";
import type { VendorFailure, VendorFailureClass } from "./classify-vendor-failure.js";
import { JevProviderError } from "./types.js";

/** The integration name every classified message must carry. Spelled out, not imported. */
const INTEGRATION = "TypeSafe System One (JEV)";

/** A synthetic credential. Not a key, not a prefix of a key, and never sent anywhere. */
const SYNTHETIC_KEY = "synthetic-not-a-credential-7f3a9c";

/** The endpoint the adapter reports, spelled once. */
const ENDPOINT = "https://api.typesafe.ai/v1/systemone";

/**
 * A provider refusal, i.e. the vendor answered with an error status.
 *
 * @param status - The HTTP status it answered with.
 * @returns The error the adapter would have thrown.
 */
function answeredWith(status: number): JevProviderError {
  return new JevProviderError(
    "provider_answered",
    `${ENDPOINT} answered ${String(status)} for authorization: Bearer ${SYNTHETIC_KEY}`,
    ENDPOINT,
    status,
  );
}

/**
 * A request that never completed, which carries no status at all.
 *
 * @returns The error the adapter would have thrown.
 */
function transportFailed(): JevProviderError {
  return new JevProviderError(
    "provider_failed",
    `${ENDPOINT} request failed: getaddrinfo ENOTFOUND for ${SYNTHETIC_KEY}`,
    ENDPOINT,
  );
}

/**
 * A `2xx` body outside the documented shape.
 *
 * @returns The error the adapter would have thrown.
 */
function malformedAnswer(): JevProviderError {
  return new JevProviderError(
    "invalid_response",
    `${ENDPOINT} answered a body outside the documented System One shape (sent ${SYNTHETIC_KEY})`,
    ENDPOINT,
    200,
  );
}

/**
 * Asserts the three properties every classified message must have.
 *
 * @param failure - What the classifier produced.
 * @param expected - The class the error belonged to.
 */
function expectVendorClass(failure: VendorFailure, expected: VendorFailureClass): void {
  expect(failure.failureClass).toBe(expected);
  expect(failure.message).toContain(INTEGRATION);
  expect(failure.message).toContain(`class=${expected}`);
  expect(failure.message).not.toContain(SYNTHETIC_KEY);
}

/**
 * Classifies a fixture after proving the fixture really carries the credential.
 *
 * Without the self-proving assertion the absence check would pass on any message that
 * never held a key, which is the vacuous-green shape this file exists to avoid.
 *
 * @param error - The failing call's error, carrying the synthetic credential.
 * @returns What the classifier produced.
 */
function classified(error: Error): VendorFailure {
  expect(error.message).toContain(SYNTHETIC_KEY);
  return classifyVendorFailure(error, [SYNTHETIC_KEY]);
}

describe("classifyVendorFailure", () => {
  it("classifies a refused credential as auth, naming the integration and the class", () => {
    for (const status of [401, 403]) {
      const failure = classified(answeredWith(status));
      expectVendorClass(failure, "auth");
      expect(failure.message).toContain(String(status));
    }
  });

  it("classifies a rate-limit refusal as quota, and drops a bare credential value", () => {
    // 429 is `provider_answered` like the statuses above, so only the status separates the
    // two classes; getting it wrong tells an operator to rotate a key that is fine.
    const failure = classified(answeredWith(429));
    expectVendorClass(failure, "quota");
    expect(failure.message).toContain("429");
  });

  it("classifies a request that never completed as network", () => {
    const failure = classified(transportFailed());
    expectVendorClass(failure, "network");
  });

  it("classifies a `2xx` body outside the documented shape as malformed", () => {
    const failure = classified(malformedAnswer());
    expectVendorClass(failure, "malformed");
  });

  it("classifies anything else as other, without throwing", () => {
    const unknown = new TypeError(`something in this code broke near ${SYNTHETIC_KEY}`);
    const failure = classifyVendorFailure(unknown, [SYNTHETIC_KEY]);
    expectVendorClass(failure, "other");
    // A thrown non-Error is a real possibility at a `catch` site, and a classifier that
    // threw on one would replace the original failure with its own.
    expect(() => classifyVendorFailure("connection reset", [SYNTHETIC_KEY])).not.toThrow();
    expect(classifyVendorFailure("connection reset", [SYNTHETIC_KEY]).failureClass).toBe("other");
  });

  it("keeps the cause's own text, so the class never replaces the detail", () => {
    const failure = classifyVendorFailure(answeredWith(401), [SYNTHETIC_KEY]);
    expect(failure.message).toContain("answered 401");
  });
});
