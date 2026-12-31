/**
 * @file packages/llmwiki-kg/ts/src/core/default_ontology.ts
 * @description The ontology a Stack is enforced against when it declares none.
 *
 * ## Why a default exists at all
 *
 * `stacks.ontology` is nullable, and `null` used to mean "the oracle's
 * behaviour": `graph-prompt.ts` advertises ten entity types and ten relation
 * types in the tool-schema *description*, and nothing validates against them
 * because the extractor runs with `strict=False`. So an unconfigured Stack had
 * type hints and no contract, and the `type` column — `text not null` with no
 * CHECK — accepted whatever the model emitted.
 *
 * That is a defensible default for a document compiler that must never lose an
 * unusual sentence. It is not defensible as the *only* behaviour, because the
 * difference between `COMPANY` and `COMPANY ` (one trailing space, normalised
 * away) and `COMPANY` versus `FIRM` (not normalised at all) is the difference
 * between a graph you can query and a graph you cannot. Two Stacks ingesting the
 * same document should not disagree about what a company is called.
 *
 * ## This is OUR policy, not the specification's
 *
 * The vendored AKS spec is explicit that no global vocabulary exists:
 * `SCHEMA.json:499` documents `AKSEntity.type` as *"Domain-defined category. No
 * global enum."* and `SCHEMA.json:582` does the same for
 * `AKSRelationship.type`. Nothing here contradicts that: the spec governs the
 * **format** of an export, and a Stack still stores and emits whatever types it
 * was given. This module supplies a **starting declaration** for the caller who
 * did not write one, in the same spirit as a default HTTP `Content-Type` — a
 * convenience layered on a format that permits any value.
 *
 * ## Why the vocabulary is not llama_index's
 *
 * The obvious cheap default is `DEFAULT_ENTITIES` / `DEFAULT_RELATIONS` from
 * `graph-prompt.ts`, which would leave the tool schema byte-identical and
 * therefore risk nothing. It was measured and rejected: that list is
 * llama_index's, and it contains no `COMPANY` and no `EMPLOYS`. Enforcing it
 * would reject `Acme EMPLOYS Ada`, the single most natural sentence in this
 * domain, while admitting `MISCELLANEOUS`. A default that refuses real input is
 * worse than no default, because it fails silently into a thin graph.
 *
 * ## Where the declaration is applied, and where it is not
 *
 * The default is resolved at the three points that already answer "the column is
 * null": the ingest pipeline, the backfeed approval gate, and the KG dimension's
 * `prepare`. All three call {@link defaultOntology}, so they cannot drift into
 * disagreeing about what an unconfigured Stack permits.
 *
 * It is deliberately NOT baked into `buildToolSchema()` or into
 * `extractGraphFromChunks`. Those default to the oracle's bytes on purpose:
 * callers that reach them directly — the parity tests, the Python-parity
 * harness, any future consumer — must keep observing the measured behaviour.
 * A Stack's policy belongs at the boundary that knows a Stack exists.
 */

import {
  DEFAULT_ENTITY_TYPE_DESCRIPTIONS,
  DEFAULT_RELATIONSHIP_TYPE_DESCRIPTIONS,
} from "./default-ontology-descriptions.js";
import { validateOntology, type Ontology } from "./ontology.js";

