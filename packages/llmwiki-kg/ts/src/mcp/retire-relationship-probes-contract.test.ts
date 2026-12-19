/**
 * @file packages/llmwiki-kg/ts/src/mcp/retire-relationship-probes-contract.test.ts
 * @description T2, S3: the independent verifier's durable probes over the `retire_relationship`
 * tool and its HTTP twin — the three argument shapes for `reason` and `actor` decided before any
 * write, the ground stored verbatim with the nine-key success payload ignoring an extra argument,
 * `already_retired` keeping the first ground, and the route's body axis, path-first order and
 * non-JSON body.
 */
import { createHash } from "node:crypto";

import express from "express";
import request from "supertest";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createEventStore } from "@repo/foundation/graph-events";
import type { StoredEvent } from "@repo/foundation/graph-events";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { createRequireApiKey } from "../auth.js";
import { parseConfig } from "../config.js";
import {
  consolidateEntityRows,
  consolidateRelationshipRowsDetailed,
  registerDocumentRow,
} from "../core/document-consolidation.js";
import { edge, node } from "../core/kg-events/shadow-emission-harness.js";
import { bindTenant } from "../core/stack_resolver.js";
import { createRequestTransactionWrapper } from "../db.js";
import type { Database } from "../db.js";
import { connectMcpClient, payloadOf, textOf } from "../mcp-harness.js";
import { createStacksRouter } from "../routes/stacks.js";
import { withKgAxisFixture } from "../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../testing/kg-axis-suite.js";

