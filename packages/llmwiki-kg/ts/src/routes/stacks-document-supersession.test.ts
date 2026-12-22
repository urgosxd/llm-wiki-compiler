/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-document-supersession.test.ts
 * @description S12 part 3's HTTP half: `POST /stacks/:stackId/documents/:documentId/supersede`
 * serves the MCP tool's own payload unwrapped — 200 recorded, 404 for `stack_not_found` and
 * `document_not_found` with the tool's own sentence in `detail`, 409 for `already_superseded`, 422
 * on the axis that carried the malformed argument, before the domain is consulted.
 *
 * ## Why every refusal code is exercised through the route
 *
 * The handler maps the tool's `reason` onto a status in a switch whose `default` answers "not a
 * refusal". A code that lost its `case` would therefore read as a recorded supersession and answer
 * 200, so each of the three codes has a case here that fails if its branch disappears, and every
 * refusal asserts the stored bytes unchanged.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";

import { createRequireApiKey } from "../auth.js";
import { parseConfig } from "../config.js";
import {
  consolidateEntityRows,
  consolidateRelationshipRowsDetailed,
  registerDocumentRow,
} from "../core/document-consolidation.js";
import { edge, node } from "../core/kg-events/shadow-emission-harness.js";
import { createRequestTransactionWrapper } from "../db.js";
import {
  openSupportCount,
  retirementsOf,
  servedGraph,
} from "../testing/supersession-effects.js";
import { withKgAxisFixture, type KgAxisFixture } from "../testing/kg-axis-suite.js";
import { createStacksRouter } from "./stacks.js";

const UNKNOWN_DOCUMENT = "44444444-4444-4444-8444-444444444444";
const UNKNOWN_STACK = "55555555-5555-4555-8555-555555555555";
const MALFORMED_STACK = "not-a-uuid";
const SUPERSEDED_BY = "source:corrected-paragraph-v2";
const REASON = "the corrected source restates the paragraph";
const ACTOR = "ana@example.test";
const ANSWER_KEYS = ["documentId", "message", "outcome", "supersededAt", "supersededBy"];

/** The two entities and the one edge the seeded document states. */
const SEED_NODES = [node("Alpha"), node("Beta")];
const SEED_EDGES = [
  edge("Alpha", "Beta", "RELATES_TO", { polarity: "positive", modality: "asserted" }),
];

/** The body one accepted supersession sends. */
function bodyOf(): { supersededBy: string; reason: string; actor: string } {
  return { supersededBy: SUPERSEDED_BY, reason: REASON, actor: ACTOR };
}

/**
 * POST one supersession to the `/stacks` router mounted on the fixture's own handle.
 *
 * The router is built per call from the fixture's handle, which is all these routes read: auth is
 * the empty-key config every sibling route suite uses, and each request is its own transaction.
 */
async function postSupersede(
  fixture: KgAxisFixture,
  stackId: string,
  documentId: string,
  body: Record<string, unknown> = bodyOf(),
): Promise<request.Response> {
  const stackRouter = createStacksRouter({
    wrap: createRequestTransactionWrapper(fixture.db),
    apiKey: createRequireApiKey(parseConfig({ AKS_API_KEY: "" })),
  });
  const app = express().use(express.json({ strict: false })).use("/stacks", stackRouter);
  const path = `/stacks/${stackId}/documents/${encodeURIComponent(documentId)}/supersede`;
  return await request(app).post(path).send(body);
}

/** Register one event-sourced document in the fixture's own Stack and answer its row id. */
async function seedDocument(fixture: KgAxisFixture): Promise<string> {
  return await fixture.db.transaction(async (tx) => {
    const documentId = await registerDocumentRow(tx, {
      source: `kg-document-route/${fixture.stackId}/doc.md`,
      stackId: fixture.stackId,
      body: "the corrected body",
      title: "doc.md",
    });
    const names = await consolidateEntityRows(tx, fixture.stackId, documentId, SEED_NODES);
    await consolidateRelationshipRowsDetailed(tx, fixture.stackId, SEED_EDGES, names);
    return documentId;
  });
}

/** One document row, read as its own jsonb so the shape is the table's and not a second list. */
interface HeldDocument {
  readonly superseded_at: string | null;
  readonly superseded_by: string | null;
  readonly superseded_reason: string | null;
  readonly forgotten_at: string | null;
}

/** Everything one assertion needs about a document: its row's marks and the supersession instants. */
interface DocumentReading {
  readonly row: HeldDocument | undefined;
  readonly instants: readonly string[];
}

