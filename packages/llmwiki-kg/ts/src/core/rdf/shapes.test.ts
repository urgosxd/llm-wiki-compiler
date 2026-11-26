/**
 * @file packages/llmwiki-kg/ts/src/core/rdf/shapes.test.ts
 * @description S4's pin: the shapes are generated FROM the Stack's declaration, one shape per
 * declared constraint and nothing for a type nobody declared, plus the Turtle a human reads the
 * rules in.
 *
 * ## Why the pinned Turtle exists
 *
 * The generator is the only place the rules are stated, and reading a generator to learn what a
 * graph is validated against is a poor trade: a reviewer checking "does a range violation actually
 * get caught" has to simulate four nested builders in their head. The pinned serialisation is the
 * same quads in the notation SHACL is normally written in, so the rule set can be reviewed by
 * reading it — and a change to the generator that alters a rule has to alter this text too, which
 * is what makes the pin an assertion rather than a snapshot.
 *
 * ## Why the shapes are generated instead of parsed from a document
 *
 * S4 scopes shape emission per Stack: only what THAT Stack declares gets a shape. A fixed `.ttl`
 * cannot express that, and a document that constrained every type a deployment happens to use
 * would force free-form Stacks into an ontology they never adopted — the exact thing the human's
 * ruling forbids.
 */
import { describe, expect, it } from "vitest";
import type { Quad } from "n3";

import { validateOntology, type Ontology } from "../ontology.js";
import { CORPUS_ONTOLOGY, FREE_FORM_RELATIONSHIP_TYPE, FREE_FORM_TYPE } from "./differential-corpus.js";
import {
  ENTITY_TYPE_IRI_PREFIX,
  EX_FROM,
  EX_TO,
  KG_NAMESPACE,
  RELATIONSHIP_TYPE_IRI_PREFIX,
} from "./projection.js";
import {
  RDFS_NS,
  RELATIONSHIP_SHAPE_IRI_PREFIX,
  REQUIREMENT_SHAPE_IRI_PREFIX,
  SHACL_NS,
  SHAPES_TURTLE_PREFIXES,
  buildShapes,
  relationshipShapeIri,
  requirementShapeIri,
  shapesTurtle,
  subtypeQuads,
} from "./shapes.js";

/**
 * One sub-shape IRI spelled out in angle brackets.
 *
 * `shape:EMPLOYS/from` cannot be a prefixed name — Turtle's local part has no `/` — so n3 writes
 * the full IRI, and the pin has to state it the same way.
 *
 * @param suffix - The path below {@link RELATIONSHIP_SHAPE_IRI_PREFIX}, e.g. `EMPLOYS/from`.
 * @returns The IRI in Turtle's bracketed form.
 */
function shapeIri(suffix: string): string {
  return `<${RELATIONSHIP_SHAPE_IRI_PREFIX}${suffix}>`;
}

/** `rdf:type`, the predicate that classes a shape as a NodeShape. */
const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";

/** `sh:NodeShape`, the one shape kind this module emits. */
const NODE_SHAPE = `${SHACL_NS}NodeShape`;

/** The minimal ontology the Turtle pin is written from: one type, one endpoint, one subtype. */
const PINNED_ONTOLOGY = {
  entityTypes: ["COMPANY", "STARTUP"],
  relationshipTypes: ["EMPLOYS"],
  subtypes: [{ child: "STARTUP", parent: "COMPANY" }],
  relationships: [{ type: "EMPLOYS", domains: ["COMPANY"], ranges: [] }],
};

/** The shapes of {@link CORPUS_ONTOLOGY}: the corpus with declared, unconstrained and undeclared types. */
function corpusShapes(): ReturnType<typeof buildShapes> {
  return buildShapes(validateOntology(CORPUS_ONTOLOGY));
}

/**
 * Every object `subject` states for `predicate`, sorted: a shape's class list is a SET, not an order.
 *
 * Deliberately NOT the order-preserving query `projection.test.ts` uses: there the emission order of
 * `rdf:type` is the fact being pinned (the kind's own class before the declared type IRI), while a
 * generated shape states which classes are allowed, and the order the generator emitted them in is
 * an artefact of the loop rather than part of the rule.
 *
 * @param quads - The shapes graph.
 * @param subject - The subject IRI the objects are stated by.
 * @param predicate - The predicate IRI the objects are stated for.
 * @returns The object values, sorted.
 */
