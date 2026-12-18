/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-relationship-retirement.test.ts
 * @description S4's HTTP half: `POST /stacks/:stackId/relationships/:relationshipId/retire` answers
 * the MCP tool's own payload unwrapped, with the statuses this repository's routes already use:
 * 200 recorded, 404 unknown Stack or relationship (the tool's own sentence in `detail`), 409 already
 * retired, 422 malformed path argument on the `path` axis before the domain is consulted.
 */
import { describe, expect, it } from "vitest";

import express from "express";
import type { Express } from "express";
import request from "supertest";
import { sql } from "drizzle-orm";
import { createEventStore } from "@repo/foundation/graph-events";

import { createRequireApiKey } from "../auth.js";
import { parseConfig } from "../config.js";
import {
  consolidateEntityRows,
  consolidateRelationshipRowsDetailed,
  registerDocumentRow,
} from "../core/document-consolidation.js";
import { edge, node } from "../core/kg-events/shadow-emission-harness.js";
import { createRequestTransactionWrapper } from "../db.js";
import type { Database } from "../db.js";
import { withKgAxisFixture } from "../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../testing/kg-axis-suite.js";
import { createStacksRouter } from "./stacks.js";

const UNKNOWN_RELATIONSHIP = "22222222-2222-4222-8222-222222222222";
const UNKNOWN_STACK = "33333333-3333-4333-8333-333333333333";
const MALFORMED_STACK = "not-a-uuid";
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

/** The `/stacks` router on the fixture's own handle, which is all these routes read through. */
function appFor(db: Database): Express {
  const router = createStacksRouter({
    wrap: createRequestTransactionWrapper(db),
    apiKey: createRequireApiKey(parseConfig({ AKS_API_KEY: "" })),
  });
  const app = express();
  app.use(express.json({ strict: false }));
  app.use("/stacks", router);
  return app;
}

/** The retirement URL for one Stack and relationship. */
function retireUrl(stackId: string, relationshipId: string): string {
  return `/stacks/${stackId}/relationships/${encodeURIComponent(relationshipId)}/retire`;
}

/** Seed one event-sourced live edge in the fixture's own Stack and answer its row id. */
async function seedEdge(fixture: KgAxisFixture): Promise<string> {
  const seeded = await fixture.db.transaction(async (tx) => {
    const documentId = await registerDocumentRow(tx, {
      stackId: fixture.stackId,
      source: `kg-retire-route/${fixture.stackId}/doc.md`,
      body: "the body",
      title: "doc.md",
    });
    const names = await consolidateEntityRows(tx, fixture.stackId, documentId, [
      node("Alpha"),
      node("Beta"),
    ]);
    await consolidateRelationshipRowsDetailed(
      tx,
      fixture.stackId,
      [edge("Alpha", "Beta", "RELATES_TO", { polarity: "positive", modality: "asserted" })],
      names,
    );
    const found = await tx.execute<{ id: string }>(sql`
      select id from ontology_relationships
      where stack_id = ${fixture.stackId} and type = 'RELATES_TO'`);
    return found[0]?.id ?? null;
  });
  if (seeded === null) throw new Error("retire route seed: no relationship row");
  return seeded;
}

/** One relationship row's validity text, read from the table. */
async function retiredAtOf(fixture: KgAxisFixture, relationshipId: string): Promise<string | null> {
  const rows = await fixture.client<{ retired: string | null }[]>`
    select retired_at::text as retired from ontology_relationships
    where stack_id = ${fixture.stackId} and id = ${relationshipId}`;
  return rows[0]?.retired ?? null;
}

/** The `occurredAt` of the one `EdgeRetired` event this Stack's log holds, as an ISO string. */
async function retiredInstant(fixture: KgAxisFixture): Promise<string | undefined> {
  const store = createEventStore(fixture.db);
  const log = await store.readFrom<Record<string, unknown>>(fixture.stackId, "kg", "0");
  const hit = log.find((entry) => entry.eventType === "EdgeRetired");
  return hit?.occurredAt.toISOString();
}

describe("the retirement route answers the tool's own payload", () => {
  it("answers 200 with the unwrapped retirement payload and projects retired_at", async () => {
    await withKgAxisFixture("retire-route-ok", async (fixture) => {
      const relationshipId = await seedEdge(fixture);
      const response = await request(appFor(fixture.db)).post(
        retireUrl(fixture.stackId, relationshipId),
      );
      expect(response.status).toBe(200);
      expect(Object.keys(response.body).sort()).toEqual([...RETIRED_KEYS].sort());
      expect(response.body).toMatchObject({
        outcome: "retired",
        relationshipId,
        from: "alpha",
        to: "beta",
        type: "RELATES_TO",
        polarity: "positive",
        modality: "asserted",
        message: `Relationship '${relationshipId}' retired`,
      });
      const instant = await retiredInstant(fixture);
      expect(response.body.retiredAt).toBe(instant);
      expect(new Date(String(await retiredAtOf(fixture, relationshipId))).toISOString()).toBe(instant);
    });
  });
});

describe("the retirement route maps each refusal onto its status and sentence", () => {
  it("answers 404 with the tool's sentence for a relationship no row carries", async () => {
    await withKgAxisFixture("retire-route-404-edge", async (fixture) => {
      await seedEdge(fixture);
      const response = await request(appFor(fixture.db)).post(
        retireUrl(fixture.stackId, UNKNOWN_RELATIONSHIP),
      );
      expect(response.status).toBe(404);
      expect(response.body).toEqual({
        detail: `Relationship '${UNKNOWN_RELATIONSHIP}' not found`,
      });
    });
  });

  it("answers 409 with the tool's sentence on a second retirement", async () => {
    await withKgAxisFixture("retire-route-409", async (fixture) => {
      const relationshipId = await seedEdge(fixture);
      const app = appFor(fixture.db);
      await request(app).post(retireUrl(fixture.stackId, relationshipId)).expect(200);
      const second = await request(app).post(retireUrl(fixture.stackId, relationshipId));
      expect(second.status).toBe(409);
      expect(second.body).toEqual({
        detail: `Relationship '${relationshipId}' is already retired`,
      });
    });
  });

  it("answers 404 with the tool's sentence for a Stack no row carries", async () => {
    await withKgAxisFixture("retire-route-404-stack", async (fixture) => {
      const response = await request(appFor(fixture.db)).post(
        retireUrl(UNKNOWN_STACK, UNKNOWN_RELATIONSHIP),
      );
      expect(response.status).toBe(404);
      expect(response.body).toEqual({
        detail:
          `Relationship '${UNKNOWN_RELATIONSHIP}' was not retired: ` +
          `Stack '${UNKNOWN_STACK}' not found`,
      });
    });
  });

});

describe("a relationshipId that is not a uuid is a domain refusal, not an internal error", () => {
  it("answers 404 with the tool's sentence for a relationshipId that is not a uuid", async () => {
    await withKgAxisFixture("retire-route-404-malformed-id", async (fixture) => {
      const response = await request(appFor(fixture.db)).post(
        retireUrl(fixture.stackId, "not-a-uuid"),
      );
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ detail: `Relationship 'not-a-uuid' not found` });
    });
  });
});

