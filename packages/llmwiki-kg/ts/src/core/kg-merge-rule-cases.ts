/**
 * @file packages/llmwiki-kg/ts/src/core/kg-merge-rule-cases.ts
 * @description The KG's merge-rule table, written down as DATA: one case per rule the write path
 * applies today, plus the driver that observes a case through that write path.
 *
 * ## Why the rules are data and not test fixtures
 *
 * `document-consolidation.ts` decides its merges in SQL — `greatest(confidence)` inside the edge
 * upsert, a `case` on the stored and incoming verdict inside `ACCEPTED_WINS_SET`, the `+0.05` bump
 * in TypeScript, the "strictly longer description" test before the update. Those decisions are
 * today the only statement of the merge rules, and the feature that makes `graph_events` the source
 * of truth moves every one of them into a pure `apply(state, event)` projector. A rule that lives
 * only inside SQL cannot be moved: it has to be READ first, and reading it is only safe when the
 * reading is pinned against the behaviour that exists now.
 *
 * So this module states each rule as a case: which documents assert what, and which graph the write
 * path must leave behind. A case is a FULL projection — every node and every edge the case's Stack
 * holds at the end, on the columns the log is expected to rebuild (name/type/description/
 * confidence/verdict/reason/offending for a node; from/to/type/predicate/description/confidence/
 * verdict/reason/offending for an edge) — never a partial expectation, because "the projection the
 * log must reproduce" is a whole-graph claim.
 *
 * ## Why the table is SHARED with the projector's tests
 *
 * The next task writes the projector. Its tests must be measured against the same cases this table
 * pins today, or the two disagree silently: this file's cases would prove today's behaviour and the
 * projector's own hand-written cases would prove whatever its author expected. One table, two
 * observers — today's SQL write path here, `apply(state, event)` there — is what makes "the projector
 * implements the rules that were pinned" a measurable statement instead of a promise.
 *
 * That sharing is why this module touches NO database at import time: it holds only types, the table
 * and its builders, and the DB-backed driver is created explicitly by {@link mergeRuleDriver}. A pure
 * projector test imports the table and provisions nothing.
 *
 * ## Why a case can repeat a document label
 *
 * A step's `document` label is the document asserting it. Two steps carrying the SAME label are the
 * SAME document stating the edge again (the source and body are derived from the label, so
 * `registerDocumentRow` resolves both to one row), which is how the edge rules are observed without
 * the node rules moving underneath them: a replay of one document does not corroborate a node, so the
 * endpoints keep the confidence their single insert gave them. Two DIFFERENT labels are two
 * documents, and that is how the node rules — which count contributions — are observed.
 *
 * ## What this module does NOT do
 *
 * It asserts nothing on internal storage: every observed column is read back through a `select` on
 * the two projected tables, and every write goes through the shipped public functions
 * (`registerDocumentRow`, `consolidateEntityRows`, `consolidateRelationshipRowsDetailed`). No SQL
 * between the assertion and the graph is rewritten here, which is what makes a case a statement about
 * today's behaviour rather than about this file.
 */
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";

import { createDatabase } from "../db.js";
import type { Database } from "../db.js";
import { keyedGraphOfRows } from "./kg-events/canonical.js";
import type { KeyedGraph } from "./kg-events/canonical.js";
import { FixtureStacks } from "../routes/fixture-tenant.js";
import type { OntologyVerdict } from "../schema.js";
import { withClient } from "../testing/per-run-database.js";
import {
  consolidateEntityRows,
  consolidateRelationshipRowsDetailed,
  registerDocumentRow,
} from "./document-consolidation.js";
import type {
  ConsolidationEntity,
  ConsolidationRelationship,
  RelationCollision,
} from "./document-consolidation.js";
import type { OntologyClassification, RejectionReason } from "./ontology.js";

/** The rules this table pins. Each one gets a test that a change to that rule turns red. */
export type MergeRule = "R1" | "R2" | "R3" | "R4" | "R5" | "R6";

/** Which half of the graph a case is observed on, so a test file can select its own half. */
export type CaseSubject = "node" | "edge";

/** The three class columns a stored row carries, as one value: they move together or not at all. */
export interface StoredClass {
  readonly verdict: OntologyVerdict;
  readonly reason: RejectionReason | null;
  readonly offending: string | null;
}

