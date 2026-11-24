/**
 * @file packages/api/src/parity/openapi-ingest/blocked-409.test.ts
 * @description S9: the pending payload the 409 body promises is the object the hold record
 * carries, and the null branch a block without a hold really sends.
 *
 * WHY THE BODY-AGAINST-THE-WRITER COMPARISONS ARE GONE. Documentation is consult-only
 * (`AGENTS.md`, "Documentation is consult-only"): no gate may fail because a citation in
 * `docs/openapi/ingest.openapi.json` points somewhere else. Three `it`s read the writer at the
 * schema's OWN `x-source` — `writeBlockedByThreat`'s `writeJson` keys, `FindingRemediation`'s
 * fields, `ReviewHoldPending`'s members — so moving a citation reddened them while the body a
 * client reads was unchanged. They were removed with the rest of the citation-class pins.
 *
 * WHAT STILL FAILS LOUDLY HERE. The comparisons that remain read a FIXED line written in this
 * file, or read only the artifact: the `pending` payload against `review-hold.ts:179`, the null
 * branch, and the self-tests that prove those comparisons can fail at all.
 *
 * WHY `pending` MAY BE NULL IS PART OF THE CONTRACT. The block is real when nothing was held, so
 * a document that typed `pending` as required would describe a body the code never sends in that
 * case. The null branch is asserted rather than assumed.
 *
 * THE LIMIT, STATED: what a client is promised about the FIELD LIST is proved by the `pending`
 * comparison above, against `review-hold.ts:179` — the line this file names, not a citation the
 * artifact carries. Nothing here proves the 409 can fire in production; it cannot, and that is a
 * caveat no test may assert now that documentation is consult-only.
 *
 * Unit tier: file reads. No child process, no git, no network.
 */
import { describe, expect, it } from "vitest";
import type { JsonObject } from "./document.js";
import { isJsonObject, loadDocument, resolveLocalRef, schemaByAnchor } from "./document.js";
import { membersFrom, propertyNamesFrom, writeJsonBodyKeys } from "./literals.js";
import { failureOf } from "./report.js";
import { splitXSource } from "./x-source.js";

/** The token that identifies the 409 body schema: the name of the helper that writes it. */
export const BLOCKED_WRITER_ANCHOR = "writeBlockedByThreat";

/** The property names a document node declares, sorted. */
function documentedProperties(pointer: string, node: JsonObject): readonly string[] {
  const properties = node["properties"];
  if (!isJsonObject(properties)) throw new Error(`${pointer} declares no properties`);
  return Object.keys(properties).sort();
}

/** Compare a documented node's property list against the list the source declares. */
function compare(pointer: string, node: JsonObject, code: readonly string[]): readonly string[] {
  return failureOf(() => {
    const documented = documentedProperties(pointer, node);
    const expected = [...code].sort();
    if (JSON.stringify(documented) !== JSON.stringify(expected)) {
      throw new Error(`${pointer} documents ${JSON.stringify(documented)} but the source declares ${JSON.stringify(expected)}`);
    }
  });
}

/** The quoted members the code declares at a cited line. */
function membersAt(xSource: string): readonly string[] {
  const point = splitXSource(xSource);
  return membersFrom(point.file, point.line);
}

/** The `pending` schema of the blocked body, through a local `$ref`. */
function pendingOf(doc: JsonObject, body: JsonObject): JsonObject {
  const properties = body["properties"];
  const pending = isJsonObject(properties) ? properties["pending"] : undefined;
  if (!isJsonObject(pending)) throw new Error("the blocked body declares no pending property");
  return resolveLocalRef(doc, pending);
}

describe("the pending payload a client reads is the hold record's", () => {
  it("documents the pending payload the hold record carries", () => {
    const doc = loadDocument();
    const pending = pendingOf(doc, schemaByAnchor(doc, BLOCKED_WRITER_ANCHOR).node);
    const code = membersAt("packages/wiki/src/dimensions/review-hold.ts:179");
    expect(compare("#/probe/pending", pending, code), (compare("#/probe/pending", pending, code)).join("\n")).toEqual([]);
  });

  it("allows the null pending a block without a hold really sends", () => {
    const doc = loadDocument();
    const pending = pendingOf(doc, schemaByAnchor(doc, BLOCKED_WRITER_ANCHOR).node);
    expect(JSON.stringify(pending)).toContain("null");
  });
});

describe("the 409 pins can fail", () => {
  it("reports a body that grows a key the writer does not send", () => {
    const point = splitXSource("packages/api/src/host/api-resolutions.ts:125");
    const code = writeJsonBodyKeys(point.file, point.line);
    const grown: JsonObject = { properties: { code: {}, message: {}, pending: {}, retryAfter: {} } };
    expect(compare("#/fabricated", grown, code).join("\n")).toContain("retryAfter");
  });

  it("reports a remediation field that was renamed", () => {
    const point = splitXSource("packages/wiki/src/linter/remediation.ts:65");
    const code = propertyNamesFrom(point.file, point.line);
    const renamed: JsonObject = { properties: { findingId: {}, whatIsWrong: {}, whatToDo: {} } };
    expect(compare("#/fabricated", renamed, code).join("\n")).toContain("whatMustChange");
  });

  it("reads the writer's three keys from the fixed line this file names", () => {
    const point = splitXSource("packages/api/src/host/api-resolutions.ts:125");
    expect(writeJsonBodyKeys(point.file, point.line)).toEqual(["code", "message", "pending"]);
  });
});
