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
 * ## Why the report stays `sh:ValidationReport`
 *
 * Manager ruling (L5): the standard carrier is kept and nothing is rewritten into it. Everything
 * this module needs that the report does not carry — the finding's rule id, its class, its subject,
 * its engine and its assumption — goes BESIDE the report, in the findings this adapter derives from
 * it, and the raw report travels with them so a caller (the differential, an operator, a future
 * route) can read the engine's own answer.
 *
 * ## Why a result that cannot be attributed is counted rather than dropped
 *
 * A result names a focus node; the finding needs the relationship's declared type and its two
 * endpoints' entity types. A generated shape can only target a projected relationship, so every
 * result resolves — but if one ever did not, silently dropping it would hide a violation behind an
 * adapter detail. It is counted in {@link ShaclOutcome.unattributedResults} instead, so the count
 * is visible to whoever reads the outcome.
 *
 * ## Why every finding says `shacl` and `closed-world`
 *
 * S3 asks each finding to name the engine that produced it and the assumption it rests on. The
 * engine is this one, and the assumption is closed-world presence: a shape states what the graph
 * requires and reports what it did not find, which is evidence of absence — unlike an entailment,
 * which would have to admit that the missing value may simply be unknown to this graph.
 *
 * ## Why nothing calls this yet
 *
 * This unit builds the engine and wires it to nothing: `lintKgStack` and
 * `detectRelationshipConsistency` are untouched, so at this commit there is still exactly ONE
 * authoritative validator producing findings, and it is the TypeScript A9. The flip happens in the
 * commit that deletes that implementation (S2).
 */
import { Store } from "n3";
import type { Quad } from "n3";
import SHACLValidator from "rdf-validate-shacl";

import type { Database } from "../../db.js";
import { sortFindingsByMessage, type KgFinding } from "../lint/findings.js";
import { KG_RELATIONSHIP_DOMAIN_RANGE_RULE } from "../lint/relationship-consistency.js";
import { readStackDeclaration } from "../lint/type-consistency.js";
import type { Ontology, RelationshipConstraint } from "../ontology.js";
import {
  ENTITY_IRI_PREFIX,
  ENTITY_TYPE_IRI_PREFIX,
  EX_FROM,
  EX_TO,
  RDF_TYPE_IRI,
  RELATIONSHIP_IRI_PREFIX,
  RELATIONSHIP_TYPE_IRI_PREFIX,
  projectStack,
} from "./projection.js";
import { buildShapes, subtypeQuads } from "./shapes.js";

/** The report type the engine answers, taken from the engine so no second declaration can drift. */
export type ShaclReport = Awaited<ReturnType<SHACLValidator["validate"]>>;

/** One relationship reduced to the triple A9 reports: its type and its endpoints' types. */
interface EdgeTypes {
  /** The relationship type the row holds, as stored. */
  readonly type: string;
  /** The stored entity type of the `ex:from` endpoint. */
  readonly fromType: string;
  /** The stored entity type of the `ex:to` endpoint. */
  readonly toType: string;
}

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
  /** How many results named a focus node this projection cannot attribute to a triple. */
  readonly unattributedResults: number;
}

