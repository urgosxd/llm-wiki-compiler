/**
 * @file packages/llmwiki-kg/ts/src/core/kg-negation-guard-probe.test.ts
 * @description Independent regression probes for S1-S2 of odd/tasks/kg-negation-guard.md.
 * S1: strict-mode invariants hold on every schema object, and all four prompt renders
 * carry the explicit-force rule with no `null` path. S2: `storedForceOf(null, null)`
 * stays `STATED_FORCE`.
 */
import "./extraction-provider-env.js";

import { describe, expect, it } from "vitest";

import { STATED_FORCE, storedForceOf } from "./claim-force.js";
import { defaultOntology } from "./default_ontology.js";
import {
  buildExtractionPrompt,
  buildOpenExtractionPrompt,
  buildOpenToolSchema,
  buildToolSchema,
} from "./graph-prompt.js";
import { validateOntology } from "./ontology.js";

const ONTOLOGY = validateOntology({
  entityTypes: ["ORGANIZATION", "PERSON"],
  relationshipTypes: ["SUPPLIES"],
});

/** Collects every subschema that declares `properties`, wherever it sits. */
function visitObjects(node: unknown, visit: (o: Record<string, unknown>) => void): void {
  if (Array.isArray(node)) {
    for (const item of node) visitObjects(item, visit);
    return;
  }
  if (!node || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  if (record["properties"] && typeof record["properties"] === "object") visit(record);
  for (const value of Object.values(record)) visitObjects(value, visit);
}

describe("independent probe S1: strict-mode invariants hold on every schema object", () => {
  for (const [name, schema] of [
    ["strict-default", buildToolSchema()],
    ["strict-ontology", buildToolSchema(ONTOLOGY)],
    ["open-default", buildOpenToolSchema()],
    ["open-ontology", buildOpenToolSchema(ONTOLOGY)],
  ] as const) {
    it(`${name} closes every object and requires every property`, () => {
      const objects: Record<string, unknown>[] = [];
      visitObjects((schema as { parameters: unknown }).parameters, (o) => objects.push(o));
      expect(objects.length).toBeGreaterThan(3);
      for (const o of objects) {
        expect(o["additionalProperties"]).toBe(false);
        expect([...((o["required"] as string[]) ?? [])].sort()).toEqual(
          Object.keys((o["properties"] as object) ?? {}).sort(),
        );
      }
    });
  }
});

describe("independent probe S1: four prompt renders carry the rule without null", () => {
  it("never mentions null and states both force rules", () => {
    for (const prompt of [
      buildExtractionPrompt("body", 0, "demo"),
      buildExtractionPrompt("body", 0, "demo", defaultOntology()),
      buildOpenExtractionPrompt("body", 0, "demo"),
      buildOpenExtractionPrompt("body", 0, "demo", ONTOLOGY),
    ]) {
      expect(prompt.toLowerCase()).not.toContain("null");
      expect(prompt).toContain('polarity "negative" and one of the admitted modality values');
      expect(prompt).toContain('polarity "positive" and modality "asserted"');
    }
  });
});

describe("independent probe S2: old null/null rows read as STATED_FORCE", () => {
  it("storedForceOf(null,null) is STATED_FORCE and explicit force passes through", () => {
    expect(storedForceOf(null, null)).toBe(STATED_FORCE);
    expect(storedForceOf(undefined, undefined)).toBe(STATED_FORCE);
    expect(storedForceOf("negative", "required")).toEqual({
      polarity: "negative",
      modality: "required",
    });
  });
});
