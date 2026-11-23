/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-ontology-degrade.test.ts
 * @description The gate's read DEGRADES when a Stack's stored ontology declaration cannot be
 * parsed, and only for that failure: a `review` verdict must never be invented out of an
 * unreadable declaration, and a real fault must still reach the caller as a fault.
 *
 * ## The measured facts this file exists because of
 *
 * `lintKgStack` throws `OntologyError` when the stored declaration is present but malformed
 * (`core/lint/lint-stack.ts:127`), and the gate now runs on EVERY compile — after the graph
 * write, inside the write transaction — so without a degrade, a gate read would decide ingest
 * admission from a declaration nobody can read.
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
import { OntologyError } from "../../core/ontology.js";
import { bindCallerStack } from "../../core/stack_resolver.js";
import { loadStackCatalog } from "../../core/catalog/stack-catalog.js";
import { createRequireApiKey } from "../../auth.js";
import { parseConfig } from "../../config.js";
import { createRequestTransactionWrapper, createTransactionRunner } from "../../db.js";
import type { Database } from "../../db.js";
import { createIngestRouter } from "../ingest.js";
import type { IngestRouterDependencies } from "../ingest.js";
import { compileChunks } from "./compile-chunks.js";
import type { CompileChunk, CompiledChunks } from "./compile-chunks.js";
import { findDocument } from "./request.js";
import type { IngestParams } from "./request.js";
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
 * The failure `lintKgStack` raises for a declaration that is present but malformed.
 *
 * The message is the one `validateOntology` really produces for {@link MALFORMED_ONTOLOGY}.
 */
const UNREADABLE_DECLARATION = new OntologyError(
  'ontology field "entityTypes" must be a non-empty array of type names',
);

/**
 * A reader that fails the way the production read fails over an unreadable declaration.
 *
 * The port is the only honest way to reach this state from a direct `compileChunks` call: the
 * ROUTE never gets here with a malformed column, because its read stage resolves the catalog first
 * and refuses with the same `OntologyError` (see this file's header), while `lintKgStack` — the
 * production reader — is what parses the declaration on the gate's own path.
 *
 * @returns The injected reader.
 */
function unreadableFindings(): FindingReader {
  return () => Promise.reject(UNREADABLE_DECLARATION);
}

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
 * A Stack holding one ingested document, declaring `ontology` when one is given.
 *
 * @param app - The app whose ingest route stores the chunks.
 * @param ontology - A declaration to store before the ingest, or absent to declare none.
 * @returns The Stack and the document, both ready to compile.
 */
async function ingestedWorld(
  app: Express,
  ontology?: unknown,
): Promise<{ stackId: string; documentId: string }> {
  const stackId = await createStack();
  const documentId = await createDocument(stackId, BODY);
  if (ontology !== undefined) await setOntology(stackId, ontology);
  setToolResponse([ANSWER]);
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  uninstallFetchStub();
  installFetchStub();
  return { stackId, documentId };
}

/**
 * Compiles one document through the SEAM, so the gate's own outcome is readable.
 *
 * The route answers its DTO and never exposes `CompiledChunks`, which is exactly the value these
 * cases are about. The transaction runner, the catalog and the document row are production's.
 *
 * @param stackId - The Stack the document belongs to.
 * @param documentId - The document whose stored chunks are compiled.
 * @param readFindings - The port the gate reads its findings through.
 * @returns What the seam reported, verdict included.
 */
async function compileDirectly(
  stackId: string,
  documentId: string,
  readFindings: FindingReader,
): Promise<CompiledChunks<{ readonly done: true }>> {
  const run = createTransactionRunner(database());
  const params: IngestParams = {
    ok: true,
    stackId,
    docId: documentId,
    synthesizeDescriptions: false,
    ontologyContract: "open",
  };
  const { document, chunks, catalog } = await run(async (tx) => {
    const found = await findDocument(tx, stackId, documentId);
    if (found === undefined) throw new Error(`fixture document ${documentId} vanished`);
    return {
      document: found,
      chunks: await storedChunks(tx, stackId, documentId),
      catalog: await loadStackCatalog(tx, stackId),
    };
  });
  setToolResponse([ANSWER]);
  return await compileChunks({
    chunks,
    input: { document, catalog, truncated: false },
    params,
    run,
    readFindings,
    commitWith: () => Promise.resolve({ done: true } as const),
  });
}

