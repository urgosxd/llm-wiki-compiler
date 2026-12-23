/**
 * @file packages/llmwiki-kg/ts/src/mcp/supersede-document-probes.test.ts
 * @description The independent verifier's durable probes (V1-V3, V4b, V7, V8) for T10, S12: the
 * document axis of the supersession act, driven through the public builder, the command, the log
 * and the fold over a real fixture Stack.
 *
 * ## Why these cases exist beside the suite
 *
 * They pin what the verifier reached through its own scratch copy and asked to keep: the owner's
 * scenario on two versions of one source, the exact payload and the builder's refusals, the
 * one-way fold proven against a SECOND event dated in 2030, a domain refusal leaving the bytes and
 * the log untouched (including a forgotten document), an uppercase id, hostile caller strings
 * stored verbatim, and the rollback that keeps the log from committing an event whose mark never
 * landed. The transport- and source-level probes (V4, V5, V6) live in
 * `supersede-document-probes-surface.test.ts`: the two files together are the verifier's fourteen
 * cases, split only because one file would exceed the repository's size budget.
 */
import { createHash } from "node:crypto";

import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { createEventStore } from "@repo/foundation/graph-events";

import {
  consolidateEntityRows,
  consolidateRelationshipRowsDetailed,
  forgetDocumentRow,
  registerDocumentRow,
} from "../core/document-consolidation.js";
import { documentSupersession } from "../core/kg-events/emissions.js";
import { createKgEmitter } from "../core/kg-events/emitter.js";
import { canonicalJson, cloneKgState, keyedGraphOf } from "../core/kg-events/index.js";
import { edge, foldedLog, node } from "../core/kg-events/shadow-emission-harness.js";
import { bindCallerStack } from "../core/stack_resolver.js";
import type { Database } from "../db.js";
import { connectMcpClient, payloadOf } from "../mcp-harness.js";
import { freshDatabaseUrl } from "../schema-open-classification-harness.js";
import { withKgAxisFixture, type KgAxisFixture } from "../testing/kg-axis-suite.js";

const TOOL = "supersede_document";
const UNKNOWN_DOCUMENT = "44444444-4444-4444-8444-444444444444";
const UNKNOWN_STACK = "55555555-5555-4555-8555-555555555555";
const REFERENCE = "source:corrected-paragraph-v2";
const REASON = "the corrected source restates the paragraph";
const ACTOR = "ana@example.test";
const ANSWER_KEYS = ["documentId", "message", "outcome", "supersededAt", "supersededBy"];
/** The storage path both versions of the fixture source are registered under. */
const storageOf = (stackId: string): string => `kg-probe/${stackId}/doc.md`;

/** The two document rows one source holds: the original and the corrected version. */
interface TwoVersions {
  readonly originalId: string;
  readonly correctedId: string;
}

/**
 * Seed TWO versions of one source — the original and the corrected body — each stating its own
 * claims, so the owner's scenario (both versions live at once) is the starting fixture.
 *
 * The original comes through the shipped `registerDocumentRow`, which addresses a document by
 * `(stack_id, storage_path)` and would therefore UPDATE the row a second call addresses. The
 * corrected version is seeded with SQL instead, because two live rows at one path is the legal
 * state the schema allows (`idx_docs_current` is not unique) and precisely what a second version
 * leaves behind; nothing in the supersession act under test depends on how the pair arrived.
 */
async function seedTwoVersions(fixture: KgAxisFixture): Promise<TwoVersions> {
  const stackId = fixture.stackId;
  const source = storageOf(stackId);
  return await fixture.db.transaction(async (tx) => {
    const originalId = await registerDocumentRow(tx, {
      source,
      stackId,
      body: "the original body",
      title: "doc.md",
    });
    const names = await consolidateEntityRows(tx, stackId, originalId, [node("Alpha"), node("Beta")]);
    await consolidateRelationshipRowsDetailed(
      tx,
      stackId,
      [edge("Alpha", "Beta", "RELATES_TO", { polarity: "positive", modality: "asserted" })],
      names,
    );
    const correctedId = await seedSecondVersion(tx, stackId, source, "the corrected body");
    const other = await consolidateEntityRows(tx, stackId, correctedId, [
      node("Alpha"),
      node("Gamma"),
    ]);
    await consolidateRelationshipRowsDetailed(
      tx,
      stackId,
      [edge("Alpha", "Gamma", "CORRECTS", { polarity: "positive", modality: "asserted" })],
      other,
    );
    return { originalId, correctedId };
  });
}

