/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-contradiction-verdicts.test.ts
 * @description S3 clause three, the HTTP twin: `GET /stacks/:stackId/contradiction-verdicts`
 * serves the verdict rows through the SAME store function and the SAME tool the MCP surface uses.
 *
 * ## Why the assertion is EQUALITY against the tool
 *
 * A hand-written expectation beside a hand-written route would be two opinions about one payload.
 * The body is compared with what `list_contradiction_verdicts` answers for the same Stack, so the
 * case fails the day either side drifts.
 *
 * ## Why the rows come from a real compile
 *
 * The same reason the MCP half gives: the row has to be one the product produced. The route is
 * driven twice in one sequence — compile writes, the GET reads — and nothing is inserted by hand.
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
import { createRequestTransactionWrapper, createTransactionRunner } from "../db.js";
import { citaPairNoNodeCandidates } from "../core/contradiction/contradiction-test-fixtures.js";
import {
  disableEngine,
} from "../core/contradiction/contradiction-transport-fixtures.js";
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

useDomainPrefix("contradiction-verdicts-http");

/** The prose of the document every case ingests; the rows come from the answer, not from this. */
const BODY = "El manual cita la política de retención y también la política de borrado.";

/** The route under test, spelled once so a rename cannot leave a case asking a dead path. */
const route = (stackId: string): string => `/stacks/${stackId}/contradiction-verdicts`;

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
 * @param app - The composed app.
 * @returns The Stack the row landed on, and the document the compile attributed it to.
 */
async function compiledStack(app: Express): Promise<{ stackId: string; documentId: string }> {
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
  return { stackId, documentId };
}

/**
 * The evidence one claim of a compiled fixture is expected to serve.
 *
 * A THIRD opinion would be the defect, so it is derived from the harness's own registration rule:
 * the compile attributes both fixture edges to the one document it ingested, under the harness's
 * default filename.
 *
 * @param compiled - The Stack and the document `compiledStack` created.
 * @returns The exact value the served `evidence` key must equal.
 */
function evidenceOfCompiledDocument(compiled: {
  readonly stackId: string;
  readonly documentId: string;
}): Record<string, unknown> {
  return {
    resolution: "stated",
    documents: [
      {
        documentId: compiled.documentId,
        filename: "fixture.txt",
        storagePath: `uploads/${compiled.stackId}/${compiled.documentId}.txt`,
        sizeBytes: Buffer.byteLength(BODY, "utf8"),
        contentType: null,
      },
    ],
  };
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

describe.skipIf(skipReason !== false)("GET /stacks/:stackId/contradiction-verdicts", () => {
  it("answers the same rows the tool answers for the same Stack", async () => {
    const app = appFor();
    const compiled = await compiledStack(app);
    const stackId = compiled.stackId;

    const response = await request(app).get(route(stackId));
    const twin = payloadOf(
      await callTool("list_contradiction_verdicts", { stackId }, { database: database() }),
    ) as readonly Record<string, unknown>[];

    expect(response.status).toBe(200);
    expect(response.body).toEqual(twin);
    expect(twin).not.toEqual([]);
    // The anchor travels on this transport too, with the values the row states rather than a
    // second opinion about them: one edit covers both transports because one mapper produces both.
    const [served] = response.body as readonly Record<string, unknown>[];
    expect(served?.["kind"]).toBe("edge-pair");
    expect(served?.["claimAnchor"]).toBe("claim-pair");
    expect(served?.["claimAId"]).toBe(twin[0]?.["claimAId"]);
    expect(served?.["claimBId"]).toBe(twin[0]?.["claimBId"]);
    expect((served?.["claimA"] as Record<string, unknown>)["resolution"]).toBe("stated");
    expect((served?.["claimB"] as Record<string, unknown>)["resolution"]).toBe("stated");
    // The documents each claim cites travel on this transport too, with their real values.
    const expectedEvidence = evidenceOfCompiledDocument(compiled);
    expect((served?.["claimA"] as Record<string, unknown>)["evidence"]).toEqual(expectedEvidence);
    expect((served?.["claimB"] as Record<string, unknown>)["evidence"]).toEqual(expectedEvidence);
  });

  it("answers an empty list, and 200, for a Stack whose assessment billed nothing", async () => {
    const app = appFor();
    const stackId = await createStack();

    const response = await request(app).get(route(stackId));

    expect(response.status).toBe(200);
    expect(response.body).toEqual([]);
  });

  it("answers 404 for an id no Stack carries, instead of an empty evaluation list", async () => {
    const app = appFor();
    const stackId = randomUUID();

    const response = await request(app).get(route(stackId));

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ detail: `Stack '${stackId}' not found` });
  });
});
