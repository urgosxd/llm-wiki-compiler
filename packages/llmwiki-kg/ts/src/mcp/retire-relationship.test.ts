/**
 * @file packages/llmwiki-kg/ts/src/mcp/retire-relationship.test.ts
 * @description S4: the override path over extraction retires one live relationship by EVENT.
 *
 * ## Why the log and the row are both witnesses
 *
 * A retirement is a mark, never a delete: `retire_relationship` appends ONE `EdgeRetired` event
 * carrying the row's five-part identity and the single projector writes `retired_at` from the fold.
 * So every accepted call asserts the appended event's payload, the payload's `retiredAt` against the
 * event's own `occurredAt`, and the surviving row's `retired_at`; a refusal asserts the exact
 * sentence AND a SHA-256 digest over `ontology_relationships` plus `public.graph_events` unchanged,
 * because "nothing was written" is a claim about bytes and not about a status code.
 */
import { createHash } from "node:crypto";

import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createEventStore } from "@repo/foundation/graph-events";
import type { StoredEvent } from "@repo/foundation/graph-events";

import { edge, node, shadowDriver } from "../core/kg-events/shadow-emission-harness.js";
import { bindTenant } from "../core/stack_resolver.js";
import { connectMcpClient, payloadOf, textOf } from "../mcp-harness.js";
import { freshDatabaseUrl } from "../schema-open-classification-harness.js";
import { withKgAxisFixture } from "../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../testing/kg-axis-suite.js";

const TOOL = "retire_relationship";
const UNKNOWN_RELATIONSHIP = "22222222-2222-4222-8222-222222222222";
const UNKNOWN_STACK = "33333333-3333-4333-8333-333333333333";
/** The ground every accepted call states: the why and the caller-supplied who. */
const GROUND = { reason: "the source alone supported this edge", actor: "reviewer@example.test" };
const RETIRED_KEYS = [
  "from",
  "message",
  "modality",
  "outcome",
  "polarity",
  "relationshipId",
  "retiredAt",
  "to",
  "type",
];

/** Seed one live edge through the shipped consolidation path, in the fixture's own Stack. */
async function seedEdge(fixture: KgAxisFixture, noForce = false): Promise<string> {
  await shadowDriver(freshDatabaseUrl()).writeDocument(fixture.stackId, {
    label: "retire-doc",
    nodes: [node("Alpha"), node("Beta")],
    edges: [
      noForce
        ? edge("Alpha", "Beta", "RELATES_TO")
        : edge("Alpha", "Beta", "RELATES_TO", { polarity: "positive", modality: "asserted" }),
    ],
  });
  const rows = await fixture.client<{ id: string }[]>`
    select id from ontology_relationships
    where stack_id = ${fixture.stackId} and type = 'RELATES_TO'`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("the seed wrote no relationship");
  return id;
}

/** One relationship row's validity mark, read from the table. */
async function relationshipRow(
  fixture: KgAxisFixture,
  relationshipId: string,
): Promise<{ readonly retired_at: string | null } | undefined> {
  const rows = await fixture.client<{ retired_at: string | null }[]>`
    select retired_at from ontology_relationships
    where stack_id = ${fixture.stackId} and id = ${relationshipId}`;
  return rows[0];
}

/** Every event in one Stack's log, in log order. */
async function eventsOf(
  fixture: KgAxisFixture,
): Promise<readonly StoredEvent<Record<string, unknown>>[]> {
  return await createEventStore(fixture.db).readFrom<Record<string, unknown>>(
    fixture.stackId,
    "kg",
    "0",
  );
}

/** Every `EdgeRetired` event in one Stack's log. */
async function edgeRetiredEvents(
  fixture: KgAxisFixture,
): Promise<readonly StoredEvent<Record<string, unknown>>[]> {
  return (await eventsOf(fixture)).filter((event) => event.eventType === "EdgeRetired");
}

/** One tool call over the real MCP transport, decoded as its JSON payload. */
async function retire(
  client: Client,
  stackId: string,
  relationshipId: string,
): Promise<Record<string, unknown>> {
  const answer = await client.callTool({
    name: TOOL,
    arguments: { stackId, relationshipId, ...GROUND },
  });
  return payloadOf(answer) as Record<string, unknown>;
}

/** A raw call, for the requests the tool must refuse before any transaction. */
function rawRetire(client: Client, args: Record<string, unknown>): Promise<unknown> {
  return client.callTool({ name: TOOL, arguments: args });
}

