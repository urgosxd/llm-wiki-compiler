/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-ledger-document.test.ts
 * @description The L1 document ledger on the single-document compile route (`POST .../compile`):
 * a fresh `mode=changed` run records its key, an unchanged run answers a zero-counter
 * `CompileResultDto` with zero LLM calls and no write, `mode=all` records nothing, and a withheld
 * compile records nothing.
 */
import "../../core/extraction-provider-env.js";

import { sql } from "drizzle-orm";
import type { Express } from "express";
import request from "supertest";
import { expect, it } from "vitest";

import {
  citaPairNoNodeCandidates,
  FIXTURE_BODY,
} from "../../core/contradiction/contradiction-test-fixtures.js";
import { enableEngineTransport } from "../../core/contradiction/contradiction-transport-fixtures.js";
import { setToolResponse, toolCalls } from "../../core/extraction-harness.js";
import {
  COMPILE_RESPONSE_KEYS,
  compileUrl,
  createDocument,
  createStack,
  database,
  ingestUrl,
  skipReason,
  useDomainPrefix,
} from "../ingest-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  chunkRowsOf,
  declareStackOntology,
  ingestStored,
  resetStub,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";

useDomainPrefix("compile-ledger-document");

/** The `it` every case here uses, skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

/** The document prose and the answer the extraction stub returns for it. */
const BODY = "El runbook deja sin efecto la política anterior. El coordinador revisa el runbook.";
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

/** The fixture app, adopted from the shared compile-kg lifecycle. */
let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

/** One document's ledger rows, read under its Stack's tenant. */
async function ledgerRows(stackId: string, documentId: string) {
  return await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute<{ chunks_hash: string; compiled_at: string }>(sql`
      select chunks_hash, compiled_at::text as compiled_at
      from kg_document_compiles
      where stack_id = ${stackId} and document_id = ${documentId}
      order by id
    `),
  );
}

/** Creates a declared Stack holding one ingested document. */
async function seeded(): Promise<{ stackId: string; documentId: string }> {
  const stackId = await createStack();
  await declareStackOntology(stackId);
  const documentId = await ingestStored(app, stackId, BODY, "doc.txt");
  return { stackId, documentId };
}

test("records a ledger row when changed mode compiles a fresh document", async () => {
  const { stackId, documentId } = await seeded();
  setToolResponse([ANSWER]);

  const response = await request(app)
    .post(compileUrl(stackId, documentId, "?mode=changed"))
    .expect(200);

  expect(Object.keys(response.body as Record<string, unknown>)).toEqual([...COMPILE_RESPONSE_KEYS]);
  expect((response.body as Record<string, unknown>)["extraction_pending"]).toBe(false);
  expect(toolCalls()).toBe(1);
  expect(await ledgerRows(stackId, documentId)).toHaveLength(1);
});

test("answers a zero-counter CompileResultDto for an unchanged document in changed mode", async () => {
  const { stackId, documentId } = await seeded();
  setToolResponse([ANSWER]);
  const first = await request(app)
    .post(compileUrl(stackId, documentId, "?mode=changed"))
    .expect(200);
  const ledgerBefore = await ledgerRows(stackId, documentId);
  const chunks = await chunkRowsOf(stackId, documentId);
  resetStub();

  const response = await request(app)
    .post(compileUrl(stackId, documentId, "?mode=changed"))
    .expect(200);

  const body = response.body as Record<string, unknown>;
  expect(Object.keys(body)).toEqual([...COMPILE_RESPONSE_KEYS]);
  expect(body).toEqual({
    document_id: documentId,
    chunks_read: chunks.length,
    entities_extracted: 0,
    entities_in_stack: first.body.entities_in_stack,
    relationships_extracted: 0,
    relationships_written: 0,
    relationships_in_stack: first.body.relationships_in_stack,
    descriptions_synthesized: false,
    extraction_pending: false,
    contradiction_assessment: "not-assessed",
    contradiction_findings: 0,
    contradiction_reason: null,
    contradiction_detail: null,
    reused_chunks: chunks.length,
    extracted_chunks: 0,
  });
  expect(toolCalls()).toBe(0);
  expect(await ledgerRows(stackId, documentId)).toEqual(ledgerBefore);
});

test("mode all on the document route writes no ledger row and extracts on every run", async () => {
  const { stackId, documentId } = await seeded();
  setToolResponse([ANSWER]);
  await request(app).post(compileUrl(stackId, documentId)).expect(200);
  expect(toolCalls()).toBe(1);
  expect(await ledgerRows(stackId, documentId)).toEqual([]);
  resetStub();
  setToolResponse([ANSWER]);

  await request(app).post(compileUrl(stackId, documentId, "?mode=all")).expect(200);

  expect(toolCalls()).toBe(1);
  expect(await ledgerRows(stackId, documentId)).toEqual([]);
});

test("records no ledger row when the compile is withheld by a grave contradiction", async () => {
  const stackId = await createStack();
  const documentId = await createDocument(stackId, FIXTURE_BODY);
  setToolResponse([citaPairNoNodeCandidates()]);
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  resetStub();
  enableEngineTransport();
  setToolResponse([citaPairNoNodeCandidates()]);

  const response = await request(app)
    .post(compileUrl(stackId, documentId, "?ontology_contract=open&mode=changed"))
    .expect(409);

  expect((response.body as Record<string, unknown>)["code"]).toBe(
    "compile_withheld_by_contradiction",
  );
  expect(await ledgerRows(stackId, documentId)).toEqual([]);
});
