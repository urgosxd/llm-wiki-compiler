/**
 * @file packages/llmwiki-kg/ts/src/core/rdf/validate.ts
 * @description The engine adapter: `rdf-validate-shacl` over the projection's quads and the
 * generated shapes, mapped back into the `KgFinding` the rest of the package already speaks.
 *
 * ## Why the mapping reproduces A9's grouping instead of the engine's results
 *
 * A shapes engine reports one result per focus node and property PATH: a relationship violating
 * both its domain and its range arrives as two results, and two rows joining the same pair arrive
 * as two more. A9 states a different fact — this relationship type connects these two kinds of
 * thing, and the declaration forbids it — so it emits ONE finding per `(type, from type, to type)`
 * triple, DISTINCT over the rows. The engine is right about the nodes and the rule is right about
 * the statement, so the results are resolved back to their triple and deduplicated there, and the
 * sentence is A9's sentence word for word: a consumer that filtered on the message yesterday must
 * not have to relearn it today.
 *
 * ## Why the subtype hierarchy is added to the DATA graph as well as the shapes graph
 *
 * MEASURED, not assumed. `sh:class` is defined over `rdf:type` plus `rdfs:subClassOf*`, and
 * `rdf-validate-shacl` evaluates that closure in the DATA graph: its class validator calls
 * `isInstanceOf(context.$data.node(valueNode), …)` (`src/validators.js`) and `isInstanceOf` walks
 * `rdfs:subClassOf` from `cls.in(...)` in the graph it was handed (`src/dataset-utils.js`). A shape
 * set carrying the hierarchy alone therefore reports a declared subtype as a violation — measured
 * on this package's own corpus as one `MinCount`-free `ex:from` result before the change and zero
 * after. So the shapes graph STATES the hierarchy, for the reader, and the same quads from the same
 * function are also validated with the data, for the engine. One source, two graphs.
 *
 * ## Why the outgoing edge is derived for the DATA graph, beside the hierarchy
 *
 * A declared requirement counts edges of one type leaving an entity
 * (`core/ontology-requirements.ts`), and the projection states no such triple: an edge is
 * `<relationship> ex:from <entity>; ex:to <entity>`, so an entity is the OBJECT of the two endpoint
 * predicates and carries nothing that leads to its own edges. The requirement shape therefore reads
 * `<entity> <type/relationship/R> <target>`, and this adapter states those triples in the data graph
 * for exactly the relationship types a requirement counts — derived from the same projection and
 * written nowhere, exactly as the hierarchy above is. Only the OUTGOING direction is derived:
 * counting edges that POINT AT an entity needs `sh:inversePath` and a different projection, which
 * S6 excludes, so nothing here states an inverse.
 *
 * ## Why a cardinality result is attributed by its SHAPE and never by the pair logic
 *
 * A `sh:minCount` result names the ENTITY as its focus node, and the pair logic resolves a focus
 * node to a relationship's type and its endpoints' types — an entity resolves to nothing, so the
 * result would be reported as `kg.relationship-unattributed-result`, a coverage diagnostic claiming
 * this projection does not hold a node it plainly holds. The reverse mistake is just as wrong:
 * A9's rule states that a pair is forbidden, which is not what a count says. So the constraint
 * COMPONENT decides the rule first — a min-count result becomes `kg.relationship-required-missing`,
 * a max-count result `kg.relationship-max-count-exceeded` — and every other result keeps the
 * attribution it had. The KIND is read from the component and never from the arithmetic: the engine
 * already stated which bound this focus node crossed, so comparing `observed` against `minCount`
 * would be a second answer to a question the report answered. The requirement is resolved through
 * the shape's own IRI, which names both declared types ({@link requirementCountShapeIri}), so no
 * subtype walk is re-derived here.
 *
 * ## Why the report stays `sh:ValidationReport`
 *
 * Manager ruling (L5): the standard carrier is kept and nothing is rewritten into it. Everything
 * this module needs that the report does not carry — the finding's rule id, its class, its subject,
 * its engine and its assumption — goes BESIDE the report, in the findings this adapter derives from
 * it, and the raw report travels with them so a caller (an operator, a future route) can read the
 * engine's own answer.
 *
 * ## Why a result that cannot be attributed is REPORTED rather than counted
 *
 * A result names a focus node; the finding needs the relationship's declared type and its two
 * endpoints' entity types. A generated shape can only target a projected relationship, so nearly
 * every result resolves — but "nearly" is not a reason to hide the rest. A relationship whose
 * endpoint belongs to another Stack is projected while that endpoint is not (the projection reads
 * this Stack's entities and no others), so the shape judges a node the adapter cannot resolve to a
 * pair, and silence there would be exactly the dropped-row failure S1 names. Each such focus node
 * therefore becomes a finding of its own rule, naming the node and stating why no pair can be
 * named (`core/rdf/rules.ts`). {@link ShaclOutcome.unattributedResults} still counts the raw
 * results, so the report's own arithmetic stays readable beside the findings.
 *
 * ## Why every finding says `deterministic` and `closed-world`
 *
 * S3 asks each finding to name the reasoning system that decided it and the assumption it rests
 * on. The system is the deterministic one — a declared constraint over stored rows — and the
 * assumption is closed-world presence: a shape states what the graph requires and reports what it
 * did not find, which is evidence of absence. That a shape rather than this package's code
 * expressed the constraint is not a difference in engine; the axis that separates this from an
 * entailment is `assumption`, which an OWL check would state as `open-world`.
 *
 * ## Why this is the ONLY domain-and-range validator
 *
 * `detectRelationshipConsistency` calls {@link validateRelationshipsWithShapes} and returns its
 * findings, and the pairwise TypeScript comparison it replaced was deleted in the same commit that
 * wired this call (S2). There is no flag, no legacy export and no second grouping: one engine reads
 * one projection and answers one list of findings.
 */