/** One node a document asserts, with the class this document's ontology check gave it. */
export interface AssertedNode {
  readonly name: string;
  /** Absent means the mention carried no type of its own, which is the generic concept. */
  readonly type?: string;
  /** `null` is a NULL column; absent is the empty description a document that states none has. */
  readonly description?: string | null;
  readonly confidence?: number;
  readonly state?: StoredClass;
}

/** One edge a document asserts. `predicate` is the verb as written; `type` is the folded label. */
export interface AssertedEdge {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly predicate?: string;
  readonly description?: string;
  readonly confidence?: number;
  readonly state?: StoredClass;
}

/** One document's assertions: one contribution, written by one ingest. */
export interface AssertionStep {
  /** Document label. The SAME label is the SAME document, and re-states rather than corroborates. */
  readonly document: string;
  readonly nodes?: readonly AssertedNode[];
  readonly edges?: readonly AssertedEdge[];
}

/**
 * A stored node, on the columns the event log is expected to rebuild.
 *
 * A type alias rather than an interface because the row reader binds it as `execute`'s row type,
 * which an interface does not satisfy: only an object type gets the implicit index signature.
 */
export type NodeState = {
  readonly name: string;
  readonly type: string;
  readonly description: string | null;
  readonly confidence: number;
  readonly verdict: OntologyVerdict;
  readonly reason: RejectionReason | null;
  readonly offending: string | null;
};

/** A stored edge, on the columns the event log is expected to rebuild; a type for the reason above. */
export type EdgeState = {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly predicate: string;
  readonly description: string | null;
  readonly confidence: number;
  readonly verdict: OntologyVerdict;
  readonly reason: RejectionReason | null;
  readonly offending: string | null;
};

/** One assertion absorbed by another because both folded onto one stored edge. */
export type AbsorbedCollision = RelationCollision;

/** The graph a case's Stack holds: the whole of what a projection has to reproduce. */
export interface Projection {
  readonly nodes: readonly NodeState[];
  readonly edges: readonly EdgeState[];
  readonly collisions: readonly AbsorbedCollision[];
}

/**
 * One pinned case: the documents, and the projection the write path must leave behind.
 *
 * `edges` and `collisions` are optional so a node case states only what it is about. An absent list
 * means the EMPTY one — a case that expects an edge says so — which is not the same as "not
 * asserted": {@link expectedOf} fills it in.
 */
export interface MergeRuleCase {
  readonly rule: MergeRule;
  readonly title: string;
  readonly documents: readonly AssertionStep[];
  readonly nodes: readonly NodeState[];
  readonly edges?: readonly EdgeState[];
  readonly collisions?: readonly AbsorbedCollision[];
}

/** The class every accepted row carries: nothing was refused, so nothing is recorded. */
const ACCEPTED: StoredClass = { verdict: "accepted", reason: null, offending: null };

/** The type every unclassified mention carries, so a case states a type only when it matters. */
const CONCEPT = "concept";

/** The folded label most edge cases share; the predicate case states its own. */
const RELATES_TO = "RELATES_TO";

/** The one description every confidence case uses, so a description change cannot hide in it. */
const SAME = "the same words";

/** The value the write path's declared types cannot express; see {@link entityOf}. */
const NULL_DESCRIPTION = null as unknown as string;

/** The class a refused row carries: the reason and the type the ontology turned away. */
function refused(reason: RejectionReason, offending: string): StoredClass {
  return { verdict: "rejected", reason, offending };
}

/** One node assertion, with the column defaults a document that says nothing about it produces. */
function n(name: string, overrides: Partial<AssertedNode> = {}): AssertedNode {
  return { name, type: CONCEPT, state: ACCEPTED, ...overrides };
}

/** One edge assertion, with the same defaults; `predicate` defaults to the folded label. */
function e(from: string, to: string, type: string, overrides: Partial<AssertedEdge> = {}): AssertedEdge {
  return { from, to, type, predicate: type, state: ACCEPTED, ...overrides };
}

/** One document's assertions. */
function step(
  document: string,
  nodes: readonly AssertedNode[] = [],
  edges: readonly AssertedEdge[] = [],
): AssertionStep {
  return { document, nodes, edges };
}

/** A stored node a case expects. */
function nodeRow(
  name: string,
  type: string,
  description: string | null,
  confidence: number,
  state: StoredClass = ACCEPTED,
): NodeState {
  return { name, type, description, confidence, ...state };
}

