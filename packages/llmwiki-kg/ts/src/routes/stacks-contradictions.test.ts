/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-contradictions.test.ts
 * @description S5: the HTTP twin of the contradiction reader, on the same stored rows.
 *
 * ## Why the assertion is EQUALITY against the tool
 *
 * A hand-written expectation beside a hand-written route would be two opinions about one payload,
 * and the two surfaces exist precisely so a client can read either. So the body is compared with
 * what `list_contradictions` answers for the same Stack on the same handle: one opinion, and the
 * case fails the day either side drifts.
 *
 * ## Why the rows come from a real compile
 *
 * The same reason the MCP half gives: the finding has to be one the product produced. The route is
 * driven twice in one transaction-free sequence — compile writes, the GET reads — and nothing is
 * inserted by hand.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// FIRST import, and it must stay first: the provider layer reads `process.env` once.
import "../core/extraction-provider-env.js";

import express from "express";
import type { Express } from "express";
import request from "supertest";

import { createRequireApiKey } from "../auth.js";
import { parseConfig } from "../config.js";
import { createRequestTransactionWrapper, createTransactionRunner } from "../db.js";
import {
  disableEngine,
} from "../core/contradiction/contradiction-transport-fixtures.js";
import { citaPairNoNodeCandidates } from "../core/contradiction/contradiction-test-fixtures.js";
import {
  installFetchStub,
  setToolResponse,
  uninstallFetchStub,
} from "../core/extraction-harness.js";
import { callTool } from "../mcp/dispatch.js";
import { payloadOf } from "../mcp-harness.js";
import { createIngestRouter } from "./ingest.js";
import { createStacksRouter } from "./stacks.js";
import {
  createDocument,
  createStack,
  database,
  deleteFixtureRows,
  ingestUrl,
  skipReason,
  useDomainPrefix,
} from "./ingest-harness.js";
import { compileWithEngine } from "./ingest/ingest-compile-helpers.js";

useDomainPrefix("contradiction-reader-http");

/** The prose of the document every case ingests; the rows come from the answer, not from this. */
const BODY = "El manual cita la política de retención y también la política de borrado.";

/**
 * The app under test: the ingest router the compile arrives on, and the `/stacks` router whose new
 * read route is the subject. Mounted together because the compile has to happen through the REAL
 * route before the read has anything to answer.
 *
 * @returns The composed app, on the fixture's own database.
 */
function appFor(): Express {
  const run = createTransactionRunner(database());
  const wrap = createRequestTransactionWrapper(database());
  const apiKey = createRequireApiKey(parseConfig({ AKS_API_KEY: "" }));
  const app = express();
  app.use(express.json({ strict: false }));
  app.use("/stacks", createStacksRouter({ wrap, apiKey }));
  app.use(createIngestRouter({ wrap, apiKey, run, decisions: () => undefined }));
  return app;
}

/**
 * Ingest and compile one document with the engine on, so the table holds the compile's own row.
 *
 * @returns The Stack the row landed on.
 */
async function compiledStack(app: Express): Promise<string> {
  const extraction = citaPairNoNodeCandidates();
  const stackId = await createStack();
  const documentId = await createDocument(stackId, BODY);
  setToolResponse([extraction]);
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  // The compile REFUSES a grave judgement (`409 compile_withheld_by_contradiction`) and stores
  // every row of it, so the rows below exist either way; what this helper needs is the rows. It
  // names the OPEN contract because the Stack declares no ontology and the fixture extraction is
  // free-form.
  await compileWithEngine(app, { stackId, documentId }, extraction);
  return stackId;
}

beforeEach(async () => {
  await deleteFixtureRows();
  installFetchStub();
});

afterEach(async () => {
  disableEngine();
  uninstallFetchStub();
  await deleteFixtureRows();
});

describe.skipIf(skipReason !== false)("GET /stacks/:stackId/contradictions", () => {
  it("answers the same rows the tool answers for the same Stack", async () => {
    const app = appFor();
    const stackId = await compiledStack(app);
    const response = await request(app).get(`/stacks/${stackId}/contradictions`);
    expect(response.status).toBe(200);
    const twin = payloadOf(
      await callTool("list_contradictions", { stackId }, { database: database() }),
    );
    expect(response.body).toEqual(twin);
    expect(twin).not.toEqual([]);
  });
});
