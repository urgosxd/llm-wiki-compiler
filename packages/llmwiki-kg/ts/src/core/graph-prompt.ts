/**
 * @file packages/llmwiki-kg/ts/src/core/graph-prompt.ts
 * @description The extraction prompt and its tool schema.
 *
 * Both started as copies of the oracle rather than rewrites, because the model's
 * output shape is a function of the prompt text and the tool definition. Changing
 * either changes what gets extracted, which `promptVersion`-style markers cannot
 * repair after the fact, so each departure from the oracle is registered in
 * `odd/findings/aks-spec-conformance.md` rather than made silently.
 */

import type { ToolDefinition } from "./llm_clients.js";
import { parseTripletsWithOntology, type Ontology } from "./ontology.js";
import { relationshipGuidanceLines } from "./ontology-descriptions.js";

// ===========================================================================
// STEP 5: GRAPH EXTRACTION
// ===========================================================================

/**
 * llama_index's `DEFAULT_ENTITIES`, spelled exactly as the generated tool
 * schema spells them.
 *
 * The list is not used for validation (`strict=False` accepts any type), but it
 * **is** in the schema description the model reads, and it is what the model
 * tends to emit. Changing it changes extracted types.
 */
const DEFAULT_ENTITIES = [
  "PRODUCT", "MARKET", "TECHNOLOGY", "EVENT", "CONCEPT",
  "ORGANIZATION", "PERSON", "LOCATION", "TIME", "MISCELLANEOUS",
] as const;

/** llama_index's `DEFAULT_RELATIONS`, same reasoning as {@link DEFAULT_ENTITIES}. */
const DEFAULT_RELATIONS = [
  "USED_BY", "USED_FOR", "LOCATED_IN", "PART_OF", "WORKED_ON",
  "HAS", "IS_A", "BORN_IN", "DIED_IN", "HAS_ALIAS",
] as const;

/**
 * Renders a `Literal[...]` list the way Python's `str()` renders one.
 *
 * The generated schema descriptions embed `str(possible_entities)`, which
 * produces `typing.Literal['PRODUCT', 'MARKET', ...]`. Reproducing that
 * verbatim keeps the model's input byte-identical to the oracle's, which is the
 * only way the same model returns the same types for the same text.
 */
function pythonLiteral(values: readonly string[]): string {
  return `typing.Literal[${values.map((value) => `'${value}'`).join(", ")}]`;
}

/**
 * Renders the tool schema, optionally restricting the advertised type lists.
 *
 * The type lists live only in the `description` strings the model reads, so a
 * caller-declared ontology changes them by substitution and nothing else. That is
 * deliberate: the structure, the `$ref` graph, and the required fields stay
 * byte-identical to the oracle's, because `graph-parse.ts` depends on that shape
 * and the model's output shape is a function of the description it was shown.
 *
 * Called with no ontology it returns the exported {@link KG_TOOL} object itself,
 * so the default is not merely equal to the oracle's schema but is the same
 * value.
 */
/**
 * A tool definition after an ontology may have narrowed its type lists.
 *
 * `typeof KG_TOOL` was the return type here, and it is a lie once an ontology is
 * supplied: the narrowed `type` fields carry an `enum` the constant does not have.
 * Callers and tests that read `.enum` were rejected by the compiler even though
 * the value was there at runtime, which is how a type annotation hides a feature.
 *
 * Modelled as `KG_TOOL` with the narrowed fields widened, rather than as a fully
 * generic schema type, so the object literal below stays checked against the real
 * shape.
 *
 * The two relation force fields are `ForceField` — required, enumerated and
 * non-nullable — in both the strict and the open schema; the open builder widens
 * only the two `type` fields.
 */
export type ToolSchema = Omit<typeof KG_TOOL, "parameters"> & {
  readonly parameters: Omit<(typeof KG_TOOL)["parameters"], "$defs"> & {
    readonly $defs:
      & Omit<(typeof KG_TOOL)["parameters"]["$defs"], "Entity" | "Relation">
      & {
        readonly Entity: {
          readonly type: "object";
          readonly properties: { readonly type: TypeField; readonly name: { readonly type: "string" } };
          readonly required: readonly string[];
          readonly additionalProperties: false;
        };
        readonly Relation: {
          readonly type: "object";
          readonly properties: {
            readonly type: TypeField;
            readonly polarity: ForceField;
            readonly modality: ForceField;
          };
          readonly required: readonly string[];
          readonly additionalProperties: false;
        };
      };
  };
};

