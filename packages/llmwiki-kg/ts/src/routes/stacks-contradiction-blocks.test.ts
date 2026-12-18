/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-contradiction-blocks.test.ts
 * @description S4's HTTP half: the two block routes answer the MCP tools' own payload, and the four
 * refusals this repository's routes already use (`404` unknown Stack, `404` unknown token, `409`
 * already resolved, `422` malformed resolution).
 *
 * ## Why the read is EQUALITY against the tool
 *
 * A hand-written expectation beside a hand-written route would be two opinions about one payload,
 * and the two surfaces exist so a client can read either. The body is compared with what
 * `list_contradiction_blocks` answers for the same Stack on the same handle.
 *
 * ## Why the refusal cases drive the ROW as well as the status
 *
 * `409` on a second resolution is only honest if the first verdict survived it, so the closing
 * assertion reads the block back through the route and finds the decision the first call recorded.
 *
 * ## Why the stored BYTES are hashed over the three tables one answer could touch
 *
 * A refusal that changed nothing is a claim about rows, not about a status code: the probes digest
 * `kg_contradiction_blocks`, `kg_contradiction_affected_rows` and `public.graph_events` for the
 * Stack and assert the digest is identical before and after a refused second answer and a refused
 * rowless block.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { sql } from "drizzle-orm";
import express from "express";
import type { Express } from "express";
import request from "supertest";
import { createEventStore } from "@repo/foundation/graph-events";
import type { StoredEvent } from "@repo/foundation/graph-events";

import { createRequireApiKey } from "../auth.js";
import { parseConfig } from "../config.js";
import { contradictionEvidenceFingerprint } from "../core/lint/contradiction-evidence.js";
import { persistContradictionFindings } from "../core/lint/contradiction-store.js";
import type { ContradictionFindingInput } from "../core/lint/contradiction-store.js";
import { bindTenant } from "../core/stack_resolver.js";
import { createRequestTransactionWrapper } from "../db.js";
import type { Database } from "../db.js";
import { callTool } from "../mcp/dispatch.js";
import { payloadOf } from "../mcp-harness.js";
import { withKgAxisFixture } from "../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../testing/kg-axis-suite.js";
import { createStacksRouter } from "./stacks.js";

/** The stored finding both cases seed; its threat is what opens a block. */
const FINDING: ContradictionFindingInput = {
  id: "kgf:fedcba9876543210",
  rule: "kg.semantic-contradiction",
  severity: "error",
  threat: "HIGH",
  tier: "provider-judgement",
  class: "relationship",
  subject: "USES",
  message: "USES carries two values the assessor judged contradictory.",
  affectedRows: [
    { kind: "relationship", rowId: "55555555-5555-4555-8555-555555555551" },
    { kind: "relationship", rowId: "55555555-5555-4555-8555-555555555552" },
  ],
};

/** The required reason and actor a well-formed body carries. */
const REASON = "different periods";
const ACTOR = "ana@example.test";

/** A grave finding that names no stored row: its block has no pair a resolution could record. */
const ROWLESS_FINDING: ContradictionFindingInput = {
  ...FINDING,
  id: "kgf:0011223344556677",
  affectedRows: [],
};

/** A canonical Stack id no row carries, for the `404` this router answers. */
const UNKNOWN_STACK = "11111111-1111-1111-1111-111111111111";

/** A token-shaped id no block carries. */
const UNKNOWN_TOKEN = "res_00000000000000000000000000000000";

/** The path both cases address, for one Stack. */
function blocksUrl(stackId: string): string {
  return `/stacks/${stackId}/contradiction-blocks`;
}

/** The `/stacks` router on the fixture's own handle, which is all these routes read through. */
function appFor(db: Database): Express {
  const app = express();
  app.use(express.json({ strict: false }));
  app.use(
    "/stacks",
    createStacksRouter({
      wrap: createRequestTransactionWrapper(db),
      apiKey: createRequireApiKey(parseConfig({ AKS_API_KEY: "" })),
    }),
  );
  return app;
}

/** One block as the tool answers it. */
type Block = Record<string, unknown>;

/** The open blocks the tool lists for one Stack, read on the fixture's handle. */
async function toolBlocks(fixture: KgAxisFixture, status?: string): Promise<Block[]> {
  const args = status === undefined ? { stackId: fixture.stackId } : { stackId: fixture.stackId, status };
  return payloadOf(
    await callTool("list_contradiction_blocks", args, { database: fixture.db }),
  ) as Block[];
}