/** A SHA-256 digest over the graph rows and the log one Stack holds. */
async function storedBytes(fixture: KgAxisFixture): Promise<string> {
  return await fixture.db.transaction(async (tx) => {
    await bindTenant(tx, fixture.stackId, null);
    const [edges] = await tx.execute<{ rows: string }>(sql`
      select coalesce(jsonb_agg(to_jsonb(r) order by r.id), '[]'::jsonb)::text as rows
      from ontology_relationships r where r.stack_id = ${fixture.stackId}`);
    const [events] = await tx.execute<{ rows: string }>(sql`
      select coalesce(jsonb_agg(to_jsonb(e) order by e.seq), '[]'::jsonb)::text as rows
      from public.graph_events e where e.stack_id = ${fixture.stackId}`);
    const data = `${edges?.rows ?? ""}|${events?.rows ?? ""}`;
    return createHash("sha256").update(data).digest("hex");
  });
}

/** One fixture Stack with a live edge and a connected client, closed on every path. */
async function withRetire(
  slug: string,
  work: (client: Client, fixture: KgAxisFixture, relationshipId: string) => Promise<void>,
  noForce = false,
): Promise<void> {
  await withKgAxisFixture(slug, async (fixture) => {
    const relationshipId = await seedEdge(fixture, noForce);
    const mcp = await connectMcpClient({ database: fixture.db }, slug);
    try {
      await work(mcp.client, fixture, relationshipId);
    } finally {
      await mcp.close();
    }
  });
}

describe("retiring a live edge appends ONE EdgeRetired event and projects the mark", () => {
  it("carries the row's identity, dates retired_at by the event, and keeps the row", async () => {
    await withRetire("retire-live", async (client, fixture, relationshipId) => {
      const answer = await retire(client, fixture.stackId, relationshipId);
      expect(Object.keys(answer).sort()).toEqual([...RETIRED_KEYS].sort());
      expect(answer).toMatchObject({
        outcome: "retired",
        relationshipId,
        from: "alpha",
        to: "beta",
        type: "RELATES_TO",
        polarity: "positive",
        modality: "asserted",
        message: `Relationship '${relationshipId}' retired`,
      });
      const events = await edgeRetiredEvents(fixture);
      expect(events).toHaveLength(1);
      const event = events[0];
      expect(event?.payload).toEqual({
        eventType: "EdgeRetired",
        from: "alpha",
        to: "beta",
        type: "RELATES_TO",
        polarity: "positive",
        modality: "asserted",
        reason: GROUND.reason,
        actor: GROUND.actor,
      });
      const instant = event?.occurredAt.toISOString();
      expect(answer["retiredAt"]).toBe(instant);
      const row = await relationshipRow(fixture, relationshipId);
      expect(row).toBeDefined();
      expect(new Date(String(row?.retired_at)).toISOString()).toBe(instant);
    });
  });
});

describe("a relationship id no row of the Stack carries is refused with nothing written", () => {
  it("answers edge_not_found, leaves the digest identical and appends zero events", async () => {
    await withRetire("retire-unknown", async (client, fixture) => {
      const before = await storedBytes(fixture);
      const eventsBefore = (await eventsOf(fixture)).length;
      const answer = await retire(client, fixture.stackId, UNKNOWN_RELATIONSHIP);
      expect(answer).toEqual({
        outcome: "refused",
        relationshipId: UNKNOWN_RELATIONSHIP,
        reason: "edge_not_found",
        message: `Relationship '${UNKNOWN_RELATIONSHIP}' not found`,
      });
      expect(await storedBytes(fixture)).toBe(before);
      expect(await eventsOf(fixture)).toHaveLength(eventsBefore);
      expect(await edgeRetiredEvents(fixture)).toHaveLength(0);
    });
  });
});

describe("a second retirement is refused and leaves the first mark and its single event", () => {
  it("answers already_retired, keeps ONE event, and leaves the bytes identical", async () => {
    await withRetire("retire-second", async (client, fixture, relationshipId) => {
      await retire(client, fixture.stackId, relationshipId);
      const before = await storedBytes(fixture);
      const second = await retire(client, fixture.stackId, relationshipId);
      expect(second).toEqual({
        outcome: "refused",
        relationshipId,
        reason: "already_retired",
        message: `Relationship '${relationshipId}' is already retired`,
      });
      expect(await storedBytes(fixture)).toBe(before);
      expect(await edgeRetiredEvents(fixture)).toHaveLength(1);
    });
  });
});

