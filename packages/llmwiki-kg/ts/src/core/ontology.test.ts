/**
 * @file packages/llmwiki-kg/ts/src/core/ontology.test.ts
 * @description Loading and validating a declarative knowledge-graph ontology.
 *
 * WHY THIS FILE EXISTS. The extraction prompt has always *suggested* type lists
 * to the model and then accepted whatever came back, because
 * `SchemaLLMPathExtractor` runs with `strict=False`. A caller-supplied ontology
 * turns that suggestion into a contract, and a contract with a malformed
 * hierarchy is worse than no contract: it either rejects good triplets or
 * accepts bad ones while claiming to enforce something.
 *
 * So the validator is tested before the enforcement exists. Each case here is a
 * way a hand-written JSON file goes wrong.
 */

import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { loadOntology, OntologyError, validateOntology } from "./ontology.js";

/**
 * Fixture path resolved from this file, not from the process cwd.
 *
 * Vitest runs with the repository root as cwd, so a bare relative fixture path
 * resolves against the root rather than against this directory and the test
 * passes or fails depending on how it was launched.
 */
const FIXTURES = new URL("./fixtures/", import.meta.url);
const fixture = (name: string): string => fileURLToPath(new URL(name, FIXTURES));

/** A minimal well-formed ontology. */
const MINIMAL = {
  entityTypes: ["ORGANIZATION", "COMPANY"],
  relationshipTypes: ["SUPPLIES"],
  subtypes: [{ child: "COMPANY", parent: "ORGANIZATION" }],
};

/** Two relationship types, so an acyclicity declaration has something to name. */
const TWO_RELATIONSHIPS = {
  entityTypes: ["ORGANIZATION", "COMPANY"],
  relationshipTypes: ["DEPENDS_ON", "PART_OF"],
};

describe("validateOntology", () => {
  it("accepts a well-formed ontology", () => {
    const ontology = validateOntology(MINIMAL);
    expect(ontology.entityTypes).toEqual(["ORGANIZATION", "COMPANY"]);
    expect(ontology.relationshipTypes).toEqual(["SUPPLIES"]);
    expect(ontology.subtypes).toEqual([{ child: "COMPANY", parent: "ORGANIZATION" }]);
  });

  it("treats subtypes as optional", () => {
    const ontology = validateOntology({
      entityTypes: ["COMPANY"],
      relationshipTypes: ["SUPPLIES"],
    });
    expect(ontology.subtypes).toEqual([]);
  });

  it("rejects an ontology with no entity types", () => {
    expect(() => validateOntology({ entityTypes: [], relationshipTypes: ["SUPPLIES"] })).toThrow(
      OntologyError,
    );
  });

  it("rejects an ontology with no relationship types", () => {
    expect(() => validateOntology({ entityTypes: ["COMPANY"], relationshipTypes: [] })).toThrow(
      OntologyError,
    );
  });

  it("rejects a subtype whose parent is undeclared", () => {
    expect(() =>
      validateOntology({
        entityTypes: ["COMPANY"],
        relationshipTypes: ["SUPPLIES"],
        subtypes: [{ child: "COMPANY", parent: "ORGANIZATION" }],
      }),
    ).toThrow(/ORGANIZATION/);
  });

  it("rejects a subtype whose child is undeclared", () => {
    expect(() =>
      validateOntology({
        entityTypes: ["ORGANIZATION"],
        relationshipTypes: ["SUPPLIES"],
        subtypes: [{ child: "COMPANY", parent: "ORGANIZATION" }],
      }),
    ).toThrow(/COMPANY/);
  });

  it("rejects a subtype cycle", () => {
    expect(() =>
      validateOntology({
        entityTypes: ["ALPHA", "BETA"],
        relationshipTypes: ["SUPPLIES"],
        subtypes: [
          { child: "ALPHA", parent: "BETA" },
          { child: "BETA", parent: "ALPHA" },
        ],
      }),
    ).toThrow(/cycle/i);
  });
});

/**
 * Acyclicity is declared per relationship type and opt-in, so "not declared" has to
 * be a value rather than an absence: the linter's refusal depends on it.
 */