import { DataFactory, Store } from "n3";
import type { Quad } from "n3";
import SHACLValidator from "rdf-validate-shacl";

import type { Database } from "../../db.js";
import { sortFindingsByMessage, type KgFinding } from "../lint/findings.js";
import { readStackDeclaration } from "../lint/type-consistency.js";
import type { Ontology } from "../ontology.js";
import type { RelationshipRequirement } from "../ontology-requirements.js";
import {
  ENTITY_IRI_PREFIX,
  ENTITY_TYPE_IRI_PREFIX,
  EX_FROM,
  EX_NAME,
  EX_TO,
  RDF_TYPE_IRI,
  RELATIONSHIP_IRI_PREFIX,
  RELATIONSHIP_TYPE_IRI_PREFIX,
  relationshipTypeIri,
  projectStack,
} from "./projection.js";
import {
  maxCountExceededFinding,
  relationshipDomainRangeFinding,
  requiredRelationshipMissingFinding,
  unattributedResultFinding,
  type RelationshipPair,
} from "./rules.js";
import { buildShapes, requirementCountShapeIri, subtypeQuads } from "./shapes.js";

const { namedNode, quad } = DataFactory;

/** The report type the engine answers, taken from the engine so no second declaration can drift. */
export type ShaclReport = Awaited<ReturnType<SHACLValidator["validate"]>>;

/** What a caller hands the engine: the projection's quads and the Stack's declaration. */
export interface ValidationInput {
  /** The data graph, as `projectStack` states it. */
  readonly quads: readonly Quad[];
  /** The Stack's validated declaration; `undefined` leaves the graph unconstrained. */
  readonly ontology: Ontology | undefined;
}

/** What the engine's answer becomes: the findings, the raw report, and what could not be mapped. */
export interface ShaclOutcome {
  /** Whether the engine found no violation at all. */
  readonly conforms: boolean;
  /** The findings, grouped as A9 groups them and ordered as the report orders them. */
  readonly findings: readonly KgFinding[];
  /** The engine's own `sh:ValidationReport`, unrewritten. */
  readonly report: ShaclReport;
  /** The shapes graph the report was produced against, empty when nothing was declared. */
  readonly shapes: readonly Quad[];
  /**
   * How many engine results named a focus node this projection cannot attribute to a triple.
   *
   * The raw count, kept beside {@link ShaclOutcome.findings} rather than instead of them: each
   * distinct unattributable focus node is REPORTED as a finding of its own rule, and this says how
   * many engine results those findings account for — one relationship can fail both its endpoints.
   */
  readonly unattributedResults: number;
}

