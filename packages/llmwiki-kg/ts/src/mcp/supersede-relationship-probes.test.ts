/**
 * @file packages/llmwiki-kg/ts/src/mcp/supersede-relationship-probes.test.ts
 * @description The independent verifier's durable probes (P1-P9) for `supersede_relationship` in T9.
 *
 * ## Why these cases exist beside the suite
 *
 * They pin behaviour the verifier reached through its own scratch copy and asked to keep: a
 * no-force edge, hostile caller strings stored verbatim, an edge that carries BOTH marks, another
 * Stack's row, the poison-database proof that every refusal happens before any query, the field
 * precedence, an uppercase uuid, a non-uuid id on an unknown Stack, and the exactly-one-event log
 * growth. Every refusal asserts stored bytes unchanged, so "nothing was written" is a statement
 * about the database and not about a status code.
 */
import { createHash } from "node:crypto";

import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { describe, expect, it } from "vitest";
import { createEventStore } from "@repo/foundation/graph-events";

import { edge, node, shadowDriver } from "../core/kg-events/shadow-emission-harness.js";
import type { Database } from "../db.js";
import { connectMcpClient, payloadOf, textOf } from "../mcp-harness.js";
import { freshDatabaseUrl } from "../schema-open-classification-harness.js";
import { kgAxisStack, withKgAxisFixture, type KgAxisFixture } from "../testing/kg-axis-suite.js";

const TOOL = "supersede_relationship";
const VALID_STACK = "44444444-4444-4444-8444-444444444444";
const VALID_RELATIONSHIP = "55555555-5555-4555-8555-555555555555";
const PROBE_REFERENCE = "claim:probe-replacement";
const PROBE_REASON = "the newer source restates it";
const PROBE_ACTOR = "ana@example.test";
const ANSWER_KEYS = ["message", "outcome", "relationshipId", "supersededAt", "supersededBy"];

/** The hostile strings P2 stores: a SQL-looking reference, a quoted reason and a padded actor. */
const HOSTILE = {
  supersededBy: "claim:'; drop table ontology_relationships; --",
  reason: 'the newer source says "replaced"\nline two — ñandú ✓',
  actor: "  ana@example.test  ",
};

/** What one probe case receives: a connected client, its fixture and the seeded row id. */
interface ProbeCase {
  readonly client: Client;
  readonly fixture: KgAxisFixture;
  readonly relationshipId: string;
}

/** Seed one live edge in one Stack and answer its `ontology_relationships` row id. */
async function seedRelationship(
  fixture: KgAxisFixture,
  stackId: string,
  force: boolean,
): Promise<string> {
  const stated = force
    ? edge("Alpha", "Beta", "RELATES_TO", { polarity: "positive", modality: "asserted" })
    : edge("Alpha", "Beta", "RELATES_TO");
  const driver = shadowDriver(freshDatabaseUrl());
  await driver.writeDocument(stackId, {
    label: `probe-${stackId}`,
    nodes: [node("Alpha"), node("Beta")],
    edges: [stated],
  });
  const rows = await fixture.client<{ id: string }[]>`
    select id from ontology_relationships
    where stack_id = ${stackId} and type = 'RELATES_TO'`;
  const found = rows[0];
  if (found === undefined) throw new Error("the probe seed wrote no relationship");
  return found.id;
}

/** The marks one relationship row carries, read from the table. */
interface ProbeMarks {
  readonly superseded_at: string | null;
  readonly superseded_by: string | null;
  readonly superseded_reason: string | null;
  readonly retired_at: string | null;
}

/** The marks one relationship row carries: supersession instant, reference, reason and retirement. */
async function marksOf(
  fixture: KgAxisFixture,
  relationshipId: string,
): Promise<ProbeMarks | undefined> {
  const [row] = await fixture.client<ProbeMarks[]>`
    select superseded_at::text, superseded_by, superseded_reason, retired_at::text
    from ontology_relationships
    where stack_id = ${fixture.stackId} and id = ${relationshipId}`;
  return row;
}

/** Every event in one Stack's log, in log order. */
async function entriesOf(fixture: KgAxisFixture) {
  const store = createEventStore(fixture.db);
  const entries = await store.readFrom<Record<string, unknown>>(fixture.stackId, "kg", "0");
  return entries;
}

/** The `EdgeSuperseded` events one Stack's log holds, in log order. */
async function supersededEvents(fixture: KgAxisFixture) {
  const entries = await entriesOf(fixture);
  return entries.filter((entry) => entry.eventType === "EdgeSuperseded");
}

/** The full argument object one probe call sends, with optional overrides. */
function probeArgs(
  stackId: unknown,
  relationshipId: unknown,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    stackId,
    relationshipId,
    supersededBy: PROBE_REFERENCE,
    reason: PROBE_REASON,
    actor: PROBE_ACTOR,
    ...overrides,
  };
}