/** One further live version of the same source at the same path, seeded with SQL. */
async function seedSecondVersion(
  tx: Database,
  stackId: string,
  source: string,
  body: string,
): Promise<string> {
  const digest = createHash("sha256").update(source).update("\u0000").update(body).digest("hex");
  const rows = await tx.execute<{ id: string }>(sql`
    insert into stack_documents (stack_id, filename, storage_path, size_bytes, content_type, source_hash)
    values (${stackId}, 'doc.md', ${source}, ${Buffer.byteLength(body, "utf8")}, 'text/markdown',
      ${digest})
    returning id
  `);
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("seeding the second version returned no row");
  return id;
}

/** Every event one Stack's log holds, in log order, read through the shared store. */
async function entriesOf(fixture: KgAxisFixture) {
  return await createEventStore(fixture.db).readFrom<Record<string, unknown>>(
    fixture.stackId,
    "kg",
    "0",
  );
}

/** Every `DocumentSuperseded` event one Stack's log holds. */
async function supersessionsOf(fixture: KgAxisFixture) {
  const entries = await entriesOf(fixture);
  return entries.filter((entry) => entry.eventType === "DocumentSuperseded");
}

/** A sha256 over every document row, relationship row and log event one Stack holds. */
async function bytesOf(fixture: KgAxisFixture): Promise<string> {
  const rows = await fixture.client<{ part: string }[]>`
    select part from (
      select 'doc:' || md5(coalesce(jsonb_agg(to_jsonb(document) order by document.id),
                                     '[]'::jsonb)::text) as part
      from stack_documents document where document.stack_id = ${fixture.stackId}
      union all
      select 'rel:' || md5(coalesce(jsonb_agg(to_jsonb(claim) order by claim.id),
                                     '[]'::jsonb)::text)
      from ontology_relationships claim where claim.stack_id = ${fixture.stackId}
      union all
      select 'log:' || md5(coalesce(jsonb_agg(to_jsonb(entry) order by entry.seq),
                                     '[]'::jsonb)::text)
      from public.graph_events entry where entry.stack_id = ${fixture.stackId}
    ) parts order by part`;
  const held = rows.map((row) => row.part).join("|");
  return createHash("sha256").update(held).digest("hex");
}

/** The four marks one document row carries, read from the table. */
interface RowMarks {
  readonly forgotten_at: string | null;
  readonly superseded_at: string | null;
  readonly superseded_by: string | null;
  readonly superseded_reason: string | null;
}

/** One document row's four marks. */
async function marksOf(
  fixture: KgAxisFixture,
  documentId: string,
): Promise<RowMarks | undefined> {
  const [row] = await fixture.client<RowMarks[]>`
    select forgotten_at::text as forgotten_at, superseded_at::text as superseded_at,
           superseded_by, superseded_reason
    from stack_documents where stack_id = ${fixture.stackId} and id = ${documentId}`;
  return row;
}

/** The document rows of one source that are still current (`superseded_at is null`), ordered. */
async function currentRows(fixture: KgAxisFixture): Promise<readonly string[]> {
  const rows = await fixture.client<{ id: string }[]>`
    select id from stack_documents where stack_id = ${fixture.stackId}
      and storage_path = ${storageOf(fixture.stackId)} and superseded_at is null order by id`;
  return rows.map((row) => row.id);
}

/** The entity and relationship row counts one Stack holds. */
async function claimCounts(fixture: KgAxisFixture) {
  const [row] = await fixture.client<{ entities: number; relationships: number }[]>`
    select (select count(*)::int from ontology_entities where stack_id = ${fixture.stackId})
             as entities,
           (select count(*)::int from ontology_relationships where stack_id = ${fixture.stackId})
             as relationships`;
  return row;
}

/** The tool arguments one probe call sends, with optional per-field overrides. */
function callArgs(
  stackId: unknown,
  documentId: unknown,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { stackId, documentId, supersededBy: REFERENCE, reason: REASON, actor: ACTOR, ...overrides };
}

/** One probe call over the real MCP transport, decoded as its JSON payload. */
async function supersede(
  client: Client,
  stackId: string,
  documentId: string,
): Promise<Record<string, unknown>> {
  const answer = payloadOf(
    await client.callTool({ name: TOOL, arguments: callArgs(stackId, documentId) }),
  );
  return answer as Record<string, unknown>;
}

/** One fixture Stack with two document versions and a connected client, closed on every path. */
async function withTwoVersions(
  slug: string,
  work: (context: {
    client: Client;
    fixture: KgAxisFixture;
    versions: TwoVersions;
  }) => Promise<void>,
): Promise<void> {
  await withKgAxisFixture(slug, async (fixture) => {
    const versions = await seedTwoVersions(fixture);
    const session = await connectMcpClient({ database: fixture.db }, slug);
    try {
      await work({ client: session.client, fixture, versions });
    } finally {
      await session.close();
    }
  });
}