/** The lookups while they are being filled: the same ones, mutable rather than readonly. */
type TypeIndexDraft = { [K in keyof TypeIndex]: Map<string, string> };

/** What a result is resolved through: a node's kind and type, and an edge's two endpoints. */
interface TypeIndex {
  readonly relationshipTypes: ReadonlyMap<string, string>;
  readonly entityTypes: ReadonlyMap<string, string>;
  readonly from: ReadonlyMap<string, string>;
  readonly to: ReadonlyMap<string, string>;
  readonly entityNames: ReadonlyMap<string, string>;
}

/**
 * The declared type an IRI names, decoded back to the stored string.
 *
 * @param iri - A term's IRI.
 * @param prefix - The per-kind type prefix the IRI must start with.
 * @returns The stored type, or `undefined` when the IRI is not a type of that kind.
 */
function typeBehind(iri: string, prefix: string): string | undefined {
  return iri.startsWith(prefix) ? decodeURIComponent(iri.slice(prefix.length)) : undefined;
}

/**
 * Index the projection's quads so a focus node resolves to its type and its endpoints' types.
 *
 * One statement of the projection's vocabulary, read once: the shapes engine answers in IRIs and
 * the finding speaks in stored strings, so this is the only place the two are translated.
 *
 * @param quads - The projection's quads, before any hierarchy is added.
 * @returns The lookups a result is resolved through.
 */
function indexTypes(quads: readonly Quad[]): TypeIndex {
  const index: TypeIndexDraft = {
    relationshipTypes: new Map(),
    entityTypes: new Map(),
    from: new Map(),
    to: new Map(),
    entityNames: new Map(),
  };
  for (const { subject, predicate, object } of quads) {
    const subjectIri = subject.value;
    if (predicate.value === EX_FROM) index.from.set(subjectIri, object.value);
    else if (predicate.value === EX_TO) index.to.set(subjectIri, object.value);
    else if (predicate.value === EX_NAME) index.entityNames.set(subjectIri, object.value);
    else if (predicate.value === RDF_TYPE_IRI) indexTypeAssertion(index, subjectIri, object.value);
  }
  return index;
}

/**
 * Record one `rdf:type` assertion under the kind its object's prefix names.
 *
 * The subject's own prefix decides which lookup it belongs in as well, so a row typed with another
 * kind's IRI cannot be counted as this kind: a relationship typed `type/entity/X` is neither.
 *
 * @param index - The lookups being filled.
 * @param subjectIri - The typed node's IRI.
 * @param typeIri - The object of the `rdf:type` assertion.
 */
function indexTypeAssertion(index: TypeIndexDraft, subjectIri: string, typeIri: string): void {
  const relationship = typeBehind(typeIri, RELATIONSHIP_TYPE_IRI_PREFIX);
  if (relationship !== undefined && subjectIri.startsWith(RELATIONSHIP_IRI_PREFIX)) {
    index.relationshipTypes.set(subjectIri, relationship);
  }
  const entity = typeBehind(typeIri, ENTITY_TYPE_IRI_PREFIX);
  if (entity !== undefined && subjectIri.startsWith(ENTITY_IRI_PREFIX)) {
    index.entityTypes.set(subjectIri, entity);
  }
}

/**
 * The triple one focus node states, or `undefined` when the projection does not state it.
 *
 * A focus node with no endpoint, or an endpoint whose entity row states no type (a row belonging to
 * another Stack, whose entity the projection does not read), is a node this adapter cannot resolve
 * to a pair. It is not dropped: the caller reports it by name, and counts the raw results.
 *
 * @param index - The lookups {@link indexTypes} built.
 * @param focus - The focus node's IRI.
 * @returns The relationship type and both endpoint types, or `undefined`.
 */
function edgeOf(index: TypeIndex, focus: string): RelationshipPair | undefined {
  const type = index.relationshipTypes.get(focus);
  const fromType = index.entityTypes.get(index.from.get(focus) ?? "");
  const toType = index.entityTypes.get(index.to.get(focus) ?? "");
  if (type === undefined || fromType === undefined || toType === undefined) return undefined;
  return { type, fromType, toType };
}