describe("a Stack id no row carries is refused as stack_not_found", () => {
  it("names the relationship in the refusal and writes nothing", async () => {
    await withRetire("retire-unknown-stack", async (client, fixture, relationshipId) => {
      const before = await storedBytes(fixture);
      const answer = await retire(client, UNKNOWN_STACK, relationshipId);
      expect(answer).toEqual({
        outcome: "refused",
        relationshipId,
        reason: "stack_not_found",
        message: `Relationship '${relationshipId}' was not retired: Stack '${UNKNOWN_STACK}' not found`,
      });
      expect(await storedBytes(fixture)).toBe(before);
      expect(await edgeRetiredEvents(fixture)).toHaveLength(0);
    });
  });
});

/** Every argument refusal the tool answers, each with the exact sentence it returns. */
const ARGUMENT_REFUSALS: readonly (readonly [string, Record<string, unknown>, string])[] = [
  ["a missing relationshipId", { relationshipId: undefined }, "Error: 'relationshipId' must be provided."],
  ["a non-string relationshipId", { relationshipId: 7 }, "Error: 'relationshipId' must be a string."],
  ["a blank relationshipId", { relationshipId: "   " }, "Error: 'relationshipId' must not be blank."],
  ["a missing reason", { reason: undefined }, "Error: 'reason' must be provided."],
  ["a non-string reason", { reason: 7 }, "Error: 'reason' must be a string."],
  ["a blank reason", { reason: "   " }, "Error: 'reason' must not be blank."],
  ["a missing actor", { actor: undefined }, "Error: 'actor' must be provided."],
  ["a non-string actor", { actor: 7 }, "Error: 'actor' must be a string."],
  ["a blank actor", { actor: "   " }, "Error: 'actor' must not be blank."],
];

/** One raw call carrying the valid ground, so only the field under test is malformed. */
function argsWith(
  stackId: string,
  relationshipId: string,
  overrides: Record<string, unknown>,
): Record<string, unknown> {
  const args: Record<string, unknown> = { stackId, relationshipId, ...GROUND, ...overrides };
  for (const field of ["relationshipId", "reason", "actor"]) {
    if (field in overrides && overrides[field] === undefined) delete args[field];
  }
  return args;
}

describe.each(ARGUMENT_REFUSALS)("%s is an argument error before any write", (slug, overrides, message) => {
  it("leaves the digest and the log byte-identical", async () => {
    await withRetire(`retire-arg-${slug.toLowerCase().replaceAll(" ", "-")}`, async (client, fixture, id) => {
      const before = await storedBytes(fixture);
      const eventsBefore = (await eventsOf(fixture)).length;
      const result = await rawRetire(client, argsWith(fixture.stackId, id, overrides));
      expect((result as { isError?: boolean }).isError).toBe(true);
      expect(textOf(result)).toBe(message);
      expect(await storedBytes(fixture)).toBe(before);
      expect(await eventsOf(fixture)).toHaveLength(eventsBefore);
    });
  });
});

describe("a relationshipId that is not a uuid is a domain refusal, not a database error", () => {
  it("answers edge_not_found, leaves the digest identical and appends zero events", async () => {
    await withRetire("retire-malformed-id", async (client, fixture) => {
      const before = await storedBytes(fixture);
      const answer = await retire(client, fixture.stackId, "not-a-uuid");
      expect(answer).toEqual({
        outcome: "refused",
        relationshipId: "not-a-uuid",
        reason: "edge_not_found",
        message: `Relationship 'not-a-uuid' not found`,
      });
      expect(await storedBytes(fixture)).toBe(before);
      expect(await edgeRetiredEvents(fixture)).toHaveLength(0);
    });
  });

  it("keeps a whitespace-padded uuid verbatim in the edge_not_found sentence", async () => {
    await withRetire("retire-padded-id", async (client, fixture, relationshipId) => {
      const padded = `  ${relationshipId}  `;
      const before = await storedBytes(fixture);
      const answer = await retire(client, fixture.stackId, padded);
      expect(answer).toEqual({
        outcome: "refused",
        relationshipId: padded,
        reason: "edge_not_found",
        message: `Relationship '${padded}' not found`,
      });
      expect(await storedBytes(fixture)).toBe(before);
      expect(await edgeRetiredEvents(fixture)).toHaveLength(0);
    });
  });
});

describe("an edge that states no force retires with both force keys null", () => {
  it("answers retired carrying polarity null and modality null", async () => {
    await withRetire(
      "retire-null-force",
      async (client, fixture, relationshipId) => {
        const answer = await retire(client, fixture.stackId, relationshipId);
        expect(answer).toMatchObject({
          outcome: "retired",
          relationshipId,
          polarity: null,
          modality: null,
        });
      },
      true,
    );
  });
});
