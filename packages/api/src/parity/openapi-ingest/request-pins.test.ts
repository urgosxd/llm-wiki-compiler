/**
 * @file packages/api/src/parity/openapi-ingest/request-pins.test.ts
 * @description S1's request half and L5(a): every documented request field, and every
 * documented enum bound, is pinned to the line that GUARDS it — and no operation claims a
 * schema validation the code does not perform.
 *
 * WHY "HAND-ROLLED" IS A DECLARATION AND NOT A SYNONYM FOR "UNTESTED". The host `/api` surface
 * carries no Zod at all (`grep -rn "zod" packages/api/src` is empty): the ingest body is a cast,
 * and each field is checked by an `if` in `api.ts` or `api-resolutions.ts`. So a document that
 * said "schema" here would be describing a validator that does not exist, and one that said
 * nothing would be implying one. `x-validation` forces the choice into the document, and this
 * file makes the two values mean something falsifiable:
 *
 *   - `"schema"` requires a real validator construct on the cited line (`z.`), so the claim is
 *     only legal where Zod actually is;
 *   - `"hand-rolled"` requires the operation's description to carry the literal sentence that
 *     says the body is not schema-validated, so the absence is stated where a client reads it.
 *
 * WHY ENUM MEMBERS ARE COMPARED TO QUOTED LITERALS. An enum is the one bound a document can
 * overstate without touching a line number: adding `"yes"` to a two-value list cites the same
 * source and promises a value the code rejects with 422/400. Every member must therefore still
 * appear, in quotes, on the line the property cites.
 *
 * NOT PINNED HERE, SAID RATHER THAN IMPLIED: a numeric bound whose source is arithmetic
 * (`MAX_BODY_BYTES = 1024 * 64`) is pinned by its named guard token, not by re-deriving the
 * product. Re-deriving it would be this suite computing a number the code already computed.
 *
 * Unit tier: file reads. No child process, no git, no network.
 */
import { describe, expect, it } from "vitest";
import type { JsonObject, OperationEntry } from "./document.js";
import { isJsonObject, loadDocument, operationsOf, requestSchemaOf } from "./document.js";
import { quotedOnLine } from "./literals.js";
import { failureOf } from "./report.js";
import { lineAt } from "./source-text.js";
import { assertXSourceHolds, splitXSource, xSourceString } from "./x-source.js";

/** The sentence an operation with a hand-rolled body must carry, verbatim. */
export const NO_SCHEMA_PHRASE = "not schema-validated";

/** A line that really declares the two `confirm` spellings, used by the mechanism cases. */
const CONFIRM_SOURCE = "packages/llmwiki-kg/ts/src/routes/classification-log/router.ts:106";

/** The legal values of one operation's `x-validation` declaration. */
const VALIDATION_KINDS = ["schema", "hand-rolled"];

/** The text of an operation's description, or `""` when it declares none. */
function descriptionOf(operation: JsonObject): string {
  const value = operation["description"];
  return typeof value === "string" ? value : "";
}

