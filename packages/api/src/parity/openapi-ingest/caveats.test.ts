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
 *   - the `IngestJob` schema            → {@link LINT_ON_OBSERVATION_PHRASE} and
 *     {@link LINT_ABSENT_MEANS_NOT_RUN_PHRASE} (S1 of `job-lint-and-artifact-preview.md`, as
 *     widened by `wire-classify-threats.md`: the lint phase is carried WHENEVER a classifier
 *     observed the run, a pass and a refusal alike, and a reader tells "lint ran and found
 *     nothing" from "lint did not run" by KEY PRESENCE on `IngestJob.lint` — never by `blocked`
 *     and never by a zero count);
 *   - the `findingsByThreat` node       → {@link NOT_REPORTED_PHRASE} (S5: a threat level the
 *     verdict did not carry is ABSENT, and absence means NOT REPORTED rather than "none found",
 *     because a promised zero is a field that is empty in production);
 *   - the `classification-log/prune` operation → {@link DRY_RUN_PHRASE} and
 *     {@link CONFIRM_PHRASE} (S3: both transports);
 *   - any node that mentions `contradiction_cases` or `page_override` → `deprecated: true`
 *     plus a reason (S4).
 *
 * WHY THE `lint` PROPERTY WAS A PROHIBITION, THEN A REFUSAL-ONLY PIN, AND IS NOW A PASS-AND-REFUSAL
 * PIN. While the job carried no lint state, S8 said the absence must be marked as a gap RATHER THAN
 * modelled, and the property was refused by name. The job then CARRIED that state on a refusal
 * (`JobLintState`, filled by a verdict that refused the run) and the prohibition was inverted into
 * the refusal-only pins. Since the wiki ingest service supplies a classifier, a PASSING run carries
 * `verdict: "proceed"` too, so the pins now require the block on every observed run and the two
 * phrases above name the surviving distinction instead of the retired one: absent means lint did
 * not run. What has never changed is the prohibition on modelling an artifact: `pages`, `preview`,
 * `diff` and `artifact` stay refused on every job schema, because the preview is a ROUTE and not a
 * job field.
 *
 * WHY THE THREAT COUNTS GET THEIR OWN PINS. The first version of that field modelled every level as
 * required and documented MEDIUM and LOW as "Always 0", which is guaranteed-empty contract surface:
 * a client renders it as "no medium finding exists" and is wrong whenever the classifier returned
 * one. A level the verdict did not carry is ABSENT, so the pins below refuse a required level, a
 * level documented at zero, and a level the `Threat` union does not declare — the last one read from
 * the union rather than copied here.
 *
 * Unit tier: file reads. No child process, no git, no network.
 */
import { describe, expect, it } from "vitest";
import type { JsonObject } from "./document.js";
import { isJsonObject, loadDocument, operationsOf, schemasOf } from "./document.js";
import { membersFrom, propertyNamesFrom } from "./literals.js";
import { failureOf } from "./report.js";
import { assertNoForbiddenJobProperties, descriptionOf, operationAt, schemaAnchored } from "./selectors.js";
import { sourceLines } from "./source-text.js";
import { assertXSourceHolds, splitXSource, xSourceString } from "./x-source.js";

/** S3: the sentence that says the blocking tier has no production producer. */
export const UNREACHABLE_409_PHRASE = "unreachable in production";

/** S1: the sentence that says the lint phase is carried whenever a classifier observed the run. */
export const LINT_ON_OBSERVATION_PHRASE = "carried whenever a classifier observed the run";

/** S1: the sentence that says an ABSENT record means lint did not run, and why that is the distinction. */
export const LINT_ABSENT_MEANS_NOT_RUN_PHRASE = "means lint did not run";

/** S5: the sentence that says an ABSENT threat level means NOT REPORTED, never "none found". */
export const NOT_REPORTED_PHRASE = "an absent level means not reported";

/** The file that declares the threat vocabulary, and the union that names every level. */
const THREAT_SOURCE = "packages/foundation/src/lint-threat.ts";