/** The `ResolutionRecorded` events in one Stack's log, read from the event store. */
async function resolutionEvents(
  fixture: KgAxisFixture,
): Promise<readonly StoredEvent<Record<string, unknown>>[]> {
  const events = await createEventStore(fixture.db).readFrom<Record<string, unknown>>(
    fixture.stackId,
    "kg",
    "0",
  );
  return events.filter((event) => event.eventType === "ResolutionRecorded");
}

/** A SHA-256 digest over the rows an answer could write, for one Stack. */
async function storedBytes(fixture: KgAxisFixture): Promise<string> {
  const data = await fixture.db.transaction(async (tx) => {
    await bindTenant(tx, fixture.stackId, null);
    const rows = await tx.execute<{ data: string }>(sql`
      select
        (select coalesce(jsonb_agg(to_jsonb(b) order by b.block_id), '[]'::jsonb)
           from kg_contradiction_blocks b where b.stack_id = ${fixture.stackId})::text
        || (select coalesce(jsonb_agg(to_jsonb(r) order by r.finding_id, r.row_kind, r.row_id), '[]'::jsonb)
           from kg_contradiction_affected_rows r where r.stack_id = ${fixture.stackId})::text
        || (select coalesce(jsonb_agg(to_jsonb(e) order by e.seq), '[]'::jsonb)
           from public.graph_events e where e.stack_id = ${fixture.stackId})::text as data
    `);
    return rows[0]?.data ?? "";
  });
  return createHash("sha256").update(data).digest("hex");
}

/** Seed one grave finding through the real write path, then work, then let the fixture go. */
async function withFinding(
  slug: string,
  finding: ContradictionFindingInput,
  work: (fixture: KgAxisFixture, app: Express) => Promise<void>,
): Promise<void> {
  await withKgAxisFixture(slug, async (fixture) => {
    await fixture.db.transaction(async (tx) => {
      await persistContradictionFindings(
        tx,
        fixture.stackId,
        [finding],
        contradictionEvidenceFingerprint({
          stackId: fixture.stackId,
          touchedEntityIds: ["66666666-6666-4666-8666-666666666666"],
          writtenRelationships: 1,
        }),
      );
    });
    await work(fixture, appFor(fixture.db));
  });
}

/** Seed the one grave finding every route case starts from, then work, then let the fixture go. */
async function withBlocks(
  slug: string,
  work: (fixture: KgAxisFixture, app: Express) => Promise<void>,
): Promise<void> {
  await withFinding(slug, FINDING, work);
}

describe("GET /stacks/:stackId/contradiction-blocks", () => {
  it("answers the same blocks the tool answers for the same Stack", async () => {
    await withBlocks("blocks-http", async (fixture, app) => {
      const response = await request(app).get(blocksUrl(fixture.stackId));
      expect(response.status).toBe(200);
      const twin = await toolBlocks(fixture);
      expect(response.body).toEqual(twin);
      expect(twin).toHaveLength(1);
    });
  });

  it("refuses an unknown Stack and an unknown listing state with 404 and 422", async () => {
    await withBlocks("blocks-http-read-refusals", async (fixture, app) => {
      await request(app).get(blocksUrl(UNKNOWN_STACK)).expect(404);
      const malformed = await request(app).get(`${blocksUrl(fixture.stackId)}?status=maybe`);
      expect(malformed.status).toBe(422);
      expect(malformed.body.detail[0].loc).toEqual(["query", "status"]);
    });
  });
});

/** The four bodies whose `reason` or `actor` is missing or blank, with the field that failed. */
const REQUIRED_TEXT_CASES: readonly (readonly [string, Record<string, unknown>, string])[] = [
  ["no-reason", { resolution: "justified", actor: ACTOR }, "reason"],
  ["blank-reason", { resolution: "justified", reason: "  ", actor: ACTOR }, "reason"],
  ["no-actor", { resolution: "justified", reason: REASON }, "actor"],
  ["blank-actor", { resolution: "justified", reason: REASON, actor: " " }, "actor"],
];

/** The one open block a seeded Stack holds: its token and its resolve URL. */
async function openBlock(fixture: KgAxisFixture): Promise<{ token: string; url: string }> {
  const [block] = await toolBlocks(fixture);
  const token = String(block?.["token"]);
  const url = `${blocksUrl(fixture.stackId)}/${token}/resolve`;
  return { token, url };
}

