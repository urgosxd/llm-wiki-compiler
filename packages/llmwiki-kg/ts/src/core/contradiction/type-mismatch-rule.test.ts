/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/type-mismatch-rule.test.ts
 * @description T3: node against ontology — an entity whose stored class contradicts the meaning
 * that class declares becomes ONE `kg.semantic-type-mismatch` finding, and a class the catalog does
 * not describe is skipped BEFORE the billed call.
 *
 * WHY THIS FILE EXISTS. The ontology side of this comparison is prose, and the only per-class prose
 * in this package is the type catalog's `EntityTypeDef.definition`. So the rule is worth pinning in
 * both directions: a model that judges the pair contradictory must produce a finding whose SUBJECT
 * is the single entity a human would fix, and an entity whose class the catalog never described
 * must cost nothing — the discipline the multi-valued-predicate skip already follows, where a
 * question that cannot be answered is not asked and therefore not paid for.
 *
 * The zero-call case scripts an EMPTY answer list on purpose: a request would exhaust the script
 * and fail loudly, so "no call" is proven by the double rather than asserted about it alone.
 */

import { describe, expect, it } from "vitest";

import {
  changeFor,
  classified,
  contradictionAnswer,
  enabledRuntime,
  fixtureNode,
  fixedEdgeSource,
} from "./contradiction-test-fixtures.js";
import { defaultTypeCatalog } from "../catalog/default_catalog.js";
import { ontologyClaimOf } from "./node-candidates.js";
import { KG_SEMANTIC_TYPE_MISMATCH_RULE, detectSemanticContradictions } from "../lint/semantic-contradiction.js";

/** The shipped catalog: `Policy` is declared there as a binding rule, and described. */
const CATALOG = defaultTypeCatalog();

/** A user manual stored as a `Policy`: its stored class and that class's meaning disagree. */
const MISCLASSIFIED = fixtureNode("ent-manual", "manual de usuario", "Policy");

/** One engine run over one node and the Stack's declared classes. */
async function runWith(
  steps: Parameters<typeof enabledRuntime>[0],
  node: typeof MISCLASSIFIED,
): ReturnType<typeof detectSemanticContradictions> {
  const { runtime } = enabledRuntime(steps);
  return detectSemanticContradictions(changeFor([node.id]), {
    source: fixedEdgeSource([]),
    runtime,
    nodes: [node],
    classVocabulary: CATALOG,
  });
}

describe("node against ontology: one entity finding, or no request at all (S3)", () => {
  it("states the catalog's own definition of the class as the ontology side's claim", () => {
    // The ontology side is the catalog's PROSE, which is the only per-class meaning this package
    // stores: a claim built from the class name alone would hand the classifier a label and ask it
    // to judge a meaning nobody declared.
    const policy = CATALOG.entityTypes.find((declaration) => declaration.name === "Policy");
    const claim = ontologyClaimOf(policy!, "stack-1", CATALOG.version);

    expect(claim.statement).toContain(policy?.definition);
    expect(claim.context.domainId).toBe("stack-1");
  });

  it("reports the contradiction under the entity's own name", async () => {
    const findings = await runWith([contradictionAnswer()], MISCLASSIFIED);

    expect(findings).toHaveLength(1);
    const [finding] = findings;
    expect(finding?.rule).toBe(KG_SEMANTIC_TYPE_MISMATCH_RULE);
    expect(finding?.class).toBe("entity");
    expect(finding?.threat).toBe("HIGH");
    expect(finding?.subject).toBe("manual de usuario");
  });

  it("reports nothing when the model answers that the class and the entity agree", async () => {
    const findings = await runWith([classified("compatible", 0.9)], MISCLASSIFIED);

    expect(findings).toEqual([]);
  });

  it("skips the candidate before the call when the catalog does not describe the class", async () => {
    const { runtime, client } = enabledRuntime([]);
    const undescribed = fixtureNode("ent-board", "tablero kanban", "Widget");

    const findings = await detectSemanticContradictions(changeFor([undescribed.id]), {
      source: fixedEdgeSource([]),
      runtime,
      nodes: [undescribed],
      classVocabulary: CATALOG,
    });

    expect(findings).toEqual([]);
    expect(client.requests).toHaveLength(0);
  });
});