/** The opening of the union whose members are the levels a count may be keyed by. */
const THREAT_UNION = "export type Threat =";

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

  it("states when the lint phase is carried, and that an absent key means lint did not run", () => {
    const job = schemaAnchored("export interface IngestJob");
    expect(phraseIn(LINT_ON_OBSERVATION_PHRASE, [job]), `the IngestJob schema must state ${JSON.stringify(LINT_ON_OBSERVATION_PHRASE)}`).toBe(true);
    expect(phraseIn(LINT_ABSENT_MEANS_NOT_RUN_PHRASE, [job]), `the IngestJob schema must state ${JSON.stringify(LINT_ABSENT_MEANS_NOT_RUN_PHRASE)}`).toBe(true);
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

  it("documents the verdict a passing run carries, and the ones a refusal can", () => {
    const lint = schemaAnchored("export interface JobLintState");
    const verdict = propertyNodeOf(lint, "verdict");
    const members = verdict?.["enum"];
    expect(Array.isArray(members), "the lint verdict must document its enum").toBe(true);
    // `proceed` is what a PASSING run carries, so a client can tell "lint ran and found nothing"
    // from an absent record. It was the one member this enum used to forbid, when the block was
    // written only on a refusal; the code widened `JobLintState.verdict` to the whole
    // `LintDecision` union and this pin moves with it rather than being dropped.
    expect(members, "a passing run carries `proceed`, so the enum must document it").toContain("proceed");
    // The refusal member is still documented: a client branching on the vocabulary needs both.
    expect(members, "a refusing run carries `review`").toContain("review");
  });

  it("models no field for pages, a preview, a diff or an artifact on any job schema", () => {
    assertNoForbiddenJobProperties(/^(pages|preview|diff|artifact)$/i, (pointer) => `${pointer} models an artifact field the job response does not carry`);
  });
});

/** The threat levels the CODE declares, read from the union rather than copied here. */
function threatMembers(): readonly string[] {
  const opened = sourceLines(THREAT_SOURCE).findIndex((text) => text.startsWith(THREAT_UNION));
  if (opened === -1) throw new Error(`${THREAT_SOURCE} declares no ${JSON.stringify(THREAT_UNION)} union`);
  return [...membersFrom(THREAT_SOURCE, opened + 1)].sort();
}

/** The documented `findingsByThreat` node, failing by name when the document lost it. */
function threatCountsNode(): JsonObject {
  const counts = propertyNodeOf(schemaAnchored("export interface JobLintState"), "findingsByThreat");
  if (counts === undefined) throw new Error("JobLintState must declare findingsByThreat");
  return counts;
}

describe("the threat counts document only the levels the verdict carries (S5)", () => {
  it("requires no threat level, because an unobserved level is absent rather than zero", () => {
    const required = threatCountsNode()["required"];
    // A required level is a promise that the count exists on every refusal, and the level a
    // verdict did not carry cannot: emitting `0` for it is the rendering this pin forbids.
    expect(Array.isArray(required) ? required : [], "a required level promises a count the verdict does not carry").toEqual([]);
  });

  it("says in the node's own words that an absent level is not reported", () => {
    expect(descriptionOf(threatCountsNode()), `findingsByThreat must state ${JSON.stringify(NOT_REPORTED_PHRASE)}`).toContain(NOT_REPORTED_PHRASE);
  });

  it("documents the code's threat levels, each sourced, none promised at zero", () => {
    const counts = threatCountsNode();
    // The documented keys are the union's members, read from the source: a fourth level added to
    // `Threat` fails here until the document carries it, and a level the union does not declare
    // fails here as invented.
    expect([...documentedProperties(counts)].sort()).toEqual([...threatMembers()]);
    const problems = documentedProperties(counts).flatMap((name) => {
      const pointer = `#/components/schemas/JobLintState/properties/findingsByThreat/properties/${name}`;
      const node = propertyNodeOf(counts, name);
      if (node === undefined) return [`${pointer} declares no schema`];
      const issues = [...failureOf(() => assertXSourceHolds(pointer, node))];
      // "Always 0" is the sentence that made MEDIUM and LOW guaranteed-empty fields in a consumed
      // contract: a client renders it as "no finding of this class", which is not what it means.
      if (/always 0\b/i.test(descriptionOf(node))) issues.push(`${pointer} is documented as a count that is always 0`);
      return issues;
    });
    expect(problems, problems.join("\n")).toEqual([]);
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
