/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-contradictions-resolve.test.ts
 * @description S6: the HTTP twin of `resolve_contradiction`, and the four statuses it answers.
 *
 * ## Why the twin comparison is EQUALITY, two ways
 *
 * A hand-written expectation beside a hand-written route would be two opinions about one payload.
 * So the success case compares the HTTP body with what the TOOL answered for the same status on a
 * sibling finding of the same Stack — the two answers may differ only in the row they name and the
 * instant they recorded, and the case asserts exactly that by replacing those two values and
 * demanding byte equality of everything else. The refusal case needs no normalisation at all: it
 * asks both transports the SAME already-resolved call and demands the same sentence.
 *
 * ## Why the rows are seeded through the store
 *
 * These cases are about the wire, not about the engine: the finding comes from the real write path
 * a compile takes (`persistContradictionFindings`), so the row under test is one the product can
 * produce and the case costs no billed call.
 */
import { describe, expect, it } from "vitest";
import express from "express";
import type { Express } from "express";
import request from "supertest";

import { createRequireApiKey } from "../auth.js";
import { parseConfig } from "../config.js";
import { createRequestTransactionWrapper, type Database } from "../db.js";
import { contradictionEvidenceFingerprint } from "../core/lint/contradiction-evidence.js";
import { persistContradictionFindings } from "../core/lint/contradiction-store.js";
import type { ContradictionFindingInput } from "../core/lint/contradiction-store.js";
import { resolveContradiction } from "../mcp/resolve-contradiction.js";
import { payloadOf } from "../mcp-harness.js";
import { withKgAxisFixture, type KgAxisFixture } from "../testing/kg-axis-suite.js";
import { createStacksRouter } from "./stacks.js";

/** The finding the HTTP side resolves. */
const FINDING: ContradictionFindingInput = {
  id: "kgf:0123456789abcdef",
  rule: "kg.semantic-contradiction",
  severity: "error",
  threat: "HIGH",
  tier: "provider-judgement",
  class: "relationship",
  subject: "USES",
  message: "USES carries two values the assessor judged contradictory.",
};

/** A sibling finding of the same Stack, with an id that sorts after {@link FINDING}'s. */
const SIBLING: ContradictionFindingInput = { ...FINDING, id: "kgf:fedcba9876543210" };

/** A well-formed `kgf:` id no row carries. */
const ABSENT_FINDING = "kgf:0000000000000000";

/** A well-formed Stack id that names no row. */
const ABSENT_STACK = "00000000-0000-4000-8000-000000000000";

/** The `/stacks` router exactly as the app mounts it, on the fixture's own database. */
function appFor(database: Database): Express {
  const app = express();
  app.use(express.json());
  app.use(
    "/stacks",
    createStacksRouter({
      wrap: createRequestTransactionWrapper(database),
      apiKey: createRequireApiKey(parseConfig({})),
    }),
  );
  return app;
}

/** Store findings through the real write path, in one assessment's transaction. */
async function seed(fixture: KgAxisFixture, findings: readonly ContradictionFindingInput[]): Promise<void> {
  const evidence = contradictionEvidenceFingerprint({
    stackId: fixture.stackId,
    touchedEntityIds: ["66666666-6666-4666-8666-666666666666"],
    writtenRelationships: 1,
  });
  await fixture.db.transaction(async (tx) => {
    await persistContradictionFindings(tx, fixture.stackId, findings, evidence);
  });
}

/** The route under test, spelled once so a rename cannot leave a case calling a dead path. */
function resolvePath(stackId: string, findingId: string): string {
  return `/stacks/${stackId}/contradictions/${findingId}/resolve`;
}

/**
 * One payload with the values that IDENTIFY a resolution replaced.
 *
 * The row an answer is about, the instant it recorded and the id its sentence quotes are the only
 * facts two calls for two different findings cannot share; every other key — and every other word
 * of the sentence — is the contract the two transports must agree on.
 */
