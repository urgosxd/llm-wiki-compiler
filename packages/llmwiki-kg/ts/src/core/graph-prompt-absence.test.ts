/**
 * @file packages/llmwiki-kg/ts/src/core/graph-prompt-absence.test.ts
 * @description The absence contract: a fact the text does not assert is not emitted.
 *
 * WHY THIS FILE EXISTS. Measured on c5: "Every incident review requires a written
 * timeline. The retention period for those timelines is not specified." The model
 * emitted `Written Timeline HAS Retention Period`, a PHANTOM claim the text never
 * asserted, because a schema that demands a polarity and a modality leaves the
 * model no honest answer: `positive`/`asserted` was the only shape it could return,
 * so an unspecified property was rounded into an affirmation.
 *
 * A `'not stated'` enum VALUE is not available: the database CHECKs admit only the
 * two polarities and four modalities (`db/schema.sql:563,567`), `claim-force.ts`
 * validates against the same closed vocabularies, and an unadmitted force drops the
 * whole triplet (`graph-parse.ts:210-217`). The honest answer is ABSENCE — an
 * explicit null, which `claimForceOf` already reads as "no force stated"
 * (`claim-force.ts:113-119`) and `tripletRelationship` already omits, so the
 * columns persist NULL (`graph-extraction.ts:506-514`).
 *
 * Three things are pinned here: the absence clause reaches the model in BOTH
 * extraction prompts, polarity and modality accept null in BOTH schemas while
 * staying required, and a null-forced triplet survives the parse path with no
 * force attached. The departure from `odd/findings/aks-spec-conformance.md` is
 * registered in `odd/tasks/divergence-and-absence.md` S7.
 */

import "./extraction-provider-env.js";

import { describe, expect, it } from "vitest";

import { chunk, restoreToolCall, setToolResponse, stubToolCall } from "./extraction-harness.js";
import { extractGraphFromChunks } from "./graph-extraction.js";
import { parseTriplets } from "./graph-parse.js";
import {
  buildExtractionPrompt,
  buildOpenExtractionPrompt,
  buildOpenToolSchema,
  buildToolSchema,
} from "./graph-prompt.js";
import { validateOntology } from "./ontology.js";

/** One entity kind and one edge kind, so the catalogue is not the default list. */
const ONTOLOGY = validateOntology({
  entityTypes: ["ORGANIZATION", "PERSON"],
  relationshipTypes: ["SUPPLIES"],
});

/** The absence clause, as the model must read it in both prompts. */
const NO_UNASSERTED =
  "A relation or attribute the text does not assert must NOT be emitted: do not connect an " +
  "entity to a type or property the text leaves unspecified.";
const DENIAL_KEPT =
  'An explicitly stated denial is still a relation: emit it with polarity "negative".';
const NULL_TOGETHER =
  "When the text states no polarity or modality force, answer null for polarity and modality " +
  "together instead of rounding to positive/asserted.";

/** One `Relation` definition of a tool schema, read as raw JSON Schema. */
interface RelationDef {
  readonly properties: Record<string, { type?: unknown; enum?: readonly unknown[] }>;
  readonly required: readonly string[];
}

function relationOf(schema: ReturnType<typeof buildOpenToolSchema>): RelationDef {
  const defs = schema.parameters.$defs as unknown as Record<string, RelationDef>;
  return defs["Relation"] as RelationDef;
}

/** A one-triplet payload carrying the given force on its relation. */
function payload(relation: Record<string, unknown>): string {
  return JSON.stringify({
    triplets: [
      {
        subject: { type: "ORGANIZATION", name: "Acme" },
        relation,
        object: { type: "PERSON", name: "Ada" },
      },
    ],
  });
}

/** Asserts the prompt carries the whole absence clause, every sentence included. */
function expectAbsenceClause(prompt: string): void {
  expect(prompt).toContain(NO_UNASSERTED);
  expect(prompt).toContain(DENIAL_KEPT);
  expect(prompt).toContain(NULL_TOGETHER);
}