/** The `type` field of an entity or relation: a string, described and enumerated. */
interface TypeField {
  readonly type: "string";
  readonly description: string;
  readonly enum?: readonly string[];
}

/**
 * One half of a relation's stated FORCE: a required, enumerated, described string.
 *
 * Both halves are REQUIRED and non-nullable. The schema previously admitted `null` for
 * an unstated force, and a model that chose it was read downstream (`storedForceOf`) as a
 * plain `positive`/`asserted` assertion: the silent default that let "no aplica a CU-08"
 * become an affirmed edge. The honest answer for an explicitly stated denial is an
 * explicit `negative` polarity, and for a plain assertion `positive`/`asserted`; any
 * admitted polarity and modality pair is accepted because the parser validates each
 * closed vocabulary and does not pair them.
 *
 * No coercion was added anywhere: `claimForceOf` (`core/claim-force.ts`) still reads a
 * payload that states neither half as "no force stated", and half a pair or an unadmitted
 * value still drops the triplet. Removing `null` from the schema and prompt removes the
 * silent default, not LLM fallibility: the model may still mislabel a negation as
 * positive (there is no lexical verifier).
 */
interface ForceField {
  readonly type: "string";
  readonly description: string;
  readonly enum: readonly string[];
}

export function buildToolSchema(ontology?: Ontology): ToolSchema {
  if (ontology === undefined) {
    return KG_TOOL;
  }
  return {
    ...KG_TOOL,
    parameters: {
      ...KG_TOOL.parameters,
      $defs: {
        ...KG_TOOL.parameters.$defs,
        Entity: {
          ...KG_TOOL.parameters.$defs.Entity,
          properties: {
            ...KG_TOOL.parameters.$defs.Entity.properties,
            type: constrainedTypeField(ontology.entityTypes, "entity"),
          },
        },
        Relation: {
          ...KG_TOOL.parameters.$defs.Relation,
          properties: {
            ...KG_TOOL.parameters.$defs.Relation.properties,
            type: constrainedTypeField(ontology.relationshipTypes, "relation"),
          },
        },
      },
    },
  };
}

/**
 * The `type` field of an entity or relation, restricted by a real JSON Schema
 * `enum`.
 *
 * ## Why `enum` and not only the description
 *
 * This is the difference between guiding the model and cleaning up after it. The
 * oracle's schema put the allowed types in the field's *description* and left the
 * type as `string`, which llama_index does when `strict=False`:
 *
 * ```python
 * type=(possible_entities if strict else str, ...)
 * ```
 *
 * With `strict=True` — the library's own default — `possible_entities` (a
 * `Literal[...]`) becomes the field's type and Pydantic renders it as an `enum`. A
 * provider that honours the schema then cannot emit a type outside the list, and
 * an out-of-schema value is a validation failure the model has to correct rather
 * than something this package silently drops afterwards.
 *
 * The description is kept as well as the `enum`: an `enum` tells a model which
 * values are legal, but the sentence is what tells it *why*, and the wording is
 * llama_index's, so the model sees the same instruction it always did.
 *
 * @param allowed - The declared type names, already normalised.
 * @param kind - Which list this is, for the description sentence.
 * @returns The field definition, carrying both `description` and `enum`.
 */
function constrainedTypeField(allowed: readonly string[], kind: "entity" | "relation"): TypeField & {
  readonly enum: readonly string[];
} {
  const noun = kind === "entity" ? "entities" : "relations";
  return {
    type: "string",
    description:
      `${kind === "entity" ? "Entity" : "Relation"} in a knowledge graph. Only extract ${noun} ` +
      "with types that are listed as valid: " +
      pythonLiteral(allowed),
    enum: allowed,
  };
}

/**
 * The `type` field of an entity or relation when the catalog ORIENTS instead of
 * filtering (S7).
 *
 * ## Why the `enum` has to go, and why the description stays
 *
 * `constrainedTypeField` makes an out-of-catalog value unemittable for a provider
 * that honours the schema: `enum` is a validation rule, not a hint. That is the
 * right contract for a caller whose graph must stay inside the declaration, and the
 * wrong one for open extraction, where a name whose type nobody declared is still
 * knowledge the source supports (S1, S3).
 *
 * No flag repairs that from outside: `strict=False` is a llama_index argument this
 * port does not send, so relying on it would mean relying on a library that is
 * gone. Openness therefore lives here, in the schema the provider is given, and in
 * the instruction text beside it — never behind a boolean.
 *
 * The familiar names stay in the description, deliberately. Orientation is not
 * silence: a model told which types the Stack prefers proposes `Policy` where it
 * would otherwise invent `Rulebook`, and a model told they are orientation still
 * reports the fact when none of them fits.
 *
 * @param familiar - The declared (or default) type names, offered as orientation.
 * @param kind - Which list this is, for the description sentence.
 * @returns The field definition: a free string, carrying no `enum`.
 */