/** One probe call over the real MCP transport, decoded as its JSON payload. */
async function supersede(client: Client, stackId: string, relationshipId: string) {
  const result = await client.callTool({
    name: TOOL,
    arguments: probeArgs(stackId, relationshipId),
  });
  return payloadOf(result) as Record<string, unknown>;
}

/** A digest over one Stack's graph rows and its log, as the fixture's own read. */
async function stackBytes(fixture: KgAxisFixture, stackId: string): Promise<string> {
  const [edges] = await fixture.client<{ held: string }[]>`
    select coalesce(jsonb_agg(to_jsonb(r) order by r.id), '[]'::jsonb)::text as held
    from ontology_relationships r where r.stack_id = ${stackId}`;
  const [events] = await fixture.client<{ held: string }[]>`
    select coalesce(jsonb_agg(to_jsonb(e) order by e.seq), '[]'::jsonb)::text as held
    from public.graph_events e where e.stack_id = ${stackId}`;
  const joined = `${edges?.held ?? ""}#${events?.held ?? ""}`;
  return createHash("sha256").update(joined).digest("hex");
}

/** The row count of one Stack's relationship table. */
async function relationshipCount(fixture: KgAxisFixture): Promise<number> {
  const [row] = await fixture.client<{ total: string }[]>`
    select count(*)::text as total from ontology_relationships
    where stack_id = ${fixture.stackId}`;
  return Number(row?.total ?? "0");
}

/** One fixture Stack with a seeded edge and a connected client, closed on every path. */
async function withProbe(
  slug: string,
  force: boolean,
  work: (probe: ProbeCase) => Promise<void>,
): Promise<void> {
  await withKgAxisFixture(slug, async (fixture) => {
    const relationshipId = await seedRelationship(fixture, fixture.stackId, force);
    const mcp = await connectMcpClient({ database: fixture.db }, slug);
    const finished = work({ client: mcp.client, fixture, relationshipId });
    try {
      await finished;
    } finally {
      await mcp.close();
    }
  });
}

/** A database handle that throws on ANY access, so a premature query is caught, not tolerated. */
function poisonDatabase(): Database {
  return new Proxy({} as unknown as Database, {
    get(_target, property) {
      throw new Error(`the tool touched the database (${String(property)})`);
    },
  });
}

/** Run one probe over a connected client whose database handle poisons every touch. */
async function withPoisonClient(work: (client: Client) => Promise<void>): Promise<void> {
  const mcp = await connectMcpClient({ database: poisonDatabase() }, "supersede-poison");
  try {
    await work(mcp.client);
  } finally {
    await mcp.close();
  }
}

describe("P1 — an edge that states no force supersedes with both force keys null", () => {
  it("marks the row and folds an EdgeSuperseded payload with polarity and modality null", async () => {
    await withProbe("probe-p1-null-force", false, async ({ client, fixture, relationshipId }) => {
      const answer = await supersede(client, fixture.stackId, relationshipId);
      expect(answer["outcome"]).toBe("superseded");
      const marks = await marksOf(fixture, relationshipId);
      expect(marks?.superseded_by).toBe(PROBE_REFERENCE);
      expect(marks?.superseded_reason).toBeNull();
      const events = await supersededEvents(fixture);
      expect(events).toHaveLength(1);
      expect(events[0]?.payload).toEqual({
        eventType: "EdgeSuperseded",
        from: "alpha",
        to: "beta",
        type: "RELATES_TO",
        polarity: null,
        modality: null,
        supersededBy: PROBE_REFERENCE,
        reason: PROBE_REASON,
        actor: PROBE_ACTOR,
      });
    });
  });
});

describe("P2 — hostile caller strings are stored verbatim and the row survives", () => {
  it("answers the five keys with the relationship's own sentence and keeps the table intact", async () => {
    await withProbe("probe-p2-hostile-answer", true, async ({ client, fixture, relationshipId }) => {
      const rowsBefore = await relationshipCount(fixture);
      const result = await client.callTool({
        name: TOOL,
        arguments: probeArgs(fixture.stackId, relationshipId, HOSTILE),
      });
      const answer = payloadOf(result) as Record<string, unknown>;
      expect(Object.keys(answer).sort()).toEqual([...ANSWER_KEYS].sort());
      expect(answer["message"]).toBe(`Relationship '${relationshipId}' superseded`);
      const marks = await marksOf(fixture, relationshipId);
      expect(marks).toBeDefined();
      expect(marks?.superseded_reason).toBeNull();
      expect(marks?.retired_at).toBeNull();
      expect(await relationshipCount(fixture)).toBe(rowsBefore);
    });
  });

  it("keeps the reference, reason and actor byte for byte and leaves no occurredAt key", async () => {
    await withProbe("probe-p2-hostile-payload", true, async ({ client, fixture, relationshipId }) => {
      await client.callTool({
        name: TOOL,
        arguments: probeArgs(fixture.stackId, relationshipId, HOSTILE),
      });
      const events = await supersededEvents(fixture);
      expect(events).toHaveLength(1);
      const payload = events[0]?.payload as Record<string, unknown>;
      expect(Object.keys(payload).sort()).toEqual(
        ["actor", "eventType", "from", "modality", "polarity", "reason", "supersededBy", "to", "type"].sort(),
      );
      expect(payload["supersededBy"]).toBe(HOSTILE.supersededBy);
      expect(payload["reason"]).toBe(HOSTILE.reason);
      expect(payload["actor"]).toBe(HOSTILE.actor);
    });
  });
});

