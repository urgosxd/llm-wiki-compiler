/**
 * @file packages/llmwiki-kg/ts/src/core/open-prompt-guidance.test.ts
 * @description The OPEN extraction prompt carries the same when-to-use guidance the strict prompt does.
 *
 * WHY THIS FILE EXISTS. The open contract used to render no type guidance at all: a
 * described declaration reached the strict prompt only, and the open prompt sent the
 * catalog names alone. Measured on a real-model probe, the open route then emitted
 * inverted directions the strict route got right on the same fixtures. Guidance is
 * orientation, not admission, so the open prompt renders the SAME `typeGuidance` block
 * (`core/graph-prompt.ts`) the strict prompt renders: described entity types, described
 * relationship types, and the admitted examples block.
 *
 * Three boundaries are pinned here, beside the guidance itself: the block sits after the
 * `Catalog (orientation only)` line and before the budget instruction, a declaration
 * without descriptions leaves the open prompt at its base bytes, and the contract stays
 * open — no `enum`, off-catalog proposals admitted.
 */

import { describe, expect, it } from "vitest";

import { defaultOntology } from "./default_ontology.js";
import {
  buildExtractionPrompt,
  buildOpenExtractionPrompt,
  buildOpenToolSchema,
} from "./graph-prompt.js";
import {
  expectRenderedExamplesAdmitted,
  guidanceBlock,
  NARROW_ONTOLOGY,
} from "./guidance-test-helpers.js";
import { admitOpenTriplets } from "./open-admission.js";
import { validateOntology } from "./ontology.js";

/** The open prompt with NO ontology, byte for byte as it rendered at base `f6cafc32`. */
const PRE_GUIDANCE_OPEN_PROMPT =
  "Given the following text, extract the knowledge graph according to the provided schema. " +
  "The type lists in the schema and in the catalog below are ORIENTATION and never an admission " +
  "filter: report every entity and every relation the text supports, and when no listed type or " +
  "predicate fits, propose your own wording instead of leaving the fact out.\n" +
  "A relation or attribute the text does not assert must NOT be emitted: do not connect an " +
  "entity to a type or property the text leaves unspecified. " +
  'An explicitly stated denial is still a relation: emit it with polarity "negative" and one ' +
  "of the admitted modality values (asserted, possible, required or prohibited). " +
  'A plain assertion without a hedge is polarity "positive" and modality "asserted". ' +
  "Any admitted polarity and modality pair is accepted; never leave polarity or modality unstated. " +
  "Report entities that take part in no relation in the entities array.\n" +
  "Try to limit to the output 20 extracted triplets\n" +
  "-------\n" +
  "stack_name: demo\n\nbody\n" +
  "-------\n";

/**
 * The open prompt for {@link BARE}, byte for byte as it rendered at base `f6cafc32`:
 * the catalog line is there, and nothing follows it because the declaration describes
 * no type.
 */
const PRE_GUIDANCE_OPEN_PROMPT_WITH_CATALOG =
  "Given the following text, extract the knowledge graph according to the provided schema. " +
  "The type lists in the schema and in the catalog below are ORIENTATION and never an admission " +
  "filter: report every entity and every relation the text supports, and when no listed type or " +
  "predicate fits, propose your own wording instead of leaving the fact out.\n" +
  "A relation or attribute the text does not assert must NOT be emitted: do not connect an " +
  "entity to a type or property the text leaves unspecified. " +
  'An explicitly stated denial is still a relation: emit it with polarity "negative" and one ' +
  "of the admitted modality values (asserted, possible, required or prohibited). " +
  'A plain assertion without a hedge is polarity "positive" and modality "asserted". ' +
  "Any admitted polarity and modality pair is accepted; never leave polarity or modality unstated. " +
  "Report entities that take part in no relation in the entities array.\n" +
  "Catalog (orientation only): entity types typing.Literal['ORGANIZATION', 'PERSON']; " +
  "relation types typing.Literal['WORKS_AT'].\n" +
  "Try to limit to the output 20 extracted triplets\n" +
  "-------\n" +
  "stack_name: demo\n\nbody\n" +
  "-------\n";

/** A guidanceless declaration: two entity kinds and one edge kind, no descriptions. */
const BARE = validateOntology({
  entityTypes: ["ORGANIZATION", "PERSON"],
  relationshipTypes: ["WORKS_AT"],
});

describe("a declaration without descriptions leaves the open prompt at its base bytes", () => {
  it("matches the base bytes when no ontology is passed", () => {
    expect(buildOpenExtractionPrompt("body", 0, "demo")).toBe(PRE_GUIDANCE_OPEN_PROMPT);
  });

  it("matches the base bytes when the ontology carries no descriptions", () => {
    expect(buildOpenExtractionPrompt("body", 0, "demo", BARE)).toBe(
      PRE_GUIDANCE_OPEN_PROMPT_WITH_CATALOG,
    );
  });

  it("matches the base bytes when the description maps are empty objects", () => {
    const empty = validateOntology({
      entityTypes: ["ORGANIZATION", "PERSON"],
      relationshipTypes: ["WORKS_AT"],
      entityTypeDescriptions: {},
      relationshipTypeDescriptions: {},
    });
    expect(buildOpenExtractionPrompt("body", 0, "demo", empty)).toBe(
      PRE_GUIDANCE_OPEN_PROMPT_WITH_CATALOG,
    );
  });
});