/**
 * Entity types an unconfigured Stack admits.
 *
 * ## Where this list comes from
 *
 * `PROCESS`, `ROLE`, `SYSTEM` and `DOCUMENT` are the four types the project's own
 * roadmap names, in `README.md`:
 *
 * > The default extractor uses generic types (PERSON, EVENT, CONCEPT). To get
 * > domain-specific types (Process, Role, System, Document), pass
 * > `possible_entities` and `possible_relations` to `SchemaLLMPathExtractor`.
 *
 * That sentence is the closest thing this project has to a stated opinion about
 * vocabulary, so it is the spine of this list rather than something invented
 * here. `TEAM`, `REQUIREMENT` and `DECISION` are added from the same domain —
 * documents about how software is specified and built.
 *
 * The rest are carried from llama_index's `DEFAULT_ENTITIES` so a Stack migrating
 * from the permissive default loses little: `ORGANIZATION`, `PRODUCT`,
 * `TECHNOLOGY`, `CONCEPT`, `EVENT`, `LOCATION`, `TIME`. `MISCELLANEOUS` is
 * deliberately absent: a type that means "anything" reintroduces the free-text
 * column this default exists to remove.
 *
 * ## Why `CODE` and `DIAGRAM` are here although no document sentence names them
 *
 * A captured fenced block becomes a node of the graph in phase 3
 * (`odd/tasks/fenced-block-kg-entities.md`, S1), and its type is the fence's kind:
 * `code` or `diagram` (`packages/wiki/src/dimensions/wiki/schema.sql:404`, `:421`).
 * The block's writer does not travel through the parser, so nothing folds that kind
 * for it, and this list is the allowlist an unconfigured Stack is enforced against —
 * a type absent from it is stored `rejected` with reason `UNKNOWN_ENTITY_TYPE`
 * (`ontology.ts:599-601`) however storable the row is. This list is a FLOOR under
 * every Stack, not only under one that declared nothing: {@link withDefaultVocabulary}
 * merges it into a declaration, so a declared ontology narrows the vocabulary instead
 * of replacing it. It is a CODE-LEVEL default: no DDL, no migration (S4).
 *
 * The spelling is upper case because `isEntityTypeAllowed` compares literally —
 * `required.includes(type)` at `ontology.ts:556`, no folding of any kind — so the
 * kind is folded on the caller's side, through the same `normalizeType`
 * (`ontology-declaration.ts:50-52`) a declaration passes through. Declaring `CODE`
 * and writing `code` would satisfy this list and still be refused, which is the
 * failure the fold exists to remove.
 *
 * These two are also the only entries a model is unlikely to propose on its own:
 * they are the vocabulary of a stored artifact, not of a sentence. They are listed
 * because the graph must classify rows that exist, not because extraction should be
 * encouraged to emit them.
 */
export const DEFAULT_ENTITY_TYPES = [
  "COMPANY",
  "PERSON",
  "ORGANIZATION",
  "TEAM",
  "ROLE",
  "PRODUCT",
  "TECHNOLOGY",
  "SYSTEM",
  "PROCESS",
  "DOCUMENT",
  "REQUIREMENT",
  "DECISION",
  "CONCEPT",
  "EVENT",
  "LOCATION",
  "TIME",
  "CODE",
  "DIAGRAM",
  "STATE",
  "PRECONDITION",
  "ORDER",
] as const;

/**
 * Relationship types an unconfigured Stack admits.
 *
 * The roadmap pairs `possible_entities` with `possible_relations`, and a
 * constrained entity list is only half a schema. Every entry is a verb phrase,
 * per `SCHEMA.json:582` (*"Typed verb phrase. Domain-defined."*), and the
 * document-shaped relations (`GOVERNS`, `DOCUMENTS`, `OWNS`) exist because
 * `ROLE`, `SYSTEM` and `DOCUMENT` are now entity types and need something to
 * connect them.
 *
 * Every entry is a verb phrase, per `SCHEMA.json:582` (*"Typed verb phrase.
 * Domain-defined."*), and every one of them is a relation the extraction prompt
 * can express today: the model builds `subject EMPLOYS object` from a sentence,
 * and nothing about this list changes the triplet shape.
 *
 * `PART_OF`, `USED_FOR`, `USED_BY`, `WORKED_ON`, and `HAS` are carried over from
 * llama_index so that a document that compiled cleanly before still compiles
 * cleanly now. The additions cover the relations this domain actually states and
 * the old list could not name.
 */
export const DEFAULT_RELATIONSHIP_TYPES = [
  "EMPLOYS",
  "WORKS_AT",
  "OWNS",
  "GOVERNS",
  "PART_OF",
  "HAS",
  "USES",
  "USED_FOR",
  "USED_BY",
  "WORKED_ON",
  "DEPENDS_ON",
  "PRODUCES",
  "REQUIRES",
  "TRIGGERS",
  "SUPPLIES",
  "ACQUIRES",
  "DOCUMENTS",
  "LOCATED_IN",
  "IS_A",
  "HAS_ALIAS",
  "CONTAINS",
  "ACTS_IN",
  "CHECKS",
  "MONITORS",
  "SEQUENCES",
  "PRECEDES",
  "CONSTRAINS",
  "DEFINES",
] as const;

/**
 * The ontology an unconfigured Stack is enforced against.
 *
 * Validated through the same {@link validateOntology} as a caller's declaration,
 * so the default cannot be a shape the rest of the code would reject. It is flat
 * — no `subtypes` — because the hierarchy was measured to change nothing for
 * endpoint admission (see `odd/tasks/kg-stack-ontology-enforcement.md`), and a
 * default should not assert structure nobody asked for.
 *
 * Exposed as a function rather than a frozen constant because `Ontology` carries
 * a derived `parentsOf` map. Sharing one instance across concurrent ingests would
 * be safe today, but a function makes it impossible to mutate a graph-wide
 * singleton by holding a reference.
 *
 * @returns A fresh, validated ontology with no subtype edges.
 */
