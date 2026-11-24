/**
 * @file packages/api/src/parity/openapi-ingest/blocked-409.test.ts
 * @description S9: the 409 blocked-ingest body the document promises is exactly the object
 * the code writes, and the pending id and per-finding remediation a client is told to read
 * are the fields the record actually carries.
 *
 * WHY THE BODY IS COMPARED TO THE WRITER AND NOT TO THE PROSE. The refusal is assembled in one
 * place (`writeBlockedByThreat`), from one error class, and the fields a client needs are nested
 * two levels down: `pending.token` is the id it must send back, `pending.remediation[]` is what
 * it must show. Each of those levels is a separate declaration in a separate file, so each gets
 * its own comparison against the line the document cites — a body that agreed at the top level
 * while renaming `remediation` would be a client that renders nothing where the reason should be.
 *
 * WHY `pending` MAY BE NULL IS PART OF THE CONTRACT. The block is real when nothing was held, so
 * a document that typed `pending` as required would describe a body the code never sends in that
 * case. The null branch is asserted rather than assumed.
 *
 * THE LIMIT, STATED: this file proves the SHAPE the writer produces. It does not prove the 409
 * can fire in production — it cannot, and that caveat is pinned in `caveats.test.ts`.
 *
 * Unit tier: file reads. No child process, no git, no network.
 */
import { describe, expect, it } from "vitest";
import type { JsonObject } from "./document.js";
import { isJsonObject, loadDocument, resolveLocalRef, schemaByAnchor } from "./document.js";
import { membersFrom, propertyNamesFrom, writeJsonBodyKeys } from "./literals.js";
import { failureOf } from "./report.js";
import { splitXSource, xSourceString } from "./x-source.js";

/** The token that identifies the 409 body schema: the name of the helper that writes it. */
export const BLOCKED_WRITER_ANCHOR = "writeBlockedByThreat";

/** The anchor of the type that describes the nested `pending` payload. */
const PENDING_TYPE_ANCHOR = "export type ReviewHoldPending";

/** The anchor of the per-finding remediation interface. */
const REMEDIATION_TYPE_ANCHOR = "export interface FindingRemediation";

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

/** The keys the writer helper really sends, read at the schema's own `x-source`. */
function writerKeysOf(pointer: string, node: JsonObject): readonly string[] {
  const point = splitXSource(xSourceString(pointer, node));
  return writeJsonBodyKeys(point.file, point.line);
}

/** The quoted members the code declares at a cited line. */
function membersAt(xSource: string): readonly string[] {
  const point = splitXSource(xSource);
  return membersFrom(point.file, point.line);
}

/** The property names the code declares at a node's own `x-source`. */
function codeProperties(pointer: string, node: JsonObject): readonly string[] {
  const point = splitXSource(xSourceString(pointer, node));
  return propertyNamesFrom(point.file, point.line);
}

/** The `pending` schema of the blocked body, through a local `$ref`. */
function pendingOf(doc: JsonObject, body: JsonObject): JsonObject {
  const properties = body["properties"];
  const pending = isJsonObject(properties) ? properties["pending"] : undefined;
  if (!isJsonObject(pending)) throw new Error("the blocked body declares no pending property");
  return resolveLocalRef(doc, pending);
}

describe("the 409 blocked body is the body the writer produces", () => {
  it("documents exactly the keys writeBlockedByThreat passes to writeJson", () => {
    const schema = schemaByAnchor(loadDocument(), BLOCKED_WRITER_ANCHOR);
    expect(compare(schema.pointer, schema.node, writerKeysOf(schema.pointer, schema.node)), (compare(schema.pointer, schema.node, writerKeysOf(schema.pointer, schema.node))).join("\n")).toEqual([]);
  });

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

describe("the remediation a client renders is the shape the source produces", () => {
  it("documents the three fields of FindingRemediation and no others", () => {
    const schema = schemaByAnchor(loadDocument(), REMEDIATION_TYPE_ANCHOR);
    expect(compare(schema.pointer, schema.node, codeProperties(schema.pointer, schema.node)), (compare(schema.pointer, schema.node, codeProperties(schema.pointer, schema.node))).join("\n")).toEqual([]);
  });

  it("documents the pending type's own members", () => {
    const schema = schemaByAnchor(loadDocument(), PENDING_TYPE_ANCHOR);
    expect(compare(schema.pointer, schema.node, membersAt(xSourceString(schema.pointer, schema.node))), (compare(schema.pointer, schema.node, membersAt(xSourceString(schema.pointer, schema.node)))).join("\n")).toEqual([]);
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

  it("reads the writer's three keys from the source it cites", () => {
    const point = splitXSource("packages/api/src/host/api-resolutions.ts:125");
    expect(writeJsonBodyKeys(point.file, point.line)).toEqual(["code", "message", "pending"]);
  });
});