/** Read one document row's marks and every `DocumentSuperseded` instant this Stack's log holds. */
async function readDocument(
  fixture: KgAxisFixture,
  documentId: string,
): Promise<DocumentReading> {
  const [held] = await fixture.client<{ row: HeldDocument }[]>`
    select to_jsonb(document) as row from stack_documents document
    where document.stack_id = ${fixture.stackId} and document.id = ${documentId}`;
  const logged = await fixture.client<{ occurred_at: string }[]>`
    select occurred_at::text as occurred_at from public.graph_events
    where stack_id = ${fixture.stackId} and event_type = 'DocumentSuperseded'
    order by seq`;
  return {
    row: held?.row,
    instants: logged.map((entry) => new Date(entry.occurred_at).toISOString()),
  };
}

/** A digest over the document rows, the relationship rows and the log one Stack holds. */
async function storedBytes(fixture: KgAxisFixture): Promise<string> {
  const [row] = await fixture.client<{ digest: string }[]>`
    select md5(
      coalesce((select jsonb_agg(to_jsonb(document) order by document.id)
                from stack_documents document where document.stack_id = ${fixture.stackId}),
               '[]'::jsonb)::text
      || '|' ||
      coalesce((select jsonb_agg(to_jsonb(relationship) order by relationship.id)
                from ontology_relationships relationship
                where relationship.stack_id = ${fixture.stackId}), '[]'::jsonb)::text
      || '|' ||
      coalesce((select jsonb_agg(to_jsonb(event) order by event.seq)
                from public.graph_events event where event.stack_id = ${fixture.stackId}),
               '[]'::jsonb)::text
    ) as digest`;
  return createHash("sha256").update(row?.digest ?? "").digest("hex");
}

/**
 * Assert the router's 422 envelope on the axis and the field one malformed argument names, and
 * answer the first issue so a case can assert its own message.
 */
function assertIssue(
  response: request.Response,
  axis: string,
  field: string,
): Record<string, unknown> | undefined {
  expect(response.status).toBe(422);
  expect(response.body).not.toHaveProperty("outcome");
  const detail = (response.body as { detail: readonly Record<string, unknown>[] }).detail;
  const first = detail[0];
  expect(first?.["loc"]).toEqual([axis, field]);
  return first;
}

/** Register one document stating only Beta, so Beta is shared with the seeded document. */
async function seedSharing(fixture: KgAxisFixture): Promise<string> {
  return await fixture.db.transaction(async (tx) => {
    const documentId = await registerDocumentRow(tx, {
      source: `kg-document-route/${fixture.stackId}/other.md`,
      stackId: fixture.stackId,
      body: "the other body",
      title: "other.md",
    });
    await consolidateEntityRows(tx, fixture.stackId, documentId, [node("Beta")]);
    return documentId;
  });
}

describe("the document-supersession route reconciles the superseded document's subjects", () => {
  it("retires the sole-attributed node and edge and keeps a shared node served", async () => {
    await withKgAxisFixture("document-route-reconcile", async (fixture) => {
      const documentId = await seedDocument(fixture);
      const sharing = await seedSharing(fixture);
      const response = await postSupersede(fixture, fixture.stackId, documentId);
      expect(response.status).toBe(200);
      expect(await servedGraph(fixture)).toEqual({ nodes: ["Beta"], edges: [] });
      expect((await retirementsOf(fixture)).map((row) => row.eventType)).toEqual([
        "NodeRetired",
        "EdgeRetired",
      ]);
      expect(await openSupportCount(fixture, documentId)).toBe(0);
      expect(await openSupportCount(fixture, sharing)).toBe(1);
    });
  });
});

describe("the document-supersession route answers the tool's own payload", () => {
  it("answers 200 with the unwrapped payload and marks the row from the event instant", async () => {
    await withKgAxisFixture("document-route-ok", async (fixture) => {
      const documentId = await seedDocument(fixture);
      const response = await postSupersede(fixture, fixture.stackId, documentId);
      expect(response.status).toBe(200);
      expect(Object.keys(response.body).sort()).toEqual([...ANSWER_KEYS].sort());
      expect(response.body).toMatchObject({ outcome: "superseded", documentId });
      expect(response.body.supersededBy).toBe(SUPERSEDED_BY);
      expect(response.body.message).toBe(`Document '${documentId}' superseded`);
      const reading = await readDocument(fixture, documentId);
      expect(reading.instants).toHaveLength(1);
      const instant = reading.instants[0] ?? "";
      expect(response.body.supersededAt).toBe(instant);
      expect(reading.row?.superseded_by).toBe(SUPERSEDED_BY);
      expect(reading.row?.superseded_reason).toBeNull();
      expect(reading.row?.forgotten_at).toBeNull();
      expect(new Date(String(reading.row?.superseded_at)).toISOString()).toBe(instant);
    });
  });
});

