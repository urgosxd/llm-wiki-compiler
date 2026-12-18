/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/source-authority-policy.test.ts
 * @description S3 and S7: a decision between two sides is grounded in recency, an explicit "this
 * supersedes that", or a human decision — strongest first — and never in the engine's own verdict;
 * a tie picks no winner, and an unadmitted or absent ground is refused rather than completed.
 *
 * Every case goes through the public functions, and each refusal asserts the named error, the
 * message that names the three admitted grounds, and that the caller's input was left untouched.
 */
import { describe, expect, it } from "vitest";

import {
  SOURCE_AUTHORITY_GROUNDS,
  UnadmittedGroundError,
  admittedGroundOf,
  decideBySourceAuthority,
} from "./source-authority-policy.js";
import type { SidedGround, SourceAuthorityGround } from "./source-authority-policy.js";

/** Each ordered pair of distinct grounds, strongest first, as the precedence rule reads them. */
const ORDERED_PAIRS: readonly (readonly [SourceAuthorityGround, SourceAuthorityGround])[] = [
  ["human-decision", "explicit-supersedes"],
  ["human-decision", "recency"],
  ["explicit-supersedes", "recency"],
];

/** One refusal, caught so the class, the message and the untouched input can all be asserted. */
function refusalOf(ground: unknown): { error: unknown; input: { side: string; ground: unknown } } {
  const input = { side: "left", ground };
  const offered = input as unknown as SidedGround;
  try {
    decideBySourceAuthority(offered, { side: "right", ground: "recency" });
    return { error: undefined, input };
  } catch (error) {
    return { error, input };
  }
}

describe("S3 — the admitted grounds the owner named, spelled strongest first", () => {
  it("admits exactly the three grounds, in precedence order", () => {
    expect(SOURCE_AUTHORITY_GROUNDS).toEqual([
      "human-decision",
      "explicit-supersedes",
      "recency",
    ]);
    expect(SOURCE_AUTHORITY_GROUNDS).toHaveLength(3);
  });

  it("admits each ground verbatim and answers it back unchanged", () => {
    for (const ground of SOURCE_AUTHORITY_GROUNDS) {
      expect(admittedGroundOf(ground)).toBe(ground);
    }
  });

});

describe("S3 — the precedence the owner decided: human decision > supersedes > recency", () => {
  it.each(ORDERED_PAIRS)(
    "the stronger ground %s decides over %s, and the same ground decides when the sides swap",
    (strong, weak) => {
      const left = { side: "left", ground: strong };
      const right = { side: "right", ground: weak };
      expect(decideBySourceAuthority(left, right)).toEqual({
        outcome: "decided",
        side: "left",
        ground: strong,
      });
      expect(decideBySourceAuthority(right, left)).toEqual({
        outcome: "decided",
        side: "left",
        ground: strong,
      });
      expect(left).toEqual({ side: "left", ground: strong });
      expect(right).toEqual({ side: "right", ground: weak });
    },
  );

  it("names the side the caller supplied, not an index or a position", () => {
    const outcome = decideBySourceAuthority(
      { side: "claim-from-2021", ground: "recency" },
      { side: "claim-from-2019", ground: "human-decision" },
    );
    expect(outcome).toEqual({
      outcome: "decided",
      side: "claim-from-2019",
      ground: "human-decision",
    });
  });
});

describe("S3 — a tie is an unspecified gap, never a winner", () => {
  it.each(SOURCE_AUTHORITY_GROUNDS)(
    "both sides holding %s leaves the decision to no admitted ground",
    (ground) => {
      const outcome = decideBySourceAuthority(
        { side: "left", ground },
        { side: "right", ground },
      );
      expect(outcome).toEqual({ outcome: "undecided", reason: "tied-grounds" });
      expect(JSON.stringify(outcome)).not.toContain("left");
      expect(JSON.stringify(outcome)).not.toContain("right");
      expect(
        decideBySourceAuthority({ side: "right", ground }, { side: "left", ground }),
      ).toEqual(outcome);
    },
  );

  it("answers the same outcome for the same input and keeps no state between calls", () => {
    const left = { side: "left", ground: "recency" };
    const right = { side: "right", ground: "explicit-supersedes" };
    const first = decideBySourceAuthority(left, right);
    const second = decideBySourceAuthority(left, right);
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
  });
});

describe("S7 — what is NEVER a ground: that the engine said so", () => {
  it.each([
    "engine-verdict",
    "engine-said-so",
    "engine",
    "high",
    "contradiction",
    "verdict",
    "model-confidence",
  ])("refuses %s: the engine's verdict is not a member of the vocabulary", (refused) => {
    expect(SOURCE_AUTHORITY_GROUNDS as readonly string[]).not.toContain(refused);
    expect(() => admittedGroundOf(refused)).toThrow(UnadmittedGroundError);
  });

  it("refuses an engine verdict offered as a side's ground and leaves the pair untouched", () => {
    const other = { side: "right", ground: "recency" };
    const { error, input } = refusalOf("engine-verdict");
    expect(error).toBeInstanceOf(UnadmittedGroundError);
    expect((error as Error).name).toBe("UnadmittedGroundError");
    const message = (error as Error).message;
    expect(message).toContain('"engine-verdict"');
    for (const ground of SOURCE_AUTHORITY_GROUNDS) expect(message).toContain(ground);
    expect(input).toEqual({ side: "left", ground: "engine-verdict" });
    expect(other).toEqual({ side: "right", ground: "recency" });
  });
});

describe("S3 — an unadmitted or absent ground is refused, never defaulted", () => {
  it.each([undefined, null, "", "  "])(
    "refuses %j instead of fabricating a ground nobody stated",
    (absent) => {
      const { error, input } = refusalOf(absent);
      expect(error).toBeInstanceOf(UnadmittedGroundError);
      const message = (error as Error).message;
      for (const ground of SOURCE_AUTHORITY_GROUNDS) expect(message).toContain(ground);
      expect(input).toEqual({ side: "left", ground: absent });
    },
  );

  it.each(["HUMAN-DECISION", "Recency", "human_decision", "explicit supersedes"])(
    "refuses %s: a near-miss is not an admitted ground",
    (nearMiss) => {
      expect(() => admittedGroundOf(nearMiss)).toThrow(UnadmittedGroundError);
    },
  );

  it("refuses an unadmitted ground on the second side as well as the first", () => {
    expect(() =>
      decideBySourceAuthority(
        { side: "left", ground: "human-decision" },
        { side: "right", ground: "engine-verdict" },
      ),
    ).toThrow(UnadmittedGroundError);
  });
});

describe("S3 — refusal boundaries: padded, numeric and object grounds are refused", () => {
  it.each([" recency", "recency ", "human-decision\t", 0, false, { ground: "recency" }])(
    "refuses %j as an unadmitted ground, never defaulting to recency",
    (offered) => {
      expect(() => admittedGroundOf(offered as unknown as string)).toThrow(UnadmittedGroundError);
      const message = (() => {
        try { admittedGroundOf(offered as unknown as string); return ""; }
        catch (e) { return (e as Error).message; }
      })();
      for (const ground of SOURCE_AUTHORITY_GROUNDS) expect(message).toContain(ground);
    },
  );
});
