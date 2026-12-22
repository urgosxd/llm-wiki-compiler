/**
 * @file packages/llmwiki-kg/ts/src/core/document-reconciliation-probes.test.ts
 * @description S4 probes: a closed attribution of another document is not support, stack scoping,
 * blank actor refusal leaves stored state unchanged, force is part of the claim identity, and a
 * document with no open attributions is a no-op.
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import {
  NOTHING_SUPPORTED,
  edgeSubjectKey,
  reconcileDocumentAttributions,
} from "./document-reconciliation.js";
import type {
  ReconciliationAct,
  ReconciliationOutcome,
  SupportedSubjects,
} from "./document-reconciliation.js";
import {
  edge,
  inTransaction,
  node,
  shadowFixtureContext,
} from "./kg-events/shadow-emission-harness.js";
import type { DocumentWrite } from "./kg-events/shadow-emission-harness.js";
import { readStackGraph } from "./stack_graph.js";

/** This process's database, the fixture driver and the skip gate, in one place. */
const context = await shadowFixtureContext("The document-reconciliation probes need Postgres.");
const { url, driver } = context;

afterAll(async () => {
  await context.dropFixtures();
});

/** The act the probes state unless one names another. */
const ACT: ReconciliationAct = { reason: "probe act", actor: "probe-verifier" };

/** Document `a`: two nodes and the edge between them. */
const DOC_EDGE: DocumentWrite = {
  label: "a",
  nodes: [node("Alpha"), node("Beta")],
  edges: [edge("Alpha", "Beta", "RELATES_TO")],
};

/** Document `b`: the same claim under its own label, so it is a SECOND document row. */
const DOC_SHARING: DocumentWrite = {
  label: "b",
  nodes: [node("Alpha"), node("Beta")],
  edges: [edge("Alpha", "Beta", "RELATES_TO")],
};

/** Document `a` asserting a denied claim, so force is part of what a probe compares. */
const DOC_DENIED: DocumentWrite = {
  label: "a",
  nodes: [node("Alpha"), node("Beta")],
  edges: [edge("Alpha", "Beta", "RELATES_TO", { polarity: "negative", modality: "asserted" })],
};

/** What one probe act names; the ground defaults to {@link ACT}. */
interface ProbeAct {
  readonly stackId: string;
  readonly documentId: string;
  readonly supported: SupportedSubjects;
  readonly act?: ReconciliationAct;
}

/** What the served read answers, in the two sorted lists a probe compares. */
interface ServedGraph {
  readonly nodes: readonly string[];
  readonly edges: readonly string[];
}

/**
 * Run ONE reconciliation in its own transaction and answer what it did.
 *
 * @param input - The Stack, the document, what it still supports and the ground.
 * @returns The outcome the reconciler observed.
 */
function probe({ stackId, documentId, supported, act = ACT }: ProbeAct): Promise<ReconciliationOutcome> {
  return inTransaction(url, (tx) =>
    reconcileDocumentAttributions(tx, stackId, documentId, supported, act),
  );
}

/** One integer read off this process's database, in its own transaction. */
async function count(query: SQL): Promise<number> {
  const rows = await inTransaction(url, (tx) => tx.execute<{ n: number }>(query));
  return rows[0]?.n ?? -1;
}

/** How many events the Stack's whole log holds. */
function logSize(stackId: string): Promise<number> {
  return count(sql`
    select count(*)::int as n from public.graph_events where stack_id = ${stackId}
  `);
}

/** How many edge attributions this document still holds OPEN. */
function openEdgesOf(stackId: string, documentId: string): Promise<number> {
  return count(sql`
    select count(*)::int as n from relationship_source_documents
    where stack_id = ${stackId} and document_id = ${documentId} and detached_at is null
  `);
}

/** The graph the SERVED read answers, sorted so two runs are comparable. */
async function served(stackId: string): Promise<ServedGraph> {
  return inTransaction(url, async (tx) => {
    const answer = await readStackGraph(tx, { stackId, minConfidence: 0, limit: 50 });
    if (!answer.ok) throw new Error(`served read refused: ${answer.error.body.detail}`);
    const labelOf = new Map(answer.value.nodes.map((row) => [row.id, row.label]));
    const nameOf = (id: string): string => labelOf.get(id) ?? "?";
    return {
      nodes: answer.value.nodes.map((row) => row.label).sort(),
      edges: answer.value.edges.map(
        (row) => `${nameOf(row.source)}->${nameOf(row.target)} ${row.type}`,
      ),
    };
  });
}

