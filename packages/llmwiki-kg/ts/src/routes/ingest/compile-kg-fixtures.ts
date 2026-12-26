/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-kg-fixtures.ts
 * @description Shared world builder for the `POST /stacks/:stackId/compile-kg` suites: the app, the
 * Stack ontology declaration, stored documents and the deterministic document order.
 *
 * Fixtures and drivers only: nothing here asserts a claim about the code under test.
 */
import "../../core/extraction-provider-env.js";

import express from "express";
import type { Express, NextFunction, Request, Response } from "express";
import { sql } from "drizzle-orm";
import request from "supertest";

import { createRequireApiKey } from "../../auth.js";
import { parseConfig } from "../../config.js";
import { createCompileLock } from "../../core/compile-lock.js";
import { installFetchStub, uninstallFetchStub } from "../../core/extraction-harness.js";
import { createRequestTransactionWrapper, createTransactionRunner } from "../../db.js";
import { createIngestRouter } from "../ingest.js";
import type { IngestRouterDependencies } from "../ingest.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import { TEST_DATABASE_URL, createDocument, database, ingestUrl } from "../ingest-harness.js";

/** The whole-stack compile route's URL. */
export function compileKgUrl(stackId: string): string {
  return `/stacks/${stackId}/compile-kg`;
}

/** Builds the KG app over the fixture pool, with the lock bound to the same database. */
export function buildCompileKgApp(overrides: Partial<IngestRouterDependencies> = {}): Express {
  const deps: IngestRouterDependencies = {
    wrap: createRequestTransactionWrapper(database()),
    apiKey: createRequireApiKey(parseConfig({ AKS_API_KEY: "" })),
    run: createTransactionRunner(database()),
    decisions: () => undefined,
    compileLocks: createCompileLock(TEST_DATABASE_URL),
    ...overrides,
  };
  return appWith(deps);
}

/** Builds the same app with NO bounded transaction runner, so the route's 500 envelope is reachable. */
export function buildCompileKgRunnerlessApp(): Express {
  const deps: IngestRouterDependencies = {
    wrap: createRequestTransactionWrapper(database()),
    apiKey: createRequireApiKey(parseConfig({ AKS_API_KEY: "" })),
    decisions: () => undefined,
    compileLocks: createCompileLock(TEST_DATABASE_URL),
  };
  return appWith(deps);
}

/** Express plumbing shared by the fixture apps. */
function appWith(deps: IngestRouterDependencies): Express {
  const app = express();
  app.use(express.json({ strict: false }));
  app.use(createIngestRouter(deps));
  app.use((_req, res) => {
    res.status(404).json({ detail: "Not Found" });
  });
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ detail: message });
  });
  return app;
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