function orientationTypeField(familiar: readonly string[], kind: "entity" | "relation"): TypeField {
  const noun = kind === "entity" ? "entities" : "relations";
  const proposal = kind === "entity" ? "type" : "predicate";
  return {
    type: "string",
    description:
      `${kind === "entity" ? "Entity" : "Relation"} in a knowledge graph. The ${noun} below are ` +
      `ORIENTATION, not an admission filter: report every ${kind} the text supports, and when none ` +
      `of them fits, propose your own ${proposal} in your own words. Familiar ${noun}: ` +
      pythonLiteral(familiar),
  };
}

/**
 * The tool schema for OPEN extraction: the same shape, without the `enum`.
 *
 * Every structural property of {@link KG_TOOL} is preserved — both arrays, the
 * `$ref` graph, the closed objects, the required lists — because the model's output
 * shape is a function of them and both parsers depend on it. The single difference
 * is that the two `type` fields become free strings described as orientation, which
 * is exactly the difference between "the catalog decides what may exist" and "the
 * catalog helps name what exists".
 *
 * Called with no ontology it still returns an OPEN schema: the oracle's default type
 * lists are offered as familiar values rather than as the only legal ones.
 *
 * @param ontology - The Stack's declared catalog, used as orientation only.
 * @returns The open tool schema, structurally identical to the strict one.
 */
export function buildOpenToolSchema(ontology?: Ontology): ToolSchema {
  const entityTypes = ontology?.entityTypes ?? DEFAULT_ENTITIES;
  const relationTypes = ontology?.relationshipTypes ?? DEFAULT_RELATIONS;
  return {
    ...KG_TOOL,
    parameters: {
      ...KG_TOOL.parameters,
      $defs: {
        ...KG_TOOL.parameters.$defs,
        Entity: {
          ...KG_TOOL.parameters.$defs.Entity,
          properties: {
            ...KG_TOOL.parameters.$defs.Entity.properties,
            type: orientationTypeField(entityTypes, "entity"),
          },
        },
        Relation: {
          ...KG_TOOL.parameters.$defs.Relation,
          // The force fields travel with the relation in BOTH contracts: the open
          // catalog widens what a `type` may say, never whether a force can be
          // answered. Dropping them left `required` naming two absent properties.
          properties: {
            ...KG_TOOL.parameters.$defs.Relation.properties,
            type: orientationTypeField(relationTypes, "relation"),
          },
        },
      },
    },
  };
}

/**
 * The tool schema the extractor asks the model to fill.
 *
 * ## Provenance, and where this deliberately departs from it
 *
 * Captured from the live request `SchemaLLMPathExtractor` produces: with
 * `strict=False` and no `possible_entity_props`, `get_entity_class` yields a bare
 * `{type, name}` entity and a bare `{type}` relation, and the triplet model wraps
 * them as `subject` / `relation` / `object` under a `triplets` array.
 *
 * **This is no longer byte-identical to the oracle's schema, on purpose.**
 * `entities` is an addition the oracle does not have. The reason is structural
 * rather than cosmetic: the oracle can only ever produce an entity that is an
 * endpoint of a triplet, so a type like `DECISION` or `REQUIREMENT` — the things
 * this compiler is fed documents about, which usually exist without a
 * relationship — cannot survive extraction at all. A document that says "we
 * decided to use Postgres" yields nothing, because there is no edge to hang the
 * decision on.
 *
 * The divergence is registered in `odd/findings/aks-spec-conformance.md`.
 *
 * ## Shaped for OpenAI's strict mode
 *
 * Every object below carries `additionalProperties: false` and lists all of its
 * properties as required. That is not stylistic: OpenAI rejects a tool schema in
 * strict mode unless every object satisfies both rules, so a schema that omits
 * them cannot be sent with `strict: true` at all.
 *
 * `entities` is therefore **required** rather than optional, which is the one
 * behavioural cost of strict mode: a model can no longer omit the key, so it
 * emits `entities: []` when a chunk has none. Parsing is unchanged — an empty
 * array contributes nothing — and the payload is still the same shape for a chunk
 * with no standalone nodes.
 */
