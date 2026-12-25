/**
 * @file packages/llmwiki-kg/ts/src/core/prompt-guidance.test.ts
 * @description The extraction prompt carries the ontology's when-to-use guidance and admissible examples.
 *
 * WHY THIS FILE EXISTS. A type allowlist says which labels are legal but not which one fits a
 * sentence, so the declaration's description maps must reach the model through the prompt text.
 * These tests pin the three boundaries of that guidance: an ontology without descriptions leaves
 * the prompt byte-identical to the oracle's, described types render name plus sentence, and every
 * rendered example is admitted by the very ontology that rendered it.
 *
 * The guidance was strict-only when this file was written, and the open prompt's own guidance is
 * now pinned in `open-prompt-guidance.test.ts`; the route-level case below was re-scoped from
 * asserting the open prompt lacked the guidance to asserting it carries it while the contract
 * stays open.
 */

import "./extraction-provider-env.js";

import { describe, expect, it } from "vitest";

import { defaultOntology } from "./default_ontology.js";
import { DEFAULT_STRICT_EXTRACTION_PROMPT } from "./extraction-prompt.fixture.js";
import {
  chunk,
  lastToolPrompt,
  recorded,
  restoreToolCall,
  setToolResponse,
  stubToolCall,
} from "./extraction-harness.js";
import { extractGraphFromChunks } from "./graph-extraction.js";
import { buildExtractionPrompt, buildToolSchema } from "./graph-prompt.js";
import { parseTripletsWithOntology, validateOntology, type Ontology } from "./ontology.js";

/**
 * The strict prompt byte-for-byte before T3 added guidance, copied verbatim from the pre-T3
 * fixture (`72ca4c72:packages/llmwiki-kg/ts/src/core/extraction-prompt.fixture.ts`). Pinned here
 * because the committed fixture now holds the default-ontology prompt.
 */
const PRE_GUIDANCE_PROMPT =
  "Given the following text, extract the knowledge graph according to the provided schema. " +
  "A relation or attribute the text does not assert must NOT be emitted: do not connect an " +
  "entity to a type or property the text leaves unspecified. " +
  'An explicitly stated denial is still a relation: emit it with polarity "negative". ' +
  "When the text states no polarity or modality force, answer null for polarity and modality " +
  "together instead of rounding to positive/asserted. " +
  "Try to limit to the output 20 extracted triplets\n" +
  "-------\n" +
  "chunk_index: 0\nstack_name: demo\n\nbody\n" +
  "-------\n";

/** A described ontology declaring none of the example families. */
const NARROW = validateOntology({
  entityTypes: ["COMPANY", "PERSON"],
  relationshipTypes: ["SUPPLIES"],
  entityTypeDescriptions: {
    COMPANY: "A business that sells things.",
    PERSON: "An individual human actor.",
  },
  relationshipTypeDescriptions: { SUPPLIES: "A provider delivers goods to a recipient." },
});

/** A described ontology declaring one example family, to prove the filtering. */
const PARTIAL = validateOntology({
  entityTypes: ["PERSON", "PROCESS"],
  relationshipTypes: ["ACTS_IN"],
  entityTypeDescriptions: { PERSON: "An individual human actor." },
  relationshipTypeDescriptions: { ACTS_IN: "An actor participates in a process." },
});

/** One rendered example line: SUBJECT_TYPE SubjectName RELATION OBJECT_TYPE ObjectName. */
const EXAMPLE_LINE = /^- ([A-Z][A-Z_]*) ([A-Za-z0-9_]+) ([A-Z][A-Z_]*) ([A-Z][A-Z_]*) ([A-Za-z0-9_]+)$/;

/** Every line of the prompt that is an example triple. */
function renderedExamples(prompt: string): readonly string[] {
  return prompt.split("\n").filter((line) => EXAMPLE_LINE.test(line));
}

