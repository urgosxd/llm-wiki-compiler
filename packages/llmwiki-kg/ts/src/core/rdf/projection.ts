/**
 * @file packages/llmwiki-kg/ts/src/core/rdf/projection.ts
 * @description The read-only RDF/JS projection of one Stack's knowledge graph: the entity rows and
 * the relationship rows become quads under one fixed vocabulary, so anything downstream that speaks
 * RDF validates the same rows the SQL path reads.
 *
 * ## Why the projection reads exactly what the lint reads
 *
 * A9 (`core/lint/relationship-consistency.ts:103-109`, `:124-126`) reads `ontology_relationships`
 * and `ontology_entities` filtered by `stack_id` and nothing else. This module reads those two
 * tables with that one predicate, and no other filter — so the projection is the SAME population,
 * and a SHACL verdict over it is a statement about the rows A9 judges rather than about a subset
 * chosen here. A projection that quietly dropped rows would make every later validation a lie (S1),
 * which is why the parity suite counts the table rows and compares them to the projection instead
 * of to a constant.
 *
 * That is also why superseded relationships are NOT filtered out. `superseded_at` means "no longer
 * current", not "gone" (`db/migration_claim_supersession.sql`), and no lint query filters it today;
 * dropping those rows here would change A9's behaviour silently. Supersession is carried as
 * `ex:supersededAt` — readable, not absent.
 *
 * ## Why every read is a `select` and nothing is written
 *
 * The projection is a view, not a materialisation: it holds no table, no store and no state between
 * calls, so the same rows always produce the same quads and a second call cannot drift from the
 * first. Every statement here is a `select`, and the handle the caller passes is used for reads
 * only — the tenant binding the routes apply to that handle is what makes the rows visible, exactly
 * as it is for the lint layer.
 *
 * ## Why the vocabulary is fixed here
 *
 * S1's consumers (shapes, findings, the differential) must agree on term identity, so the terms are
 * constants of this module rather than strings spelled at each call site: `ex:` is
 * `https://llmwiki.dev/kg#`, an entity is `<entity prefix>{uuid}`, a relationship is
 * `<relationship prefix>{uuid}`, and a declared type is
 * `<node-kind prefix>{encodeURIComponent(type)}` — percent-encoding so a type carrying a space or a
 * `#` still lands inside the IRI, and `decodeURIComponent` on the suffix recovers the stored string
 * exactly. A type IRI keyed by a fold of the type instead would collide two declared types into one
 * class, which is the second name fold this campaign has already paid for once.
 *
 * ## Why entity types and relationship types have one namespace each
 *
 * They are two vocabularies that happen to share a spelling. Under RDF punning a single class IRI
 * carrying both is legal, and it is precisely what would make a shape reach the wrong nodes: a
 * shape whose `sh:targetClass` is "service" would match the entity `service` AND the relationship
 * `service`, so a T4 shape written for one kind would report violations on the other. The split is
 * therefore in the vocabulary, not in the caller: {@link entityTypeIri} and
 * {@link relationshipTypeIri} are two helpers over two prefixes, and neither takes the node kind as
 * an argument, so a caller cannot reintroduce the ambiguity by picking the wrong one.
 *
 * ## Why an absent column states no triple
 *
 * A NULL `description` and a NULL `superseded_at` mean the row says nothing about them, so they
 * produce no triple. Emitting an empty literal would assert a description of "" and a supersession
 * at the empty instant — two facts the row never stated, indistinguishable downstream from facts it
 * did state.
 *
 * ## Why the timestamp is safe to type as `xsd:dateTime`
 *
 * `superseded_at` reaches this module as the text `db-timestamp.ts` normalises it to
 * (`2026-01-02T03:04:05.000000Z`), which is a valid `xsd:dateTime` lexical form with full
 * microsecond precision intact; the driver is configured never to build a `Date` for that OID. The
 * literal therefore claims the datatype the value actually has, and the parity suite pins the shape
 * so a future change to the parser cannot quietly make it an invalid claim.
 */
import { sql } from "drizzle-orm";
import { DataFactory } from "n3";
import type { NamedNode, Quad } from "n3";

import type { Database } from "../../db.js";
import { retirementClause } from "../retirement-filter.js";

const { literal, namedNode, quad } = DataFactory;

/** The RDF namespace this projection borrows: `rdf:type` is the only predicate it needs from it. */
export const RDF_TYPE_IRI = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";

/** `xsd:string`, the datatype of every textual literal stated here. */
const XSD_STRING_IRI = "http://www.w3.org/2001/XMLSchema#string";

/** `xsd:dateTime`, the datatype of `ex:supersededAt`. */
export const XSD_DATE_TIME_IRI = "http://www.w3.org/2001/XMLSchema#dateTime";