export const KG_TOOL = {
  name: "KGSchema",
  description: "Knowledge Graph Schema.",
  parameters: {
    type: "object",
    properties: {
      triplets: {
        type: "array",
        items: { $ref: "#/$defs/Triplet" },
      },
      entities: {
        type: "array",
        items: { $ref: "#/$defs/Entity" },
        description:
          "Entities that matter in this text but take part in no relationship. " +
          "Report a subject or object here only when it belongs to no triplet. " +
          "Use an empty array when every entity takes part in one.",
      },
    },
    required: ["triplets", "entities"],
    additionalProperties: false,
    $defs: {
      Entity: {
        type: "object",
        properties: {
          type: {
            type: "string",
            description:
              "Entity in a knowledge graph. Only extract entities with types that are listed as valid: " +
              pythonLiteral(DEFAULT_ENTITIES),
          },
          name: { type: "string" },
        },
        required: ["type", "name"],
        additionalProperties: false,
      },
      Relation: {
        type: "object",
        properties: {
          type: {
            type: "string",
            description:
              "Relation in a knowledge graph. Only extract relations with types that are listed as valid: " +
              pythonLiteral(DEFAULT_RELATIONS),
          },
          // The FORCE the relation states, which is not the same fact as the relation's type: a
          // document that says "is not required" asserts the same relation as one that says "is
          // required", with the opposite force. Declared here so the model STATES it instead of
          // leaving it inside a name or a gerund where nothing can read it, and closed with an
          // `enum` so a strict provider cannot answer outside it. A non-strict provider can, which
          // is why the parser validates the value again rather than trusting the schema (S8).
          //
          // Both fields are required and non-nullable: the model must state the force explicitly,
          // with `negative` for an explicit denial and `positive`/`asserted` for a plain
          // assertion. Any admitted polarity and modality pair is accepted; the parser does not
          // enforce a pairing. Removing `null` removes the silent default, not LLM fallibility.
          polarity: {
            type: "string",
            enum: ["positive", "negative"],
            description:
              "Whether the relation is affirmed (positive) or denied (negative) by this text. " +
              "Use negative for an explicitly stated denial such as 'does not require', " +
              "'must not use', 'is not part of'; use positive for a plain assertion. " +
              "Any admitted polarity and modality pair is accepted.",
          },
          modality: {
            type: "string",
            enum: ["asserted", "possible", "required", "prohibited"],
            description:
              "How the text states the relation: asserted (it is so), possible (it may be so), " +
              "required (it must be so), prohibited (it must not be so). " +
              "A plain assertion without a hedge is asserted. " +
              "Any admitted polarity and modality pair is accepted.",
          },
        },
        required: ["type", "polarity", "modality"],
        additionalProperties: false,
      },
      Triplet: {
        type: "object",
        properties: {
          subject: { $ref: "#/$defs/Entity" },
          relation: { $ref: "#/$defs/Relation" },
          object: { $ref: "#/$defs/Entity" },
        },
        required: ["subject", "relation", "object"],
        additionalProperties: false,
      },
    },
  },
} as const satisfies ToolDefinition;

/**
 * `DEFAULT_SCHEMA_PATH_EXTRACT_PROMPT`, copied from llama_index and corrected
 * here.
 *
 * The oracle sends `"Give the following text"` and
 * `"...output {max_triplets_per_chunk} extracted paths.s"`. The first is a
 * grammar slip; the second names the wrong thing — what is extracted are
 * triplets, not "paths" — and carries a stray `.s`. Copying them faithfully only
 * propagated them: this text is the model's input on every chunk, so a defect in
 * it limits every extraction, and no downstream validator can tell a short answer
 * apart from one the prompt asked for.
 *
 * **This is a deliberate departure from the oracle.** The model's input bytes now
 * differ from what the Python implementation sends, so extraction output can
 * differ with them. The departure is registered in
 * `odd/findings/aks-spec-conformance.md`.
 *
 * `{max_triplets_per_chunk}` and `{text}` are filled by
 * {@link buildExtractionPrompt}.
 */
