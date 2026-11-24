/**
 * @file packages/api/src/parity/openapi-ingest/request-pins.test.ts
 * @description S1's request half, kept to the one assertion that reads the artifact's own
 * declaration: every documented request body names a validation kind.
 *
 * WHY THE FIELD, ENUM, VALIDATOR AND PROSE PINS ARE NO LONGER HERE. Each of them resolved the line
 * a property cited, or read a `description` sentence, and failed when the document drifted.
 * Documentation is consult-only (`AGENTS.md`, "Documentation is consult-only"): no gate may fail
 * because a document drifted, is uncited or is miscited. The last prose assertion — that a
 * `hand-rolled` body's description carries "not schema-validated" — went with them; what a client
 * can rely on is the DECLARATION itself, which a generator reads and a human can falsify against
 * the handler.
 *
 * THE DECLARATION IS STRUCTURE, NOT CONTENT. `x-validation` is the one place the artifact states
 * how a body is checked, and an operation that names no kind leaves a generated client with nothing
 * to say. This file therefore fails when the value is missing or outside the two legal spellings,
 * and it deliberately does NOT check that a `schema` claim has a `z.` validator behind it: that
 * check read prose and code together and was removed with the content pins (see the handoff note on
 * `x-validation: "schema"`).
 *
 * Unit tier: file reads. No child process, no git, no network.
 */
import { describe, expect, it } from "vitest";
import type { JsonObject, OperationEntry } from "./document.js";
import { loadDocument, operationsOf, requestSchemaOf } from "./document.js";

/** The legal values of one operation's `x-validation` declaration. */
const VALIDATION_KINDS = ["schema", "hand-rolled"];

/** The operations that declare a JSON request body. */
function bodyOperations(): readonly { readonly entry: OperationEntry; readonly schema: JsonObject }[] {
  const doc = loadDocument();
  return operationsOf(doc).flatMap((entry) => {
    const schema = requestSchemaOf(doc, entry.node);
    return schema === undefined ? [] : [{ entry, schema }];
  });
}

describe("a request body claims only the validation the code performs", () => {
  it("declares a validation kind on every documented request body", () => {
    const problems = bodyOperations().flatMap(({ entry, schema }) => {
      const kind = schema["x-validation"];
      return typeof kind === "string" && VALIDATION_KINDS.includes(kind) ? [] : [`${entry.pointer} declares no usable x-validation`];
    });
    expect(problems, problems.join("\n")).toEqual([]);
  });
});
