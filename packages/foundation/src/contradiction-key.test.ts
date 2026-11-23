/**
 * @file packages/foundation/src/contradiction-key.test.ts
 * @description The one contradiction-key derivation: order-free by construction, and byte-identical
 * to the key the wiki linter already mints.
 *
 * WHY THIS FILE EXISTS. S1 of `odd/tasks/contradiction-registry.md` says there is exactly one
 * `cck:` hash in the tree: the registry must mint the same key the resolution store matches on, may
 * not import the wiki module that holds it, and copying it is the rival key this project already
 * refused. Moving the derivation down to `@repo/foundation` is the only shape that satisfies all
 * three, and the move is only safe if the moved derivation produces the SAME bytes — a re-derivation
 * that stayed order-free and hashed a slightly different shape would pass every relational
 * assertion in this file and still split suppression into two keys that disagree silently.
 *
 * So the load-bearing tests here are the two GOLDEN strings. They are the very literals
 * `packages/wiki/src/linter/contradiction-key.test.ts` asserts, for the very same side identities
 * and the very same evidence union: `cck:de1b33f04cbff87d` and `ev1:e19b2080a0b33372`. Two modules
 * pinning one pair to one literal is what proves there is one key instead of two; a change to the
 * canonical hash input that reached this file as a failing golden would be caught here even if the
 * wiki module were rewritten to delegate in the same breath.
 *
 * The order-independence tests are S2's ordering primitive: A-then-B and B-then-A must land on one
 * key, because a key that moves with the arrangement either re-asks a decided question or announces
 * a suppression that is not there, and both failures are silent. They are stated as direct
 * equalities on the returned string, never on hashing internals.
 */
import { describe, expect, it } from "vitest";

import {
  CONTRADICTION_KEY_HEX_LENGTH,
  CONTRADICTION_KEY_PREFIX,
  EVIDENCE_FINGERPRINT_HEX_LENGTH,
  EVIDENCE_FINGERPRINT_PREFIX,
  contradictionKeyOfIdentities,
  evidenceFingerprintOfIdentities,
} from "./contradiction-key.js";

/** The two side identities the wiki linter's golden pair carries, verbatim. */
const IDENTITY_A = "assertion:a";
const IDENTITY_B = "assertion:b";

/** The evidence population behind that pair, exactly as the wiki fixture lists it. */
const EVIDENCE = ["source:a#1", "source:a#2", "source:b#1"] as const;

describe("the shared contradiction key is order-free", () => {
  it("gives A-then-B and B-then-A the same key, verbatim", () => {
    expect(contradictionKeyOfIdentities(IDENTITY_A, IDENTITY_B)).toBe(
      contradictionKeyOfIdentities(IDENTITY_B, IDENTITY_A),
    );
  });

  it("gives one key to a pair that names itself twice", () => {
    expect(contradictionKeyOfIdentities(IDENTITY_A, IDENTITY_A)).toBe(
      contradictionKeyOfIdentities(IDENTITY_A, IDENTITY_A),
    );
  });
});

describe("the shared key is byte-identical to the key the wiki linter mints", () => {
  it("derives the wiki golden cck:de1b33f04cbff87d for the same pair", () => {
    expect(contradictionKeyOfIdentities(IDENTITY_A, IDENTITY_B)).toBe("cck:de1b33f04cbff87d");
  });

  it("is the cck: prefix plus sixteen lowercase hex characters", () => {
    const key = contradictionKeyOfIdentities(IDENTITY_A, IDENTITY_B);
    expect(CONTRADICTION_KEY_PREFIX).toBe("cck:");
    expect(CONTRADICTION_KEY_HEX_LENGTH).toBe(16);
    const digest = key.slice(CONTRADICTION_KEY_PREFIX.length);
    expect(digest).toMatch(/^[0-9a-f]{16}$/);
    expect(digest).toHaveLength(CONTRADICTION_KEY_HEX_LENGTH);
    expect(key).toBe(`${CONTRADICTION_KEY_PREFIX}${digest}`);
  });
});

describe("the shared evidence fingerprint follows the union, not the arrangement", () => {
  it("is unchanged by reordered and duplicated input", () => {
    const canonical = evidenceFingerprintOfIdentities(EVIDENCE);
    expect(evidenceFingerprintOfIdentities(["source:b#1", "source:a#2", "source:a#1"])).toBe(canonical);
    expect(
      evidenceFingerprintOfIdentities([
        "source:a#1",
        "source:b#1",
        "source:a#1",
        "source:a#2",
        "source:b#1",
      ]),
    ).toBe(canonical);
  });

  it("derives the wiki golden ev1:e19b2080a0b33372 for the same union", () => {
    expect(evidenceFingerprintOfIdentities(EVIDENCE)).toBe("ev1:e19b2080a0b33372");
  });

  it("is the ev1: prefix plus sixteen lowercase hex characters", () => {
    const fingerprint = evidenceFingerprintOfIdentities(EVIDENCE);
    expect(fingerprint).toMatch(/^ev1:[0-9a-f]{16}$/);
    expect(fingerprint).toHaveLength(EVIDENCE_FINGERPRINT_PREFIX.length + EVIDENCE_FINGERPRINT_HEX_LENGTH);
    expect(EVIDENCE_FINGERPRINT_PREFIX).toBe("ev1:");
    expect(EVIDENCE_FINGERPRINT_HEX_LENGTH).toBe(16);
  });

  it("moves when one more evidence identity joins the union", () => {
    expect(evidenceFingerprintOfIdentities([...EVIDENCE, "source:b#2"])).not.toBe(
      evidenceFingerprintOfIdentities(EVIDENCE),
    );
  });
});