/** Assert the original row carries the mark dated by the instant, with the why left NULL. */
async function expectMarkedOriginal(
  fixture: KgAxisFixture,
  documentId: string,
  instant: string,
): Promise<void> {
  const marks = await marksOf(fixture, documentId);
  expect(marks?.superseded_by).toBe(REFERENCE);
  expect(marks?.superseded_reason).toBeNull();
  const stored = marks?.superseded_at;
  expect(stored === null || stored === undefined ? null : new Date(stored).toISOString()).toBe(
    instant,
  );
}

/** Emit a SECOND `DocumentSuperseded` for one row, dated in 2030, on its own transaction. */
async function emitLaterMark(fixture: KgAxisFixture, documentId: string): Promise<void> {
  const later = new Date("2030-01-01T00:00:00.000Z");
  await fixture.db.transaction(async (tx) => {
    await bindCallerStack(tx, fixture.stackId, null);
    const emitter = createKgEmitter(tx, fixture.stackId, { clock: () => later });
    await emitter.emit(
      documentSupersession({
        documentId,
        supersededBy: "source:later-act",
        reason: "a later act",
        actor: ACTOR,
      }),
    );
  });
}

/** The first act of the owner's scenario: keys, one event, both marks, current rows, one retirement. */
async function expectOwnerMarked(
  fixture: KgAxisFixture,
  versions: TwoVersions,
  answer: Record<string, unknown>,
  countsBefore: unknown,
): Promise<void> {
  expect(Object.keys(answer).sort()).toEqual([...ANSWER_KEYS].sort());
  expect(answer["outcome"]).toBe("superseded");
  const events = await supersessionsOf(fixture);
  expect(events).toHaveLength(1);
  const instant = events[0]?.occurredAt.toISOString() ?? "";
  expect(answer["supersededAt"]).toBe(instant);
  expect(events[0]?.payload).toEqual({
    eventType: "DocumentSuperseded",
    documentId: versions.originalId,
    supersededBy: REFERENCE,
    reason: REASON,
    actor: ACTOR,
  });
  await expectMarkedOriginal(fixture, versions.originalId, instant);
  expect(await currentRows(fixture)).toEqual([versions.correctedId]);
  expect(await claimCounts(fixture)).toEqual(countsBefore);
  const [retired] = await fixture.client<{ marked: number }[]>`
    select count(*)::int as marked from ontology_relationships
    where stack_id = ${fixture.stackId} and retired_at is not null`;
  expect(retired?.marked).toBe(1);
}

it("V1 — the owner's scenario: the original stops being current and its sole claims retire", async () => {
  await withTwoVersions("probe-v1-owner", async ({ client, fixture, versions }) => {
    const both = [versions.originalId, versions.correctedId].sort();
    expect(await currentRows(fixture)).toEqual(both);
    const countsBefore = await claimCounts(fixture);
    const answer = await supersede(client, fixture.stackId, versions.originalId);
    await expectOwnerMarked(fixture, versions, answer, countsBefore);
    const bytes = await bytesOf(fixture);
    const second = await supersede(client, fixture.stackId, versions.originalId);
    expect(second).toEqual({
      outcome: "refused",
      documentId: versions.originalId,
      reason: "already_superseded",
      message: `Document '${versions.originalId}' is already superseded`,
    });
    expect(await bytesOf(fixture)).toBe(bytes);
    expect(await supersessionsOf(fixture)).toHaveLength(1);
  });
});

it("V3 — the fold is one-way and a replay reproduces the first record", async () => {
  await withTwoVersions("probe-v3-oneway", async ({ client, fixture, versions }) => {
    const answer = await supersede(client, fixture.stackId, versions.originalId);
    const first = String(answer["supersededAt"]);
    await emitLaterMark(fixture, versions.originalId);
    expect(await supersessionsOf(fixture)).toHaveLength(2);
    const folded = await foldedLog(freshDatabaseUrl(), fixture.stackId);
    const record = folded.supersededDocuments.get(versions.originalId);
    expect(record).toEqual({ supersededBy: REFERENCE, supersededAt: first });
    expect(Object.keys(record ?? {}).sort()).toEqual(["supersededAt", "supersededBy"]);
    expect(canonicalJson(folded)).toContain("supersededDocuments");
    expect(JSON.stringify(keyedGraphOf(folded))).not.toContain("superseded");
    const again = await foldedLog(freshDatabaseUrl(), fixture.stackId);
    expect(canonicalJson(folded)).toBe(canonicalJson(again));
    expect(canonicalJson(cloneKgState(folded))).toBe(canonicalJson(folded));
    await expectMarkedOriginal(fixture, versions.originalId, first);
  });
});

