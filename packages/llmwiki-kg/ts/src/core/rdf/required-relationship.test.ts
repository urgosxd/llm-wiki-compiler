/**
 * @file packages/llmwiki-kg/ts/src/core/rdf/required-relationship.test.ts
 * @description S1 and S2: a declared cardinality requirement becomes a shape, and an entity that
 * does not carry it becomes ONE finding of its own rule — naming the entity, at the blocking tier
 * the rule declares.
 *
 * ## Why the attribution is pinned in both directions
 *
 * The shapes engine reports through one channel, so every rule this adapter derives competes for
 * the same results. A `sh:minCount` result routed by the pair logic would arrive as
 * `kg.relationship-unattributed-result` — a coverage diagnostic about a node this projection does
 * not hold — and a caller filtering on that id would be told the graph has a hole while the real
 * statement is "this entity is missing the relationship its Stack requires". The other direction is
 * just as wrong: A9's verdict is a statement about a forbidden PAIR, so a domain-and-range result
 * must never arrive under the cardinality rule. Both directions are asserted here, over one graph
 * that violates both declarations at once.
 *
 * ## Why the subtype case measures the splice instead of describing it
 *
 * `sh:targetClass` reaches a declared SUBTYPE only because `validate.ts` puts the hierarchy in the
 * DATA graph (`getInstancesOf` walks `rdfs:subClassOf` in the graph the validator was handed), so
 * the property is measured twice: through the adapter, and directly over the engine with and
 * without those quads. Without the second half, a "cleanup" of that splice would leave this suite
 * green while requirements silently stopped binding declared subtypes.
 */
import { describe, expect, it } from "vitest";
import { DataFactory, Store } from "n3";
import type { Quad } from "n3";
import SHACLValidator from "rdf-validate-shacl";
import { threatOf } from "@repo/foundation";

import { validateOntology } from "../ontology.js";
import {
  EX_FROM,
  EX_NAME,
  EX_TO,
  RDF_TYPE_IRI,
  entityIri,
  entityTypeIri,
  relationshipIri,
  relationshipTypeIri,
} from "./projection.js";
import { buildShapes, subtypeQuads } from "./shapes.js";
import { validateWithShapes } from "./validate.js";

const { literal, namedNode, quad } = DataFactory;

/** The rule id as a consumer spells it: a literal, so a rename fails here by value. */
const RULE = "kg.relationship-required-missing";

/** The rule an EXCEEDED maximum carries, which is its own id and never the one above. */
const EXCEEDED = "kg.relationship-max-count-exceeded";

/** A9's id, which a cardinality result must never carry. */
const DOMAIN_RANGE = "kg.relationship-domain-range";

/** The diagnostic a cardinality result must never carry. */
const UNATTRIBUTED = "kg.relationship-unattributed-result";

/** S1's own example, as the declaration states it: a use case needs at least one business rule. */
const DECLARATION = {
  entityTypes: ["USE_CASE", "BUSINESS_RULE"],
  relationshipTypes: ["REQUIRES"],
  requirements: [{ entityType: "USE_CASE", relationshipType: "REQUIRES", minCount: 1 }],
};

/** The sentence the unmet requirement reports, pinned as the words a reviewer reads. */
const MISSING_SENTENCE =
  'entity "checkout" of type USE_CASE carries 0 relationships of type "REQUIRES", below the ' +
  'minimum of 1 the ontology declares for USE_CASE: add the missing relationship, or correct the ' +
  'declared "minCount"';

/**
 * One entity row as the projection states it: its declared type and its name.
 *
 * @param id - The entity row's uuid.
 * @param type - The stored entity type.
 * @param name - The stored name.
 * @returns The two quads the requirement rules read.
 */
function entityQuads(id: string, type: string, name: string): readonly Quad[] {
  return [
    quad(entityIri(id), namedNode(RDF_TYPE_IRI), entityTypeIri(type)),
    quad(entityIri(id), namedNode(EX_NAME), literal(name)),
  ];
}

/**
 * One relationship row as the projection states it: its declared type and both endpoints.
 *
 * @param id - The relationship row's uuid.
 * @param type - The stored relationship type.
 * @param from - The `from` entity's uuid.
 * @param to - The `to` entity's uuid.
 * @returns The three quads the shapes engine judges.
 */
