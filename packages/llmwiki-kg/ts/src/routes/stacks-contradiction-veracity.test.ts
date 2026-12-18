/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-contradiction-veracity.test.ts
 * @description T5 clause, the HTTP twin: `GET /stacks/:stackId/contradiction-veracity` serves the
 * veracity view through the SAME tool the MCP surface answers with, and refuses a Stack with no
 * verdict row with the SAME sentence, as a status instead of an error envelope.
 *
 * ## Why the assertion is EQUALITY against the tool
 *
 * A hand-written expectation beside a hand-written route would be two opinions about one payload.
 * The body is compared with what `contradiction_veracity` answers for the same Stack, so the case
 * fails the day either side drifts.
 *
 * ## Why the refusal is a status here and an `isError` there
 *
 * `toolPayload` refuses an error result rather than parsing it, so a route that passed the refusal
 * through would answer a body no client could read. The status carries the same sentence the tool's
 * own message carries, from the same builder, and the case asserts both sides of that.
 */
import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

// FIRST import, and it must stay first: the provider layer reads `process.env` once.
import "../core/extraction-provider-env.js";

import express from "express";
import type { Express } from "express";
import request from "supertest";

import { createRequireApiKey } from "../auth.js";
import { parseConfig } from "../config.js";
import { createRequestTransactionWrapper } from "../db.js";
import { persistContradictionVerdicts } from "../core/lint/contradiction-verdict-store.js";
import type {
  ContradictionVerdictInput,
  StoredVerdictKind,
} from "../core/lint/contradiction-verdict-store.js";
import { callTool } from "../mcp/dispatch.js";
import { payloadOf } from "../mcp-harness.js";
import { createStacksRouter } from "./stacks.js";
import { createStack, database, deleteFixtureRows, skipReason, useDomainPrefix } from "./ingest-harness.js";

useDomainPrefix("contradiction-veracity-http");

/** The tool the route is the twin of, spelled once so a rename cannot leave a dead name. */
const TOOL = "contradiction_veracity";

/** The route under test, spelled once. */
const route = (stackId: string): string => `/stacks/${stackId}/contradiction-veracity`;

/** The status the empty population is refused with, pinned: a state refusal about rows. */
const REFUSED_STATUS = 409;

/** What the population states in words, pinned exactly as the tool pins it. */
const POPULATION_LABEL =
  "every kg_contradiction_verdicts row this Stack stores, each one counted under the" +
  " classification, the severity band and the rule the model answered";

/** The refusal sentence both transports answer an unreadable population with. */
const refusalOf = (stackId: string): string =>
  `No contradiction verdict rows were read for Stack '${stackId}' in kg_contradiction_verdicts:` +
  " zero rows read is not zero contradictions.";

/**
 * The app under test: the `/stacks` router whose read route is the subject.
 *
 * @returns The composed app, on the fixture's own database.
 */
function appFor(): Express {
  const wrap = createRequestTransactionWrapper(database());
  const apiKey = createRequireApiKey(parseConfig({ AKS_API_KEY: "" }));
  const app = express();
  app.use(express.json({ strict: false }));
  app.use("/stacks", createStacksRouter({ wrap, apiKey }));
  return app;
}

/**
 * One verdict row, with every field the store requires.
 *
 * @param candidateKey - The row's identity beside the Stack.
 * @param kind - Which pass produced it.
 * @param claimAId - The first anchor, or `null`.
 * @param claimBId - The second anchor, or `null`.
 * @returns The row to store.
 */
function row(
  candidateKey: string,
  kind: StoredVerdictKind,
  claimAId: string | null,
  claimBId: string | null,
): ContradictionVerdictInput {
  return {
    candidateKey,
    kind,
    claimAId,
    claimBId,
    rule: kind === "edge-pair" ? "kg.semantic-contradiction" : "kg.semantic-node-conflict",
    classification: "direct_contradiction",
    severityBand: "severe",
    confidence: 0.9,
    sufficiency: 0.9,
    explanation: "the two assertions cannot both hold",
    becameFinding: false,
    findingId: null,
  };
}

/**
 * Store this route's population, through the production writer.
 *
 * @param stackId - The Stack the rows belong to.
 */
async function writeVerdicts(stackId: string): Promise<void> {
  const verdicts = [
    row("k1", "edge-pair", "edge-a1", "edge-b1"),
    row("k2", "edge-pair", null, null),
    // HISTORICAL kind: no current pass produces it since `odd/tasks/node-pass-cull.md` S1, and the
    // route must keep counting stored rows that already carry it and its rule verbatim.
    row("k3", "node-node", null, null),
  ];
  await database().transaction(async (tx) => {
    await persistContradictionVerdicts(tx, stackId, verdicts);
  });
}

beforeEach(async () => {
  await deleteFixtureRows();
});

afterEach(async () => {
  await deleteFixtureRows();
});

describe.skipIf(skipReason !== false)("GET /stacks/:stackId/contradiction-veracity", () => {
  it("serves exactly what the tool serves for the same Stack", async () => {
    const app = appFor();
    const stackId = await createStack();
    await writeVerdicts(stackId);

    const response = await request(app).get(route(stackId));
    const twin = payloadOf(
      await callTool(TOOL, { stackId }, { database: database() }),
    ) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(response.body).toEqual(twin);
    // The real values, stated on this transport too: the population and its three breakdowns.
    expect(response.body).toEqual({
      stackId,
      population: { table: "kg_contradiction_verdicts", verdictRowsRead: 3, label: POPULATION_LABEL },
      byClassification: { direct_contradiction: 3 },
      bySeverityBand: { severe: 3 },
      byRule: { "kg.semantic-contradiction": 2, "kg.semantic-node-conflict": 1 },
      anchors: { nullAnchor: 2, notEdgePair: 1, recordedPair: 1 },
    });
  });

  it("refuses a Stack with no verdict row with the same sentence, as a status", async () => {
    const app = appFor();
    const stackId = await createStack();

    const response = await request(app).get(route(stackId));

    // LOUD: a status and one sentence, and no zeroed breakdown to mistake for a measurement.
    expect(response.status).toBe(REFUSED_STATUS);
    expect(response.body).toEqual({ detail: refusalOf(stackId) });
    expect(Object.keys(response.body)).toEqual(["detail"]);
  });

  it("answers the sibling routes' 404 for an id no Stack carries, not the new refusal", async () => {
    const app = appFor();
    const stackId = randomUUID();

    const response = await request(app).get(route(stackId));

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ detail: `Stack '${stackId}' not found` });
  });
});
