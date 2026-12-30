/**
 * @file packages/llmwiki-kg/ts/src/mcp/compile-kg-mapping.test.ts
 * @description `compile_kg`'s transport mapping: the 200 body travels unchanged, a tokenised route
 * envelope becomes the refused payload with `isError` unset, and a tokenless `{detail}` or
 * non-JSON body becomes an `isError` result carrying the HTTP sentence verbatim.
 */
import { describe, expect, it } from "vitest";

import { compileKgResult } from "./compile-kg.js";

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