describe("the document-supersession route maps the two not-found codes onto 404", () => {
  it("answers 404 with the tool's sentence for a document no row carries", async () => {
    await withKgAxisFixture("document-route-404-doc", async (fixture) => {
      await seedDocument(fixture);
      const before = await storedBytes(fixture);
      const response = await postSupersede(fixture, fixture.stackId, UNKNOWN_DOCUMENT);
      expect(response.status).toBe(404);
      expect(response.body.detail).toBe(`Document '${UNKNOWN_DOCUMENT}' not found`);
      expect(await storedBytes(fixture)).toBe(before);
    });
  });

  it("answers 404 with the tool's sentence for a Stack no row carries", async () => {
    await withKgAxisFixture("document-route-404-stack", async (fixture) => {
      const before = await storedBytes(fixture);
      const response = await postSupersede(fixture, UNKNOWN_STACK, UNKNOWN_DOCUMENT);
      expect(response.status).toBe(404);
      expect(response.body.detail).toBe(
        `Document '${UNKNOWN_DOCUMENT}' was not superseded: ` +
          `Stack '${UNKNOWN_STACK}' not found`,
      );
      expect(await storedBytes(fixture)).toBe(before);
    });
  });
});

describe("the document-supersession route maps already_superseded onto 409", () => {
  it("answers 409 with the tool's sentence on a second supersession", async () => {
    await withKgAxisFixture("document-route-409", async (fixture) => {
      const documentId = await seedDocument(fixture);
      await postSupersede(fixture, fixture.stackId, documentId);
      const before = await storedBytes(fixture);
      const second = await postSupersede(fixture, fixture.stackId, documentId);
      expect(second.status).toBe(409);
      expect(second.body.detail).toBe(`Document '${documentId}' is already superseded`);
      expect(await storedBytes(fixture)).toBe(before);
      expect((await readDocument(fixture, documentId)).instants).toHaveLength(1);
    });
  });
});

describe("a documentId that is not a uuid is a domain refusal, not an internal error", () => {
  it("answers 404 with the tool's sentence for a documentId that is not a uuid", async () => {
    await withKgAxisFixture("document-route-404-malformed", async (fixture) => {
      const before = await storedBytes(fixture);
      const response = await postSupersede(fixture, fixture.stackId, "not-a-uuid");
      const answered = { status: response.status, body: response.body as unknown };
      expect(answered).toEqual({
        status: 404,
        body: { detail: `Document 'not-a-uuid' not found` },
      });
      expect(await storedBytes(fixture)).toBe(before);
    });
  });
});

describe("the document-supersession route refuses path arguments as 422 before the domain", () => {
  it("answers 422 on the path axis for a malformed stackId", async () => {
    await withKgAxisFixture("document-route-422-stack", async (fixture) => {
      const response = await postSupersede(fixture, MALFORMED_STACK, UNKNOWN_DOCUMENT);
      assertIssue(response, "path", "stackId");
    });
  });

  it("answers 422 on the path axis for a blank documentId", async () => {
    await withKgAxisFixture("document-route-422-document", async (fixture) => {
      const before = await storedBytes(fixture);
      const response = await postSupersede(fixture, fixture.stackId, " ");
      assertIssue(response, "path", "documentId");
      expect(await storedBytes(fixture)).toBe(before);
    });
  });
});

/** One malformed body: the key, what to send instead of its value, and whether to omit it. */
interface BadBody {
  readonly key: "supersededBy" | "reason" | "actor";
  readonly sent: unknown;
  readonly omit: boolean;
  readonly id: string;
}

/** The three required body fields, each in its three malformed shapes. */
const BAD_BODIES: readonly BadBody[] = (
  ["supersededBy", "reason", "actor"] as const
).flatMap((key, order) =>
  [
    { sent: undefined, omit: true },
    { sent: 7, omit: false },
    { sent: "   ", omit: false },
  ].map((shape, position) => ({ key, ...shape, id: `${String(order)}${String(position)}` })),
);

describe.each(BAD_BODIES)("a body whose $key is malformed", (bad) => {
  it(`is refused 422 on the body axis, case ${bad.id}`, async () => {
    const slug = `document-route-422-${bad.key.toLowerCase()}-${bad.id}`;
    await withKgAxisFixture(slug, async (fixture) => {
      const documentId = await seedDocument(fixture);
      const before = await storedBytes(fixture);
      const body: Record<string, unknown> = bodyOf();
      if (bad.omit) delete body[bad.key];
      else body[bad.key] = bad.sent;
      const response = await postSupersede(fixture, fixture.stackId, documentId, body);
      assertIssue(response, "body", bad.key);
      expect(await storedBytes(fixture)).toBe(before);
      expect((await readDocument(fixture, documentId)).instants).toHaveLength(0);
    });
  });
});
