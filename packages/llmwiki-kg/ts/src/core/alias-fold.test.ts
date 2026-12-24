/**
 * @file packages/llmwiki-kg/ts/src/core/alias-fold.test.ts
 * @description The `IS_PART_OF -> PART_OF` relation alias fold (S3).
 *
 * WHY THIS FILE EXISTS. A model reading "A is part of B" emits the predicate
 * verbatim, and the shared label rule turns it into `IS_PART_OF`, which no
 * declaration listing `PART_OF` admits. The fold is RELATION-ONLY so an entity
 * type that happens to be spelled `IS_PART_OF` keeps its own label, and the
 * stored raw predicate must survive byte-for-byte because it is what a reader is
 * shown.
 */

import { describe, expect, it } from "vitest";

import { parseStandaloneEntities, parseTriplets } from "./graph-parse.js";
import { normalizeType, parseTripletsWithOntology, validateOntology } from "./ontology.js";

/** One triplet payload in the shape the tool call actually returns. */
function tripletPayload(subjectType: string, relation: string, objectType: string): string {
  return JSON.stringify({
    triplets: [
      {
        subject: { type: subjectType, name: "Acme" },
        relation: { type: relation },
        object: { type: objectType, name: "Ada" },
      },
    ],
  });
}

/** A declaration that lists only `PART_OF` as its relationship type. */
const PART_OF_ONLY = validateOntology({
  entityTypes: ["COMPANY", "PERSON"],
  relationshipTypes: ["PART_OF"],
});

describe("the relation alias fold on the parser", () => {
  it.each([
    ["is part of", "is part of"],
    ["IS_PART_OF", "IS_PART_OF"],
    ["Is Part Of", "Is Part Of"],
  ])("folds %j to PART_OF and keeps the raw predicate", (verb, raw) => {
    const [triplet] = parseTriplets(tripletPayload("COMPANY", verb, "PERSON"));

    expect(triplet?.relationType).toBe("PART_OF");
    expect(triplet?.rawRelationType).toBe(raw);
  });

  it("trims padding around the raw predicate without re-casing it", () => {
    const [triplet] = parseTriplets(tripletPayload("COMPANY", " is Part Of ", "PERSON"));

    expect(triplet?.relationType).toBe("PART_OF");
    expect(triplet?.rawRelationType).toBe("is Part Of");
  });

  it("leaves every other relation type untouched", () => {
    for (const verb of ["PART_OF", "CONTAINS", "DEFINES", "CONSTRAINS", "IS_CONTAINED_IN"]) {
      const [triplet] = parseTriplets(tripletPayload("COMPANY", verb, "PERSON"));
      expect(triplet?.relationType).toBe(verb);
      expect(triplet?.rawRelationType).toBe(verb);
    }
  });
});

describe("the relation alias fold under a declared ontology", () => {
  it("admits a triplet produced from the text 'is part of' under a declared PART_OF", () => {
    const { triplets, rejected } = parseTripletsWithOntology(
      tripletPayload("COMPANY", "is part of", "PERSON"),
      PART_OF_ONLY,
    );

    expect(rejected).toEqual([]);
    expect(triplets).toHaveLength(1);
    expect(triplets[0]?.rawRelationType).toBe("is part of");
  });

  it("folds a relationship declaration written as IS_PART_OF to PART_OF", () => {
    const ontology = validateOntology({
      entityTypes: ["COMPANY", "PERSON"],
      relationshipTypes: ["IS_PART_OF"],
    });

    expect(ontology.relationshipTypes).toEqual(["PART_OF"]);
    expect(
      parseTripletsWithOntology(tripletPayload("COMPANY", "PART_OF", "PERSON"), ontology).rejected,
    ).toEqual([]);
  });

});

