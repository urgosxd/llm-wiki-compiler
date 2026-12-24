/**
 * @file packages/llmwiki-kg/ts/src/core/stack-ontology.test.ts
 * @description How the optional description keys survive the stored column.
 *
 * WHY THIS FILE EXISTS. `validateOntology` ignores unknown top-level keys and
 * `toStoredOntology` re-serialises field by field, so a declaration description that
 * is not explicitly carried into the stored document is silently dropped on write.
 * Absent keys must stay absent, so an existing stored declaration serialises byte for
 * byte as it did before descriptions existed.
 */

import { describe, expect, it } from "vitest";

import { StackCreate } from "../dto.js";
import { readStackOntology, toStoredOntology } from "./stack_ontology.js";

/** A declaration that carries no descriptions. */
const BARE = {
  entityTypes: ["COMPANY"],
  relationshipTypes: ["SUPPLIES"],
};

/** A declaration that carries one description of each kind. */
const DESCRIBED = {
  entityTypes: ["COMPANY", "STATE"],
  relationshipTypes: ["SUPPLIES", "TRIGGERS"],
  entityTypeDescriptions: { company: "A legal business entity.", state: "A mode." },
  relationshipTypeDescriptions: { triggers: "Causes another thing to start." },
};

describe("descriptions through the stored column", () => {
  it("keeps absent description keys absent from the stored JSON", () => {
    const stored = toStoredOntology(BARE) as unknown as Record<string, unknown>;
    expect(Object.hasOwn(stored, "entityTypeDescriptions")).toBe(false);
    expect(Object.hasOwn(stored, "relationshipTypeDescriptions")).toBe(false);
  });

  it("round-trips descriptions from declaration to column to ontology", () => {
    const stored = toStoredOntology(DESCRIBED);
    expect(stored.entityTypeDescriptions).toEqual({
      COMPANY: "A legal business entity.",
      STATE: "A mode.",
    });
    expect(stored.relationshipTypeDescriptions).toEqual({
      TRIGGERS: "Causes another thing to start.",
    });
    const read = readStackOntology(JSON.parse(JSON.stringify(stored)) as unknown);
    expect(read?.entityTypeDescriptions?.get("COMPANY")).toBe("A legal business entity.");
    expect(read?.relationshipTypeDescriptions?.get("TRIGGERS")).toBe(
      "Causes another thing to start.",
    );
  });
});

describe("re-validated ontologies round-trip their descriptions", () => {
  it("is idempotent for a declaration carrying descriptions", () => {
    const once = toStoredOntology(DESCRIBED);
    const twice = toStoredOntology(readStackOntology(JSON.parse(JSON.stringify(once))) as unknown);

    expect(JSON.stringify(twice)).toBe(JSON.stringify(once));
    expect(twice.entityTypeDescriptions).toEqual({ COMPANY: "A legal business entity.", STATE: "A mode." });
  });
});

describe("descriptions through the Stack request write path", () => {
  it("carries descriptions on the parsed create body", () => {
    const parsed = StackCreate.parse({ name: "S", domain: "s-slug", ontology: DESCRIBED });
    expect(parsed.ontology?.entityTypeDescriptions?.["STATE"]).toBe("A mode.");
    expect(parsed.ontology?.relationshipTypeDescriptions?.["TRIGGERS"]).toBe(
      "Causes another thing to start.",
    );
  });

  it("refuses to store a description naming an undeclared type", () => {
    expect(() =>
      toStoredOntology({ ...BARE, entityTypeDescriptions: { GHOST: "Not declared." } }),
    ).toThrow(/entityTypeDescriptions.*GHOST/);
  });
});
