/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-mode-route.test.ts
 * @description The `mode` query contract on both compile routes (S2): absent, `all` and `changed`
 * are accepted with today's body shape (absent resolves to the default `changed`), an invalid mode
 * answers the whole-stack route's `400 invalid_request` envelope and the document route's `422
 * literal_error` at `["query","mode"]` after `dry_run`, and no refused request writes anything.
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import request from "supertest";
import { expect, it } from "vitest";

import { setToolResponse, toolCalls } from "../../core/extraction-harness.js";
import {
  COMPILE_RESPONSE_KEYS,
  compileUrl,
  skipReason,
  stackSnapshot,
  useDomainPrefix,
} from "../ingest-harness.js";
import {
  COMPILE_FIXTURE_ANSWER as ANSWER,
  COMPILE_FIXTURE_BODY as BODY,
  compileKgOk,
  compileKgUrl,
  resetStub,
  seededCompileDocument,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";
import { errorDetailEntries, expectLiteralError } from "./compile-test-helpers.js";

useDomainPrefix("compile-mode");

/** The `it` every case here uses, skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

/** The whole-stack 200 body's declared keys. */
const STACK_KEYS = ["stackId", "documents", "totals"];

/** The refusal the whole-stack route answers a `mode` outside the enum with. */
const MODE_REFUSAL =
  "`mode` must be one of all, changed; any other value names no compile mode, so nothing was read.";

/** The fixture app, adopted from the shared compile-kg lifecycle. */
let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

test("accepts absent, all and changed modes on the whole-stack route with no mode in the body", async () => {
  for (const query of ["", "?mode=all", "?mode=changed"]) {
    const { stackId } = await seededCompileDocument(app);
    setToolResponse([ANSWER]);
    const response = await request(app)
      .post(`${compileKgUrl(stackId)}${query}`)
      .expect(200);
    const body = response.body as Record<string, unknown>;
    expect(Object.keys(body), query).toEqual(STACK_KEYS);
    expect(body, query).not.toHaveProperty("mode");
    expect((body["documents"] as Array<Record<string, unknown>>)[0]?.["status"]).toBe("compiled");
    expect(toolCalls(), query).toBe(1);
  }
});

test("answers 400 invalid_request for an unknown mode on the whole-stack route and writes nothing", async () => {
  const { stackId } = await seededCompileDocument(app);
  const before = await stackSnapshot(stackId);

  const response = await request(app).post(`${compileKgUrl(stackId)}?mode=bogus`).expect(400);

  expect(response.body).toEqual({
    error: { code: "invalid_request", message: MODE_REFUSAL },
  });
  expect(response.body.error.message).toContain("all");
  expect(response.body.error.message).toContain("changed");
  expect(await stackSnapshot(stackId)).toEqual(before);
  expect(toolCalls()).toBe(0);
});

test("treats an absent mode as changed on a warm document and explicit all re-extracts it", async () => {
  const { stackId } = await seededCompileDocument(app);
  setToolResponse([ANSWER]);
  await compileKgOk(app, stackId);
  resetStub();

  const absent = await compileKgOk(app, stackId);
  expect(absent.documents.map((entry) => [entry["status"], entry["reason"]])).toEqual([
    ["skipped", "unchanged"],
  ]);
  expect(toolCalls()).toBe(0);

  resetStub();
  setToolResponse([ANSWER]);
  const all = await compileKgOk(app, stackId, "?mode=all");
  expect(all.documents.map((entry) => entry["status"])).toEqual(["compiled"]);
  expect(toolCalls()).toBe(1);
});

test("accepts absent, all and changed modes on the document route with no mode in the body", async () => {
  for (const query of ["", "?mode=all", "?mode=changed"]) {
    const { stackId, documentId } = await seededCompileDocument(app, BODY);
    setToolResponse([ANSWER]);
    const response = await request(app).post(compileUrl(stackId, documentId, query)).expect(200);
    expect(Object.keys(response.body), query).toEqual([...COMPILE_RESPONSE_KEYS]);
    expect(response.body, query).not.toHaveProperty("mode");
    expect(toolCalls(), query).toBe(1);
  }
});

test("answers 422 literal_error at query mode for an unknown mode on the document route", async () => {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  const before = await stackSnapshot(stackId);

  const response = await request(app)
    .post(compileUrl(stackId, documentId, "?mode=bogus"))
    .expect(422);

  expectLiteralError(response, {
    loc: ["query", "mode"],
    input: "bogus",
    expected: "'all' or 'changed'",
  });
  expect(await stackSnapshot(stackId)).toEqual(before);
  expect(toolCalls()).toBe(0);
});

test("reports an invalid mode after dry_run in the same 422 detail array", async () => {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  const before = await stackSnapshot(stackId);

  const response = await request(app)
    .post(compileUrl(stackId, documentId, "?dry_run=maybe&mode=bogus"))
    .expect(422);

  const detail = errorDetailEntries<{ type: string; loc: string[] }>(response);
  expect(detail.map((entry) => entry.loc)).toEqual([
    ["query", "dry_run"],
    ["query", "mode"],
  ]);
  expect(detail.map((entry) => entry.type)).toEqual(["bool_parsing", "literal_error"]);
  expect(await stackSnapshot(stackId)).toEqual(before);
  expect(toolCalls()).toBe(0);
});

test("refuses empty, uppercase, whitespace and trailing invalid repeated mode with exact envelopes", async () => {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  for (const q of ["?mode=", "?mode=ALL", "?mode=%20all", "?mode=all&mode=bogus"]) {
    const r = await request(app).post(`${compileKgUrl(stackId)}${q}`).expect(400);
    expect(r.body, q).toEqual({ error: { code: "invalid_request", message: MODE_REFUSAL } });
  }
  for (const q of ["?mode=", "?mode=ALL", "?mode=%20all"]) {
    const r = await request(app).post(compileUrl(stackId, documentId, q)).expect(422);
    const detail = errorDetailEntries<{ loc: string[] }>(r);
    expect(detail.map((d) => d.loc), q).toEqual([["query", "mode"]]);
  }
  expect(toolCalls()).toBe(0);
});
