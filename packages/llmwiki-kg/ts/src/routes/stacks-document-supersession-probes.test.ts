/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-document-supersession-probes.test.ts
 * @description The independent verifier's durable probes (H1-H6) for the HTTP twin of
 * `supersede_document` in T10, S12.
 *
 * ## Why these cases exist beside the route suite
 *
 * They pin what the verifier reached through its own scratch copy and asked to keep: the recorded
 * payload's own keys and the marks its event dated, a missing or non-object JSON body answered 422
 * and never 500, the three 422 axes (body, path document id, and the path axis winning over a blank
 * body — an advisory the route suite's malformed-Stack case had left unmeasured), the 404 pair and
 * the 409 that follows a 200, the SQL-leak lesson on the HTTP axis, and an uppercase uuid. Every
 * refusal asserts the Stack's stored bytes unchanged.
 */
import { createHash } from "node:crypto";

import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { createRequireApiKey } from "../auth.js";
import { parseConfig } from "../config.js";
import {
  consolidateEntityRows as consolidateEntities,
  consolidateRelationshipRowsDetailed as consolidateRelationships,
  registerDocumentRow as registerDocument,
} from "../core/document-consolidation.js";
import { edge, node } from "../core/kg-events/shadow-emission-harness.js";
import { createRequestTransactionWrapper } from "../db.js";
import { withKgAxisFixture, type KgAxisFixture } from "../testing/kg-axis-suite.js";
import { createStacksRouter } from "./stacks.js";

const UNKNOWN_DOCUMENT = "44444444-4444-4444-8444-444444444444";
const UNKNOWN_STACK = "55555555-5555-4555-8555-555555555555";
const MALFORMED_STACK = "not-a-uuid";
const REFERENCE = "source:corrected-paragraph-v2";
const REASON = "the corrected source restates the paragraph";
const ACTOR = "ana@example.test";
const ANSWER_KEYS = ["documentId", "message", "outcome", "supersededAt", "supersededBy"];

/** The sentinel that sends NO body at all. */
const NO_BODY = Symbol("no body");

/** The body one accepted supersession carries. */
function groundBody(): Record<string, unknown> {
  return { supersededBy: REFERENCE, reason: REASON, actor: ACTOR };
}

/** The supersede URL of one document inside one Stack. */
function urlOf(stackId: string, documentId: string): string {
  const encoded = encodeURIComponent(documentId);
  return `/stacks/${stackId}/documents/${encoded}/supersede`;
}

/**
 * POST one probe request to the `/stacks` router mounted on the fixture's own handle.
 *
 * A STRING payload is sent verbatim with the JSON content type, so the probe can offer bodies that
 * are not a JSON object; `NO_BODY` sends no body at all.
 */
async function postTo(
  fixture: KgAxisFixture,
  url: string,
  payload: unknown = groundBody(),
): Promise<request.Response> {
  const app = express();
  app.use(express.json({ strict: false }));
  const router = createStacksRouter({
    wrap: createRequestTransactionWrapper(fixture.db),
    apiKey: createRequireApiKey(parseConfig({ AKS_API_KEY: "" })),
  });
  app.use("/stacks", router);
  const pending = request(app).post(url);
  if (payload === NO_BODY) return await pending;
  if (typeof payload === "string") {
    return await pending.set("Content-Type", "application/json").send(payload);
  }
  return await pending.send(payload as object);
}

/** Register one document with two entities and one relationship in the fixture's own Stack. */
async function seedRow(fixture: KgAxisFixture): Promise<string> {
  const stackId = fixture.stackId;
  return await fixture.db.transaction(async (tx) => {
    const documentId = await registerDocument(tx, {
      source: `probe-document/${stackId}/doc.md`,
      stackId,
      body: "the probe body",
      title: "doc.md",
    });
    const names = await consolidateEntities(tx, stackId, documentId, [
      node("Alpha"),
      node("Beta"),
    ]);
    await consolidateRelationships(
      tx,
      stackId,
      [edge("Alpha", "Beta", "RELATES_TO", { polarity: "positive", modality: "asserted" })],
      names,
    );
    return documentId;
  });
}

/** A sha256 over every document row, relationship row and log event of one Stack. */
async function digestOf(fixture: KgAxisFixture): Promise<string> {
  const [row] = await fixture.client<{ documents: string; claims: string; log: string }[]>`
    select
      coalesce((select jsonb_agg(to_jsonb(document) order by document.id) from stack_documents document
                where document.stack_id = ${fixture.stackId}), '[]'::jsonb)::text as documents,
      coalesce((select jsonb_agg(to_jsonb(claim) order by claim.id) from ontology_relationships claim
                where claim.stack_id = ${fixture.stackId}), '[]'::jsonb)::text as claims,
      coalesce((select jsonb_agg(to_jsonb(entry) order by entry.seq) from public.graph_events entry
                where entry.stack_id = ${fixture.stackId}), '[]'::jsonb)::text as log`;
  const held = `${row?.documents ?? ""}<=>${row?.claims ?? ""}<=>${row?.log ?? ""}`;
  return createHash("sha256").update(held).digest("hex");
}

/** One document row's three marks, as the table spells them. */
interface RowMarks {
  readonly superseded_at: string | null;
  readonly superseded_by: string | null;
  readonly superseded_reason: string | null;
}

/** The row's marks plus the ISO instants of every `DocumentSuperseded` event, ordered by seq. */
interface Look {
  readonly marks: RowMarks | undefined;
  readonly instants: readonly string[];
}

/** Read one document row's marks and the stack's supersession instants. */
async function lookOf(fixture: KgAxisFixture, documentId: string): Promise<Look> {
  const [marks] = await fixture.client<RowMarks[]>`
    select superseded_at::text as superseded_at, superseded_by, superseded_reason
    from stack_documents where stack_id = ${fixture.stackId} and id = ${documentId}`;
  const events = await fixture.client<{ at: string }[]>`
    select occurred_at::text as at from public.graph_events
    where stack_id = ${fixture.stackId} and event_type = 'DocumentSuperseded' order by seq`;
  return {
    marks,
    instants: events.map((event) => new Date(event.at).toISOString()),
  };
}

/** The first issue of a 422 envelope, with the axis it names asserted. */
function issueOf(
  response: request.Response,
  axis: string,
  field: string,
): Record<string, unknown> | undefined {
  expect(response.status).toBe(422);
  const detail = (response.body as { detail: readonly Record<string, unknown>[] }).detail;
  const issue = detail[0];
  expect(issue?.["loc"]).toEqual([axis, field]);
  expect(response.body).not.toHaveProperty("outcome");
  return issue;
}

describe("H1 — the route answers 200 with the five keys and the marks its event dated", () => {
  it("returns the payload, one event instant and the row's mark from that instant", async () => {
    await withKgAxisFixture("probe-h1-recorded", async (fixture) => {
      const documentId = await seedRow(fixture);
      const response = await postTo(fixture, urlOf(fixture.stackId, documentId));
      expect(response.status, "a recorded supersession answers 200").toBe(200);
      const answered = Object.keys(response.body as Record<string, unknown>);
      expect(answered.sort()).toEqual([...ANSWER_KEYS].sort());
      const look = await lookOf(fixture, documentId);
      expect(look.instants).toHaveLength(1);
      const instant = look.instants[0] ?? "";
      expect(response.body.supersededAt).toBe(instant);
      expect(look.marks?.superseded_by).toBe(REFERENCE);
      expect(look.marks?.superseded_reason).toBeNull();
      expect(new Date(String(look.marks?.superseded_at)).toISOString()).toBe(instant);
    });
  });
});

describe("H2 — a missing or non-object JSON body answers 422, never 500", () => {
  it("refuses all four shapes with 422, no outcome and the stored bytes unchanged", async () => {
    const shapes: readonly (readonly [string, unknown])[] = [
      ["missing", NO_BODY],
      ["null", "null"],
      ["string", '"just a string"'],
      ["array", "[1, 2]"],
    ];
    for (const [shape, payload] of shapes) {
      await withKgAxisFixture(`probe-h2-${shape}`, async (fixture) => {
        const documentId = await seedRow(fixture);
        const before = await digestOf(fixture);
        const response = await postTo(fixture, urlOf(fixture.stackId, documentId), payload);
        expect(response.status, shape).toBe(422);
        expect(response.body).not.toHaveProperty("outcome");
        expect(await digestOf(fixture)).toBe(before);
        expect((await lookOf(fixture, documentId)).instants).toHaveLength(0);
      });
    }
  });
});

describe("H3 — each malformed argument is refused 422 on the axis that carried it", () => {
  it("refuses a blank reason on an UNKNOWN document on the body axis", async () => {
    await withKgAxisFixture("probe-h3-body-reason", async (fixture) => {
      await seedRow(fixture);
      const before = await digestOf(fixture);
      const url = urlOf(fixture.stackId, UNKNOWN_DOCUMENT);
      const response = await postTo(fixture, url, { ...groundBody(), reason: "   " });
      issueOf(response, "body", "reason");
      expect(await digestOf(fixture)).toBe(before);
    });
  });

  it("refuses a blank document path id on the path axis", async () => {
    await withKgAxisFixture("probe-h3-path-document", async (fixture) => {
      await seedRow(fixture);
      const before = await digestOf(fixture);
      const response = await postTo(fixture, urlOf(fixture.stackId, " "));
      issueOf(response, "path", "documentId");
      expect(await digestOf(fixture)).toBe(before);
    });
  });

  it("prefers the path axis over a blank body actor on a malformed stackId", async () => {
    await withKgAxisFixture("probe-h3-path-before-body", async (fixture) => {
      await seedRow(fixture);
      const before = await digestOf(fixture);
      const url = urlOf(MALFORMED_STACK, UNKNOWN_DOCUMENT);
      const response = await postTo(fixture, url, {
        supersededBy: " ",
        reason: " ",
        actor: " ",
      });
      issueOf(response, "path", "stackId");
      expect(await digestOf(fixture)).toBe(before);
    });
  });
});

describe("H4 — the 404 pair and the 409 that follows a recorded supersession", () => {
  it("answers 404 for an absent document and an unknown Stack, then 200, then 409", async () => {
    await withKgAxisFixture("probe-h4-statuses", async (fixture) => {
      const documentId = await seedRow(fixture);
      const before = await digestOf(fixture);
      const absent = await postTo(fixture, urlOf(fixture.stackId, UNKNOWN_DOCUMENT));
      expect(absent.status).toBe(404);
      expect(absent.body).toEqual({ detail: `Document '${UNKNOWN_DOCUMENT}' not found` });
      const unknownStack = await postTo(fixture, urlOf(UNKNOWN_STACK, UNKNOWN_DOCUMENT));
      expect(unknownStack.status).toBe(404);
      expect(unknownStack.body).toEqual({
        detail:
          `Document '${UNKNOWN_DOCUMENT}' was not superseded: ` +
          `Stack '${UNKNOWN_STACK}' not found`,
      });
      expect(await digestOf(fixture)).toBe(before);
      const recorded = await postTo(fixture, urlOf(fixture.stackId, documentId));
      expect(recorded.status).toBe(200);
      const afterRecord = await digestOf(fixture);
      const second = await postTo(fixture, urlOf(fixture.stackId, documentId));
      expect(second.status).toBe(409);
      expect(second.body).toEqual({
        detail: `Document '${documentId}' is already superseded`,
      });
      expect(await digestOf(fixture)).toBe(afterRecord);
      expect((await lookOf(fixture, documentId)).instants).toHaveLength(1);
    });
  });
});

describe("H5 — a non-uuid document id is a domain refusal on the HTTP axis too", () => {
  it("answers 404 with the tool's sentence and leaves the stored bytes unchanged", async () => {
    await withKgAxisFixture("probe-h5-malformed-id", async (fixture) => {
      await seedRow(fixture);
      const before = await digestOf(fixture);
      const response = await postTo(fixture, urlOf(fixture.stackId, "not-a-uuid"));
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ detail: "Document 'not-a-uuid' not found" });
      expect(await digestOf(fixture)).toBe(before);
    });
  });
});

describe("H6 — an uppercase uuid is answered 200 and marks the row", () => {
  it("records the supersession for the uppercased id and keeps one event", async () => {
    await withKgAxisFixture("probe-h6-uppercase", async (fixture) => {
      const documentId = await seedRow(fixture);
      const shouted = documentId.toUpperCase();
      const response = await postTo(fixture, urlOf(fixture.stackId.toUpperCase(), shouted));
      expect(response.status).toBe(200);
      expect(response.body.outcome).toBe("superseded");
      const look = await lookOf(fixture, documentId);
      expect(look.instants).toHaveLength(1);
      expect(look.marks?.superseded_by).toBe(REFERENCE);
      expect(look.marks?.superseded_at).not.toBeNull();
    });
  });
});
