/**
 * @file packages/llmwiki-kg/ts/src/core/lint/semantic-contradiction.test.ts
 * @description S1 and S6: the lint rule over the contradiction engine — a judgement the classifier
 * reports becomes exactly ONE finding carrying an explicit `HIGH` threat and an id that belongs to
 * the pair rather than to the answer the model gave about it.
 *
 * ## Why these cases call the rule's finding builder instead of an engine
 *
 * The finding is the unit: {@link findingOf} is what turns one judged pair into one `KgFinding`, and
 * it is what production calls through `assessSemanticContradictions` for every pair the severity
 * gate keeps. The engine run that used to sit in front of it in these cases was a convenience
 * projection and never a production entry point, so the assertions below hand the builder the
 * judgement directly and read the finding it composes. Everything the engine itself owns — the
 * config gate, the zero-cost unconfigured arm, the per-candidate request budget — is covered where
 * it lives, on the paths production actually takes (`routes/ingest/compile-contradiction-assessment.test.ts`,
 * `core/contradiction/evaluate.test.ts`).
 *
 * ## Why the assertions are the finding's own fields, not "a list is non-empty"
 *
 * `threatForSeverity` reads `LOW` at every severity, so a finding that reached `HIGH` by severity
 * inference would be indistinguishable in a report from one that declared it. The cases therefore
 * pin `threat`, `tier`, `engine`, `class` and `severity` one by one, and the id equality across two
 * DIFFERENT confidences is asserted rather than the id's presence — a confidence smuggled into the
 * subject would keep the shape and lose the identity (S6).
 */
import { describe, expect, it } from "vitest";

import { defaultTypeCatalog } from "../catalog/default_catalog.js";
import { selectCandidatePairs } from "../contradiction/candidates.js";
import {
  changeFor,
  contradictionAssessment,
  fanOutEdges,
  fixtureNode,
} from "../contradiction/contradiction-test-fixtures.js";
import type { CandidateAssessment } from "../contradiction/evaluate.js";
import { selectNodeCandidates } from "../contradiction/node-candidates.js";
import type { ContradictionCandidate } from "../contradiction/types.js";
import { stampFindingIds } from "./finding-id.js";
import {
  KG_SEMANTIC_CONTRADICTION_RULE,
  findingOf,
  nodeFindingOf,
} from "./semantic-contradiction.js";

/** The compile's change set: Ada was touched, so her outgoing edges are the neighbourhood. */
const CHANGE = changeFor(["ent-ada"]);

/**
 * The one candidate the colliding pair retrieves, selected the way the engine selects it.
 *
 * @returns The candidate, or a failure naming the fixture that produced nothing.
 */
function candidate(): ContradictionCandidate {
  const [only] = selectCandidatePairs(fanOutEdges(2), CHANGE).candidates;
  if (only === undefined) throw new Error("the colliding pair produced no candidate");
  return only;
}

/**
 * The engine's assessment of that pair, at the given classifier confidence.
 *
 * @param confidence - How confident the classifier was; the blocking arm reads it.
 * @returns The assessment a finding builder consumes.
 */
function assessed(confidence: number): CandidateAssessment {
  return { candidate: candidate(), assessment: contradictionAssessment(confidence) };
}

describe("S1 — a severe judgement becomes a finding under a written HIGH threat", () => {
  it("states the rule, tier, class, engine and severity the rule writes for itself", () => {
    const finding = findingOf(assessed(0.9));

    expect(finding.rule).toBe(KG_SEMANTIC_CONTRADICTION_RULE);
    // S1: the blocking tier arrives as a WRITTEN threat, the way `kg.relationship-cycle` writes it.
    expect(finding.threat).toBe("HIGH");
    expect(finding.tier).toBe("provider-judgement");
    expect(finding.engine).toBe("semantic");
    expect(finding.class).toBe("relationship");
    expect(finding.severity).toBe("error");
    expect(finding.assumption).toBe("open-world");
  });
});

describe("S1 — a partial_conflict finding never claims a direct contradiction", () => {
  it("branches the edge message on classification, leaving the direct wording intact", () => {
    const direct = findingOf(assessed(0.9));
    const partial = findingOf({
      candidate: candidate(),
      assessment: contradictionAssessment(0.9, "partial_conflict"),
    });

    expect(direct.message).toContain("judged a direct contradiction:");
    expect(partial.message).toContain("judged a partial conflict:");
    expect(partial.message).not.toContain("direct contradiction");
  });

  it("branches the node message on classification too", () => {
    const node = fixtureNode("ent-manual", "manual", "Policy");
    const [only] = selectNodeCandidates([node], changeFor([node.id]), defaultTypeCatalog()).candidates;
    if (only === undefined) throw new Error("the fixture produced no node candidate");

    const partial = nodeFindingOf({ candidate: only, assessment: contradictionAssessment(0.9, "partial_conflict") });

    expect(partial.message).toContain("judged these statements a partial conflict:");
    expect(partial.message).not.toContain("direct contradiction");
  });
});

describe("S6 — the finding id belongs to the pair, never to the answer", () => {
  it("derives the same kgf: id from two judgements that disagree on confidence", () => {
    // 0.91 blocks and 0.61 does not, so the two findings differ on `threat` and still name one pair.
    const [first] = stampFindingIds(CHANGE.stackId, [findingOf(assessed(0.91))]);
    const [second] = stampFindingIds(CHANGE.stackId, [findingOf(assessed(0.61))]);

    expect(first?.threat).toBe("HIGH");
    expect(second?.threat).toBe("MEDIUM");
    expect(first?.id).toMatch(/^kgf:[0-9a-f]{16}$/);
    expect(second?.id).toBe(first?.id);
    expect(second?.subject).toBe(first?.subject);
  });
});
