/**
 * @file packages/llmwiki-kg/ts/src/mcp/supersede-document.test.ts
 * @description S12 part 3: `supersede_document` marks one live `stack_documents` row REPLACED by
 * EVENT, in ONE transaction.
 *
 * ## Why the row, the log and the digest are all witnesses
 *
 * A supersession is a mark, never a delete: the row still EXISTS with `superseded_at` equal to the
 * appended event's `occurredAt` and `superseded_by` the caller's reference, while `superseded_reason`
 * stays NULL because the why lives in the log. In the same transaction the act reconciles the
 * subjects the document sole-attributed — they retire with the act's `reason` and `actor`, while
 * their rows stay — and every refusal is decided
 * BEFORE the append, because an appended event is permanent. A refusal therefore asserts the exact
 * sentence AND a digest over `stack_documents`, `ontology_relationships` and `public.graph_events`
 * plus the event count unchanged, because "nothing was written" is a claim about bytes.
 */
import { createHash } from "node:crypto";

import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { describe, expect, it } from "vitest";
import { createEventStore } from "@repo/foundation/graph-events";

import { forgetDocumentRow } from "../core/document-consolidation.js";
import { edge, node, shadowDriver } from "../core/kg-events/shadow-emission-harness.js";
import { connectMcpClient, payloadOf, textOf } from "../mcp-harness.js";
import { freshDatabaseUrl } from "../schema-open-classification-harness.js";
import { withKgAxisFixture, type KgAxisFixture } from "../testing/kg-axis-suite.js";

const TOOL = "supersede_document";
const UNKNOWN_DOCUMENT = "44444444-4444-4444-8444-444444444444";
const UNKNOWN_STACK = "55555555-5555-4555-8555-555555555555";
const SEED_LABEL = "supersede-doc";
const SUPERSEDED_BY = "source:corrected-paragraph-v2";
const REASON = "the corrected source restates the paragraph";
const ACTOR = "ana@example.test";
const ANSWER_KEYS = ["documentId", "message", "outcome", "supersededAt", "supersededBy"];

/** One `stack_documents` row's marks, read from the table. */
interface DocumentMarks {
  readonly forgotten_at: string | null;
  readonly superseded_at: string | null;
  readonly superseded_by: string | null;
  readonly superseded_reason: string | null;
}

/** One fixture Stack with a live document and a connected client. */
interface DocumentCase {
  readonly client: Client;
  readonly fixture: KgAxisFixture;
  readonly documentId: string;
}

/** Write one document through the shipped consolidation path, in the fixture's own Stack. */
async function seedDocument(fixture: KgAxisFixture): Promise<string> {
  const written = await shadowDriver(freshDatabaseUrl()).writeDocument(fixture.stackId, {
    label: SEED_LABEL,
    nodes: [node("Alpha"), node("Beta")],
    edges: [edge("Alpha", "Beta", "RELATES_TO", { polarity: "positive", modality: "asserted" })],
  });
  return written.documentId;
}

/** One document row's marks, read from the table. */
async function marksOf(
  fixture: KgAxisFixture,
  documentId: string,
): Promise<DocumentMarks | undefined> {
  const rows = await fixture.client<DocumentMarks[]>`
    select forgotten_at::text as forgotten_at, superseded_at::text as superseded_at,
           superseded_by, superseded_reason
    from stack_documents
    where stack_id = ${fixture.stackId} and id = ${documentId}`;
  return rows[0];
}

/** Every event one Stack's log holds, in log order. */
async function logOf(fixture: KgAxisFixture) {
  return await createEventStore(fixture.db).readFrom<Record<string, unknown>>(
    fixture.stackId,
    "kg",
    "0",
  );
}

/** Every `DocumentSuperseded` event one Stack's log holds. */
async function supersessionEvents(fixture: KgAxisFixture) {
  const log = await logOf(fixture);
  return log.filter((event) => event.eventType === "DocumentSuperseded");
}

/** The full argument object one accepted call sends. */
function argsFor(stackId: string, documentId: string): Record<string, unknown> {
  return { stackId, documentId, supersededBy: SUPERSEDED_BY, reason: REASON, actor: ACTOR };
}