/**
 * Pair constraints for the default relationships whose misuse is unambiguous.
 *
 * ## Why only some relationships
 *
 * `relationshipTypes` alone says a verb is *allowed*; it cannot say a year
 * cannot employ a person. Measured before these existed: with an unconstrained
 * vocabulary, `TIME EMPLOYS PERSON` and `LOCATION ACQUIRES DECISION` were both
 * admitted, so the default was a list of verbs with no semantics at all.
 *
 * The line drawn here is **unambiguous misuse only**. A constraint that refuses a
 * defensible sentence is worse than a missing one: a rejected triplet also costs
 * its two endpoints, so an over-tight default silently deletes entities a
 * document really named. `PART_OF`, `HAS`, `IS_A`, `USED_BY` and `USED_FOR` are
 * deliberately left unconstrained because almost any pair can legitimately stand
 * in those relations — a requirement is part of a process, a document is part of
 * a decision, and a guess about which is impossible would be wrong often enough
 * to hurt.
 *
 * ## The ones that are safe
 *
 * - `EMPLOYS`: only an organisation-shaped thing employs; only a person is
 *   employed. `TIME EMPLOYS PERSON` is the nonsense this refuses.
 * - `WORKS_AT`: only a person works at a place. The inverse of `EMPLOYS`, and
 *   constrained for the same reason.
 * - `OWNS`: ownership needs an owner that can hold title and a thing that can be
 *   held. `DECISION OWNS PERSON` is the nonsense this refuses.
 * - `ACTS_IN`, `CHECKS`, `MONITORS`: only an actor-shaped thing acts, checks or
 *   monitors; every range is left open because the thing acted on varies too much.
 * - `CONSTRAINS`, `SEQUENCES`: only a rule-bearing or planning thing constrains or
 *   sequences; ranges stay open for the same reason.
 * - `CONTAINS`, `PRECEDES`, `DEFINES` and `TRIGGERS` stay unconstrained because a
 *   defensible sentence exists for almost any pair.
 *
 * `TEAM` is admitted as a domain for `EMPLOYS` and `WORKS_AT` because a team does
 * employ people and a person does work in one; excluding it would refuse a true
 * sentence. Ranges are single where the language is single.
 */
const DEFAULT_CONSTRAINTS = [
  { type: "EMPLOYS", domains: ["COMPANY", "ORGANIZATION", "TEAM"], ranges: ["PERSON"] },
  { type: "WORKS_AT", domains: ["PERSON"], ranges: ["COMPANY", "ORGANIZATION", "TEAM"] },
  {
    type: "OWNS",
    domains: ["COMPANY", "ORGANIZATION", "PERSON", "TEAM"],
    ranges: ["PRODUCT", "SYSTEM", "DOCUMENT"],
  },
  {
    type: "ACTS_IN",
    domains: ["PERSON", "ROLE", "TEAM", "ORGANIZATION", "SYSTEM"],
    ranges: [],
  },
  { type: "CHECKS", domains: ["PERSON", "ROLE", "TEAM", "ORGANIZATION", "SYSTEM"], ranges: [] },
  {
    type: "MONITORS",
    domains: ["PERSON", "ROLE", "TEAM", "ORGANIZATION", "SYSTEM"],
    ranges: [],
  },
  {
    type: "CONSTRAINS",
    domains: ["REQUIREMENT", "DOCUMENT", "DECISION", "PRECONDITION", "ORDER"],
    ranges: [],
  },
  { type: "SEQUENCES", domains: ["ORDER", "PROCESS", "DOCUMENT", "DECISION"], ranges: [] },
] as const;