/** A stored edge a case expects. */
function edgeRow(
  from: string,
  to: string,
  type: string,
  predicate: string,
  description: string | null,
  confidence: number,
  state: StoredClass = ACCEPTED,
): EdgeState {
  return { from, to, type, predicate, description, confidence, ...state };
}

/** A case about NODES: no edge is asserted, so the projection has no edge and no collision. */
function nodeCase(
  rule: MergeRule,
  title: string,
  documents: readonly AssertionStep[],
  nodes: readonly NodeState[],
): MergeRuleCase {
  return { rule, title, documents, nodes };
}

/** The two endpoints every edge case needs, asserted by the one document that states the edges. */
const ENDPOINTS: readonly AssertedNode[] = [n("Alpha"), n("Beta")];

/** The same two endpoints as rows: one insert each, so no contribution ever bumped them. */
const ENDPOINT_ROWS: readonly NodeState[] = [
  nodeRow("Alpha", CONCEPT, "", 0.7),
  nodeRow("Beta", CONCEPT, "", 0.7),
];

/** One assertion about the Alpha→Beta slot, which every edge case restates with a different rule. */
function relating(overrides: Partial<AssertedEdge> = {}): readonly AssertedEdge[] {
  return [e("Alpha", "Beta", RELATES_TO, overrides)];
}

/** A case about EDGES between the two shared endpoints, over the one shared document. */
function edgeCase(
  rule: MergeRule,
  title: string,
  documents: readonly AssertionStep[],
  edges: readonly EdgeState[],
  collisions: readonly AbsorbedCollision[] = [],
): MergeRuleCase {
  return { rule, title, documents, nodes: ENDPOINT_ROWS, edges, collisions };
}

/** The node half of the table: R3, R4 and R5's node side. */
const NODE_CASES: readonly MergeRuleCase[] = [
  nodeCase("R3", "a second document bumps the node confidence by 0.05", [
    step("first", [n("Alpha", { confidence: 0.7 })]),
    step("second", [n("Alpha")]),
  ], [nodeRow("Alpha", CONCEPT, "", 0.75)]),
  nodeCase("R3", "the same document contributing again bumps nothing", [
    step("first", [n("Alpha")]),
    step("first", [n("Alpha")]),
  ], [nodeRow("Alpha", CONCEPT, "", 0.7)]),
  nodeCase("R3", "the bump stops at 1.0", [
    step("first", [n("Alpha", { confidence: 0.99 })]),
    step("second", [n("Alpha")]),
  ], [nodeRow("Alpha", CONCEPT, "", 1)]),
  nodeCase("R4", "a strictly longer description replaces the stored one", [
    step("first", [n("Alpha", { description: "short" })]),
    step("second", [n("Alpha", { description: "a much longer description" })]),
  ], [nodeRow("Alpha", CONCEPT, "a much longer description", 0.75)]),
  nodeCase("R4", "an equal-length description loses to the stored one", [
    step("first", [n("Alpha", { description: "aaaaa" })]),
    step("second", [n("Alpha", { description: "bbbbb" })]),
  ], [nodeRow("Alpha", CONCEPT, "aaaaa", 0.75)]),
  nodeCase("R4", "an empty description never wins", [
    step("first", [n("Alpha", { description: "kept" })]),
    step("second", [n("Alpha", { description: "" })]),
  ], [nodeRow("Alpha", CONCEPT, "kept", 0.75)]),
  nodeCase("R4", "a stored NULL description reads as the empty string", [
    step("first", [n("Alpha", { description: null })]),
    step("second", [n("Alpha", { description: "" })]),
  ], [nodeRow("Alpha", CONCEPT, "", 0.75)]),
  nodeCase("R5", "a stored node acceptance survives a later refusal", [
    step("first", [n("Acme", { type: "COMPANY" })]),
    step("second", [n("Acme", { type: "ALIEN", state: refused("UNKNOWN_ENTITY_TYPE", "ALIEN") })]),
  ], [nodeRow("Acme", "COMPANY", "", 0.75)]),
  nodeCase("R5", "a stored node refusal is upgraded when a later ingest admits the identity", [
    step("first", [n("Acme", { type: "ALIEN", state: refused("UNKNOWN_ENTITY_TYPE", "ALIEN") })]),
    step("second", [n("Acme", { type: "COMPANY" })]),
  ], [nodeRow("Acme", "COMPANY", "", 0.75)]),
  nodeCase("R5", "two node refusals keep the FIRST refusal's reason and offending type", [
    step("first", [n("Acme", { type: "ALIEN_ONE", state: refused("UNKNOWN_ENTITY_TYPE", "ALIEN_ONE") })]),
    step("second", [n("Acme", { type: "ALIEN_TWO", state: refused("UNKNOWN_ENTITY_TYPE", "ALIEN_TWO") })]),
  ], [nodeRow("Acme", "ALIEN_ONE", "", 0.75, refused("UNKNOWN_ENTITY_TYPE", "ALIEN_ONE"))]),
];

