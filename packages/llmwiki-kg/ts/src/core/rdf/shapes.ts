/**
 * @file packages/llmwiki-kg/ts/src/core/rdf/shapes.ts
 * @description S4's typed subset as SHACL shapes: generated from the Stack's own declaration, one
 * NodeShape per relationship type that declares a domain or a range, plus the subtype hierarchy.
 *
 * ## Why the shapes are generated from the declaration instead of parsed from a document
 *
 * S4 scopes shape emission per Stack: only what THAT Stack declares gets a shape, and a free-form
 * Stack keeps its general validation instead of being forced into an ontology it never adopted. A
 * fixed `.ttl` document cannot express that — it is written once for every deployment, so it would
 * either constrain types a Stack never declared or constrain nothing at all. The declaration is the
 * only per-Stack description of the typed subset, so the shapes are a function of it.
 *
 * ## Why nothing is emitted for a type the declaration does not name
 *
 * A shape is a claim that the graph must be a certain way, and the ontology makes that claim only
 * about what it declares. Emitting a shape for an entity or relationship type nobody declared would
 * invent a constraint and turn every free-form row into a violation — the precise thing the human's
 * ruling forbids ("las entidades libres conservarían validaciones generales, sin obligarlas a
 * adoptar una ontología"). So there is no catch-all shape, no `sh:closed`, and no default target.
 *
 * ## Why the endpoint is `sh:node [ sh:or ( sh:class ... ) ]` and not `sh:in`
 *
 * `sh:in` compares the VALUE, and the value at an endpoint is an entity IRI — a uuid — so a list of
 * allowed types could never match. What the rule actually says is "the endpoint is an instance of
 * one of these classes", which is `sh:class` inside an `sh:or`. And because SHACL defines
 * `sh:class` over `rdf:type` plus `rdfs:subClassOf*`, the hierarchy has to travel with the shapes:
 * {@link subtypeQuads} states it from the SAME declaration, which is what makes a declared subtype
 * (a `STARTUP` in a domain declared `COMPANY`) pass instead of being reported.
 *
 * ## Why the two endpoint shapes are named nodes rather than blank nodes
 *
 * A blank node label is an artefact of the writer, so a shape set built from it cannot be pinned as
 * text and a diff between two runs shows label churn instead of rules. Naming them
 * `<shape>/from`, `<shape>/to` and `<shape>/from/allowed` makes the generated graph readable, and
 * the Turtle pin in `shapes.test.ts` a statement about the RULES rather than about n3's labelling.
 *
 * ## Why `sh:nodeKind sh:IRI` is stated on both endpoints
 *
 * A relationship endpoint is an entity IRI by construction (`projection.ts` states `ex:from` and
 * `ex:to` as entity IRIs), so a literal there is a structural defect rather than a domain mistake.
 * Saying so in the shape is what makes the engine report it if the projection ever stops holding
 * that invariant, and it costs one triple per endpoint.
 *
 * ## Why a declared REQUIREMENT is a second kind of NodeShape
 *
 * A {@link RelationshipConstraint} says what an edge may connect, so its shape targets the
 * relationship. A requirement says how many edges an entity must carry
 * (`core/ontology-requirements.ts`), so its shape targets the ENTITY type and counts values at a
 * path whose predicate is the relationship TYPE: `<entity> <type/relationship/R> <target>`. That
 * forward triple is not part of the projection's vocabulary — the projection states an edge from
 * the relationship to its endpoints — so `validate.ts` derives it for the data graph, exactly as it
 * carries the hierarchy there, and this module states the shape that reads it. Only the OUTGOING
 * direction is expressible this way: counting edges that POINT AT an entity needs `sh:inversePath`
 * and a different projection, which S6 excludes.
 *
 * ## Why nothing here declares an OWL axiom
 *
 * S5 forbids it: `dependsOn` is not transitive in this domain, and an axiom is a claim about every
 * future graph rather than about the rows being validated. The only hierarchy stated is the one the
 * Stack's `subtypes` already declares — reproduced, never extended.
 */
import { DataFactory, Writer } from "n3";
import type { BlankNode, NamedNode, Quad } from "n3";

import type { Ontology, RelationshipConstraint } from "../ontology.js";
import type { RelationshipRequirement } from "../ontology-requirements.js";
import {
  EX_FROM,
  EX_TO,
  KG_NAMESPACE,
  RELATIONSHIP_TYPE_IRI_PREFIX,
  entityTypeIri,
  relationshipTypeIri,
} from "./projection.js";

const { blankNode, literal, namedNode, quad } = DataFactory;