describe("validateOntology acyclicRelationshipTypes", () => {
  it("declares nothing acyclic when the key is absent", () => {
    const ontology = validateOntology(MINIMAL);
    expect(ontology.acyclicRelationshipTypes).toEqual([]);
  });

  it("reads the declared acyclic relationship types in declaration order", () => {
    const ontology = validateOntology({
      ...TWO_RELATIONSHIPS,
      acyclicRelationshipTypes: ["DEPENDS_ON", "PART_OF"],
    });
    expect(ontology.acyclicRelationshipTypes).toEqual(["DEPENDS_ON", "PART_OF"]);
  });

  it("rejects an acyclic declaration naming a relationship type nobody declared", () => {
    expect(() =>
      validateOntology({ ...TWO_RELATIONSHIPS, acyclicRelationshipTypes: ["SUPPLIES"] }),
    ).toThrow(
      'ontology "acyclicRelationshipTypes" declares "SUPPLIES", which is not declared in "relationshipTypes"',
    );
  });

  it("dedupes a type declared acyclic twice, normalising first", () => {
    const ontology = validateOntology({
      ...TWO_RELATIONSHIPS,
      acyclicRelationshipTypes: ["DEPENDS_ON", "depends on"],
    });
    expect(ontology.acyclicRelationshipTypes).toEqual(["DEPENDS_ON"]);
  });
});

/**
 * Antisymmetry is the other axiom a declaration states, and like acyclicity it is
 * opt-in per relationship type: "not declared" has to be a value, because a pair of
 * edges in opposite directions is only a defect for a type the human called
 * antisymmetric. A two-way `PART_OF` may be legitimate; a two-way `PRECEDES` is not.
 */
describe("validateOntology antisymmetricRelationshipTypes", () => {
  it("declares nothing antisymmetric when the key is absent", () => {
    expect(validateOntology(MINIMAL).antisymmetricRelationshipTypes).toEqual([]);
  });

  it("reads the declared antisymmetric relationship types in declaration order", () => {
    const ontology = validateOntology({
      ...TWO_RELATIONSHIPS,
      antisymmetricRelationshipTypes: ["PART_OF", "DEPENDS_ON"],
    });
    expect(ontology.antisymmetricRelationshipTypes).toEqual(["PART_OF", "DEPENDS_ON"]);
  });

  it("normalises through the relation alias fold and dedupes a repeat", () => {
    const ontology = validateOntology({
      ...TWO_RELATIONSHIPS,
      antisymmetricRelationshipTypes: ["is part of", "PART_OF", "depends on"],
    });
    expect(ontology.antisymmetricRelationshipTypes).toEqual(["PART_OF", "DEPENDS_ON"]);
  });
});

describe("validateOntology antisymmetricRelationshipTypes refusals", () => {
  it("rejects an antisymmetry declaration naming a relationship type nobody declared", () => {
    expect(() =>
      validateOntology({ ...TWO_RELATIONSHIPS, antisymmetricRelationshipTypes: ["SUPPLIES"] }),
    ).toThrow(
      new OntologyError(
        'ontology "antisymmetricRelationshipTypes" declares "SUPPLIES", which is not declared in "relationshipTypes"',
      ),
    );
  });

  it("rejects an antisymmetry declaration that is not an array", () => {
    expect(() =>
      validateOntology({ ...TWO_RELATIONSHIPS, antisymmetricRelationshipTypes: "PART_OF" }),
    ).toThrow(new OntologyError('ontology field "antisymmetricRelationshipTypes" must be an array'));
  });

  it("rejects a non-string or empty name in the antisymmetry declaration", () => {
    for (const bad of ["", "   ", 7]) {
      expect(() =>
        validateOntology({ ...TWO_RELATIONSHIPS, antisymmetricRelationshipTypes: [bad] }),
      ).toThrow(
        new OntologyError(
          'ontology field "antisymmetricRelationshipTypes" contains a non-string or empty type name',
        ),
      );
    }
  });
});

describe("loadOntology", () => {
  it("loads and validates a JSON file from disk", async () => {
    const ontology = await loadOntology(fixture("kg-ontology-minimal.json"));
    expect(ontology.entityTypes).toContain("COMPANY");
  });

  it("reports a missing file as an ontology error, not a raw fs error", async () => {
    await expect(loadOntology(fixture("does-not-exist.json"))).rejects.toThrow(OntologyError);
  });
});
