/**
 * @file packages/llmwiki-kg/ts/src/core/extraction-prompt.fixture.ts
 * @description The default strict extraction prompt, pinned once for both suites
 * that assert it.
 *
 * WHY THIS FILE EXISTS. The strict prompt's bytes are a regression boundary, and
 * two suites pin them: `ontology-prompt.test.ts` guards default rendering and
 * `open-extraction-contract.test.ts` guards the strict path against the open one.
 * One shared literal keeps a single expectation instead of two copies that could
 * drift apart while both looked green.
 */

/**
 * The default strict extraction prompt, byte for byte, with the absence clause and
 * the default ontology's when-to-use guidance and admissible examples.
 *
 * Departs from the Python oracle's text on purpose; the departure is registered in
 * `odd/findings/aks-spec-conformance.md`.
 */
export const DEFAULT_STRICT_EXTRACTION_PROMPT =
  [
    "Given the following text, extract the knowledge graph according to the provided schema. A relation or attribute the text does not assert must NOT be emitted: do not connect an entity to a type or property the text leaves unspecified. An explicitly stated denial is still a relation: emit it with polarity \"negative\" and one of the admitted modality values (asserted, possible, required or prohibited). A plain assertion without a hedge is polarity \"positive\" and modality \"asserted\". Any admitted polarity and modality pair is accepted; never leave polarity or modality unstated. Type guidance (when to use each declared type):",
    "Entity types:",
    "- COMPANY: A named business or legal entity that enters contracts, employs people, or owns things.",
    "- PERSON: An individual human actor named in the document.",
    "- ORGANIZATION: A collective entity such as a department, agency, or institution; prefer COMPANY for a specific business.",
    "- TEAM: A group of people working together inside an organization.",
    "- ROLE: A named responsibility or position a person or system fills, such as Reviewer or Administrator.",
    "- PRODUCT: A thing offered, shipped, or sold, such as an application or a service.",
    "- TECHNOLOGY: A named technical tool, framework, protocol, or platform used to build something.",
    "- SYSTEM: A software system, service, or component that implements behavior and can be acted on.",
    "- PROCESS: An activity or workflow with a beginning and an end that steps run inside.",
    "- DOCUMENT: A written artifact such as a specification, policy, or report.",
    "- REQUIREMENT: A condition a product or process must satisfy.",
    "- DECISION: A choice that was made, including its rationale.",
    "- CONCEPT: An idea or domain term that is defined or discussed but is not more specifically typed.",
    "- EVENT: Something that happened or is scheduled to happen at a point in time.",
    "- LOCATION: A place, region, environment, or deployment site.",
    "- TIME: A date, time, duration, or period named in the document.",
    "- CODE: A captured code block stored as a graph entity; use only for an artifact, never for a sentence.",
    "- DIAGRAM: A captured diagram block stored as a graph entity; use only for an artifact, never for a sentence.",
    "- STATE: A condition or mode something can be in, such as Active or Locked.",
    "- PRECONDITION: A condition that must hold before an action, process, or event may start.",
    "- ORDER: An instruction, command, or requested sequence of actions, such as a purchase or work order.",
    "Relationship types:",
    "- EMPLOYS: An organization or team hires or engages a person.",
    "- WORKS_AT: A person is employed by or works at an organization, company, or team.",
    "- OWNS: An owner holds title to a product, system, document, or other asset.",
    "- GOVERNS: A rule, role, or organization controls or regulates a process, system, or decision.",
    "- PART_OF: Genuine structural membership only: a component, section, or step belongs inside a larger whole.",
    "- HAS: Genuine structural possession or attachment only: a whole holds a component or attribute it owns.",
    "- USES: A subject relies on or operates a tool, technology, system, or document.",
    "- USED_FOR: A thing serves the stated purpose or outcome.",
    "- USED_BY: A thing is relied on or operated by an actor.",
    "- WORKED_ON: A person was involved in producing or changing a document, system, or process.",
    "- DEPENDS_ON: A subject needs another thing to exist or work correctly.",
    "- PRODUCES: A process, system, or actor creates an output such as a product, document, event, or state.",
    "- REQUIRES: A subject needs something as a condition to start or succeed.",
    "- TRIGGERS: An event, process, system, or state causes another event, process, state, or decision to start; use when the cause actually initiates it.",
    "- SUPPLIES: A provider delivers a product, service, or resource to a recipient.",
    "- ACQUIRES: An organization or person takes ownership or control of a product, company, or asset.",
    "- DOCUMENTS: A document describes, records, or specifies a process, system, decision, or requirement.",
    "- LOCATED_IN: A thing is physically or logically placed in a location, environment, or system.",
    "- IS_A: Genuine structural classification only: the subject is a kind or subtype of the object.",
    "- HAS_ALIAS: The subject is known by the stated alternative name.",
    "- CONTAINS: A whole holds or includes something inside it, such as a document's items or an order's entries.",
    "- ACTS_IN: A person, role, team, organization, or system participates in a process, system, or event.",
    "- CHECKS: A person, role, team, organization, or system verifies or inspects a condition, state, requirement, or thing.",
    "- MONITORS: A person, role, team, organization, or system observes a system, process, state, or event over time.",
    "- SEQUENCES: An order, process, or document arranges events, processes, states, or steps into a sequence.",
    "- PRECEDES: One event, process, state, or time comes before another in time or order; subject happens BEFORE / precedes object — read \"A <TYPE> B\" as A before B, in that order. For example, EVENT Backup PRECEDES EVENT Deployment reads Backup as happening before Deployment.",
    "- CONSTRAINS: A requirement, precondition, document, decision, or order limits what a process, system, state, or decision may do.",
    "- DEFINES: A document, requirement, decision, or concept states what a term, process, system, role, or rule is.",
    "Examples (each line is SUBJECT_TYPE SubjectName RELATION OBJECT_TYPE ObjectName):",
    "- REQUIREMENT RetentionPolicy CONSTRAINS PROCESS AuditLogging",
    "- DOCUMENT Runbook DEFINES PROCESS Recovery",
    "- PERSON Ada ACTS_IN PROCESS Deployment",
    "- ROLE Reviewer CHECKS STATE Active",
    "- SYSTEM Agent MONITORS STATE Active",
    "- ORDER WorkOrder SEQUENCES PROCESS Deployment",
    "- EVENT Backup PRECEDES EVENT Deployment",
    "- EVENT Alert TRIGGERS STATE Locked",
    "- DOCUMENT Runbook CONTAINS ORDER WorkOrder",
    "Try to limit to the output 20 extracted triplets",
    "-------",
    "chunk_index: 0",
    "stack_name: demo",
    "",
    "body",
    "-------",
  ].join("\n") + "\n";
