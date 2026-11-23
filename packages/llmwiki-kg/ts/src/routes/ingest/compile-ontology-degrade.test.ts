/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-ontology-degrade.test.ts
 * @description The gate's read DEGRADES when a Stack's stored ontology declaration cannot be
 * parsed, and only for that failure: a `review` verdict must never be invented out of an
 * unreadable declaration, and a real fault must still reach the caller as a fault.
 *
 * ## The measured facts this file exists because of
 *
 * `lintKgStack` throws `OntologyError` when the stored declaration is present but malformed
 * (`core/lint/lint-stack.ts:116`), and the pre-write gate now runs on EVERY compile — so without
 * a degrade, a gate read would decide ingest admission from a declaration nobody can read.
 *
 * MEASURED on this branch, same input (a Stack holding one ingested document and a stored
 * declaration `{"entityTypes": "not-a-list", "relationshipTypes": 7}`), before and after the
 * gate: `POST …/compile` answers `500` in BOTH cases, with the same error —
 * `OntologyError: ontology field "entityTypes" must be a non-empty array of type names`, thrown
 * from `catalogFromOntology` (`core/catalog/stack-catalog.ts:165`) in the route's READ stage,
 * before the gate is ever reached. So the gate introduced no regression here; the compile of
 * such a Stack was already refused, and the declaration is only storable by a write that
 * bypasses `toStoredOntology`'s validation.
 *
 * The consequence is stated rather than hidden: for a Stack whose declaration cannot be read,
 * this gate ENFORCES NOTHING, because it has no verdict to enforce. The compile's outcome is
 * whatever it was before the gate existed.
 *
 * ## Why the error handler
 *
 * Express's default handler answers a 500 with an HTML body, which would make this file pin a
 * stack trace. The handler below records the thrown error's identity, so the assertion is about
 * WHICH failure each path produces rather than about how it was rendered.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env["EXTRACTION_PROVIDER"] = "gateway";
  process.env["EMBEDDING_PROVIDER"] = "gateway";
  process.env["GATEWAY_URL"] = "https://gateway.invalid/v1";
  process.env["GATEWAY_API_KEY"] = "test-key-not-a-credential";
  process.env["EMBEDDING_MODEL"] = "hf:nomic-ai/nomic-embed-text-v1.5";
  process.env["EMBEDDING_DIM"] = "768";
  process.env["EXTRACTION_MODEL"] = "hf:deepseek-ai/DeepSeek-V4.1-Flash-1017";
  delete process.env["TYPESAFE_API_KEY"];
});

import request from "supertest";
import express from "express";
import type { Express, NextFunction, Request, Response } from "express";
import { sql } from "drizzle-orm";

import type { KgIdentifiedFinding } from "../../core/lint/findings.js";
import { createRequireApiKey } from "../../auth.js";
import { parseConfig } from "../../config.js";
import { createRequestTransactionWrapper, createTransactionRunner } from "../../db.js";
import { createIngestRouter } from "../ingest.js";
import type { IngestRouterDependencies } from "../ingest.js";
import {
  installFetchStub,
  setToolResponse,
  uninstallFetchStub,
} from "../../core/extraction-harness.js";
import {
  compileUrl,
  createDocument,
  createStack,
  database,
  deleteFixtureRows,
  ingestUrl,
  skipReason,
  useDomainPrefix,
} from "../ingest-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import { readBoundVerdict, readStackFindings } from "./verdict-gate.js";
import type { FindingReader } from "./verdict-gate.js";

useDomainPrefix("degrade");

/** The prose of the document every case compiles. */
const BODY = "El runbook deja sin efecto la política anterior. El coordinador revisa el runbook.";

/** What the extraction model answers for {@link BODY}. */
const ANSWER = {
  triplets: [
    {
      subject: { type: "document", name: "runbook" },
      relation: { type: "deja sin efecto" },
      object: { type: "policy", name: "política anterior" },
    },
  ],
  entities: [{ type: "role", name: "coordinador" }],
};

/**
 * A declaration the column's `jsonb_typeof = 'object'` check admits and the reader rejects.
 *
 * `stacks.ontology` only asserts the value is an object (`db/schema.sql`, the
 * `valid_ontology_is_object` constraint), so this is exactly the stored state the degrade is
 * about: present, object-shaped, unparseable as a declaration.
 */
const MALFORMED_ONTOLOGY = { entityTypes: "not-a-list", relationshipTypes: 7 };

/** A reader that supplies no findings, so the gate cannot fail on the graph read. */
const NO_FINDINGS: FindingReader = () => Promise.resolve([] as readonly KgIdentifiedFinding[]);

