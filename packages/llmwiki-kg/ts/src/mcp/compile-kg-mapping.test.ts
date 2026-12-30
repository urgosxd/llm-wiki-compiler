/**
 * @file packages/llmwiki-kg/ts/src/mcp/compile-kg-mapping.test.ts
 * @description `compile_kg`'s transport mapping: the 200 body travels unchanged, a tokenised route
 * envelope becomes the refused payload with `isError` unset (carrying `documentId` and a whole
 * `pending` on the per-document branch), and a tokenless `{detail}` or non-JSON body becomes an
 * `isError` result carrying the HTTP sentence verbatim.
 */
import { describe, expect, it } from "vitest";

import { textOf } from "../mcp-harness.js";
import { compileDocumentResult, compileKgResult } from "./compile-kg.js";

describe("compile_kg answer mapping", () => {
  it("keeps a 200 body unchanged as one text block with isError unset", () => {
    const body = { stackId: "stack", documents: [], totals: { documents: 0 } };
    const result = compileKgResult({ status: 200, body });
    expect(result.isError).toBeUndefined();
    expect(result.content).toEqual([{ type: "text", text: JSON.stringify(body) }]);
  });

  it("maps a tokenless detail body to an isError result preserving the sentence", () => {
    const result = compileKgResult({ status: 404, body: { detail: "Not Found" } });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: "text", text: "Error: Not Found" }]);
  });

  it("maps a plain-text body to an isError result preserving its text", () => {
    const result = compileKgResult({ status: 500, body: "Internal Server Error" });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: "text", text: "Error: Internal Server Error" }]);
  });
});

describe("compile_kg per-document accepted bodies", () => {
  const DOCUMENT_ID = "bbbbbbbb-0000-4000-8000-00000000bbbb";

  it("keeps a 200 CompileResultDto body unchanged as one text block", () => {
    const body = { document_id: DOCUMENT_ID, chunks_read: 1, extraction_pending: false };
    const result = compileDocumentResult({ status: 200, body }, DOCUMENT_ID);
    expect(result.isError).toBeUndefined();
    expect(result.content).toEqual([{ type: "text", text: JSON.stringify(body) }]);
  });

  it("keeps a 200 CompilePlan body unchanged as one text block", () => {
    const body = {
      dry_run: true,
      planned_chunks: 3,
      planned_chat_requests: 3,
      cap: 1000,
      would_refuse: false,
    };
    const result = compileDocumentResult({ status: 200, body }, DOCUMENT_ID);
    expect(result.isError).toBeUndefined();
    expect(result.content).toEqual([{ type: "text", text: JSON.stringify(body) }]);
  });
});

describe("compile_kg per-document tokenised refusals", () => {
  const DOCUMENT_ID = "bbbbbbbb-0000-4000-8000-00000000bbbb";

  it("maps the busy envelope to a refused payload carrying documentId in key order", () => {
    const body = { error: { code: "busy", message: "another compile is in progress" } };
    const result = compileDocumentResult({ status: 409, body }, DOCUMENT_ID);
    expect(result.isError).toBeUndefined();
    expect(Object.keys(JSON.parse(textOf(result)) as object)).toEqual([
      "outcome",
      "documentId",
      "reason",
      "message",
    ]);
    expect(JSON.parse(textOf(result))).toEqual({
      outcome: "refused",
      documentId: DOCUMENT_ID,
      reason: "busy",
      message: "another compile is in progress",
    });
  });
});

describe("compile_kg per-document withheld refusal", () => {
  const DOCUMENT_ID = "bbbbbbbb-0000-4000-8000-00000000bbbb";

  it("keeps the withheld contradiction pending object whole in the refused payload", () => {
    const pending = {
      tokens: ["res_token-one"],
      findingIds: ["kgf:finding-one"],
      nextStep: "Answer each token with resolve_contradiction_block.",
    };
    const body = {
      code: "compile_withheld_by_contradiction",
      message: "The compile was WRITTEN, not rolled back.",
      pending,
    };
    const result = compileDocumentResult({ status: 409, body }, DOCUMENT_ID);
    expect(result.isError).toBeUndefined();
    expect(Object.keys(JSON.parse(textOf(result)) as object)).toEqual([
      "outcome",
      "documentId",
      "reason",
      "message",
      "pending",
    ]);
    expect(JSON.parse(textOf(result))).toEqual({
      outcome: "refused",
      documentId: DOCUMENT_ID,
      reason: "compile_withheld_by_contradiction",
      message: "The compile was WRITTEN, not rolled back.",
      pending,
    });
  });
});

describe("compile_kg per-document tokenless mapping", () => {
  const DOCUMENT_ID = "bbbbbbbb-0000-4000-8000-00000000bbbb";

  it("maps a string detail body to an isError result preserving the sentence", () => {
    const result = compileDocumentResult(
      { status: 404, body: { detail: "Document x not found in Stack y" } },
      DOCUMENT_ID,
    );
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("Error: Document x not found in Stack y");
  });

  it("maps a non-string detail body to an isError result with the serialized body", () => {
    const body = { detail: [{ type: "uuid_parsing", loc: ["path", "stackId"], msg: "bad" }] };
    const result = compileDocumentResult({ status: 422, body }, DOCUMENT_ID);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe(`Error: ${JSON.stringify(body)}`);
  });

  it("maps a plain-text body to an isError result preserving its text", () => {
    const result = compileDocumentResult(
      { status: 500, body: "Internal Server Error" },
      DOCUMENT_ID,
    );
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("Error: Internal Server Error");
  });
});