/** The edge half of the table: R1, R2, R5's edge side and R6. */
const EDGE_CASES: readonly MergeRuleCase[] = [
  edgeCase("R1", "the edge confidence is the greater of the stored and the incoming one", [
    step("one", ENDPOINTS, relating({ confidence: 0.3, description: SAME })),
    step("one", ENDPOINTS, relating({ confidence: 0.9, description: SAME })),
    step("one", ENDPOINTS, relating({ confidence: 0.3, description: SAME })),
  ], [edgeRow("Alpha", "Beta", RELATES_TO, RELATES_TO, SAME, 0.9)]),
  edgeCase("R2", "the description is replaced only by a STRICTLY higher confidence", [
    step("one", ENDPOINTS, relating({ confidence: 0.7, description: "first words" })),
    step("one", ENDPOINTS, relating({ confidence: 0.5, description: "weaker words" })),
    step("one", ENDPOINTS, relating({ confidence: 0.9, description: "stronger words" })),
    step("one", ENDPOINTS, relating({ confidence: 0.9, description: "equal words" })),
  ], [edgeRow("Alpha", "Beta", RELATES_TO, RELATES_TO, "stronger words", 0.9)]),
  edgeCase("R5", "a stored edge acceptance survives a later refusal", [
    step("one", ENDPOINTS, relating()),
    step("one", ENDPOINTS, relating({ state: refused("SUBJECT_TYPE_NOT_IN_DOMAIN", "PERSON") })),
  ], [edgeRow("Alpha", "Beta", RELATES_TO, RELATES_TO, "", 0.7)]),
  edgeCase("R5", "a stored edge refusal is upgraded, its reason cleared, when a later ingest admits it", [
    step("one", ENDPOINTS, relating({ state: refused("OBJECT_TYPE_NOT_IN_RANGE", "COMPANY") })),
    step("one", ENDPOINTS, relating()),
  ], [edgeRow("Alpha", "Beta", RELATES_TO, RELATES_TO, "", 0.7)]),
  edgeCase("R5", "two edge refusals keep the FIRST refusal's reason and offending type", [
    step("one", ENDPOINTS, relating({ state: refused("SUBJECT_TYPE_NOT_IN_DOMAIN", "PERSON") })),
    step("one", ENDPOINTS, relating({ state: refused("OBJECT_TYPE_NOT_IN_RANGE", "COMPANY") })),
  ], [
    edgeRow("Alpha", "Beta", RELATES_TO, RELATES_TO, "", 0.7, refused("SUBJECT_TYPE_NOT_IN_DOMAIN", "PERSON")),
  ]),
  edgeCase("R6", "two predicates folding onto one slot keep the first, and report the absorbed one", [
    step("one", ENDPOINTS, [e("Alpha", "Beta", "DEJA_SIN_EFECTO", { predicate: "deja sin efecto" })]),
    step("one", ENDPOINTS, [e("Alpha", "Beta", "DEJA_SIN_EFECTO", { predicate: "deja_sin_efecto" })]),
  ], [edgeRow("Alpha", "Beta", "DEJA_SIN_EFECTO", "deja sin efecto", "", 0.7)], [
    {
      fromName: "Alpha",
      toName: "Beta",
      predicate: "deja_sin_efecto",
      type: "DEJA_SIN_EFECTO",
      storedPredicate: "deja sin efecto",
    },
  ]),
];

/** Every case of one half of the graph, in declaration order. */
export function casesFor(subject: CaseSubject): readonly MergeRuleCase[] {
  return subject === "node" ? NODE_CASES : EDGE_CASES;
}

/** What a case asserts of the graph it produced, in the shape the driver reports. */
export function expectedOf(ruleCase: MergeRuleCase): Projection {
  return {
    nodes: ruleCase.nodes,
    edges: ruleCase.edges ?? [],
    collisions: ruleCase.collisions ?? [],
  };
}

