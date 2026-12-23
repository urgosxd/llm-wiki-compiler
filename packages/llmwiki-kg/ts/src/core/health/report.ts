/**
 * @file packages/llmwiki-kg/ts/src/core/health/report.ts
 * @description The graph health report: every axis, in one fixed order, over one Stack.
 *
 * ## Why the axis list lives here and not in each caller
 *
 * A report whose axis order depends on the caller is a report two clients cannot compare,
 * and a caller that assembles its own list can silently omit an axis — which is the same
 * defect as an axis that never reports. So the order is declared once, in one statement of
 * intent, and both the mutation pin (S10) and the HTTP route run exactly this function.
 *
 * The order is the order the axes are argued in: attribution first (the structural zero, the
 * coverage ratio it works around, and the evidence-presence count beside them), then the refusal,
 * then endpoint integrity, then the two class-composition records, then the maintenance checks the
 * lint composes. It is fixed by this module, never by the order rows arrived in.
 *
 * The nine maintenance checks are APPENDED to that argument, never inserted into it: a consumer
 * that reads a record by its position keeps finding what it found before, and only gains records
 * at the end.
 *
 * They arrive from ONE call — `lintKgStack`, the KG lint's aggregate entry point — because S7 made
 * the lint the single detector of `A5`, `A6` and `A7` and S8 gave it the only producer of every
 * axis added since. This module neither detects nor measures any of the nine itself: it spreads the
 * records the lint composed, in the lint's own fixed order. A second detector beside it is how one
 * report starts stating two counts of one fact.
 *
 * `A7` is a REFUSAL rather than a count: duplicate identity is inexpressible under
 * `unique_identity_per_stack`. `A10` refuses only while the ontology declares no acyclic
 * relationship type, because nothing then selects which types a cycle could be judged over, and a
 * declared type measures it instead. Both sit beside `A2` as `no-verificado` records: a `0` from a
 * search that could not have found anything is a false zero, and this report carries none.
 *
 * ## Why the scope statement lives here too
 *
 * S6 requires a response to state its scope in words, and the words must be ONE constant: a
 * route that paraphrased them would be a second declaration of the same claim, free to drift.
 * So {@link HEALTH_SCOPE_STATEMENT} is exported once and {@link measureStackHealth} puts it in
 * the envelope itself, which leaves the handler nothing to assemble and nothing to get wrong.
 *
 * Read-only, deterministic, no model call (S2): the axes issue `select` statements and this
 * module issues none of its own.
 */
import type { HealthAxisRecord, HealthReport } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";
import { lintKgStack } from "../lint/lint-stack.js";
import { measureAttribution } from "./attribution.js";
import { measureClassComposition } from "./class-composition.js";
import { measureEndpointIntegrity } from "./endpoint-integrity.js";
import { measureStaleness } from "./staleness.js";

/**
 * Every axis of the graph health report, over one Stack, in the report's fixed order.
 *
 * Run sequentially rather than concurrently: the axes share one request transaction, and a
 * report is easier to reason about when each measurement finished before the next began than
 * when several statements were interleaved on one connection.
 *
 * @param tx - Transaction or handle carrying the reads. Nothing is written through it.
 * @param stackId - The Stack every axis measures. An unknown id measures empty populations
 *   and one refusal, which is a real answer about a Stack with no graph rather than an error.
 * @returns Sixteen records: `A1a`, `A1b`, `A1c`, `A2`, `A3`, `A4/entities`, `A4/relationships`,
 *   then the nine the lint composes — `A5` (orphan entity), `A6` (missing relation), `A7`
 *   (duplicate entity), `A8` (type undeclared, then unused), `A9` (relationship domain and range),
 *   `A10` (graph cycles), and `A11` (type composition for entities, then relationships) —
 *   appended so that no position a consumer already reads moves.
 */
export async function graphHealthAxes(
  tx: Database,
  stackId: string,
): Promise<readonly HealthAxisRecord[]> {
  const attribution = await measureAttribution(tx, stackId);
  const staleness = measureStaleness(tx, stackId);
  const endpoints = await measureEndpointIntegrity(tx, stackId);
  const composition = await measureClassComposition(tx, stackId);
  const lint = await lintKgStack(tx, stackId);
  return [...attribution, staleness, endpoints, ...composition, ...lint.axes];
}