/**
 * Builds an app with the production transaction shape, no classifier, and a recording handler.
 *
 * @param findings - The findings reader to inject, or absent for the production one.
 * @returns The app under test.
 */
function buildApp(findings?: FindingReader): Express {
  const deps: IngestRouterDependencies = {
    wrap: createRequestTransactionWrapper(database()),
    apiKey: createRequireApiKey(parseConfig({ AKS_API_KEY: "" })),
    run: createTransactionRunner(database()),
    decisions: () => undefined,
    ...(findings === undefined ? {} : { findings }),
  };
  const app = express();
  app.use(express.json({ strict: false }));
  app.use(createIngestRouter(deps));
  app.use((_req, res) => {
    res.status(404).json({ detail: "Not Found" });
  });
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ name: error.name, message: error.message });
  });
  return app;
}

/**
 * Stores a declaration on one Stack, the way a legacy or out-of-band write could.
 *
 * @param stackId - The Stack to declare an ontology for.
 * @param value - The JSON document to store.
 */
async function setOntology(stackId: string, value: unknown): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(
      sql`update stacks set ontology = ${JSON.stringify(value)}::jsonb where id = ${stackId}`,
    ),
  );
}

/**
 * A Stack holding one ingested document whose stored declaration is malformed.
 *
 * @param app - The app whose ingest route stores the chunks.
 * @returns The Stack and the document, both ready to compile.
 */
async function malformedWorld(app: Express): Promise<{ stackId: string; documentId: string }> {
  const stackId = await createStack();
  const documentId = await createDocument(stackId, BODY);
  await setOntology(stackId, MALFORMED_ONTOLOGY);
  setToolResponse([ANSWER]);
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  uninstallFetchStub();
  installFetchStub();
  return { stackId, documentId };
}

/**
 * Compiles one document and answers what the route reported, whatever its status.
 *
 * @param app - The app under test.
 * @param stackId - The Stack the document belongs to.
 * @param documentId - The document to compile.
 * @returns The status and the recorded error identity.
 */
async function compiled(
  app: Express,
  stackId: string,
  documentId: string,
): Promise<{ status: number; name?: string; message?: string }> {
  setToolResponse([ANSWER]);
  const response = await request(app).post(compileUrl(stackId, documentId));
  return { status: response.status, ...(response.body as { name?: string; message?: string }) };
}

beforeEach(async () => {
  await deleteFixtureRows();
  installFetchStub();
});

afterEach(async () => {
  uninstallFetchStub();
  await deleteFixtureRows();
});

describe.skipIf(skipReason !== false)("an unreadable declaration is not a verdict", () => {
  it("answers no verdict instead of raising the parse failure, so nothing blocks", async () => {
    const stackId = await createStack();
    await setOntology(stackId, MALFORMED_ONTOLOGY);

    // The read the gate makes on every compile, isolated: it degrades to "no verdict".
    const verdict = await readBoundVerdict(
      createTransactionRunner(database()),
      readStackFindings,
      stackId,
    );

    expect(verdict).toBeUndefined();
  });

  it("still propagates every other failure of the read unchanged", async () => {
    const stackId = await createStack();
    const fault = new Error("connection terminated unexpectedly");
    const failing: FindingReader = () => Promise.reject(fault);

    // ONLY `OntologyError` degrades: a lost connection is a fault and must read as one.
    await expect(
      readBoundVerdict(createTransactionRunner(database()), failing, stackId),
    ).rejects.toBe(fault);
    await expect(
      readBoundVerdict(createTransactionRunner(database()), readStackFindings, stackId),
    ).resolves.toBeDefined();
  });

  it("compiles to exactly what the path without the gate's graph read compiles to", async () => {
    const withoutGateRead = buildApp(NO_FINDINGS);
    const production = buildApp();
    const malformed = await malformedWorld(withoutGateRead);
    const sameStack = await malformedWorld(production);

    const before = await compiled(withoutGateRead, malformed.stackId, malformed.documentId);
    const after = await compiled(production, sameStack.stackId, sameStack.documentId);

    // The pre-existing refusal of the route's READ stage: the same failure, in the same words,
    // reached by both paths. The gate neither adds a failure of its own nor turns this into a
    // verdict refusal — which is the whole point of degrading only this one error.
    expect(before).toEqual({ status: 500, name: "OntologyError", message: expect.any(String) });
    expect(after).toEqual(before);
    expect(after.status).not.toBe(409);
  });
});
