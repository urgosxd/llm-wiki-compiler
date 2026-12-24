/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/ingest-compile-helpers.ts
 * @description The ingest/compile boilerplate the KG route suites share: the app builder, the
 * label-scoped Stack creator, the ingest→compile pairs and the engine-on compile.
 *
 * ## Why one module instead of a copy per suite
 *
 * Half a dozen suites each carried their own byte-identical copy of these helpers, and the
 * duplication gate counts a clone group as introduced the moment one of its instances sits in a
 * changed file. One builder here means an option added to the app (a classifier, a findings
 * reader, a bounded runner) is written once and every suite gets it, instead of six copies that
 * have to be kept in step by hand.
 *
 * ## `OPEN_QUERY`, and where it belongs
 *
 * A Stack these helpers create declares NO ontology, so an absent `ontology_contract` resolves to
 * `strict` (the conditional default) and would drop every free-form proposal. Suites about
 * classification, support, contradiction and reclassification work over exactly those proposals,
 * so they name the open contract at the compile that has to keep them — and only there. A case
 * that is about the conditional default itself never uses {@link OPEN_QUERY}.
 *
 * ## Fixtures and drivers only
 *
 * Nothing here asserts a claim about the code under test. The helpers drive the real HTTP routes
 * and return what the routes answered; every assertion stays in the suite that owns it.
 */

import express from "express";
import type { Express, NextFunction, Request, Response as ExpressResponse } from "express";
import request from "supertest";
import { expect } from "vitest";

import { createRequireApiKey } from "../../auth.js";
import { parseConfig } from "../../config.js";
import { enableEngineTransport } from "../../core/contradiction/contradiction-transport-fixtures.js";
import type { SystemOneAnswer } from "../../core/contradiction/contradiction-transport-fixtures.js";
import {
  installFetchStub,
  setToolResponse,
  uninstallFetchStub,
} from "../../core/extraction-harness.js";
import { createRequestTransactionWrapper, createTransactionRunner } from "../../db.js";
import { createIngestRouter } from "../ingest.js";
import type { IngestRouterDependencies } from "../ingest.js";
import { createStacksRouter } from "../stacks.js";
import { compileUrl, createDocument, database, ingestUrl } from "../ingest-harness.js";
import type { ClassificationRuntime } from "./classify-stage.js";

/** The query that asks for the open contract on a Stack that declares no ontology. */
export const OPEN_QUERY = "?ontology_contract=open";

/**
 * Builds an app with the production transaction shape over the fixture pool.
 *
 * `overrides` names what a suite injects — a classifier runtime, a findings reader, a runner —
 * and everything else is the production wiring: the stacks router, the ingest router, the 404
 * for an unknown path and the 500 that surfaces a thrown handler's message.
 *
 * @param overrides - The dependencies this suite injects, if any.
 * @returns The app, ready for supertest.
 */
export function buildIngestApp(overrides: Partial<IngestRouterDependencies> = {}): Express {
  const wrap = createRequestTransactionWrapper(database());
  const apiKey = createRequireApiKey(parseConfig({ AKS_API_KEY: "" }));
  return appFor({ wrap, apiKey, run: createTransactionRunner(database()), ...overrides });
}

/**
 * Builds an app from EXACTLY the dependencies given — an absent runner stays absent.
 *
 * The wiring suite needs that: a classifier over a request-scoped wrapper with no bounded
 * runner is the shape it asserts is refused, and a defaulted runner would hide it.
 *
 * @param overrides - The dependencies for this wiring.
 * @returns The app for that wiring.
 */
export function buildWiringApp(overrides: Partial<IngestRouterDependencies>): Express {
  const wrap = createRequestTransactionWrapper(database());
  const apiKey = createRequireApiKey(parseConfig({ AKS_API_KEY: "" }));
  return appFor({ wrap, apiKey, ...overrides });
}

/**
 * Builds the LEGACY wiring: a request-scoped wrapper and no bounded runner.
 *
 * Phase one falls back to `wrap` and phase two refuses this shape (unless a classifier is
 * configured), which is what the wrap-only cases in the support suites observe.
 *
 * @param classification - The decision runtime the route would see, or absent.
 * @returns The app for that wiring.
 */
export function buildWrapOnlyApp(classification?: ClassificationRuntime): Express {
  const wrap = createRequestTransactionWrapper(database());
  const apiKey = createRequireApiKey(parseConfig({ AKS_API_KEY: "" }));
  const decisions = classification === undefined ? {} : { decisions: () => classification };
  return appFor({ wrap, apiKey, ...decisions });
}

/** The Express plumbing every wiring shares: the routers, the 404 and the JSON 500. */
function appFor(deps: IngestRouterDependencies): Express {
  const { wrap, apiKey } = deps;
  const app = express();
  app.use(express.json({ strict: false }));
  app.use("/stacks", createStacksRouter({ wrap, apiKey }));
  app.use(createIngestRouter(deps));
  app.use((_req, res) => {
    res.status(404).json({ detail: "Not Found" });
  });
  app.use((err: unknown, _req: Request, res: ExpressResponse, _next: NextFunction) => {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ detail: message });
  });
  return app;
}