describe("the open prompt renders the strict prompt's guidance block", () => {
  it("carries the identical block for a described declaration", () => {
    const strict = guidanceBlock(buildExtractionPrompt("body", 0, "demo", NARROW_ONTOLOGY));

    expect(strict).toContain("Type guidance (when to use each declared type):");
    expect(buildOpenExtractionPrompt("body", 0, "demo", NARROW_ONTOLOGY)).toContain(strict);
  });

  it("places the block right after the catalog line and before the budget", () => {
    const prompt = buildOpenExtractionPrompt("body", 0, "demo", defaultOntology());
    const catalogAt = prompt.indexOf("Catalog (orientation only):");
    const guidanceAt = prompt.indexOf("Type guidance (when to use each declared type):");
    const budgetAt = prompt.indexOf("Try to limit to the output");

    expect(catalogAt).toBeGreaterThan(-1);
    expect(guidanceAt).toBeGreaterThan(catalogAt);
    expect(budgetAt).toBeGreaterThan(guidanceAt);
    expect(prompt).toContain(".\nType guidance (when to use each declared type):");
  });
});

describe("described types and admitted examples reach the open prompt", () => {
  it("renders each described entity and relationship type", () => {
    const prompt = buildOpenExtractionPrompt("body", 0, "demo", NARROW_ONTOLOGY);

    expect(prompt).toContain("- COMPANY: A business that sells things.");
    expect(prompt).toContain("- PERSON: An individual human actor.");
    expect(prompt).toContain("- SUPPLIES: A provider delivers goods to a recipient.");
    expect(prompt).not.toContain("Examples");
  });

  it("renders the default ontology examples, each admitted by its own declaration", () => {
    const ontology = defaultOntology();
    const prompt = buildOpenExtractionPrompt("body", 0, "demo", ontology);

    expect(prompt).toContain("CONSTRAINS: A requirement");
    expectRenderedExamplesAdmitted(prompt, ontology);
  });
});

describe("described antisymmetric types carry the direction convention in the open prompt", () => {
  const PHRASE = "subject happens BEFORE / precedes object";

  it("adds the direction sentence beside the description and keeps the phrase once", () => {
    const stack = validateOntology({
      entityTypes: ["EVENT"],
      relationshipTypes: ["PRECEDES"],
      relationshipTypeDescriptions: { PRECEDES: "One event comes before another." },
      antisymmetricRelationshipTypes: ["PRECEDES"],
    });
    const prompt = buildOpenExtractionPrompt("body", 0, "demo", stack);

    expect(prompt.split(PHRASE)).toHaveLength(2);
    expect(prompt).toContain("- PRECEDES: One event comes before another.");
  });

  it("carries the default PRECEDES convention and its in-order example", () => {
    const prompt = buildOpenExtractionPrompt("body", 0, "demo", defaultOntology());

    expect(prompt).toContain(PHRASE);
    expect(prompt).toContain("- EVENT Backup PRECEDES EVENT Deployment");
  });

  it("leaves the open prompt at its base bytes when the antisymmetric type is undescribed", () => {
    const stack = validateOntology({
      entityTypes: ["ORGANIZATION", "PERSON"],
      relationshipTypes: ["WORKS_AT"],
      antisymmetricRelationshipTypes: ["WORKS_AT"],
    });

    expect(buildOpenExtractionPrompt("body", 0, "demo", stack)).toBe(
      PRE_GUIDANCE_OPEN_PROMPT_WITH_CATALOG,
    );
  });
});

describe("the open contract stays open beside the guidance", () => {
  it("keeps the type fields free strings with a guidance-bearing ontology", () => {
    const schema = buildOpenToolSchema(defaultOntology());
    const defs = schema.parameters.$defs as unknown as Record<
      string,
      { properties: Record<string, { type?: string; enum?: readonly string[] }> }
    >;

    expect(defs["Entity"]?.properties["type"]?.enum).toBeUndefined();
    expect(defs["Relation"]?.properties["type"]?.enum).toBeUndefined();
    expect(defs["Entity"]?.properties["type"]?.type).toBe("string");
    expect(JSON.stringify(schema)).not.toContain("Genuine structural membership only");
  });

  it("admits an off-catalog type with a guidance-bearing ontology", () => {
    const body = JSON.stringify({
      triplets: [
        {
          subject: { type: "UNICORN", name: "Acme" },
          relation: { type: "deja sin efecto" },
          object: { type: "PERSON", name: "Ada" },
        },
      ],
    });
    const admitted = admitOpenTriplets(body, defaultOntology());

    expect(admitted.rejected).toEqual([]);
    expect(admitted.triplets[0]?.subjectType).toBe("UNICORN");
    expect(admitted.triplets[0]?.relationType).toBe("DEJA_SIN_EFECTO");
    expect(admitted.outsideCatalog).toHaveLength(2);
  });

  it("keeps the orientation instruction beside the guidance", () => {
    const prompt = buildOpenExtractionPrompt("body", 0, "demo", defaultOntology());

    expect(prompt).toContain("never an admission filter");
    expect(prompt).toContain("propose your own wording");
    expect(prompt).not.toContain("Only extract");
  });
});

