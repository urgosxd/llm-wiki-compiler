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
 */
import { describe, expect, it } from "vitest";

import express from "express";
import type { Express } from "express";
import request from "supertest";

import { createRequireApiKey } from "../auth.js";
import { parseConfig } from "../config.js";
import { contradictionEvidenceFingerprint } from "../core/lint/contradiction-evidence.js";
import { persistContradictionFindings } from "../core/lint/contradiction-store.js";
import type { ContradictionFindingInput } from "../core/lint/contradiction-store.js";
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

/** Seed the one grave finding through the real write path, then work, then let the fixture go. */
async function withBlocks(
  slug: string,
  work: (fixture: KgAxisFixture, app: Express) => Promise<void>,
): Promise<void> {
  await withKgAxisFixture(slug, async (fixture) => {
    await fixture.db.transaction(async (tx) => {
      await persistContradictionFindings(
        tx,
        fixture.stackId,
        [FINDING],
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

describe("POST /stacks/:stackId/contradiction-blocks/:token/resolve", () => {
  it("refuses an unknown token with 404 and a malformed resolution with 422", async () => {
    await withBlocks("blocks-http-resolve-refusals", async (fixture, app) => {
      const [block] = await toolBlocks(fixture);
      const url = `${blocksUrl(fixture.stackId)}/${String(block?.["token"])}/resolve`;
      await request(app).post(`${blocksUrl(fixture.stackId)}/${UNKNOWN_TOKEN}/resolve`)
        .send({ resolution: "justified" })
        .expect(404);
      const malformed = await request(app).post(url).send({ resolution: "maybe" });
      expect(malformed.status).toBe(422);
      expect(malformed.body.detail[0].loc).toEqual(["body", "resolution"]);
      // Nothing moved: the block is still the open one it was before the two refusals.
      expect(await toolBlocks(fixture)).toHaveLength(1);
    });
  });

  it("records the first verdict, refuses the second with 409, and keeps the first", async () => {
    await withBlocks("blocks-http-resolve", async (fixture, app) => {
      const [block] = await toolBlocks(fixture);
      const url = `${blocksUrl(fixture.stackId)}/${String(block?.["token"])}/resolve`;
      const first = await request(app).post(url).send({ resolution: "justified", note: "different periods" });
      expect(first.status).toBe(200);
      expect(first.body.status).toBe("justified");
      expect(first.body.note).toBe("different periods");
      await request(app).post(url).send({ resolution: "rejected" }).expect(409);
      const [kept] = await toolBlocks(fixture, "justified");
      expect(kept?.["note"]).toBe("different periods");
      expect(kept?.["resolvedAt"]).toBe(first.body.resolvedAt);
    });
  });
});