function edgeQuads(id: string, type: string, from: string, to: string): readonly Quad[] {
  const subject = relationshipIri(id);
  return [
    quad(subject, namedNode(RDF_TYPE_IRI), relationshipTypeIri(type)),
    quad(subject, namedNode(EX_FROM), entityIri(from)),
    quad(subject, namedNode(EX_TO), entityIri(to)),
  ];
}
/**
 * The graph the two mixed-declaration cases are judged over: one use case, one business rule, one
 * person, and an `OWNS` edge whose domain the declaration forbids.
 *
 * Written once because both cases differ only in whether the requirement is met, so a case that
 * disagreed about the population would be a case about a different graph.
 *
 * @returns The quads, without any `REQUIRES` edge.
 */
function declarationGraph(): readonly Quad[] {
  return [
    ...entityQuads("e1", "USE_CASE", "checkout"),
    ...entityQuads("e2", "BUSINESS_RULE", "pricing"),
    ...entityQuads("e3", "PERSON", "Ada"),
    ...edgeQuads("r1", "OWNS", "e3", "e2"),
  ];
}

describe("S2 — an entity that does not carry the declared requirement", () => {
  it("reports one finding naming the entity, at the blocking tier the rule declares", async () => {
    const outcome = await validateWithShapes({
      quads: [
        ...entityQuads("e1", "USE_CASE", "checkout"),
        ...entityQuads("e2", "BUSINESS_RULE", "pricing"),
      ],
      ontology: validateOntology(DECLARATION),
    });

    expect(outcome.conforms).toBe(false);
    expect(outcome.findings).toHaveLength(1);
    const [finding] = outcome.findings;
    if (finding === undefined) throw new Error("the unmet requirement produced no finding");
    expect(finding).toEqual({
      rule: RULE,
      severity: "error",
      tier: "deterministic",
      class: "entity",
      subject: "checkout",
      message: MISSING_SENTENCE,
      engine: "deterministic",
      assumption: "closed-world",
      threat: "HIGH",
    });
    // The tier is DECLARED by the rule, not inherited: nothing is filled in for a rule that leaves
    // the field absent, so no `error` severity could have supplied this value — the bare severity
    // answers no tier at all.
    expect(threatOf(finding)).toBe("HIGH");
    expect(threatOf({ severity: finding.severity })).toBeUndefined();
  });
});

describe("S2 — a requirement an entity satisfies, beside an A9 violation it does not touch", () => {
  it("reports no requirement finding while A9's verdict is still reported unchanged", async () => {
    const ontology = validateOntology({
      entityTypes: ["USE_CASE", "BUSINESS_RULE", "PERSON"],
      relationshipTypes: ["REQUIRES", "OWNS"],
      relationships: [{ type: "OWNS", domains: ["BUSINESS_RULE"], ranges: [] }],
      requirements: [{ entityType: "USE_CASE", relationshipType: "REQUIRES", minCount: 1 }],
    });
    const outcome = await validateWithShapes({
      quads: [...declarationGraph(), ...edgeQuads("r0", "REQUIRES", "e1", "e2")],
      ontology,
    });

    expect(outcome.findings.map((finding) => finding.rule)).toEqual([DOMAIN_RANGE]);
    expect(outcome.findings[0]?.message).toBe(
      'relationship type "OWNS" connects PERSON to BUSINESS_RULE, which the ontology does not ' +
        'permit: "OWNS" allows domains [BUSINESS_RULE] and ranges []',
    );
  });
});

describe("S2 — a declared maximum, and a declared type with no requirement at all", () => {
  it("honours the maximum and states no constraint where the declaration states none", async () => {
    const ontology = validateOntology({
      entityTypes: ["USE_CASE", "BUSINESS_RULE"],
      relationshipTypes: ["REQUIRES", "MENTIONS"],
      requirements: [
        { entityType: "USE_CASE", relationshipType: "REQUIRES", minCount: 0, maxCount: 1 },
      ],
    });
    const outcome = await validateWithShapes({
      quads: [
        ...entityQuads("e1", "USE_CASE", "checkout"),
        ...entityQuads("e2", "BUSINESS_RULE", "pricing"),
        ...entityQuads("e3", "BUSINESS_RULE", "billing"),
        ...edgeQuads("r1", "REQUIRES", "e1", "e2"),
        ...edgeQuads("r2", "REQUIRES", "e1", "e3"),
        ...edgeQuads("r3", "MENTIONS", "e1", "e2"),
      ],
      ontology,
    });

    // MENTIONS is declared and carries no requirement, so its edge is not a constraint: the only
    // finding is the maximum the use case exceeded, reported as an EXCESS under its own rule and in
    // a sentence that states the counts instead of prescribing the remedy.
    expect(outcome.findings.map((finding) => finding.rule)).toEqual([EXCEEDED]);
    expect(outcome.findings[0]?.message).toBe(
      'entity "checkout" of type USE_CASE asserts 2 relationships of type "REQUIRES", which is ' +
        '1 more than the maximum of 1 the ontology declares for USE_CASE',
    );
  });
});