/** The SHACL namespace: `https://www.w3.org/ns/shacl#` as `http://www.w3.org/ns/shacl#`. */
export const SHACL_NS = "http://www.w3.org/ns/shacl#";

/** The RDFS namespace, whose one predicate the subtype hierarchy needs. */
export const RDFS_NS = "http://www.w3.org/2000/01/rdf-schema#";

/** `rdf:first` and `rdf:rest`, the two predicates an RDF list is built from. */
const RDF_FIRST = "http://www.w3.org/1999/02/22-rdf-syntax-ns#first";
const RDF_REST = "http://www.w3.org/1999/02/22-rdf-syntax-ns#rest";
const RDF_NIL = "http://www.w3.org/1999/02/22-rdf-syntax-ns#nil";
const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";

/** IRI prefix of the shape for one relationship type; the suffix is the type's encoding. */
export const RELATIONSHIP_SHAPE_IRI_PREFIX = "https://llmwiki.dev/kg/shape/relationship/";

/** IRI prefix of the shape one cardinality requirement generates; the suffix names both types. */
export const REQUIREMENT_SHAPE_IRI_PREFIX = "https://llmwiki.dev/kg/shape/requirement/";

/**
 * The prefixes the pinned Turtle and any other serialisation of these shapes uses.
 *
 * Exported so the test that pins the text and the generator cannot spell a prefix differently:
 * `etype:` for entity type classes, `rtype:` for relationship type classes, `shape:` for the
 * shapes themselves, and `ex:` for the property vocabulary the projection already fixed.
 */
export const SHAPES_TURTLE_PREFIXES: Readonly<Record<string, string>> = {
  ex: KG_NAMESPACE,
  sh: SHACL_NS,
  rdfs: RDFS_NS,
  rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
  etype: "https://llmwiki.dev/kg/type/entity/",
  rtype: RELATIONSHIP_TYPE_IRI_PREFIX,
  shape: RELATIONSHIP_SHAPE_IRI_PREFIX,
};

/** What one ontology generates: the shapes graph, and the relationship types it shaped. */
export interface GeneratedShapes {
  /** The shapes-graph quads: the NodeShapes first, then the `rdfs:subClassOf` hierarchy. */
  readonly quads: readonly Quad[];
  /** The relationship types that received a NodeShape, ordered by type. */
  readonly constrainedTypes: readonly string[];
}

/**
 * The IRI naming the NodeShape for one relationship type.
 *
 * @param type - The relationship type as stored, e.g. `REQUIRES`.
 * @returns Its shape's IRI; percent-encoding so a type carrying a space still lands inside it.
 */
export function relationshipShapeIri(type: string): NamedNode {
  return namedNode(`${RELATIONSHIP_SHAPE_IRI_PREFIX}${encodeURIComponent(type)}`);
}

/**
 * The IRI naming the NodeShape one requirement generates.
 *
 * Both declared types travel in the IRI because both are what the finding must name: the entity
 * type the requirement binds and the relationship type it counts. A reader of the shapes graph can
 * then tell which declaration produced a result without opening this module, and the adapter
 * resolves a result to its requirement by the same IRI rather than by re-deriving a subtype walk.
 *
 * @param entityType - The entity type the requirement binds, as stored, e.g. `USE_CASE`.
 * @param relationshipType - The relationship type it counts, as stored, e.g. `REQUIRES`.
 * @returns The shape's IRI; percent-encoding so a type carrying a space still lands inside it.
 */
export function requirementShapeIri(entityType: string, relationshipType: string): NamedNode {
  return namedNode(
    `${REQUIREMENT_SHAPE_IRI_PREFIX}${encodeURIComponent(entityType)}/` +
      encodeURIComponent(relationshipType),
  );
}

/**
 * The IRI naming the property shape one requirement generates, which is where its count lives.
 *
 * Exported because the adapter attributes a min-count or max-count result by the SHAPE the engine
 * reports, and the engine reports the property shape that carried the constraint — not the node
 * shape that targets the class. One helper, so the writer and the reader cannot disagree about how
 * that IRI is spelled.
 *
 * @param entityType - The entity type the requirement binds, as stored.
 * @param relationshipType - The relationship type it counts, as stored.
 * @returns The property shape's IRI, `<requirement shape>/count`.
 */
export function requirementCountShapeIri(
  entityType: string,
  relationshipType: string,
): NamedNode {
  return namedNode(`${requirementShapeIri(entityType, relationshipType).value}/count`);
}

/** Mints one blank node per call, from a counter the caller owns so two runs label identically. */
type LabelFactory = () => BlankNode;