const TOOL = "retire_relationship";
const PADDED = { reason: "  padded   why ", actor: "  Ana  (self-declared) " };
const ANSWER_KEYS = [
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

/** The `/stacks` router over the fixture's handle, mounted on a throwaway app. */
function stacksApp(handle: Database): express.Express {
  const app = express();
  app.use(express.json({ strict: false }));
  app.use(
    "/stacks",
    createStacksRouter({
      apiKey: createRequireApiKey(parseConfig({ AKS_API_KEY: "" })),
      wrap: createRequestTransactionWrapper(handle),
    }),
  );
  return app;
}

/** Seed one live edge in the fixture's own Stack and answer its row id. */
async function seedEdge(fixture: KgAxisFixture): Promise<string> {
  const seeded = await fixture.db.transaction(async (tx) => {
    const docId = await registerDocumentRow(tx, {
      stackId: fixture.stackId,
      source: `kg-retire-probe/${fixture.stackId}/doc.md`,
      body: "the body",
      title: "doc.md",
    });
    const entities = await consolidateEntityRows(tx, fixture.stackId, docId, [
      node("Alpha"),
      node("Beta"),
    ]);
    await consolidateRelationshipRowsDetailed(
      tx,
      fixture.stackId,
      [edge("Alpha", "Beta", "RELATES_TO", { polarity: "positive", modality: "asserted" })],
      entities,
    );
    const rows = await tx.execute<{ id: string }>(sql`
      select id from ontology_relationships
      where stack_id = ${fixture.stackId} and type = 'RELATES_TO'`);
    return rows[0]?.id ?? null;
  });
  if (seeded === null) throw new Error("the probe seed wrote no relationship row");
  return seeded;
}

/** A SHA-256 digest over the relationship rows and the event log of the fixture's Stack. */
async function rowsDigest(fixture: KgAxisFixture): Promise<string> {
  return fixture.db.transaction(async (tx) => {
    await bindTenant(tx, fixture.stackId, null);
    const snapshot = await tx.execute<{ rows: string }>(sql`
      select jsonb_build_object(
        'edges', (select coalesce(jsonb_agg(to_jsonb(r) order by r.id), '[]'::jsonb)
                  from ontology_relationships r where r.stack_id = ${fixture.stackId}),
        'events', (select coalesce(jsonb_agg(to_jsonb(e) order by e.seq), '[]'::jsonb)
                   from public.graph_events e where e.stack_id = ${fixture.stackId})
      )::text as rows`);
    return createHash("sha256").update(snapshot[0]?.rows ?? "").digest("hex");
  });
}

/** Every `EdgeRetired` event of the fixture's Stack, in log order. */
async function retireLog(
  fixture: KgAxisFixture,
): Promise<readonly StoredEvent<Record<string, unknown>>[]> {
  const read = await createEventStore(fixture.db).readFrom<Record<string, unknown>>(
    fixture.stackId,
    "kg",
    "0",
  );
  return read.filter((entry) => entry.eventType === "EdgeRetired");
}

/** One fixture Stack with a live edge and a connected client, closed on every path. */
async function withRetireClient(
  slug: string,
  work: (client: Client, fixture: KgAxisFixture, id: string) => Promise<void>,
): Promise<void> {
  await withKgAxisFixture(slug, async (fixture) => {
    const id = await seedEdge(fixture);
    const mcp = await connectMcpClient({ database: fixture.db }, slug);
    try {
      await work(mcp.client, fixture, id);
    } finally {
      await mcp.close();
    }
  });
}

describe("S3 — the tool refuses reason and actor in the three shapes before any query", () => {
  it("answers the exact sentence even with a non-uuid relationshipId", async () => {
    await withRetireClient("probe-tool-shapes", async (client, fixture, id) => {
      const cases: readonly (readonly [Record<string, unknown>, string])[] = [
        [{ relationshipId: "not-a-uuid", actor: "a" }, "Error: 'reason' must be provided."],
        [{ relationshipId: id, reason: null, actor: "a" }, "Error: 'reason' must be a string."],
        [{ relationshipId: id, reason: "\t\n", actor: "a" }, "Error: 'reason' must not be blank."],
        [{ relationshipId: id, reason: "r" }, "Error: 'actor' must be provided."],
        [{ relationshipId: id, reason: "r", actor: 7 }, "Error: 'actor' must be a string."],
        [{ relationshipId: id, reason: "r", actor: "\u00a0" }, "Error: 'actor' must not be blank."],
      ];
      const before = await rowsDigest(fixture);
      for (const [args, sentence] of cases) {
        const result = (await client.callTool({
          name: TOOL,
          arguments: { stackId: fixture.stackId, ...args },
        })) as { isError?: boolean };
        expect(result.isError).toBe(true);
        expect(textOf(result)).toBe(sentence);
      }
      expect(await rowsDigest(fixture)).toBe(before);
      expect(await retireLog(fixture)).toHaveLength(0);
    });
  });
});

describe("S3 — the tool stores the ground verbatim and answers the nine keys", () => {
  it("ignores an extra argument and echoes neither reason nor actor", async () => {
    await withRetireClient("probe-tool-verbatim", async (client, fixture, id) => {
      const answer = payloadOf(
        await client.callTool({
          name: TOOL,
          arguments: { stackId: fixture.stackId, relationshipId: id, ...PADDED, extra: "ignored" },
        }),
      ) as Record<string, unknown>;
      expect(Object.keys(answer).sort()).toEqual([...ANSWER_KEYS].sort());
      expect(answer["reason"]).toBeUndefined();
      expect(answer["actor"]).toBeUndefined();
      const [event] = await retireLog(fixture);
      expect(event?.payload["reason"]).toBe(PADDED.reason);
      expect(event?.payload["actor"]).toBe(PADDED.actor);
    });
  });
});

describe("S3 — a second retirement keeps the first ground and appends no event", () => {
  it("answers already_retired with the digest and event count unchanged", async () => {
    await withRetireClient("probe-tool-second", async (client, fixture, id) => {
      await client.callTool({
        name: TOOL,
        arguments: { stackId: fixture.stackId, relationshipId: id, ...PADDED },
      });
      const before = await rowsDigest(fixture);
      const second = payloadOf(
        await client.callTool({
          name: TOOL,
          arguments: {
            stackId: fixture.stackId,
            relationshipId: id,
            reason: "a different why",
            actor: "someone else",
          },
        }),
      ) as Record<string, unknown>;
      expect(second["reason"]).toBe("already_retired");
      expect(await rowsDigest(fixture)).toBe(before);
      const events = await retireLog(fixture);
      expect(events).toHaveLength(1);
      expect(events[0]?.payload["actor"]).toBe(PADDED.actor);
    });
  });
});

describe("S3 — the route takes the padded ground verbatim and answers the nine keys", () => {
  it("answers 200 with the unwrapped payload and records the ground in the event", async () => {
    await withKgAxisFixture("probe-route-ok", async (fixture) => {
      const id = await seedEdge(fixture);
      const response = await request(stacksApp(fixture.db))
        .post(`/stacks/${fixture.stackId}/relationships/${id}/retire`)
        .send(PADDED);
      expect(response.status).toBe(200);
      expect(Object.keys(response.body as object).sort()).toEqual([...ANSWER_KEYS].sort());
      const [event] = await retireLog(fixture);
      expect(event?.payload).toMatchObject({ reason: PADDED.reason, actor: PADDED.actor });
    });
  });
});

describe("S3 — the route answers 422 on the body axis for empty strings", () => {
  it("writes nothing for an empty reason or a blank actor", async () => {
    await withKgAxisFixture("probe-route-empty-strings", async (fixture) => {
      const id = await seedEdge(fixture);
      const before = await rowsDigest(fixture);
      for (const body of [
        { reason: "", actor: "a" },
        { reason: "r", actor: "" },
        { reason: "r", actor: "   " },
      ]) {
        const response = await request(stacksApp(fixture.db))
          .post(`/stacks/${fixture.stackId}/relationships/${id}/retire`)
          .send(body);
        expect(response.status).toBe(422);
      }
      expect(await rowsDigest(fixture)).toBe(before);
      expect(await retireLog(fixture)).toHaveLength(0);
    });
  });
});

describe("S3 — the route checks the path axis before the body axis", () => {
  it("names the path relationshipId even when the body is empty", async () => {
    await withKgAxisFixture("probe-route-path-first", async (fixture) => {
      const response = await request(stacksApp(fixture.db))
        .post(`/stacks/${fixture.stackId}/relationships/${encodeURIComponent(" ")}/retire`)
        .send({});
      expect(response.status).toBe(422);
      const [issue] = (response.body as { detail: readonly Record<string, unknown>[] }).detail;
      expect(issue?.["loc"]).toEqual(["path", "relationshipId"]);
    });
  });
});

describe("S3 — the route refuses a non-JSON body as 422 on the body axis", () => {
  it("leaves the digest and the log untouched for a text/plain body", async () => {
    await withKgAxisFixture("probe-route-text-body", async (fixture) => {
      const id = await seedEdge(fixture);
      const before = await rowsDigest(fixture);
      const response = await request(stacksApp(fixture.db))
        .post(`/stacks/${fixture.stackId}/relationships/${id}/retire`)
        .set("content-type", "text/plain")
        .send("reason=x&actor=y");
      expect(response.status).toBe(422);
      expect(await rowsDigest(fixture)).toBe(before);
    });
  });
});