/** The required property names a request schema declares. */
function requiredOf(schema: JsonObject): readonly string[] {
  const value = schema["required"];
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

/** One property node of a request schema, by name. */
function propertyNode(schema: JsonObject, name: string): JsonObject | undefined {
  const properties = schema["properties"];
  if (!isJsonObject(properties)) return undefined;
  const node = properties[name];
  return isJsonObject(node) ? node : undefined;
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

  it("backs a claimed schema validator with a validator on the cited line", () => {
    const problems = bodyOperations().flatMap(({ entry, schema }) =>
      schema["x-validation"] !== "schema"
        ? []
        : failureOf(() => {
            const point = splitXSource(xSourceString(entry.pointer, schema));
            const text = lineAt(point.file, point.line) ?? "";
            if (!text.includes("z.")) throw new Error(`${entry.pointer} claims a schema validator but ${point.file}:${point.line} carries none`);
          }),
    );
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

/** The guard shapes that make a documented field REQUIRED rather than optional. */
const REQUIRED_GUARDS = /(===\s*"")|(!==\s*"string")|(===\s*undefined)/;

/**
 * The fields the CODE refuses to do without, derived from the guards the document cites.
 *
 * WHY THIS EXISTS. Without it, `required` was a free-form list: the pins read it and checked
 * that every name it contained had a schema, so DELETING a name from it passed. Measured, not
 * supposed — removing `source` from `IngestRequest.required` left every pin green. The list is
 * therefore derived: a property whose own cited line rejects its absence or its blankness is
 * required by construction, and anything else is optional.
 *
 * @param pointer - The schema's pointer, for the failure message.
 * @param schema - The request schema to derive from.
 * @returns The required property names, sorted.
 */
function requiredFromCode(pointer: string, schema: JsonObject): readonly string[] {
  const properties = schema["properties"];
  if (!isJsonObject(properties)) return [];
  return Object.keys(properties)
    .filter((name) => {
      const node = properties[name];
      if (!isJsonObject(node)) return false;
      const point = splitXSource(xSourceString(`${pointer}/properties/${name}`, node));
      return REQUIRED_GUARDS.test(lineAt(point.file, point.line) ?? "");
    })
    .sort();
}

describe("every documented request field is pinned to its guard", () => {
  it("resolves the x-source of every REQUIRED request field", () => {
    const problems = bodyOperations().flatMap(({ entry, schema }) =>
      requiredOf(schema).flatMap((name) => {
        const node = propertyNode(schema, name);
        const pointer = `${entry.pointer}/properties/${name}`;
        if (node === undefined) return [`${pointer} is required but declares no schema`];
        return failureOf(() => assertXSourceHolds(pointer, node));
      }),
    );
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("documents as required exactly the fields the code refuses to do without", () => {
    const problems = bodyOperations().flatMap(({ entry, schema }) =>
      failureOf(() => {
        const documented = [...requiredOf(schema)].sort();
        const code = requiredFromCode(entry.pointer, schema);
        if (JSON.stringify(documented) !== JSON.stringify(code)) {
          throw new Error(`${entry.pointer} marks ${JSON.stringify(documented)} required but the cited guards make ${JSON.stringify(code)} required`);
        }
      }),
    );
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("keeps every documented enum member a quoted literal on its cited line", () => {
    const problems = bodyOperations().flatMap(({ entry, schema }) => enumProblems(entry, schema));
    expect(problems, problems.join("\n")).toEqual([]);
  });
});

/**
 * Every enum member of a request body that its own cited line does not quote.
 *
 * @param entry - The operation the body belongs to.
 * @param schema - The request schema.
 * @returns One message per offender.
 */
function enumProblems(entry: OperationEntry, schema: JsonObject): readonly string[] {
  const properties = schema["properties"];
  if (!isJsonObject(properties)) return [];
  return Object.keys(properties).flatMap((name) => {
    const node = properties[name];
    if (!isJsonObject(node)) return [];
    const members = node["enum"];
    if (!Array.isArray(members)) return [];
    return failureOf(() => {
      const point = splitXSource(xSourceString(`${entry.pointer}/properties/${name}`, node));
      const quoted = quotedOnLine(lineAt(point.file, point.line) ?? "");
      const missing = members.filter((member) => typeof member !== "string" || !quoted.includes(member));
      if (missing.length > 0) throw new Error(`${entry.pointer}/properties/${name}: ${point.file}:${point.line} does not quote ${JSON.stringify(missing)}`);
    });
  });
}

describe("the request pins can fail", () => {
  it("rejects an enum member the cited line does not quote", () => {
    const fabricated: JsonObject = { "x-source": CONFIRM_SOURCE, "x-source-anchor": "CONFIRM_VALUES", enum: ["true", "false", "yes"] };
    const problems = enumProblems({ pointer: "#/probe", method: "POST", template: "/probe", node: {} }, { properties: { confirm: fabricated } });
    expect(problems.join("\n")).toContain("yes");
  });

  it("reports a required list that dropped a field the guard refuses to do without", () => {
    const schema = { properties: { source: { "x-source": "packages/api/src/host/api.ts:299", "x-source-anchor": "typeof source" } }, required: [] };
    const code = requiredFromCode("#/fabricated", schema);
    expect(code).toEqual(["source"]);
    expect(JSON.stringify([])).not.toBe(JSON.stringify(code));
  });

  it("accepts the two members the cited line really quotes", () => {
    const honest: JsonObject = { "x-source": CONFIRM_SOURCE, "x-source-anchor": "CONFIRM_VALUES", enum: ["true", "false"] };
    const problems = enumProblems({ pointer: "#/probe", method: "POST", template: "/probe", node: {} }, { properties: { confirm: honest } });
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("reports a required field whose node carries no x-source", () => {
    const problems = failureOf(() => {
      const node: JsonObject = { type: "string" };
      assertXSourceHolds("#/probe/properties/source", node);
    });
    expect(problems.join("\n")).toContain("invented field");
  });
});
