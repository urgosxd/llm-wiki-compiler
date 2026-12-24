/**
 * @file packages/llmwiki-kg/ts/src/core/ontology-requirements.ts
 * @description The `requirements` key of a Stack's ontology declaration: "an entity of this type
 * must carry at least N relationships of this type", and optionally at most M.
 *
 * ## Why a requirement is declared at all
 *
 * The pair constraints answer "may this relationship connect these two kinds of thing". They cannot
 * answer "was the sentence that mattered extracted", which is the failure a document compiler meets
 * most often: the entities land, the relationship nobody wrote is missing, and the graph looks
 * clean. A requirement states a minimum — a use case with no business rule is an incomplete case,
 * not a small one — so the absence of an edge becomes a fact the Stack can be judged on.
 *
 * ## Why this is not a {@link import("./ontology.js").RelationshipConstraint}
 *
 * That type binds a relationship to a domain and a range: it constrains what an edge MAY connect.
 * This one constrains HOW MANY edges an entity must carry, and says nothing about what they connect
 * — a requirement is satisfied or violated by counting. Expressing it through `constraintsOf` would
 * force a rule that counts to be written as a rule that classifies, and the enforcement that reads
 * pairs would apply a predicate it has no rule for.
 *
 * ## Why the counts are named after the SHACL properties they become
 *
 * `minCount` and `maxCount` are the names `sh:minCount` and `sh:maxCount` already give these two
 * numbers, and the shapes are generated from this declaration rather than hand-written. One
 * vocabulary for the declaration and the shape it produces is what keeps a reader able to see which
 * line of the JSON became which line of the shape set.
 *
 * ## Why nothing is declared by default
 *
 * An unconfigured Stack is enforced against a default ontology, and a default REQUIREMENT there
 * would be a strictness nobody asked for: the validation runs over the WHOLE Stack, so one unmet
 * requirement refuses every compile of that Stack. Turning strictness on is therefore always an
 * explicit act of whoever declares the ontology, and this key's absence means "no requirement",
 * never "zero required".
 */

import {
  OntologyError,
  asRecord,
  requireName,
  requireRelationName,
} from "./ontology-declaration.js";

/**
 * One cardinality requirement: how many edges of one type an entity of one type must carry.
 *
 * Immutable like the rest of the model, and structurally the same shape a declaration writes, so a
 * reader can hold the parsed value beside the JSON it came from without translating field names.
 *
 * Only the OUTGOING direction is expressible. A relationship is stored as a `from` and a `to`
 * endpoint, and this counts edges whose subject is the entity. Counting edges that POINT AT an
 * entity needs the inverse path and a different projection, which this version does not state.
 */
export interface RelationshipRequirement {
  /** The entity type the requirement binds, normalised, e.g. `USE_CASE`. */
  readonly entityType: string;
  /** The relationship type that must be carried, normalised, e.g. `REQUIRES`. */
  readonly relationshipType: string;
  /** The fewest edges of that type the entity must carry. Zero is legal and states no minimum. */
  readonly minCount: number;
  /** The most edges of that type the entity may carry; absent means no maximum. */
  readonly maxCount?: number;
}

/** What an entry must state about the entity type it binds. */
const ENTITY_TYPE_MESSAGE =
  'each entry of "requirements" must have a non-empty string "entityType"';

/** What an entry must state about the relationship type it counts. */
const RELATIONSHIP_TYPE_MESSAGE =
  'each entry of "requirements" must have a non-empty string "relationshipType"';

/**
 * Reads the optional `requirements` list.
 *
 * Absent means no requirement is declared, which is the empty list and not an error: every Stack
 * that predates this key keeps exactly the enforcement it had. A key that is present but is not an
 * array is refused rather than ignored, because a declaration written as `"requirements": {...}`
 * would otherwise read as "nothing declared" while the author plainly declared something.
 *
 * @param source - The parsed declaration, of unknown shape.
 * @param entityTypes - The declared entity allowlist, already normalised.
 * @param relationshipTypes - The declared relationship allowlist, already normalised.
 * @returns The requirements, in declaration order.
 * @throws {OntologyError} When the key is malformed or names an undeclared type.
 */
export function readRequirements(
  source: Record<string, unknown>,
  entityTypes: readonly string[],
  relationshipTypes: readonly string[],
): readonly RelationshipRequirement[] {
  const raw = source["requirements"];
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new OntologyError('ontology field "requirements" must be an array');
  }
  const requirements = raw.map((entry) => readRequirement(entry));
  assertRequirementsDeclared(requirements, entityTypes, relationshipTypes);
  return requirements;
}