describe("the retirement route refuses argument errors as 422 before the domain", () => {
  it("answers 422 on the path axis for a malformed stackId", async () => {
    await withKgAxisFixture("retire-route-422-stack", async (fixture) => {
      const response = await request(appFor(fixture.db)).post(
        retireUrl(MALFORMED_STACK, UNKNOWN_RELATIONSHIP),
      );
      expect(response.status).toBe(422);
      const detail = (response.body as { detail: readonly Record<string, unknown>[] }).detail;
      expect(detail[0]?.["loc"]).toEqual(["path", "stackId"]);
      expect(response.body).not.toHaveProperty("outcome");
    });
  });

  it("answers 422 on the path axis for a blank relationshipId", async () => {
    await withKgAxisFixture("retire-route-422-relationship", async (fixture) => {
      const response = await request(appFor(fixture.db)).post(
        retireUrl(fixture.stackId, " "),
      );
      expect(response.status).toBe(422);
      const detail = (response.body as { detail: readonly Record<string, unknown>[] }).detail;
      expect(detail[0]).toEqual({
        type: "string_pattern_mismatch",
        loc: ["path", "relationshipId"],
        msg: "String should match pattern '\\S'",
        input: " ",
        ctx: { pattern: "\\S" },
      });
      expect(response.body).not.toHaveProperty("outcome");
    });
  });
});
