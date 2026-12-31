/**
 * @file packages/llmwiki-kg/ts/src/core/default-vocabulary-guidance.test.ts
 * @description The default entity-type guidance reaches a declaration that left those types silent.
 *
 * WHY THIS FILE EXISTS. A Stack that declares entity types without `entityTypeDescriptions`
 * used to gain the default vocabulary at admission while staying silent in the prompt, so the
 * model saw the labels with no rule for choosing between them. `withDefaultVocabulary` must fill
 * only the gaps: every default entity type without a declared description receives the default
 * vocabulary's sentence, a declared description prevails verbatim, and custom or relationship
 * types gain nothing. These tests exercise that contract through `withDefaultVocabulary` and the
 * rendered extraction prompt, the same public path extraction runs on.
 */

import { describe, expect, it } from "vitest";

import { DEFAULT_ENTITY_TYPE_DESCRIPTIONS } from "./default-ontology-descriptions.js";
import { DEFAULT_ENTITY_TYPES, withDefaultVocabulary } from "./default_ontology.js";
import { buildExtractionPrompt } from "./graph-prompt.js";
import { validateOntology, type Ontology } from "./ontology.js";

const GUIDANCE_HEADING = "Type guidance (when to use each declared type):";

/**
 * The canonical default guidance sentence for one default entity type.
 *
 * @param type - One of `DEFAULT_ENTITY_TYPES`.
 * @returns The exact sentence the default ontology declares for it.
 */
function defaultDescription(type: string): string {
  const description = DEFAULT_ENTITY_TYPE_DESCRIPTIONS[type];
  if (description === undefined) throw new Error(`no default description for ${type}`);
  return description;
}

/**
 * Renders the strict extraction prompt for one declaration after the default-vocabulary merge.
 *
 * @param declaration - A valid ontology declaration, as stored JSON.
 * @returns The prompt the extractor would send for that Stack.
 */
function renderPrompt(declaration: unknown): string {
  const resolved = withDefaultVocabulary(validateOntology(declaration));
  return buildExtractionPrompt("body", 0, "demo", resolved);
}

/**
 * A hand-built ontology carrying no `entityTypeDescriptions` key at all.
 *
 * @returns An ontology literal in the shape a caller who predates descriptions might build.
 */
function handBuiltSilentOntology(): Ontology {
  return {
    entityTypes: ["COMPANY"],
    relationshipTypes: ["EMPLOYS"],
    subtypes: [],
    parentsOf: new Map(),
    constraintsOf: new Map(),
    acyclicRelationshipTypes: [],
    antisymmetricRelationshipTypes: [],
    requirements: [],
  };
}

describe("a legacy ontology with no descriptions gains the default guidance", () => {
  it("fills every default entity type and renders the guidance block", () => {
    const resolved = withDefaultVocabulary(
      validateOntology({ entityTypes: ["COMPANY", "PERSON"], relationshipTypes: ["EMPLOYS"] }),
    );
    for (const type of DEFAULT_ENTITY_TYPES) {
      expect(resolved.entityTypeDescriptions?.get(type), type).toBe(defaultDescription(type));
    }
    const prompt = renderPrompt({
      entityTypes: ["COMPANY", "PERSON"],
      relationshipTypes: ["EMPLOYS"],
    });
    expect(prompt).toContain(GUIDANCE_HEADING);
    expect(prompt).toContain(`- COMPANY: ${defaultDescription("COMPANY")}`);
    expect(prompt).toContain(`- PERSON: ${defaultDescription("PERSON")}`);
    expect(prompt).not.toContain("- EMPLOYS:");
  });

  it("treats an undefined description map as silent without mutating the input", () => {
    const legacy = handBuiltSilentOntology();
    const resolved = withDefaultVocabulary(legacy);

    expect(legacy.entityTypeDescriptions).toBeUndefined();
    expect(resolved).not.toBe(legacy);
    expect(resolved.entityTypeDescriptions?.get("COMPANY")).toBe(defaultDescription("COMPANY"));
    expect(buildExtractionPrompt("body", 0, "demo", resolved)).toContain(
      `- COMPANY: ${defaultDescription("COMPANY")}`,
    );
  });
});

