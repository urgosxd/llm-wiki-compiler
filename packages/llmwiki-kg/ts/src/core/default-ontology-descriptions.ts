/**
 * @file packages/llmwiki-kg/ts/src/core/default-ontology-descriptions.ts
 * @description "When to use" guidance for the default ontology's vocabulary.
 *
 * WHY THIS FILE EXISTS. `default_ontology.ts` states which labels an unconfigured Stack admits;
 * this module states when each label applies, so a model choosing between e.g. `CONTAINS`,
 * `PART_OF` and `HAS` has a rule rather than a preference. Kept in its own module so the
 * vocabulary list stays readable beside its constraints.
 *
 * Every declared type is described, and the three generic relations (`PART_OF`, `HAS`, `IS_A`)
 * are described as genuine-structural only: they stay unconstrained on purpose, so the only lever
 * against using them for everything is guidance.
 *
 * The default's antisymmetric axiom (`PRECEDES`) states the direction convention its edges are
 * read with, so the single signal the prompt gives the model about the earlier endpoint is not
 * left ambiguous.
 */

import { ANTISYMMETRIC_DIRECTION } from "./ontology-descriptions.js";

/** One short "when to use" sentence per default entity type. */
export const DEFAULT_ENTITY_TYPE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  COMPANY: "A named business or legal entity that enters contracts, employs people, or owns things.",
  PERSON: "An individual human actor named in the document.",
  ORGANIZATION:
    "A collective entity such as a department, agency, or institution; prefer COMPANY for a specific business.",
  TEAM: "A group of people working together inside an organization.",
  ROLE: "A named responsibility or position a person or system fills, such as Reviewer or Administrator.",
  PRODUCT: "A thing offered, shipped, or sold, such as an application or a service.",
  TECHNOLOGY: "A named technical tool, framework, protocol, or platform used to build something.",
  SYSTEM: "A software system, service, or component that implements behavior and can be acted on.",
  PROCESS: "An activity or workflow with a beginning and an end that steps run inside.",
  DOCUMENT: "A written artifact such as a specification, policy, or report.",
  REQUIREMENT: "A condition a product or process must satisfy.",
  DECISION: "A choice that was made, including its rationale.",
  CONCEPT: "An idea or domain term that is defined or discussed but is not more specifically typed.",
  EVENT: "Something that happened or is scheduled to happen at a point in time.",
  LOCATION: "A place, region, environment, or deployment site.",
  TIME: "A date, time, duration, or period named in the document.",
  CODE: "A captured code block stored as a graph entity; use only for an artifact, never for a sentence.",
  DIAGRAM: "A captured diagram block stored as a graph entity; use only for an artifact, never for a sentence.",
  STATE: "A condition or mode something can be in, such as Active or Locked.",
  PRECONDITION: "A condition that must hold before an action, process, or event may start.",
  ORDER: "An instruction, command, or requested sequence of actions, such as a purchase or work order.",
};

/** One short "when to use" sentence per default relationship type. */
export const DEFAULT_RELATIONSHIP_TYPE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  EMPLOYS: "An organization or team hires or engages a person.",
  WORKS_AT: "A person is employed by or works at an organization, company, or team.",
  OWNS: "An owner holds title to a product, system, document, or other asset.",
  GOVERNS: "A rule, role, or organization controls or regulates a process, system, or decision.",
  PART_OF: "Genuine structural membership only: a component, section, or step belongs inside a larger whole.",
  HAS: "Genuine structural possession or attachment only: a whole holds a component or attribute it owns.",
  USES: "A subject relies on or operates a tool, technology, system, or document.",
  USED_FOR: "A thing serves the stated purpose or outcome.",
  USED_BY: "A thing is relied on or operated by an actor.",
  WORKED_ON: "A person was involved in producing or changing a document, system, or process.",
  DEPENDS_ON: "A subject needs another thing to exist or work correctly.",
  PRODUCES: "A process, system, or actor creates an output such as a product, document, event, or state.",
  REQUIRES: "A subject needs something as a condition to start or succeed.",
  TRIGGERS:
    "An event, process, system, or state causes another event, process, state, or decision to start; use when the cause actually initiates it.",
  SUPPLIES: "A provider delivers a product, service, or resource to a recipient.",
  ACQUIRES: "An organization or person takes ownership or control of a product, company, or asset.",
  DOCUMENTS: "A document describes, records, or specifies a process, system, decision, or requirement.",
  LOCATED_IN: "A thing is physically or logically placed in a location, environment, or system.",
  IS_A: "Genuine structural classification only: the subject is a kind or subtype of the object.",
  HAS_ALIAS: "The subject is known by the stated alternative name.",
  CONTAINS: "A whole holds or includes something inside it, such as a document's items or an order's entries.",
  ACTS_IN: "A person, role, team, organization, or system participates in a process, system, or event.",
  CHECKS: "A person, role, team, organization, or system verifies or inspects a condition, state, requirement, or thing.",
  MONITORS: "A person, role, team, organization, or system observes a system, process, state, or event over time.",
  SEQUENCES: "An order, process, or document arranges events, processes, states, or steps into a sequence.",
  PRECEDES:
    "One event, process, state, or time comes before another in time or order; " +
    `${ANTISYMMETRIC_DIRECTION} ` +
    "For example, EVENT Backup PRECEDES EVENT Deployment reads Backup as happening before Deployment.",
  CONSTRAINS: "A requirement, precondition, document, decision, or order limits what a process, system, state, or decision may do.",
  DEFINES: "A document, requirement, decision, or concept states what a term, process, system, role, or rule is.",
};
