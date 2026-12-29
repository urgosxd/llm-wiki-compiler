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
 * whole triplet (`graph-parse.ts` `readTriplet`).
 *
 * The negation guard makes claim force EXPLICIT: both schemas require `polarity` and
 * `modality` with no `null`, and both prompts tell the model that an explicitly stated
 * denial is emitted with `polarity: "negative"` and an admitted modality, while a plain
 * assertion without a hedge is `positive` + `asserted`. No coercion was added, so the
 * parse path keeps its legacy tolerance: a payload that states neither half still
 * parses as no force (columns persist NULL), and half-stated or unadmitted force is
 * still dropped. Removing the silent default does not remove LLM fallibility: the model
 * may still mislabel a negation as positive (there is no lexical verifier).
 *
 * Four things are pinned here: the absence clause reaches the model in BOTH extraction
 * prompts, polarity and modality are required and non-nullable in BOTH schemas, the
 * parse path is unchanged (rule c), and a legacy null-forced triplet still survives
 * with no force attached. The departure is registered in
 * `packages/llmwiki-kg/odd/findings/aks-spec-conformance.md` §2d; the earlier absence
 * decision is recorded in `odd/tasks/divergence-and-absence.md` S7.
 */

import "./extraction-provider-env.js";

import { describe, expect, it } from "vitest";

import { claimForceOf, UnadmittedForceError } from "./claim-force.js";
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

/** The explicit-force rule the model must read in both prompts. */
const EXPLICIT_DENIAL =
  'An explicitly stated denial is still a relation: emit it with polarity "negative" and one ' +
  "of the admitted modality values (asserted, possible, required or prohibited).";
const PLAIN_ASSERTION =
  'A plain assertion without a hedge is polarity "positive" and modality "asserted".';
const ANY_ADMITTED_PAIR =
  "Any admitted polarity and modality pair is accepted; never leave polarity or modality unstated.";

