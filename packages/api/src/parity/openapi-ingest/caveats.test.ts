/**
 * @file packages/api/src/parity/openapi-ingest/caveats.test.ts
 * @description S3, S4 and S8: the honest caveats live in the document as `description` text
 * and cannot be deleted without reddening this file.
 *
 * WHY THE CAVEATS ARE PINNED AS STRINGS. A caveat is the one part of a contract nobody is
 * forced to keep: it is prose, it describes what a client must NOT expect, and the next
 * person polishing the document deletes it as noise. Every caveat here therefore has a
 * distinctive phrase and a named place it must appear, so removing the sentence fails the
 * same way removing a field does.
 *
 * WHERE EACH PHRASE MUST LIVE — the contract this file imposes on T3:
 *   - `POST /api/ingest` description    → {@link UNREACHABLE_409_PHRASE} (S3: the HIGH tier has
 *     no production producer, so the 409 is answered by nobody today);
 *   - the `IngestJob` schema            → {@link LINT_ON_REFUSAL_PHRASE} and
 *     {@link LINT_NO_PROCEED_PHRASE} (S1 of `job-lint-and-artifact-preview.md`: the lint phase is
 *     carried ONLY on a refusal, and a pass is not carried at all);
 *   - the `classification-log/prune` operation → {@link DRY_RUN_PHRASE} and
 *     {@link CONFIRM_PHRASE} (S3: both transports);
 *   - any node that mentions `contradiction_cases` or `page_override` → `deprecated: true`
 *     plus a reason (S4).
 *
 * WHY THE `lint` PROPERTY WAS A PROHIBITION AND IS NOW A PIN. While the job carried no lint state,
 * S8 said the absence must be marked as a gap RATHER THAN modelled, and the property was refused by
 * name. The job now CARRIES that state (`JobLintState`, filled only by a verdict that refused the
 * run), so the prohibition is inverted: the property must be present, referenced, typed as the code
 * declares it, and sourced. What does NOT change is the prohibition on modelling an artifact: `pages`,
 * `preview`, `diff` and `artifact` stay refused on every job schema, because the preview is a ROUTE
 * and not a job field.
 *
 * Unit tier: file reads. No child process, no git, no network.
 */
import { describe, expect, it } from "vitest";
import type { JsonObject } from "./document.js";
import { isJsonObject, loadDocument, operationsOf, schemasOf } from "./document.js";
import { propertyNamesFrom } from "./literals.js";
import { failureOf } from "./report.js";
import { assertNoForbiddenJobProperties, descriptionOf, operationAt, schemaAnchored } from "./selectors.js";
import { assertXSourceHolds, splitXSource, xSourceString } from "./x-source.js";

/** S3: the sentence that says the blocking tier has no production producer. */
export const UNREACHABLE_409_PHRASE = "unreachable in production";

/** S1: the sentence that says the lint phase is carried ONLY when a verdict refused the run. */
export const LINT_ON_REFUSAL_PHRASE = "carried only when a verdict refused";

/** S1: the sentence that says a passing verdict is NOT carried, and why that is a measurement. */
export const LINT_NO_PROCEED_PHRASE = "proceed verdict is not carried";

/** S3: the prune default on both transports. */
export const DRY_RUN_PHRASE = "dry-run by default";

/** S3: the flag destruction requires. */
export const CONFIRM_PHRASE = "confirm";

/** S4: the operations that have no implementation and must be marked if they appear at all. */
export const UNIMPLEMENTED_TOKENS = ["contradiction_cases", "page_override"];

/** One message per way a node can mention an unimplemented operation without marking it. */
function deprecationProblems(pointer: string, node: JsonObject): readonly string[] {
  return failureOf(() => {
    const mentioned = UNIMPLEMENTED_TOKENS.filter((token) => JSON.stringify(node).includes(token));
    if (mentioned.length === 0) return;
    if (node["deprecated"] !== true) throw new Error(`${pointer} mentions ${mentioned.join(", ")} but is not deprecated: true`);
    if (!/no implementation|no store|unwritten/i.test(descriptionOf(node))) {
      throw new Error(`${pointer} is deprecated with no reason naming why`);
    }
  });
}

/** True when the phrase appears in the description of any of the given nodes. */
function phraseIn(phrase: string, nodes: readonly JsonObject[]): boolean {
  return nodes.some((node) => descriptionOf(node).toLowerCase().includes(phrase.toLowerCase()));
}