/** The findings an engine report becomes, plus how many results could not be mapped. */
interface Grouped {
  readonly findings: readonly KgFinding[];
  readonly unattributedResults: number;
}

/** What a cardinality result is resolved through: the requirement, the entity, and its count. */
interface CardinalityIndex {
  /** Each declared requirement, keyed by the shape IRI generated from it. */
  readonly requirements: ReadonlyMap<string, RelationshipRequirement>;
  /** Every entity's stored name, by IRI. */
  readonly entityNames: ReadonlyMap<string, string>;
  /** Every entity's DISTINCT targets, by its own IRI and then by the edge's predicate IRI. */
  readonly counts: ReadonlyMap<string, ReadonlyMap<string, number>>;
}

/**
 * The OUTGOING edges some requirement counts, as forward triples for the data graph.
 *
 * Only the relationship types a `requirements` entry names are derived: a type no requirement
 * counts gains no triple, so the data graph states nothing the declaration did not ask for. Two
 * edges joining the same pair state one triple, which is the population a count reads — SHACL
 * counts the distinct VALUES at a path, and a duplicate edge is one target rather than two. A
 * SUPERSEDED edge counts like any other, because the projection reads it and no rule over stored
 * rows filters it: supersession means "no longer current", not "not there".
 *
 * @param ontology - The Stack's validated declaration.
 * @param index - The lookups resolving each projected edge to its endpoints.
 * @returns The derived quads, in the projection's row order.
 */
function outgoingEdgeQuads(ontology: Ontology, index: TypeIndex): readonly Quad[] {
  const counted = new Set(ontology.requirements.map((entry) => entry.relationshipType));
  const quads: Quad[] = [];
  for (const [node, type] of index.relationshipTypes) {
    const from = index.from.get(node);
    const to = index.to.get(node);
    if (!counted.has(type) || from === undefined || to === undefined) continue;
    quads.push(quad(namedNode(from), relationshipTypeIri(type), namedNode(to)));
  }
  return quads;
}

/**
 * Count each entity's distinct targets per predicate, from the derived edges.
 *
 * @param edges - The quads {@link outgoingEdgeQuads} derived.
 * @returns One count per entity and predicate; an entity with no edge is absent rather than zero,
 *   which is why the reader falls back to `0`.
 */
function outgoingCounts(edges: readonly Quad[]): ReadonlyMap<string, ReadonlyMap<string, number>> {
  const targets = new Map<string, Map<string, Set<string>>>();
  for (const { subject, predicate, object } of edges) {
    const byPredicate = targets.get(subject.value) ?? new Map<string, Set<string>>();
    const values = byPredicate.get(predicate.value) ?? new Set<string>();
    values.add(object.value);
    byPredicate.set(predicate.value, values);
    targets.set(subject.value, byPredicate);
  }
  const counts = new Map<string, Map<string, number>>();
  for (const [subject, byPredicate] of targets) {
    const row = new Map<string, number>();
    for (const [predicate, values] of byPredicate) row.set(predicate, values.size);
    counts.set(subject, row);
  }
  return counts;
}

/**
 * Everything a cardinality result is resolved through, built once per validation.
 *
 * @param ontology - The Stack's validated declaration; `undefined` declares nothing.
 * @param index - The lookups over the projection's own quads.
 * @param edges - The derived outgoing edges, whose counts a result reports.
 * @returns The requirement by shape, the entity names, and the outgoing counts.
 */
function cardinalityIndex(
  ontology: Ontology | undefined,
  index: TypeIndex,
  edges: readonly Quad[],
): CardinalityIndex {
  const requirements = new Map<string, RelationshipRequirement>();
  for (const requirement of ontology?.requirements ?? []) {
    const shape = requirementCountShapeIri(requirement.entityType, requirement.relationshipType);
    requirements.set(shape.value, requirement);
  }
  return { requirements, entityNames: index.entityNames, counts: outgoingCounts(edges) };
}