/**
 * One property shape's `sh:or` list: one `sh:class` branch per allowed entity type.
 *
 * The branch nodes are blank on purpose — they are anonymous node shapes with a single constraint,
 * never referred to again, and naming them would add IRI noise to a document a human reads. Their
 * LABELS come from the caller's counter rather than from `DataFactory`'s process-wide one, so the
 * same declaration always serialises to the same text: a pin built on a shared counter would change
 * with the order tests happen to run in.
 *
 * @param owner - The node shape stating the `sh:or`.
 * @param allowed - The declared domain or range, per the ontology.
 * @param label - Mints the list cells and their branch shapes.
 * @returns The `sh:or` triple and the list cells, in declared order.
 */
function orQuads(owner: NamedNode, allowed: readonly string[], label: LabelFactory): readonly Quad[] {
  const members = allowed.map(() => label());
  const cells = allowed.map(() => label());
  const quads: Quad[] = [quad(owner, namedNode(`${SHACL_NS}or`), cells[0] ?? namedNode(RDF_NIL))];
  for (const [index, cell] of cells.entries()) {
    const member = members[index];
    if (member === undefined) continue;
    quads.push(quad(cell, namedNode(RDF_FIRST), member));
    quads.push(quad(member, namedNode(`${SHACL_NS}class`), entityTypeIri(allowed[index] ?? "")));
    const next = cells[index + 1] ?? namedNode(RDF_NIL);
    quads.push(quad(cell, namedNode(RDF_REST), next));
  }
  return quads;
}

/**
 * The property shape for ONE endpoint of a relationship: its path, its node kind, its classes.
 *
 * @param shape - The relationship type's NodeShape IRI.
 * @param side - Which endpoint, `from` or `to`; also the second-to-last IRI segment.
 * @param path - The projection's predicate for that endpoint.
 * @param allowed - The declared domain or range; empty states no class constraint.
 * @returns Two quads, plus the `sh:or` list when the side declares anything.
 */
function endpointQuads(
  shape: NamedNode,
  side: string,
  path: string,
  allowed: readonly string[],
  label: LabelFactory,
): readonly Quad[] {
  const propertyShape = namedNode(`${shape.value}/${side}`);
  const quads: Quad[] = [
    quad(propertyShape, namedNode(`${SHACL_NS}path`), namedNode(path)),
    quad(propertyShape, namedNode(`${SHACL_NS}nodeKind`), namedNode(`${SHACL_NS}IRI`)),
  ];
  if (allowed.length === 0) return quads;
  const allowedShape = namedNode(`${shape.value}/${side}/allowed`);
  quads.push(quad(propertyShape, namedNode(`${SHACL_NS}node`), allowedShape));
  quads.push(...orQuads(allowedShape, allowed, label));
  return quads;
}

/**
 * The NodeShape for one declared constraint, plus both of its endpoint property shapes.
 *
 * A side whose list is empty declares nothing, so it states no `sh:or` — `endpointOutside` in A9
 * reads an empty list as "any declared type", and a shape claiming otherwise would report rows the
 * declaration admits.
 *
 * @param constraint - One `relationships` entry of the declaration.
 * @returns The shape quads, in a fixed order so two runs produce the same document.
 */
function constraintQuads(
  constraint: RelationshipConstraint,
  label: LabelFactory,
): readonly Quad[] {
  const shape = relationshipShapeIri(constraint.type);
  const from = namedNode(`${shape.value}/from`);
  const to = namedNode(`${shape.value}/to`);
  return [
    quad(shape, namedNode(RDF_TYPE), namedNode(`${SHACL_NS}NodeShape`)),
    quad(shape, namedNode(`${SHACL_NS}targetClass`), relationshipTypeIri(constraint.type)),
    quad(shape, namedNode(`${SHACL_NS}property`), from),
    quad(shape, namedNode(`${SHACL_NS}property`), to),
    ...endpointQuads(shape, "from", EX_FROM, constraint.domains, label),
    ...endpointQuads(shape, "to", EX_TO, constraint.ranges, label),
  ];
}

/**
 * The NodeShape one cardinality requirement states: the entity type, its path, its counts.
 *
 * `sh:minCount` is always stated, because the declaration always states one (`zero` is legal and
 * requires nothing); `sh:maxCount` only when the declaration bounds the count, since an unstated
 * maximum is not a maximum of infinity a reader could act on.
 *
 * @param requirement - One `requirements` entry of the declaration.
 * @returns The shape quads, in a fixed order so two runs produce the same document.
 */