/**
 * The same expectation on B2's compared surface: identity-keyed, canonically ordered.
 *
 * A case states its nodes by NAME and its edges by endpoint NAME, because that is how a document
 * spells them; B2's compared surface is the identity the log can DERIVE — `identity_key` for a
 * node, `(from identity_key, to identity_key, type, polarity, modality)` for an edge — because `id`
 * is database-owned and cannot be rebuilt. This function is that translation, applied to the rows
 * the write path left behind, and it exists so the projector's tests read the SAME expectation this
 * file already pins instead of a second, hand-written one.
 *
 * The mapping and the canonical order live in `kg-events/canonical.ts`, which takes structurally
 * typed rows rather than importing {@link NodeState}/{@link EdgeState}: the direction of the
 * dependency then stays `cases → canon`, and the projector module never learns the table's shapes.
 * The `collisions` a case can state are deliberately absent here — an absorbed predicate is what
 * the write path REPORTS (S43), not a fact the projection holds; the projection keeps the surviving
 * predicate, which is the observable R6 pins.
 *
 * @param projection - What the live write path left, as {@link MergeRuleDriver.observeCase} reports it.
 * @returns The same graph on the columns and the key the log has to rebuild.
 */
export function normalizeObserved(projection: Projection): KeyedGraph {
  return keyedGraphOfRows(projection.nodes, projection.edges);
}

/**
 * A case's expectation on B2's surface.
 *
 * The projector's tests call this, so "the fold reproduces the case" and "the write path produced
 * the case" are two observations of ONE expectation: {@link expectedOf} is not restated anywhere.
 *
 * @param ruleCase - One pinned case.
 * @returns Its whole graph, identity-keyed and canonically ordered.
 */
export function expectedGraph(ruleCase: MergeRuleCase): KeyedGraph {
  return normalizeObserved(expectedOf(ruleCase));
}

/** The class columns one assertion carries, or none when the document accepted the identity. */
function classOf(asserted: { readonly state?: StoredClass }): OntologyClassification {
  const state = asserted.state ?? ACCEPTED;
  if (state.reason === null) return { ontologyVerdict: state.verdict };
  // The offending type is OMITTED when there is none, never assigned `undefined`:
  // `OntologyClassification.ontologyOffendingType` is optional, and under `exactOptionalPropertyTypes`
  // an absent column is an absent key. A consumer reads it through `?? null` either way, which is
  // why the omission is behaviour-preserving rather than a widening of the type.
  return {
    ontologyVerdict: state.verdict,
    ontologyRejectionReason: state.reason,
    ...(state.offending === null ? {} : { ontologyOffendingType: state.offending }),
  };
}

/**
 * One asserted node as the write path's own input type.
 *
 * `description` is declared `string` there while `ontology_entities.description` is NULLABLE and
 * `insertEntity` binds whatever it is handed — `updateEntity` reads the column back through `?? ""`
 * precisely because a NULL arrives from other writers. The table therefore states `null` as data, and
 * {@link NULL_DESCRIPTION} is the single value that reaches that state through an otherwise typed
 * caller.
 */
function entityOf(asserted: AssertedNode): ConsolidationEntity {
  const description = asserted.description === null ? NULL_DESCRIPTION : (asserted.description ?? "");
  return {
    name: asserted.name,
    type: asserted.type ?? CONCEPT,
    description,
    confidence: asserted.confidence ?? 0.7,
    sourceChunkIndices: [],
    ...classOf(asserted),
  };
}

/** One asserted edge as the write path's own input type; `predicate` is always stated. */
function relationshipOf(asserted: AssertedEdge): ConsolidationRelationship {
  return {
    fromEntityName: asserted.from,
    toEntityName: asserted.to,
    type: asserted.type,
    predicate: asserted.predicate ?? asserted.type,
    description: asserted.description ?? "",
    confidence: asserted.confidence ?? 0.7,
    sourceChunkIndices: [],
    ...classOf(asserted),
  };
}

/** The driver a suite builds against its own database, so the table itself needs none. */
export interface MergeRuleDriver {
  /** Write a case's documents through the shipped write path, and read its graph back. */
  observeCase(ruleCase: MergeRuleCase): Promise<Projection>;
  /** Drop every fixture Stack this driver created. */
  dropFixtureStacks(): Promise<void>;
}