/**
 * Which count a result came from, which is what picks its rule.
 *
 * The COMPONENT and not the path: a pair result also names a path, so only the constraint component
 * separates a count from A9's verdict.
 *
 * @param result - One top-level `sh:ValidationResult`.
 * @returns `"minimum"`, `"maximum"`, or `undefined` for every other constraint's result.
 */
function countKind(result: ShaclReport["results"][number]): "maximum" | "minimum" | undefined {
  const component = result.sourceConstraintComponent?.value ?? "";
  if (component.endsWith("MinCountConstraintComponent")) return "minimum";
  if (component.endsWith("MaxCountConstraintComponent")) return "maximum";
  return undefined;
}

/**
 * The finding one cardinality result becomes, or the defect when it names no declared requirement.
 *
 * @param result - The engine's result; its focus node is the entity, its source shape the requirement.
 * @param kind - Which bound the engine says this node crossed, read from the component.
 * @param index - The lookups over the projection's own quads.
 * @param cardinality - What this validation resolves a requirement and a count through.
 * @returns One finding, subject the entity's stored name.
 * @throws {Error} When the shape is not one this declaration generates — impossible for a shape set
 *   built from the same declaration, and a defect worth failing on rather than skipping.
 * @throws {Error} When the engine reports a maximum for a requirement that declares none — a shape
 *   `buildShapes` never emits, so it is the same kind of defect as the shape above.
 */
function cardinalityFinding(
  result: ShaclReport["results"][number],
  kind: "maximum" | "minimum",
  index: TypeIndex,
  cardinality: CardinalityIndex,
): KgFinding {
  const focus = result.focusNode?.value ?? "";
  const shape = result.sourceShape?.value ?? "";
  const requirement = cardinality.requirements.get(shape);
  if (requirement === undefined) {
    throw new Error(
      `the shapes engine reported cardinality shape "${shape}", which this declaration does not generate`,
    );
  }
  const predicate = relationshipTypeIri(requirement.relationshipType).value;
  const violation = {
    entityName: cardinality.entityNames.get(focus) ?? focus,
    entityType: index.entityTypes.get(focus) ?? requirement.entityType,
    requirement,
    observed: cardinality.counts.get(focus)?.get(predicate) ?? 0,
  };
  if (kind === "minimum") return requiredRelationshipMissingFinding(violation);
  const maximum = requirement.maxCount;
  if (maximum === undefined) {
    throw new Error(
      `the shapes engine reported a maximum for requirement "${requirement.entityType}" -> ` +
        `"${requirement.relationshipType}", which declares no maxCount`,
    );
  }
  return maxCountExceededFinding(violation, maximum);
}

/**
 * Fold one cardinality result into the findings, keyed so a repeated result cannot double-report.
 *
 * The key is the entity AND the shape: one entity can fail two different requirements, and one
 * requirement can be reported once per engine result.
 *
 * @param result - The engine's result, already known to be a count.
 * @param kind - Which bound it reports, so the same result cannot pick a rule by arithmetic.
 * @param index - The lookups over the projection's own quads.
 * @param cardinality - What this validation resolves a requirement and a count through.
 * @param counted - The findings collected so far, by that key.
 */
function collectCardinality(
  result: ShaclReport["results"][number],
  kind: "maximum" | "minimum",
  index: TypeIndex,
  cardinality: CardinalityIndex,
  counted: Map<string, KgFinding>,
): void {
  const key = `${result.focusNode?.value ?? ""}\u0000${result.sourceShape?.value ?? ""}`;
  counted.set(key, cardinalityFinding(result, kind, index, cardinality));
}

/**
 * The finding for one resolved triple, refusing a type the declaration does not constrain.
 *
 * @param pair - The relationship type and the two endpoint types it joins.
 * @param ontology - The declaration the shapes were generated from.
 * @returns A `warning` in the relationship class, in A9's exact words.
 * @throws {Error} When the declaration does not constrain the type — impossible for a generated
 *   shape set, and a defect worth failing on rather than skipping.
 */
function pairFinding(pair: RelationshipPair, ontology: Ontology | undefined): KgFinding {
  const constraint = ontology?.constraintsOf.get(pair.type);
  if (constraint === undefined) {
    throw new Error(
      `the shapes engine reported "${pair.type}", which the declaration does not constrain`,
    );
  }
  return relationshipDomainRangeFinding(pair, constraint);
}