describe("the guidance merge keeps the early-return rule exact", () => {
  it("fills guidance on the early-return path where all 21 defaults are declared silently", () => {
    const declared = validateOntology({
      entityTypes: [...DEFAULT_ENTITY_TYPES],
      relationshipTypes: ["SUPPLIES"],
    });
    const resolved = withDefaultVocabulary(declared);

    expect(resolved).not.toBe(declared);
    expect(resolved.entityTypes).toEqual([...DEFAULT_ENTITY_TYPES]);
    for (const type of DEFAULT_ENTITY_TYPES) {
      expect(resolved.entityTypeDescriptions?.get(type), type).toBe(defaultDescription(type));
    }
    expect(buildExtractionPrompt("body", 0, "demo", resolved)).toContain(GUIDANCE_HEADING);
  });

  it("returns the same ontology when both vocabulary and descriptions are already complete", () => {
    const declared = validateOntology({
      entityTypes: [...DEFAULT_ENTITY_TYPES],
      relationshipTypes: ["SUPPLIES"],
      entityTypeDescriptions: Object.fromEntries(
        DEFAULT_ENTITY_TYPES.map((type) => [type, defaultDescription(type)]),
      ),
    });
    expect(withDefaultVocabulary(declared)).toBe(declared);
  });
});

describe("a declared description prevails over the default", () => {
  it("keeps the declared sentence and never substitutes the default wording", () => {
    const resolved = withDefaultVocabulary(
      validateOntology({
        entityTypes: ["COMPANY"],
        relationshipTypes: ["EMPLOYS"],
        entityTypeDescriptions: { COMPANY: "Our own company sentence." },
      }),
    );
    const prompt = renderPrompt({
      entityTypes: ["COMPANY"],
      relationshipTypes: ["EMPLOYS"],
      entityTypeDescriptions: { COMPANY: "Our own company sentence." },
    });

    expect(resolved.entityTypeDescriptions?.get("COMPANY")).toBe("Our own company sentence.");
    expect(prompt).toContain("- COMPANY: Our own company sentence.");
    expect(prompt).not.toContain(defaultDescription("COMPANY"));
  });
});

describe("custom types stay intact", () => {
  it("preserves custom declarations, leaves silent custom types silent and widens normally", () => {
    const resolved = withDefaultVocabulary(
      validateOntology({
        entityTypes: ["COMPANY", "WIDGET", "GADGET"],
        relationshipTypes: ["EMPLOYS"],
        entityTypeDescriptions: { WIDGET: "A custom widget." },
      }),
    );
    const prompt = renderPrompt({
      entityTypes: ["COMPANY", "WIDGET", "GADGET"],
      relationshipTypes: ["EMPLOYS"],
      entityTypeDescriptions: { WIDGET: "A custom widget." },
    });

    expect(resolved.entityTypes).toEqual(expect.arrayContaining(["WIDGET", "GADGET", "COMPANY"]));
    expect(resolved.entityTypeDescriptions?.get("WIDGET")).toBe("A custom widget.");
    expect(resolved.entityTypeDescriptions?.has("GADGET")).toBe(false);
    expect(prompt).toContain("- WIDGET: A custom widget.");
    expect(prompt).not.toContain("- GADGET:");
  });

  it("adds no description to a custom type in a legacy ontology", () => {
    const resolved = withDefaultVocabulary(
      validateOntology({ entityTypes: ["EPIC"], relationshipTypes: ["SUPPLIES"] }),
    );
    expect(resolved.entityTypeDescriptions?.has("EPIC")).toBe(false);
    expect(resolved.entityTypeDescriptions?.has("COMPANY")).toBe(true);
  });
});

describe("per-type coverage in one resolved ontology", () => {
  it("gives a silent default type guidance while a declared default keeps its own text", () => {
    const declaration = {
      entityTypes: ["COMPANY", "PERSON"],
      relationshipTypes: ["EMPLOYS"],
      entityTypeDescriptions: { COMPANY: "Declared company guidance." },
    };
    const resolved = withDefaultVocabulary(validateOntology(declaration));
    const prompt = renderPrompt(declaration);

    expect(resolved.entityTypeDescriptions?.get("COMPANY")).toBe("Declared company guidance.");
    expect(resolved.entityTypeDescriptions?.get("PERSON")).toBe(defaultDescription("PERSON"));
    expect(prompt).toContain("- COMPANY: Declared company guidance.");
    expect(prompt).toContain(`- PERSON: ${defaultDescription("PERSON")}`);
    expect(prompt).not.toContain(defaultDescription("COMPANY"));
  });
});
