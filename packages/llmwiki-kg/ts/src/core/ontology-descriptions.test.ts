/**
 * @file packages/llmwiki-kg/ts/src/core/ontology-descriptions.test.ts
 * @description The optional type-description keys of an ontology declaration.
 *
 * WHY THIS FILE EXISTS. A type allowlist tells the model which labels are legal; it
 * cannot tell it when to prefer one over another. `entityTypeDescriptions` and
 * `relationshipTypeDescriptions` carry that guidance, and like every other optional
 * key they must be validated (malformed shape refused, undeclared type refused),
 * projected onto `Ontology`, and survive the round trip through the stored column.
 */

import { describe, expect, it } from "vitest";

import { OntologyError, validateOntology } from "./ontology.js";

/** A minimal declaration with enough types to describe one of each. */
const DECLARATION = {
  entityTypes: ["COMPANY", "PERSON", "STATE"],
  relationshipTypes: ["EMPLOYS", "TRIGGERS"],
};

describe("type description keys on the declaration", () => {
  it("treats absent description keys as empty maps", () => {
    const ontology = validateOntology(DECLARATION);
    expect(ontology.entityTypeDescriptions?.size).toBe(0);
    expect(ontology.relationshipTypeDescriptions?.size).toBe(0);
  });

  it("projects both description maps onto the ontology with normalised keys", () => {
    const ontology = validateOntology({
      ...DECLARATION,
      entityTypeDescriptions: { company: "  A legal business entity.  ", state: "A mode." },
      relationshipTypeDescriptions: { "triggers": "Causes another thing to start." },
    });

    expect(ontology.entityTypeDescriptions?.get("COMPANY")).toBe("A legal business entity.");
    expect(ontology.entityTypeDescriptions?.get("STATE")).toBe("A mode.");
    expect(ontology.relationshipTypeDescriptions?.get("TRIGGERS")).toBe(
      "Causes another thing to start.",
    );
  });
});

describe("descriptions naming an undeclared type are refused", () => {
  it("refuses an entity description naming an undeclared entity type", () => {
    expect(() =>
      validateOntology({
        ...DECLARATION,
        entityTypeDescriptions: { GHOST: "Nothing declared this." },
      }),
    ).toThrow(
      new OntologyError(
        'ontology "entityTypeDescriptions" describes "GHOST", which is not declared in "entityTypes"',
      ),
    );
  });

  it("refuses a relationship description naming an undeclared relationship type", () => {
    expect(() =>
      validateOntology({
        ...DECLARATION,
        relationshipTypeDescriptions: { GHOSTS: "Nothing declared this." },
      }),
    ).toThrow(
      new OntologyError(
        'ontology "relationshipTypeDescriptions" describes "GHOSTS", which is not declared in "relationshipTypes"',
      ),
    );
  });
});

describe("re-validating an already-validated ontology keeps its descriptions", () => {
  it("accepts description maps carried on an Ontology as Maps", () => {
    const first = validateOntology({
      ...DECLARATION,
      entityTypeDescriptions: { company: "A legal business entity." },
      relationshipTypeDescriptions: { TRIGGERS: "Causes another thing to start." },
    });
    const second = validateOntology(first);

    expect(second.entityTypeDescriptions?.get("COMPANY")).toBe("A legal business entity.");
    expect(second.relationshipTypeDescriptions?.get("TRIGGERS")).toBe(
      "Causes another thing to start.",
    );
  });

  it("still refuses a caller-built Map describing an undeclared type", () => {
    const ontology = validateOntology(DECLARATION);
    expect(() =>
      validateOntology({
        ...ontology,
        entityTypeDescriptions: new Map([["GHOST", "Nothing declared this."]]),
      }),
    ).toThrow(
      new OntologyError(
        'ontology "entityTypeDescriptions" describes "GHOST", which is not declared in "entityTypes"',
      ),
    );
  });
});

describe("malformed description keys are refused", () => {
  it("refuses a description key that is not an object", () => {
    expect(() =>
      validateOntology({ ...DECLARATION, entityTypeDescriptions: ["COMPANY"] }),
    ).toThrow(/entityTypeDescriptions/);
    expect(() =>
      validateOntology({ ...DECLARATION, relationshipTypeDescriptions: "EMPLOYS" }),
    ).toThrow(/relationshipTypeDescriptions/);
  });

  it("refuses an empty or non-string description value", () => {
    expect(() =>
      validateOntology({ ...DECLARATION, entityTypeDescriptions: { COMPANY: "   " } }),
    ).toThrow(/"entityTypeDescriptions".*non-empty string description/);
    expect(() =>
      validateOntology({
        ...DECLARATION,
        relationshipTypeDescriptions: { EMPLOYS: 7 as unknown as string },
      }),
    ).toThrow(/"relationshipTypeDescriptions".*non-empty string description/);
  });

  it("refuses two description keys that normalise to the same type", () => {
    expect(() =>
      validateOntology({
        ...DECLARATION,
        entityTypeDescriptions: { company: "First.", COMPANY: "Second." },
      }),
    ).toThrow(/entityTypeDescriptions.*COMPANY.*more than once/);
  });
});