/**
 * The document's stored chunks, in order, exactly as the compile route reads them back.
 *
 * @param tx - The transaction the read runs in; the tenant is bound here.
 * @param stackId - The Stack that owns the document.
 * @param documentId - The document whose chunks are read.
 * @returns One chunk per stored row, ordered by `chunk_index`.
 */
async function storedChunks(
  tx: Database,
  stackId: string,
  documentId: string,
): Promise<readonly CompileChunk[]> {
  await bindCallerStack(tx, stackId, null);
  const rows = await tx.execute<{
    document_id: string;
    stack_id: string;
    chunk_index: number;
    content: string;
  }>(sql`
    select document_id, stack_id, chunk_index, content
    from document_chunks
    where document_id = ${documentId} and stack_id = ${stackId}
    order by chunk_index
  `);
  return rows.map((row) => ({
    documentId: row.document_id,
    stackId: row.stack_id,
    chunkIndex: row.chunk_index,
    content: row.content,
  }));
}

/**
 * A Stack holding one ingested document whose stored declaration is malformed.
 *
 * @param app - The app whose ingest route stores the chunks.
 * @returns The Stack and the document, both ready to compile.
 */
async function malformedWorld(app: Express): Promise<{ stackId: string; documentId: string }> {
  return await ingestedWorld(app, MALFORMED_ONTOLOGY);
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
  it("answers a not-evaluated outcome instead of raising the parse failure, so nothing blocks", async () => {
    const stackId = await createStack();
    await setOntology(stackId, MALFORMED_ONTOLOGY);
    // The read the gate makes on every compile, isolated: it degrades, and says why.
    const verdict = await readBoundVerdict(
      createTransactionRunner(database()),
      readStackFindings,
      stackId,
    );

    // The whole outcome, not a field of it: the discriminant and the reason that caused it.
    expect(verdict).toEqual({
      kind: "not-evaluated",
      reason: expect.stringContaining(
        'ontology field "entityTypes" must be a non-empty array of type names',
      ),
    });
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
    ).resolves.toMatchObject({ kind: "evaluated" });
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

describe.skipIf(skipReason !== false)("a compile reports whether its verdict was evaluated", () => {
  it("compiles an unevaluated run and reports that no verdict was evaluated", async () => {
    const world = await ingestedWorld(buildApp(NO_FINDINGS));
    const compiled = await compileDirectly(world.stackId, world.documentId, unreadableFindings());

    // The exemption still holds: the compile ran to the end, wrote its rows and reported them.
    expect(compiled.committed).toEqual({ done: true });
    expect(compiled.prepared.writtenRelationships).toBeGreaterThan(0);
    expect(compiled.prepared.entityIds.size).toBeGreaterThan(0);
    // And it no longer looks like a proceed that WAS evaluated: the outcome says so, in its own
    // discriminant and with the parse failure that caused it.
    expect(compiled.verdict.kind).toBe("not-evaluated");
    expect(compiled.verdict).toEqual({
      kind: "not-evaluated",
      reason: expect.stringContaining(UNREADABLE_DECLARATION.message),
    });
  });

  it("reports an evaluated verdict when the gate could read the declaration", async () => {
    const world = await ingestedWorld(buildApp(NO_FINDINGS));
    const compiled = await compileDirectly(world.stackId, world.documentId, readStackFindings);

    // The other half of the discriminant, over the same Stack shape: an empty graph decides
    // `proceed`, and the caller sees that a verdict exists rather than an absence that happens to
    // admit the run.
    expect(compiled.committed).toEqual({ done: true });
    expect(compiled.verdict).toEqual({
      kind: "evaluated",
      verdict: { decision: "proceed", causes: [] },
    });
  });
});
