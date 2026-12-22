/**
 * @file packages/llmwiki-kg/ts/src/mcp/supersede-document-reconcile.test.ts
 * @description S5 as EVIDENCE: `supersede_document` reconciles the superseded document's subjects
 * in the SAME transaction that marks the row — every entity and relationship whose only live
 * attribution is that document is retired with the act's `reason` and `actor`, a shared one keeps
 * living and only loses this document's attribution, nothing of another document is touched, and
 * the served-read filter is unchanged.
 *
 * ## Why the witnesses are the served read, the log and the support rows
 *
 * A retirement is a mark on a kept row, so a case that only counted rows would pass for a delete.
 * The served read (`readStackGraph`) observes a retired subject as ABSENT from what a caller is
 * given while its row is still there; the log carries the `reason` and `actor`, which by design
 * live nowhere else; `openSupportCount` answers whether this document's attribution rows were
 * CLOSED or erased, and whether the other document's stayed open.
 */
import { expect, it } from "vitest";

import { edge, node } from "../core/kg-events/shadow-emission-harness.js";
import {
  alphaBetaDocument,
  logOf,
  openSupportCount,
  retirementsOf,
  retirementsOfKind,
  seedDocument,
  servedGraph,
} from "../testing/supersession-effects.js";
import { withKgAxisFixture, type KgAxisFixture } from "../testing/kg-axis-suite.js";
import { payloadOf } from "../mcp-harness.js";
import { supersedeDocumentTool } from "./supersede-document.js";

const SUPERSEDED_BY = "source:replacement-v3";
const REASON = "the corrected source replaces this one";
const ACTOR = "ana@example.test";
/** One call through the exported tool handler, decoded as its JSON payload. */
async function supersede(
  fixture: KgAxisFixture,
  documentId: string,
  supersededBy: string = SUPERSEDED_BY,
): Promise<Record<string, unknown>> {
  const result = await supersedeDocumentTool(
    { stackId: fixture.stackId, documentId, supersededBy, reason: REASON, actor: ACTOR },
    { database: fixture.db },
  );
  return payloadOf(result) as Record<string, unknown>;
}

