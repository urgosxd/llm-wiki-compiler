/**
 * @file packages/llmwiki-kg/ts/src/core/antisymmetry-contract.test.ts
 * @description The boundary contract of `antisymmetricRelationshipTypes`, pinned from the outside.
 *
 * WHY THIS FILE EXISTS. `antisymmetricRelationshipTypes` is an axiom a Stack declares, and the
 * declaration surface has three boundaries a caller can reach: `validateOntology` (library call),
 * `toStoredOntology`/`readStackOntology` (the `stacks.ontology` column), and
 * `withDefaultVocabulary` (admission). Each one has its own refusal and its own silence, and a
 * message or a default that drifts between them would still leave every single-path test green.
 *
 * So these probes exercise the SAME rule through every boundary it crosses, exact message included:
 * every non-array shape, every non-string entry, an alias that folds to an undeclared name, the
 * declaration order a dedupe preserves, the independence of the two axiom lists, a stored row
 * written before the key existed, the write-time refusal, and the default's non-merge.
 */

import { describe, expect, it } from "vitest";

import { validateOntology } from "./ontology.js";
import { readStackOntology, toStoredOntology } from "./stack_ontology.js";
import { withDefaultVocabulary } from "./default_ontology.js";

/** Two entity types and three relationships, so an axiom has something to name. */
const BASE = {
  entityTypes: ["ACTIVO", "FIRMA"],
  relationshipTypes: ["PRECEDES", "IS_PART_OF", "DEPENDS_ON"],
};

/** The message a refusal carries, or `"NO_THROW"` when the call accepted the input. */
const msg = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  return "NO_THROW";
};

describe("antisymmetricRelationshipTypes refusals", () => {
  it("refuses every non-array shape with the exact message", () => {
    for (const bad of ["x", 42, {}, null, true]) {
      expect(msg(() => validateOntology({ ...BASE, antisymmetricRelationshipTypes: bad }))).toBe(
        'ontology field "antisymmetricRelationshipTypes" must be an array',
      );
    }
  });

  it("refuses non-string, blank and nested entries with the exact message", () => {
    for (const bad of ["", "   ", 7, null, [], {}]) {
      expect(
        msg(() => validateOntology({ ...BASE, antisymmetricRelationshipTypes: [bad] })),
      ).toBe(
        'ontology field "antisymmetricRelationshipTypes" contains a non-string or empty type name',
      );
    }
  });

  it("refuses an alias-folded name that is undeclared, naming the folded form", () => {
    const input = {
      entityTypes: ["A"],
      relationshipTypes: ["DEPENDS_ON"],
      antisymmetricRelationshipTypes: ["is part of"],
    };
    expect(msg(() => validateOntology(input))).toBe(
      'ontology "antisymmetricRelationshipTypes" declares "PART_OF", which is not declared in "relationshipTypes"',
    );
  });
});

describe("antisymmetricRelationshipTypes declaration", () => {
  it("preserves declaration order when deduping aliases", () => {
    const ontology = validateOntology({
      ...BASE,
      antisymmetricRelationshipTypes: ["depends on", "is part of", "PART_OF"],
    });
    expect(ontology.antisymmetricRelationshipTypes).toEqual(["DEPENDS_ON", "PART_OF"]);
  });

  it("keeps both axioms independent and acyclicity behavior unchanged", () => {
    const both = validateOntology({
      ...BASE,
      acyclicRelationshipTypes: ["DEPENDS_ON"],
      antisymmetricRelationshipTypes: ["PRECEDES"],
    });
    expect(both.acyclicRelationshipTypes).toEqual(["DEPENDS_ON"]);
    expect(both.antisymmetricRelationshipTypes).toEqual(["PRECEDES"]);
    expect(
      validateOntology({ ...BASE, acyclicRelationshipTypes: ["DEPENDS_ON"] })
        .antisymmetricRelationshipTypes,
    ).toEqual([]);
  });
});

describe("antisymmetricRelationshipTypes storage and defaults", () => {
  it("accepts null/undefined reads and keeps a legacy row's acyclicity", () => {
    expect(readStackOntology(null)).toBeUndefined();
    expect(readStackOntology(undefined)).toBeUndefined();
    const legacy = {
      entityTypes: ["A"],
      relationshipTypes: ["R"],
      subtypes: [],
      relationships: [],
      acyclicRelationshipTypes: ["R"],
    };
    expect(readStackOntology(legacy)?.antisymmetricRelationshipTypes).toEqual([]);
    expect(readStackOntology(legacy)?.acyclicRelationshipTypes).toEqual(["R"]);
  });

  it("round-trips a declared list and refuses an undeclared one at write time", () => {
    const stored = toStoredOntology({ ...BASE, antisymmetricRelationshipTypes: ["precedes"] });
    const json = JSON.parse(JSON.stringify(stored)) as unknown;
    expect(readStackOntology(json)?.antisymmetricRelationshipTypes).toEqual(["PRECEDES"]);
    expect(
      msg(() => toStoredOntology({ ...BASE, antisymmetricRelationshipTypes: ["SUPPLIES"] })),
    ).toBe(
      'ontology "antisymmetricRelationshipTypes" declares "SUPPLIES", which is not declared in "relationshipTypes"',
    );
  });

  it("default vocabulary never merges PRECEDES antisymmetry into a declared ontology", () => {
    const declared = validateOntology({ entityTypes: ["SERVICE"], relationshipTypes: ["PRECEDES"] });
    expect(withDefaultVocabulary(declared).antisymmetricRelationshipTypes).toEqual([]);
    const own = validateOntology({
      entityTypes: ["SERVICE"],
      relationshipTypes: ["DEPENDS_ON"],
      antisymmetricRelationshipTypes: ["DEPENDS_ON"],
    });
    expect(withDefaultVocabulary(own).antisymmetricRelationshipTypes).toEqual(["DEPENDS_ON"]);
  });
});
