/**
 * @file packages/api/src/parity/openapi-ingest/preview-pins.test.ts
 * @description S2, S3 and S5 of `odd/tasks/job-lint-and-artifact-preview.md`: the document must
 * carry the read-only preview, the fields it really answers with, and the one thing it CANNOT
 * carry.
 *
 * WHY THE FIELD LIST IS ASSERTED AS LITERAL ARTIFACT CONTENT. Documentation is consult-only
 * (`AGENTS.md`, "Documentation is consult-only"): no gate may fail because a citation in the
 * artifact moved. A documented field is still a promise to a client, so the promise is pinned
 * against the artifact itself — the held write is exactly `slug` and `writeStatus`, and the
 * surface a preview may never model is refused by name. What is deliberately NOT pinned here is
 * member parity with the interface the document cites: a citation that drifted would redden
 * that comparison while telling nobody anything about the promise a client reads.
 *
 * WHY THE ABSENT FIELD GETS A PIN OF ITS OWN. `StoredWikiWrite` carries `input`, the caller's own
 * source document. A preview that echoed it would turn a pending record into a read path for a
 * document (the record read is capped at 16MB, `pending-store.ts:92`) that the listing already
 * refuses to ship. Absence is the requirement, so a `input` property fails by name.
 *
 * WHY THE COMPILED PAGES ARE DECLARED AND NOT MODELLED (S5). The record holds no compiled pages:
 * `services/resolution/types.ts:25-28` states the pages do not exist yet, because they are
 * produced BY the commit. Modelling a `pages` field would model a field that is empty in every
 * production answer, so the document must SAY the gap and must carry no field for it.
 *
 * Unit tier: file reads. No child process, no git, no network.
 */
import { describe, expect, it } from "vitest";
import type { JsonObject } from "./document.js";
import { isJsonObject, loadDocument, resolveLocalRef, schemaByAnchor } from "./document.js";
import { failureOf } from "./report.js";
import { descriptionOf, operationAt } from "./selectors.js";

/** The operation this file is about. */
export const PREVIEW_OPERATION = "POST /api/ingest/resolutions/{token}/preview";

/** The interface the preview body is answered from. */
export const PREVIEW_SCHEMA_ANCHOR = "interface PendingResolutionPreview";

/** The interface the held write is answered from, without the caller's own document. */
export const HELD_WRITE_SCHEMA_ANCHOR = "interface HeldWikiWritePreview";

/** S5: the sentence that declares the compiled pages as untransportable before the decision. */
export const PAGES_GAP_PHRASE = "the compiled pages do not exist yet";

/** S3, S5: the sentence that says why the caller's own document is not echoed. */
export const NOT_ECHOED_PHRASE = "the caller's own source document";

/** S8: the reason the preview cannot fire in production, in the document's own words. */
export const PREVIEW_UNREACHABLE_REASON = "classifyThreats";

/** Properties a preview may never declare: a document, a path, a handle, or the pages. */
const FORBIDDEN_PREVIEW_PROPERTIES = /^(input|document|body|pages|diff|handle|path|artifactPath)$/i;

/** The preview operation, as a node. */
function previewOperation(): JsonObject {
  return operationAt("POST", "/api/ingest/resolutions/{token}/preview");
}

/** The documented properties of one schema node, by name. */
function documentedProperties(node: JsonObject): readonly string[] {
  const properties = node["properties"];
  return isJsonObject(properties) ? Object.keys(properties) : [];
}

/** Every way a documented field list disagrees with the code it cites. */
function compare(pointer: string, node: JsonObject, code: readonly string[]): readonly string[] {
  const documented = documentedProperties(node);
  return [
    ...code.filter((name) => !documented.includes(name)).map((name) => `${pointer} omits ${name}, which the code declares`),
    ...documented.filter((name) => !code.includes(name)).map((name) => `${pointer} documents ${name}, which the code does not declare`),
  ];
}

/** The `artifact` property of the preview schema, resolved through its local `$ref`. */
function heldWriteNode(doc: JsonObject): { readonly pointer: string; readonly node: JsonObject } {
  const schema = schemaByAnchor(doc, PREVIEW_SCHEMA_ANCHOR);
  const properties = schema.node["properties"];
  const artifact = isJsonObject(properties) ? properties["artifact"] : undefined;
  if (!isJsonObject(artifact)) throw new Error(`${schema.pointer} declares no artifact property`);
  return { pointer: `${schema.pointer}/properties/artifact`, node: resolveLocalRef(doc, artifact) };
}

