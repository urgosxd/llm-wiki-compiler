/**
 * @file packages/llmwiki-kg/ts/src/core/default-vocabulary-descriptions.test.ts
 * @description The default vocabulary's final shape: counts, which triples it admits and refuses,
 * the exact refusal messages of the description carrier, and stored-form stability.
 *
 * WHY THIS FILE EXISTS. `default-ontology.test.ts` locks why the default list exists;
 * `ontology-descriptions.test.ts` locks how one declaration is read. This file pins the
 * end-to-end contract a Stack is enforced against — the 21 entity and 28 relationship
 * types, the five new constraints, the generic relations left unconstrained, and the
 * stored JSON that must stay byte-identical for a declaration without descriptions.
 */

import { describe, expect, it } from "vitest";

import {
  defaultOntology,
  DEFAULT_ENTITY_TYPES,
  DEFAULT_RELATIONSHIP_TYPES,
  withDefaultVocabulary,
} from "./default_ontology.js";
import { OntologyError, parseTripletsWithOntology, validateOntology } from "./ontology.js";
import { readStackOntology, toStoredOntology } from "./stack_ontology.js";

/** One triplet payload in the shape the tool call actually returns. */
function payload(subjectType: string, relationType: string, objectType: string): string {
  return JSON.stringify({
    triplets: [
      {
        subject: { type: subjectType, name: "A" },
        relation: { type: relationType },
        object: { type: objectType, name: "B" },
      },
    ],
  });
}

/** A declaration with one writable type of each kind. */
const DECLARATION = {
  entityTypes: ["COMPANY", "STATE"],
  relationshipTypes: ["EMPLOYS", "TRIGGERS"],
};

/** Realistic pairs across the new relationships that must stay admitted. */
const ADMITTED: ReadonlyArray<readonly [string, string, string]> = [
  ["PRECONDITION", "CONSTRAINS", "PROCESS"],
  ["REQUIREMENT", "CONSTRAINS", "SYSTEM"],
  ["ORDER", "CONSTRAINS", "STATE"],
  ["DOCUMENT", "CONSTRAINS", "DECISION"],
  ["ORDER", "SEQUENCES", "EVENT"],
  ["DOCUMENT", "SEQUENCES", "PROCESS"],
  ["PERSON", "CHECKS", "REQUIREMENT"],
  ["SYSTEM", "MONITORS", "STATE"],
  ["TEAM", "ACTS_IN", "ORDER"],
  ["DOCUMENT", "CONTAINS", "ORDER"],
  ["EVENT", "PRECEDES", "STATE"],
  ["DOCUMENT", "DEFINES", "ORDER"],
  ["ORDER", "TRIGGERS", "STATE"],
  ["TIME", "PART_OF", "PERSON"],
];

/** Pairs whose subject is outside the relationship's declared domain. */
const REFUSED: ReadonlyArray<readonly [string, string, string]> = [
  ["TIME", "ACTS_IN", "PROCESS"],
  ["STATE", "CHECKS", "PERSON"],
  ["PRODUCT", "MONITORS", "SYSTEM"],
  ["PERSON", "CONSTRAINS", "PROCESS"],
  ["PERSON", "SEQUENCES", "PROCESS"],
];

describe("default vocabulary counts and uniqueness", () => {
  it("declares 21 unique entity types, 28 unique relationship types and describes all", () => {
    expect(DEFAULT_ENTITY_TYPES).toHaveLength(21);
    expect(DEFAULT_RELATIONSHIP_TYPES).toHaveLength(28);
    expect(new Set(DEFAULT_ENTITY_TYPES).size).toBe(21);
    expect(new Set(DEFAULT_RELATIONSHIP_TYPES).size).toBe(28);
    const ontology = defaultOntology();
    expect(ontology.entityTypes).toHaveLength(21);
    expect(ontology.relationshipTypes).toHaveLength(28);
    expect(ontology.entityTypeDescriptions?.size).toBe(21);
    expect(ontology.relationshipTypeDescriptions?.size).toBe(28);
  });

  it("keeps both description maps through withDefaultVocabulary(defaultOntology())", () => {
    const resolved = withDefaultVocabulary(defaultOntology());
    expect(resolved.entityTypeDescriptions?.size).toBe(21);
    expect(resolved.relationshipTypeDescriptions?.size).toBe(28);
  });
});

describe("default vocabulary admission", () => {
  it("admits realistic pairs across the new relations", () => {
    const ontology = defaultOntology();
    for (const [subject, relation, object] of ADMITTED) {
      expect(
        parseTripletsWithOntology(payload(subject, relation, object), ontology).rejected,
        `${subject} ${relation} ${object}`,
      ).toEqual([]);
    }
  });

  it("rejects out-of-domain subjects and admits nothing for them", () => {
    const ontology = defaultOntology();
    for (const [subject, relation, object] of REFUSED) {
      const result = parseTripletsWithOntology(payload(subject, relation, object), ontology);
      expect(result.rejected.map((entry) => entry.reason), `${subject} ${relation} ${object}`).toEqual([
        "SUBJECT_TYPE_NOT_IN_DOMAIN",
      ]);
      expect(result.triplets).toEqual([]);
    }
  });
});