function statedObjects(
  quads: readonly Quad[],
  subject: string,
  predicate: string,
): readonly string[] {
  const stated: string[] = [];
  for (const quad of quads) {
    if (quad.subject.value === subject && quad.predicate.value === predicate) {
      stated.push(quad.object.value);
    }
  }
  return stated.sort();
}

/** Every subject under `prefix`, deduplicated and sorted. */
function subjectsUnder(quads: readonly Quad[], prefix: string): readonly string[] {
  const found = new Set<string>();
  for (const quad of quads) if (quad.subject.value.startsWith(prefix)) found.add(quad.subject.value);
  return [...found].sort();
}

/** The class the `sh:or` list of one endpoint shape allows, as a sorted list of IRIs. */
function allowedClasses(quads: readonly Quad[], propertyShape: string): readonly string[] {
  const nodeShape = statedObjects(quads, propertyShape, `${SHACL_NS}node`)[0];
  if (nodeShape === undefined) return [];
  const listHead = statedObjects(quads, nodeShape, `${SHACL_NS}or`)[0];
  if (listHead === undefined) return [];
  // A SHACL `sh:or` is an RDF list; each cell is `rdf:first` branch + `rdf:rest` next.
  const branches: string[] = [];
  let cell: string | undefined = listHead;
  while (cell !== undefined && cell !== "http://www.w3.org/1999/02/22-rdf-syntax-ns#nil") {
    branches.push(...statedObjects(quads, cell, `${SHACL_NS}class`));
    const branch = statedObjects(quads, cell, "http://www.w3.org/1999/02/22-rdf-syntax-ns#first")[0];
    if (branch !== undefined) branches.push(...statedObjects(quads, branch, `${SHACL_NS}class`));
    cell = statedObjects(quads, cell, "http://www.w3.org/1999/02/22-rdf-syntax-ns#rest")[0];
  }
  return branches.sort();
}

/**
 * The shapes the corpus' declaration must generate: one NodeShape, two endpoint shapes and one
 * `sh:or` shape for each of the three constrained relationship types, in type order.
 */
const SHAPED_SUBJECTS: readonly string[] = [
  `${RELATIONSHIP_SHAPE_IRI_PREFIX}APPROVES`,
  `${RELATIONSHIP_SHAPE_IRI_PREFIX}APPROVES/from`,
  `${RELATIONSHIP_SHAPE_IRI_PREFIX}APPROVES/from/allowed`,
  `${RELATIONSHIP_SHAPE_IRI_PREFIX}APPROVES/to`,
  `${RELATIONSHIP_SHAPE_IRI_PREFIX}APPROVES/to/allowed`,
  `${RELATIONSHIP_SHAPE_IRI_PREFIX}EMPLOYS`,
  `${RELATIONSHIP_SHAPE_IRI_PREFIX}EMPLOYS/from`,
  `${RELATIONSHIP_SHAPE_IRI_PREFIX}EMPLOYS/from/allowed`,
  `${RELATIONSHIP_SHAPE_IRI_PREFIX}EMPLOYS/to`,
  `${RELATIONSHIP_SHAPE_IRI_PREFIX}EMPLOYS/to/allowed`,
  `${RELATIONSHIP_SHAPE_IRI_PREFIX}REQUIRES`,
  `${RELATIONSHIP_SHAPE_IRI_PREFIX}REQUIRES/from`,
  `${RELATIONSHIP_SHAPE_IRI_PREFIX}REQUIRES/from/allowed`,
  `${RELATIONSHIP_SHAPE_IRI_PREFIX}REQUIRES/to`,
  `${RELATIONSHIP_SHAPE_IRI_PREFIX}REQUIRES/to/allowed`,
];

describe("S4 — one NodeShape per declared constraint", () => {
  it("shapes exactly the relationship types that declare a domain or a range", () => {
    const shapes = corpusShapes();

    // MENTIONS is declared and constrains nothing; TOUCHES is not declared at all. Neither is a
    // type the ontology says anything about, so neither may be shaped.
    expect(shapes.constrainedTypes).toEqual(["APPROVES", "EMPLOYS", "REQUIRES"]);
    expect(subjectsUnder(shapes.quads, RELATIONSHIP_SHAPE_IRI_PREFIX)).toEqual(
      SHAPED_SUBJECTS,
    );
  });
});

