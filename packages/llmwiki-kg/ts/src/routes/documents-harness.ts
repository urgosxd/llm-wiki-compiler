/**
 * @file packages/llmwiki-kg/ts/src/routes/documents-harness.ts
 * @description Shared pool setup, fixtures and app builder for the split `routes/documents-*` test files.
 *
 * The `vi.hoisted` provider configuration stays in each test file.
 */
import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import { sql } from "drizzle-orm";
import express from "express";
import type { Express } from "express";
import type { Sql } from "postgres";
import { afterAll, expect } from "vitest";
import request from "supertest";

import { createRequireApiKey } from "../auth.js";
import { parseConfig } from "../config.js";
import { MAX_UPLOAD_BYTES } from "../core/files.js";
import {
  createClient,
  createDatabase,
  createRequestTransactionWrapper,
} from "../db.js";
import type { Database } from "../db.js";
import { noDatabase } from "../testing/no-database.js";
import { perRunDatabase } from "../testing/per-run-database.js";
import { FixtureStacks, withFixtureTenant } from "./fixture-tenant.js";

import { createDocumentsRouter } from "./documents.js";
import type { DocumentsRouterDependencies } from "./documents.js";

/**
 * The SERVER this process's own database is provisioned on.
 *
 * `AKS_TEST_DATABASE_URL` (or the resolver's `LLMWIKI_TEST_DATABASE_URL`, which CI
 * sets) names only the server now; the database itself is created per test process by
 * `../testing/per-run-database.js`, so two concurrent suites cannot see or delete each
 * other's rows.
 */
export const TEST_SERVER_URL =
  process.env["AKS_TEST_DATABASE_URL"] ??
  process.env["LLMWIKI_TEST_DATABASE_URL"] ??
  "postgresql://aks:aks@localhost:5434/aks";

/** This process's own database, or the error that stopped it from being created. */
const SUITE = await perRunDatabase(TEST_SERVER_URL).catch((error: unknown) =>
  error instanceof Error ? error : new Error(String(error)),
);

/** The connection string this suite uses: this process's own database. */
export const TEST_DATABASE_URL = SUITE instanceof Error ? TEST_SERVER_URL : SUITE.url;

export const CONNECT_TIMEOUT_SECONDS = 3;

/**
 * Domain prefix every fixture Stack in the `documents-*` suites carries.
 *
 * Each split test file sets its own suffix through {@link useDomainPrefix}. The
 * files run in parallel against one database and the cleanup deletes by prefix,
 * so a shared prefix would let one file delete another's fixtures mid-test.
 */
let domainPrefix = "w1doc-";

/** Point the fixtures and the cleanup at this file's own domain namespace. */
export function useDomainPrefix(suffix: string): void {
  domainPrefix = `w1doc-${suffix}-`;
}

/** The current domain prefix, for a describe body that builds its own domain. */
export function currentDomainPrefix(): string {
  return domainPrefix;
}

export const RESPONSE_KEYS = [
  "id",
  "stack_id",
  "filename",
  "size_bytes",
  "content_type",
  "source_hash",
  "truncated",
  "original_length",
  "ingested_at",
  "audit",
] as const;

/**
 * The key set `POST /stacks/:stackId/documents` answers with.
 *
 * `RESPONSE_KEYS` is the contract of the READ endpoints and stays exactly as it
 * is: `GET /documents` and `GET /documents/:id` cannot compute the upload signal
 * without reading the stored file again, so neither carries it. This constant
 * exists so the upload suite can assert the extra field WITHOUT widening the
 * shared one, which is what keeps a read-contract regression visible instead of
 * hidden inside a constant that three endpoints use.
 *
 * APPENDED LAST on purpose: the assertion compares ordered key lists, so an
 * upload field inserted anywhere else would move the oracle's ten keys.
 */
export const UPLOAD_RESPONSE_KEYS = [...RESPONSE_KEYS, "text_extractable"] as const;

export const UNKNOWN_UUID = "11111111-1111-1111-1111-111111111111";

export const BOUNDARY = "w1doc-route-boundary";