/** Runs `work` inside one transaction on the suite's database. */
function inTransaction<T>(url: string, work: (tx: Database) => Promise<T>): Promise<T> {
  return withClient(url, async (client) => createDatabase(client).transaction(work));
}

/** One Stack, so no two cases can read each other's rows. */
async function createFixtureStack(url: string): Promise<string> {
  const stackId = randomUUID();
  const name = `kg-merge-rule-${stackId.slice(0, 8)}`;
  const insert = sql`insert into stacks (id, name, domain) values (${stackId}, ${name}, ${name})`;
  await inTransaction(url, (tx) => tx.execute(insert));
  return stackId;
}

/**
 * Writes one document's assertions through the shipped write path, in one transaction.
 *
 * The document's `source` AND `body` are derived from its label, so two steps carrying one label
 * resolve to one `stack_documents` row: a re-statement of the same document, never corroboration.
 *
 * @param url - This process's suite database.
 * @param stackId - Stack the writes belong to.
 * @param ruleCase - The case, for a source identity no other case shares.
 * @param document - One step's assertions.
 * @param collisions - Collected in place, because the absorbed assertions are part of the graph.
 */
async function writeDocument(
  url: string,
  stackId: string,
  ruleCase: MergeRuleCase,
  document: AssertionStep,
  collisions: AbsorbedCollision[],
): Promise<void> {
  await inTransaction(url, async (tx) => {
    const documentId = await registerDocumentRow(tx, {
      stackId,
      source: `kg-merge-rules/${ruleCase.rule}/${ruleCase.title}/${document.document}.md`,
      body: `the body ${document.document} carries`,
      title: `${document.document}.md`,
    });
    const names = await consolidateEntityRows(
      tx,
      stackId,
      documentId,
      (document.nodes ?? []).map(entityOf),
    );
    const outcome = await consolidateRelationshipRowsDetailed(
      tx,
      stackId,
      (document.edges ?? []).map(relationshipOf),
      names,
    );
    collisions.push(...outcome.collisions);
  });
}

/** Every node of `stackId`, on the columns a projection has to reproduce. */
async function readNodes(tx: Database, stackId: string): Promise<NodeState[]> {
  return await tx.execute<NodeState>(sql`
    select name, type, description, confidence,
           ontology_verdict as verdict, ontology_rejection_reason as reason,
           ontology_offending_type as offending
    from ontology_entities
    where stack_id = ${stackId}
    order by name
  `);
}

/** Every edge of `stackId`, on the columns a projection has to reproduce. */
async function readEdges(tx: Database, stackId: string): Promise<EdgeState[]> {
  return await tx.execute<EdgeState>(sql`
    select source.name as "from", target.name as "to", edge.type, edge.predicate,
           edge.description, edge.confidence,
           edge.ontology_verdict as verdict, edge.ontology_rejection_reason as reason,
           edge.ontology_offending_type as offending
    from ontology_relationships edge
    join ontology_entities source on source.id = edge.from_entity_id
    join ontology_entities target on target.id = edge.to_entity_id
    where edge.stack_id = ${stackId}
    order by source.name, target.name, edge.type, edge.predicate
  `);
}

/** The whole graph of `stackId`, with the collisions its writes reported. */
async function readProjection(
  url: string,
  stackId: string,
  collisions: readonly AbsorbedCollision[],
): Promise<Projection> {
  return inTransaction(url, async (tx) => ({
    nodes: await readNodes(tx, stackId),
    edges: await readEdges(tx, stackId),
    collisions,
  }));
}

/**
 * The driver for one suite's database.
 *
 * A factory rather than module-level state so importing the TABLE costs nothing — a pure projector
 * test imports `casesFor` and provisions no database — and so each test file's fixtures live in its
 * own registry and are dropped by its own hook.
 *
 * @param url - This process's suite database.
 * @returns The observer and the cleanup hook.
 */
export function mergeRuleDriver(url: string): MergeRuleDriver {
  const stacks = new FixtureStacks();
  return {
    async observeCase(ruleCase) {
      const stackId = await createFixtureStack(url);
      stacks.add(stackId);
      const collisions: AbsorbedCollision[] = [];
      for (const document of ruleCase.documents) {
        await writeDocument(url, stackId, ruleCase, document, collisions);
      }
      return await readProjection(url, stackId, collisions);
    },
    async dropFixtureStacks() {
      await withClient(url, (client) => stacks.deleteAll(createDatabase(client)));
    },
  };
}