it("V4b — a domain refusal answers its code and sentence and leaves the bytes and log alone", async () => {
  await withTwoVersions("probe-v4b-domain", async ({ client, fixture }) => {
    const bytes = await bytesOf(fixture);
    const logLength = (await entriesOf(fixture)).length;
    const missing = await supersede(client, fixture.stackId, UNKNOWN_DOCUMENT);
    expect(missing).toEqual({
      outcome: "refused",
      documentId: UNKNOWN_DOCUMENT,
      reason: "document_not_found",
      message: `Document '${UNKNOWN_DOCUMENT}' not found`,
    });
    const noStack = await supersede(client, UNKNOWN_STACK, UNKNOWN_DOCUMENT);
    expect(noStack).toEqual({
      outcome: "refused",
      documentId: UNKNOWN_DOCUMENT,
      reason: "stack_not_found",
      message:
        `Document '${UNKNOWN_DOCUMENT}' was not superseded: ` +
        `Stack '${UNKNOWN_STACK}' not found`,
    });
    expect(await bytesOf(fixture)).toBe(bytes);
    expect(await entriesOf(fixture)).toHaveLength(logLength);
    expect(await supersessionsOf(fixture)).toHaveLength(0);
  });
});

it("V4b — a forgotten document is refused document_not_found with the bytes unchanged", async () => {
  await withTwoVersions("probe-v4b-forgotten", async ({ client, fixture, versions }) => {
    const live = await bytesOf(fixture);
    await fixture.db.transaction((tx) =>
      forgetDocumentRow(tx, fixture.stackId, versions.originalId),
    );
    const forgotten = await bytesOf(fixture);
    expect(forgotten).not.toBe(live);
    const logLength = (await entriesOf(fixture)).length;
    const answer = await supersede(client, fixture.stackId, versions.originalId);
    expect(answer).toEqual({
      outcome: "refused",
      documentId: versions.originalId,
      reason: "document_not_found",
      message: `Document '${versions.originalId}' not found`,
    });
    expect(await bytesOf(fixture)).toBe(forgotten);
    expect(await entriesOf(fixture)).toHaveLength(logLength);
    expect(await supersessionsOf(fixture)).toHaveLength(0);
  });
});

it("V7 — an UPPERCASE uuid answers superseded and keeps the caller's id on the event", async () => {
  await withTwoVersions("probe-v7-uppercase", async ({ client, fixture, versions }) => {
    const shouted = versions.originalId.toUpperCase();
    const answer = await supersede(client, fixture.stackId.toUpperCase(), shouted);
    expect(answer["outcome"]).toBe("superseded");
    expect(answer["documentId"]).toBe(shouted);
    const events = await supersessionsOf(fixture);
    expect(events).toHaveLength(1);
    const payload = events[0]?.payload as Record<string, unknown>;
    expect(payload["documentId"]).toBe(shouted);
    const marks = await marksOf(fixture, versions.originalId);
    expect(marks?.superseded_by).toBe(REFERENCE);
  });
});

it("V7 — hostile caller strings are stored verbatim and the row carries the reference", async () => {
  await withTwoVersions("probe-v7-hostile", async ({ client, fixture, versions }) => {
    const hostile = {
      supersededBy: " source:'; drop table stack_documents; -- ",
      reason: 'the corrected source says "replaced"\nline two — ñandú ✓',
      actor: "  ana@example.test  ",
    };
    const result = await client.callTool({
      name: TOOL,
      arguments: callArgs(fixture.stackId, versions.originalId, hostile),
    });
    const answer = payloadOf(result) as Record<string, unknown>;
    expect(answer["supersededBy"]).toBe(hostile.supersededBy);
    const events = await supersessionsOf(fixture);
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toEqual({
      eventType: "DocumentSuperseded",
      documentId: versions.originalId,
      ...hostile,
    });
    const marks = await marksOf(fixture, versions.originalId);
    expect(marks?.superseded_by).toBe(hostile.supersededBy);
    expect(marks?.superseded_reason).toBeNull();
    expect(await currentRows(fixture)).toEqual([versions.correctedId]);
  });
});

it("V8 — the log never commits an event without its mark", async () => {
  await withTwoVersions("probe-v8-no-mark", async ({ client, fixture, versions }) => {
    const logBefore = (await entriesOf(fixture)).length;
    const rule = `create rule skip_document_mark as on update to stack_documents
      where old.id = '${versions.originalId}'::uuid do instead nothing`;
    await fixture.client.unsafe(rule);
    try {
      let failed = false;
      try {
        const result = await client.callTool({
          name: TOOL,
          arguments: callArgs(fixture.stackId, versions.originalId),
        });
        failed = (result as { isError?: boolean }).isError === true;
      } catch {
        failed = true;
      }
      expect(failed).toBe(true);
    } finally {
      await fixture.client.unsafe("drop rule if exists skip_document_mark on stack_documents");
    }
    expect(await entriesOf(fixture)).toHaveLength(logBefore);
    expect(await supersessionsOf(fixture)).toHaveLength(0);
    const marks = await marksOf(fixture, versions.originalId);
    expect(marks?.superseded_at).toBeNull();
    expect(marks?.superseded_by).toBeNull();
  });
});