/**
 * The absence clause, carried byte for byte by BOTH extraction prompts.
 *
 * Measured on c5: "The retention period for those timelines is not specified." The
 * model emitted `Written Timeline HAS Retention Period` — a PHANTOM claim the text
 * never asserted — because the schema demanded a polarity and a modality and the
 * only available shape read as an affirmation. Three rules close that gap without
 * letting a silent default back in:
 *
 * - an unasserted relation or attribute is NOT knowledge, so silence is the answer;
 * - an explicitly stated denial is still a relation: it is emitted with
 *   `polarity: "negative"` and one of the admitted modalities (`asserted`,
 *   `possible`, `required`, `prohibited`);
 * - a plain assertion without a hedge is `polarity: "positive"` and
 *   `modality: "asserted"`; any admitted pair is accepted, and polarity and modality
 *   must never be left unstated. The old `null`/`null` answer path is gone from the
 *   schema and the prompt.
 *
 * The parser still keeps its legacy tolerance (`claimForceOf` reads both-missing as no
 * force stated), and still drops a half-stated or unadmitted force; no coercion was
 * added. Removing the silent default does not remove LLM fallibility: the model may
 * still mislabel a negation as positive (there is no lexical verifier).
 *
 * The departure this clause makes from the oracle's prompt is registered in
 * `packages/llmwiki-kg/odd/findings/aks-spec-conformance.md` §2d, and the earlier
 * absence-clause decision is recorded in `odd/tasks/divergence-and-absence.md` S7.
 */
const ABSENCE_CLAUSE =
  "A relation or attribute the text does not assert must NOT be emitted: do not connect an " +
  "entity to a type or property the text leaves unspecified. " +
  'An explicitly stated denial is still a relation: emit it with polarity "negative" and one ' +
  "of the admitted modality values (asserted, possible, required or prohibited). " +
  'A plain assertion without a hedge is polarity "positive" and modality "asserted". ' +
  "Any admitted polarity and modality pair is accepted; never leave polarity or modality unstated. ";

const EXTRACTION_PROMPT_HEAD =
  "Given the following text, extract the knowledge graph according to the provided schema. " +
  ABSENCE_CLAUSE;

const EXTRACTION_PROMPT_TAIL =
  "Try to limit to the output {max_triplets_per_chunk} extracted triplets\n" +
  "-------\n" +
  "{text}\n" +
  "-------\n";

/**
 * The strict extraction prompt template, exported so the prompt version identity
 * (`core/extraction-versions.ts`) hashes the SAME bytes this module sends rather than a copy
 * that could drift from them.
 */
export const EXTRACTION_PROMPT = EXTRACTION_PROMPT_HEAD + EXTRACTION_PROMPT_TAIL;

/** One concrete example triple, rendered only when the ontology admits it. */
interface PromptExample {
  readonly subjectType: string;
  readonly subjectName: string;
  readonly relationType: string;
  readonly objectType: string;
  readonly objectName: string;
}

/**
 * Concrete triples that illustrate the default vocabulary's newer families.
 * Each is rendered only for an ontology that declares every type it uses and
 * admits it, so the prompt never shows an example its own schema would refuse.
 */
const PROMPT_EXAMPLES: readonly PromptExample[] = [
  { subjectType: "REQUIREMENT", subjectName: "RetentionPolicy", relationType: "CONSTRAINS", objectType: "PROCESS", objectName: "AuditLogging" },
  { subjectType: "DOCUMENT", subjectName: "Runbook", relationType: "DEFINES", objectType: "PROCESS", objectName: "Recovery" },
  { subjectType: "PERSON", subjectName: "Ada", relationType: "ACTS_IN", objectType: "PROCESS", objectName: "Deployment" },
  { subjectType: "ROLE", subjectName: "Reviewer", relationType: "CHECKS", objectType: "STATE", objectName: "Active" },
  { subjectType: "SYSTEM", subjectName: "Agent", relationType: "MONITORS", objectType: "STATE", objectName: "Active" },
  { subjectType: "ORDER", subjectName: "WorkOrder", relationType: "SEQUENCES", objectType: "PROCESS", objectName: "Deployment" },
  { subjectType: "EVENT", subjectName: "Backup", relationType: "PRECEDES", objectType: "EVENT", objectName: "Deployment" },
  { subjectType: "EVENT", subjectName: "Alert", relationType: "TRIGGERS", objectType: "STATE", objectName: "Locked" },
  { subjectType: "DOCUMENT", subjectName: "Runbook", relationType: "CONTAINS", objectType: "ORDER", objectName: "WorkOrder" },
];

