/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-ledger-route.test.ts
 * @description The L1 document ledger on the whole-stack compile route (`?mode=changed`): a fresh
 * document compiles and records its key, an unchanged document skips with zero LLM calls and reason
 * `unchanged`, a changed document re-extracts and updates the row, `mode=all` writes nothing, and a
 * failed or verdict-refused compile records no row.
 */
import "../../core/extraction-provider-env.js";

import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";
import type { Express } from "express";
import request from "supertest";
import { expect, it } from "vitest";

import { documentChunksHash } from "../../core/extraction-versions.js";
import { setToolFailure, setToolResponse, toolCalls } from "../../core/extraction-harness.js";
import type { KgIdentifiedFinding } from "../../core/lint/findings.js";
import {
  createStack,
  database,
  skipReason,
  stackFingerprint,
  useDomainPrefix,
} from "../ingest-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  buildCompileKgApp,
  chunkRowsOf,
  compileKgUrl,
  declareStackOntology,
  ingestStored,
  resetStub,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";
import type { CompileKgBody } from "./compile-kg-fixtures.js";

useDomainPrefix("compile-ledger-route");

/** The `it` every case here uses, skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

/** One document's prose and the answer the extraction stub returns for it. */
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

/** The declared key order of a skipped document entry. */
const SKIPPED_KEYS = ["documentId", "filename", "status", "durationMs", "reason"];

/** A finding at the blocking tier, injected so the verdict gate refuses the compile. */
const BLOCKING_FINDING: KgIdentifiedFinding = {
  rule: "kg.contradiction",
  severity: "error",
  tier: "deterministic",
  class: "relationship",
  subject: "runbook|deja sin efecto|política anterior",
  message: "Two stored documents assert predicates that contradict each other on this pair.",
  engine: "deterministic",
  assumption: "closed-world",
  threat: "HIGH",
  id: "kgf:0123456789abcdef",
};

/** The fixture app, adopted from the shared compile-kg lifecycle. */
let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

/** One ledger row, as the table holds it. */
type LedgerRow = {
  readonly chunks_hash: string;
  readonly model_version: string;
  readonly prompt_version: string;
  readonly ontology_version: string;
  readonly compiled_at: string;
};