function withoutIdentity(payload: Record<string, unknown>, findingId: string): Record<string, unknown> {
  return {
    ...payload,
    findingId: "<row>",
    resolvedAt: "<instant>",
    message: String(payload["message"]).replace(findingId, "<row>"),
  };
}

describe("POST /stacks/:stackId/contradictions/:findingId/resolve — the twin", () => {
  it("answers the tool's own payload for the same verdict, differing only in row and instant", async () => {
    await withKgAxisFixture("contradiction-resolve-http", async (fixture) => {
      await seed(fixture, [FINDING, SIBLING]);
      const app = appFor(fixture.db);
      const twin = payloadOf(
        await resolveContradiction(
          { stackId: fixture.stackId, findingId: FINDING.id, status: "mark_disputed" },
          { database: fixture.db },
        ),
      ) as Record<string, unknown>;

      const response = await request(app)
        .post(resolvePath(fixture.stackId, SIBLING.id))
        .send({ status: "mark_disputed" });
      expect(response.status).toBe(200);
      const body = response.body as Record<string, unknown>;
      expect(Object.keys(body)).toEqual(Object.keys(twin));
      expect(withoutIdentity(body, SIBLING.id)).toEqual(withoutIdentity(twin, FINDING.id));
      expect(body["findingId"]).toBe(SIBLING.id);
      expect(String(body["resolvedAt"])).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });
  });
});

describe("POST /stacks/:stackId/contradictions/:findingId/resolve — a verdict that stands", () => {
  it("answers a second resolution as 409, in the tool's own sentence", async () => {
    await withKgAxisFixture("contradiction-resolve-http-twice", async (fixture) => {
      await seed(fixture, [FINDING]);
      const app = appFor(fixture.db);
      await request(app).post(resolvePath(fixture.stackId, FINDING.id)).send({ status: "keep_both" });

      const twice = await request(app)
        .post(resolvePath(fixture.stackId, FINDING.id))
        .send({ status: "human_review" });
      const twin = payloadOf(
        await resolveContradiction(
          { stackId: fixture.stackId, findingId: FINDING.id, status: "human_review" },
          { database: fixture.db },
        ),
      ) as Record<string, unknown>;

      expect(twice.status).toBe(409);
      expect(twin["reason"]).toBe("already_resolved");
      expect(twice.body).toEqual({ detail: twin["message"] });
    });
  });

  it("answers 404 for a finding and for a Stack no row carries", async () => {
    await withKgAxisFixture("contradiction-resolve-http-404", async (fixture) => {
      await seed(fixture, [FINDING]);
      const app = appFor(fixture.db);
      const finding = await request(app)
        .post(resolvePath(fixture.stackId, ABSENT_FINDING))
        .send({ status: "keep_both" });
      const stack = await request(app)
        .post(resolvePath(ABSENT_STACK, FINDING.id))
        .send({ status: "keep_both" });

      expect(finding.status).toBe(404);
      expect(finding.body).toEqual({ detail: `Finding '${ABSENT_FINDING}' not found` });
      expect(stack.status).toBe(404);
      expect(stack.body).toEqual({ detail: `Stack '${ABSENT_STACK}' not found` });
    });
  });

});

describe("POST /stacks/:stackId/contradictions/:findingId/resolve — the body boundary", () => {
  it("answers 422 on the body axis for a status outside the vocabulary, writing nothing", async () => {
    await withKgAxisFixture("contradiction-resolve-http-422", async (fixture) => {
      await seed(fixture, [FINDING]);
      const app = appFor(fixture.db);
      const response = await request(app)
        .post(resolvePath(fixture.stackId, FINDING.id))
        .send({ status: "accepted" });

      expect(response.status).toBe(422);
      const detail = (response.body as { detail: readonly { loc: unknown }[] }).detail;
      expect(detail[0]?.loc).toEqual(["body", "status"]);
      const rows = await fixture.client<{ status: string; resolved_at: string | null }[]>`
        select status, resolved_at from kg_contradiction_findings where stack_id = ${fixture.stackId}`;
      expect(rows).toEqual([{ status: "reported", resolved_at: null }]);
    });
  });
});
