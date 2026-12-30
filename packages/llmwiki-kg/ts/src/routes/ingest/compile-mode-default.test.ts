/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-mode-default.test.ts
 * @description The KG compile default `mode` is `changed` (deliberate contract change: it was
 * `all`): a warm unchanged document costs zero extraction calls under an absent mode on the
 * whole-stack route, the per-document route and MCP `compile_kg`; explicit `mode:"all"` re-extracts
 * everything; a dry run under the default plans L2 misses only; and a cold compile is identical
 * under the default and explicit `all`.
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import request from "supertest";
import { expect, it } from "vitest";

import { setToolResponse, toolCalls } from "../../core/extraction-harness.js";
import { callCompileKg, withoutDurations } from "../../mcp/compile-kg-test-helpers.js";
import { compileUrl, skipReason, useDomainPrefix } from "../ingest-harness.js";
import {
  COMPILE_FIXTURE_ANSWER as ANSWER,
  COMPILE_FIXTURE_BODY as BODY,
  chunkRowsOf,
  compileKgOk,
  resetStub,
  rewriteChunkAt,
  seededCompileDocument,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";
import { expectTotals } from "./compile-test-helpers.js";

useDomainPrefix("compile-mode-default");

/** The `it` every case here uses, skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

/** The fixture app, adopted from the shared compile-kg lifecycle. */
let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

/** One answer per stored chunk, so every chunk extracts cleanly. */
function answersFor(chunks: number): unknown[] {
  return Array.from({ length: chunks }, () => ANSWER);
}

/** Seeds one fixture document and reports its Stack, id and stored chunk count. */
async function seededWithChunks(): Promise<{
  readonly stackId: string;
  readonly documentId: string;
  readonly chunks: number;
}> {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  const chunks = (await chunkRowsOf(stackId, documentId)).length;
  return { stackId, documentId, chunks };
}

/** Seeds one document and warms its changed-mode ledger with one compile, then empties the stub. */
async function warmedDocument(): Promise<{
  readonly stackId: string;
  readonly documentId: string;
  readonly chunks: number;
  readonly first: Record<string, unknown>;
}> {
  const { stackId, documentId, chunks } = await seededWithChunks();
  setToolResponse(answersFor(chunks));
  const first = await request(app).post(compileUrl(stackId, documentId)).expect(200);
  resetStub();
  return { stackId, documentId, chunks, first: first.body as Record<string, unknown> };
}

/** The stack-level 200 body decoded from one `compile_kg` text result. */
function stackBodyOf(answer: { readonly text: string }): {
  readonly documents: ReadonlyArray<Record<string, unknown>>;
  readonly totals: Record<string, unknown>;
} {
  return JSON.parse(answer.text) as {
    readonly documents: ReadonlyArray<Record<string, unknown>>;
    readonly totals: Record<string, unknown>;
  };
}

/** One document entry minus its two varying fields, asserting both are well-formed. */
function stableEntry(entry: Record<string, unknown> | undefined): Record<string, unknown> {
  const { documentId, durationMs, ...rest } = entry ?? {};
  expect(typeof documentId).toBe("string");
  expect(Number.isInteger(durationMs)).toBe(true);
  return rest;
}

test("stack compile with absent mode skips a warm document exactly like changed mode", async () => {
  const { stackId, chunks } = await seededWithChunks();
  setToolResponse(answersFor(chunks));
  await compileKgOk(app, stackId);
  expect(toolCalls()).toBe(chunks);
  resetStub();

  const absent = await compileKgOk(app, stackId);

  expect(toolCalls()).toBe(0);
  expect(absent).not.toHaveProperty("mode");
  expect(absent.documents.map((entry) => [entry["status"], entry["reason"]])).toEqual([
    ["skipped", "unchanged"],
  ]);
  expectTotals(absent.totals, {
    documents: 1,
    compiled: 0,
    skipped: 1,
    failed: 0,
    findingsCreated: 0,
    reusedChunks: chunks,
    extractedChunks: 0,
    skippedDocuments: 1,
  });

  const changed = await compileKgOk(app, stackId, "?mode=changed");
  expect(toolCalls()).toBe(0);
  expect(withoutDurations(changed)).toEqual(withoutDurations(absent));
});

test("stack compile with explicit mode=all re-extracts a warm document in full", async () => {
  const { stackId, chunks } = await seededWithChunks();
  setToolResponse(answersFor(chunks));
  await compileKgOk(app, stackId);
  resetStub();
  setToolResponse(answersFor(chunks));

  const all = await compileKgOk(app, stackId, "?mode=all");

  expect(toolCalls()).toBe(chunks);
  expect(all.documents.map((entry) => entry["status"])).toEqual(["compiled"]);
  expectTotals(all.totals, {
    documents: 1,
    compiled: 1,
    skipped: 0,
    failed: 0,
    findingsCreated: 0,
    reusedChunks: 0,
    extractedChunks: chunks,
    skippedDocuments: 0,
  });
});

test("document compile with absent mode replies the changed-mode unchanged body", async () => {
  const { stackId, documentId, chunks, first } = await warmedDocument();

  const absent = await request(app).post(compileUrl(stackId, documentId)).expect(200);

  expect(toolCalls()).toBe(0);
  expect(absent.body).not.toHaveProperty("mode");
  expect(absent.body).toEqual({
    document_id: documentId,
    chunks_read: chunks,
    entities_extracted: 0,
    entities_in_stack: first["entities_in_stack"],
    relationships_extracted: 0,
    relationships_written: 0,
    relationships_in_stack: first["relationships_in_stack"],
    descriptions_synthesized: false,
    extraction_pending: false,
    contradiction_assessment: "not-assessed",
    contradiction_findings: 0,
    contradiction_reason: null,
    contradiction_detail: null,
    reused_chunks: chunks,
    extracted_chunks: 0,
  });
});

test("document compile with explicit mode=all re-extracts the warm document in full", async () => {
  const { stackId, documentId, chunks, first } = await warmedDocument();
  setToolResponse(answersFor(chunks));

  const all = await request(app).post(compileUrl(stackId, documentId, "?mode=all")).expect(200);

  expect(toolCalls()).toBe(chunks);
  expect(all.body).toMatchObject({
    extracted_chunks: chunks,
    reused_chunks: 0,
    chunks_read: chunks,
    extraction_pending: false,
  });
  expect(all.body.entities_extracted).toBeGreaterThan(0);
  expect(all.body.entities_in_stack).toBe(first["entities_in_stack"]);
});

test("dry run under the default changed plans only the L2 misses", async () => {
  const { stackId, documentId, chunks } = await warmedDocument();

  const warm = await request(app)
    .post(compileUrl(stackId, documentId, "?dry_run=true"))
    .expect(200);
  expect(warm.body).toMatchObject({
    dry_run: true,
    planned_chunks: 0,
    planned_chat_requests: 0,
    reused_chunks: chunks,
  });

  await rewriteChunkAt(stackId, documentId, 0, `${BODY} Ajuste nuevo.`);
  const partial = await request(app)
    .post(compileUrl(stackId, documentId, "?dry_run=true"))
    .expect(200);
  expect(partial.body).toMatchObject({
    planned_chunks: 1,
    planned_chat_requests: 1,
    reused_chunks: chunks - 1,
  });

  const all = await request(app)
    .post(compileUrl(stackId, documentId, "?dry_run=true&mode=all"))
    .expect(200);
  expect(all.body).toMatchObject({
    planned_chunks: chunks,
    planned_chat_requests: chunks,
    reused_chunks: 0,
  });
  expect(toolCalls()).toBe(0);
});

test("compile_kg absent mode defaults to changed on the stack branch", async () => {
  const { stackId, chunks } = await seededWithChunks();
  setToolResponse(answersFor(chunks));
  await compileKgOk(app, stackId);
  resetStub();

  const answer = await callCompileKg({ stackId });

  expect(answer.isError).toBe(false);
  expect(JSON.parse(answer.text)).not.toHaveProperty("mode");
  const body = stackBodyOf(answer);
  expect(body.documents.map((entry) => [entry["status"], entry["reason"]])).toEqual([
    ["skipped", "unchanged"],
  ]);
  expect(body.totals).toMatchObject({
    reusedChunks: chunks,
    extractedChunks: 0,
    skippedDocuments: 1,
  });
  expect(toolCalls()).toBe(0);
});

test("compile_kg absent mode defaults to changed on the documentId branch", async () => {
  const { stackId, documentId, chunks } = await warmedDocument();

  const answer = await callCompileKg({ stackId, documentId });

  expect(answer.isError).toBe(false);
  expect(JSON.parse(answer.text)).not.toHaveProperty("mode");
  expect(JSON.parse(answer.text)).toMatchObject({
    extracted_chunks: 0,
    reused_chunks: chunks,
    entities_extracted: 0,
  });
  expect(toolCalls()).toBe(0);
});

test("compile_kg explicit mode=all re-extracts a warm Stack and document in full", async () => {
  const { stackId, documentId, chunks } = await seededWithChunks();
  setToolResponse(answersFor(chunks));
  await compileKgOk(app, stackId);
  resetStub();
  setToolResponse(answersFor(chunks));

  const stack = await callCompileKg({ stackId, mode: "all" });
  expect(stack.isError).toBe(false);
  expect(stackBodyOf(stack).documents.map((entry) => entry["status"])).toEqual(["compiled"]);
  expect(stackBodyOf(stack).totals).toMatchObject({
    reusedChunks: 0,
    extractedChunks: chunks,
    skippedDocuments: 0,
  });
  expect(toolCalls()).toBe(chunks);

  resetStub();
  setToolResponse(answersFor(chunks));
  const document = await callCompileKg({ stackId, documentId, mode: "all" });
  expect(document.isError).toBe(false);
  expect(JSON.parse(document.text)).toMatchObject({
    extracted_chunks: chunks,
    reused_chunks: 0,
  });
  expect((JSON.parse(document.text) as Record<string, unknown>)["entities_extracted"]).toBeGreaterThan(0);
  expect(toolCalls()).toBe(chunks);
});

test("a cold compile is identical under the default changed and explicit mode=all", async () => {
  const first = await seededWithChunks();
  const second = await seededWithChunks();
  setToolResponse(answersFor(first.chunks));
  const changed = await compileKgOk(app, first.stackId);
  expect(toolCalls()).toBe(first.chunks);
  resetStub();
  setToolResponse(answersFor(second.chunks));

  const all = await compileKgOk(app, second.stackId, "?mode=all");

  expect(toolCalls()).toBe(second.chunks);
  expect(changed.documents.map((entry) => entry["status"])).toEqual(["compiled"]);
  expect(all.documents.map((entry) => entry["status"])).toEqual(["compiled"]);
  expect(withoutDurations(changed.totals)).toEqual(withoutDurations(all.totals));
  expect(withoutDurations(changed.totals)).toMatchObject({
    documents: 1,
    compiled: 1,
    skipped: 0,
    failed: 0,
    reusedChunks: 0,
    extractedChunks: first.chunks,
    skippedDocuments: 0,
  });
  expect(stableEntry(changed.documents[0])).toEqual(stableEntry(all.documents[0]));
});
