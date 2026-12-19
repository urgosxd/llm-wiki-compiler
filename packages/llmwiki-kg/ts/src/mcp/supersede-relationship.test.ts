/**
 * @file packages/llmwiki-kg/ts/src/mcp/supersede-relationship.test.ts
 * @description S11 part 3: `supersede_relationship` marks one live relationship row REPLACED by EVENT.
 *
 * ## Why the log and the row are both witnesses
 *
 * A supersession is a mark, never a delete: `supersede_relationship` appends ONE `EdgeSuperseded`
 * event carrying the row's five-part identity plus the reference, the reason and the actor, and the
 * single projector writes `superseded_at` and `superseded_by` from the fold while `superseded_reason`
 * stays unwritten. So every accepted call asserts the appended event's payload, the payload's
 * `supersededAt` against the event's own `occurredAt`, and the surviving row's marks; a refusal
 * asserts the exact sentence AND a digest over `ontology_relationships` plus `public.graph_events`
 * unchanged, because "nothing was written" is a claim about bytes and not about a status code.
 */
import { createHash } from "node:crypto";

import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { describe, expect, it } from "vitest";
import { createEventStore } from "@repo/foundation/graph-events";

import { edge, node, shadowDriver } from "../core/kg-events/shadow-emission-harness.js";
import { connectMcpClient, payloadOf, textOf } from "../mcp-harness.js";
import { freshDatabaseUrl } from "../schema-open-classification-harness.js";
import { withKgAxisFixture, type KgAxisFixture } from "../testing/kg-axis-suite.js";

const TOOL = "supersede_relationship";
const UNKNOWN_RELATIONSHIP = "22222222-2222-4222-8222-222222222222";
const UNKNOWN_STACK = "33333333-3333-4333-8333-333333333333";
const SUPERSEDED_BY = "claim:beta-relation-v2";
const REASON = "the newer source restates it";
const ACTOR = "ana@example.test";
const SUPERSEDED_KEYS = ["message", "outcome", "relationshipId", "supersededAt", "supersededBy"];

/** One relationship row's marks, read from the table. */
interface RowMarks {
  readonly retired_at: string | null;
  readonly superseded_at: string | null;
  readonly superseded_by: string | null;
  readonly superseded_reason: string | null;
}

/** One fixture Stack with a live edge, its row id and a connected client. */
interface SupersedeCase {
  readonly client: Client;
  readonly fixture: KgAxisFixture;
  readonly relationshipId: string;
}

/** Seed one live edge through the shipped consolidation path, in the fixture's own Stack. */
async function seedEdge(fixture: KgAxisFixture): Promise<string> {
  await shadowDriver(freshDatabaseUrl()).writeDocument(fixture.stackId, {
    label: "supersede-doc",
    nodes: [node("Alpha"), node("Beta")],
    edges: [edge("Alpha", "Beta", "RELATES_TO", { polarity: "positive", modality: "asserted" })],
  });
  const [row] = await fixture.client<{ id: string }[]>`
    select id from ontology_relationships
    where stack_id = ${fixture.stackId} and type = 'RELATES_TO'`;
  if (row === undefined) throw new Error("the supersede seed wrote no relationship");
  return row.id;
}

/** One relationship row's marks, read from the table. */
async function rowMarks(
  fixture: KgAxisFixture,
  relationshipId: string,
): Promise<RowMarks | undefined> {
  const rows = await fixture.client<RowMarks[]>`
    select retired_at::text as retired_at, superseded_at::text as superseded_at,
           superseded_by, superseded_reason
    from ontology_relationships
    where stack_id = ${fixture.stackId} and id = ${relationshipId}`;
  return rows[0];
}

/** Every event in one Stack's log, in log order. */
async function logOf(fixture: KgAxisFixture) {
  const store = createEventStore(fixture.db);
  return await store.readFrom<Record<string, unknown>>(fixture.stackId, "kg", "0");
}

/** Every `EdgeSuperseded` event in one Stack's log. */
async function supersessionEvents(fixture: KgAxisFixture) {
  return (await logOf(fixture)).filter((event) => event.eventType === "EdgeSuperseded");
}

/** The full argument object one accepted call sends. */
function supersedeArgs(stackId: string, relationshipId: string): Record<string, unknown> {
  return { stackId, relationshipId, supersededBy: SUPERSEDED_BY, reason: REASON, actor: ACTOR };
}

/** One tool call over the real MCP transport, decoded as its JSON payload. */
async function supersede(
  client: Client,
  stackId: string,
  relationshipId: string,
): Promise<Record<string, unknown>> {
  const answer = await client.callTool({
    name: TOOL,
    arguments: supersedeArgs(stackId, relationshipId),
  });
  return payloadOf(answer) as Record<string, unknown>;
}