/** One tool call over the real MCP transport, decoded as its JSON payload. */
async function supersede(
  client: Client,
  stackId: string,
  documentId: string,
): Promise<Record<string, unknown>> {
  const answer = await client.callTool({
    name: TOOL,
    arguments: argsFor(stackId, documentId),
  });
  return payloadOf(answer) as Record<string, unknown>;
}

/** One refusal payload asserted by all four parts, so every case states the exact sentence. */
function expectRefusal(
  answer: Record<string, unknown>,
  documentId: string,
  reason: string,
  message: string,
): void {
  expect(answer).toEqual({ outcome: "refused", documentId, reason, message });
}

/** A sha256 over every row this Stack holds in the three tables a supersession could touch. */
async function storedBytes(fixture: KgAxisFixture): Promise<string> {
  const [row] = await fixture.client<{ held: string }[]>`
    select coalesce(string_agg(held, '|' order by kind, key), '') as held from (
      select 'document' as kind, document.id::text as key, to_jsonb(document)::text as held
      from stack_documents document where document.stack_id = ${fixture.stackId}
      union all
      select 'relationship' as kind, relationship.id::text as key,
             to_jsonb(relationship)::text as held
      from ontology_relationships relationship where relationship.stack_id = ${fixture.stackId}
      union all
      select 'event' as kind, event.seq::text as key, to_jsonb(event)::text as held
      from public.graph_events event where event.stack_id = ${fixture.stackId}
    ) rows`;
  return createHash("sha256").update(row?.held ?? "").digest("hex");
}

/** A digest over the stored bytes, and the log length, taken as one before-picture. */
interface Before {
  readonly bytes: string;
  readonly events: number;
}

/** Read what a refusal must leave exactly as it was. */
async function beforePicture(fixture: KgAxisFixture): Promise<Before> {
  return { bytes: await storedBytes(fixture), events: (await logOf(fixture)).length };
}

/** Assert a refusal touched nothing: the same bytes, the same log, no supersession event. */
async function expectUntouched(fixture: KgAxisFixture, before: Before): Promise<void> {
  expect(await storedBytes(fixture)).toBe(before.bytes);
  expect(await logOf(fixture)).toHaveLength(before.events);
  expect(await supersessionEvents(fixture)).toHaveLength(0);
}

/**
 * Assert the row still EXISTS and carries the two marks, with `superseded_reason` left NULL.
 *
 * @param fixture - The Stack the row lives in.
 * @param documentId - The row id.
 * @param instant - The ISO instant the appended event carries as its `occurredAt`.
 */
async function expectMarkedRow(
  fixture: KgAxisFixture,
  documentId: string,
  instant: string,
): Promise<void> {
  const marks = await marksOf(fixture, documentId);
  expect(marks, "a supersession marks the row and never deletes it").toBeDefined();
  expect(marks?.superseded_by).toBe(SUPERSEDED_BY);
  expect(marks?.superseded_reason).toBeNull();
  expect(marks?.forgotten_at).toBeNull();
  const stored = marks?.superseded_at;
  expect(stored === null || stored === undefined ? null : new Date(stored).toISOString()).toBe(
    instant,
  );
}

/** How many `stack_documents` rows one Stack holds. */
async function documentCount(fixture: KgAxisFixture): Promise<number> {
  const [row] = await fixture.client<{ held: number }[]>`
    select count(*)::int as held from stack_documents where stack_id = ${fixture.stackId}`;
  return row?.held ?? -1;
}

/** One fixture Stack with a live document and a connected client, closed on every path. */
async function withDocument(
  slug: string,
  work: (context: DocumentCase) => Promise<void>,
): Promise<void> {
  await withKgAxisFixture(slug, async (fixture) => {
    const documentId = await seedDocument(fixture);
    const mcp = await connectMcpClient({ database: fixture.db }, slug);
    try {
      await work({ client: mcp.client, fixture, documentId });
    } finally {
      await mcp.close();
    }
  });
}

