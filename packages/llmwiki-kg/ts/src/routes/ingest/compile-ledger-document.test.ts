/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-ledger-document.test.ts
 * @description The L1 document ledger on the single-document compile route (`POST .../compile`):
 * a fresh `mode=changed` run records its key, an unchanged run answers a zero-counter
 * `CompileResultDto` with zero LLM calls and no write, `mode=all` records nothing, and a withheld
 * compile records nothing.
 */
import "../../core/extraction-provider-env.js";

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
  ingestUrl,
  skipReason,
  useDomainPrefix,
} from "../ingest-harness.js";
import {
  COMPILE_FIXTURE_ANSWER as ANSWER,
  COMPILE_FIXTURE_BODY as BODY,
  chunkRowsOf,
  documentLedgerRows,
  resetStub,
  seededCompileDocument,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";
import { compileDocumentOk } from "./compile-test-helpers.js";

useDomainPrefix("compile-ledger-document");

/** The `it` every case here uses, skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

/** The fixture app, adopted from the shared compile-kg lifecycle. */
let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

test("records a ledger row when changed mode compiles a fresh document", async () => {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  setToolResponse([ANSWER]);

  const response = await compileDocumentOk(app, stackId, documentId, "?mode=changed");

  expect(Object.keys(response.body as Record<string, unknown>)).toEqual([...COMPILE_RESPONSE_KEYS]);
  expect((response.body as Record<string, unknown>)["extraction_pending"]).toBe(false);
  expect(toolCalls()).toBe(1);
  expect(await documentLedgerRows(stackId, documentId)).toHaveLength(1);
});

test("answers a zero-counter CompileResultDto for an unchanged document in changed mode", async () => {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  setToolResponse([ANSWER]);
  const first = await compileDocumentOk(app, stackId, documentId, "?mode=changed");
  const ledgerBefore = await documentLedgerRows(stackId, documentId);
  const chunks = await chunkRowsOf(stackId, documentId);
  resetStub();

  const response = await compileDocumentOk(app, stackId, documentId, "?mode=changed");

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
  expect(await documentLedgerRows(stackId, documentId)).toEqual(ledgerBefore);
});

test("mode all on the document route writes no ledger row and extracts on every run", async () => {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  setToolResponse([ANSWER]);
  await compileDocumentOk(app, stackId, documentId);
  expect(toolCalls()).toBe(1);
  expect(await documentLedgerRows(stackId, documentId)).toEqual([]);
  resetStub();
  setToolResponse([ANSWER]);

  await compileDocumentOk(app, stackId, documentId, "?mode=all");

  expect(toolCalls()).toBe(1);
  expect(await documentLedgerRows(stackId, documentId)).toEqual([]);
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
  expect(await documentLedgerRows(stackId, documentId)).toEqual([]);
});