describe("a relationship constraint written as IS_PART_OF", () => {
  it("applies to PART_OF", () => {
    const ontology = validateOntology({
      entityTypes: ["COMPANY", "PERSON"],
      relationshipTypes: ["PART_OF"],
      relationships: [{ type: "IS_PART_OF", domains: ["COMPANY"], ranges: ["PERSON"] }],
    });

    expect(ontology.constraintsOf.get("PART_OF")).toEqual({
      type: "PART_OF",
      domains: ["COMPANY"],
      ranges: ["PERSON"],
    });
    const admitted = parseTripletsWithOntology(
      tripletPayload("COMPANY", "is part of", "PERSON"),
      ontology,
    );
    expect(admitted.rejected).toEqual([]);
    const refused = parseTripletsWithOntology(
      tripletPayload("PERSON", "is part of", "PERSON"),
      ontology,
    );
    expect(refused.rejected[0]?.reason).toBe("SUBJECT_TYPE_NOT_IN_DOMAIN");
  });
});

describe("the relation alias fold is relation-only", () => {
  it("does NOT fold an entity type spelled IS_PART_OF", () => {
    expect(normalizeType("IS_PART_OF")).toBe("IS_PART_OF");
    const standalone = parseStandaloneEntities(
      JSON.stringify({ entities: [{ type: "IS_PART_OF", name: "Acme" }] }),
    );
    expect(standalone[0]?.type).toBe("IS_PART_OF");
    const [triplet] = parseTriplets(tripletPayload("is part of", "PART_OF", "PERSON"));
    expect(triplet?.subjectType).toBe("IS_PART_OF");
  });

  it("admits a triplet whose entity type is spelled IS_PART_OF", () => {
    const ontology = validateOntology({
      entityTypes: ["IS_PART_OF", "PERSON"],
      relationshipTypes: ["PART_OF"],
    });

    const { rejected } = parseTripletsWithOntology(
      tripletPayload("IS_PART_OF", "PART_OF", "PERSON"),
      ontology,
    );
    expect(rejected).toEqual([]);
  });

  it("keeps entityTypeDescriptions keys through the entity normaliser", () => {
    const ontology = validateOntology({
      entityTypes: ["IS_PART_OF"],
      relationshipTypes: ["CONTAINS"],
      entityTypeDescriptions: { IS_PART_OF: "A genuine part-whole entity" },
    });

    expect(ontology.entityTypeDescriptions?.get("IS_PART_OF")).toBe(
      "A genuine part-whole entity",
    );
    expect(ontology.entityTypeDescriptions?.has("PART_OF")).toBe(false);
  });
});

describe("a requirement written with the relation alias", () => {
  it("folds relationshipType IS_PART_OF to PART_OF and matches the admitted triplet", () => {
    const ontology = validateOntology({
      entityTypes: ["USE_CASE", "RULE"],
      relationshipTypes: ["PART_OF"],
      requirements: [{ entityType: "USE_CASE", relationshipType: "IS_PART_OF", minCount: 1 }],
    });

    expect(ontology.requirements).toEqual([
      { entityType: "USE_CASE", relationshipType: "PART_OF", minCount: 1 },
    ]);
    const { triplets, rejected } = parseTripletsWithOntology(
      tripletPayload("USE_CASE", "is part of", "RULE"),
      ontology,
    );
    expect(rejected).toEqual([]);
    expect(triplets[0]?.relationType).toBe(ontology.requirements[0]?.relationshipType);
  });
});

describe("relationshipTypeDescriptions written with the relation alias", () => {
  it("accepts the IS_PART_OF key when PART_OF is declared", () => {
    const ontology = validateOntology({
      entityTypes: ["COMPANY", "PERSON"],
      relationshipTypes: ["PART_OF"],
      relationshipTypeDescriptions: { IS_PART_OF: "Genuine structural containment only" },
    });

    expect(ontology.relationshipTypeDescriptions?.get("PART_OF")).toBe(
      "Genuine structural containment only",
    );
    expect(ontology.relationshipTypeDescriptions?.has("IS_PART_OF")).toBe(false);
  });

  it("still refuses the IS_PART_OF key when PART_OF is not declared", () => {
    expect(() =>
      validateOntology({
        entityTypes: ["COMPANY", "PERSON"],
        relationshipTypes: ["CONTAINS"],
        relationshipTypeDescriptions: { IS_PART_OF: "Genuine structural containment only" },
      }),
    ).toThrow(
      'ontology "relationshipTypeDescriptions" describes "PART_OF", which is not declared in "relationshipTypes"',
    );
  });
});