describe("S2 — a declared subtype, which the requirement on its supertype binds", () => {
  it("binds the subtype and names both the entity's type and the declared one", async () => {
    const ontology = validateOntology({
      entityTypes: ["COMPANY", "STARTUP", "PERSON"],
      relationshipTypes: ["REQUIRES"],
      subtypes: [{ child: "STARTUP", parent: "COMPANY" }],
      requirements: [{ entityType: "COMPANY", relationshipType: "REQUIRES", minCount: 1 }],
    });
    const outcome = await validateWithShapes({
      quads: [...entityQuads("e1", "STARTUP", "acme"), ...entityQuads("e2", "PERSON", "Ada")],
      ontology,
    });

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.subject).toBe("acme");
    expect(outcome.findings[0]?.message).toBe(
      'entity "acme" of type STARTUP carries 0 relationships of type "REQUIRES", below the ' +
        'minimum of 1 the ontology declares for COMPANY: add the missing relationship, or ' +
        'correct the declared "minCount"',
    );
  });
});

describe("S2 — the hierarchy the data graph must carry for that binding to hold", () => {
  it("targets the subtype only while the hierarchy travels in the DATA graph", async () => {
    const ontology = validateOntology({
      entityTypes: ["COMPANY", "STARTUP", "PERSON"],
      relationshipTypes: ["REQUIRES"],
      subtypes: [{ child: "STARTUP", parent: "COMPANY" }],
      requirements: [{ entityType: "COMPANY", relationshipType: "REQUIRES", minCount: 1 }],
    });
    const shapes = new Store([...buildShapes(ontology).quads]);
    const entity = [...entityQuads("e1", "STARTUP", "acme"), ...entityQuads("e2", "PERSON", "Ada")];
    const withoutHierarchy = await new SHACLValidator(shapes).validate(new Store([...entity]));
    const withHierarchy = await new SHACLValidator(shapes).validate(
      new Store([...entity, ...subtypeQuads(ontology)]),
    );

    // Measured, not assumed: the shapes graph STATES the hierarchy and the engine reads it from the
    // DATA graph. Dropping the splice in `validate.ts` would leave a declared subtype unjudged
    // while every other case of this suite stayed green.
    expect(withoutHierarchy.conforms).toBe(true);
    expect(withHierarchy.conforms).toBe(false);
    expect(withHierarchy.results).toHaveLength(1);
    expect(subtypeQuads(ontology)).toHaveLength(1);
  });
});

describe("S2 — the attribution, over one graph that violates both declarations", () => {
  it("attributes each result to its own rule and never to the other's", async () => {
    const ontology = validateOntology({
      entityTypes: ["USE_CASE", "BUSINESS_RULE", "PERSON"],
      relationshipTypes: ["REQUIRES", "OWNS"],
      relationships: [{ type: "OWNS", domains: ["BUSINESS_RULE"], ranges: [] }],
      requirements: [{ entityType: "USE_CASE", relationshipType: "REQUIRES", minCount: 1 }],
    });
    const outcome = await validateWithShapes({ quads: declarationGraph(), ontology });
    const byRule = new Map(outcome.findings.map((finding) => [finding.rule, finding]));

    // The cardinality result is the entity's, and NOT the coverage diagnostic: its focus node
    // resolved to an entity this projection holds, so nothing was unattributable.
    expect(byRule.get(RULE)?.class).toBe("entity");
    expect(byRule.has(UNATTRIBUTED)).toBe(false);
    expect(outcome.unattributedResults).toBe(0);
    // And A9's verdict stays A9's: a domain-and-range result never arrives under the new rule.
    expect(byRule.get(DOMAIN_RANGE)?.class).toBe("relationship");
    expect(byRule.get(DOMAIN_RANGE)?.subject).toBe("OWNS");
    expect(outcome.findings).toHaveLength(2);
  });
});