describe("the resolve route refuses malformed input before any write", () => {
  it("refuses an unknown token with 404 and a malformed resolution with 422", async () => {
    await withBlocks("blocks-http-resolve-refusals", async (fixture, app) => {
      const { url } = await openBlock(fixture);
      const unknown = `${blocksUrl(fixture.stackId)}/${UNKNOWN_TOKEN}/resolve`;
      const sent = { resolution: "justified", reason: REASON, actor: ACTOR };
      expect((await request(app).post(unknown).send(sent)).status).toBe(404);
      const malformed = await request(app).post(url).send({ ...sent, resolution: "maybe" });
      expect(malformed.status).toBe(422);
      expect(malformed.body.detail[0].loc).toEqual(["body", "resolution"]);
      // Nothing moved: the block is still the open one it was before the two refusals.
      expect(await toolBlocks(fixture)).toHaveLength(1);
      expect(await resolutionEvents(fixture)).toEqual([]);
    });
  });

  it.each(REQUIRED_TEXT_CASES)("refuses %s with 422 and appends nothing", async (slug, body, field) => {
    await withBlocks(`blocks-http-resolve-required-${slug}`, async (fixture, app) => {
      const { url } = await openBlock(fixture);
      const response = await request(app).post(url).send(body);
      expect(response.status).toBe(422);
      expect(response.body.detail[0].loc).toEqual(["body", field]);
      expect(await toolBlocks(fixture)).toHaveLength(1);
      expect(await resolutionEvents(fixture)).toEqual([]);
    });
  });
});

describe("the resolve route records the first verdict as a resolution event", () => {
  it("answers 200, refuses the second with 409, and keeps the first", async () => {
    await withBlocks("blocks-http-resolve", async (fixture, app) => {
      const { url } = await openBlock(fixture);
      const body = { resolution: "justified", reason: REASON, actor: ACTOR };
      const first = await request(app).post(url).send(body);
      expect(first.status).toBe(200);
      expect(first.body.status).toBe("justified");
      expect(first.body.note).toBeNull();
      expect(await resolutionEvents(fixture)).toHaveLength(1);
      const second = await request(app).post(url).send({ ...body, resolution: "rejected" });
      expect(second.status).toBe(409);
      const [kept] = await toolBlocks(fixture, "justified");
      expect(kept?.["note"]).toBeNull();
      expect(kept?.["resolvedAt"]).toBe(first.body.resolvedAt);
      expect(await resolutionEvents(fixture)).toHaveLength(1);
    });
  });
});

describe("the justified answer stores reason and actor verbatim and derives the row", () => {
  it("keeps note null, dates resolvedAt by the event, and a second answer leaves the bytes identical", async () => {
    await withBlocks("blocks-probe-verbatim", async (fixture, app) => {
      const { token, url } = await openBlock(fixture);
      const reason = "the newer source states the other period";
      const actor = "  Ana (unverified)  ";
      const first = await request(app).post(url).send({ resolution: "justified", reason, actor });
      expect(first.status).toBe(200);
      const events = await resolutionEvents(fixture);
      expect(events).toHaveLength(1);
      const event = events[0];
      expect(event?.payload).toMatchObject({ reason, actor, decision: "justified" });
      const resolvedAt = new Date(String(first.body.resolvedAt)).toISOString();
      expect(resolvedAt).toBe(event?.occurredAt.toISOString());
      const [block] = await toolBlocks(fixture, "justified");
      expect(block?.["note"]).toBeNull();
      const before = await storedBytes(fixture);

      const body = { resolution: "rejected", reason, actor };
      expect((await request(app).post(url).send(body)).status).toBe(409);
      const args = { stackId: fixture.stackId, token, ...body };
      const tool = payloadOf(await callTool("resolve_contradiction_block", args, { database: fixture.db }));
      expect((tool as Record<string, unknown>)["reason"]).toBe("already_resolved");
      expect(await storedBytes(fixture)).toBe(before);
      expect(await resolutionEvents(fixture)).toHaveLength(1);
    });
  });
});

describe("a block whose finding names zero rows is refused and writes nothing", () => {
  it("answers 409 with the tool sentence, the bytes unchanged and no resolution event", async () => {
    await withFinding("blocks-probe-rowless", ROWLESS_FINDING, async (fixture, app) => {
      const before = await storedBytes(fixture);
      const { token, url } = await openBlock(fixture);
      const body = { resolution: "justified", reason: REASON, actor: ACTOR };
      const response = await request(app).post(url).send(body);
      expect(response.status).toBe(409);
      expect(response.body.detail).toBe(
        `Contradiction block '${token}' cannot be answered: its finding names 0 affected rows, ` +
          "and a resolution records one or two sides.",
      );
      expect(await storedBytes(fixture)).toBe(before);
      expect(await resolutionEvents(fixture)).toEqual([]);
    });
  });
});
