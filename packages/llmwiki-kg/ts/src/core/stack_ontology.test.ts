/**
 * @file packages/llmwiki-kg/ts/src/core/stack_ontology.test.ts
 * @description Reading a Stack's stored ontology, and filling one in.
 *
 * WHY THIS FILE EXISTS. The HTTP surface cannot carry an ontology: the oracle's
 * `StackCreate`, `StackUpdate` and `StackResponse` have no such field, and
 * `stacks.ts` repeats Python's `_STACK_COLUMNS` verbatim because response key
 * order is contractual. So the column has to be populated another way, and the
 * two operations that matter are "read whatever is stored" and "store a reviewed
 * declaration".
 *
 * The load-bearing rule is that NULL MEANS THE ORACLE BEHAVIOUR, not an empty
 * ontology. `validateOntology` rejects an empty declaration, so coercing null to
 * `{}` would put every unconfigured Stack into enforcement mode and start
 * rejecting triplets it accepts today.
 */

import { describe, expect, it } from "vitest";

import { admitStandaloneEntities, validateOntology } from "./ontology.js";
import { withDefaultVocabulary } from "./default_ontology.js";
import { readStackOntology, toStoredOntology } from "./stack_ontology.js";

/** A Stack row carrying a declaration. */
const STORED = {
  entityTypes: ["ORGANIZATION", "COMPANY"],
  relationshipTypes: ["SUPPLIES"],
  subtypes: [{ child: "COMPANY", parent: "ORGANIZATION" }],
};

describe("readStackOntology", () => {
  it("returns undefined for a null column, meaning oracle behaviour", () => {
    expect(readStackOntology(null)).toBeUndefined();
  });

  it("returns undefined for an absent column", () => {
    expect(readStackOntology(undefined)).toBeUndefined();
  });

  it("validates and returns a stored declaration", () => {
    const ontology = readStackOntology(STORED);
    expect(ontology?.entityTypes).toEqual(["ORGANIZATION", "COMPANY"]);
    expect(ontology?.subtypes).toHaveLength(1);
  });

  it("fails loudly on a malformed declaration instead of admitting everything", () => {
    expect(() => readStackOntology({ entityTypes: [] })).toThrow(/malformed|entityTypes/i);
  });

  it("normalises stored type names the same way the parser will", () => {
    const ontology = readStackOntology({
      entityTypes: ["organization", "Company"],
      relationshipTypes: ["supplies"],
    });
    expect(ontology?.entityTypes).toEqual(["ORGANIZATION", "COMPANY"]);
  });
});

describe("toStoredOntology", () => {
  it("produces a JSON-storable object with normalised names", () => {
    const stored = toStoredOntology({
      entityTypes: ["organization"],
      relationshipTypes: ["supplies"],
    });
    expect(stored).toEqual({
      entityTypes: ["ORGANIZATION"],
      relationshipTypes: ["SUPPLIES"],
      subtypes: [],
      relationships: [],
      acyclicRelationshipTypes: [],
      antisymmetricRelationshipTypes: [],
    });
  });

  it("refuses to produce a declaration the reader would reject", () => {
    expect(() => toStoredOntology({ entityTypes: [], relationshipTypes: ["supplies"] })).toThrow();
  });

  it("round-trips through the reader unchanged", () => {
    const stored = toStoredOntology(STORED);
    const read = readStackOntology(stored);
    expect(read?.entityTypes).toEqual(["ORGANIZATION", "COMPANY"]);
    expect(read?.subtypes).toEqual([{ child: "COMPANY", parent: "ORGANIZATION" }]);
  });
});

/**
 * The default vocabulary is a FLOOR under a declaration, never a replacement.
 *
 * The merge belongs to ADMISSION, not to the reader: `readStackOntology` answers "what is
 * stored" and the type linters read that answer, so merging there would report every
 * default type as a declared-but-unused type -- attributing to a human a declaration they
 * never made. The admission boundaries (`resolveOntology` in the kg dimension,
 * `ontologyArgument` in the HTTP ingest) apply this before they enforce.
 *
 * The control type matters as much as the admitted one: a merge that widened the allowlist
 * to "anything" would pass the first assertion and destroy the point of declaring a
 * vocabulary at all.
 */