describe("P3 — an edge that carries BOTH marks is refused already_retired", () => {
  it("answers the retirement sentence, leaves the digest and keeps ONE EdgeSuperseded event", async () => {
    await withProbe("probe-p3-both-marks", true, async ({ client, fixture, relationshipId }) => {
      await supersede(client, fixture.stackId, relationshipId);
      const retired = await client.callTool({
        name: "retire_relationship",
        arguments: {
          stackId: fixture.stackId,
          relationshipId,
          reason: "the probe retires the edge to reach the both-marks case",
          actor: "probe-author@example.test",
        },
      });
      expect(payloadOf(retired)).toMatchObject({ outcome: "retired" });
      const before = await stackBytes(fixture, fixture.stackId);
      const answer = await supersede(client, fixture.stackId, relationshipId);
      expect(answer).toEqual({
        outcome: "refused",
        relationshipId,
        reason: "already_retired",
        message: `Relationship '${relationshipId}' is already retired`,
      });
      expect(await stackBytes(fixture, fixture.stackId)).toBe(before);
      expect(await supersededEvents(fixture)).toHaveLength(1);
    });
  });
});

describe("P4 — another Stack's relationship id is refused edge_not_found", () => {
  it("names the id, leaves both Stacks' bytes identical and the other row unmarked", async () => {
    await withProbe("probe-p4-other-stack", true, async ({ client, fixture, relationshipId }) => {
      const other = await kgAxisStack(fixture.client, "probe-p4-second");
      const foreignId = await seedRelationship(other, other.stackId, true);
      expect(foreignId).not.toBe(relationshipId);
      const ownBefore = await stackBytes(fixture, fixture.stackId);
      const otherBefore = await stackBytes(fixture, other.stackId);
      const answer = await supersede(client, fixture.stackId, foreignId);
      expect(answer).toEqual({
        outcome: "refused",
        relationshipId: foreignId,
        reason: "edge_not_found",
        message: `Relationship '${foreignId}' not found`,
      });
      expect(await stackBytes(fixture, fixture.stackId)).toBe(ownBefore);
      expect(await stackBytes(fixture, other.stackId)).toBe(otherBefore);
      const otherMarks = await fixture.client<
        { readonly superseded_at: string | null; readonly superseded_by: string | null;
          readonly retired_at: string | null }[]
      >`
        select superseded_at::text, superseded_by, retired_at::text
        from ontology_relationships
        where stack_id = ${other.stackId} and id = ${foreignId}`;
      expect(otherMarks).toEqual([
        { superseded_at: null, superseded_by: null, retired_at: null },
      ]);
      expect(await supersededEvents(fixture)).toHaveLength(0);
    });
  });
});

/** The well-formed argument object, before one field is overridden by a refusal shape. */
const VALID_ARGS: Record<string, unknown> = {
  stackId: VALID_STACK,
  relationshipId: VALID_RELATIONSHIP,
  supersededBy: PROBE_REFERENCE,
  reason: PROBE_REASON,
  actor: PROBE_ACTOR,
};

/** The five argument refusal shapes P5 drives against the poison database, with exact sentences. */
const REFUSAL_SHAPES: readonly (readonly [string, Record<string, unknown>, string])[] = [
  ["no stackId", {}, "Error: 'stackId' must be provided."],
  ["no relationshipId", { stackId: VALID_STACK }, "Error: 'relationshipId' must be provided."],
  [
    "non-string supersededBy",
    { ...VALID_ARGS, supersededBy: 7 },
    "Error: 'supersededBy' must be a string.",
  ],
  ["blank reason", { ...VALID_ARGS, reason: "   " }, "Error: 'reason' must not be blank."],
  ["non-string actor", { ...VALID_ARGS, actor: 9 }, "Error: 'actor' must be a string."],
];