describe("the generic relations stay unconstrained", () => {
  it("admits any declared pair for CONTAINS, PRECEDES, DEFINES, TRIGGERS, PART_OF, HAS, IS_A", () => {
    const ontology = defaultOntology();
    const generic = ["CONTAINS", "PRECEDES", "DEFINES", "TRIGGERS", "PART_OF", "HAS", "IS_A"];
    for (const relation of generic) {
      expect(parseTripletsWithOntology(payload("TIME", relation, "PERSON"), ontology).rejected).toEqual(
        [],
      );
    }
  });
});

describe("description carrier refusal messages", () => {
  it("refuses null maps, blank keys and empty descriptions with the exact message", () => {
    expect(() => validateOntology({ ...DECLARATION, entityTypeDescriptions: null })).toThrow(
      new OntologyError(
        'ontology field "entityTypeDescriptions" must be an object mapping type names to descriptions',
      ),
    );
    expect(() => validateOntology({ ...DECLARATION, relationshipTypeDescriptions: null })).toThrow(
      new OntologyError(
        'ontology field "relationshipTypeDescriptions" must be an object mapping type names to descriptions',
      ),
    );
    expect(() => validateOntology({ ...DECLARATION, entityTypeDescriptions: { "   ": "x" } })).toThrow(
      new OntologyError('each entry of "entityTypeDescriptions" must name a type'),
    );
    expect(() => validateOntology({ ...DECLARATION, entityTypeDescriptions: { COMPANY: "" } })).toThrow(
      new OntologyError('each entry of "entityTypeDescriptions" must have a non-empty string description'),
    );
  });

  it("accepts an empty relationship description map and keeps absent keys absent", () => {
    expect(() => validateOntology({ ...DECLARATION, relationshipTypeDescriptions: {} })).not.toThrow();
    const stored = toStoredOntology({
      ...DECLARATION,
      entityTypeDescriptions: {},
      relationshipTypeDescriptions: {},
    }) as unknown as Record<string, unknown>;
    expect(Object.hasOwn(stored, "entityTypeDescriptions")).toBe(false);
    expect(Object.hasOwn(stored, "relationshipTypeDescriptions")).toBe(false);
  });
});

describe("description carrier stored form", () => {
  it("round-trips a described declaration and normalises key spelling", () => {
    const stored = toStoredOntology({
      ...DECLARATION,
      entityTypeDescriptions: { " company ": "  A business.  ", STATE: "A mode." },
      relationshipTypeDescriptions: { TRIGGERS: "Starts another thing." },
    });
    const json = JSON.parse(JSON.stringify(stored)) as unknown;
    expect(json).toEqual({
      entityTypes: ["COMPANY", "STATE"],
      relationshipTypes: ["EMPLOYS", "TRIGGERS"],
      subtypes: [],
      relationships: [],
      acyclicRelationshipTypes: [],
      antisymmetricRelationshipTypes: [],
      entityTypeDescriptions: { COMPANY: "A business.", STATE: "A mode." },
      relationshipTypeDescriptions: { TRIGGERS: "Starts another thing." },
    });
    const read = readStackOntology(json);
    expect([...(read?.entityTypeDescriptions?.entries() ?? [])]).toEqual([
      ["COMPANY", "A business."],
      ["STATE", "A mode."],
    ]);
    expect(read?.relationshipTypeDescriptions?.get("TRIGGERS")).toBe("Starts another thing.");
    expect(JSON.stringify(toStoredOntology(json))).toBe(JSON.stringify(stored));
  });

  it("keeps a bare declaration byte-identical to the pre-description stored shape", () => {
    const stored = toStoredOntology({ entityTypes: ["COMPANY"], relationshipTypes: ["SUPPLIES"] });
    expect(JSON.stringify(stored)).toBe(
      '{"entityTypes":["COMPANY"],"relationshipTypes":["SUPPLIES"],"subtypes":[],' +
        '"relationships":[],"acyclicRelationshipTypes":[],"antisymmetricRelationshipTypes":[]}',
    );
  });
});

describe("default ontology description wording", () => {
  it("describes every declared entity and relationship type", () => {
    const ontology = defaultOntology();
    for (const type of DEFAULT_ENTITY_TYPES) {
      expect(ontology.entityTypeDescriptions?.get(type), `${type} must be described`).toMatch(/(\S)/);
    }
    for (const type of DEFAULT_RELATIONSHIP_TYPES) {
      expect(ontology.relationshipTypeDescriptions?.get(type), `${type} must be described`).toMatch(
        /(\S)/,
      );
    }
  });

  it("marks PART_OF, HAS and IS_A as genuine structural only", () => {
    const ontology = defaultOntology();
    for (const generic of ["PART_OF", "HAS", "IS_A"]) {
      expect(ontology.relationshipTypeDescriptions?.get(generic)).toMatch(/genuine structural/i);
    }
  });

  it("states the direction convention and an in-order example for each antisymmetric type", () => {
    const ontology = defaultOntology();
    expect(ontology.antisymmetricRelationshipTypes).toEqual(["PRECEDES"]);
    for (const type of ontology.antisymmetricRelationshipTypes) {
      const sentence = ontology.relationshipTypeDescriptions?.get(type) ?? "";
      expect(sentence, type).toContain("subject happens BEFORE / precedes object");
    }
    expect(ontology.relationshipTypeDescriptions?.get("PRECEDES")).toMatch(
      /EVENT Backup PRECEDES EVENT Deployment.*before Deployment/,
    );
  });
});