/** One refusal payload asserted by all four parts, so every case states the exact sentence. */
function expectRefusal(
  answer: Record<string, unknown>,
  relationshipId: string,
  reason: string,
  message: string,
): void {
  expect(answer).toEqual({ outcome: "refused", relationshipId, reason, message });
}

/** A digest over the graph rows and the log one Stack holds, as the fixture's own read. */
async function storedBytes(fixture: KgAxisFixture): Promise<string> {
  const [row] = await fixture.client<{ digest: string }[]>`
    select md5(
      coalesce((select jsonb_agg(to_jsonb(r) order by r.id) from ontology_relationships r
                where r.stack_id = ${fixture.stackId}), '[]'::jsonb)::text
      || '|' ||
      coalesce((select jsonb_agg(to_jsonb(e) order by e.seq) from public.graph_events e
                where e.stack_id = ${fixture.stackId}), '[]'::jsonb)::text
    ) as digest`;
  return createHash("sha256").update(row?.digest ?? "").digest("hex");
}

/** One fixture Stack with a live edge and a connected client, closed on every path. */
async function withSupersede(
  slug: string,
  work: (context: SupersedeCase) => Promise<void>,
): Promise<void> {
  await withKgAxisFixture(slug, async (fixture) => {
    const relationshipId = await seedEdge(fixture);
    const mcp = await connectMcpClient({ database: fixture.db }, slug);
    try {
      await work({ client: mcp.client, fixture, relationshipId });
    } finally {
      await mcp.close();
    }
  });
}

describe("superseding a live edge appends ONE EdgeSuperseded event and projects the mark", () => {
  it("carries the identity and the ground, dates superseded_at by the event, and keeps the row", async () => {
    await withSupersede("supersede-live", async ({ client, fixture, relationshipId }) => {
      const answer = await supersede(client, fixture.stackId, relationshipId);
      expect(Object.keys(answer).sort()).toEqual([...SUPERSEDED_KEYS].sort());
      expect(answer).toMatchObject({
        outcome: "superseded",
        relationshipId,
        supersededBy: SUPERSEDED_BY,
        message: `Relationship '${relationshipId}' superseded`,
      });
      const events = await supersessionEvents(fixture);
      expect(events).toHaveLength(1);
      const event = events[0];
      expect(event?.payload).toEqual({
        eventType: "EdgeSuperseded",
        from: "alpha",
        to: "beta",
        type: "RELATES_TO",
        polarity: "positive",
        modality: "asserted",
        supersededBy: SUPERSEDED_BY,
        reason: REASON,
        actor: ACTOR,
      });
      const instant = event?.occurredAt.toISOString();
      expect(answer["supersededAt"]).toBe(instant);
      const marks = await rowMarks(fixture, relationshipId);
      expect(marks).toBeDefined();
      expect(new Date(String(marks?.superseded_at)).toISOString()).toBe(instant);
      expect(marks?.superseded_by).toBe(SUPERSEDED_BY);
      expect(marks?.superseded_reason).toBeNull();
      expect(marks?.retired_at).toBeNull();
    });
  });
});

describe("a relationship id no row of the Stack carries is refused with nothing written", () => {
  it("answers edge_not_found, leaves the digest identical and appends zero events", async () => {
    await withSupersede("supersede-unknown", async ({ client, fixture }) => {
      const before = await storedBytes(fixture);
      const eventsBefore = (await logOf(fixture)).length;
      const answer = await supersede(client, fixture.stackId, UNKNOWN_RELATIONSHIP);
      expectRefusal(
        answer,
        UNKNOWN_RELATIONSHIP,
        "edge_not_found",
        `Relationship '${UNKNOWN_RELATIONSHIP}' not found`,
      );
      expect(await storedBytes(fixture)).toBe(before);
      expect(await logOf(fixture)).toHaveLength(eventsBefore);
      expect(await supersessionEvents(fixture)).toHaveLength(0);
    });
  });
});

describe("a relationshipId that is not a uuid is a domain refusal, not a database error", () => {
  it("answers edge_not_found, leaves the digest identical and appends zero events", async () => {
    await withSupersede("supersede-malformed-id", async ({ client, fixture }) => {
      const before = await storedBytes(fixture);
      const answer = await supersede(client, fixture.stackId, "not-a-uuid");
      expectRefusal(
        answer,
        "not-a-uuid",
        "edge_not_found",
        `Relationship 'not-a-uuid' not found`,
      );
      expect(await storedBytes(fixture)).toBe(before);
      expect(await supersessionEvents(fixture)).toHaveLength(0);
    });
  });

  it("keeps a whitespace-padded uuid verbatim in the edge_not_found sentence", async () => {
    await withSupersede("supersede-padded-id", async ({ client, fixture, relationshipId }) => {
      const padded = `  ${relationshipId}  `;
      const before = await storedBytes(fixture);
      const answer = await supersede(client, fixture.stackId, padded);
      expectRefusal(
        answer,
        padded,
        "edge_not_found",
        `Relationship '${padded}' not found`,
      );
      expect(await storedBytes(fixture)).toBe(before);
      expect(await supersessionEvents(fixture)).toHaveLength(0);
    });
  });
});