/**
 * What the report measured, in words — the scope statement S6 requires of the response.
 *
 * It answers the four questions a reader of the figures would otherwise have to guess at,
 * and it is one exported constant so a route cannot render a paraphrase of it:
 *
 * 1. **One Stack, and only that Stack.** Every count is taken over this Stack's own rows.
 * 2. **Which graph — the WIDE one.** Both verdict classes are counted. The graph readers
 *    genuinely disagree about this default (`GET /aks/v1/export` defaults `accepted_only`
 *    to true at `routes/aks/query-params.ts:160`, while this router's sibling
 *    `GET /domain/kg/stacks/{stackId}/graph` declares the default at
 *    `routes/stack_graph.ts:136`, the `StackGraphQuery` member itself, and its value is
 *    false), so a report that left it unsaid would be unreadable against the wrong one of
 *    the two.
 * 3. **What could not be measured, and what could.** Staleness is `no-verificado`, and the
 *    clause says why in the same breath — naming the records that DO exist (`kg_evidence`; the
 *    document version's `source_hash` its `document_id` reaches; the `last_seen_at` an entity
 *    row carries; the classification stamps a relationship row carries) before what is still
 *    missing (nothing DERIVES the designation: a mark is written only when a caller states a
 *    supersession — a `DocumentSuperseded` event states a document row's and the command that
 *    appends it writes `superseded_at` and `superseded_by` on `stack_documents` in the same
 *    transaction, while a relationship row's `EdgeSuperseded` is written by the single projector
 *    `projectStack`, and `superseded_reason` stays unwritten on both because the why lives in the
 *    log — and this axis reads no designation at all) — so the refusal cannot be read as a clean
 *    zero, and cannot be read as an empty schema either. That distinction is the point of the
 *    clause: "nothing records X" is a claim about the world that earlier wordings of this
 *    sentence got wrong, while "the designation columns exist and the mark is written only when a
 *    caller states it" is a claim about the schema and the sources a reader can check.
 * 4. **What attribution coverage means.** Coverage of a SET of documents, never ownership
 *    by one document — and, for the evidence-presence direction, the rows with NO evidence
 *    row, which is presence of provenance, never ownership by one document either.
 *
 * Facts about the axes, not instructions to a caller: it promises no filter, offers no
 * option and states nothing the axes do not measure.
 */
export const HEALTH_SCOPE_STATEMENT =
  "These axes measure one Stack's graph and nothing outside it: every count is taken over " +
  "that Stack's own ontology entities and relationships. They measure the WIDE graph — " +
  "accepted and rejected rows are both counted, as GET /domain/kg/stacks/{stackId}/graph " +
  "defaults to and NOT as GET /aks/v1/export defaults to (accepted_only=true) — so every " +
  "figure here is the graph before any verdict filter, and the split between the two classes " +
  "is stated by the class-composition axes rather than applied by this report. One axis is " +
  "unmeasurable: staleness is no-verificado, because what fed an extraction IS recorded — " +
  "kg_evidence keeps the document and chunk each candidate came from, entity and relationship " +
  "alike (db/schema.sql:689-710), and its document_id reaches the document version's " +
  "stack_documents.source_hash (db/schema.sql:61) — while the designation that would say which " +
  "document row for a given storage_path is current is written only when a caller states it and " +
  "nothing derives it: the columns exist — " +
  "superseded_at, superseded_by, superseded_reason on stack_documents and on " +
  "ontology_relationships (db/schema.sql:773-778) — and superseded_at null means current; a " +
  "relationship row's supersession does have a writer, since an EdgeSuperseded event states " +
  "it and the single projector writes superseded_at and superseded_by on ontology_relationships, " +
  "and a document row's does too, since a DocumentSuperseded event states it and the command " +
  "that appends it writes superseded_at and superseded_by on stack_documents in the same " +
  "transaction from that event's instant, while superseded_reason is never written on either " +
  "table because the why lives in the log, and this axis reads no designation at all; a document " +
  "row is ADDRESSED by (stack_id, storage_path), and unique_hash_per_stack " +
  "(db/schema.sql:75) is the only uniqueness the schema carries — on the digest, not the address " +
  "— so storage_path is not unique, nothing forbids two never-superseded rows " +
  "being designated current at once, and the current-row indexes are partial and " +
  "non-unique (db/schema.sql:783-784), so a predicate saying this evidence was produced before " +
  "the document's current version cannot be written. No entity-side instant settles it either: " +
  "an entity row does carry last_seen_at (db/schema.sql:159), while a relationship row carries " +
  "neither last_seen_at nor updated_at (db/schema.sql:181-204) and its later stamps are the " +
  "classification pass's — jev_classified_at (db/schema.sql:417) and " +
  "classification_updated_at (db/schema.sql:420) — which record the verdict being re-judged, " +
  "not the edge being re-extracted. Attribution is " +
  "stated in three directions, none of them ownership: the structural zero counts rows that " +
  "have no document column at all, the coverage ratio counts rows whose endpoints are each " +
  "backed by a document SET, and the evidence-presence count counts the relationship rows no " +
  "kg_evidence row resolved to at all, so a zero there says every row is evidenced — presence " +
  "only, never ownership, because evidence is recorded per candidate and one row may be merged " +
  "from many candidates, so a row with evidence came from a set of documents and never from " +
  "exactly one owning document.";

/**
 * The whole report for one Stack: the scope statement and every axis, in their fixed order.
 *
 * This is the value the HTTP route returns, and it is built here rather than in the route so
 * the wire shape has exactly one producer — a handler that assembled its own envelope could
 * drift from the shared contract without any test noticing.
 *
 * @param tx - Transaction or handle carrying the reads. Nothing is written through it.
 * @param stackId - The Stack every axis measures, already resolved by the caller.
 * @returns The report envelope declared in `@repo/foundation/health-report`.
 */
export async function measureStackHealth(tx: Database, stackId: string): Promise<HealthReport> {
  return {
    scope: { statement: HEALTH_SCOPE_STATEMENT },
    axes: await graphHealthAxes(tx, stackId),
  };
}