describe("the preview is documented as the read-only route the dispatcher serves", () => {
  it("declares the POST on one token, keyed by the pending token, with no request body", () => {
    const problems = failureOf(() => {
      const operation = previewOperation();
      if (operation["requestBody"] !== undefined) {
        throw new Error(`${PREVIEW_OPERATION} declares a request body, but the preview answers from the record alone`);
      }
    });
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("documents the token parameter as required, with the store's own grammar", () => {
    const problems = failureOf(() => {
      const operation = previewOperation();
      const parameters = operation["parameters"];
      const token = Array.isArray(parameters) ? parameters[0] : undefined;
      if (!isJsonObject(token)) throw new Error(`${PREVIEW_OPERATION} documents no token parameter`);
      if (token["required"] !== true) throw new Error(`${PREVIEW_OPERATION} does not mark the token required`);
      const schema = token["schema"];
      const pattern = isJsonObject(schema) ? schema["pattern"] : undefined;
      if (pattern !== "^[A-Za-z0-9_-]+$") throw new Error(`${PREVIEW_OPERATION} documents pattern ${JSON.stringify(pattern)}`);
    });
    expect(problems, problems.join("\n")).toEqual([]);
  });
});

describe("the preview documents the fields it answers with (S3)", () => {
  it("documents the held write as slug and writeStatus, without the caller's own source document", () => {
    const doc = loadDocument();
    const held = heldWriteNode(doc);
    expect([...documentedProperties(held.node)].sort()).toEqual(["slug", "writeStatus"]);
    expect(descriptionOf(held.node)).toContain(NOT_ECHOED_PHRASE);
  });

  it("declares no field for the document, a path, a handle, the pages or a diff", () => {
    const doc = loadDocument();
    const nodes = [schemaByAnchor(doc, PREVIEW_SCHEMA_ANCHOR).node, heldWriteNode(doc).node];
    const offenders = nodes.flatMap((node) => documentedProperties(node).filter((name) => FORBIDDEN_PREVIEW_PROPERTIES.test(name)));
    expect(offenders, `the preview models ${JSON.stringify(offenders)}, which the record cannot transport`).toEqual([]);
  });
});

describe("the document declares what cannot be transported (S5)", () => {
  it("says the compiled pages do not exist before the decision", () => {
    const doc = loadDocument();
    const said = [previewOperation(), schemaByAnchor(doc, PREVIEW_SCHEMA_ANCHOR).node]
      .map((node) => descriptionOf(node))
      .join("\n");
    expect(said, `the preview must state ${JSON.stringify(PAGES_GAP_PHRASE)}`).toContain(PAGES_GAP_PHRASE);
  });

  it("marks the preview unreachable today, naming the classifier no production caller supplies", () => {
    const operation = previewOperation();
    expect(operation["x-reachable-today"]).toBe(false);
    expect(descriptionOf(operation), `the preview must name ${PREVIEW_UNREACHABLE_REASON}`).toContain(
      PREVIEW_UNREACHABLE_REASON,
    );
  });
});

describe("the preview pins can fail", () => {
  it("reports a body that grows a field the code does not answer with", () => {
    const fabricated: JsonObject = { properties: { token: {}, stackId: {}, artifactPath: {} } };
    const grown = compare("#/fabricated", fabricated, ["token", "stackId"]);
    expect(grown.join("\n")).toContain("artifactPath");
  });

  it("reports a body that drops a field the code answers with", () => {
    const fabricated: JsonObject = { properties: { token: {} } };
    expect(compare("#/fabricated", fabricated, ["token", "evidenceFingerprints"]).join("\n")).toContain(
      "evidenceFingerprints",
    );
  });

  it("reports an echoed source document by name", () => {
    const nodes: JsonObject[] = [{ properties: { slug: {}, input: {} } }];
    const offenders = nodes.flatMap((node) => documentedProperties(node).filter((name) => FORBIDDEN_PREVIEW_PROPERTIES.test(name)));
    expect(offenders).toEqual(["input"]);
  });
});