describe("the caveats a client must not have to guess at", () => {
  it("says the 409 is unreachable in production on POST /api/ingest", () => {
    const operation = operationAt("POST", "/api/ingest");
    expect(phraseIn(UNREACHABLE_409_PHRASE, [operation]), `POST /api/ingest must state ${JSON.stringify(UNREACHABLE_409_PHRASE)}`).toBe(true);
  });

  it("states when the lint phase is carried, and that a pass is not", () => {
    const job = schemaAnchored("export interface IngestJob");
    expect(phraseIn(LINT_ON_REFUSAL_PHRASE, [job]), `the IngestJob schema must state ${JSON.stringify(LINT_ON_REFUSAL_PHRASE)}`).toBe(true);
    expect(phraseIn(LINT_NO_PROCEED_PHRASE, [job]), `the IngestJob schema must state ${JSON.stringify(LINT_NO_PROCEED_PHRASE)}`).toBe(true);
  });

  it("states the prune dry-run default and the confirm gate", () => {
    const prune = operationAt("POST", "/stacks/{stackId}/classification-log/prune");
    expect(phraseIn(DRY_RUN_PHRASE, [prune])).toBe(true);
    expect(phraseIn(CONFIRM_PHRASE, [prune])).toBe(true);
  });
});

/** The property node of a schema, by name, or `undefined` when it declares none. */
function propertyNodeOf(schema: JsonObject, name: string): JsonObject | undefined {
  const properties = schema["properties"];
  if (!isJsonObject(properties)) return undefined;
  const node = properties[name];
  return isJsonObject(node) ? node : undefined;
}

/** The property names a schema documents, in document order. */
function documentedProperties(schema: JsonObject): readonly string[] {
  const properties = schema["properties"];
  return isJsonObject(properties) ? Object.keys(properties) : [];
}

describe("the job schema carries the lint phase the code now has", () => {
  it("declares the lint property on IngestJob, referenced and sourced", () => {
    const job = schemaAnchored("export interface IngestJob");
    const lint = propertyNodeOf(job, "lint");
    expect(lint, "the IngestJob schema must declare the lint property S1 added").toBeDefined();
    if (lint === undefined) return;
    // Typed AS DOCUMENTED: a reference into the schema that describes the lint state.
    expect(lint["$ref"]).toBe("#/components/schemas/JobLintState");
    // And SOURCED, so the pin that refuses an invented field still bites on this one.
    assertXSourceHolds("#/components/schemas/IngestJob/properties/lint", lint);
  });

  it("documents exactly the lint fields the code declares, each one sourced", () => {
    const doc = loadDocument();
    const lint = schemaAnchored("export interface JobLintState");
    const point = splitXSource(xSourceString("#/components/schemas/JobLintState", lint));
    // Compared against the interface the document CITES, never against a list written here: a
    // document that grows a fifth field, or loses one, fails until the code agrees.
    expect([...documentedProperties(lint)].sort()).toEqual([...propertyNamesFrom(point.file, point.line)].sort());
    // Every documented field is required, because the code declares none of them optional once the
    // object exists at all — and every field node must resolve to the line it claims.
    expect([...(lint["required"] as readonly string[])].sort()).toEqual([...documentedProperties(lint)].sort());
    const problems = documentedProperties(lint).flatMap((name) => {
      const node = propertyNodeOf(lint, name);
      if (node === undefined) return [`#/components/schemas/JobLintState/properties/${name} declares no schema`];
      return failureOf(() => assertXSourceHolds(`#/components/schemas/JobLintState/properties/${name}`, node));
    });
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("documents no verdict a passing run could be rendered from", () => {
    const lint = schemaAnchored("export interface JobLintState");
    const verdict = propertyNodeOf(lint, "verdict");
    const members = verdict?.["enum"];
    expect(Array.isArray(members), "the lint verdict must document its enum").toBe(true);
    // `proceed` is the one member the job NEVER carries: the field exists only on a refusal.
    expect(members).not.toContain("proceed");
  });

  it("models no field for pages, a preview, a diff or an artifact on any job schema", () => {
    assertNoForbiddenJobProperties(/^(pages|preview|diff|artifact)$/i, (pointer) => `${pointer} models an artifact field the job response does not carry`);
  });
});

describe("an operation that cannot fire is marked, not modelled", () => {
  it("marks any unimplemented operation deprecated with a reason", () => {
    const nodes: readonly { readonly pointer: string; readonly node: JsonObject }[] = [
      ...operationsOf(loadDocument()).map((entry) => ({ pointer: entry.pointer, node: entry.node })),
      ...schemasOf(loadDocument()).map((entry) => ({ pointer: entry.pointer, node: entry.node })),
    ];
    expect(nodes.flatMap(({ pointer, node }) => deprecationProblems(pointer, node))).toEqual([]);
  });

  it("reports a node that mentions one without deprecating it", () => {
    const fabricated: JsonObject = { description: "the page_override store is coming" };
    expect(deprecationProblems("#/fabricated", fabricated).join("\n")).toContain("not deprecated");
  });

  it("accepts the same node once it is deprecated with a reason", () => {
    const marked: JsonObject = { description: "page_override: no implementation exists", deprecated: true };
    expect(deprecationProblems("#/fabricated", marked)).toEqual([]);
  });
});