/**
 * Creates a Stack with NO ontology and no `type_catalog`, so both defaults are in force.
 *
 * @param app - The app whose stacks router answers.
 * @param namePrefix - The suite's own name prefix, so a Stack is recognisable in a dump.
 * @param label - The per-case label, which also seeds the Stack's unique domain.
 * @returns The new Stack's id.
 */
export async function createLabeledStack(
  app: Express,
  namePrefix: string,
  label: string,
): Promise<string> {
  const created = await request(app)
    .post("/stacks")
    .send({ name: `${namePrefix} ${label}`, domain: `${label}-${Date.now().toString(36)}` })
    .expect(201);
  return String(created.body.id);
}

/**
 * Ingests one document, then compiles it with `payloads` set as the model's answer.
 *
 * @param app - The app under test.
 * @param stackId - The Stack that owns the document.
 * @param documentId - The document to ingest and compile.
 * @param payloads - The answers the recording double gives, in chunk order.
 * @param query - The compile's query string; empty means "let the contract default".
 * @returns The compile's 200 response.
 */
export async function ingestAndCompile(
  app: Express,
  stackId: string,
  documentId: string,
  payloads: readonly unknown[],
  query = "",
): Promise<request.Response> {
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  setToolResponse(payloads);
  return await request(app).post(compileUrl(stackId, documentId, query)).expect(200);
}

/**
 * Creates one document from `body`, ingests it and compiles it — the pair a graph needs.
 *
 * @param app - The app under test.
 * @param stackId - The Stack that owns the new document.
 * @param body - The document's prose.
 * @param payloads - The answers the recording double gives, in chunk order.
 * @param query - The compile's query string; empty means "let the contract default".
 * @returns The document's id and the compile's 200 response.
 */
export async function ingestAnswerFor(
  app: Express,
  stackId: string,
  body: string,
  payloads: readonly unknown[],
  query = "",
): Promise<{ readonly documentId: string; readonly response: request.Response }> {
  const documentId = await createDocument(stackId, body);
  const response = await ingestAndCompile(app, stackId, documentId, payloads, query);
  return { documentId, response };
}

/**
 * Sets ONE answer and compiles it with NO status expectation and no reset.
 *
 * A refusal case needs the response whatever status it carried (200 or 409), which `.expect(200)`
 * would turn into a thrown assertion instead of a body to read.
 *
 * @param app - The app under test.
 * @param stackId - The Stack that owns the document.
 * @param documentId - The document to compile.
 * @param answer - The single answer the recording double gives.
 * @param query - The compile's query string.
 * @returns The compile response, whatever its status.
 */
export async function compileWithAnswer(
  app: Express,
  stackId: string,
  documentId: string,
  answer: unknown,
  query = "",
): Promise<request.Response> {
  setToolResponse([answer]);
  return await request(app).post(compileUrl(stackId, documentId, query));
}

/** Empties the recording double, so the next call is answered by its own queued payload. */
function resetRecording(): void {
  uninstallFetchStub();
  installFetchStub();
}

/**
 * Compiles one document with ONE answer set, then empties the recording double.
 *
 * Emptied AFTER the compile so a later read of the recorded requests is this call's spend as an
 * absolute rather than a total the previous phase contributed to.
 *
 * @param app - The app under test.
 * @param stackId - The Stack that owns the document.
 * @param documentId - The document to compile.
 * @param answer - The single answer the recording double gives.
 * @param query - The compile's query string.
 * @returns The compile response, whatever its status.
 */
export async function compileAndReset(
  app: Express,
  stackId: string,
  documentId: string,
  answer: unknown,
  query = "",
): Promise<request.Response> {
  const response = await compileWithAnswer(app, stackId, documentId, answer, query);
  resetRecording();
  return response;
}

/**
 * Compiles one document through the route with the contradiction engine on, under `open`, and
 * reads the engine URLs it billed.
 *
 * Both statuses are accepted on purpose: a GRAVE judgement answers `409` with every row still
 * stored, a tolerable one answers `200`, and the suites that call this are about which rows the
 * pass wrote either way.
 *
 * @param app - The app under test.
 * @param world - The Stack and document to compile.
 * @param extraction - The extraction answer the recording double gives.
 * @param answer - The engine's judgement, or `undefined` for the fixture default.
 * @returns The status, the body and the engine URLs the run billed.
 */
export async function compileWithEngine(
  app: Express,
  world: { readonly stackId: string; readonly documentId: string },
  extraction: unknown,
  answer?: SystemOneAnswer,
): Promise<{
  readonly status: number;
  readonly body: Record<string, unknown>;
  readonly urls: readonly string[];
}> {
  const urls = answer === undefined ? enableEngineTransport() : enableEngineTransport(answer);
  setToolResponse([extraction]);
  const response = await request(app).post(
    compileUrl(world.stackId, world.documentId, OPEN_QUERY),
  );
  expect([200, 409]).toContain(response.status);
  return { status: response.status, body: response.body as Record<string, unknown>, urls };
}
