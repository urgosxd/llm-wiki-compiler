/**
 * @file packages/llmwiki-kg/ts/src/mcp/supersede-document-t3-probes.test.ts
 * @description Independent verifier probes for T3 (S5, S7): supersede_document's in-transaction
 * reconciliation, rollback when the retirement append fails, payload pins, shared/chain/sole
 * retirement, preserved rows, and refusal byte-identity.
 *
 * ## Why the seeding helpers come from `testing/supersession-effects`
 *
 * The probe cases were written beside the T3 suite, so the Alpha/Beta fixture and the document write
 * are the SAME helpers both files import; a second copy would be a clone group the KG gate measures
 * as duplication. Every assertion below is the verifier's own.
 */
import { createHash } from "node:crypto";

import { expect, it } from "vitest";

import { edge, node } from "../core/kg-events/shadow-emission-harness.js";
import { payloadOf } from "../mcp-harness.js";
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
import { supersedeDocumentTool } from "./supersede-document.js";

const ANSWER_KEYS = ["documentId", "message", "outcome", "supersededAt", "supersededBy"];
const REFUSAL_KEYS = ["documentId", "message", "outcome", "reason"];

/** One call through the exported tool handler. */
async function call(
  fixture: KgAxisFixture,
  documentId: string,
  overrides: Record<string, unknown> = {},
) {
  return await supersedeDocumentTool(
    {
      stackId: fixture.stackId,
      documentId,
      supersededBy: "source:replacement-v9",
      reason: "the corrected source replaces this one",
      actor: "ana@example.test",
      ...overrides,
    },
    { database: fixture.db },
  );
}

/** Decoded payload of one call. */
async function supersede(
  fixture: KgAxisFixture,
  documentId: string,
  overrides: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  return payloadOf(await call(fixture, documentId, overrides)) as Record<string, unknown>;
}

/** A sha256 over the stored state of one Stack: rows of every touched table and the whole log. */
async function digestOf(fixture: KgAxisFixture): Promise<string> {
  const [parts] = await fixture.client<
    { doc: string; ent: string; rel: string; esd: string; rsd: string; log: string }[]
  >`
    select
      (select md5(jsonb_agg(to_jsonb(t) order by t.id)::text)
        from stack_documents t where t.stack_id = ${fixture.stackId}) as doc,
      (select md5(jsonb_agg(to_jsonb(t) order by t.id)::text)
        from ontology_entities t where t.stack_id = ${fixture.stackId}) as ent,
      (select md5(jsonb_agg(to_jsonb(t) order by t.id)::text)
        from ontology_relationships t where t.stack_id = ${fixture.stackId}) as rel,
      (select md5(jsonb_agg(to_jsonb(t) order by t.entity_id, t.document_id)::text)
        from entity_source_documents t where t.stack_id = ${fixture.stackId}) as esd,
      (select md5(jsonb_agg(to_jsonb(t) order by t.relationship_id, t.document_id)::text)
        from relationship_source_documents t where t.stack_id = ${fixture.stackId}) as rsd,
      (select md5(jsonb_agg(to_jsonb(t) order by t.seq)::text)
        from public.graph_events t where t.stack_id = ${fixture.stackId}) as log`;
  const held = [parts?.doc, parts?.ent, parts?.rel, parts?.esd, parts?.rsd, parts?.log].join("|");
  return createHash("sha256").update(held).digest("hex");
}

it("T3-P1 — a failing retirement append rolls the mark and the DocumentSuperseded event back", async () => {
  await withKgAxisFixture("t3-p1-rollback", async (fixture) => {
    const documentId = await seedDocument(fixture, alphaBetaDocument("sole"));
    const before = await digestOf(fixture);
    const logBefore = (await logOf(fixture)).length;
    const rule = `create rule fail_edge_retired as on insert to public.graph_events
      where new.event_type = 'EdgeRetired' do instead (select 1/0)`;
    await fixture.client.unsafe(rule);
    try {
      let failed = false;
      try {
        const result = await call(fixture, documentId);
        failed = (result as { isError?: boolean }).isError === true;
      } catch {
        failed = true;
      }
      expect(failed).toBe(true);
    } finally {
      await fixture.client.unsafe("drop rule if exists fail_edge_retired on public.graph_events");
    }
    const after = await logOf(fixture);
    expect(after.length).toBe(logBefore);
    expect(after.map((entry) => entry.eventType)).not.toContain("DocumentSuperseded");
    expect(after.map((entry) => entry.eventType)).not.toContain("EdgeRetired");
    expect(await digestOf(fixture)).toBe(before);
    expect(await servedGraph(fixture)).toEqual({
      nodes: ["Alpha", "Beta"],
      edges: ["Alpha->Beta RELATES_TO"],
    });
    const [row] = await fixture.client<{ superseded_at: string | null }[]>`
      select superseded_at::text as superseded_at from stack_documents
      where stack_id = ${fixture.stackId} and id = ${documentId}::uuid`;
    expect(row?.superseded_at).toBeNull();
  });
});