describe("the absence clause reaches the model in both extraction prompts", () => {
  it("tells the strict extraction prompt not to emit an unasserted relation", () => {
    expectAbsenceClause(buildExtractionPrompt("body", 0, "demo", ONTOLOGY));
  });

  it("carries the same absence clause in the open extraction prompt", () => {
    expectAbsenceClause(buildOpenExtractionPrompt("body", 0, "demo", ONTOLOGY));
  });

  it("keeps the orientation contract of the open prompt intact beside the clause", () => {
    const prompt = buildOpenExtractionPrompt("body", 0, "demo", ONTOLOGY);

    expect(prompt).toContain("never an admission filter");
    expect(prompt).toContain("propose your own wording");
    expect(prompt).not.toContain("Only extract");
  });

  it("carries the literal clause exactly once in each of the four renders", () => {
    const clause = `${NO_UNASSERTED} ${DENIAL_KEPT} ${NULL_TOGETHER} `;
    const renders = [
      buildExtractionPrompt("body", 0, "demo"),
      buildExtractionPrompt("body", 0, "demo", ONTOLOGY),
      buildOpenExtractionPrompt("body", 0, "demo"),
      buildOpenExtractionPrompt("body", 0, "demo", ONTOLOGY),
    ];

    for (const render of renders) {
      expect(render.split(clause)).toHaveLength(2);
    }
  });
});

describe("polarity and modality accept null in both schemas", () => {
  /** Both force fields of one `Relation` admit null beside the admitted values. */
  function expectNullableForce(relation: RelationDef): void {
    expect(relation.properties["polarity"]?.type).toEqual(["string", "null"]);
    expect(relation.properties["polarity"]?.enum).toEqual(["positive", "negative", null]);
    expect(relation.properties["modality"]?.type).toEqual(["string", "null"]);
    expect(relation.properties["modality"]?.enum).toEqual([
      "asserted",
      "possible",
      "required",
      "prohibited",
      null,
    ]);
  }

  it("lets the strict schema answer null for both forces together", () => {
    expectNullableForce(relationOf(buildToolSchema(ONTOLOGY)));
  });

  it("lets the open schema answer null for both forces together", () => {
    expectNullableForce(relationOf(buildOpenToolSchema(ONTOLOGY)));
  });

  it("never invents a 'not stated' literal the schema and database refuse", () => {
    expect(JSON.stringify(buildToolSchema(ONTOLOGY))).not.toContain("not stated");
    expect(JSON.stringify(buildOpenToolSchema(ONTOLOGY))).not.toContain("not stated");
  });

  it("keeps polarity and modality required, with both schemas agreeing", () => {
    const strict = relationOf(buildToolSchema(ONTOLOGY));
    const open = relationOf(buildOpenToolSchema(ONTOLOGY));

    expect(strict.required).toEqual(["type", "polarity", "modality"]);
    expect(open.required).toEqual(strict.required);
    expect(strict.required).toEqual(Object.keys(strict.properties));
    expect(open.required).toEqual(Object.keys(open.properties));
  });
});

/** A payload whose single relation answers null for polarity and modality. */
const NULL_FORCED = {
  triplets: [
    {
      subject: { type: "ORGANIZATION", name: "Acme" },
      relation: { type: "SUPPLIES", polarity: null, modality: null },
      object: { type: "PERSON", name: "Ada" },
    },
  ],
};

describe("the parse path keeps a null force as absence", () => {
  it("parses a null polarity and modality as no stated force, keeping the triplet", () => {
    const triplets = parseTriplets(payload({ type: "SUPPLIES", polarity: null, modality: null }));

    expect(triplets).toHaveLength(1);
    expect(triplets[0]?.polarity).toBeUndefined();
    expect(triplets[0]?.modality).toBeUndefined();
  });

  it("still drops a half-stated force, so null has to be answered for both", () => {
    expect(parseTriplets(payload({ type: "SUPPLIES", polarity: null, modality: "asserted" }))).toEqual(
      [],
    );
  });

  it("refuses the 'not stated' literal at the parse path, dropping the triplet", () => {
    const literal = payload({
      type: "SUPPLIES",
      polarity: "not stated",
      modality: "not stated",
    });

    expect(parseTriplets(literal)).toEqual([]);
  });

  it("still carries a fully stated force through unchanged", () => {
    const [triplet] = parseTriplets(
      payload({ type: "SUPPLIES", polarity: "negative", modality: "required" }),
    );

    expect({ polarity: triplet?.polarity, modality: triplet?.modality }).toEqual({
      polarity: "negative",
      modality: "required",
    });
  });
});

describe("the extraction path omits a null force, so the columns persist NULL", () => {
  it("emits a relationship carrying no polarity and no modality", async () => {
    stubToolCall();
    try {
      setToolResponse([NULL_FORCED]);
      const outcome = await extractGraphFromChunks(
        [chunk(0, "Acme supplies Ada.")],
        "absence-stack",
        ONTOLOGY,
      );
      const relationship = outcome.relationships[0];

      expect(outcome.relationships).toHaveLength(1);
      expect(relationship).toBeDefined();
      expect(relationship && "polarity" in relationship).toBe(false);
      expect(relationship && "modality" in relationship).toBe(false);
    } finally {
      restoreToolCall();
    }
  });
});