describe("P5 — argument refusals and a non-uuid id touch no database", () => {
  it.each(REFUSAL_SHAPES)(
    "refuses %s as an argument error with the poison handle untouched",
    async (_shape, args, message) => {
      await withPoisonClient(async (client) => {
        const result = await client.callTool({ name: TOOL, arguments: args });
        expect((result as { isError?: boolean }).isError).toBe(true);
        expect(textOf(result)).toBe(message);
      });
    },
  );

  it("answers edge_not_found with isError unset for a non-uuid relationshipId", async () => {
    await withPoisonClient(async (client) => {
      const result = await client.callTool({
        name: TOOL,
        arguments: probeArgs(VALID_STACK, "not-a-uuid"),
      });
      expect((result as { isError?: boolean }).isError).toBeUndefined();
      expect(payloadOf(result)).toEqual({
        outcome: "refused",
        relationshipId: "not-a-uuid",
        reason: "edge_not_found",
        message: `Relationship 'not-a-uuid' not found`,
      });
    });
  });

  it("refuses a non-uuid and a numeric stackId as argument errors, not queries", async () => {
    await withPoisonClient(async (client) => {
      for (const stackId of ["not-a-uuid", 7]) {
        const result = await client.callTool({
          name: TOOL,
          arguments: probeArgs(stackId, VALID_RELATIONSHIP),
        });
        expect((result as { isError?: boolean }).isError).toBe(true);
        expect(textOf(result).startsWith("Error: ")).toBe(true);
      }
    });
  });
});

describe("P6 — field precedence is stackId, then relationshipId, then supersededBy", () => {
  it("reports the Stack first, then the relationship, then the supersededBy type", async () => {
    await withPoisonClient(async (client) => {
      const empty = await client.callTool({
        name: TOOL,
        arguments: { supersededBy: 7, reason: "  ", actor: 9 },
      });
      expect(textOf(empty)).toBe("Error: 'stackId' must be provided.");
      const noRelationship = await client.callTool({
        name: TOOL,
        arguments: { stackId: VALID_STACK, supersededBy: 7, reason: "  " },
      });
      expect(textOf(noRelationship)).toBe("Error: 'relationshipId' must be provided.");
      const badReference = await client.callTool({
        name: TOOL,
        arguments: {
          stackId: VALID_STACK,
          relationshipId: VALID_RELATIONSHIP,
          supersededBy: 7,
          reason: "   ",
          actor: 9,
        },
      });
      expect(textOf(badReference)).toBe("Error: 'supersededBy' must be a string.");
    });
  });
});

describe("P7 — an uppercase uuid names the row and marks it", () => {
  it("supersedes the row addressed by an uppercased Stack id and relationship id", async () => {
    await withProbe("probe-p7-uppercase", true, async ({ client, fixture, relationshipId }) => {
      const answer = await supersede(
        client,
        fixture.stackId.toUpperCase(),
        relationshipId.toUpperCase(),
      );
      expect(answer["outcome"]).toBe("superseded");
      expect(answer["relationshipId"]).toBe(relationshipId.toUpperCase());
      const marks = await marksOf(fixture, relationshipId);
      expect(marks?.superseded_by).toBe(PROBE_REFERENCE);
      expect(await supersededEvents(fixture)).toHaveLength(1);
    });
  });
});

describe("P8 — a non-uuid relationshipId on an UNKNOWN Stack is refused before any query", () => {
  it("answers edge_not_found against the poison handle and never leaks the query", async () => {
    await withPoisonClient(async (client) => {
      const unknownStack = "66666666-6666-4666-8666-666666666666";
      const result = await client.callTool({
        name: TOOL,
        arguments: { ...VALID_ARGS, stackId: unknownStack, relationshipId: "not-a-uuid" },
      });
      expect((result as { isError?: boolean }).isError).toBeUndefined();
      const refusal = payloadOf(result) as Record<string, unknown>;
      expect(refusal["reason"]).toBe("edge_not_found");
      expect(refusal["message"]).toBe("Relationship 'not-a-uuid' not found");
      expect(textOf(result)).not.toContain("select");
    });
  });
});

describe("P9 — success appends exactly ONE event and the mark carries its instant", () => {
  it("grows the log by one and dates the projection from the event's occurredAt", async () => {
    await withProbe("probe-p9-one-event", true, async ({ client, fixture, relationshipId }) => {
      const logBefore = (await entriesOf(fixture)).length;
      const answer = await supersede(client, fixture.stackId, relationshipId);
      const entries = await entriesOf(fixture);
      expect(entries).toHaveLength(logBefore + 1);
      const events = await supersededEvents(fixture);
      expect(events).toHaveLength(1);
      const instant = events[0]?.occurredAt.toISOString();
      expect(answer["supersededAt"]).toBe(instant);
      const marks = await marksOf(fixture, relationshipId);
      expect(new Date(String(marks?.superseded_at)).toISOString()).toBe(instant);
    });
  });
});
