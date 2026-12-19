/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-relationship-supersession.test.ts
 * @description S11 part 3's HTTP half: `POST /stacks/:stackId/relationships/:relationshipId/supersede`
 * answers the MCP tool's own payload unwrapped, with the statuses this repository's routes already
 * use: 200 superseded, 404 unknown Stack or relationship (the tool's own sentence in `detail`), 409
 * already superseded or already retired, 422 malformed path or body argument on the axis that
 * carried it, before the domain is consulted.
 *
 * ## Why every refusal code is exercised through the route
 *
 * The route maps the tool's `reason` onto a status in a switch. A code that lost its `case` would
 * fall through to "not a refusal" and answer 200, reading like a recorded supersession — so each of
 * the four codes has a case here that fails if its branch disappears, and every refusal asserts the
 * stored bytes unchanged.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";
import express, { type Express } from "express";
import request from "supertest";
import { sql } from "drizzle-orm";

import { createRequireApiKey } from "../auth.js";
import { parseConfig } from "../config.js";
import {
  consolidateEntityRows,
  consolidateRelationshipRowsDetailed,
  registerDocumentRow,
} from "../core/document-consolidation.js";
import { edge, node } from "../core/kg-events/shadow-emission-harness.js";
import { bindTenant } from "../core/stack_resolver.js";
import { createRequestTransactionWrapper, type Database } from "../db.js";
import { withKgAxisFixture, type KgAxisFixture } from "../testing/kg-axis-suite.js";
import { createStacksRouter } from "./stacks.js";

const UNKNOWN_RELATIONSHIP = "22222222-2222-4222-8222-222222222222";
const UNKNOWN_STACK = "33333333-3333-4333-8333-333333333333";
const MALFORMED_STACK = "not-a-uuid";
const SUPERSEDED_BY = "claim:beta-relation-v2";
const REASON = "the newer source restates it";
const ACTOR = "ana@example.test";
const SUPERSEDED_KEYS = ["message", "outcome", "relationshipId", "supersededAt", "supersededBy"];

/** The two entities and the one edge every case seeds in its own Stack. */
const SEED_NODES = [node("Alpha"), node("Beta")];
const SEED_EDGES = [
  edge("Alpha", "Beta", "RELATES_TO", { polarity: "positive", modality: "asserted" }),
];

/** The `/stacks` router mounted on the fixture's own handle, which is all these routes read. */
function appFor(db: Database): Express {
  const stackRouter = createStacksRouter({
    wrap: createRequestTransactionWrapper(db),
    apiKey: createRequireApiKey(parseConfig({ AKS_API_KEY: "" })),
  });
  return express()
    .use(express.json({ strict: false }))
    .use("/stacks", stackRouter);
}

/** The relationship URL for one Stack and relationship, for the `retire` or `supersede` act. */
function relationshipUrl(stackId: string, relationshipId: string, act: string): string {
  return `/stacks/${stackId}/relationships/${encodeURIComponent(relationshipId)}/${act}`;
}

/** The body one accepted supersession sends. */
function supersedeBody(): { supersededBy: string; reason: string; actor: string } {
  return { supersededBy: SUPERSEDED_BY, reason: REASON, actor: ACTOR };
}

/** Seed one event-sourced live edge in the fixture's own Stack and answer its row id. */
async function seedEdge(fixture: KgAxisFixture): Promise<string> {
  return await fixture.db.transaction(async (tx) => {
    const documentId = await registerDocumentRow(tx, {
      source: `kg-supersede-route/${fixture.stackId}/doc.md`,
      stackId: fixture.stackId,
      body: "the body",
      title: "doc.md",
    });
    const names = await consolidateEntityRows(tx, fixture.stackId, documentId, SEED_NODES);
    await consolidateRelationshipRowsDetailed(tx, fixture.stackId, SEED_EDGES, names);
    const rows = await tx.execute<{ id: string }>(sql`
      select id from ontology_relationships
      where stack_id = ${fixture.stackId} and type = 'RELATES_TO'`);
    const id = rows[0]?.id;
    if (id === undefined) throw new Error("supersede route seed: no relationship row");
    return id;
  });
}

/** The marks one relationship row carries, read from the table. */
interface RowMarks {
  readonly retired_at: string | null;
  readonly superseded_at: string | null;
  readonly superseded_by: string | null;
  readonly superseded_reason: string | null;
}

/** One relationship row's marks, read from the table. */
async function marksOf(fixture: KgAxisFixture, relationshipId: string): Promise<RowMarks | undefined> {
  const rows = await fixture.client<RowMarks[]>`
    select retired_at::text as retired_at, superseded_at::text as superseded_at,
           superseded_by, superseded_reason
    from ontology_relationships
    where stack_id = ${fixture.stackId} and id = ${relationshipId}`;
  return rows[0];
}

/** Every `EdgeSuperseded` event this Stack's log holds, as its own ISO instant. */
async function supersessionInstants(fixture: KgAxisFixture): Promise<readonly string[]> {
  const rows = await fixture.client<{ occurred_at: string }[]>`
    select occurred_at::text as occurred_at from public.graph_events
    where stack_id = ${fixture.stackId} and event_type = 'EdgeSuperseded'
    order by seq`;
  return rows.map((row) => new Date(row.occurred_at).toISOString());
}

/** A digest over the graph rows and the log one Stack holds, read in ONE statement. */
async function storedBytes(fixture: KgAxisFixture): Promise<string> {
  const text = await fixture.db.transaction(async (tx) => {
    await bindTenant(tx, fixture.stackId, null);
    const [row] = await tx.execute<{ held: string }>(sql`
      select coalesce(string_agg(held, '|' order by kind, key), '') as held from (
        select 'edge' as kind, r.id::text as key, to_jsonb(r)::text as held
        from ontology_relationships r where r.stack_id = ${fixture.stackId}
        union all
        select 'event' as kind, e.seq::text as key, to_jsonb(e)::text as held
        from public.graph_events e where e.stack_id = ${fixture.stackId}
      ) rows`);
    return row?.held ?? "";
  });
  return createHash("sha256").update(text).digest("hex");
}

/** Assert the router's 422 envelope and the axis field one malformed argument names. */
function expectIssue(response: request.Response, axis: string, field: string): void {
  expect(response.status).toBe(422);
  const [issue] = (response.body as { detail: readonly Record<string, unknown>[] }).detail;
  expect(issue?.["loc"]).toEqual([axis, field]);
  expect(response.body).not.toHaveProperty("outcome");
}

describe("the supersession route answers the tool's own payload", () => {
  it("answers 200 with the unwrapped payload and projects the two marks", async () => {
    await withKgAxisFixture("supersede-route-ok", async (fixture) => {
      const relationshipId = await seedEdge(fixture);
      const url = relationshipUrl(fixture.stackId, relationshipId, "supersede");
      const response = await request(appFor(fixture.db)).post(url).send(supersedeBody());
      expect(response.status).toBe(200);
      expect(Object.keys(response.body).sort()).toEqual([...SUPERSEDED_KEYS].sort());
      expect(response.body).toMatchObject({
        outcome: "superseded",
        relationshipId,
        supersededBy: SUPERSEDED_BY,
        message: `Relationship '${relationshipId}' superseded`,
      });
      const instants = await supersessionInstants(fixture);
      expect(instants).toHaveLength(1);
      const instant = instants[0];
      expect(response.body.supersededAt).toBe(instant);
      const marks = await marksOf(fixture, relationshipId);
      expect(marks).toBeDefined();
      expect(marks?.superseded_by).toBe(SUPERSEDED_BY);
      expect(marks?.superseded_reason).toBeNull();
      expect(marks?.retired_at).toBeNull();
      expect(new Date(String(marks?.superseded_at)).toISOString()).toBe(instant);
    });
  });
});

describe("the supersession route maps the two not-found codes onto 404", () => {
  it("answers 404 with the tool's sentence for a relationship no row carries", async () => {
    await withKgAxisFixture("supersede-route-404-edge", async (fixture) => {
      await seedEdge(fixture);
      const before = await storedBytes(fixture);
      const url = relationshipUrl(fixture.stackId, UNKNOWN_RELATIONSHIP, "supersede");
      const response = await request(appFor(fixture.db)).post(url).send(supersedeBody());
      expect(response.status).toBe(404);
      expect(response.body.detail).toBe(`Relationship '${UNKNOWN_RELATIONSHIP}' not found`);
      expect(await storedBytes(fixture)).toBe(before);
    });
  });

  it("answers 404 with the tool's sentence for a Stack no row carries", async () => {
    await withKgAxisFixture("supersede-route-404-stack", async (fixture) => {
      const before = await storedBytes(fixture);
      const app = appFor(fixture.db);
      const url = relationshipUrl(UNKNOWN_STACK, UNKNOWN_RELATIONSHIP, "supersede");
      const response = await request(app).post(url).send(supersedeBody());
      expect(response.status).toBe(404);
      expect(response.body.detail).toBe(
        `Relationship '${UNKNOWN_RELATIONSHIP}' was not superseded: ` +
          `Stack '${UNKNOWN_STACK}' not found`,
      );
      expect(await storedBytes(fixture)).toBe(before);
    });
  });
});

describe("the supersession route maps the two already-marked codes onto 409", () => {
  it("answers 409 with the tool's sentence on a second supersession", async () => {
    await withKgAxisFixture("supersede-route-409-superseded", async (fixture) => {
      const relationshipId = await seedEdge(fixture);
      const app = appFor(fixture.db);
      const url = relationshipUrl(fixture.stackId, relationshipId, "supersede");
      await request(app).post(url).send(supersedeBody()).expect(200);
      const before = await storedBytes(fixture);
      const second = await request(app).post(url).send(supersedeBody());
      expect(second.status).toBe(409);
      expect(second.body.detail).toBe(`Relationship '${relationshipId}' is already superseded`);
      expect(await storedBytes(fixture)).toBe(before);
      expect(await supersessionInstants(fixture)).toHaveLength(1);
    });
  });

  it("answers 409 with the tool's sentence for an edge already retired", async () => {
    await withKgAxisFixture("supersede-route-409-retired", async (fixture) => {
      const relationshipId = await seedEdge(fixture);
      const app = appFor(fixture.db);
      await request(app)
        .post(relationshipUrl(fixture.stackId, relationshipId, "retire"))
        .send({ reason: "the fixture retired this edge first", actor: "supersede-route@example.test" })
        .expect(200);
      const before = await storedBytes(fixture);
      const response = await request(app)
        .post(relationshipUrl(fixture.stackId, relationshipId, "supersede"))
        .send(supersedeBody());
      expect(response.status).toBe(409);
      expect(response.body.detail).toBe(`Relationship '${relationshipId}' is already retired`);
      expect(await storedBytes(fixture)).toBe(before);
      expect(await supersessionInstants(fixture)).toHaveLength(0);
    });
  });
});

describe("a relationshipId that is not a uuid is a domain refusal, not an internal error", () => {
  it("answers 404 with the tool's sentence for a relationshipId that is not a uuid", async () => {
    await withKgAxisFixture("supersede-route-404-malformed-id", async (fixture) => {
      const before = await storedBytes(fixture);
      const response = await request(appFor(fixture.db))
        .post(relationshipUrl(fixture.stackId, "not-a-uuid", "supersede"))
        .send(supersedeBody());
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ detail: `Relationship 'not-a-uuid' not found` });
      expect(await storedBytes(fixture)).toBe(before);
    });
  });
});

