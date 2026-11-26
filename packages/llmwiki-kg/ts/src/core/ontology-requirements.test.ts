/**
 * @file packages/llmwiki-kg/ts/src/core/ontology-requirements.test.ts
 * @description The `requirements` key of a Stack's ontology declaration: what it reads, what it
 * refuses, and the one thing it must not do — turn a Stack that declares nothing into a Stack that
 * requires something.
 *
 * ## Why the absence case is asserted through enforcement, not only through the field
 *
 * "No requirement" and "zero required" read the same when you print the list, and the difference is
 * the whole of S4: every Stack alive today declares no requirement, so a reading that produced a
 * minimum of zero everywhere, or a default requirement the declaration never stated, would start
 * refusing compiles nobody asked to make stricter. The assertion is therefore behavioural — a
 * triplet the declaration admits is still admitted — rather than `toEqual([])` alone.
 *
 * ## Why an undeclared reference is a refusal and not a tolerance
 *
 * A requirement naming a type the ontology never declares can never be satisfied: no row of that
 * type is admitted, so no entity could carry the relationship. Tolerating it would ship a
 * constraint nobody can meet, reported later as a violation of a declaration that does not exist.
 */

import { describe, expect, it } from "vitest";

import { defaultOntology } from "./default_ontology.js";
import { OntologyError, parseTripletsWithOntology, validateOntology } from "./ontology.js";

/** A declaration whose two entity types and one relationship leave room for a requirement. */
const DECLARED = {
  entityTypes: ["USE_CASE", "RULE"],
  relationshipTypes: ["REQUIRES"],
};

/** The requirement the user asked for, in the smallest form the declaration can state it. */
const ONE_REQUIREMENT = { entityType: "USE_CASE", relationshipType: "REQUIRES", minCount: 1 };

describe("validateOntology requirements — what it reads", () => {
  it("reads a declared requirement with its entity type, relationship type and counts", () => {
    const ontology = validateOntology({
      ...DECLARED,
      requirements: [
        { entityType: "use case", relationshipType: "requires", minCount: 1 },
        { entityType: "RULE", relationshipType: "REQUIRES", minCount: 0, maxCount: 2 },
      ],
    });

    // Declaration order is kept and the labels are normalised exactly as the allowlists are.
    expect(ontology.requirements).toEqual([
      { entityType: "USE_CASE", relationshipType: "REQUIRES", minCount: 1 },
      { entityType: "RULE", relationshipType: "REQUIRES", minCount: 0, maxCount: 2 },
    ]);
  });

  it("enforces nothing when the declaration states no requirement", () => {
    const ontology = validateOntology(DECLARED);

    // Absence is "no requirement", never "zero required": the list is empty and the field's
    // absence is not read as a default entry.
    expect(ontology.requirements).toEqual([]);
    const { rejected } = parseTripletsWithOntology(
      JSON.stringify({
        triplets: [
          {
            subject: { type: "USE_CASE", name: "Checkout" },
            relation: { type: "REQUIRES" },
            object: { type: "RULE", name: "TaxRule" },
          },
        ],
      }),
      ontology,
    );
    expect(rejected).toEqual([]);
  });
});

describe("validateOntology requirements — an undeclared reference is refused", () => {
  it("refuses a requirement naming an entity type the ontology does not declare", () => {
    const refuse = (): unknown =>
      validateOntology({
        ...DECLARED,
        requirements: [{ ...ONE_REQUIREMENT, entityType: "INVOICE" }],
      });

    expect(refuse).toThrow(OntologyError);
    expect(refuse).toThrow(
      'ontology "requirements" requires "INVOICE", which is not declared in "entityTypes"',
    );
  });

  it("refuses a requirement naming a relationship type the ontology does not declare", () => {
    const refuse = (): unknown =>
      validateOntology({
        ...DECLARED,
        requirements: [{ ...ONE_REQUIREMENT, relationshipType: "APPROVES" }],
      });

    expect(refuse).toThrow(OntologyError);
    expect(refuse).toThrow(
      'ontology "requirements" requires "APPROVES", which is not declared in "relationshipTypes"',
    );
  });
});

describe("validateOntology requirements — a malformed entry is refused", () => {
  it("refuses a requirement that names no entity type or no relationship type", () => {
    const nameless = [
      { relationshipType: "REQUIRES", minCount: 1 },
      { entityType: "USE_CASE", minCount: 1 },
    ];

    for (const entry of nameless) {
      expect(() => validateOntology({ ...DECLARED, requirements: [entry] })).toThrow(
        /each entry of "requirements" must have a non-empty string "(entityType|relationshipType)"/,
      );
    }
  });

  it("refuses a count that is negative or not an integer", () => {
    const withCounts = (counts: Record<string, number>): unknown =>
      validateOntology({
        ...DECLARED,
        requirements: [{ ...ONE_REQUIREMENT, ...counts }],
      });

    for (const minCount of [-1, 1.5]) {
      expect(() => withCounts({ minCount })).toThrow(
        'each entry of "requirements" must state "minCount" as a non-negative integer',
      );
    }
    expect(() => withCounts({ maxCount: 2.5 })).toThrow(
      'each entry of "requirements" must state "maxCount" as a non-negative integer',
    );
  });
});

describe("validateOntology requirements — a self-contradictory entry is refused", () => {
  it("refuses a maximum below the minimum it has to accommodate", () => {
    expect(() =>
      validateOntology({
        ...DECLARED,
        requirements: [{ ...ONE_REQUIREMENT, minCount: 3, maxCount: 2 }],
      }),
    ).toThrow('each entry of "requirements" states "maxCount" 2, below its "minCount" 3');
  });

  it("refuses the same entity and relationship pair declared twice", () => {
    // Two entries for one pair would become two shapes for one class and one path, so the
    // declaration states one entry carrying both counts instead.
    expect(() =>
      validateOntology({
        ...DECLARED,
        requirements: [ONE_REQUIREMENT, { ...ONE_REQUIREMENT, maxCount: 3 }],
      }),
    ).toThrow(
      'ontology "requirements" declares "USE_CASE" with "REQUIRES" more than once; state one ' +
        'entry carrying both "minCount" and "maxCount"',
    );
  });
});

describe("the default ontology's requirements", () => {
  it("declares none, so an unconfigured Stack is enforced exactly as before", () => {
    // S4: turning strictness on is an explicit act of whoever declares the ontology. A default
    // requirement here would make every existing Stack refuse compiles the moment this ships.
    expect(defaultOntology().requirements).toEqual([]);
  });
});
