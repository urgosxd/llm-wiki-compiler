/**
 * @file packages/api/src/parity/openapi-ingest/request-pins.test.ts
 * @description S1's request half, kept to the assertions that read the artifact itself: every
 * documented request body declares a validation kind, and a body the host does not
 * schema-validate says so in the place a client reads.
 *
 * WHY THE FIELD, ENUM AND VALIDATOR PINS ARE NO LONGER HERE. Each of them resolved the line a
 * property cited and failed when that line stopped carrying the guard, the quoted enum member or
 * the `z.` validator. Those are citation checks over a document, and documentation is
 * consult-only (`AGENTS.md`, "Documentation is consult-only"): no gate may fail because a
 * document drifted, is uncited or is miscited. What the document promises a client is its own
 * shape — the validation kind it declares and the sentence it carries — and the surviving pins
 * assert exactly that, from the loaded artifact, without opening the code it cites.
 *
 * Unit tier: file reads. No child process, no git, no network.
 */
import { describe, expect, it } from "vitest";
import type { JsonObject, OperationEntry } from "./document.js";
import { loadDocument, operationsOf, requestSchemaOf } from "./document.js";

/** The sentence an operation with a hand-rolled body must carry, verbatim. */
export const NO_SCHEMA_PHRASE = "not schema-validated";

/** The legal values of one operation's `x-validation` declaration. */
const VALIDATION_KINDS = ["schema", "hand-rolled"];

/** The text of an operation's description, or `""` when it declares none. */
function descriptionOf(operation: JsonObject): string {
  const value = operation["description"];
  return typeof value === "string" ? value : "";
}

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

  it("states in the description when a body is not schema-validated", () => {
    const problems = bodyOperations().flatMap(({ entry, schema }) =>
      schema["x-validation"] !== "hand-rolled" || descriptionOf(entry.node).includes(NO_SCHEMA_PHRASE)
        ? []
        : [`${entry.pointer} has a hand-rolled body but its description omits ${JSON.stringify(NO_SCHEMA_PHRASE)}`],
    );
    expect(problems, problems.join("\n")).toEqual([]);
  });
});
