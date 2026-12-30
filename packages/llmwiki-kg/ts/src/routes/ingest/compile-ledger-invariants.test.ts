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
  compileKgOk,
  declareStackOntology,
  documentLedgerRows,
  ingestStored,
  resetStub,
  rewriteChunkAt,
  setIngestedAt,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";
import type { CompileKgBody } from "./compile-kg-fixtures.js";
import {
  COMPILED_ENTRY_KEYS,
  SKIPPED_ENTRY_KEYS,
  expectTotals,
  withoutDuration,
} from "./compile-test-helpers.js";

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

/** Runs one changed-mode whole-stack compile with `answers` queued fixture answers. */
async function changedCompile(world: MixedWorld, answers: number): Promise<CompileKgBody> {
  resetStub();
  setToolResponse(Array.from({ length: answers }, () => ANSWER));
  return await compileKgOk(app, world.stackId, "?mode=changed");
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
  await changedCompile(world, world.chunksA + world.chunksB);
  expect(toolCalls()).toBe(world.chunksA + world.chunksB);
  await rewriteChunkAt(world.stackId, world.docB, 0, `${BODY_B} Cambio real del informe.`);

  const second = await changedCompile(world, world.chunksB);

  expect(toolCalls()).toBe(world.chunksB);
  expect(second.stackId).toBe(world.stackId);
  expect(second.documents.map((entry) => Object.keys(entry))).toEqual([
    SKIPPED_ENTRY_KEYS,
    COMPILED_ENTRY_KEYS,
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
  expectTotals(second.totals, {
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
  await changedCompile(world, world.chunksA + world.chunksB);
  const ledgerA = await documentLedgerRows(world.stackId, world.docA);
  const ledgerBOld = await documentLedgerRows(world.stackId, world.docB);
  await rewriteChunkAt(world.stackId, world.docB, 0, `${BODY_B} Cambio real del informe.`);
  const newChunksB = await chunkRowsOf(world.stackId, world.docB);

  const second = await changedCompile(world, world.chunksB);

  expect(second.documents[1]?.status).toBe("compiled");
  expect(await documentLedgerRows(world.stackId, world.docA)).toEqual(ledgerA);
  const ledgerB = await documentLedgerRows(world.stackId, world.docB);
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
  await changedCompile(world, world.chunksA + world.chunksB);
  const foreign = await createStack();

  expect(await visibleLedgerCount(foreign)).toEqual([{ n: 0 }]);
  expect(await visibleLedgerCount(world.stackId)).toEqual([{ n: 2 }]);
});

test("mode all re-extracts every document and leaves every ledger row untouched", async () => {
  const world = await mixedWorld();
  await changedCompile(world, world.chunksA + world.chunksB);
  const ledgerA = await documentLedgerRows(world.stackId, world.docA);
  const ledgerB = await documentLedgerRows(world.stackId, world.docB);
  resetStub();
  setToolResponse(Array.from({ length: world.chunksA + world.chunksB }, () => ANSWER));

  const body = await compileKgOk(app, world.stackId, "?mode=all");

  expect(toolCalls()).toBe(world.chunksA + world.chunksB);
  expect(body.documents.map((entry) => entry.status)).toEqual(["compiled", "compiled"]);
  expectTotals(body.totals, {
    documents: 2,
    compiled: 2,
    skipped: 0,
    failed: 0,
    findingsCreated: 0,
    reusedChunks: 0,
    extractedChunks: world.chunksA + world.chunksB,
    skippedDocuments: 0,
  });
  expect(await documentLedgerRows(world.stackId, world.docA)).toEqual(ledgerA);
  expect(await documentLedgerRows(world.stackId, world.docB)).toEqual(ledgerB);
});