it("T3-P2 — the success payload keeps exactly five keys and the refusal exactly four", async () => {
  await withKgAxisFixture("t3-p2-keys", async (fixture) => {
    const documentId = await seedDocument(fixture, alphaBetaDocument("sole"));
    const reference = "  replacement: not-a-uuid / 42 ✓  ";
    const answer = await supersede(fixture, documentId, { supersededBy: reference });
    expect(Object.keys(answer).sort()).toEqual([...ANSWER_KEYS].sort());
    expect(answer["supersededBy"]).toBe(reference);
    expect(answer["outcome"]).toBe("superseded");
    const refused = await supersede(fixture, documentId);
    expect(Object.keys(refused).sort()).toEqual([...REFUSAL_KEYS].sort());
    expect(refused["reason"]).toBe("already_superseded");
  });
});

it("T3-P3 — a shared edge retires once, on the second act, with THAT act's reason and actor", async () => {
  await withKgAxisFixture("t3-p3-chain", async (fixture) => {
    const mine = await seedDocument(fixture, alphaBetaDocument("mine"));
    const theirs = await seedDocument(fixture, alphaBetaDocument("theirs"));
    await supersede(fixture, mine, { reason: "first act", actor: "first@example.test" });
    expect(await retirementsOf(fixture)).toEqual([]);
    expect(await openSupportCount(fixture, theirs)).toBe(3);
    await supersede(fixture, theirs, { reason: "second act", actor: "second@example.test" });
    const retired = await retirementsOf(fixture);
    expect(retired.map((row) => row.eventType)).toEqual(["NodeRetired", "NodeRetired", "EdgeRetired"]);
    expect(retired.every((row) => row.payload["reason"] === "second act")).toBe(true);
    expect(retired.every((row) => row.payload["actor"] === "second@example.test")).toBe(true);
    expect(await servedGraph(fixture)).toEqual({ nodes: [], edges: [] });
  });
});

it("T3-P4 — sole nodes and edge retire with reason/actor while their rows stay", async () => {
  await withKgAxisFixture("t3-p4-rows", async (fixture) => {
    const documentId = await seedDocument(fixture, alphaBetaDocument("sole"));
    await supersede(fixture, documentId, { reason: "R gone", actor: "A one" });
    const retired = await retirementsOf(fixture);
    expect(retired.map((row) => row.eventType).sort()).toEqual([
      "EdgeRetired",
      "NodeRetired",
      "NodeRetired",
    ]);
    expect(retired.every((row) => row.payload["reason"] === "R gone")).toBe(true);
    expect(retired.every((row) => row.payload["actor"] === "A one")).toBe(true);
    const [counts] = await fixture.client<{ e: number; r: number }[]>`
      select (select count(*)::int from ontology_entities where stack_id = ${fixture.stackId}) as e,
             (select count(*)::int from ontology_relationships where stack_id = ${fixture.stackId}) as r`;
    expect(counts).toEqual({ e: 2, r: 1 });
    expect(await openSupportCount(fixture, documentId)).toBe(0);
    expect(await servedGraph(fixture)).toEqual({ nodes: [], edges: [] });
    expect((await retirementsOfKind(fixture, "EdgeRetired")).length).toBe(1);
  });
});

it("T3-P5 — a blank reason is refused before any write and leaves the bytes unchanged", async () => {
  await withKgAxisFixture("t3-p5-blank", async (fixture) => {
    const documentId = await seedDocument(fixture, alphaBetaDocument("sole"));
    const before = await digestOf(fixture);
    const result = await call(fixture, documentId, { reason: "   " });
    expect((result as { isError?: boolean }).isError).toBe(true);
    expect(await digestOf(fixture)).toBe(before);
  });
});

it("T3-P6 — an unknown document refusal leaves the bytes and the log unchanged", async () => {
  await withKgAxisFixture("t3-p6-missing", async (fixture) => {
    await seedDocument(fixture, alphaBetaDocument("sole"));
    const before = await digestOf(fixture);
    const missing = "44444444-4444-4444-8444-444444444444";
    const answer = await supersede(fixture, missing);
    expect(answer).toEqual({
      outcome: "refused",
      documentId: missing,
      reason: "document_not_found",
      message: `Document '${missing}' not found`,
    });
    expect(Object.keys(answer).sort()).toEqual([...REFUSAL_KEYS].sort());
    expect(await digestOf(fixture)).toBe(before);
  });
});