/**
 * Reads one requirement entry, refusing every way it can be malformed.
 *
 * @param entry - One entry of the `requirements` list, untrusted.
 * @returns The requirement, with its labels normalised.
 * @throws {OntologyError} When the entry is not an object, names no type, or states a count that is
 *   not a non-negative integer — and when a `maxCount` is below the `minCount` beside it, which is
 *   a minimum nothing could ever satisfy.
 */
function readRequirement(entry: unknown): RelationshipRequirement {
  const record = asRecord(entry);
  if (record === undefined) {
    throw new OntologyError('each entry of "requirements" must be an object');
  }
  const entityType = requireName(record["entityType"], ENTITY_TYPE_MESSAGE);
  const relationshipType = requireRelationName(
    record["relationshipType"],
    RELATIONSHIP_TYPE_MESSAGE,
  );
  const minCount = readCount(record["minCount"], "minCount");
  if (record["maxCount"] === undefined) {
    return { entityType, relationshipType, minCount };
  }
  const maxCount = readCount(record["maxCount"], "maxCount");
  if (maxCount < minCount) {
    throw new OntologyError(
      `each entry of "requirements" states "maxCount" ${maxCount}, below its "minCount" ${minCount}`,
    );
  }
  return { entityType, relationshipType, minCount, maxCount };
}

/**
 * Reads one count: a non-negative integer, or the caller's error naming the field.
 *
 * A count is a number of edges, so a fractional or negative value is not a stricter requirement but
 * an unanswerable one: nothing can carry half an edge, and no count of edges is below zero.
 *
 * @param raw - The value as declared.
 * @param field - Which count it is, for the message.
 * @returns The count.
 * @throws {OntologyError} When the value is not a non-negative integer.
 */
function readCount(raw: unknown, field: string): number {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) {
    throw new OntologyError(
      `each entry of "requirements" must state "${field}" as a non-negative integer`,
    );
  }
  return raw;
}

/**
 * Refuses a requirement naming an undeclared type, and a pair declared twice.
 *
 * ## Why an undeclared reference is refused rather than tolerated
 *
 * A requirement about a type the ontology does not declare can never be satisfied: enforcement
 * admits no row of that type, so no entity could ever carry the relationship. Tolerated, it would
 * ship a constraint nobody can meet — reported either as a permanent violation of something the
 * declaration does not say, or, worse, never reported at all because no node is ever a target. The
 * same argument the pair constraints make about an undeclared domain applies here, and the message
 * names the field so a hand-edited file can be fixed without reading this source.
 *
 * ## Why one pair is declared once
 *
 * Two entries for the same entity and relationship become two shapes for one class and one path,
 * which the engine applies as two independent constraints over one count — a reader then has to
 * combine them in their head to know what the Stack requires. One entry carrying both counts says
 * exactly that, so the second entry is a declaration bug rather than an addition.
 *
 * @param requirements - The parsed requirements.
 * @param entityTypes - The declared entity allowlist.
 * @param relationshipTypes - The declared relationship allowlist.
 * @throws {OntologyError} When a type is undeclared or a pair is declared more than once.
 */
function assertRequirementsDeclared(
  requirements: readonly RelationshipRequirement[],
  entityTypes: readonly string[],
  relationshipTypes: readonly string[],
): void {
  for (const requirement of requirements) {
    if (!entityTypes.includes(requirement.entityType)) {
      throw new OntologyError(
        `ontology "requirements" requires "${requirement.entityType}", which is not declared in "entityTypes"`,
      );
    }
    if (!relationshipTypes.includes(requirement.relationshipType)) {
      throw new OntologyError(
        `ontology "requirements" requires "${requirement.relationshipType}", which is not declared in "relationshipTypes"`,
      );
    }
  }
  const duplicate = requirements.find(
    (entry, index) =>
      requirements.findIndex(
        (other) =>
          other.entityType === entry.entityType &&
          other.relationshipType === entry.relationshipType,
      ) !== index,
  );
  if (duplicate !== undefined) {
    throw new OntologyError(
      `ontology "requirements" declares "${duplicate.entityType}" with ` +
        `"${duplicate.relationshipType}" more than once; state one entry carrying both ` +
        `"minCount" and "maxCount"`,
    );
  }
}