describe("S4 — a shape targets its own kind of class and both endpoints", () => {
  it("targets the relationship type's class, and requires an IRI at both endpoints", () => {
    const shapes = corpusShapes();
    const shape = relationshipShapeIri("REQUIRES").value;

    expect(statedObjects(shapes.quads, shape, RDF_TYPE)).toEqual([NODE_SHAPE]);
    // The per-kind helper: never the entity type IRI of the same spelling.
    expect(statedObjects(shapes.quads, shape, `${SHACL_NS}targetClass`)).toEqual([
      `${RELATIONSHIP_TYPE_IRI_PREFIX}REQUIRES`,
    ]);
    expect(statedObjects(shapes.quads, shape, `${SHACL_NS}property`)).toEqual([
      `${shape}/from`,
      `${shape}/to`,
    ]);
    for (const endpoint of [`${shape}/from`, `${shape}/to`]) {
      expect(statedObjects(shapes.quads, endpoint, `${SHACL_NS}nodeKind`)).toEqual([
        `${SHACL_NS}IRI`,
      ]);
    }
  });
});

describe("S4 — each declared side is an `sh:or` over the declared classes only", () => {
  it("states each declared side with exactly its own classes", () => {
    const quads = corpusShapes().quads;
    const expects = [
      ["REQUIRES", "from", EX_FROM, ["COMPANY"]],
      ["REQUIRES", "to", EX_TO, ["SYSTEM"]],
      ["APPROVES", "from", EX_FROM, ["PERSON"]],
      ["APPROVES", "to", EX_TO, ["CLAIM"]],
    ] as const;
    for (const [type, side, path, declared] of expects) {
      const propertyShape = `${relationshipShapeIri(type).value}/${side}`;
      expect(statedObjects(quads, propertyShape, `${SHACL_NS}path`)).toEqual([path]);
      expect(allowedClasses(quads, propertyShape)).toEqual(
        declared.map((name) => `${ENTITY_TYPE_IRI_PREFIX}${name}`).sort(),
      );
    }
  });
});

describe("S4 — a type nobody declared gets no shape", () => {
  it("states nothing at all about an undeclared entity or relationship type", () => {
    const shapes = corpusShapes();
    const mentioned = shapes.quads.map((quad) => `${quad.subject.value} ${quad.object.value}`);
    // GHOST is a stored entity type the declaration does not name; TOUCHES is a stored relationship
    // type it does not name. A shape for either would force a free-form Stack into an ontology.
    for (const absent of [FREE_FORM_TYPE, FREE_FORM_RELATIONSHIP_TYPE]) {
      expect(mentioned.some((line) => line.includes(`type/entity/${absent}`))).toBe(false);
      expect(mentioned.some((line) => line.includes(`type/relationship/${absent}`))).toBe(false);
    }
    // The declared-but-unused type is still DECLARED, so it is allowed somewhere: as a class, never
    // as a target. S4 keeps the difference between "declared and unused" and "never declared".
    expect(mentioned.some((line) => line.includes("type/entity/VENDOR"))).toBe(false);
  });
});

describe("S4 — a Stack whose ontology declares nothing gets no shapes at all", () => {
  it("emits no shape, no subtype edge and no Turtle for a declaration with no constraint", () => {
    // Declaring a TYPE is not declaring a constraint. This declaration names a formal type and a
    // free-form one, and states no domain and no range anywhere — the shape of a Stack that
    // adopted an ontology and never restricted a relationship. Nothing may be shaped for it, or
    // its free-form rows would be forced into an ontology nobody adopted (S4).
    const bare: Ontology = validateOntology({
      entityTypes: ["COMPANY", FREE_FORM_TYPE],
      relationshipTypes: ["EMPLOYS", FREE_FORM_RELATIONSHIP_TYPE],
    });
    const shapes = buildShapes(bare);

    expect(shapes.constrainedTypes).toEqual([]);
    expect(shapes.quads).toEqual([]);
    // Nothing a human could read either: the serialisation carries prefixes and no rule.
    expect(shapesTurtle(shapes.quads)).not.toMatch(/NodeShape|targetClass/);
    // And no hierarchy is invented for a Stack that declared none.
    expect(subtypeQuads(bare)).toEqual([]);
  });
});

