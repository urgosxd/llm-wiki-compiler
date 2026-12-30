/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-kg-reason.test.ts
 * @description `POST /stacks/:stackId/compile-kg`: the additive `reason` a skipped document carries
 * (`no_chunks` | `no_document_row` | `unchanged`), its absence on every other entry, the unchanged
 * `totals` shape and the zero-document Stack answer.
 */
import "../../core/extraction-provider-env.js";

import { expect, it } from "vitest";
import type { Express } from "express";

import { setToolFailure, setToolResponse } from "../../core/extraction-harness.js";
import { createStack, skipReason, useDomainPrefix } from "../ingest-harness.js";
import type { DocumentCompileRead } from "./compile-document-core.js";
import { COMPILE_KG_SKIP_REASONS, CompileKgDocument } from "./compile-kg-models.js";
import { skippedEntryFor } from "./compile-kg.js";
import type { LiveDocument } from "./compile-kg.js";
import {
  compileKgOk,
  declareStackOntology,
  ingestStored,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";

useDomainPrefix("compile-kg-reason");

/** One document's extraction answer over the open contract. */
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

const BODY = "El runbook deja sin efecto la política anterior. El coordinador revisa el runbook.";

/** The keys a skipped document entry declares, in the contract's order. */
const SKIPPED_KEYS = ["documentId", "filename", "status", "durationMs", "reason"];

/** The keys a compiled document entry declares, in the contract's order. */
const COMPILED_KEYS = [
  "documentId",
  "filename",
  "status",
  "findingsCreated",
  "edgesRetired",
  "concepts",
  "durationMs",
];

/** The keys a failed document entry declares, in the contract's order. */
const FAILED_KEYS = ["documentId", "filename", "status", "durationMs", "error"];

/** The `totals` keys, in the contract's declared order. */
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

/** The `it` every case in this file uses, skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

/** A minimal live-document identity, as the Stack listing hands it to the mapping. */
const DOC: LiveDocument = {
  id: "11111111-1111-4111-8111-111111111111",
  filename: "a.txt",
};

/** The minimal skipped document body the DTO boundary cases parse. */
const SKIPPED_BASE = { documentId: DOC.id, filename: "a.txt", status: "skipped" };

/** One document's stored-read answer that is not ready to compile. */
type SkipRead = Exclude<DocumentCompileRead, { kind: "ready" }>;

/** The skipped entry one non-ready read earns, with its key order and no `error`. */
function expectSkippedEntry(read: SkipRead, reason: string): void {
  const entry = skippedEntryFor(DOC, read, 7);
  expect(Object.keys(entry)).toEqual(SKIPPED_KEYS);
  expect(entry.status).toBe("skipped");
  expect(entry.reason).toBe(reason);
  expect("error" in entry).toBe(false);
  expect(entry.durationMs).toBe(7);
}

test("skips a document with no stored chunks carrying reason no_chunks and no error", async () => {
  const stackId = await createStack();
  const empty = await ingestStored(app, stackId, "   \n\t  ", "empty.txt");

  const body = await compileKgOk(app, stackId);

  const entry = body.documents[0];
  expect(entry?.documentId).toBe(empty);
  expect(Object.keys(entry ?? {})).toEqual(SKIPPED_KEYS);
  expect(entry?.status).toBe("skipped");
  expect(entry?.reason).toBe("no_chunks");
  expect("error" in (entry ?? {})).toBe(false);
  expect(Object.keys(body.totals)).toEqual(TOTALS_KEYS);
});

test("maps a document-missing read to a skipped entry with reason no_document_row", () => {
  expectSkippedEntry({ kind: "document-missing" }, "no_document_row");
});

test("maps a no-chunks read to a skipped entry with reason no_chunks", () => {
  expectSkippedEntry({ kind: "no-chunks" }, "no_chunks");
});

test("leaves the additive reason key absent from a compiled document entry", async () => {
  const stackId = await createStack();
  await declareStackOntology(stackId);
  await ingestStored(app, stackId, BODY, "a.txt");
  setToolResponse([ANSWER]);

  const body = await compileKgOk(app, stackId);

  const entry = body.documents[0] ?? {};
  expect(Object.keys(entry)).toEqual(COMPILED_KEYS);
  expect(entry.status).toBe("compiled");
  expect("reason" in entry).toBe(false);
  expect(entry.reason).toBeUndefined();
});

test("leaves the additive reason key absent from a failed document entry", async () => {
  const stackId = await createStack();
  await declareStackOntology(stackId);
  await ingestStored(app, stackId, BODY, "a.txt");
  setToolFailure();

  const body = await compileKgOk(app, stackId);

  const entry = body.documents[0] ?? {};
  expect(Object.keys(entry)).toEqual(FAILED_KEYS);
  expect(entry.status).toBe("failed");
  expect(String(entry.error)).toContain("extraction failed for all 1 chunk(s)");
  expect("reason" in entry).toBe(false);
  expect(entry.reason).toBeUndefined();
  expect(Object.keys(body.totals)).toEqual(TOTALS_KEYS);
});

test("rejects an unknown skip reason and accepts no_document_row at the DTO boundary", () => {
  expect([...COMPILE_KG_SKIP_REASONS]).toEqual(["no_chunks", "no_document_row", "unchanged"]);
  expect(() => CompileKgDocument.parse({ ...SKIPPED_BASE, reason: "not_a_reason" })).toThrow();
  const parsed = CompileKgDocument.parse({ ...SKIPPED_BASE, reason: "no_document_row" });
  expect(parsed.reason).toBe("no_document_row");
  expect(CompileKgDocument.parse({ ...SKIPPED_BASE, reason: "unchanged" }).reason).toBe(
    "unchanged",
  );
});

test("rejects a null or mis-cased skip reason at the DTO boundary", () => {
  expect(() => CompileKgDocument.parse({ ...SKIPPED_BASE, reason: null })).toThrow();
  expect(() => CompileKgDocument.parse({ ...SKIPPED_BASE, reason: "No_Chunks" })).toThrow();
  expect(CompileKgDocument.parse({ ...SKIPPED_BASE, reason: "no_chunks" }).reason).toBe("no_chunks");
});

test("answers 200 with an empty list and zero totals for a Stack with no documents", async () => {
  const stackId = await createStack();

  const body = await compileKgOk(app, stackId);

  expect(body.stackId).toBe(stackId);
  expect(body.documents).toEqual([]);
  expect(Object.keys(body)).toEqual(["stackId", "documents", "totals"]);
  expect(Object.keys(body.totals)).toEqual(TOTALS_KEYS);
  expect(body.totals).toMatchObject({
    documents: 0,
    compiled: 0,
    skipped: 0,
    failed: 0,
    findingsCreated: 0,
    reusedChunks: 0,
    extractedChunks: 0,
    skippedDocuments: 0,
  });
  expect(typeof body.totals.durationMs).toBe("number");
});