/** The `ex:` vocabulary an operator reads the graph in: `https://llmwiki.dev/kg#`. */
export const KG_NAMESPACE = "https://llmwiki.dev/kg#";

/** IRI prefix of one entity, by its row's uuid. */
export const ENTITY_IRI_PREFIX = "https://llmwiki.dev/kg/entity/";

/** IRI prefix of one relationship, by its row's uuid. */
export const RELATIONSHIP_IRI_PREFIX = "https://llmwiki.dev/kg/relationship/";

/** IRI prefix of an entity's DECLARED type; the suffix is `encodeURIComponent` of the string. */
export const ENTITY_TYPE_IRI_PREFIX = "https://llmwiki.dev/kg/type/entity/";

/** IRI prefix of a relationship's DECLARED type; the suffix is `encodeURIComponent` of the string. */
export const RELATIONSHIP_TYPE_IRI_PREFIX = "https://llmwiki.dev/kg/type/relationship/";

/** The class every projected entity carries. */
export const EX_ENTITY = `${KG_NAMESPACE}Entity`;

/** The class every projected relationship carries. */
export const EX_RELATIONSHIP = `${KG_NAMESPACE}Relationship`;

/** An entity's name, `xsd:string`. */
export const EX_NAME = `${KG_NAMESPACE}name`;

/** An entity's description, stated only when the column is non-null. */
export const EX_DESCRIPTION = `${KG_NAMESPACE}description`;

/** A relationship's tail, as an entity IRI. */
export const EX_FROM = `${KG_NAMESPACE}from`;

/** A relationship's head, as an entity IRI. */
export const EX_TO = `${KG_NAMESPACE}to`;

/** When a relationship was superseded, stated only when the column is non-null. */
export const EX_SUPERSEDED_AT = `${KG_NAMESPACE}supersededAt`;

/**
 * One entity row, reduced to the columns the projection states.
 *
 * A type alias rather than an interface on purpose: drizzle's `execute<TRow>` constrains `TRow` to
 * `Record<string, unknown>`, and only a type literal carries the implicit index signature that
 * satisfies it.
 */
type ProjectedEntityRow = {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly description: string | null;
};

/** One relationship row, reduced to the columns the projection states. See the note above. */
type ProjectedRelationshipRow = {
  readonly id: string;
  readonly type: string;
  readonly from_entity_id: string;
  readonly to_entity_id: string;
  readonly superseded_at: string | null;
};

/** What one Stack projects to: the quads, and the row counts the caller reports beside them. */
export interface ProjectedStack {
  /** The Stack's whole graph as quads, in row order: entities first, then relationships. */
  readonly quads: readonly Quad[];
  /** How many entity rows were projected. */
  readonly entityCount: number;
  /** How many relationship rows were projected — superseded rows included. */
  readonly relationshipCount: number;
}

/**
 * The IRI naming one entity.
 *
 * @param id - The entity row's uuid.
 * @returns The entity's IRI.
 */
export function entityIri(id: string): NamedNode {
  return namedNode(`${ENTITY_IRI_PREFIX}${id}`);
}

/**
 * The IRI naming one relationship.
 *
 * @param id - The relationship row's uuid.
 * @returns The relationship's IRI.
 */
export function relationshipIri(id: string): NamedNode {
  return namedNode(`${RELATIONSHIP_IRI_PREFIX}${id}`);
}

/**
 * The IRI naming one entity's declared type, reversibly.
 *
 * One helper per node kind, never one helper taking the kind: an argument a caller can get wrong is
 * how a single spelling ends up in one class for both kinds, which is the defect this split fixes.
 *
 * @param type - The entity type as stored, e.g. `Clinical Trial`.
 * @returns The type's IRI; `decodeURIComponent` of its {@link ENTITY_TYPE_IRI_PREFIX} suffix is
 * `type`.
 */
export function entityTypeIri(type: string): NamedNode {
  return namedNode(`${ENTITY_TYPE_IRI_PREFIX}${encodeURIComponent(type)}`);
}

/**
 * The IRI naming one relationship's declared type, reversibly.
 *
 * @param type - The relationship type as stored, e.g. `dependsOn`.
 * @returns The type's IRI; `decodeURIComponent` of its {@link RELATIONSHIP_TYPE_IRI_PREFIX} suffix
 * is `type`.
 */
export function relationshipTypeIri(type: string): NamedNode {
  return namedNode(`${RELATIONSHIP_TYPE_IRI_PREFIX}${encodeURIComponent(type)}`);
}

/** An `xsd:string` literal. */
function textLiteral(value: string): Quad["object"] {
  return literal(value, namedNode(XSD_STRING_IRI));
}

/**
 * The quads one entity row states: its classes, its name, and its description when it has one.
 *
 * @param row - The entity row.
 * @returns Three quads, or four when `description` is non-null.
 */