describe("S4 — the subtype hierarchy is stated in the shapes graph", () => {
  it("emits one `rdfs:subClassOf` edge per declared subtype, between entity type IRIs", () => {
    const edges = subtypeQuads(validateOntology(CORPUS_ONTOLOGY));
    expect(edges.length).toBe(1);
    const edge = edges[0];
    if (edge === undefined) throw new Error("the corpus declares one subtype and stated none");
    expect(edge.subject.value).toBe(`${ENTITY_TYPE_IRI_PREFIX}STARTUP`);
    expect(edge.predicate.value).toBe(`${RDFS_NS}subClassOf`);
    expect(edge.object.value).toBe(`${ENTITY_TYPE_IRI_PREFIX}COMPANY`);
  });

  it("puts those edges in the shapes graph the shapes generator returns", () => {
    const shapes = corpusShapes();
    const stated = shapes.quads.filter((quad) => quad.predicate.value === `${RDFS_NS}subClassOf`);
    expect(stated.length).toBe(1);
  });
});

describe("S4 — the generated rules are readable without the generator", () => {
  it("serialises to the pinned Turtle for one representative stack", () => {
    const shapes = buildShapes(validateOntology(PINNED_ONTOLOGY));
    const turtle = shapesTurtle(shapes.quads);

    expect(turtle).toBe(
      `@prefix ex: <${KG_NAMESPACE}>.\n` +
        `@prefix sh: <${SHACL_NS}>.\n` +
        `@prefix rdfs: <${RDFS_NS}>.\n` +
        `@prefix rdf: <${RDF_TYPE.replace("#type", "#")}>.\n` +
        `@prefix etype: <${ENTITY_TYPE_IRI_PREFIX}>.\n` +
        `@prefix rtype: <${RELATIONSHIP_TYPE_IRI_PREFIX}>.\n` +
        `@prefix shape: <${RELATIONSHIP_SHAPE_IRI_PREFIX}>.\n` +
        `\n` +
        `shape:EMPLOYS a sh:NodeShape;\n` +
        `    sh:targetClass rtype:EMPLOYS;\n` +
        `    sh:property ${shapeIri("EMPLOYS/from")}, ${shapeIri("EMPLOYS/to")}.\n` +
        `${shapeIri("EMPLOYS/from")} sh:path ex:from;\n` +
        `    sh:nodeKind sh:IRI;\n` +
        `    sh:node ${shapeIri("EMPLOYS/from/allowed")}.\n` +
        `${shapeIri("EMPLOYS/from/allowed")} sh:or _:or2.\n` +
        `_:or2 rdf:first _:or1.\n` +
        `_:or1 sh:class etype:COMPANY.\n` +
        `_:or2 rdf:rest rdf:nil.\n` +
        `${shapeIri("EMPLOYS/to")} sh:path ex:to;\n` +
        `    sh:nodeKind sh:IRI.\n` +
        `etype:STARTUP rdfs:subClassOf etype:COMPANY.\n`,
    );
  });

  it("declares the prefixes the pinned text uses", () => {
    expect(SHAPES_TURTLE_PREFIXES["sh"]).toBe(SHACL_NS);
    expect(SHAPES_TURTLE_PREFIXES["ex"]).toBe(KG_NAMESPACE);
  });
});

/** The declaration the requirement pin is read from: one requirement beside one domain constraint. */
const REQUIREMENT_ONTOLOGY = {
  entityTypes: ["USE_CASE", "BUSINESS_RULE"],
  relationshipTypes: ["REQUIRES"],
  relationships: [{ type: "REQUIRES", domains: ["USE_CASE"], ranges: ["BUSINESS_RULE"] }],
  requirements: [{ entityType: "USE_CASE", relationshipType: "REQUIRES", minCount: 1 }],
};