/**
 * Map one engine report back onto A9's unit of statement: the distinct forbidden triple.
 *
 * Two results on one node are one finding because the rule's subject is the pair, and two results
 * on one UNRESOLVABLE node are one finding because its subject is the node — a relationship failing
 * both endpoints is one statement about that relationship, never two.
 *
 * @param results - The engine's top-level `sh:ValidationResult`s.
 * @param ontology - The declaration the shapes were generated from.
 * @param index - The lookups resolving a focus node to its triple.
 * @returns The findings, ordered, and the number of results nothing could be resolved from.
 */
function groupResults(
  results: ShaclReport["results"],
  ontology: Ontology | undefined,
  index: TypeIndex,
  cardinality: CardinalityIndex,
): Grouped {
  const pairs = new Map<string, RelationshipPair>();
  const counted = new Map<string, KgFinding>();
  const unattributed = new Set<string | undefined>();
  let unattributedResults = 0;
  for (const result of results) {
    const focus = result.focusNode?.value;
    const kind = countKind(result);
    if (kind !== undefined) {
      collectCardinality(result, kind, index, cardinality, counted);
      continue;
    }
    const pair = edgeOf(index, focus ?? "");
    if (pair === undefined) {
      unattributedResults += 1;
      unattributed.add(focus);
      continue;
    }
    pairs.set(`${pair.type}\u0000${pair.fromType}\u0000${pair.toType}`, pair);
  }
  const findings: KgFinding[] = [];
  for (const pair of pairs.values()) findings.push(pairFinding(pair, ontology));
  for (const focus of unattributed) findings.push(unattributedResultFinding(focus));
  for (const finding of counted.values()) findings.push(finding);
  return { findings: sortFindingsByMessage(findings), unattributedResults };
}

/**
 * Validate a projection against the shapes generated from its Stack's declaration.
 *
 * Pure with respect to storage: the two graphs are built in memory, the engine is constructed per
 * call so no state survives between them, and nothing is written.
 *
 * @param input - The data graph and the declaration to shape it with.
 * @returns The findings, the raw report, the shapes used and the unmapped result count.
 */
export async function validateWithShapes(input: ValidationInput): Promise<ShaclOutcome> {
  const generated = input.ontology === undefined ? { quads: [], constrainedTypes: [] } : buildShapes(input.ontology);
  const hierarchy = input.ontology === undefined ? [] : subtypeQuads(input.ontology);
  const index = indexTypes(input.quads);
  const edges = input.ontology === undefined ? [] : outgoingEdgeQuads(input.ontology, index);
  const data = new Store([...input.quads, ...hierarchy, ...edges]);
  const report = await new SHACLValidator(new Store([...generated.quads])).validate(data);
  const cardinality = cardinalityIndex(input.ontology, index, edges);
  const grouped = groupResults(report.results, input.ontology, index, cardinality);
  return {
    conforms: report.conforms,
    findings: grouped.findings,
    report,
    shapes: generated.quads,
    unattributedResults: grouped.unattributedResults,
  };
}

/**
 * Validate one Stack's relationship rows with the shapes its own declaration generates.
 *
 * The read is the pair A9 reads — the declaration through the caller's handle, the rows through the
 * projection — so the engine judges the same population the SQL rule judged before it. This is the
 * ONLY domain-and-range validator: `detectRelationshipConsistency` calls it and returns its
 * findings, and the TypeScript comparison it replaced was deleted in the commit that wired it (S2).
 *
 * @param tx - Handle carrying the reads. Nothing is written through it.
 * @param stackId - The Stack whose rows are validated.
 * @returns The outcome, with no findings when the Stack declared no ontology.
 * @throws {OntologyError} When the stored declaration is present but malformed.
 */
export async function validateRelationshipsWithShapes(
  tx: Database,
  stackId: string,
): Promise<ShaclOutcome> {
  const ontology = await readStackDeclaration(tx, stackId);
  const projection = await projectStack(tx, stackId);
  return await validateWithShapes({ quads: projection.quads, ontology });
}