/** Feeds one rendered example through the ontology's own admission path. */
function admitExample(line: string, ontology: Ontology): readonly unknown[] {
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

describe("an ontology without descriptions leaves the strict prompt untouched", () => {
  it("matches the pre-guidance bytes when no ontology is passed", () => {
    expect(buildExtractionPrompt("body", 0, "demo")).toBe(PRE_GUIDANCE_PROMPT);
  });

  it("matches the pre-guidance bytes when the ontology carries no descriptions", () => {
    const bare = validateOntology({
      entityTypes: ["COMPANY", "PERSON"],
      relationshipTypes: ["SUPPLIES"],
    });
    expect(buildExtractionPrompt("body", 0, "demo", bare)).toBe(PRE_GUIDANCE_PROMPT);
  });

  it("matches the pre-guidance bytes when description maps are empty objects", () => {
    const empty = validateOntology({
      entityTypes: ["COMPANY", "PERSON"],
      relationshipTypes: ["SUPPLIES"],
      entityTypeDescriptions: {},
      relationshipTypeDescriptions: {},
    });
    expect(buildExtractionPrompt("body", 0, "demo", empty)).toBe(PRE_GUIDANCE_PROMPT);
  });
});

describe("described types render name plus when-to-use sentence", () => {
  it("renders each described entity and relationship type", () => {
    const prompt = buildExtractionPrompt("body", 0, "demo", NARROW);
    expect(prompt).toContain("- COMPANY: A business that sells things.");
    expect(prompt).toContain("- PERSON: An individual human actor.");
    expect(prompt).toContain("- SUPPLIES: A provider delivers goods to a recipient.");
  });

  it("omits a declared type that carries no description", () => {
    expect(buildExtractionPrompt("body", 0, "demo", PARTIAL)).not.toContain("- PROCESS:");
  });
});

describe("the default ontology guidance reaches the strict prompt", () => {
  it("carries guidance for CONSTRAINS, DEFINES and the new entity types", () => {
    const prompt = buildExtractionPrompt("body", 0, "demo", defaultOntology());
    const ontology = defaultOntology();
    expect(prompt).toContain("CONSTRAINS: A requirement, precondition, document, decision, or order limits");
    expect(prompt).toContain("DEFINES: A document, requirement, decision, or concept states");
    for (const type of ["STATE", "PRECONDITION", "ORDER"]) {
      expect(prompt).toContain(`- ${type}: ${ontology.entityTypeDescriptions?.get(type) ?? ""}`);
    }
    expect(prompt).toContain("PART_OF: Genuine structural membership only");
  });

  it("differs from the no-ontology prompt and equals the pinned fixture", () => {
    const withDefault = buildExtractionPrompt("body", 0, "demo", defaultOntology());
    expect(withDefault).not.toBe(buildExtractionPrompt("body", 0, "demo"));
    expect(withDefault).toBe(DEFAULT_STRICT_EXTRACTION_PROMPT);
  });
});

describe("rendered examples are admissible under their own ontology", () => {
  it("admits every example line the default ontology renders", () => {
    const ontology = defaultOntology();
    const prompt = buildExtractionPrompt("body", 0, "demo", ontology);
    const examples = renderedExamples(prompt);
    expect(examples.length).toBeGreaterThan(0);
    for (const line of examples) {
      expect(admitExample(line, ontology), line).toHaveLength(1);
    }
  });

  it("renders only examples whose types the ontology declares", () => {
    const prompt = buildExtractionPrompt("body", 0, "demo", PARTIAL);
    const examples = renderedExamples(prompt);
    expect(examples).toEqual(["- PERSON Ada ACTS_IN PROCESS Deployment"]);
    expect(admitExample(examples[0] ?? "", PARTIAL)).toHaveLength(1);
  });

  it("renders no examples block when none of the example types is declared", () => {
    expect(buildExtractionPrompt("body", 0, "demo", NARROW)).not.toContain("Examples");
  });

  it("filters an example its own constraint refuses even with descriptions present", () => {
    const constrained = validateOntology({
      entityTypes: ["REQUIREMENT", "PROCESS", "DOCUMENT"],
      relationshipTypes: ["CONSTRAINS"],
      relationships: [{ type: "CONSTRAINS", domains: ["DOCUMENT"], ranges: [] }],
      entityTypeDescriptions: {
        REQUIREMENT: "A condition that must be satisfied.",
        PROCESS: "An activity with a beginning and an end.",
        DOCUMENT: "A written artifact such as a policy.",
      },
      relationshipTypeDescriptions: { CONSTRAINS: "A document limits what a process may do." },
    });
    const prompt = buildExtractionPrompt("body", 0, "demo", constrained);

    expect(prompt).toContain("CONSTRAINS: A document limits what a process may do.");
    expect(renderedExamples(prompt)).toEqual([]);
  });
});

describe("the default ontology describes every declared type", () => {
  it("has a when-to-use sentence for every entity and relationship type", () => {
    const ontology = defaultOntology();
    for (const type of ontology.entityTypes) {
      expect(ontology.entityTypeDescriptions?.get(type), type).toBeTruthy();
    }
    for (const type of ontology.relationshipTypes) {
      expect(ontology.relationshipTypeDescriptions?.get(type), type).toBeTruthy();
    }
  });
});

describe("the tool schema stays names-only beside the prompt guidance", () => {
  it("keeps every description sentence out of the default schema", () => {
    const ontology = defaultOntology();
    const schemaJson = JSON.stringify(buildToolSchema(ontology));
    expect(schemaJson).not.toContain("Genuine structural membership only");
    expect(schemaJson).not.toContain(ontology.entityTypeDescriptions?.get("STATE") ?? "STATE");
    expect(schemaJson).toContain('"CONSTRAINS"');
    expect(schemaJson).toContain('"DEFINES"');
  });
});

/** A model answer naming an entity type the declaration does not (S3, S5b). */
const OFF_CATALOG_ANSWER = {
  triplets: [
    {
      subject: { type: "UNICORN", name: "Acme" },
      relation: { type: "SUPPLIES" },
      object: { type: "PERSON", name: "Ada" },
    },
  ],
};

/** The `type` field of the entity definition in the last request the model received. */
function sentEntityTypeField(): Record<string, unknown> {
  const chat = recorded.filter((entry) => entry.url.endsWith("/chat/completions")).at(-1);
  const parameters = (
    chat?.body as
      | { tools?: Array<{ function?: { parameters?: { $defs?: { Entity?: { properties?: Record<string, unknown> } } } } }> }
      | undefined
  )?.tools?.[0]?.function?.parameters;
  const field = parameters?.$defs?.Entity?.properties?.["type"];
  return (field ?? {}) as Record<string, unknown>;
}

describe("the extraction route passes the ontology guidance to the prompt", () => {
  it("sends the default ontology guidance on an enforcing run", async () => {
    stubToolCall();
    try {
      await extractGraphFromChunks([chunk(0, "Acme supplies Ada.")], "demo", defaultOntology());
      const prompt = lastToolPrompt();
      expect(prompt).toContain("CONSTRAINS:");
      expect(prompt).toContain("Examples");
    } finally {
      restoreToolCall();
    }
  });

  it("sends the same guidance on an open run while the contract stays open", async () => {
    stubToolCall();
    try {
      setToolResponse([OFF_CATALOG_ANSWER]);
      const outcome = await extractGraphFromChunks(
        [chunk(0, "Acme supplies Ada.")],
        "demo",
        defaultOntology(),
        { contract: "open" },
      );
      const prompt = lastToolPrompt();

      expect(prompt).toContain("Type guidance (when to use each declared type):");
      expect(prompt).toContain("CONSTRAINS: A requirement");
      expect(prompt).toContain("Examples");
      expect(prompt).toContain("never an admission filter");
      // The contract stays OPEN: the schema carries no enum, and the proposal the
      // declaration does not name is admitted with its own wording.
      expect(sentEntityTypeField()).not.toHaveProperty("enum");
      expect(outcome.relationships).toHaveLength(1);
      expect(outcome.entities[0]?.type).toBe("UNICORN");
      expect(outcome.outsideCatalog).toContainEqual(
        { kind: "entity_type", of: "Acme", proposed: "UNICORN" },
      );
    } finally {
      restoreToolCall();
    }
  });
});