describe("the supersession route refuses path arguments as 422 before the domain", () => {
  it("answers 422 on the path axis for a malformed stackId", async () => {
    await withKgAxisFixture("supersede-route-422-stack", async (fixture) => {
      const url = relationshipUrl(MALFORMED_STACK, UNKNOWN_RELATIONSHIP, "supersede");
      const response = await request(appFor(fixture.db)).post(url).send(supersedeBody());
      expectIssue(response, "path", "stackId");
    });
  });

  it("answers 422 on the path axis for a blank relationshipId", async () => {
    await withKgAxisFixture("supersede-route-422-relationship", async (fixture) => {
      const before = await storedBytes(fixture);
      const response = await request(appFor(fixture.db))
        .post(relationshipUrl(fixture.stackId, " ", "supersede"))
        .send(supersedeBody());
      expectIssue(response, "path", "relationshipId");
      const [issue] = (response.body as { detail: readonly Record<string, unknown>[] }).detail;
      expect(issue?.["msg"]).toBe("String should match pattern '\\S'");
      expect(await storedBytes(fixture)).toBe(before);
    });
  });
});

/** The three required body fields of a supersession. */
const BODY_FIELDS = ["supersededBy", "reason", "actor"] as const;

/** The three malformed shapes one body field answers. */
const BODY_SHAPES: readonly (readonly [string, unknown])[] = [
  ["missing", undefined],
  ["non-string", 7],
  ["blank", "   "],
];

const BODY_REFUSALS = BODY_FIELDS.flatMap((field) =>
  BODY_SHAPES.map(([shape, value]) => [field, shape, value] as const),
);

describe.each(BODY_REFUSALS)("a %s %s body argument", (field, shape, value) => {
  it("is refused 422 on the body axis with the bytes and the log unchanged", async () => {
    const slug = `supersede-route-422-body-${field.toLowerCase()}-${shape}`;
    await withKgAxisFixture(slug, async (fixture) => {
      const relationshipId = await seedEdge(fixture);
      const before = await storedBytes(fixture);
      const body: Record<string, unknown> = supersedeBody();
      if (shape === "missing") delete body[field];
      else body[field] = value;
      const response = await request(appFor(fixture.db))
        .post(relationshipUrl(fixture.stackId, relationshipId, "supersede"))
        .send(body);
      expect(response.status).toBe(422);
      const [issue] = (response.body as { detail: readonly Record<string, unknown>[] }).detail;
      expect(issue?.["loc"]).toEqual(["body", field]);
      expect(await storedBytes(fixture)).toBe(before);
      expect(await supersessionInstants(fixture)).toHaveLength(0);
    });
  });
});