/** One `Relation` definition of a tool schema, read as raw JSON Schema. */
interface RelationDef {
  readonly properties: Record<
    string,
    { type?: unknown; enum?: readonly unknown[]; description?: string }
  >;
  readonly required: readonly string[];
  readonly additionalProperties?: unknown;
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

/** Both force fields are non-nullable required strings over their closed vocabulary. */
function expectExplicitForce(relation: RelationDef): void {
  expect(relation.properties["polarity"]?.type).toBe("string");
  expect(relation.properties["polarity"]?.enum).toEqual(["positive", "negative"]);
  expect(relation.properties["modality"]?.type).toBe("string");
  expect(relation.properties["modality"]?.enum).toEqual([
    "asserted",
    "possible",
    "required",
    "prohibited",
  ]);
  expect(relation.required).toContain("polarity");
  expect(relation.required).toContain("modality");
  expect(relation.required).toEqual(Object.keys(relation.properties));
  expect(relation.additionalProperties).toBe(false);
}

/** Asserts the prompt carries the whole absence clause, every sentence included. */
function expectAbsenceClause(prompt: string): void {
  expect(prompt).toContain(NO_UNASSERTED);
  expect(prompt).toContain(EXPLICIT_DENIAL);
  expect(prompt).toContain(PLAIN_ASSERTION);
  expect(prompt).toContain(ANY_ADMITTED_PAIR);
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
    const clause =
      `${NO_UNASSERTED} ${EXPLICIT_DENIAL} ${PLAIN_ASSERTION} ${ANY_ADMITTED_PAIR} `;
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

describe("rule (a): both schemas require explicit force, with no null", () => {
  it("keeps the strict schema free of null in polarity and modality", () => {
    expectExplicitForce(relationOf(buildToolSchema()));
    expectExplicitForce(relationOf(buildToolSchema(ONTOLOGY)));
  });

  it("keeps the open schema free of null in polarity and modality", () => {
    expectExplicitForce(relationOf(buildOpenToolSchema()));
    expectExplicitForce(relationOf(buildOpenToolSchema(ONTOLOGY)));
  });

  it("keeps both schema descriptions free of the null answer path", () => {
    for (const schema of [buildToolSchema(), buildOpenToolSchema()]) {
      const relation = relationOf(schema);
      for (const field of ["polarity", "modality"] as const) {
        expect(relation.properties[field]?.description ?? "").not.toMatch(/\bnull\b/i);
      }
    }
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

describe("rule (b): both prompts state the explicit-force rule and drop the null path", () => {
  /** Asserts one rendered prompt carries the explicit-force rule and no null path. */
  function expectExplicitForceRule(prompt: string): void {
    expect(prompt).toContain(EXPLICIT_DENIAL);
    expect(prompt).toContain(PLAIN_ASSERTION);
    expect(prompt).toContain(ANY_ADMITTED_PAIR);
    expect(prompt.toLowerCase()).not.toContain("null");
  }

  it("carries the explicit-negation and plain-assertion rules in the strict prompt", () => {
    expectExplicitForceRule(buildExtractionPrompt("body", 0, "demo"));
  });

  it("carries the same rules in the open prompt", () => {
    expectExplicitForceRule(buildOpenExtractionPrompt("body", 0, "demo"));
  });
});

describe("rule (c): parse semantics stay unchanged", () => {
  it("keeps a triplet with both force halves missing, carrying no force", () => {
    const triplets = parseTriplets(payload({ type: "SUPPLIES" }));

    expect(triplets).toHaveLength(1);
    expect(triplets[0]?.polarity).toBeUndefined();
    expect(triplets[0]?.modality).toBeUndefined();
    expect(claimForceOf(undefined, undefined)).toBeUndefined();
    expect(claimForceOf(null, null)).toBeUndefined();
  });

  it("drops a half-stated force", () => {
    for (const relation of [
      { type: "SUPPLIES", polarity: "negative" },
      { type: "SUPPLIES", modality: "asserted" },
      { type: "SUPPLIES", polarity: null, modality: "asserted" },
      { type: "SUPPLIES", polarity: "negative", modality: null },
    ]) {
      expect(parseTriplets(payload(relation))).toEqual([]);
    }
    expect(() => claimForceOf("negative", undefined)).toThrow(UnadmittedForceError);
    expect(() => claimForceOf(null, "asserted")).toThrow(UnadmittedForceError);
  });

  it("drops an unadmitted force vocabulary value", () => {
    for (const relation of [
      { type: "SUPPLIES", polarity: "affirmed", modality: "asserted" },
      { type: "SUPPLIES", polarity: "positive", modality: "obligatory" },
    ]) {
      expect(parseTriplets(payload(relation))).toEqual([]);
    }
    expect(() => claimForceOf("affirmed", "asserted")).toThrow(UnadmittedForceError);
    expect(() => claimForceOf("positive", "obligatory")).toThrow(UnadmittedForceError);
  });
});

describe("legacy tolerance: a `'not stated'` literal is never invented", () => {
  it("refuses the 'not stated' literal in both schemas", () => {
    expect(JSON.stringify(buildToolSchema(ONTOLOGY))).not.toContain("not stated");
    expect(JSON.stringify(buildOpenToolSchema(ONTOLOGY))).not.toContain("not stated");
  });
});

describe("legacy tolerance: old null rows keep parsing with no forced default", () => {
  it("LEGACY TOLERANCE: parses a null polarity and modality as no stated force, keeping the triplet", () => {
    const triplets = parseTriplets(payload({ type: "SUPPLIES", polarity: null, modality: null }));

    expect(triplets).toHaveLength(1);
    expect(triplets[0]?.polarity).toBeUndefined();
    expect(triplets[0]?.modality).toBeUndefined();
  });

  it("still drops a half-stated force, so a half pair was never tolerated", () => {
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

describe("legacy tolerance: the extraction path persists NULL columns", () => {
  it("LEGACY TOLERANCE: omits a null force from the relationship", async () => {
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
