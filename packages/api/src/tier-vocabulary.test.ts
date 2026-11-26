/**
 * @file packages/api/src/tier-vocabulary.test.ts
 * @description S1 and S2 of `odd/tasks/high-blocks-and-quarantine.md`: one threat vocabulary states
 * WHO must act, in both dimensions at once — deterministic findings are `LOW`, a mild semantic
 * judgement is `MEDIUM`, a grave one is `HIGH`, and `HIGH` blocks by itself.
 *
 * ## Why this file is in `packages/api`
 *
 * The claim is the same one `lint-threat-axis.test.ts` and `lint-verdict.test.ts` make, and it is
 * only expressible where both dimensions are importable: `packages/api` is the sanctioned joiner
 * (`eslint.config.mjs:311`), while `wiki -> kg` and `kg -> wiki` are refused both ways. The
 * DETERMINISTIC half of the vocabulary is foundation's default table, which both dimensions read;
 * the SEMANTIC half is the KG's own judgement composition (`core/lint/semantic-judgement.ts`); and
 * the refusal is the KG's gate. One file holds all three because the requirement is that they agree.
 *
 * ## What S1 changed, stated as the two axes it separated
 *
 * `severity` still carries how bad a finding is. `threat` now carries who must act before the run may
 * proceed, and it is derived from PROVENANCE rather than from loudness: a rule that decides from
 * stored rows has already been answered by the deterministic engine, so it is `LOW`; a model's
 * judgement about meaning is `MEDIUM` when the model called the loss mild and `HIGH` when it called
 * it grave. That is why `error` and `warning` no longer differ in threat — they differ in severity.
 *
 * The user's model, verbatim: "deteriministico = low , semantico leve = medium, semantico grave =
 * high = bloquea".
 *
 * ## Why the verdict is asked here and not only the table
 *
 * A vocabulary no consumer reads is a naming convention. `blocks` is the READER, and S1's
 * "HIGH bloquea" is only true when the reader decides on the threat alone: the earlier unit made a
 * `HIGH` require `tier: "deterministic"`, which was a bridge for as long as `HIGH` could also mean
 * "a rule I never expected". With the vocabulary unified the tier test is not a refinement, it is a
 * second meaning for one word — and it is gone, pinned below at `provider-judgement`, the tier that
 * used to be exempt.
 *
 * ## Why the refusal is pinned while nothing produces it
 *
 * No deterministic rule produces `HIGH` any more (the three severity cases below are the proof), and
 * the semantic `HIGH` reaches `lint_kg`'s report rather than the ingest gate. So the structural
 * refusal is DORMANT: no production path drives it. Dormant is not broken, and the only way to say
 * so is to inject a `HIGH` through the seam the gate owns — `refuseUnlessClear` and a decided
 * outcome — and watch it refuse. The mechanism is kept because a grave judgement is exactly the
 * case it exists for, and deleting it would delete the answer the day a producer returns.
 */
import { describe, expect, it } from "vitest";
import { lintVerdict, threatOf } from "@repo/foundation";
import type { Threat } from "@repo/foundation";
import type { KgFinding, KgIdentifiedFinding, KgTier } from "../../llmwiki-kg/ts/src/core/lint/findings.js";
import { judgedThreat } from "../../llmwiki-kg/ts/src/core/lint/semantic-judgement.js";
import {
  IngestBlockedByVerdict,
  refuseUnlessClear,
} from "../../llmwiki-kg/ts/src/routes/ingest/verdict-gate.js";
import type { VerdictOutcome } from "../../llmwiki-kg/ts/src/routes/ingest/verdict-gate.js";
import type { LintResult } from "../../wiki/src/linter/types.js";

/** Whose answer `HIGH` requires: the threshold `judgedThreat` gates the blocking tier on. */
const CONFIDENT = 0.95;

/**
 * One deterministic wiki finding, with a severity and NO declared threat.
 *
 * `threat` is omitted rather than set to `undefined` on purpose: an absent field is what
 * `threatOf` fills, so these fixtures read the default table rather than a declaration of it.
 *
 * @param severity - How loudly the rule speaks, which is no longer what decides a block.
 * @returns A finding shaped exactly like a shipped wiki rule's.
 */
function wikiFinding(severity: LintResult["severity"]): LintResult {
  return {
    rule: "A4-broken-wikilink",
    severity,
    file: "concepts/widget.md",
    message: 'wikilink target "Widget" does not resolve to a page',
    line: 12,
  };
}

/**
 * One deterministic KG finding: the same content, on the shape that states a provenance tier.
 *
 * @param threat - The declared threat, when a case is about a finding that states one.
 * @param tier - The provenance, which no longer decides whether the threat blocks.
 * @returns A KG finding with every other field fixed.
 */