/** The two maps a focus node is resolved through: relationship type, and entity type. */
interface TypeIndex {
  readonly relationshipTypes: ReadonlyMap<string, string>;
  readonly entityTypes: ReadonlyMap<string, string>;
  readonly from: ReadonlyMap<string, string>;
  readonly to: ReadonlyMap<string, string>;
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
 * @returns The four lookups a result is resolved through.
 */
function indexTypes(quads: readonly Quad[]): TypeIndex {
  const relationshipTypes = new Map<string, string>();
  const entityTypes = new Map<string, string>();
  const from = new Map<string, string>();
  const to = new Map<string, string>();
  for (const { subject, predicate, object } of quads) {
    const subjectIri = subject.value;
    if (predicate.value === EX_FROM) from.set(subjectIri, object.value);
    else if (predicate.value === EX_TO) to.set(subjectIri, object.value);
    else if (predicate.value === RDF_TYPE_IRI) {
      const relationship = typeBehind(object.value, RELATIONSHIP_TYPE_IRI_PREFIX);
      if (relationship !== undefined && subjectIri.startsWith(RELATIONSHIP_IRI_PREFIX)) {
        relationshipTypes.set(subjectIri, relationship);
      }
      const entity = typeBehind(object.value, ENTITY_TYPE_IRI_PREFIX);
      if (entity !== undefined && subjectIri.startsWith(ENTITY_IRI_PREFIX)) {
        entityTypes.set(subjectIri, entity);
      }
    }
  }
  return { relationshipTypes, entityTypes, from, to };
}

/**
 * The triple one focus node states, or `undefined` when the projection does not state it.
 *
 * A focus node with no endpoint, or an endpoint whose entity row stated no type, is exactly the row
 * A9's SQL join would not have produced — so it is not judged here either, and the caller counts it.
 *
 * @param index - The lookups {@link indexTypes} built.
 * @param focus - The focus node's IRI.
 * @returns The relationship type and both endpoint types, or `undefined`.
 */
function edgeOf(index: TypeIndex, focus: string): EdgeTypes | undefined {
  const type = index.relationshipTypes.get(focus);
  const fromType = index.entityTypes.get(index.from.get(focus) ?? "");
  const toType = index.entityTypes.get(index.to.get(focus) ?? "");
  if (type === undefined || fromType === undefined || toType === undefined) return undefined;
  return { type, fromType, toType };
}

/**
 * The finding for one forbidden triple, in A9's exact words.
 *
 * The sentence is restated here because A9's builder is private to a module this unit may not
 * edit; `validate.test.ts` pins it as a literal and `differential.test.ts` compares it with A9's
 * own output, so a drift in either copy fails a test rather than a consumer.
 *
 * @param edge - The relationship type and the two endpoint types it joins.
 * @param constraint - The declaration the triple was judged against.
 * @returns A `warning` in the relationship class, subject the relationship type.
 */
function violationFinding(edge: EdgeTypes, constraint: RelationshipConstraint): KgFinding {
  return {
    rule: KG_RELATIONSHIP_DOMAIN_RANGE_RULE,
    severity: "warning",
    tier: "deterministic",
    class: "relationship",
    subject: edge.type,
    message:
      `relationship type "${edge.type}" connects ${edge.fromType} to ${edge.toType}, ` +
      `which the ontology does not permit: "${edge.type}" allows domains ` +
      `[${constraint.domains.join(", ")}] and ranges [${constraint.ranges.join(", ")}]`,
    engine: "shacl",
    assumption: "closed-world",
  };
}

/** The findings an engine report becomes, plus how many results could not be mapped. */
interface Grouped {
  readonly findings: readonly KgFinding[];
  readonly unattributedResults: number;
}

/**
 * Map one engine report back onto A9's unit of statement: the distinct forbidden triple.
 *
 * @param results - The engine's top-level `sh:ValidationResult`s.
 * @param ontology - The declaration the shapes were generated from.
 * @param index - The lookups resolving a focus node to its triple.
 * @returns The findings, unordered, and the number of results nothing could be resolved from.
 * @throws {Error} When a result resolves to a relationship type the declaration does not constrain
 *   — impossible for a generated shape set, and a defect worth failing on rather than skipping.
 */
function groupResults(
  results: ShaclReport["results"],
  ontology: Ontology | undefined,
  index: TypeIndex,
): Grouped {
  const grouped = new Map<string, EdgeTypes>();
  let unattributedResults = 0;
  for (const result of results) {
    const edge = edgeOf(index, result.focusNode?.value ?? "");
    if (edge === undefined) {
      unattributedResults += 1;
      continue;
    }
    grouped.set(`${edge.type}\u0000${edge.fromType}\u0000${edge.toType}`, edge);
  }
  const findings: KgFinding[] = [];
  for (const edge of grouped.values()) {
    const constraint = ontology?.constraintsOf.get(edge.type);
    if (constraint === undefined) {
      throw new Error(`the shapes engine reported "${edge.type}", which the declaration does not constrain`);
    }
    findings.push(violationFinding(edge, constraint));
  }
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
  const data = new Store([...input.quads, ...hierarchy]);
  const report = await new SHACLValidator(new Store([...generated.quads])).validate(data);
  const index = indexTypes(input.quads);
  const grouped = groupResults(report.results, input.ontology, index);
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
 * projection — so the engine judges the same population the TypeScript rule judges. Nothing calls
 * this from the lint yet: the flip belongs to the commit that deletes that rule (S2).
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