function requirementQuads(requirement: RelationshipRequirement): readonly Quad[] {
  const shape = requirementShapeIri(requirement.entityType, requirement.relationshipType);
  const count = requirementCountShapeIri(requirement.entityType, requirement.relationshipType);
  const quads: Quad[] = [
    quad(shape, namedNode(RDF_TYPE), namedNode(`${SHACL_NS}NodeShape`)),
    quad(shape, namedNode(`${SHACL_NS}targetClass`), entityTypeIri(requirement.entityType)),
    quad(shape, namedNode(`${SHACL_NS}property`), count),
    quad(count, namedNode(`${SHACL_NS}path`), relationshipTypeIri(requirement.relationshipType)),
    quad(count, namedNode(`${SHACL_NS}minCount`), literal(requirement.minCount)),
  ];
  if (requirement.maxCount !== undefined) {
    quads.push(quad(count, namedNode(`${SHACL_NS}maxCount`), literal(requirement.maxCount)));
  }
  return quads;
}

/**
 * The declared requirements as NodeShapes, ordered by entity type then relationship type.
 *
 * Sorted rather than left in declaration order for the reason the constraint shapes are: the shape
 * set is compared as text, and a declaration reordered by hand must not read as a rule change.
 *
 * @param ontology - The Stack's validated declaration.
 * @returns One shape's quads per requirement, in that order.
 */
function requirementShapeQuads(ontology: Ontology): readonly Quad[] {
  const ordered = [...ontology.requirements].sort((left, right) =>
    `${left.entityType}\u0000${left.relationshipType}` <
    `${right.entityType}\u0000${right.relationshipType}`
      ? -1
      : 1,
  );
  return ordered.flatMap((requirement) => [...requirementQuads(requirement)]);
}

/**
 * The declared subtype hierarchy as `rdfs:subClassOf` edges between entity type classes.
 *
 * Both graphs need these. The shapes graph states them because that is where the shape rules live
 * and a reader of the shapes must see the closure they rely on; the data graph needs them because
 * `sh:class` is evaluated against the DATA (`rdf-validate-shacl`'s `isInstanceOf`,
 * `src/dataset-utils.js`, walks `rdfs:subClassOf` in `context.$data`), which is measured in
 * `validate.ts`. One function states them once so the two graphs cannot disagree.
 *
 * @param ontology - The Stack's validated declaration.
 * @returns One triple per declared `subtypes` edge, in declaration order.
 */
export function subtypeQuads(ontology: Ontology): readonly Quad[] {
  return ontology.subtypes.map((edge) =>
    quad(entityTypeIri(edge.child), namedNode(`${RDFS_NS}subClassOf`), entityTypeIri(edge.parent)),
  );
}

/**
 * Generate the shapes graph for one Stack's declaration.
 *
 * Only relationship types that declare a domain or a range get a constraint shape, because a
 * constraint with both sides empty says nothing: A9 emits no finding for it, and a shape that
 * required anything of such a type would be a constraint the Stack never declared. A declared
 * requirement is a different statement and always gets its own shape, whether or not the type it
 * counts also carries a domain or a range. The subtype hierarchy is appended LAST, after both.
 *
 * @param ontology - The Stack's validated declaration.
 * @returns The shapes graph and the types it shaped, both ordered by type.
 */
export function buildShapes(ontology: Ontology): GeneratedShapes {
  const constrained = [...ontology.constraintsOf.values()]
    .filter((entry) => entry.domains.length > 0 || entry.ranges.length > 0)
    .sort((left, right) => (left.type < right.type ? -1 : 1));
  let counter = 0;
  const label: LabelFactory = () => blankNode(`or${String(++counter)}`);
  const quads: Quad[] = [];
  for (const constraint of constrained) quads.push(...constraintQuads(constraint, label));
  quads.push(...requirementShapeQuads(ontology));
  quads.push(...subtypeQuads(ontology));
  return { quads, constrainedTypes: constrained.map((entry) => entry.type) };
}

/**
 * Serialise a shapes graph as Turtle, so the rules can be read without reading the generator.
 *
 * @param quads - The shapes-graph quads.
 * @returns Turtle text with {@link SHAPES_TURTLE_PREFIXES} declared.
 * @throws {Error} When the writer answers no document, which it does only after an error.
 */
export function shapesTurtle(quads: readonly Quad[]): string {
  const writer = new Writer({ format: "Turtle", prefixes: SHAPES_TURTLE_PREFIXES });
  let text: string | undefined;
  writer.addQuads([...quads]);
  writer.end((error, result) => {
    if (error) throw error;
    text = result;
  });
  if (text === undefined) throw new Error("n3's writer produced no document");
  return text;
}
