/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-relationship-supersession-probes.test.ts
 * @description The independent verifier's durable probes (H1-H7) for the supersession route in T9.
 *
 * ## Why these cases exist beside the route suite
 *
 * They pin what the verifier reached through its own scratch copy and asked to keep: a malformed
 * body refused before the domain, a missing or non-object JSON body answered 422 and never 500, the
 * recorded payload's own keys and marks, an unknown Stack with a non-uuid id answered 404, a malformed
 * path id refused before a blank body (advisory 1), a non-string body value refused on the body
 * axis, and the retire twin's own statuses unchanged. Every refusal asserts the stored bytes of the
 * Stack unchanged.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";
import express, { type Express } from "express";
import request from "supertest";
import { sql } from "drizzle-orm";
import { createEventStore } from "@repo/foundation/graph-events";

import { createRequestTransactionWrapper, type Database } from "../db.js";
import { createRequireApiKey } from "../auth.js";
import { parseConfig } from "../config.js";
import {
  consolidateEntityRows,
  consolidateRelationshipRowsDetailed,
  registerDocumentRow,
} from "../core/document-consolidation.js";
import { edge, node } from "../core/kg-events/shadow-emission-harness.js";
import { bindTenant } from "../core/stack_resolver.js";
import { withKgAxisFixture, type KgAxisFixture } from "../testing/kg-axis-suite.js";
import { createStacksRouter } from "./stacks.js";

const UNKNOWN_RELATIONSHIP = "22222222-2222-4222-8222-222222222222";
const MALFORMED_STACK = "not-a-uuid";
const PROBE_REFERENCE = "claim:probe-replacement";
const PROBE_REASON = "the newer source restates it";
const PROBE_ACTOR = "ana@example.test";
const ANSWER_KEYS = ["message", "outcome", "relationshipId", "supersededAt", "supersededBy"];

/** The `/stacks` router over one handle, as these probes call it. */
function stacksApp(db: Database): Express {
  const app = express();
  app.use(express.json({ strict: false }));
  const router = createStacksRouter({
    wrap: createRequestTransactionWrapper(db),
    apiKey: createRequireApiKey(parseConfig({ AKS_API_KEY: "" })),
  });
  app.use("/stacks", router);
  return app;
}

/** The relationship URL for one Stack and relationship, for the `supersede` or `retire` act. */
function urlFor(stackId: string, relationshipId: string, act = "supersede"): string {
  const encoded = encodeURIComponent(relationshipId);
  return `/stacks/${stackId}/relationships/${encoded}/${act}`;
}

/** The body one accepted supersession sends. */
function bodyOf(): { supersededBy: string; reason: string; actor: string } {
  return { supersededBy: PROBE_REFERENCE, reason: PROBE_REASON, actor: PROBE_ACTOR };
}

/** The two entities and the one forced edge every probe seeds in its Stack. */
const PROBE_NODES = [node("Alpha"), node("Beta")];
const PROBE_EDGE = edge("Alpha", "Beta", "RELATES_TO", {
  polarity: "positive",
  modality: "asserted",
});

/** Seed one live edge in the fixture's Stack through the shipped consolidation path. */
async function plantEdge(fixture: KgAxisFixture): Promise<string> {
  const stackId = fixture.stackId;
  const planted = await fixture.db.transaction(async (tx) => {
    const doc = await registerDocumentRow(tx, {
      stackId,
      source: `probe-supersede/${fixture.slug}/doc.md`,
      title: "doc.md",
      body: "the body",
    });
    const names = await consolidateEntityRows(tx, stackId, doc, PROBE_NODES);
    await consolidateRelationshipRowsDetailed(tx, stackId, [PROBE_EDGE], names);
    const id = (
      await tx.execute<{ id: string }>(sql`
        select id from ontology_relationships
        where stack_id = ${stackId} and type = 'RELATES_TO'`)
    )[0]?.id;
    if (id === undefined) throw new Error("probe seed wrote no relationship row");
    return id;
  });
  return planted;
}

/** The marks one relationship row carries, as the database composes them. */
interface ProbeMarks {
  readonly supersededAt: string | null;
  readonly supersededBy: string | null;
  readonly supersededReason: string | null;
  readonly retiredAt: string | null;
}