/** Renders one `- TYPE: sentence` line per declared type that carries a description. */
function describedLines(
  declared: readonly string[],
  descriptions: ReadonlyMap<string, string> | undefined,
): string {
  if (descriptions === undefined) return "";
  return declared
    .filter((type) => descriptions.has(type))
    .map((type) => `- ${type}: ${descriptions.get(type) ?? ""}\n`).join("");
}

/** Whether the ontology declares every type the example names. */
function declaresExample(ontology: Ontology, example: PromptExample): boolean {
  const { entityTypes, relationshipTypes } = ontology;
  return entityTypes.includes(example.subjectType) &&
    relationshipTypes.includes(example.relationType) &&
    entityTypes.includes(example.objectType);
}

/** Admits one example through the ontology's own admission path. */
function admitsExample(ontology: Ontology, example: PromptExample): boolean {
  const payload = JSON.stringify({
    triplets: [
      {
        subject: { type: example.subjectType, name: example.subjectName },
        relation: { type: example.relationType },
        object: { type: example.objectType, name: example.objectName },
      },
    ],
  });
  return parseTripletsWithOntology(payload, ontology).triplets.length === 1;
}

/** The examples block for one ontology, or empty when none of them fits. */
function exampleBlock(ontology: Ontology): string {
  const lines = PROMPT_EXAMPLES.filter(
    (example) => declaresExample(ontology, example) && admitsExample(ontology, example),
  ).map(
    (example) =>
      `- ${example.subjectType} ${example.subjectName} ${example.relationType} ` +
      `${example.objectType} ${example.objectName}\n`,
  );
  if (lines.length === 0) return "";
  return (
    "Examples (each line is SUBJECT_TYPE SubjectName RELATION OBJECT_TYPE ObjectName):\n" +
    lines.join("")
  );
}

/** The type guidance block for one ontology, or empty when it carries no descriptions. */
function typeGuidance(ontology: Ontology | undefined): string {
  if (ontology === undefined) return "";
  const entities = describedLines(ontology.entityTypes, ontology.entityTypeDescriptions);
  const relations = relationshipGuidanceLines(
    ontology.relationshipTypes, ontology.relationshipTypeDescriptions, ontology.antisymmetricRelationshipTypes,
  );
  if (entities === "" && relations === "") return "";
  const entityBlock = entities === "" ? "" : `Entity types:\n${entities}`;
  const relationBlock = relations === "" ? "" : `Relationship types:\n${relations}`;
  return (
    "Type guidance (when to use each declared type):\n" + entityBlock +
    relationBlock + exampleBlock(ontology)
  );
}

/**
 * The per-chunk triplet budget, `max_triplets_per_chunk=20` from
 * `extract_graph_from_chunks`.
 *
 * Named and exported rather than inlined because the number is a POLICY about how
 * much one chunk may cost, not a property of the format: an operator with a small
 * model and a dense corpus may want 10, and one paying for a long-context model
 * may want 50. Every renderer and cap below accepts an override and falls back to
 * this value, so the default render stays byte-identical to what the oracle sent.
 *
 * ## It is a request, never a truncation
 *
 * The budget reaches the model as an instruction, so an eager model can exceed
 * it. Nothing in the legacy path slices a longer answer, which is why a caller
 * that wants the budget enforced must go through {@link capTripletsPerChunk}:
 * that returns a {@link TripletTruncation} record with the drop instead of
 * discarding triplets silently (S9).
 */
export const DEFAULT_MAX_TRIPLETS_PER_CHUNK = 20;

/** How a caller overrides the per-chunk triplet budget for one render or cap. */
export interface TripletBudgetOptions {
  /** The budget to use instead of {@link DEFAULT_MAX_TRIPLETS_PER_CHUNK}. */
  readonly maxTripletsPerChunk?: number;
}

/**
 * A machine-readable record that the per-chunk triplet budget dropped something.
 *
 * The whole point of the record is the difference between a thin answer and a
 * capped one: a caller that sees eight triplets and no record cannot tell whether
 * the document was sparse or the rest were thrown away.
 */
