/**
 * @file packages/llmwiki-kg/ts/src/core/guidance-test-helpers.ts
 * @description Shared assertions for the strict and open extraction-prompt guidance suites.
 *
 * WHY THIS FILE EXISTS. `prompt-guidance.test.ts` (strict) and `open-prompt-guidance.test.ts`
 * (open) both pin the same three facts about a declaration's when-to-use guidance: a rendered
 * example line has one shape, every rendered example is admitted by the very ontology that
 * rendered it, and the guidance block ends where the budget instruction begins. Written twice,
 * that vocabulary became a clone group the `fallow:kg` duplication gate fails on against
 * `FALLOW_BASE=f6cafc32` (26 duplicated lines), and the gate was reporting a real fact: two
 * copies of an assertion can drift apart while both stay green.
 *
 * So the shared vocabulary lives here ONCE and both suites call it. Nothing about what is
 * asserted changes — the regex, the admission call and the block boundary are exactly what the
 * strict suite used before, so every existing expectation still means the same thing.
 *
 * Test-only: only `*.test.ts` files import it, the same way `extraction-harness.ts` is a
 * test-side module that happens to live beside the code it supports.
 */

import { expect } from "vitest";

import { parseTripletsWithOntology, validateOntology, type Ontology } from "./ontology.js";

/**
 * A described ontology declaring two entity kinds and one edge kind, none of the example
 * families: guidance renders, the Examples block cannot.
 */
export const NARROW_ONTOLOGY: Ontology = validateOntology({
  entityTypes: ["COMPANY", "PERSON"],
  relationshipTypes: ["SUPPLIES"],
  entityTypeDescriptions: {
    COMPANY: "A business that sells things.",
    PERSON: "An individual human actor.",
  },
  relationshipTypeDescriptions: { SUPPLIES: "A provider delivers goods to a recipient." },
});

/** One rendered example line: SUBJECT_TYPE SubjectName RELATION OBJECT_TYPE ObjectName. */
const EXAMPLE_LINE = /^- ([A-Z][A-Z_]*) ([A-Za-z0-9_]+) ([A-Z][A-Z_]*) ([A-Z][A-Z_]*) ([A-Za-z0-9_]+)$/;

/**
 * Every line of a rendered prompt that is an example triple.
 *
 * @param prompt - The rendered extraction prompt, strict or open.
 * @returns The example lines in the order the prompt shows them.
 */
export function renderedExamples(prompt: string): readonly string[] {
  return prompt.split("\n").filter((line) => EXAMPLE_LINE.test(line));
}

/**
 * Everything from the guidance heading up to the budget instruction.
 *
 * @param prompt - The rendered extraction prompt, strict or open.
 * @returns The guidance block, so the two renderers can be compared byte for byte.
 */
export function guidanceBlock(prompt: string): string {
  const start = prompt.indexOf("Type guidance (when to use each declared type):");
  const end = prompt.indexOf("Try to limit to the output");
  return prompt.slice(start, end);
}

/**
 * Feeds one rendered example through the ontology's own admission path.
 *
 * @param line - One example line, as the prompt rendered it.
 * @param ontology - The declaration that rendered it.
 * @returns The admitted triplets: exactly one when the example is admissible.
 */
export function admitExample(line: string, ontology: Ontology): readonly unknown[] {
  const match = EXAMPLE_LINE.exec(line);
  const [, subjectType, subjectName, relationType, objectType, objectName] = match ?? [];
  const payload = JSON.stringify({
    triplets: [
      {
        subject: { type: subjectType, name: subjectName },
        relation: { type: relationType },
        object: { type: objectType, name: objectName },
      },
    ],
  });
  return parseTripletsWithOntology(payload, ontology).triplets;
}

/**
 * Asserts a prompt rendered at least one example and that every one is admitted.
 *
 * @param prompt - The rendered extraction prompt.
 * @param ontology - The declaration that rendered it.
 */
export function expectRenderedExamplesAdmitted(prompt: string, ontology: Ontology): void {
  const examples = renderedExamples(prompt);
  expect(examples.length).toBeGreaterThan(0);
  for (const line of examples) {
    expect(admitExample(line, ontology), line).toHaveLength(1);
  }
}