describe("a dollar sign in a description stays literal in the open prompt", () => {
  /** Descriptions carrying every `String.replace` pattern: `$$`, `$&` and `$'`. */
  const PRICEY = validateOntology({
    entityTypes: ["COMPANY", "PERSON"],
    relationshipTypes: ["SUPPLIES"],
    entityTypeDescriptions: { COMPANY: "Price in $$, pattern $&, shell $'x'." },
    relationshipTypeDescriptions: { SUPPLIES: "A provider delivers goods to a recipient." },
  });

  it("renders the strict guidance block byte for byte through the catalog slot", () => {
    const strict = guidanceBlock(buildExtractionPrompt("body", 0, "demo", PRICEY));
    const open = buildOpenExtractionPrompt("body", 0, "demo", PRICEY);

    expect(open).toContain(strict);
    expect(open).toContain("- COMPANY: Price in $$, pattern $&, shell $'x'.");
    // `$&` in a replacement string would re-insert the matched `{catalog}` placeholder.
    expect(open).not.toContain("{catalog}");
  });
});

describe("independent verification probes: guidance mirrors the strict block", () => {
  it("S1/S2: renders only the described side and places guidance before the budget", () => {
    const relOnly = validateOntology({
      entityTypes: ["PERSON"],
      relationshipTypes: ["KNOWS"],
      relationshipTypeDescriptions: { KNOWS: "A person knows another." },
    });
    const strict = buildExtractionPrompt("body", 0, "demo", relOnly);
    const open = buildOpenExtractionPrompt("body", 0, "demo", relOnly);

    expect(open).toContain(guidanceBlock(strict));
    expect(guidanceBlock(strict)).toContain("- KNOWS: A person knows another.");
    expect(guidanceBlock(strict)).not.toContain("Entity types:");
  });

  it("S1/S2: honours budget override and stack metadata beside the guidance", () => {
    const strict = buildExtractionPrompt("body", 0, "demo", defaultOntology());
    const prompt = buildOpenExtractionPrompt("body", 3, "demo", defaultOntology(), {
      maxTripletsPerChunk: 7,
    });

    expect(prompt).toContain(guidanceBlock(strict));
    expect(prompt).toContain("Try to limit to the output 7 extracted triplets");
    expect(prompt).toContain("stack_name: demo\n\nbody");
    expect(prompt).not.toContain("chunk_index");
  });

  it("S4: an undescribed ontology omits the guidance heading entirely", () => {
    const prompt = buildOpenExtractionPrompt("body", 0, "demo", BARE);

    expect(prompt).not.toContain("Type guidance (when to use each declared type):");
    expect(prompt).not.toContain("Examples");
  });
});

describe("independent probe: remaining replace patterns stay literal in guidance", () => {
  it("keeps $1 and a backtick-$ prefix literal beside the catalog line", () => {
    const tricky = validateOntology({
      entityTypes: ["COMPANY"],
      relationshipTypes: ["SUPPLIES"],
      entityTypeDescriptions: { COMPANY: "Group $1 and prefix $` end." },
      relationshipTypeDescriptions: { SUPPLIES: "Delivers." },
    });
    const open = buildOpenExtractionPrompt("body", 0, "demo", tricky);
    const strict = guidanceBlock(buildExtractionPrompt("body", 0, "demo", tricky));

    expect(open).toContain("- COMPANY: Group $1 and prefix $` end.");
    expect(open).toContain(strict);
    expect(open).not.toContain("{catalog}");
  });
});

describe("independent probe: entity-only descriptions mirror the strict guidance", () => {
  it("S1/S2: entity-only descriptions render no Relationship types heading and match strict", () => {
    const ont = validateOntology({
      entityTypes: ["PERSON"],
      relationshipTypes: ["KNOWS"],
      entityTypeDescriptions: { PERSON: "A human actor." },
    });
    const open = buildOpenExtractionPrompt("body", 0, "demo", ont);
    const strict = guidanceBlock(buildExtractionPrompt("body", 0, "demo", ont));

    expect(open).toContain(strict);
    expect(open).toContain("- PERSON: A human actor.");
    expect(strict).not.toContain("Relationship types:");
  });
});