function entityQuads(row: ProjectedEntityRow): readonly Quad[] {
  const subject = entityIri(row.id);
  const rdfType = namedNode(RDF_TYPE_IRI);
  const quads: Quad[] = [
    quad(subject, rdfType, namedNode(EX_ENTITY)),
    quad(subject, rdfType, entityTypeIri(row.type)),
    quad(subject, namedNode(EX_NAME), textLiteral(row.name)),
  ];
  if (row.description !== null) {
    quads.push(quad(subject, namedNode(EX_DESCRIPTION), textLiteral(row.description)));
  }
  return quads;
}

/**
 * The quads one relationship row states: its classes, both endpoints, and its supersession stamp.
 *
 * @param row - The relationship row.
 * @returns Four quads, or five when `superseded_at` is non-null.
 */
function relationshipQuads(row: ProjectedRelationshipRow): readonly Quad[] {
  const subject = relationshipIri(row.id);
  const rdfType = namedNode(RDF_TYPE_IRI);
  const quads: Quad[] = [
    quad(subject, rdfType, namedNode(EX_RELATIONSHIP)),
    quad(subject, rdfType, relationshipTypeIri(row.type)),
    quad(subject, namedNode(EX_FROM), entityIri(row.from_entity_id)),
    quad(subject, namedNode(EX_TO), entityIri(row.to_entity_id)),
  ];
  if (row.superseded_at !== null) {
    const supersededAt = literal(row.superseded_at, namedNode(XSD_DATE_TIME_IRI));
    quads.push(quad(subject, namedNode(EX_SUPERSEDED_AT), supersededAt));
  }
  return quads;
}

/**
 * Read the Stack's entity rows, ordered by id so PostgreSQL's heap order cannot reach the output.
 *
 * @param tx - Handle carrying the read.
 * @param stackId - The Stack whose rows are read.
 * @returns Every entity row of the Stack, ordered. No other filter: A9 applies none.
 */
async function readEntityRows(
  tx: Database,
  stackId: string,
): Promise<readonly ProjectedEntityRow[]> {
  return await tx.execute<ProjectedEntityRow>(sql`
    select id, name, type, description
    from ontology_entities
    where stack_id = ${stackId}
      ${retirementClause()}
    order by id
  `);
}

/**
 * Read the Stack's relationship rows, superseded ones included, ordered by id.
 *
 * SUPERSESSION is stated, not filtered — and RETIREMENT filters the edge and BOTH its endpoints.
 * An edge's own mark answers only half the question: `source-forget.ts` never closes a row it cannot
 * attribute, so an edge a backfeed wrote stays open off an entity a forget closed. Projected alone it
 * would ship a quad pointing at an entity IRI this projection does not declare, and it would be
 * counted in `relationshipCount` beside an `entityCount` that excluded it. The two inner joins are
 * the rule: this read returns exactly the edges it can present with both ends.
 *
 * @param tx - Handle carrying the read.
 * @param stackId - The Stack whose rows are read.
 * @returns Every relationship row of the Stack, ordered, with both endpoints live.
 */
async function readRelationshipRows(
  tx: Database,
  stackId: string,
): Promise<readonly ProjectedRelationshipRow[]> {
  return await tx.execute<ProjectedRelationshipRow>(sql`
    select r.id, r.type, r.from_entity_id, r.to_entity_id, r.superseded_at
    from ontology_relationships r
    join ontology_entities from_entity on from_entity.id = r.from_entity_id
    join ontology_entities to_entity on to_entity.id = r.to_entity_id
    where r.stack_id = ${stackId}
      ${retirementClause("r")}
      ${retirementClause("from_entity")}
      ${retirementClause("to_entity")}
    order by r.id
  `);
}

/**
 * Project one Stack's knowledge graph into RDF/JS quads.
 *
 * Read-only: two `select` statements, no write, no temporary table, no state kept between calls.
 * The caller needs a `n3` `Store` (for a shapes engine, say) builds one from {@link
 * ProjectedStack.quads}; nothing is cached here, so the projection always describes the rows present
 * at the moment it ran.
 *
 * @param tx - Handle carrying the reads. Nothing is written through it.
 * @param stackId - The Stack to project.
 * @returns The quads and the two row counts, which are the population the projection covers.
 */
export async function projectStack(tx: Database, stackId: string): Promise<ProjectedStack> {
  const entities = await readEntityRows(tx, stackId);
  const relationships = await readRelationshipRows(tx, stackId);
  const quads: Quad[] = [];
  for (const row of entities) quads.push(...entityQuads(row));
  for (const row of relationships) quads.push(...relationshipQuads(row));
  return { quads, entityCount: entities.length, relationshipCount: relationships.length };
}
