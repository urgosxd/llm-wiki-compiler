/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/type-mismatch-rule.test.ts
 * @description T3: node against ontology — an entity whose stored class contradicts the meaning
 * that class declares becomes ONE `kg.semantic-type-mismatch` finding naming the single entity a
 * human would have to fix.
 *
 * WHY THIS FILE EXISTS. The ontology side of this comparison is prose, and the only per-class prose
 * in this package is the type catalog's `EntityTypeDef.definition`. Both halves are pinned here: the
 * claim the catalog contributes (a label alone would ask the classifier to judge a meaning nobody
 * declared), and the finding the rule composes from a judgement about that claim, whose SUBJECT has
 * to be the one entity rather than a peer that does not exist.
 *
 * The skip-before-billing discipline this file used to observe through an engine run — a class the
 * catalog never described costs nothing — is candidate selection's, not this rule's, and is pinned
 * on the paths that own it: `evaluate-cardinality.test.ts` counts the calls a pass spends.
 */
import { describe, expect, it } from "vitest";

import { defaultTypeCatalog } from "../catalog/default_catalog.js";
import { changeFor, contradictionAssessment, fixtureNode } from "./contradiction-test-fixtures.js";
import { ontologyClaimOf, selectNodeCandidates } from "./node-candidates.js";
import type { NodeCandidate } from "./node-candidates.js";
import { KG_SEMANTIC_TYPE_MISMATCH_RULE, nodeFindingOf } from "../lint/semantic-contradiction.js";

/** The shipped catalog: `Policy` is declared there as a binding rule, and described. */
const CATALOG = defaultTypeCatalog();

/** A user manual stored as a `Policy`: its stored class and that class's meaning disagree. */
const MISCLASSIFIED = fixtureNode("ent-manual", "manual de usuario", "Policy");

/**
 * The one `node-ontology` candidate that entity retrieves against the shipped catalog.
 *
 * @returns The node-and-its-class pair.
 */
function candidate(): NodeCandidate {
  const [only] = selectNodeCandidates([MISCLASSIFIED], changeFor([MISCLASSIFIED.id]), CATALOG)
    .candidates;
  if (only === undefined) throw new Error("the misclassified entity produced no candidate");
  return only;
}

describe("node against ontology: one entity finding under the entity's own name (S3)", () => {
  it("states the catalog's own definition of the class as the ontology side's claim", () => {
    // The ontology side is the catalog's PROSE, which is the only per-class meaning this package
    // stores: a claim built from the class name alone would hand the classifier a label and ask it
    // to judge a meaning nobody declared.
    const policy = CATALOG.entityTypes.find((declaration) => declaration.name === "Policy");
    const claim = ontologyClaimOf(policy!, "stack-1", CATALOG.version);

    expect(claim.statement).toContain(policy?.definition);
    expect(claim.context.domainId).toBe("stack-1");
  });

  it("reports the contradiction under the entity's own name", () => {
    const finding = nodeFindingOf({ candidate: candidate(), assessment: contradictionAssessment(0.9) });

    expect(finding.rule).toBe(KG_SEMANTIC_TYPE_MISMATCH_RULE);
    expect(finding.class).toBe("entity");
    expect(finding.threat).toBe("HIGH");
    expect(finding.subject).toBe("manual de usuario");
  });
});
