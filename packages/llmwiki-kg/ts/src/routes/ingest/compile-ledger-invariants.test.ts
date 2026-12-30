/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-ledger-invariants.test.ts
 * @description Durable invariant probe for the L1 document ledger across a mixed Stack: a
 * `mode:"changed"` run skips only the unchanged document, totals and entries are exact, doc A's
 * ledger row is byte-identical while doc B's `chunks_hash` follows the literal
 * `sha256(JSON.stringify(contentHashes))` formula, the table is tenant-isolated under the
 * `llmwiki_app` role (foreign Stack sees 0 rows, own Stack sees 2), and `mode:"all"` re-extracts
 * every document while leaving every ledger row untouched.
 *
 * Only the one genuinely nondeterministic field (`durationMs`) is normalised, explicitly and
 * after asserting it is a real non-negative integer; everything else is compared with `toEqual`.
 */
import "../../core/extraction-provider-env.js";

import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";
import type { Express } from "express";
import request from "supertest";
import { expect, it } from "vitest";

import { setToolResponse, toolCalls } from "../../core/extraction-harness.js";
import {
  createStack,
  database,
  skipReason,
  useDomainPrefix,
} from "../ingest-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  chunkRowsOf,
  compileKgUrl,
  declareStackOntology,
  ingestStored,
  resetStub,
  setIngestedAt,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";
import type { CompileKgBody } from "./compile-kg-fixtures.js";

useDomainPrefix("compile-ledger-invariants");

/** The `it` every case here uses, skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

/** Two documents' prose; doc A stays unchanged in the mixed-stack runs. */
const BODY_A = "El runbook deja sin efecto la politica anterior. El coordinador revisa el runbook.";
const BODY_B = "El auditor revisa el informe anual. El informe cita el runbook aprobado.";

/** What the extraction stub answers for every chunk. */
const ANSWER = {
  triplets: [
    {
      subject: { type: "document", name: "runbook" },
      relation: { type: "deja sin efecto" },
      object: { type: "policy", name: "politica anterior" },
    },
  ],
  entities: [{ type: "role", name: "coordinador" }],
};

/** The declared key order of a skipped entry. */
const SKIPPED_KEYS = ["documentId", "filename", "status", "durationMs", "reason"];

/** The declared key order of a compiled entry. */
const COMPILED_KEYS = [
  "documentId",
  "filename",
  "status",
  "findingsCreated",
  "edgesRetired",
  "concepts",
  "durationMs",
];

/** The declared key order of the run totals. */
const TOTALS_KEYS = [
  "documents",
  "compiled",
  "skipped",
  "failed",
  "findingsCreated",
  "durationMs",
  "reusedChunks",
  "extractedChunks",
  "skippedDocuments",
];

/** The fixture app, adopted from the shared compile-kg lifecycle. */
let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

/** One Stack holding two ingested documents with a pinned deterministic listing order. */
interface MixedWorld {
  readonly stackId: string;
  readonly docA: string;
  readonly docB: string;
  readonly chunksA: number;
  readonly chunksB: number;
}

/** One ledger row, with every column the comparison pins. */
type LedgerRow = {
  readonly chunks_hash: string;
  readonly model_version: string;
  readonly prompt_version: string;
  readonly ontology_version: string;
  readonly compiled_at: string;
};

/** Creates a declared Stack holding doc A and doc B, ingested_at pinned in that order. */
async function mixedWorld(): Promise<MixedWorld> {
  const stackId = await createStack();
  await declareStackOntology(stackId);
  const docA = await ingestStored(app, stackId, BODY_A, "a.txt");
  const docB = await ingestStored(app, stackId, BODY_B, "b.txt");
  await setIngestedAt(stackId, docA, "2026-01-01T00:00:00.000Z");
  await setIngestedAt(stackId, docB, "2026-01-01T00:00:01.000Z");
  const chunksA = (await chunkRowsOf(stackId, docA)).length;
  const chunksB = (await chunkRowsOf(stackId, docB)).length;
  return { stackId, docA, docB, chunksA, chunksB };
}

/** Runs the first changed-mode whole-stack compile over both documents. */
async function firstChangedCompile(world: MixedWorld): Promise<CompileKgBody> {
  resetStub();
  setToolResponse(Array.from({ length: world.chunksA + world.chunksB }, () => ANSWER));
  const response = await request(app)
    .post(`${compileKgUrl(world.stackId)}?mode=changed`)
    .expect(200);
  return response.body as CompileKgBody;
}

/** Rewrites doc B's chunk 0 in place, content hash included. */
async function rewriteDocB(world: MixedWorld, content: string): Promise<void> {
  const hash = createHash("sha256").update(content, "utf8").digest("hex");
  await withFixtureTenant(database(), { stackId: world.stackId }, (tx) =>
    tx.execute(sql`
      update document_chunks set content = ${content}, content_hash = ${hash}
      where stack_id = ${world.stackId} and document_id = ${world.docB} and chunk_index = 0
    `),
  );
}

