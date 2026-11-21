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
 * then endpoint integrity, then the two class-composition records, then the three maintenance
 * checks. It is fixed by this module, never by the order rows arrived in.
 *
 * The three maintenance checks are APPENDED to that argument, never inserted into it: a consumer
 * that reads a record by its position keeps finding what it found before, and only gains records
 * at the end.
 *
 * The last of them, `A7`, is a REFUSAL rather than a count — duplicate identity is inexpressible
 * under `unique_identity_per_stack`, not merely absent from the data — so it sits beside `A2` as
 * the report's second `no-verificado`. That is the point of it: a `0` from a search that could
 * not have found anything is a false zero, and this report does not carry one.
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
import { measureAttribution } from "./attribution.js";
import { measureClassComposition } from "./class-composition.js";
import { measureDuplicateEntities } from "./duplicate-entity.js";
import { measureEndpointIntegrity } from "./endpoint-integrity.js";
import { measureMissingRelations } from "./missing-relation.js";
import { measureOrphanEntities } from "./orphan-entity.js";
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
 * @returns Ten records: `A1a`, `A1b`, `A1c`, `A2`, `A3`, `A4/entities`, `A4/relationships`,
 *   then the three maintenance checks `A5` (orphan entity), `A6` (missing relation) and `A7`
 *   (duplicate entity), appended so that no position a consumer already reads moves.
 */
export async function graphHealthAxes(
  tx: Database,
  stackId: string,
): Promise<readonly HealthAxisRecord[]> {
  const attribution = await measureAttribution(tx, stackId);
  const staleness = measureStaleness(tx, stackId);
  const endpoints = await measureEndpointIntegrity(tx, stackId);
  const composition = await measureClassComposition(tx, stackId);
  const orphans = await measureOrphanEntities(tx, stackId);
  const missingRelations = await measureMissingRelations(tx, stackId);
  const duplicates = measureDuplicateEntities(tx, stackId);
  return [
    ...attribution,
    staleness,
    endpoints,
    ...composition,
    orphans,
    missingRelations,
    duplicates,
  ];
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
 *    clause says why in the same breath — naming the record that DOES exist (`kg_evidence`)
 *    and the two values that do not (an extraction-time version hash, and a timestamp a
 *    re-extraction advances) — so the refusal cannot be read as a clean zero, and cannot be
 *    read as an empty schema either.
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
  "alike (db/schema.sql:588-609) — while no version hash of that input is, so there is no " +
  "hash taken at extraction time to compare the document's current source_hash or the chunk's " +
  "content_hash against, and no timestamp a re-extraction advances exists either, because a " +
  "re-extraction leaves extracted_at where the first extraction put it, so the graph cannot " +
  "even say when it last looked. Attribution is stated in three directions, none of them " +
  "ownership: the structural zero counts rows that have no document column at all, the " +
  "coverage ratio counts rows whose endpoints are each backed by a document SET, and the " +
  "evidence-presence count counts the relationship rows no kg_evidence row resolved to at " +
  "all, so a zero there says every row is evidenced — presence only, never ownership, " +
  "because evidence is recorded per candidate and one row may be merged from many " +
  "candidates, so a row with evidence came from a set of documents and never from exactly " +
  "one owning document.";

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
