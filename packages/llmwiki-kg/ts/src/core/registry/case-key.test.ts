/**
 * @file packages/llmwiki-kg/ts/src/core/registry/case-key.test.ts
 * @description Behavioural pins for the registry's one key derivation (S1, S2).
 *
 * Every assertion is about the STRING a caller receives — its literal value, its shape, and which
 * other strings it is equal to — never about hashing internals.
 *
 * The literal goldens were computed OUTSIDE this module from the formula the spec writes down
 * (`cck:` plus the first sixteen hex characters of the sha256 over `JSON.stringify` of the
 * code-unit-sorted identity pair), so they pin the canonical hash INPUT and not merely the fact
 * that the function is deterministic relative to itself: a derivation that stayed order-free while
 * hashing a different shape passes every relational assertion here and fails the goldens.
 *
 * The second golden is not decoration. Without it, a "derivation" that ignored its arguments
 * entirely would satisfy the order-free pin, and one key for every disagreement in the tree is the
 * loudest possible version of the silent bug the spec is about.
 */
import { expect, it } from "vitest";

import { contradictionKeyForPair } from "./case-key.js";

/** One claim of the pair, in whatever order the caller has it. */
const CLAIM_ALPHA = "claim-alpha";

/** The other claim of the pair. */
const CLAIM_BETA = "claim-beta";

/** The key for {@link CLAIM_ALPHA} and {@link CLAIM_BETA}, computed from the spec formula. */
const ALPHA_BETA_KEY = "cck:becf592cf82db91e";

/** The key for a DIFFERENT pair, so one key per tree cannot pass. */
const GAMMA_DELTA_KEY = "cck:4024b1e46ff30e10";

/** How many hex characters a key carries after its prefix. */
const KEY_BODY_LENGTH = 16;

it("mints the key the spec formula prescribes for one pair", () => {
  expect(contradictionKeyForPair(CLAIM_ALPHA, CLAIM_BETA)).toBe(ALPHA_BETA_KEY);
});

it("mints one key for one disagreement, whichever direction it is passed in", () => {
  expect(contradictionKeyForPair(CLAIM_BETA, CLAIM_ALPHA)).toBe(ALPHA_BETA_KEY);
});

it("carries the cck: prefix and sixteen hex characters, as the wiki minter does", () => {
  const key = contradictionKeyForPair(CLAIM_ALPHA, CLAIM_BETA);
  expect(key.startsWith("cck:")).toBe(true);
  expect(key.slice("cck:".length)).toMatch(/^[0-9a-f]{16}$/u);
  expect(key.length).toBe("cck:".length + KEY_BODY_LENGTH);
});

it("mints a different key for a different pair", () => {
  expect(contradictionKeyForPair("claim-gamma", "claim-delta")).toBe(GAMMA_DELTA_KEY);
  expect(contradictionKeyForPair("claim-gamma", "claim-delta")).not.toBe(ALPHA_BETA_KEY);
});
