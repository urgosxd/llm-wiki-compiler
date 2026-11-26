/**
 * @file packages/foundation/src/lint-verdict-holdable.test.ts
 * @description S1 of `odd/tasks/wiki-hold-structural-refusal.md`: `isHoldable` answers the one
 * question a door that can mint a token must ask — is there a STORED record the token could name —
 * and it answers it from `tier`, the provenance `blocks` deliberately ignores.
 *
 * ## Why the cases are these three, and no more
 *
 * The predicate has exactly two inputs: the threat (which `blocks` already owns) and the tier (which
 * only this predicate reads). Each case pins one of them where it can fail: the tier must be the
 * persisted-judgement one, an absent or foreign tier must NOT be holdable (fail-closed, because a
 * token naming nothing is worse than no token), and a non-blocking threat must never become
 * holdable however its provenance reads.
 *
 * ## Why the cast, and why it does not weaken a case
 *
 * `isHoldable` takes the structural `ThreatBearing` — a severity, an optional threat and an optional
 * `tier` — and names no dimension's finding shape. The probe also carries `rule`, `file` and
 * `message`, which a real finding has and the contract does not require, so the literal is asserted
 * to the parameter type instead of being trimmed to it. The cases still enter through the PUBLIC
 * signature, with the real values the detection actually produces
 * (`kg.relationship-required-missing`, subject `entity:checkout`).
 */
import { describe, expect, it } from "vitest";
import { isHoldable } from "./lint-verdict.js";

/** The finding type the predicate accepts, read off its own signature. */
type Finding = Parameters<typeof isHoldable>[0];

/**
 * One finding as a rule hands it over.
 *
 * @param extra - The provenance this case varies; every other field is a real finding's.
 * @returns A finding carrying `extra` beside the base fields.
 */
const finding = (extra: Record<string, unknown>): Finding =>
  ({
    rule: "kg.relationship-required-missing",
    severity: "error",
    file: "entity:checkout",
    message: "m",
    ...extra,
  }) as Finding;

describe("isHoldable (S1)", () => {
  it("holds only a HIGH carrying the persisted-judgement tier", () => {
    expect(isHoldable(finding({ threat: "HIGH", tier: "provider-judgement" }))).toBe(true);
  });

  it("is fail-closed on an absent or foreign provenance", () => {
    expect(isHoldable(finding({ threat: "HIGH" }))).toBe(false);
    expect(isHoldable(finding({ threat: "HIGH", tier: "deterministic" }))).toBe(false);
    expect(isHoldable(finding({ threat: "HIGH", tier: "derived-view" }))).toBe(false);
  });

  it("never makes a non-blocking finding holdable", () => {
    expect(isHoldable(finding({ threat: "MEDIUM", tier: "provider-judgement" }))).toBe(false);
    expect(isHoldable(finding({ tier: "provider-judgement" }))).toBe(false);
  });
});