export function rawMultipart(headerLines: string, data: string): Buffer {
  return Buffer.from(
    `--${BOUNDARY}\r\n${headerLines}\r\n\r\n${data}\r\n--${BOUNDARY}--\r\n`,
    "utf8",
  );
}

export const state: {
  client?: Sql;
  database?: Database;
  skipReason: string | false;
} = { skipReason: "database probe did not run" };

{
  if (SUITE instanceof Error) {
    // Loud, never a silent pass and never a shared-database fallback.
    state.skipReason = noDatabase(
      "The documents route suites need a Postgres database and none could be obtained.",
      `database unreachable at ${TEST_SERVER_URL}: could not create a per-run database (${SUITE.message})`,
    );
  } else {
    const candidate = createClient(SUITE.url, CONNECT_TIMEOUT_SECONDS);
    try {
      await candidate`select 1`;
      state.client = candidate;
      state.database = createDatabase(candidate);
      state.skipReason = false;
    } catch (error) {
      state.skipReason = noDatabase(
        "The documents route suites need a Postgres database and none could be obtained.",
        `database unreachable at ${SUITE.url}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      await candidate.end({ timeout: 1 }).catch(() => undefined);
    }
  }
}

if (state.skipReason !== false) {
  console.warn(`[documents.test] skipping integration tests — ${state.skipReason}`);
}

export function database(): Database {
  if (state.database === undefined) {
    throw new Error("integration setup did not complete");
  }
  return state.database;
}

export async function tick(): Promise<void> {
  await new Promise((done) => setTimeout(done, 5));
}

/** Fixture Stacks this file created, for per-tenant cleanup and counting. */
const fixtureStacks = new FixtureStacks();

export async function insertStack(domain: string): Promise<string> {
  const rows = await withFixtureTenant(database(), { domain }, (tx) => tx.execute<{ id: string }>(sql`
    insert into stacks (name, domain)
    values (${"w1doc stack"}, ${domain})
    returning id
  `));
  const row = rows[0];
  if (row === undefined) {
    throw new Error("insert into stacks returned no row");
  }
  fixtureStacks.add(row.id);
  return row.id;
}

export async function countFixtureDocuments(): Promise<number> {
  // Summed per tracked Stack: a count across several Stacks has no single tenant to
  // bind, so the old prefix query cannot see them under RLS. Callers get the same
  // number.
  return fixtureStacks.sum(database(), async (tx, stackId) => {
    const rows = await tx.execute<{ total: number }>(
      sql`select count(*)::int as total from stack_documents where stack_id = ${stackId}`,
    );
    return rows[0]?.total ?? -1;
  });
}

export async function fixtureStoragePaths(): Promise<string[]> {
  const paths: string[] = [];
  for (const stackId of fixtureStacks.ids()) {
    const rows = await withFixtureTenant(database(), { stackId }, (tx) =>
      tx.execute<{ storage_path: string }>(
        sql`select storage_path from stack_documents where stack_id = ${stackId}`,
      ),
    );
    paths.push(...rows.map((row) => row.storage_path));
  }
  return paths;
}

export async function deleteFixtureFiles(): Promise<void> {
  for (const storagePath of await fixtureStoragePaths()) {
    await rm(resolve(process.cwd(), storagePath), { force: true });
  }
}

export async function deleteFixtureRows(): Promise<void> {
  // Files first: their paths live in rows the cascade is about to remove.
  await deleteFixtureFiles();
  await fixtureStacks.deleteAll(database());
}

export async function countFixtureStacks(): Promise<number> {
  return fixtureStacks.ids().length;
}

export function deps(apiKey = ""): DocumentsRouterDependencies {
  return {
    wrap: createRequestTransactionWrapper(database()),
    apiKey: createRequireApiKey(
      parseConfig(apiKey === "" ? {} : { AKS_API_KEY: apiKey }),
    ),
  };
}

export function buildApp(apiKey = ""): Express {
  const app = express();
  app.use(express.json({ strict: false }));
  app.use(createDocumentsRouter(deps(apiKey)));
  return app;
}

export let sequence = 0;

export function uniqueDomain(label: string): string {
  sequence += 1;
  return `${domainPrefix}${label}-${Date.now().toString(36)}-${String(sequence)}`;
}

export function expectOracleTimestamp(value: unknown): void {
  expect(typeof value).toBe("string");
  if (typeof value !== "string") {
    throw new Error(`expected a timestamp string, received ${typeof value}`);
  }
  expect(value).toHaveLength(27);
  expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
}

export function responseKeys(bodyText: string): string[] {
  const parsed: unknown = JSON.parse(bodyText);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("expected a JSON object response");
  }
  return Object.keys(parsed);
}

export function asRows(body: unknown): Record<string, unknown>[] {
  expect(Array.isArray(body)).toBe(true);
  if (!Array.isArray(body)) {
    throw new Error("expected a JSON array response");
  }
  return body.map((item: unknown) => {
    if (typeof item !== "object" || item === null) {
      throw new Error("expected every array element to be an object");
    }
    return Object.fromEntries(Object.entries(item));
  });
}

export function field(body: unknown, key: string): unknown {
  if (typeof body !== "object" || body === null) {
    throw new Error("expected a JSON object response");
  }
  return Reflect.get(body, key);
}

/**
 * The parts of a stored upload's answer that must not move when a field is added: the 201, the
 * exact key set (the oracle's ten plus `text_extractable` last, in that order), the signal
 * itself, the truncation pair, and the single row.
 *
 * Four upload cases assert exactly these around their own subject, and this assertion IS the
 * contract: a copy per case is how a key set drifts without anybody deciding to change it.
 *
 * @param response - The supertest response of the upload.
 * @param textExtractable - What the signal must report for the bytes that were sent.
 */
export async function expectStoredUpload(
  response: { status: number; text: string; body: unknown },
  textExtractable: boolean,
): Promise<void> {
  expect(response.status).toBe(201);
  expect(responseKeys(response.text)).toEqual([...UPLOAD_RESPONSE_KEYS]);
  expect(field(response.body, "text_extractable")).toBe(textExtractable);
  expect(field(response.body, "truncated")).toBe(false);
  expect(field(response.body, "original_length")).toBeNull();
  expect(await countFixtureDocuments()).toBe(1);
}

/**
 * The two uploads the bounds check refuses, asserted at their measured bodies.
 *
 * `documents-limits` pins the refusals themselves and the upload suite pins that a refusal
 * stores neither a row nor bytes, so both need the identical pair of requests. Each caller
 * keeps the assertions that are its own subject.
 *
 * @param app - The running app.
 * @param stackId - A Stack that exists, so the bound checks are what refuses.
 * @returns Both responses, for a caller that asserts more about them.
 */
export async function refusedBoundsUploads(app: Express, stackId: string) {
  const empty = await request(app)
    .post(`/stacks/${stackId}/documents`)
    .attach("file", Buffer.from(""), { filename: "empty.txt", contentType: "text/plain" });
  expect(empty.status).toBe(400);
  expect(empty.body).toEqual({ detail: "Uploaded file is empty" });

  const oversized = await request(app)
    .post(`/stacks/${stackId}/documents`)
    .attach("file", Buffer.alloc(MAX_UPLOAD_BYTES + 1), {
      filename: "big.bin",
      contentType: "application/octet-stream",
    });
  expect(oversized.status).toBe(413);
  expect(oversized.body).toEqual({ detail: `File exceeds ${String(MAX_UPLOAD_BYTES)} byte limit` });
  return { empty, oversized };
}

afterAll(async () => {
  if (state.skipReason !== false) {
    return;
  }
  await deleteFixtureRows();
  expect(await countFixtureStacks()).toBe(0);
  expect(await countFixtureDocuments()).toBe(0);
  if (state.client !== undefined) {
    await state.client.end({ timeout: 5 });
  }
});

afterAll(async () => {
  if (state.skipReason !== false) {
    return;
  }
  await deleteFixtureRows();
  expect(await countFixtureStacks()).toBe(0);
});

/** The skip decision, re-exported so each split file can gate on it. */
export const skipReason = state.skipReason;
