/**
 * @file packages/llmwiki-kg/ts/src/testing/supersession-effects.ts
 * @description What the suites measuring a supersession's EFFECT read back: the graph the SERVED
 * read answers, the retirement events the append-only log holds, the whole log's length, and how
 * many attributions one document still holds open.
 *
 * ## Why these four witnesses and no fifth
 *
 * A supersession now reconciles the superseded document's subjects, so a case that only counted
 * rows would pass for a delete and a case that only read the log would pass for a retirement that
 * never reached the projection. The served read (`readStackGraph`, which splices the retirement
 * clause) answers what a caller is actually given; the log answers which kind of retirement was
 * stated and with which `reason` and `actor`, both log-only by design; the length of the whole log
 * answers "nothing was appended"; and the open-attribution count answers "this document's rows were
 * CLOSED, not erased, while the other document's stayed open".
 *
 * ## Why they live here rather than in each suite
 *
 * The MCP suite and the HTTP route suite measure the same act through two transports. Written
 * twice, the served-read fixture would be two places where "served" could drift from the one
 * predicate the read splices.
 */
import { createEventStore } from "@repo/foundation/graph-events";

import type { DocumentWrite } from "../core/kg-events/shadow-emission-harness.js";
import { edge, node, shadowDriver } from "../core/kg-events/shadow-emission-harness.js";
import { readStackGraph } from "../core/stack_graph.js";
import { freshDatabaseUrl } from "../schema-open-classification-harness.js";
import type { KgAxisFixture } from "./kg-axis-suite.js";

/** The one edge every Alpha/Beta fixture states, force included, so its claim identity is whole. */
const ALPHA_BETA_EDGE = edge("Alpha", "Beta", "RELATES_TO", {
  polarity: "positive",
  modality: "asserted",
});

/**
 * A document stating the two Alpha/Beta nodes and the edge between them, under its own label.
 *
 * @param label - The document's label inside the Stack, which names its storage path and body.
 * @returns The write to hand to {@link seedDocument}.
 */
export function alphaBetaDocument(label: string): DocumentWrite {
  return { label, nodes: [node("Alpha"), node("Beta")], edges: [ALPHA_BETA_EDGE] };
}

/**
 * Write one document through the shipped consolidation path and answer its row id.
 *
 * @param fixture - The Stack the document is written into.
 * @param write - The document's label and its assertions.
 * @returns The `stack_documents` row id.
 */
export async function seedDocument(
  fixture: KgAxisFixture,
  write: DocumentWrite,
): Promise<string> {
  const written = await shadowDriver(freshDatabaseUrl()).writeDocument(fixture.stackId, write);
  return written.documentId;
}

/** The graph the SERVED read answers, both lists sorted, so a case pins membership and not order. */
export interface ServedGraph {
  readonly nodes: readonly string[];
  readonly edges: readonly string[];
}

/** One retirement the log holds: its kind and its whole payload, as the store returns it. */
export interface RetirementEvent {
  readonly eventType: string;
  readonly payload: Record<string, unknown>;
}

/**
 * The graph a caller is SERVED for one fixture Stack: node labels and `from->to type` edges.
 *
 * @param fixture - The Stack to read through its own handle.
 * @returns Both lists, sorted.
 */
export async function servedGraph(fixture: KgAxisFixture): Promise<ServedGraph> {
  const answer = await fixture.db.transaction((tx) =>
    readStackGraph(tx, { stackId: fixture.stackId, minConfidence: 0, limit: 50 }),
  );
  if (!answer.ok) throw new Error(`readStackGraph refused: ${answer.error.body.detail}`);
  const labels = new Map(answer.value.nodes.map((row) => [row.id, row.label]));
  return {
    nodes: answer.value.nodes.map((row) => row.label).sort(),
    edges: answer.value.edges
      .map((row) => `${labels.get(row.source) ?? "?"}->${labels.get(row.target) ?? "?"} ${row.type}`)
      .sort(),
  };
}

/**
 * Every event one fixture Stack's log holds, in log order, read through the shared store.
 *
 * @param fixture - The Stack whose log is read.
 * @returns The stored events.
 */
export async function logOf(fixture: KgAxisFixture) {
  return await createEventStore(fixture.db).readFrom<Record<string, unknown>>(
    fixture.stackId,
    "kg",
    "0",
  );
}

/**
 * Every `EdgeRetired` and `NodeRetired` the Stack's log holds, in log order.
 *
 * @param fixture - The Stack whose log is read.
 * @returns The retirement events, with their payloads.
 */
export async function retirementsOf(fixture: KgAxisFixture): Promise<readonly RetirementEvent[]> {
  const entries = await logOf(fixture);
  return entries
    .filter((entry) => entry.eventType === "EdgeRetired" || entry.eventType === "NodeRetired")
    .map((entry) => ({
      eventType: entry.eventType,
      payload: entry.payload as Record<string, unknown>,
    }));
}

/**
 * Every retirement of ONE kind the Stack's log holds, in log order.
 *
 * @param fixture - The Stack whose log is read.
 * @param eventType - The retirement kind a case measures.
 * @returns The matching retirement events.
 */
export async function retirementsOfKind(
  fixture: KgAxisFixture,
  eventType: "EdgeRetired" | "NodeRetired",
): Promise<readonly RetirementEvent[]> {
  return (await retirementsOf(fixture)).filter((row) => row.eventType === eventType);
}

/**
 * How many OPEN attributions one document holds, at node and edge level together.
 *
 * @param fixture - The Stack the document belongs to.
 * @param documentId - The document whose open attribution rows are counted.
 * @returns The open rows across both support tables.
 */
export async function openSupportCount(
  fixture: KgAxisFixture,
  documentId: string,
): Promise<number> {
  const rows = await fixture.client<{ open: number }[]>`
    select (
      (select count(*) from relationship_source_documents support
        where support.stack_id = ${fixture.stackId}
          and support.document_id = ${documentId}::uuid and support.detached_at is null)
      + (select count(*) from entity_source_documents support
        where support.stack_id = ${fixture.stackId}
          and support.document_id = ${documentId}::uuid and support.detached_at is null)
    )::int as open`;
  return rows[0]?.open ?? -1;
}
