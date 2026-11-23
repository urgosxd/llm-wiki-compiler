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
 *   - the `IngestJob` schema            → {@link NO_LINT_PHRASE} (S8: the gap, said out loud
 *     instead of modelled as a field that does not exist);
 *   - the `classification-log/prune` operation → {@link DRY_RUN_PHRASE} and
 *     {@link CONFIRM_PHRASE} (S3: both transports);
 *   - any node that mentions `contradiction_cases` or `page_override` → `deprecated: true`
 *     plus a reason (S4).
 *
 * WHY THE JOB SCHEMAS ARE ALSO SEARCHED FOR A `lint` FIELD. S8 says the absence must be marked
 * as a gap RATHER THAN modelled. A sentence saying "no lint state" next to a `lint` property
 * would be the document contradicting itself, so the property is refused by name.
 *
 * Unit tier: file reads. No child process, no git, no network.
 */
import { describe, expect, it } from "vitest";
import type { JsonObject } from "./document.js";
import { loadDocument, operationsOf, schemasOf } from "./document.js";
import { failureOf } from "./report.js";
import { assertNoForbiddenJobProperties, descriptionOf, operationAt, schemaAnchored } from "./selectors.js";

/** S3: the sentence that says the blocking tier has no production producer. */
export const UNREACHABLE_409_PHRASE = "unreachable in production";

/** S8: the sentence that marks the missing lint state as a gap. */
export const NO_LINT_PHRASE = "carries no lint";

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

  it("marks the missing lint state as a gap in the job response", () => {
    const job = schemaAnchored("export interface IngestJob");
    expect(phraseIn(NO_LINT_PHRASE, [job]), `the IngestJob schema must state ${JSON.stringify(NO_LINT_PHRASE)}`).toBe(true);
  });

  it("states the prune dry-run default and the confirm gate", () => {
    const prune = operationAt("POST", "/stacks/{stackId}/classification-log/prune");
    expect(phraseIn(DRY_RUN_PHRASE, [prune])).toBe(true);
    expect(phraseIn(CONFIRM_PHRASE, [prune])).toBe(true);
  });
});

describe("the job schemas model no lint field the code does not have", () => {
  it("declares no lint property on any job schema", () => {
    assertNoForbiddenJobProperties(/lint/i, (pointer) => `${pointer} models a lint field the job response does not carry`);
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
