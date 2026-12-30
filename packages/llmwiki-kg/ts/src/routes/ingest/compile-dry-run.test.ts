/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-dry-run.test.ts
 * @description The compile route's `dry_run` override (S3).
 *
 * WHY THIS FILE EXISTS. The spend brake refuses an over-cap compile with `413`, which is
 * the right answer to "do it" and the wrong answer to "tell me whether you would". Before
 * this override an operator had no way to ask what a document would cost without either
 * paying for it or provoking a refusal whose remedy — "raise the cap or ingest a smaller
 * document" — was unreachable information.
 *
 * `dry_run` answers both halves in one request: the plan this run would cost, and whether
 * that plan would be refused. The REAL run keeps refusing with `413`, and the over-cap
 * case below pins the two behaviours against each other in the same test so the pair
 * cannot drift apart.
 *
 * ## Zero spend is measured, not asserted
 *
 * `toolCalls()` and `embeddingCalls()` read the recording fetch double after the stub is
 * reinstalled, so the ingest phase's own embeddings cannot be mistaken for the dry run's
 * spend. A before/after `stackFingerprint` proves the same about stored rows — including
 * their CONTENT, so an `UPDATE` fails it and not just an insert.
 */

import "../../core/extraction-provider-env.js";

import { describe, expect, it } from "vitest";

import request from "supertest";
import type { Express } from "express";

import { KG_EXTRACTION_REQUEST_CAP_ENV_VAR } from "@repo/foundation/extraction-request-cap";

import { embeddingCalls, toolCalls } from "../../core/extraction-harness.js";
import {
  RESPONSE_KEYS,
  compileUrl,
  createDocument,
  createStack,
  ingestUrl,
  skipReason,
  stackFingerprint,
  useDomainPrefix,
} from "../ingest-harness.js";
import {
  COMPILE_LONG_BODY as LONG_BODY,
  PLAN_KEYS,
  ingestCompileDocument as ingested,
  setExtractionRequestCap as setCap,
  useCompilePlanSuite,
} from "./compile-test-helpers.js";

useDomainPrefix("dry-run");

/** A document that chunks into exactly one piece. */
const BODY =
  "El runbook deja sin efecto la política anterior. El coordinador revisa el runbook.";

let app: Express;
useCompilePlanSuite((next) => {
  app = next;
});

describe.skipIf(skipReason !== false)("compile dry run reports the plan (S3)", () => {
  it("answers the plan for an under-cap document and spends nothing", async () => {
    const world = await ingested(app, BODY);
    const before = await stackFingerprint(world.stackId);
    setCap("5");

    const response = await request(app)
      .post(compileUrl(world.stackId, world.documentId, "?dry_run=true"))
      .expect(200);

    // The whole payload, so a plan can never be mistaken for a compile result: it
    // carries no `chunks_read`, no `entities_extracted` and no `relationships_written`.
    expect(response.body).toEqual({
      dry_run: true,
      planned_chunks: before.chunks,
      planned_chat_requests: before.chunks,
      cap: 5,
      would_refuse: false,
      reused_chunks: 0,
    });
    expect(Object.keys(response.body)).toEqual(PLAN_KEYS);
    expect(toolCalls()).toBe(0);
    expect(embeddingCalls()).toBe(0);
    expect(await stackFingerprint(world.stackId)).toEqual(before);
  });
});

describe.skipIf(skipReason !== false)("compile dry run answers a refusal question (S3)", () => {
  it("plans an over-cap document as would_refuse while the real run still answers 413", async () => {
    const world = await ingested(app, LONG_BODY);
    const before = await stackFingerprint(world.stackId);
    expect(before.chunks).toBeGreaterThan(1);
    const cap = before.chunks - 1;
    setCap(String(cap));

    const plan = await request(app)
      .post(compileUrl(world.stackId, world.documentId, "?dry_run=true"))
      .expect(200);

    expect(plan.body).toEqual({
      dry_run: true,
      planned_chunks: before.chunks,
      planned_chat_requests: before.chunks,
      cap,
      would_refuse: true,
      reused_chunks: 0,
    });
    expect(toolCalls()).toBe(0);
    expect(embeddingCalls()).toBe(0);
    expect(await stackFingerprint(world.stackId)).toEqual(before);

    // The SAME document, the same cap, without the override: still refused, still
    // spending nothing. The pair is pinned here so neither half can drift.
    const real = await request(app)
      .post(compileUrl(world.stackId, world.documentId))
      .expect(413);
    expect(real.body.detail).toContain(KG_EXTRACTION_REQUEST_CAP_ENV_VAR);
    expect(await stackFingerprint(world.stackId)).toEqual(before);
    expect(toolCalls()).toBe(0);
  });
});