describe("withDefaultVocabulary", () => {
  it("merges the defaults under a declaration and leaves its hierarchy untouched", () => {
    const ontology = withDefaultVocabulary(validateOntology(STORED));
    expect(ontology.entityTypes).toEqual(
      expect.arrayContaining(["ORGANIZATION", "COMPANY", "CODE", "DIAGRAM"]),
    );
    expect(ontology.subtypes).toEqual([{ child: "COMPANY", parent: "ORGANIZATION" }]);
    expect(ontology.relationshipTypes).toEqual(["SUPPLIES"]);
  });

  it("admits a block kind the declaration never listed and still refuses an undeclared type", () => {
    const ontology = withDefaultVocabulary(validateOntology(STORED));
    const admitted = admitStandaloneEntities(
      [
        { name: "flow", type: "DIAGRAM" },
        { name: "yacht", type: "BOAT" },
      ],
      ontology,
    );
    expect(admitted.map((entity) => entity.type)).toEqual(["DIAGRAM"]);
  });
});

/**
 * The acyclicity declaration has to reach the column, not just the validator.
 * `validateOntology` ignores unknown top-level keys, so a declaration that passes
 * validation and is then dropped on the way into `stacks.ontology` would look
 * exactly like one that worked.
 */
describe("acyclicity declaration through the column", () => {
  it("still reads a stored declaration that carries no acyclicity key", () => {
    const ontology = readStackOntology(STORED);
    expect(ontology?.acyclicRelationshipTypes).toEqual([]);
    expect(ontology?.entityTypes).toEqual(["ORGANIZATION", "COMPANY"]);
    expect(ontology?.relationshipTypes).toEqual(["SUPPLIES"]);
    expect(ontology?.subtypes).toEqual([{ child: "COMPANY", parent: "ORGANIZATION" }]);
  });

  it("stores the declared acyclic types and reads them back intact", () => {
    const stored = toStoredOntology({
      entityTypes: ["SERVICE"],
      relationshipTypes: ["DEPENDS_ON", "PART_OF"],
      acyclicRelationshipTypes: ["depends on"],
    });

    expect(stored.acyclicRelationshipTypes).toEqual(["DEPENDS_ON"]);
    const storedJson = JSON.parse(JSON.stringify(stored)) as unknown;
    expect(readStackOntology(storedJson)?.acyclicRelationshipTypes).toEqual(["DEPENDS_ON"]);
  });

  it("refuses to store an acyclicity declaration naming an undeclared type", () => {
    expect(() =>
      toStoredOntology({
        entityTypes: ["SERVICE"],
        relationshipTypes: ["PART_OF"],
        acyclicRelationshipTypes: ["DEPENDS_ON"],
      }),
    ).toThrow(/DEPENDS_ON/);
  });
});

/**
 * Antisymmetry rides the same column as acyclicity: it validates, it has to reach the
 * stored document, and the reader has to tolerate a row written before the key existed.
 */
describe("antisymmetry declaration through the column", () => {
  it("still reads a stored declaration that carries no antisymmetry key", () => {
    expect(readStackOntology(STORED)?.antisymmetricRelationshipTypes).toEqual([]);
  });

  it("stores the declared antisymmetric types and reads them back intact", () => {
    const stored = toStoredOntology({
      entityTypes: ["ACTIVO", "FIRMA"],
      relationshipTypes: ["PRECEDES", "PART_OF"],
      antisymmetricRelationshipTypes: ["precedes"],
    });

    expect(stored.antisymmetricRelationshipTypes).toEqual(["PRECEDES"]);
    const storedJson = JSON.parse(JSON.stringify(stored)) as unknown;
    expect(readStackOntology(storedJson)?.antisymmetricRelationshipTypes).toEqual(["PRECEDES"]);
  });

  it("refuses to store an antisymmetry declaration naming an undeclared type", () => {
    expect(() =>
      toStoredOntology({
        entityTypes: ["SERVICE"],
        relationshipTypes: ["PART_OF"],
        antisymmetricRelationshipTypes: ["PRECEDES"],
      }),
    ).toThrow(/PRECEDES/);
  });

  it("does not merge the default antisymmetry axiom into a declared ontology", () => {
    // `withDefaultVocabulary` widens only the entity vocabulary, so the default's
    // `PRECEDES` must not start applying to a Stack that declared its own ontology
    // without naming it.
    const ontology = withDefaultVocabulary(
      validateOntology({ entityTypes: ["SERVICE"], relationshipTypes: ["PRECEDES"] }),
    );
    expect(ontology.relationshipTypes).toEqual(["PRECEDES"]);
    expect(ontology.antisymmetricRelationshipTypes).toEqual([]);
  });
});
