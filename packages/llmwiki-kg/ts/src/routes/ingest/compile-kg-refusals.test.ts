/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-kg-refusals.test.ts
 * @description The refusals `POST /stacks/:stackId/compile-kg` answers before compiling anything:
 * the contract envelope with `invalid_request`, `unknown_stack`, `stack_inactive`,
 * `stack_lookup_failed` and `provider_unavailable`, plus the auth and origin parity the route
 * inherits from the document compile route.
 */
import "../../core/extraction-provider-env.js";

import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";

import { INVALID_API_KEY_DETAIL, createRequireApiKey } from "../../auth.js";
import { parseConfig } from "../../config.js";
import { createTransactionRunner } from "../../db.js";
import type { TransactionRunner } from "./compile-chunks.js";
import { COMPILE_MISSING_RUNNER_MESSAGE } from "./compile.js";
import { setToolResponse, uninstallFetchStub, toolCalls } from "../../core/extraction-harness.js";
import {
  createStack,
  database,
  deleteFixtureRows,
  skipReason,
  stackSnapshot,
  useDomainPrefix,
} from "../ingest-harness.js";
import {
  buildCompileKgApp,
  buildCompileKgRunnerlessApp,
  compileKgUrl,
  declareStackOntology,
  deactivateStack,
  ingestStored,
  resetStub,
} from "./compile-kg-fixtures.js";

useDomainPrefix("compile-kg-refusals");

/** The malformed-id sentence this route answers `400 invalid_request` with. */
const INVALID_STACK_ID =
  "`stackId` must be a Stack UUID; any other segment names no Stack, so nothing was read.";

/** The API key this file configures on the parity app. */
const API_KEY = "compile-kg-test-key";

/** One document's extraction answer, for the embeddings-gap control. */
const ANSWER = {
  triplets: [
    {
      subject: { type: "document", name: "runbook" },
      relation: { type: "deja sin efecto" },
      object: { type: "policy", name: "política anterior" },
    },
  ],
  entities: [],
};

/** The `it` every case in this file uses, skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

let app: Express;

beforeEach(async () => {
  await deleteFixtureRows();
  app = buildCompileKgApp();
  resetStub();
});

afterEach(async () => {
  uninstallFetchStub();
  await deleteFixtureRows();
});

/** Sets environment overrides and returns the previous values for restoration. */
function swapEnv(overrides: Record<string, string>): Record<string, string | undefined> {
  const saved: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(overrides)) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
  return saved;
}