describe("superseding a live document appends ONE DocumentSuperseded event and marks the row", () => {
  it("dates superseded_at by the event, keeps one event and leaves the row in place", async () => {
    await withDocument("document-supersede-live", async ({ client, fixture, documentId }) => {
      const rowsBefore = await documentCount(fixture);
      const answer = await supersede(client, fixture.stackId, documentId);
      expect(Object.keys(answer).sort()).toEqual([...ANSWER_KEYS].sort());
      expect(answer).toMatchObject({
        outcome: "superseded",
        documentId,
        supersededBy: SUPERSEDED_BY,
        message: `Document '${documentId}' superseded`,
      });
      const events = await supersessionEvents(fixture);
      expect(events).toHaveLength(1);
      const event = events[0];
      expect(event?.payload).toEqual({
        eventType: "DocumentSuperseded",
        documentId,
        supersededBy: SUPERSEDED_BY,
        reason: REASON,
        actor: ACTOR,
      });
      const instant = event?.occurredAt.toISOString() ?? "";
      expect(answer["supersededAt"]).toBe(instant);
      await expectMarkedRow(fixture, documentId, instant);
      expect(await documentCount(fixture)).toBe(rowsBefore);
    });
  });
});

/** The entity and relationship rows one Stack holds, as the pair a cascade would have moved. */
async function graphCounts(
  fixture: KgAxisFixture,
): Promise<{ readonly entities: number; readonly relationships: number }> {
  const [row] = await fixture.client<{ entities: number; relationships: number }[]>`
    select (select count(*)::int from ontology_entities where stack_id = ${fixture.stackId})
             as entities,
           (select count(*)::int from ontology_relationships where stack_id = ${fixture.stackId})
             as relationships`;
  return { entities: row?.entities ?? -1, relationships: row?.relationships ?? -1 };
}

describe("superseding a document retires the subjects only it attributed", () => {
  it("keeps the claim rows, retires the sole-attributed edge and closes its attribution", async () => {
    await withDocument("document-supersede-nocascade", async ({ client, fixture, documentId }) => {
      const countsBefore = await graphCounts(fixture);
      await supersede(client, fixture.stackId, documentId);
      expect(await graphCounts(fixture)).toEqual(countsBefore);
      const [marks] = await fixture.client<
        { retired_at: string | null; superseded_at: string | null }[]
      >`
        select retired_at::text as retired_at, superseded_at::text as superseded_at
        from ontology_relationships where stack_id = ${fixture.stackId}`;
      expect(marks?.retired_at).not.toBeNull();
      expect(marks?.superseded_at).toBeNull();
      const [support] = await fixture.client<{ open: number }[]>`
        select count(*)::int as open from relationship_source_documents support
        where support.stack_id = ${fixture.stackId}
          and support.document_id = ${documentId} and support.detached_at is null`;
      expect(support?.open).toBe(0);
    });
  });
});

/** One domain refusal case: the code, the sentence and the ids the sentence names. */
type RefusalCase = {
  readonly stackId: (fixture: KgAxisFixture) => string;
  readonly documentId: (documentId: string) => string;
  readonly reason: string;
  readonly message: (ids: { stackId: string; documentId: string }) => string;
};

const DOMAIN_REFUSALS: readonly (readonly [string, RefusalCase])[] = [
  [
    "a document id no live row of the Stack carries",
    {
      stackId: (fixture) => fixture.stackId,
      documentId: () => UNKNOWN_DOCUMENT,
      reason: "document_not_found",
      message: ({ documentId }) => `Document '${documentId}' not found`,
    },
  ],
  [
    "a documentId that is not a uuid",
    {
      stackId: (fixture) => fixture.stackId,
      documentId: () => "not-a-uuid",
      reason: "document_not_found",
      message: ({ documentId }) => `Document '${documentId}' not found`,
    },
  ],
  [
    "a whitespace-padded uuid",
    {
      stackId: (fixture) => fixture.stackId,
      documentId: (documentId) => `  ${documentId}  `,
      reason: "document_not_found",
      message: ({ documentId }) => `Document '${documentId}' not found`,
    },
  ],
  [
    "a Stack id no row carries",
    {
      stackId: () => UNKNOWN_STACK,
      documentId: (documentId) => documentId,
      reason: "stack_not_found",
      message: ({ stackId, documentId }) =>
        `Document '${documentId}' was not superseded: Stack '${stackId}' not found`,
    },
  ],
];