/** Runs the second changed-mode compile, queuing one answer per doc B chunk. */
async function secondChangedCompile(world: MixedWorld): Promise<CompileKgBody> {
  resetStub();
  setToolResponse(Array.from({ length: world.chunksB }, () => ANSWER));
  const response = await request(app)
    .post(`${compileKgUrl(world.stackId)}?mode=changed`)
    .expect(200);
  return response.body as CompileKgBody;
}

/** One document's ledger rows, ordered by compiled_at then id. */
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

/** Drops the one nondeterministic field after asserting it is a real non-negative duration. */
function withoutDuration(record: Record<string, unknown>): Record<string, unknown> {
  const { durationMs, ...rest } = record;
  expect(Number.isInteger(durationMs)).toBe(true);
  expect(Number(durationMs)).toBeGreaterThanOrEqual(0);
  return rest;
}

/** Counts `kg_document_compiles` rows visible to `llmwiki_app` under one bound tenant. */
async function visibleLedgerCount(stackId: string): Promise<readonly { readonly n: number }[]> {
  return await withFixtureTenant(database(), { stackId }, async (tx) => {
    await tx.execute(sql`set local role llmwiki_app`);
    return await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from kg_document_compiles
    `);
  });
}

test("mixed stack skips only the unchanged document with exact entries, totals and call count", async () => {
  const world = await mixedWorld();
  await firstChangedCompile(world);
  expect(toolCalls()).toBe(world.chunksA + world.chunksB);
  await rewriteDocB(world, `${BODY_B} Cambio real del informe.`);

  const second = await secondChangedCompile(world);

  expect(toolCalls()).toBe(world.chunksB);
  expect(second.stackId).toBe(world.stackId);
  expect(second.documents.map((entry) => Object.keys(entry))).toEqual([
    SKIPPED_KEYS,
    COMPILED_KEYS,
  ]);
  expect(second.documents.map((entry) => withoutDuration(entry))).toEqual([
    { documentId: world.docA, filename: "a.txt", status: "skipped", reason: "unchanged" },
    {
      documentId: world.docB,
      filename: "b.txt",
      status: "compiled",
      findingsCreated: 0,
      edgesRetired: 0,
      concepts: 3,
    },
  ]);
  expect(Object.keys(second.totals)).toEqual(TOTALS_KEYS);
  expect(withoutDuration(second.totals)).toEqual({
    documents: 2,
    compiled: 1,
    skipped: 1,
    failed: 0,
    findingsCreated: 0,
    reusedChunks: world.chunksA,
    extractedChunks: world.chunksB,
    skippedDocuments: 1,
  });
});

test("keeps doc A's ledger row byte-identical and stores doc B's literal chunks hash", async () => {
  const world = await mixedWorld();
  await firstChangedCompile(world);
  const ledgerA = await ledgerRows(world.stackId, world.docA);
  const ledgerBOld = await ledgerRows(world.stackId, world.docB);
  await rewriteDocB(world, `${BODY_B} Cambio real del informe.`);
  const newChunksB = await chunkRowsOf(world.stackId, world.docB);

  const second = await secondChangedCompile(world);

  expect(second.documents[1]?.status).toBe("compiled");
  expect(await ledgerRows(world.stackId, world.docA)).toEqual(ledgerA);
  const ledgerB = await ledgerRows(world.stackId, world.docB);
  const expected = createHash("sha256")
    .update(JSON.stringify(newChunksB.map((chunk) => chunk.contentHash)))
    .digest("hex");
  expect(expected).toMatch(/^[0-9a-f]{64}$/);
  expect(ledgerB).toHaveLength(1);
  expect(ledgerB[0]?.chunks_hash).toBe(expected);
  expect(ledgerB[0]?.chunks_hash).not.toBe(ledgerBOld[0]?.chunks_hash);
});

test("tenant-isolates the ledger: foreign Stack sees 0 rows and own Stack sees 2", async () => {
  const world = await mixedWorld();
  await firstChangedCompile(world);
  const foreign = await createStack();

  expect(await visibleLedgerCount(foreign)).toEqual([{ n: 0 }]);
  expect(await visibleLedgerCount(world.stackId)).toEqual([{ n: 2 }]);
});

test("mode all re-extracts every document and leaves every ledger row untouched", async () => {
  const world = await mixedWorld();
  await firstChangedCompile(world);
  const ledgerA = await ledgerRows(world.stackId, world.docA);
  const ledgerB = await ledgerRows(world.stackId, world.docB);
  resetStub();
  setToolResponse(Array.from({ length: world.chunksA + world.chunksB }, () => ANSWER));

  const response = await request(app).post(compileKgUrl(world.stackId)).expect(200);

  const body = response.body as CompileKgBody;
  expect(toolCalls()).toBe(world.chunksA + world.chunksB);
  expect(body.documents.map((entry) => entry.status)).toEqual(["compiled", "compiled"]);
  expect(withoutDuration(body.totals)).toEqual({
    documents: 2,
    compiled: 2,
    skipped: 0,
    failed: 0,
    findingsCreated: 0,
    reusedChunks: 0,
    extractedChunks: world.chunksA + world.chunksB,
    skippedDocuments: 0,
  });
  expect(await ledgerRows(world.stackId, world.docA)).toEqual(ledgerA);
  expect(await ledgerRows(world.stackId, world.docB)).toEqual(ledgerB);
});
