/**
 * @file test/vendor/force-observation.test.ts
 * @description The lane's force line, pinned WITHOUT a billed call: a pure function over a list of
 * relationships, and the exact string it renders.
 *
 * ## What this proves, and the one thing it cannot
 *
 * It proves the BUILDER: given a list where some relationships state a force and some do not, the
 * count of force-stating rows, the total, and the distinct `modality:polarity` pairs are what the
 * line says. It cannot prove what a real extraction returns — a vendor's willingness to state a force
 * is a fact about the vendor on the day, which is why the lane PRINTS this line and asserts nothing
 * from it. The printed form was therefore never observed on a billed run in this session.
 *
 * ## Why the default tier
 *
 * Nothing here reaches a provider, a container or a credential: `test/vendor/` holds the billed lane
 * only because this is the observation the lane prints, not because reading it costs anything. The
 * suffix is `.test.ts`, which no lane config collects (`*.vendor-e2e.ts` is the only billed glob).
 */
import { describe, expect, it } from "vitest";

import { statedForceLine, statedForceOf } from "./force-observation.js";

/**
 * A small list shaped like an extraction result's relationships: some state a force, some do not.
 *
 * The duplicate pair is deliberate — it is counted twice and NAMED once — and the two half-stated
 * rows are the absence cases that must not be read as a force.
 */
const MIXED = [
  { modality: "required", polarity: "positive" },
  { modality: "required", polarity: "negative" },
  { modality: "required", polarity: "positive" },
  {},
  { polarity: "positive" },
  { modality: "asserted" },
  { modality: "asserted", polarity: "negative" },
];

describe("the force line the billed lane prints (observation only, never asserted from)", () => {
  it("counts the relationships that state a force and names each distinct pair once", () => {
    expect(statedForceOf(MIXED)).toEqual({
      declared: 4,
      total: 7,
      modes: ["asserted:negative", "required:negative", "required:positive"],
    });
    expect(statedForceLine(MIXED)).toBe(
      "force declared=4/7 modes=asserted:negative,required:negative,required:positive",
    );
  });

  it("says none, rather than leaving the line empty, when no relationship states a force", () => {
    expect(statedForceLine([{}, { polarity: "negative" }, { modality: "required" }])).toBe(
      "force declared=0/3 modes=none",
    );
  });
});