/**
 * The ontology an unconfigured Stack is enforced against.
 *
 * Validated through the same {@link validateOntology} as a caller's declaration,
 * so the default cannot be a shape the rest of the code would reject. It is flat
 * — no `subtypes` — because the hierarchy was measured to change nothing for
 * endpoint admission, and a default should not assert structure nobody asked for.
 *
 * It DOES carry pair constraints, but only where misuse is unambiguous:
 * `EMPLOYS`, `WORKS_AT`, `OWNS`, `ACTS_IN`, `CHECKS`, `MONITORS`, `CONSTRAINS`
 * and `SEQUENCES` are constrained, while `CONTAINS`, `PRECEDES`, `DEFINES`,
 * `TRIGGERS`, `PART_OF`, `HAS`, `IS_A` and the remaining relations stay
 * unconstrained on purpose. See {@link DEFAULT_CONSTRAINTS}.
 *
 * It also declares exactly one axiom: `PRECEDES` is antisymmetric. A two-way `PRECEDES` is an
 * ordering defect — the same subject cannot come before and after the same object — while a
 * two-way `PART_OF` or `HAS` may be a true statement, so no other type is declared here. The
 * declaration is the default only: a Stack that declares its own ontology states its own
 * antisymmetric types and this list does not reach it.
 *
 * Exposed as a function rather than a frozen constant because `Ontology` carries
 * derived `parentsOf` and `constraintsOf` maps. Sharing one instance across
 * concurrent ingests would be safe today, but a function makes it impossible to
 * mutate a graph-wide singleton by holding a reference.
 *
 * @returns A fresh, validated ontology with no subtype edges.
 */
export function defaultOntology(): Ontology {
  return validateOntology({
    entityTypes: [...DEFAULT_ENTITY_TYPES],
    relationshipTypes: [...DEFAULT_RELATIONSHIP_TYPES],
    relationships: DEFAULT_CONSTRAINTS.map((constraint) => ({
      type: constraint.type,
      domains: [...constraint.domains],
      ranges: [...constraint.ranges],
    })),
    antisymmetricRelationshipTypes: ["PRECEDES"],
    entityTypeDescriptions: { ...DEFAULT_ENTITY_TYPE_DESCRIPTIONS },
    relationshipTypeDescriptions: { ...DEFAULT_RELATIONSHIP_TYPE_DESCRIPTIONS },
  });
}

/**
 * Widens an ontology's vocabulary with the default entity types and fills their guidance.
 *
 * The default list is a FLOOR under a declaration, never a replacement: a Stack that
 * declares its own ontology still admits every default type, and keeps the hierarchy,
 * relationship types and constraints it declared. A default entity type the declaration
 * leaves silent also gains its when-to-use sentence from the default vocabulary, so the
 * model sees guidance for the labels it may choose; a declared description always
 * prevails, and custom entity types and relationship descriptions gain nothing. The
 * merge is pure and never mutates the input or its maps, and a declared subtype edge, a
 * pair constraint or a declared axiom (acyclicity, antisymmetry) is untouched: the
 * default's `PRECEDES` never reaches a Stack that did not name it.
 *
 * Why a merge rather than a fallback: `CODE` and `DIAGRAM` are the two entity types a
 * captured fenced block can carry, and the block's own writer does not travel through
 * the parser, so nothing else can admit them for a Stack that declared a narrower
 * list. Without this, `resolveOntology` rejected every block entity of a configured
 * Stack with `UNKNOWN_ENTITY_TYPE` -- silently, because the row is still storable and
 * nothing throws.
 *
 * Declared types keep their declaration order and the missing defaults are appended,
 * so the vocabulary advertised to a model stays the one the human wrote, with the
 * floor after it. Default guidance is filled only where the description map has no
 * entry for a default entity type, including when the map itself is absent.
 *
 * @param ontology - The resolved ontology, declared or default.
 * @returns The same object only when it already lists every default entity type and
 *   carries an entry for each; otherwise a copy with the missing defaults appended to
 *   `entityTypes` and the missing default entity descriptions merged into a fresh map.
 */
export function withDefaultVocabulary(ontology: Ontology): Ontology {
  const missing = DEFAULT_ENTITY_TYPES.filter((type) => !ontology.entityTypes.includes(type));
  const descriptions = new Map(ontology.entityTypeDescriptions ?? []);
  let descriptionsChanged = false;
  for (const [type, description] of Object.entries(DEFAULT_ENTITY_TYPE_DESCRIPTIONS)) {
    if (descriptions.has(type)) continue;
    descriptions.set(type, description);
    descriptionsChanged = true;
  }
  if (missing.length === 0 && !descriptionsChanged) return ontology;
  return {
    ...ontology,
    entityTypes:
      missing.length === 0 ? ontology.entityTypes : [...ontology.entityTypes, ...missing],
    ...(descriptionsChanged ? { entityTypeDescriptions: descriptions } : {}),
  };
}