/** One document's ledger rows, read under its Stack's tenant. */
async function ledgerRows(stackId: string, documentId: string): Promise<readonly LedgerRow[]> {
  return await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute<LedgerRow>(sql`
      select chunks_hash, model_version, prompt_version, ontology_version,
             compiled_at::text as compiled_at
      from kg_document_compiles
      where stack_id = ${stackId} and document_id = ${documentId}
      order by compiled_at, id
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

/** Rewrites the document's chunk 0 in place, hash included, so the chunks_hash moves. */
async function rewriteChunk(stackId: string, documentId: string, content: string): Promise<void> {
  const hash = createHash("sha256").update(content, "utf8").digest("hex");
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`
      update document_chunks set content = ${content}, content_hash = ${hash}
      where stack_id = ${stackId} and document_id = ${documentId} and chunk_index = 0
    `),
  );
}

/** Stores a different ontology declaration on the Stack. */
async function declareOtherOntology(stackId: string): Promise<void> {
  const ontology = { entityTypes: ["DOCUMENTO", "INFORME"], relationshipTypes: ["CITA"] };
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`update stacks set ontology = ${JSON.stringify(ontology)}::jsonb where id = ${stackId}`),
  );
}

test("records a ledger row when changed mode compiles a fresh document", async () => {
  const { stackId, documentId } = await seeded();
  setToolResponse([ANSWER]);

  const response = await request(app).post(`${compileKgUrl(stackId)}?mode=changed`).expect(200);

  expect((response.body as CompileKgBody).documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(1);
  const rows = await ledgerRows(stackId, documentId);
  expect(rows).toHaveLength(1);
  const chunks = await chunkRowsOf(stackId, documentId);
  expect(rows[0]?.chunks_hash).toBe(documentChunksHash(chunks.map((chunk) => chunk.contentHash)));
  expect(rows[0]?.model_version).not.toBe("");
  expect(rows[0]?.prompt_version).not.toBe("");
  expect(rows[0]?.ontology_version).not.toBe("");
});

test("skips an unchanged document in changed mode with zero LLM calls and leaves it untouched", async () => {
  const { stackId, documentId } = await seeded();
  setToolResponse([ANSWER]);
  await request(app).post(`${compileKgUrl(stackId)}?mode=changed`).expect(200);
  const ledgerBefore = await ledgerRows(stackId, documentId);
  const stackBefore = await stackFingerprint(stackId);
  const chunks = await chunkRowsOf(stackId, documentId);
  resetStub();

  const response = await request(app).post(`${compileKgUrl(stackId)}?mode=changed`).expect(200);

  const body = response.body as CompileKgBody;
  const entry = body.documents[0] ?? {};
  expect(Object.keys(entry)).toEqual(SKIPPED_KEYS);
  expect(entry.status).toBe("skipped");
  expect(entry.reason).toBe("unchanged");
  expect(body.totals).toEqual({
    documents: 1,
    compiled: 0,
    skipped: 1,
    failed: 0,
    findingsCreated: 0,
    durationMs: expect.any(Number),
    reusedChunks: chunks.length,
    extractedChunks: 0,
    skippedDocuments: 1,
  });
  expect(toolCalls()).toBe(0);
  expect(await stackFingerprint(stackId)).toEqual(stackBefore);
  expect(await ledgerRows(stackId, documentId)).toEqual(ledgerBefore);
});

test("re-extracts a changed document in changed mode and updates its ledger row", async () => {
  const { stackId, documentId } = await seeded();
  setToolResponse([ANSWER]);
  await request(app).post(`${compileKgUrl(stackId)}?mode=changed`).expect(200);
  const before = await ledgerRows(stackId, documentId);
  const stackBefore = await stackFingerprint(stackId);
  await rewriteChunk(stackId, documentId, `${BODY} El auditor revisa el runbook.`);
  resetStub();
  setToolResponse([ANSWER]);

  const response = await request(app).post(`${compileKgUrl(stackId)}?mode=changed`).expect(200);

  expect((response.body as CompileKgBody).documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBeGreaterThan(0);
  const after = await ledgerRows(stackId, documentId);
  expect(after).toHaveLength(1);
  const chunks = await chunkRowsOf(stackId, documentId);
  expect(after[0]?.chunks_hash).toBe(documentChunksHash(chunks.map((chunk) => chunk.contentHash)));
  expect(after[0]?.chunks_hash).not.toBe(before[0]?.chunks_hash);
  expect(await stackFingerprint(stackId)).not.toEqual(stackBefore);
});

test("re-extracts when the Stack's ontology declaration changes between changed runs", async () => {
  const { stackId, documentId } = await seeded();
  setToolResponse([ANSWER]);
  await request(app).post(`${compileKgUrl(stackId)}?mode=changed`).expect(200);
  const before = await ledgerRows(stackId, documentId);
  await declareOtherOntology(stackId);
  resetStub();
  setToolResponse([ANSWER]);

  const response = await request(app).post(`${compileKgUrl(stackId)}?mode=changed`).expect(200);

  expect((response.body as CompileKgBody).documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBeGreaterThan(0);
  const after = await ledgerRows(stackId, documentId);
  const versions = after.map((row) => row.ontology_version);
  expect(after).toHaveLength(2);
  expect(new Set(versions).size).toBe(2);
  expect(versions).toContain(before[0]?.ontology_version);
});

test("mode all writes no ledger row and still extracts on every run", async () => {
  const { stackId, documentId } = await seeded();
  setToolResponse([ANSWER]);
  const first = await request(app).post(compileKgUrl(stackId)).expect(200);
  expect((first.body as CompileKgBody).documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(1);
  expect(await ledgerRows(stackId, documentId)).toEqual([]);
  resetStub();
  setToolResponse([ANSWER]);

  const second = await request(app).post(`${compileKgUrl(stackId)}?mode=all`).expect(200);

  expect((second.body as CompileKgBody).documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(1);
  expect(await ledgerRows(stackId, documentId)).toEqual([]);
});

test("mode all leaves a ledger row from an earlier changed compile untouched", async () => {
  const { stackId, documentId } = await seeded();
  setToolResponse([ANSWER]);
  await request(app).post(`${compileKgUrl(stackId)}?mode=changed`).expect(200);
  const before = await ledgerRows(stackId, documentId);
  resetStub();
  setToolResponse([ANSWER]);

  const response = await request(app).post(`${compileKgUrl(stackId)}?mode=all`).expect(200);

  expect((response.body as CompileKgBody).documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(1);
  expect(await ledgerRows(stackId, documentId)).toEqual(before);
});

test("records no ledger row when the compile fails in changed mode", async () => {
  const { stackId, documentId } = await seeded();
  setToolFailure();

  const response = await request(app).post(`${compileKgUrl(stackId)}?mode=changed`).expect(200);

  expect((response.body as CompileKgBody).documents[0]?.status).toBe("failed");
  expect(await ledgerRows(stackId, documentId)).toEqual([]);
});

test("records no ledger row when the verdict refuses the compile in changed mode", async () => {
  const { stackId, documentId } = await seeded();
  const refusing = buildCompileKgApp({ findings: () => Promise.resolve([BLOCKING_FINDING]) });
  setToolResponse([ANSWER]);

  const response = await request(refusing).post(`${compileKgUrl(stackId)}?mode=changed`).expect(200);

  const entry = (response.body as CompileKgBody).documents[0];
  expect(entry?.status).toBe("failed");
  expect(String(entry?.error)).toContain("Refused to compile document");
  expect(await ledgerRows(stackId, documentId)).toEqual([]);
});