export interface TripletTruncation {
  /** Which budget fired. Only the chunk budget exists today. */
  readonly scope: "chunk";
  /** The chunk whose answer was capped, or `null` when the caller did not say. */
  readonly chunkIndex: number | null;
  /** The limit that was reached. */
  readonly limit: number;
  /** How many triplets the answer held before the cap. */
  readonly considered: number;
  /** How many of them the cap dropped. */
  readonly dropped: number;
}

/** One chunk's triplets after the budget, plus what the budget cost. */
export interface CappedTriplets<T> {
  readonly triplets: readonly T[];
  /** `undefined` when nothing was dropped, so a caller logs only a real drop. */
  readonly truncation: TripletTruncation | undefined;
}

/**
 * Applies the per-chunk triplet budget, reporting any drop.
 *
 * Pure and generic so it can cap whatever the caller parsed: the legacy triplet,
 * an open candidate, or a record the caller built. It deliberately does not
 * decide WHICH triplets matter — it keeps the model's own order, so what survives
 * is the prefix the model itself considered most important.
 *
 * @param triplets - Everything the answer contained, in the model's order.
 * @param options - The budget, and the chunk index to record on a drop.
 * @returns The kept prefix, and a truncation record when anything was dropped.
 * @throws {RangeError} When the budget is not a non-negative integer, because a
 *   negative or fractional budget would silently mean something nobody wrote.
 */
export function capTripletsPerChunk<T>(
  triplets: readonly T[],
  options: TripletBudgetOptions & { readonly chunkIndex?: number } = {},
): CappedTriplets<T> {
  const limit = options.maxTripletsPerChunk ?? DEFAULT_MAX_TRIPLETS_PER_CHUNK;
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new RangeError(
      `maxTripletsPerChunk must be a non-negative integer, received ${String(limit)}`,
    );
  }
  if (triplets.length <= limit) {
    return { triplets, truncation: undefined };
  }
  return {
    triplets: triplets.slice(0, limit),
    truncation: {
      scope: "chunk",
      chunkIndex: options.chunkIndex ?? null,
      limit,
      considered: triplets.length,
      dropped: triplets.length - limit,
    },
  };
}

/**
 * The metadata framing every chunk prompt shares: the Stack name, a blank line, then the chunk body.
 *
 * Exported because the extraction version identity hashes this exact template: editing the framing
 * must move `promptVersion`, or cached extractions would stay warm for a different prompt.
 */
export const PROMPT_CHUNK_METADATA_TEMPLATE = "stack_name: {stack_name}\n\n{chunk_content}";

/**
 * Renders the extraction prompt for one chunk.
 *
 * `text` is the node's `MetadataMode.LLM` content: the metadata framing from
 * {@link PROMPT_CHUNK_METADATA_TEMPLATE}, followed by the chunk body. Example:
 *
 * ```
 * stack_name: demo
 *
 * AKS servers run on Kubernetes.
 * ```
 *
 * The metadata is visible to the model, so it is part of the prompt's meaning —
 * it is why the model can refer to the Stack by name. The chunk's position is
 * deliberately absent, so identical bytes render one prompt at any index and a
 * cached answer is reusable across positions; attribution uses the current index.
 */
export function buildExtractionPrompt(
  chunkContent: string,
  _chunkIndex: number,
  stackName: string,
  ontology?: Ontology,
  options: TripletBudgetOptions = {},
): string {
  const guidance = typeGuidance(ontology);
  const template = guidance === "" ? EXTRACTION_PROMPT : EXTRACTION_PROMPT_HEAD + guidance + EXTRACTION_PROMPT_TAIL;
  return renderPrompt(template, nodeContent(chunkContent, stackName), "", options);
}

/**
 * `text` as the model reads it: the metadata framing, then the chunk body.
 *
 * Shared by both renderers so a chunk is presented identically whether the
 * catalog is enforced or only offered as orientation — the two contracts must
 * differ in what they permit, never in what they show. The position is not
 * rendered: the partition only decides where a chunk sits, not what it says.
 */
function nodeContent(chunkContent: string, stackName: string): string {
  return PROMPT_CHUNK_METADATA_TEMPLATE.replace(/\{(stack_name|chunk_content)\}/g, (_match: string, field: string) => (field === "stack_name" ? stackName : chunkContent));
}