/** The marks one relationship row carries, read as one JSON object. */
async function probeMarks(
  fixture: KgAxisFixture,
  relationshipId: string,
): Promise<ProbeMarks | undefined> {
  const [row] = await fixture.client<{ marks: ProbeMarks }[]>`
    select jsonb_build_object(
      'supersededAt', superseded_at, 'supersededBy', superseded_by,
      'supersededReason', superseded_reason, 'retiredAt', retired_at
    ) as marks
    from ontology_relationships
    where stack_id = ${fixture.stackId} and id = ${relationshipId}`;
  return row?.marks;
}

/** The ISO instant of every `EdgeSuperseded` event in this Stack's log. */
async function supersededInstants(fixture: KgAxisFixture): Promise<readonly string[]> {
  const store = createEventStore(fixture.db);
  const log = await store.readFrom<Record<string, unknown>>(fixture.stackId, "kg", "0");
  return log
    .filter((entry) => entry.eventType === "EdgeSuperseded")
    .map((entry) => entry.occurredAt.toISOString());
}

/** A digest of one Stack's graph rows against its log, hashed from both texts here. */
async function digestOf(fixture: KgAxisFixture): Promise<string> {
  const [pair] = await fixture.db.transaction(async (tx) => {
    await bindTenant(tx, fixture.stackId, null);
    return await tx.execute<{ edges: string; log: string }>(sql`
      select
        coalesce((select jsonb_agg(to_jsonb(r) order by r.id) from ontology_relationships r
                  where r.stack_id = ${fixture.stackId}), '[]'::jsonb)::text as edges,
        coalesce((select jsonb_agg(to_jsonb(e) order by e.seq) from public.graph_events e
                  where e.stack_id = ${fixture.stackId}), '[]'::jsonb)::text as log`);
  });
  const held = `${pair?.edges ?? ""}<=>${pair?.log ?? ""}`;
  return createHash("sha256").update(held).digest("hex");
}

describe("H1 — a malformed body on an unknown relationship is refused 422 before the domain", () => {
  it("names the body field, answers no outcome, and leaves the bytes identical", async () => {
    await withKgAxisFixture("probe-h1-blank-reason", async (fixture) => {
      await plantEdge(fixture);
      const before = await digestOf(fixture);
      const url = urlFor(fixture.stackId, UNKNOWN_RELATIONSHIP);
      const response = await request(stacksApp(fixture.db))
        .post(url)
        .send({ ...bodyOf(), reason: "   " });
      expect(response.status).toBe(422);
      const [issue] = (response.body as { detail: readonly Record<string, unknown>[] }).detail;
      expect(issue?.["loc"]).toEqual(["body", "reason"]);
      expect(response.body).not.toHaveProperty("outcome");
      expect(await digestOf(fixture)).toBe(before);
    });
  });
});

/** The body shapes that are not a JSON object, sent with the JSON content type where there is one. */
const MALFORMED_BODIES: readonly (readonly [string, string | undefined])[] = [
  ["missing", undefined],
  ["null", "null"],
  ["string", '"just a string"'],
  ["array", "[1, 2]"],
];

describe("H2 — a missing or non-object JSON body answers 422, never 500", () => {
  it.each(MALFORMED_BODIES)(
    "refuses a %s body with 422 and leaves the bytes identical",
    async (shape, raw) => {
      await withKgAxisFixture(`probe-h2-body-${shape}`, async (fixture) => {
        const relationshipId = await plantEdge(fixture);
        const before = await digestOf(fixture);
        const pending = request(stacksApp(fixture.db)).post(
          urlFor(fixture.stackId, relationshipId),
        );
        const response = await (raw === undefined
          ? pending
          : pending.set("Content-Type", "application/json").send(raw));
        expect(response.status).toBe(422);
        expect(response.body).not.toHaveProperty("outcome");
        expect(await digestOf(fixture)).toBe(before);
      });
    },
  );
});

