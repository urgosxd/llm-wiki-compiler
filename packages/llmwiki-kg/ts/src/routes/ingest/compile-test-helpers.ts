/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-test-helpers.ts
 * @description Shared fixtures, app builders and assertion helpers for the incremental compile
 * suites: the plan/brake app shape and its cap toggle, the shared key-order pins, the totals and
 * plan assertions, and the 422 literal-error readers.
 *
 * Fixtures and drivers only where the name says so; the assertion helpers assert the same claims
 * the suites do, so the exact pins live in one place instead of one copy per file.
 */
import type { Express } from "express";
import request from "supertest";
import { afterEach, beforeEach, expect } from "vitest";

import { KG_EXTRACTION_REQUEST_CAP_ENV_VAR } from "@repo/foundation/extraction-request-cap";

import { installFetchStub, uninstallFetchStub } from "../../core/extraction-harness.js";
import {
  compileUrl,
  createDocument,
  createStack,
  deleteFixtureRows,
  ingestUrl,
} from "../ingest-harness.js";
import { stackCacheRows, stackLedgerRows } from "./compile-kg-fixtures.js";
import { buildIngestApp } from "./ingest-compile-helpers.js";

/** The declared key order of a skipped document entry. */
export const SKIPPED_ENTRY_KEYS = ["documentId", "filename", "status", "durationMs", "reason"];

/** The declared key order of a compiled document entry. */
export const COMPILED_ENTRY_KEYS = [
  "documentId",
  "filename",
  "status",
  "findingsCreated",
  "edgesRetired",
  "concepts",
  "durationMs",
];

/** The whole-stack `totals` keys, in the contract's declared order. */
const TOTALS_KEYS = [
  "documents",
  "compiled",
  "skipped",
  "failed",
  "findingsCreated",
  "durationMs",
  "reusedChunks",
  "extractedChunks",
  "skippedDocuments",
];

/** A document long enough that the host chunker yields more than one row. */
export const COMPILE_LONG_BODY = Array.from(
  { length: 120 },
  (_, index) => `Section ${String(index + 1)}. The coordinator reviews the runbook.`,
).join(" ");

/** The `CompilePlan` keys, in the declared order. */
export const PLAN_KEYS = [
  "dry_run",
  "planned_chunks",
  "planned_chat_requests",
  "cap",
  "would_refuse",
  "reused_chunks",
];

/** Drops `durationMs` after asserting it is a real non-negative integer. */
export function withoutDuration(record: Record<string, unknown>): Record<string, unknown> {
  const { durationMs, ...rest } = record;
  expect(Number.isInteger(durationMs)).toBe(true);
  expect(Number(durationMs)).toBeGreaterThanOrEqual(0);
  return rest;
}

/** Asserts a `totals` object's exact key order and every deterministic counter. */
export function expectTotals(
  totals: Record<string, unknown>,
  expected: Record<string, unknown>,
): void {
  expect(Object.keys(totals)).toEqual(TOTALS_KEYS);
  expect(withoutDuration(totals)).toEqual(expected);
}

/** Asserts a `CompilePlan` body's exact key order and every field. */
export function expectPlan(body: unknown, expected: Record<string, unknown>): void {
  expect(Object.keys(body as Record<string, unknown>)).toEqual(PLAN_KEYS);
  expect(body).toEqual(expected);
}

/** The `detail` entries of a 422 response body. */
export function errorDetailEntries<T>(response: { readonly body: unknown }): readonly T[] {
  return (response.body as { readonly detail: readonly T[] }).detail;
}

/** Asserts the single `literal_error` detail of a 422 response. */
export function expectLiteralError(
  response: { readonly body: unknown },
  expected: {
    readonly loc: readonly string[];
    readonly input: unknown;
    readonly expected: string;
  },
): void {
  const detail = errorDetailEntries<Record<string, unknown>>(response);
  expect(detail).toHaveLength(1);
  expect(detail[0]).toMatchObject({
    type: "literal_error",
    loc: expected.loc,
    input: expected.input,
    ctx: { expected: expected.expected },
  });
}

/** Runs one per-document compile and returns its 200 response. */
export async function compileDocumentOk(
  app: Express,
  stackId: string,
  documentId: string,
  query = "",
): Promise<request.Response> {
  return await request(app).post(compileUrl(stackId, documentId, query)).expect(200);
}

/** The ledger and cache row counts of one Stack under its tenant binding. */
export async function incrementalRowCounts(
  stackId: string,
): Promise<{ readonly ledger: number; readonly cache: number }> {
  return {
    ledger: (await stackLedgerRows(stackId)).length,
    cache: (await stackCacheRows(stackId)).length,
  };
}

/** Builds the shared ingest/compile app with the production transaction shape and no classifier. */
function buildCompileTestApp(): Express {
  return buildIngestApp({ decisions: () => undefined });
}

/** Sets (or clears) the cap variable for the next request. */
export function setExtractionRequestCap(value: string | undefined): void {
  if (value === undefined) {
    delete process.env[KG_EXTRACTION_REQUEST_CAP_ENV_VAR];
  } else {
    process.env[KG_EXTRACTION_REQUEST_CAP_ENV_VAR] = value;
  }
}

/** Ingests one document, then empties the recording double. */
export async function ingestCompileDocument(
  app: Express,
  text: string,
): Promise<{ readonly stackId: string; readonly documentId: string }> {
  const stackId = await createStack();
  const documentId = await createDocument(stackId, text);
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  uninstallFetchStub();
  installFetchStub();
  return { stackId, documentId };
}

/** Registers the per-case lifecycle the plan/brake suites share. */
export function useCompilePlanSuite(adopt: (app: Express) => void): void {
  beforeEach(async () => {
    await deleteFixtureRows();
    adopt(buildCompileTestApp());
    installFetchStub();
    setExtractionRequestCap(undefined);
  });
  afterEach(async () => {
    setExtractionRequestCap(undefined);
    uninstallFetchStub();
    await deleteFixtureRows();
  });
}