describe("S1 — a declared requirement becomes a shape, beside the rules it shares a type with", () => {
  it("targets the entity type with a property shape carrying the path and the declared count", () => {
    const shapes = buildShapes(validateOntology(REQUIREMENT_ONTOLOGY));
    const shape = requirementShapeIri("USE_CASE", "REQUIRES").value;
    const count = `${shape}/count`;

    expect(statedObjects(shapes.quads, shape, `${SHACL_NS}targetClass`)).toEqual([
      `${ENTITY_TYPE_IRI_PREFIX}USE_CASE`,
    ]);
    expect(statedObjects(shapes.quads, shape, `${SHACL_NS}property`)).toEqual([count]);
    expect(statedObjects(shapes.quads, count, `${SHACL_NS}path`)).toEqual([
      `${RELATIONSHIP_TYPE_IRI_PREFIX}REQUIRES`,
    ]);
    expect(statedObjects(shapes.quads, count, `${SHACL_NS}minCount`)).toEqual(["1"]);
    // A maximum is stated only when the declaration states one, never as a default.
    expect(statedObjects(shapes.quads, count, `${SHACL_NS}maxCount`)).toEqual([]);
    // No invariant is lost: the constraint shape the same declaration generates is still emitted,
    // with both of its endpoint property shapes, and the requirement is a second NodeShape.
    const constraint = relationshipShapeIri("REQUIRES").value;
    expect(statedObjects(shapes.quads, constraint, `${SHACL_NS}property`)).toEqual([
      `${constraint}/from`,
      `${constraint}/to`,
    ]);
    expect(shapes.constrainedTypes).toEqual(["REQUIRES"]);
  });
});

describe("S1 — the requirement shape serialises beside the constraint it shares a type with", () => {
  it("pins the Turtle one requirement and one domain constraint produce", () => {
    const turtle = shapesTurtle(buildShapes(validateOntology(REQUIREMENT_ONTOLOGY)).quads);

    // The existing pin above stays exactly as it is; this one adds the requirement beside it, so a
    // reviewer can read both rules and see that one did not replace the other. The requirement's
    // shape names BOTH declared types in its IRI, which is how the adapter resolves a result back
    // to the declaration it came from.
    expect(turtle).toBe(
      `@prefix ex: <${KG_NAMESPACE}>.\n` +
        `@prefix sh: <${SHACL_NS}>.\n` +
        `@prefix rdfs: <${RDFS_NS}>.\n` +
        `@prefix rdf: <${RDF_TYPE.replace("#type", "#")}>.\n` +
        `@prefix etype: <${ENTITY_TYPE_IRI_PREFIX}>.\n` +
        `@prefix rtype: <${RELATIONSHIP_TYPE_IRI_PREFIX}>.\n` +
        `@prefix shape: <${RELATIONSHIP_SHAPE_IRI_PREFIX}>.\n` +
        `\n` +
        `shape:REQUIRES a sh:NodeShape;\n` +
        `    sh:targetClass rtype:REQUIRES;\n` +
        `    sh:property ${shapeIri("REQUIRES/from")}, ${shapeIri("REQUIRES/to")}.\n` +
        `${shapeIri("REQUIRES/from")} sh:path ex:from;\n` +
        `    sh:nodeKind sh:IRI;\n` +
        `    sh:node ${shapeIri("REQUIRES/from/allowed")}.\n` +
        `${shapeIri("REQUIRES/from/allowed")} sh:or _:or2.\n` +
        `_:or2 rdf:first _:or1.\n` +
        `_:or1 sh:class etype:USE_CASE.\n` +
        `_:or2 rdf:rest rdf:nil.\n` +
        `${shapeIri("REQUIRES/to")} sh:path ex:to;\n` +
        `    sh:nodeKind sh:IRI;\n` +
        `    sh:node ${shapeIri("REQUIRES/to/allowed")}.\n` +
        `${shapeIri("REQUIRES/to/allowed")} sh:or _:or4.\n` +
        `_:or4 rdf:first _:or3.\n` +
        `_:or3 sh:class etype:BUSINESS_RULE.\n` +
        `_:or4 rdf:rest rdf:nil.\n` +
        `<${REQUIREMENT_SHAPE_IRI_PREFIX}USE_CASE/REQUIRES> a sh:NodeShape;\n` +
        `    sh:targetClass etype:USE_CASE;\n` +
        `    sh:property <${REQUIREMENT_SHAPE_IRI_PREFIX}USE_CASE/REQUIRES/count>.\n` +
        `<${REQUIREMENT_SHAPE_IRI_PREFIX}USE_CASE/REQUIRES/count> sh:path rtype:REQUIRES;\n` +
        `    sh:minCount 1.\n`,
    );
  });
});