/** Puts environment variables back, deleting those that were absent. */
function restoreEnv(saved: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

/** The same app shape with the API key enabled, so the shared router guard is observable. */
function authApp(): Express {
  return buildCompileKgApp({ apiKey: createRequireApiKey(parseConfig({ AKS_API_KEY: API_KEY })) });
}

  test("answers 400 invalid_request for a malformed stackId", async () => {
    const response = await request(app).post("/stacks/not-a-uuid/compile-kg").expect(400);

    expect(response.body).toEqual({
      error: { code: "invalid_request", message: INVALID_STACK_ID },
    });
  });

  test("answers 404 unknown_stack for a Stack that does not exist", async () => {
    const stackId = randomUUID();

    const response = await request(app).post(compileKgUrl(stackId)).expect(404);

    expect(response.body).toEqual({
      error: { code: "unknown_stack", message: `No Stack '${stackId}' exists.` },
    });
  });

  test("answers 404 stack_inactive for a retired Stack and writes nothing", async () => {
    const stackId = await createStack();
    await ingestStored(app, stackId, "El runbook cita la política.");
    await deactivateStack(stackId);
    const before = await stackSnapshot(stackId);

    const response = await request(app).post(compileKgUrl(stackId)).expect(404);

    expect(response.body).toEqual({
      error: {
        code: "stack_inactive",
        message: `Stack '${stackId}' exists but is inactive, so it cannot serve this request.`,
      },
    });
    expect(await stackSnapshot(stackId)).toEqual(before);
    expect(toolCalls()).toBe(0);
  });

  test("answers 503 stack_lookup_failed when the Stack lookup throws", async () => {
    const stackId = await createStack();
    const realRun = createTransactionRunner(database());
    let calls = 0;
    const failingRun: TransactionRunner = (work) => {
      calls += 1;
      return calls === 1 ? Promise.reject(new Error("connection refused")) : realRun(work);
    };
    const failingApp = buildCompileKgApp({ run: failingRun });

    const response = await request(failingApp).post(compileKgUrl(stackId)).expect(503);

    expect(response.body).toEqual({
      error: {
        code: "stack_lookup_failed",
        message: `Could not verify Stack '${stackId}': connection refused`,
      },
    });
    expect(calls).toBe(1);
    expect(toolCalls()).toBe(0);
  });

  test("answers 503 provider_unavailable, not 500, and writes nothing", async () => {
    const stackId = await createStack();
    await declareStackOntology(stackId);
    await ingestStored(app, stackId, "El runbook cita la política.");
    const before = await stackSnapshot(stackId);
    const saved = swapEnv({ EXTRACTION_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "" });
    try {
      const response = await request(app).post(compileKgUrl(stackId)).expect(503);

      expect(response.body).toEqual({
        error: {
          code: "provider_unavailable",
          message: "Provider is not configured: ANTHROPIC_API_KEY is empty. Set it and retry.",
        },
      });
      expect(await stackSnapshot(stackId)).toEqual(before);
      expect(toolCalls()).toBe(0);
    } finally {
      restoreEnv(saved);
    }
  });

  test("does not refuse when only the embeddings provider is unconfigured", async () => {
    const stackId = await createStack();
    await declareStackOntology(stackId);
    await ingestStored(app, stackId, "El runbook deja sin efecto la política anterior.");
    setToolResponse([ANSWER]);
    const saved = swapEnv({ EMBEDDING_PROVIDER: "openai", OPENAI_API_KEY: "" });
    try {
      const response = await request(app).post(compileKgUrl(stackId)).expect(200);
      expect(response.body.totals).toMatchObject({ documents: 1, compiled: 1 });
    } finally {
      restoreEnv(saved);
    }
  });

  test("answers 500 internal_error when mounted without a bounded transaction runner", async () => {
    const stackId = await createStack();
    await declareStackOntology(stackId);
    await ingestStored(app, stackId, "El runbook deja sin efecto la política anterior.");
    const before = await stackSnapshot(stackId);
    const runnerless = buildCompileKgRunnerlessApp();

    const response = await request(runnerless).post(compileKgUrl(stackId)).expect(500);

    expect(response.body).toEqual({
      error: { code: "internal_error", message: COMPILE_MISSING_RUNNER_MESSAGE },
    });
    expect(await stackSnapshot(stackId)).toEqual(before);
    expect(toolCalls()).toBe(0);
  });

  test("requires the API key on both routes with the same 401 body", async () => {
    const guarded = authApp();

    const kg = await request(guarded).post("/stacks/not-a-uuid/compile-kg").expect(401);
    const document = await request(guarded)
      .post("/stacks/not-a-uuid/documents/also-not-a-uuid/compile")
      .expect(401);

    expect(kg.body).toEqual({ detail: INVALID_API_KEY_DETAIL });
    expect(document.body).toEqual({ detail: INVALID_API_KEY_DETAIL });
  });

  test("admits the key and reaches the handler as the document compile route does", async () => {
    const guarded = authApp();

    const kg = await request(guarded)
      .post("/stacks/not-a-uuid/compile-kg")
      .set("X-API-Key", API_KEY)
      .expect(400);
    const document = await request(guarded)
      .post("/stacks/not-a-uuid/documents/also-not-a-uuid/compile")
      .set("X-API-Key", API_KEY)
      .expect(422);

    expect(kg.body).toEqual({
      error: { code: "invalid_request", message: INVALID_STACK_ID },
    });
    expect(document.body).toMatchObject({ detail: expect.any(Array) });
  });

  test("keeps the same cross-site origin behavior as the document compile route", async () => {
    const guarded = authApp();
    const crossSite = {
      Origin: "https://evil.example",
      "Sec-Fetch-Site": "cross-site",
      Host: "untrusted.invalid",
    };

    const kg = await request(guarded)
      .post("/stacks/not-a-uuid/compile-kg")
      .set(crossSite)
      .set("X-API-Key", API_KEY)
      .expect(400);
    const plainKg = await request(guarded)
      .post("/stacks/not-a-uuid/compile-kg")
      .set("X-API-Key", API_KEY)
      .expect(400);
    expect(kg.body).toEqual({ error: { code: "invalid_request", message: INVALID_STACK_ID } });
    expect(kg.body).toEqual(plainKg.body);

    const path = "/stacks/not-a-uuid/documents/also-not-a-uuid/compile";
    const document = await request(guarded)
      .post(path)
      .set(crossSite)
      .set("X-API-Key", API_KEY)
      .expect(422);
    const plainDocument = await request(guarded)
      .post(path)
      .set("X-API-Key", API_KEY)
      .expect(422);
    expect(Object.keys(document.body)).toEqual(["detail"]);
    expect(document.body).toEqual(plainDocument.body);
  });

  test("answers the same cross-site 401 body on both routes without the API key", async () => {
    const guarded = authApp();
    const crossSite = {
      Origin: "https://evil.example",
      "Sec-Fetch-Site": "cross-site",
      Host: "untrusted.invalid",
    };

    const kg = await request(guarded)
      .post("/stacks/not-a-uuid/compile-kg")
      .set(crossSite)
      .expect(401);
    const document = await request(guarded)
      .post("/stacks/not-a-uuid/documents/also-not-a-uuid/compile")
      .set(crossSite)
      .expect(401);

    expect(kg.body).toEqual({ detail: INVALID_API_KEY_DETAIL });
    expect(document.body).toEqual(kg.body);
    expect(document.status).toBe(kg.status);
  });
