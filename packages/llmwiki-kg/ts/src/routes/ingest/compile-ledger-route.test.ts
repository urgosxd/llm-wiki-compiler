/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-ledger-route.test.ts
 * @description The L1 document ledger on the whole-stack compile route (`?mode=changed`): a fresh
 * document compiles and records its key, an unchanged document skips with zero LLM calls and reason
 * `unchanged`, a changed document re-extracts and updates the row, `mode=all` writes nothing, and a
 * failed or verdict-refused compile records no row.
 */
import "../../core/extraction-provider-env.js";

import { sql } from "drizzle-orm";
import type { Express } from "express";
import { expect, it } from "vitest";

import type { LedgerRowOn } from "../../core/chunk-extraction-cache-test-fixtures.js";
import { documentChunksHash } from "../../core/extraction-versions.js";
import { setToolFailure, setToolResponse, toolCalls } from "../../core/extraction-harness.js";
import type { KgIdentifiedFinding } from "../../core/lint/findings.js";
import {
  database,
  skipReason,
  stackFingerprint,
  useDomainPrefix,
} from "../ingest-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  COMPILE_FIXTURE_ANSWER as ANSWER,
  COMPILE_FIXTURE_BODY as BODY,
  buildCompileKgApp,
  chunkRowsOf,
  compileKgOk,
  documentLedgerRows,
  resetStub,
  rewriteChunkAt,
  seededCompileDocument,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";
import type { CompileKgBody } from "./compile-kg-fixtures.js";
import { SKIPPED_ENTRY_KEYS } from "./compile-test-helpers.js";

useDomainPrefix("compile-ledger-route");

/** The `it` every case here uses, skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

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

/** Stores a different ontology declaration on the Stack. */
async function declareOtherOntology(stackId: string): Promise<void> {
  const ontology = { entityTypes: ["DOCUMENTO", "INFORME"], relationshipTypes: ["CITA"] };
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`update stacks set ontology = ${JSON.stringify(ontology)}::jsonb where id = ${stackId}`),
  );
}

/** Runs one changed-mode compile over a Stack after arming the fixture answer. */
async function compileWithAnswer(stackId: string, query: string): Promise<CompileKgBody> {
  setToolResponse([ANSWER]);
  return await compileKgOk(app, stackId, query);
}

/** Empties the recording double, arms the answer again and compiles. */
async function recompileWithAnswer(stackId: string, query: string): Promise<CompileKgBody> {
  resetStub();
  return await compileWithAnswer(stackId, query);
}

/** Recompiles changed mode, asserting the document compiled with spend, and returns its rows. */
async function recompileChangedCompiled(
  stackId: string,
  documentId: string,
): Promise<readonly LedgerRowOn[]> {
  const body = await recompileWithAnswer(stackId, "?mode=changed");
  expect(body.documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBeGreaterThan(0);
  return await documentLedgerRows(stackId, documentId);
}

test("records a ledger row when changed mode compiles a fresh document", async () => {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  const body = await compileWithAnswer(stackId, "?mode=changed");

  expect(body.documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(1);
  const rows = await documentLedgerRows(stackId, documentId);
  expect(rows).toHaveLength(1);
  const chunks = await chunkRowsOf(stackId, documentId);
  expect(rows[0]?.chunks_hash).toBe(documentChunksHash(chunks.map((chunk) => chunk.contentHash)));
  expect(rows[0]?.model_version).not.toBe("");
  expect(rows[0]?.prompt_version).not.toBe("");
  expect(rows[0]?.ontology_version).not.toBe("");
});

test("skips an unchanged document in changed mode with zero LLM calls and leaves it untouched", async () => {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  await compileWithAnswer(stackId, "?mode=changed");
  const ledgerBefore = await documentLedgerRows(stackId, documentId);
  const stackBefore = await stackFingerprint(stackId);
  const chunks = await chunkRowsOf(stackId, documentId);
  resetStub();

  const body = await compileKgOk(app, stackId, "?mode=changed");

  const entry = body.documents[0] ?? {};
  expect(Object.keys(entry)).toEqual(SKIPPED_ENTRY_KEYS);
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
  expect(await documentLedgerRows(stackId, documentId)).toEqual(ledgerBefore);
});

test("re-extracts a changed document in changed mode and updates its ledger row", async () => {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  await compileWithAnswer(stackId, "?mode=changed");
  const before = await documentLedgerRows(stackId, documentId);
  const stackBefore = await stackFingerprint(stackId);
  await rewriteChunkAt(stackId, documentId, 0, `${BODY} El auditor revisa el runbook.`);

  const after = await recompileChangedCompiled(stackId, documentId);
  expect(after).toHaveLength(1);
  const chunks = await chunkRowsOf(stackId, documentId);
  expect(after[0]?.chunks_hash).toBe(documentChunksHash(chunks.map((chunk) => chunk.contentHash)));
  expect(after[0]?.chunks_hash).not.toBe(before[0]?.chunks_hash);
  expect(await stackFingerprint(stackId)).not.toEqual(stackBefore);
});

test("re-extracts when the Stack's ontology declaration changes between changed runs", async () => {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  await compileWithAnswer(stackId, "?mode=changed");
  const before = await documentLedgerRows(stackId, documentId);
  await declareOtherOntology(stackId);

  const after = await recompileChangedCompiled(stackId, documentId);
  const versions = after.map((row) => row.ontology_version);
  expect(after).toHaveLength(2);
  expect(new Set(versions).size).toBe(2);
  expect(versions).toContain(before[0]?.ontology_version);
});

test("mode all writes no ledger row and still extracts on every run", async () => {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  const first = await compileWithAnswer(stackId, "?mode=all");
  expect(first.documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(1);
  expect(await documentLedgerRows(stackId, documentId)).toEqual([]);

  const second = await recompileWithAnswer(stackId, "?mode=all");

  expect(second.documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(1);
  expect(await documentLedgerRows(stackId, documentId)).toEqual([]);
});

test("mode all leaves a ledger row from an earlier changed compile untouched", async () => {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  await compileWithAnswer(stackId, "?mode=changed");
  const before = await documentLedgerRows(stackId, documentId);

  const body = await recompileWithAnswer(stackId, "?mode=all");

  expect(body.documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(1);
  expect(await documentLedgerRows(stackId, documentId)).toEqual(before);
});

test("records no ledger row when the compile fails in changed mode", async () => {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  setToolFailure();

  const body = await compileKgOk(app, stackId, "?mode=changed");

  expect(body.documents[0]?.status).toBe("failed");
  expect(await documentLedgerRows(stackId, documentId)).toEqual([]);
});

test("records no ledger row when the verdict refuses the compile in changed mode", async () => {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  const refusing = buildCompileKgApp({ findings: () => Promise.resolve([BLOCKING_FINDING]) });
  setToolResponse([ANSWER]);

  const body = await compileKgOk(refusing, stackId, "?mode=changed");

  const entry = body.documents[0];
  expect(entry?.status).toBe("failed");
  expect(String(entry?.error)).toContain("Refused to compile document");
  expect(await documentLedgerRows(stackId, documentId)).toEqual([]);
});