describe.skipIf(skipReason !== false)("compile dry run cannot plan a misconfiguration (S3)", () => {
  it("still answers 500 for an unusable cap value instead of a plan", async () => {
    const world = await ingested(app, BODY);
    const before = await stackFingerprint(world.stackId);
    setCap("0");

    const response = await request(app)
      .post(compileUrl(world.stackId, world.documentId, "?dry_run=true"))
      .expect(500);

    expect(response.body.detail).toContain(KG_EXTRACTION_REQUEST_CAP_ENV_VAR);
    expect(await stackFingerprint(world.stackId)).toEqual(before);
    expect(toolCalls()).toBe(0);
  });
});

describe.skipIf(skipReason !== false)("compile dry run is validated like its siblings (S3)", () => {
  it("refuses an uninterpretable dry_run value in the query section", async () => {
    const world = await ingested(app, BODY);
    const before = await stackFingerprint(world.stackId);

    const response = await request(app)
      .post(compileUrl(world.stackId, world.documentId, "?dry_run=maybe"))
      .expect(422);

    const detail = response.body.detail as Array<{ type: string; loc: string[] }>;
    expect(detail).toHaveLength(1);
    expect(detail[0]?.loc).toEqual(["query", "dry_run"]);
    expect(detail[0]?.type).toBe("bool_parsing");
    expect(await stackFingerprint(world.stackId)).toEqual(before);
    expect(toolCalls()).toBe(0);
  });
});

describe.skipIf(skipReason !== false)("dry_run is a compile-only override (S3, ingest contract)", () => {
  it("leaves ingest identical for every value while compile refuses one and plans the other", async () => {
    setCap("5");
    const stackId = await createStack();
    const documentId = await createDocument(stackId, BODY);
    // Ingest answers exactly as it did before the override existed: `dry_run` is not one of
    // its query parameters, so an uninterpretable value is not a validation failure here.
    const ignored = await request(app)
      .post(ingestUrl(stackId, documentId, "?dry_run=maybe"))
      .expect(200);
    expect(Object.keys(ignored.body)).toEqual([...RESPONSE_KEYS]);

    const flagged = await request(app)
      .post(ingestUrl(stackId, documentId, "?dry_run=true"))
      .expect(200);
    expect(Object.keys(flagged.body)).toEqual([...RESPONSE_KEYS]);
    expect(embeddingCalls()).toBeGreaterThan(0);
    expect(toolCalls()).toBe(0);

    // The compile route is where the flag means something: refused as garbage …
    const refused = await request(app)
      .post(compileUrl(stackId, documentId, "?dry_run=maybe"))
      .expect(422);
    expect(refused.body.detail).toHaveLength(1);
    expect(refused.body.detail[0].loc).toEqual(["query", "dry_run"]);
    expect(refused.body.detail[0].type).toBe("bool_parsing");

    // … and a plan when it parses.
    const planned = await request(app)
      .post(compileUrl(stackId, documentId, "?dry_run=true"))
      .expect(200);
    expect(planned.body).toEqual({
      dry_run: true,
      planned_chunks: 1,
      planned_chat_requests: 1,
      cap: 5,
      would_refuse: false,
      reused_chunks: 0,
    });
  });
});

describe.skipIf(skipReason !== false)("the ingest route ignores dry_run (S6)", () => {
  it("still stores the chunks and answers the ingest shape unchanged", async () => {
    const stackId = await createStack();
    const documentId = await createDocument(stackId, BODY);

    const response = await request(app)
      .post(ingestUrl(stackId, documentId, "?dry_run=true"))
      .expect(200);

    // The flag is a compile override; the shared parser accepting it must not give the
    // ingest phase a second behaviour.
    expect(Object.keys(response.body)).toEqual([...RESPONSE_KEYS]);
    expect(response.body).not.toHaveProperty("dry_run");
    expect(response.body).toMatchObject({ chunks_created: 1, entities_extracted: 0 });
    // It really ran: the chunk was embedded, and no chat request was sent.
    expect(embeddingCalls()).toBeGreaterThan(0);
    expect(toolCalls()).toBe(0);
    const after = await stackFingerprint(stackId);
    expect(after.chunks).toBe(1);
    expect(after.entities).toBe(0);
  });
});