describe("a Stack id no row carries is refused as stack_not_found", () => {
  it("names the relationship in the refusal and writes nothing", async () => {
    await withSupersede("supersede-unknown-stack", async ({ client, fixture, relationshipId }) => {
      const before = await storedBytes(fixture);
      const answer = await supersede(client, UNKNOWN_STACK, relationshipId);
      expectRefusal(
        answer,
        relationshipId,
        "stack_not_found",
        `Relationship '${relationshipId}' was not superseded: Stack '${UNKNOWN_STACK}' not found`,
      );
      expect(await storedBytes(fixture)).toBe(before);
      expect(await supersessionEvents(fixture)).toHaveLength(0);
    });
  });
});

describe("a second supersession is refused and leaves the first mark and its single event", () => {
  it("answers already_superseded, keeps ONE event, and leaves the bytes identical", async () => {
    await withSupersede("supersede-second", async ({ client, fixture, relationshipId }) => {
      await supersede(client, fixture.stackId, relationshipId);
      const before = await storedBytes(fixture);
      const second = await supersede(client, fixture.stackId, relationshipId);
      expectRefusal(
        second,
        relationshipId,
        "already_superseded",
        `Relationship '${relationshipId}' is already superseded`,
      );
      expect(await storedBytes(fixture)).toBe(before);
      expect(await supersessionEvents(fixture)).toHaveLength(1);
    });
  });
});

describe("an edge that is already retired is refused already_retired", () => {
  it("answers already_retired, appends no supersession event and leaves the bytes identical", async () => {
    await withSupersede("supersede-retired", async ({ client, fixture, relationshipId }) => {
      const retired = await client.callTool({
        name: "retire_relationship",
        arguments: {
          stackId: fixture.stackId,
          relationshipId,
          reason: "the fixture retired this edge to set up the case",
          actor: "supersede-probe@example.test",
        },
      });
      expect(payloadOf(retired)).toMatchObject({ outcome: "retired" });
      const before = await storedBytes(fixture);
      const answer = await supersede(client, fixture.stackId, relationshipId);
      expectRefusal(
        answer,
        relationshipId,
        "already_retired",
        `Relationship '${relationshipId}' is already retired`,
      );
      expect(await storedBytes(fixture)).toBe(before);
      expect(await supersessionEvents(fixture)).toHaveLength(0);
      const marks = await rowMarks(fixture, relationshipId);
      expect(marks?.superseded_at).toBeNull();
      expect(marks?.retired_at).not.toBeNull();
    });
  });
});

/** The four text fields the tool owns, in the order it checks them. */
const REQUIRED_FIELDS = ["relationshipId", "supersededBy", "reason", "actor"] as const;

/** The three argument shapes one field answers, each with the tail of its exact sentence. */
const FIELD_SHAPES: readonly (readonly [string, unknown, string])[] = [
  ["missing", undefined, "must be provided"],
  ["non-string", 7, "must be a string"],
  ["blank", "   ", "must not be blank"],
];

const ARGUMENT_REFUSALS = REQUIRED_FIELDS.flatMap((field) =>
  FIELD_SHAPES.map(([shape, value, tail]) => [field, shape, value, tail] as const),
);

describe.each(ARGUMENT_REFUSALS)("a %s %s argument", (field, shape, value, tail) => {
  it("is an argument error before any write, leaving the bytes and the log unchanged", async () => {
    const slug = `supersede-arg-${field.toLowerCase()}-${shape}`;
    await withSupersede(slug, async ({ client, fixture, relationshipId }) => {
      const before = await storedBytes(fixture);
      const eventsBefore = (await logOf(fixture)).length;
      const args = supersedeArgs(fixture.stackId, relationshipId);
      if (shape === "missing") delete args[field];
      else args[field] = value;
      const result = await client.callTool({ name: TOOL, arguments: args });
      expect((result as { isError?: boolean }).isError).toBe(true);
      expect(textOf(result)).toBe(`Error: '${field}' ${tail}.`);
      expect(await storedBytes(fixture)).toBe(before);
      expect(await logOf(fixture)).toHaveLength(eventsBefore);
    });
  });
});