describe.each(DOMAIN_REFUSALS)("%s is refused with nothing written", (name, refusalCase) => {
  it("answers the named code and leaves the bytes and the event count identical", async () => {
    const slug = `document-refuse-${name.replace(/[^a-z]+/g, "-").slice(0, 28)}`;
    await withDocument(slug, async ({ client, fixture, documentId }) => {
      const before = await beforePicture(fixture);
      const stackId = refusalCase.stackId(fixture);
      const named = refusalCase.documentId(documentId);
      const answer = await supersede(client, stackId, named);
      expectRefusal(
        answer,
        named,
        refusalCase.reason,
        refusalCase.message({ stackId, documentId: named }),
      );
      await expectUntouched(fixture, before);
    });
  });
});

describe("a forgotten document names no live row", () => {
  it("is refused document_not_found with the bytes and the event count identical", async () => {
    await withDocument("document-refuse-forgotten", async ({ client, fixture, documentId }) => {
      await fixture.db.transaction((tx) => forgetDocumentRow(tx, fixture.stackId, documentId));
      const before = await beforePicture(fixture);
      const answer = await supersede(client, fixture.stackId, documentId);
      expectRefusal(answer, documentId, "document_not_found", `Document '${documentId}' not found`);
      await expectUntouched(fixture, before);
    });
  });
});

describe("a second supersession leaves the first mark and its single event", () => {
  it("answers already_superseded and leaves the bytes identical", async () => {
    await withDocument("document-supersede-second", async ({ client, fixture, documentId }) => {
      await supersede(client, fixture.stackId, documentId);
      const before = await storedBytes(fixture);
      const second = await supersede(client, fixture.stackId, documentId);
      expectRefusal(
        second,
        documentId,
        "already_superseded",
        `Document '${documentId}' is already superseded`,
      );
      expect(await storedBytes(fixture)).toBe(before);
      expect(await supersessionEvents(fixture)).toHaveLength(1);
    });
  });
});

/** The four text fields the tool owns, in the order it checks them. */
const TEXT_FIELDS = ["documentId", "supersededBy", "reason", "actor"] as const;

/** What a caller sends instead of a value when the argument is absent entirely. */
const ABSENT = Symbol("absent");

/** One malformed argument: the key, what was sent, the tail of its sentence and its own slug. */
interface MalformedArgument {
  readonly key: (typeof TEXT_FIELDS)[number];
  readonly sent: unknown;
  readonly tail: string;
  readonly id: string;
}

const MALFORMED_ARGUMENTS: readonly MalformedArgument[] = TEXT_FIELDS.flatMap((key, order) =>
  [
    { sent: ABSENT, tail: "must be provided" },
    { sent: 7, tail: "must be a string" },
    { sent: "   ", tail: "must not be blank" },
  ].map((shape, position) => ({ key, ...shape, id: `${String(order)}${String(position)}` })),
);

describe.each(MALFORMED_ARGUMENTS)("the '$key' argument that is malformed", (shape) => {
  it(`is an argument error before any write, case ${shape.id}`, async () => {
    const slug = `document-arg-${shape.key.toLowerCase()}-${shape.id}`;
    await withDocument(slug, async ({ client, fixture, documentId }) => {
      const before = await beforePicture(fixture);
      const args = argsFor(fixture.stackId, documentId);
      if (shape.sent === ABSENT) delete args[shape.key];
      else args[shape.key] = shape.sent;
      const result = await client.callTool({ name: TOOL, arguments: args });
      expect((result as { isError?: boolean }).isError).toBe(true);
      expect(textOf(result)).toBe(`Error: '${shape.key}' ${shape.tail}.`);
      await expectUntouched(fixture, before);
    });
  });
});