/** Substitutes the three placeholders both templates may carry. */
function renderPrompt(
  template: string,
  text: string,
  catalog: string,
  options: TripletBudgetOptions,
): string {
  const limit = options.maxTripletsPerChunk ?? DEFAULT_MAX_TRIPLETS_PER_CHUNK;
  return template
    .replace("{max_triplets_per_chunk}", String(limit))
    // A function, not a replacement string: the catalog slot carries the declaration's
    // own descriptions, where `$$`, `$&` and `$'` are literal text rather than
    // `String.replace` patterns. Strict bytes are unaffected because it passes "".
    .replace("{catalog}", () => catalog)
    .replace("{text}", text);
}

/**
 * The instruction text for open extraction, where the catalog orients and never admits.
 *
 * Kept beside {@link EXTRACTION_PROMPT} rather than folded into it, for the same
 * reason the open schema is a separate builder: the strict render is pinned byte for
 * byte by tests and by the oracle-parity harness, and an instruction that tells the
 * model to invent types cannot share bytes with one that forbids them.
 *
 * Three sentences carry the contract, and each is load-bearing:
 *
 * - orientation is not an admission filter, so a fact whose type or predicate nobody
 *   declared must still be reported with the model's own wording (S7, S31);
 * - an entity with no relation belongs in the `entities` array, which is how
 *   knowledge that never forms a triplet survives at all (S8);
 * - the triplet budget is named as a budget, so a capped answer reads as a known
 *   cost rather than as a thin document (S9).
 *
 * `{catalog}`, `{max_triplets_per_chunk}` and `{text}` are filled by
 * {@link buildOpenExtractionPrompt}.
 */
/**
 * The open extraction prompt template, exported for the same reason as {@link EXTRACTION_PROMPT}:
 * the version identity hashes this exact template instead of duplicating its text.
 */
export const OPEN_EXTRACTION_PROMPT =
  "Given the following text, extract the knowledge graph according to the provided schema. " +
  "The type lists in the schema and in the catalog below are ORIENTATION and never an admission " +
  "filter: report every entity and every relation the text supports, and when no listed type or " +
  "predicate fits, propose your own wording instead of leaving the fact out.\n" +
  ABSENCE_CLAUSE +
  "Report entities that take part in no relation in the entities array.\n" +
  "{catalog}" +
  "Try to limit to the output {max_triplets_per_chunk} extracted triplets\n" +
  "-------\n" +
  "{text}\n" +
  "-------\n";

/**
 * The declared catalog as one orientation line, or nothing when none is declared.
 *
 * Absent rather than empty: a line saying "catalog: none" would tell the model the
 * Stack prefers nothing, which is a different claim from "this Stack declared
 * nothing".
 */
function catalogOrientation(ontology: Ontology | undefined): string {
  if (ontology === undefined) {
    return "";
  }
  return (
    "Catalog (orientation only): entity types " +
    `${pythonLiteral(ontology.entityTypes)}; relation types ` +
    `${pythonLiteral(ontology.relationshipTypes)}.\n`
  );
}

/**
 * Renders the open extraction prompt for one chunk.
 *
 * Same chunk presentation as {@link buildExtractionPrompt} — the model sees the
 * `stack_name` metadata framing in both, because the Stack's name is part of what
 * the text means, and neither prompt renders the chunk position — with the admission
 * rule inverted.
 *
 * The `{catalog}` slot carries the catalog orientation line FOLLOWED by the same
 * {@link typeGuidance} block the strict prompt renders: a declaration's when-to-use
 * sentences and admitted examples orient the model identically under either contract,
 * and the contract differs only in what it permits. Keeping the catalog as orientation
 * while adding guidance is the point: guidance says which label fits, never that a label
 * outside the list is illegal. When the guidance is empty the slot is the catalog line
 * alone, so a guidanceless render keeps its exact previous bytes.
 *
 * @param chunkContent - The stored chunk body, exactly as `document_chunks` holds it.
 * @param _chunkIndex - Retained in the signature for callers; the position is not rendered.
 * @param stackName - The Stack the document belongs to.
 * @param ontology - The declared catalog, offered as orientation when supplied.
 * @param options - The per-chunk triplet budget.
 * @returns The rendered prompt.
 */
export function buildOpenExtractionPrompt(
  chunkContent: string,
  _chunkIndex: number,
  stackName: string,
  ontology?: Ontology,
  options: TripletBudgetOptions = {},
): string {
  return renderPrompt(
    OPEN_EXTRACTION_PROMPT,
    nodeContent(chunkContent, stackName),
    catalogOrientation(ontology) + typeGuidance(ontology),
    options,
  );
}


/** One validated triplet, flattened to names and types. */