describe("H3 — the recorded answer carries its five keys and the marks its event dated", () => {
  it("answers 200, the event's instant and the projected instant all agree", async () => {
    await withKgAxisFixture("probe-h3-recorded", async (fixture) => {
      const relationshipId = await plantEdge(fixture);
      const response = await request(stacksApp(fixture.db))
        .post(urlFor(fixture.stackId, relationshipId))
        .send(bodyOf());
      expect(response.status).toBe(200);
      expect(Object.keys(response.body as Record<string, unknown>).sort()).toEqual(
        [...ANSWER_KEYS].sort(),
      );
      const instants = await supersededInstants(fixture);
      expect(instants).toHaveLength(1);
      expect(response.body.supersededAt).toBe(instants[0]);
      const marks = await probeMarks(fixture, relationshipId);
      expect(new Date(String(marks?.supersededAt)).toISOString()).toBe(instants[0]);
      expect(marks?.supersededBy).toBe(PROBE_REFERENCE);
      expect(marks?.supersededReason).toBeNull();
      expect(marks?.retiredAt).toBeNull();
    });
  });
});

describe("H4 — an unknown Stack with a non-uuid relationshipId answers 404", () => {
  it("names the relationship verbatim in detail and leaves the bytes identical", async () => {
    await withKgAxisFixture("probe-h4-unknown-stack-malformed-id", async (fixture) => {
      await plantEdge(fixture);
      const before = await digestOf(fixture);
      const url = urlFor("33333333-3333-4333-8333-333333333333", "not-a-uuid");
      const response = await request(stacksApp(fixture.db)).post(url).send(bodyOf());
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ detail: "Relationship 'not-a-uuid' not found" });
      expect(await digestOf(fixture)).toBe(before);
    });
  });
});

describe("H5 — a malformed path id is refused before a blank body (advisory 1)", () => {
  it("answers 422 on the path axis, names no outcome and leaves the bytes identical", async () => {
    await withKgAxisFixture("probe-h5-path-before-body", async (fixture) => {
      await plantEdge(fixture);
      const before = await digestOf(fixture);
      const url = urlFor(MALFORMED_STACK, UNKNOWN_RELATIONSHIP);
      const response = await request(stacksApp(fixture.db))
        .post(url)
        .send({ supersededBy: " ", reason: " ", actor: " " });
      expect(response.status).toBe(422);
      const [issue] = (response.body as { detail: readonly Record<string, unknown>[] }).detail;
      expect(issue?.["loc"]).toEqual(["path", "stackId"]);
      expect(response.body).not.toHaveProperty("outcome");
      expect(await digestOf(fixture)).toBe(before);
    });
  });
});

describe("H6 — a non-string body value is refused on the body axis", () => {
  it("answers 422 on supersededBy and leaves the bytes identical", async () => {
    await withKgAxisFixture("probe-h6-non-string-body", async (fixture) => {
      const relationshipId = await plantEdge(fixture);
      const before = await digestOf(fixture);
      const response = await request(stacksApp(fixture.db))
        .post(urlFor(fixture.stackId, relationshipId))
        .send({ supersededBy: 42, reason: PROBE_REASON, actor: PROBE_ACTOR });
      expect(response.status).toBe(422);
      const [issue] = (response.body as { detail: readonly Record<string, unknown>[] }).detail;
      expect(issue?.["loc"]).toEqual(["body", "supersededBy"]);
      expect(await digestOf(fixture)).toBe(before);
    });
  });
});

describe("H7 — the retire twin still answers its own statuses unchanged", () => {
  it("answers 200 retired, 409 already retired and 404 for an id no row carries", async () => {
    await withKgAxisFixture("probe-h7-retire-twin", async (fixture) => {
      const relationshipId = await plantEdge(fixture);
      const app = stacksApp(fixture.db);
      const url = urlFor(fixture.stackId, relationshipId, "retire");
      const ground = { reason: PROBE_REASON, actor: PROBE_ACTOR };
      const first = await request(app).post(url).send(ground);
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({ outcome: "retired", relationshipId });
      // The retirement WROTE its mark, so the digest is taken after it: the two refusals below
      // must leave THIS state untouched.
      const retiredBytes = await digestOf(fixture);
      const second = await request(app).post(url).send(ground);
      expect(second.status).toBe(409);
      expect(second.body).toEqual({
        detail: `Relationship '${relationshipId}' is already retired`,
      });
      expect(await digestOf(fixture)).toBe(retiredBytes);
      const unknown = await request(app)
        .post(urlFor(fixture.stackId, UNKNOWN_RELATIONSHIP, "retire"))
        .send(ground);
      expect(unknown.status).toBe(404);
      expect(unknown.body).toEqual({
        detail: `Relationship '${UNKNOWN_RELATIONSHIP}' not found`,
      });
      expect(await digestOf(fixture)).toBe(retiredBytes);
    });
  });
});
