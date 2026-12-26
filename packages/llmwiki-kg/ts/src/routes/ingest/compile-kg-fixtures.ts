/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-kg-fixtures.ts
 * @description Shared world builder for the `POST /stacks/:stackId/compile-kg` suites: the app, the
 * Stack ontology declaration, stored documents, the deterministic document order, the suite
 * lifecycle and the response driver every case reads the 200 body through.
 *
 * The app itself is the ingest suites' own builder (`./ingest-compile-helpers.js`): the plumbing is
 * shared, so a change to the routers, the 404 or the JSON 500 reaches every suite at once.
 *
 * Fixtures and drivers only: nothing here asserts a claim about the code under test.
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterEach, beforeEach } from "vitest";

import { createRequireApiKey } from "../../auth.js";
import { parseConfig } from "../../config.js";
import { createCompileLock } from "../../core/compile-lock.js";
import { disableEngine } from "../../core/contradiction/contradiction-transport-fixtures.js";
import { installFetchStub, uninstallFetchStub } from "../../core/extraction-harness.js";
import { createRequestTransactionWrapper } from "../../db.js";
import type { IngestRouterDependencies } from "../ingest.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  TEST_DATABASE_URL,
  createDocument,
  database,
  deleteFixtureRows,
  ingestUrl,
} from "../ingest-harness.js";
import { buildIngestApp, buildWiringApp } from "./ingest-compile-helpers.js";

/** The lock the fixture apps take: the production lock, bound to this process's own database. */
function fixtureLock(): ReturnType<typeof createCompileLock> {
  return createCompileLock(TEST_DATABASE_URL);
}

/** The whole-stack compile route's URL. */
export function compileKgUrl(stackId: string): string {
  return `/stacks/${stackId}/compile-kg`;
}

/** Builds the KG app over the fixture pool, with the lock bound to the same database. */
export function buildCompileKgApp(overrides: Partial<IngestRouterDependencies> = {}): Express {
  return buildIngestApp({
    compileLocks: fixtureLock(),
    decisions: () => undefined,
    ...overrides,
  });
}

/** Builds the same app with NO bounded transaction runner, so the route's 500 envelope is reachable. */
export function buildCompileKgRunnerlessApp(): Express {
  const wrap = createRequestTransactionWrapper(database());
  const apiKey = createRequireApiKey(parseConfig({ AKS_API_KEY: "" }));
  return buildWiringApp({
    wrap,
    apiKey,
    compileLocks: fixtureLock(),
    decisions: () => undefined,
  });
}

/**
 * Registers the per-case lifecycle the compile-kg suites share: an empty fixture world and the app
 * under test rebuilt before every case, the recording double emptied, and both cleaned up after.
 *
 * @param adopt - Called with every freshly built app, so a suite keeps its own `app` binding.
 */
export function useCompileKgSuite(adopt: (app: Express) => void): void {
  beforeEach(async () => {
    await deleteFixtureRows();
    adopt(buildCompileKgApp());
    resetStub();
  });
  afterEach(async () => {
    disableEngine();
    uninstallFetchStub();
    await deleteFixtureRows();
  });
}

/** The 200 body the whole-stack compile answers, as the contract declares it. */
export interface CompileKgBody {
  readonly stackId: string;
  readonly documents: readonly Record<string, unknown>[];
  readonly totals: Record<string, unknown>;
}

/** Runs the whole-stack compile and returns its 200 body, requiring exactly that status. */
export async function compileKgOk(app: Express, stackId: string): Promise<CompileKgBody> {
  const response = await request(app).post(compileKgUrl(stackId)).expect(200);
  return response.body as CompileKgBody;
}

/**
 * Declares an ontology on the Stack, so an absent `ontology_contract` resolves to `open`
 * (`resolveOntologyContract`): the request carries no query override, and the fixture's free-form
 * classes must survive the compile's admission seam.
 */
export async function declareStackOntology(stackId: string): Promise<void> {
  const ontology = { entityTypes: ["DOCUMENTO"], relationshipTypes: ["CITA"] };
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`update stacks set ontology = ${JSON.stringify(ontology)}::jsonb where id = ${stackId}`),
  );
}

/** Empties the recording double, so the next compile's spend starts at zero. */
export function resetStub(): void {
  uninstallFetchStub();
  installFetchStub();
}

/** Creates a document, ingests it through the route, and empties the recording double. */
export async function ingestStored(
  app: Express,
  stackId: string,
  body: string,
  filename = "fixture.txt",
): Promise<string> {
  const documentId = await createDocument(stackId, body, filename);
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  resetStub();
  return documentId;
}

/** Pins a document's `ingested_at`, so the live-document listing order is deterministic. */
export async function setIngestedAt(
  stackId: string,
  documentId: string,
  iso: string,
): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`
      update stack_documents set ingested_at = ${iso}::timestamptz where id = ${documentId}
    `),
  );
}

/** Marks a document superseded or forgotten, the two liveness axes the listing must filter. */
export async function markDocument(
  stackId: string,
  documentId: string,
  column: "superseded_at" | "forgotten_at",
): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`
      update stack_documents set ${sql.identifier(column)} = now() where id = ${documentId}
    `),
  );
}

/** Marks a Stack inactive, so the route's liveness refusal is reachable over HTTP. */
export async function deactivateStack(stackId: string): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`update stacks set active = false where id = ${stackId}`),
  );
}

/** Renames a document row BEFORE it is ingested, so a suite can pin its id order. */
export async function relabelDocument(
  stackId: string,
  oldId: string,
  newId: string,
): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`
      update stack_documents set id = ${newId} where id = ${oldId} and stack_id = ${stackId}
    `),
  );
}