it("S5 — retires the edge only this document attributed, with the act's reason and actor", async () => {
  await withKgAxisFixture("supersede-reconcile-sole", async (fixture) => {
    const documentId = await seedDocument(fixture, alphaBetaDocument("sole"));
    const answer = await supersede(fixture, documentId);
    expect(answer["outcome"]).toBe("superseded");
    const retired = await retirementsOfKind(fixture, "EdgeRetired");
    expect(retired).toHaveLength(1);
    expect(retired[0]?.payload).toMatchObject({
      from: "alpha",
      to: "beta",
      type: "RELATES_TO",
      reason: REASON,
      actor: ACTOR,
    });
    expect(await servedGraph(fixture)).toEqual({ nodes: [], edges: [] });
    expect(await openSupportCount(fixture, documentId)).toBe(0);
    const rows = await fixture.client<{ retired_at: string | null; superseded_at: string | null }[]>`
      select retired_at::text as retired_at, superseded_at::text as superseded_at
      from ontology_relationships where stack_id = ${fixture.stackId}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.retired_at).not.toBeNull();
    expect(rows[0]?.superseded_at).toBeNull();
  });
});

it("S5 — keeps a shared edge served and closes only this document's attribution", async () => {
  await withKgAxisFixture("supersede-reconcile-shared", async (fixture) => {
    const mine = await seedDocument(fixture, alphaBetaDocument("mine"));
    const theirs = await seedDocument(fixture, alphaBetaDocument("theirs"));
    const theirSupport = await openSupportCount(fixture, theirs);
    await supersede(fixture, mine);
    expect(await retirementsOf(fixture)).toEqual([]);
    expect(await servedGraph(fixture)).toEqual({
      nodes: ["Alpha", "Beta"],
      edges: ["Alpha->Beta RELATES_TO"],
    });
    expect(await openSupportCount(fixture, mine)).toBe(0);
    expect(await openSupportCount(fixture, theirs)).toBe(theirSupport);
  });
});

it("S5 — counts the closed attribution as no support once the other document goes too", async () => {
  await withKgAxisFixture("supersede-reconcile-chain", async (fixture) => {
    const mine = await seedDocument(fixture, alphaBetaDocument("mine"));
    const theirs = await seedDocument(fixture, alphaBetaDocument("theirs"));
    await supersede(fixture, mine);
    await supersede(fixture, theirs);
    const retired = await retirementsOfKind(fixture, "EdgeRetired");
    expect(retired.map((row) => row.payload["from"])).toEqual(["alpha"]);
    expect(retired[0]?.payload["reason"]).toBe(REASON);
    expect(await servedGraph(fixture)).toEqual({ nodes: [], edges: [] });
  });
});

it("S5 — retires a sole-attribution node while a node another document states stays served", async () => {
  await withKgAxisFixture("supersede-reconcile-node", async (fixture) => {
    const mine = await seedDocument(fixture, { label: "mine", nodes: [node("Alpha"), node("Beta")] });
    const theirs = await seedDocument(fixture, { label: "theirs", nodes: [node("Beta")] });
    await supersede(fixture, mine);
    expect(await retirementsOf(fixture)).toEqual([
      {
        eventType: "NodeRetired",
        payload: { eventType: "NodeRetired", identityKey: "alpha", reason: REASON, actor: ACTOR },
      },
    ]);
    expect(await servedGraph(fixture)).toEqual({ nodes: ["Beta"], edges: [] });
    expect(await openSupportCount(fixture, mine)).toBe(0);
    expect(await openSupportCount(fixture, theirs)).toBe(1);
  });
});

it("S5 — leaves another document's graph and its open attributions untouched", async () => {
  await withKgAxisFixture("supersede-reconcile-sibling", async (fixture) => {
    const mine = await seedDocument(fixture, alphaBetaDocument("mine"));
    const theirs = await seedDocument(fixture, {
      label: "sibling",
      nodes: [node("Gamma"), node("Delta")],
      edges: [edge("Gamma", "Delta", "MENTIONS")],
    });
    const support = await openSupportCount(fixture, theirs);
    await supersede(fixture, mine);
    expect(await servedGraph(fixture)).toEqual({
      nodes: ["Delta", "Gamma"],
      edges: ["Gamma->Delta MENTIONS"],
    });
    expect(await openSupportCount(fixture, theirs)).toBe(support);
  });
});

it("S5 — refuses a second supersession already_superseded and appends no new event", async () => {
  await withKgAxisFixture("supersede-reconcile-second", async (fixture) => {
    const documentId = await seedDocument(fixture, alphaBetaDocument("sole"));
    await supersede(fixture, documentId);
    const events = (await logOf(fixture)).length;
    const second = await supersede(fixture, documentId);
    expect(second).toEqual({
      outcome: "refused",
      documentId,
      reason: "already_superseded",
      message: `Document '${documentId}' is already superseded`,
    });
    expect((await logOf(fixture)).length).toBe(events);
  });
});

it("S5 — stores supersededBy as an opaque string verbatim, on the row and on the event", async () => {
  await withKgAxisFixture("supersede-reconcile-opaque", async (fixture) => {
    const documentId = await seedDocument(fixture, alphaBetaDocument("sole"));
    const reference = "replacement: not-a-uuid / 42 ✓";
    const answer = await supersede(fixture, documentId, reference);
    expect(answer["supersededBy"]).toBe(reference);
    const [row] = await fixture.client<{ superseded_by: string | null }[]>`
      select superseded_by from stack_documents
      where stack_id = ${fixture.stackId} and id = ${documentId}::uuid`;
    expect(row?.superseded_by).toBe(reference);
    const marked = (await logOf(fixture)).filter((entry) => entry.eventType === "DocumentSuperseded");
    expect(marked[0]?.payload).toMatchObject({ supersededBy: reference });
  });
});

it("S5 — keeps the served-read filter on retired_at alone, with no superseded_at join", async () => {
  await withKgAxisFixture("supersede-reconcile-read-filter", async (fixture) => {
    const documentId = await seedDocument(fixture, alphaBetaDocument("sole"));
    await fixture.client`
      update stack_documents set superseded_at = now(), superseded_by = 'marked-outside-the-tool'
      where stack_id = ${fixture.stackId} and id = ${documentId}::uuid`;
    expect(await servedGraph(fixture)).toEqual({
      nodes: ["Alpha", "Beta"],
      edges: ["Alpha->Beta RELATES_TO"],
    });
  });
});