function kgFinding(threat?: Threat, tier: KgTier = "deterministic"): KgIdentifiedFinding {
  const finding: KgFinding = {
    rule: "kg.orphan-entity",
    severity: "error",
    tier,
    class: "entity",
    subject: "Ledger",
    message: 'entity "Ledger" has no relationship in this index',
    engine: "deterministic",
    assumption: "closed-world",
    ...(threat === undefined ? {} : { threat }),
  };
  return { ...finding, id: "kgf:0123456789abcdef" };
}

describe("a deterministic finding is LOW, whatever it sounds like (S1)", () => {
  it("carries LOW on an error, which used to carry MEDIUM", () => {
    const finding = wikiFinding("error");

    // The absence is asserted first: if this fixture ever declared a threat, the case below would be
    // reading a declaration instead of the table, which is the whole subject of this describe.
    expect(Object.hasOwn(finding, "threat")).toBe(false);
    expect(threatOf(finding)).toBe("LOW");
    expect(threatOf(finding)).not.toBe("MEDIUM");
  });

  it("carries LOW on a warning, which used to carry MEDIUM", () => {
    expect(threatOf(wikiFinding("warning"))).toBe("LOW");
  });

  it("carries LOW on an info, as it always did", () => {
    expect(threatOf(wikiFinding("info"))).toBe("LOW");
  });
});

describe("a semantic judgement is graded by the model's own band (S1)", () => {
  it("carries HIGH when the model called the loss grave and was confident about it", () => {
    const judged = judgedThreat({ severityBand: "critical", confidence: CONFIDENT });

    expect(judged).toEqual({ severity: "error", threat: "HIGH" });
    // The same reading from the next band down: `severe` is the other arm of the top pair.
    expect(judgedThreat({ severityBand: "severe", confidence: CONFIDENT }).threat).toBe("HIGH");
  });

  it("carries MEDIUM when the model called the loss mild", () => {
    // `moderate` is the middle band, and it reads as `warning`/`MEDIUM` even when the model was
    // certain: the band is what says how much would be lost, confidence only decides whether the
    // severity that band implies may become blocking.
    expect(judgedThreat({ severityBand: "moderate", confidence: CONFIDENT })).toEqual({
      severity: "warning",
      threat: "MEDIUM",
    });
  });
});

describe("blocks() is the threat test, and the tier test it carried is gone (S2)", () => {
  it("refuses a HIGH that records what a MODEL judged, the tier that used to be exempt", () => {
    const judged = kgFinding("HIGH", "provider-judgement");
    const verdict = lintVerdict([judged]);

    expect(verdict.decision).toBe("review");
    expect(verdict.causes).toEqual([judged]);
  });

  it("does not refuse MEDIUM or LOW, at any provenance", () => {
    const tiers: readonly KgTier[] = ["deterministic", "provider-judgement", "derived-view"];
    const threats: readonly Threat[] = ["MEDIUM", "LOW"];

    for (const tier of tiers) {
      for (const threat of threats) {
        const verdict = lintVerdict([kgFinding(threat, tier)]);
        expect(verdict, `${threat} at ${tier}`).toEqual({ decision: "proceed", causes: [] });
      }
    }
    // And a finding that states NO provenance — the wiki's shape, which declares its tier per RULE:
    // absence is not a second way to block either.
    for (const threat of threats) {
      expect(lintVerdict([{ ...wikiFinding("error"), threat }]).decision).toBe("proceed");
    }
  });
});

describe("the structural refusal is dormant, not broken (S1, D3)", () => {
  /**
   * One decided outcome over a single finding, as the gate's seam receives it.
   *
   * @param threat - The finding's threat, which `lintVerdict` turns into the decision.
   * @returns The outcome a caller inside the compile's transaction hands the gate.
   */
  function outcomeOver(threat: Threat): VerdictOutcome {
    return { kind: "evaluated", verdict: lintVerdict([kgFinding(threat)]) };
  }

  it("refuses a HIGH injected through its own seam", () => {
    // The premise, asserted rather than assumed: no severity reaches HIGH through the default table,
    // so the blocked outcome below cannot come from a shipped deterministic rule. It is INJECTED,
    // and that is the dormant path this case keeps alive.
    for (const severity of ["info", "warning", "error"] as const) {
      expect(threatOf({ severity })).not.toBe("HIGH");
    }
    expect(outcomeOver("HIGH")).toMatchObject({ kind: "evaluated" });
    expect(() => refuseUnlessClear(outcomeOver("HIGH"), "stack-id", "doc-id")).toThrow(
      IngestBlockedByVerdict,
    );
    // The control: the same seam over the same finding at a threat nothing refuses lets the run
    // through, so the throw above is the threat's doing and not a seam that always throws.
    expect(() => refuseUnlessClear(outcomeOver("LOW"), "stack-id", "doc-id")).not.toThrow();
  });
});