describe("S4 — a CLOSED attribution of another document is not support", () => {
  it("retires the edge once the only remaining open attribution is this document's", async () => {
    const stackId = await driver.newStack();
    const a = await driver.writeDocument(stackId, DOC_EDGE);
    const b = await driver.writeDocument(stackId, DOC_SHARING);
    const first = await probe({ stackId, documentId: b.documentId, supported: NOTHING_SUPPORTED });

    expect(first.retiredEdges).toEqual([]);
    expect(first.retiredNodes).toEqual([]);
    expect(await served(stackId)).toEqual({
      nodes: ["Alpha", "Beta"],
      edges: ["Alpha->Beta RELATES_TO"],
    });

    const second = await probe({
      stackId,
      documentId: a.documentId,
      supported: NOTHING_SUPPORTED,
    });
    expect(second.retiredEdges).toEqual([
      { from: "alpha", to: "beta", type: "RELATES_TO", polarity: null, modality: null },
    ]);
    expect(second.retiredNodes).toEqual(["alpha", "beta"]);
    expect(await served(stackId)).toEqual({ nodes: [], edges: [] });
  });
});

describe("S4 — stack scoping", () => {
  it("leaves an identically named sibling stack untouched", async () => {
    const stackA = await driver.newStack();
    const stackB = await driver.newStack();
    const a = await driver.writeDocument(stackA, DOC_EDGE);
    const b = await driver.writeDocument(stackB, DOC_EDGE);

    await probe({ stackId: stackA, documentId: a.documentId, supported: NOTHING_SUPPORTED });

    expect(await served(stackA)).toEqual({ nodes: [], edges: [] });
    expect(await served(stackB)).toEqual({
      nodes: ["Alpha", "Beta"],
      edges: ["Alpha->Beta RELATES_TO"],
    });
    expect(await openEdgesOf(stackB, b.documentId)).toBe(1);
  });
});

describe("S4 — blank actor refused with stored state unchanged", () => {
  it("throws before any write and leaves events and attributions intact", async () => {
    const stackId = await driver.newStack();
    const a = await driver.writeDocument(stackId, DOC_EDGE);
    const before = await logSize(stackId);

    await expect(
      probe({
        stackId,
        documentId: a.documentId,
        supported: NOTHING_SUPPORTED,
        act: { reason: "r", actor: "  " },
      }),
    ).rejects.toThrow("document reconciliation requires an actor");

    expect(await logSize(stackId)).toBe(before);
    expect(await openEdgesOf(stackId, a.documentId)).toBe(1);
    expect(await served(stackId)).toEqual({
      nodes: ["Alpha", "Beta"],
      edges: ["Alpha->Beta RELATES_TO"],
    });
  });
});

/** The two nodes every force probe supports. */
const NODES: ReadonlySet<string> = new Set(["alpha", "beta"]);

/**
 * The claim key of `alpha RELATES_TO beta` at the force a probe names.
 *
 * @param polarity - The force's polarity half.
 * @returns The composite key the supported set must carry for that claim.
 */
function claimKey(polarity: string): string {
  return edgeSubjectKey({
    from: "alpha",
    to: "beta",
    type: "RELATES_TO",
    polarity,
    modality: "asserted",
  });
}

describe("S4 — force is part of the edge claim identity", () => {
  it("keeps the edge when the exact claim is supported", async () => {
    const stackId = await driver.newStack();
    const a = await driver.writeDocument(stackId, DOC_DENIED);

    const exact = await probe({
      stackId,
      documentId: a.documentId,
      supported: { nodes: NODES, edges: new Set([claimKey("negative")]) },
    });

    expect(exact.retiredEdges).toEqual([]);
    expect(await served(stackId)).toEqual({
      nodes: ["Alpha", "Beta"],
      edges: ["Alpha->Beta RELATES_TO"],
    });
  });

  it("retires a denied edge when only a positive claim is supported", async () => {
    const stackId = await driver.newStack();
    const a = await driver.writeDocument(stackId, DOC_DENIED);

    const mismatched = await probe({
      stackId,
      documentId: a.documentId,
      supported: { nodes: NODES, edges: new Set([claimKey("positive")]) },
    });

    expect(mismatched.retiredEdges).toEqual([
      { from: "alpha", to: "beta", type: "RELATES_TO", polarity: "negative", modality: "asserted" },
    ]);
    expect(await served(stackId)).toEqual({ nodes: ["Alpha", "Beta"], edges: [] });
  });
});

describe("S4 — a document with no open attributions is a no-op", () => {
  it("answers the empty outcome and appends no event", async () => {
    const stackId = await driver.newStack();
    const empty = await driver.writeDocument(stackId, { label: "empty" });
    const before = await logSize(stackId);

    const outcome = await probe({
      stackId,
      documentId: empty.documentId,
      supported: NOTHING_SUPPORTED,
    });

    expect(outcome).toEqual({
      retiredEdges: [],
      retiredNodes: [],
      detachedEdges: 0,
      detachedNodes: 0,
    });
    expect(await logSize(stackId)).toBe(before);
  });
});
