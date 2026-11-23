/**
 * @file packages/api/src/parity/openapi-ingest/document.ts
 * @description Loading the DOCUMENT side of the drift pin, and naming every part of it by
 * JSON pointer so a failure says which node drifted instead of "the file is wrong".
 *
 * WHY THE DOCUMENT IS LOADED, NOT IMPORTED. `docs/openapi/ingest.openapi.json` is created by
 * T3, after this suite exists. If this module imported it, the suite's first run would die at
 * module resolution with `Cannot find module`, which is a red for the wrong reason: it would
 * report a broken import rather than a missing contract. So the file is read as data, and its
 * absence is one loud, specific message that names the path a reader has to create.
 *
 * WHY POINTERS AND NOT SCHEMA NAMES. A pin that fails with `IngestRequest.source` cannot say
 * whether the operation or one of its fields drifted, and `source` is a property name that
 * appears in several schemas. The pointer (`#/components/schemas/IngestRequest/properties/source`)
 * is the RFC 6901 address of exactly one node, which is what the fixed-x-source report needs.
 *
 * THE ONE SEAM: `OPENAPI_INGEST_DOC`. It exists so a reviewer can point this suite at a
 * throwaway document and watch each pin bite, which is S6's requirement. It is read once, it
 * defaults to the committed path, and nothing in CI sets it.
 *
 * Unit tier: one `node:fs` read. No child process, no git, no network.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { repoPath, REPO_ROOT } from "./source-text.js";

/** Any value JSON can hold. */
export type JsonValue = string | number | boolean | null | readonly JsonValue[] | JsonObject;

/** Any JSON object. */
export interface JsonObject {
  readonly [key: string]: JsonValue;
}

/** Where the document lives, repo-relative. T3 creates this file. */
export const DOCUMENT_PATH = "docs/openapi/ingest.openapi.json";

/** The environment variable a throwaway document is pointed at, for reproducing a red. */
const DOCUMENT_OVERRIDE = "OPENAPI_INGEST_DOC";

/** The keys of an OpenAPI path item that name an operation, rather than a shared field. */
const HTTP_METHODS = ["get", "post", "put", "patch", "delete", "head", "options", "trace"] as const;

/** One operation of the document, addressed by its pointer. */
export interface OperationEntry {
  /** RFC 6901 pointer of the operation object. */
  readonly pointer: string;
  /** Upper-case HTTP method, as the dispatcher spells it. */
  readonly method: string;
  /** The OpenAPI path template, e.g. `/api/ingest/jobs/{jobId}`. */
  readonly template: string;
  /** The operation object itself. */
  readonly node: JsonObject;
}

/** One schema of `components.schemas`, addressed by its pointer. */
export interface SchemaEntry {
  /** RFC 6901 pointer of the schema object. */
  readonly pointer: string;
  /** The schema's name under `components.schemas`. */
  readonly name: string;
  /** The schema object itself. */
  readonly node: JsonObject;
}

/** True when a JSON value is an object (and not `null` or an array). */
export function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The RFC 6901 pointer of one node, given its path of segments from the document root.
 *
 * @param segments - Object keys / array indexes from the root to the node.
 * @returns The pointer, e.g. `#/paths/~1api~1ingest/post`.
 */
function pointerOf(segments: readonly string[]): string {
  return `#/${segments.map((segment) => segment.replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}`;
}

/**
 * The absolute path the document is read from: the override when set, else the committed one.
 *
 * An override may be RELATIVE to the repository root (a fixture kept in a scratch directory)
 * or ABSOLUTE (a throwaway file somewhere else entirely). Prefixing the root onto an absolute
 * path would look for the fixture INSIDE the repository and report it missing, which is a red
 * for the wrong reason — the failure S6 says is not a pin.
 *
 * @returns The absolute path to read.
 */
export function documentAbsolutePath(): string {
  const override = process.env[DOCUMENT_OVERRIDE];
  if (override === undefined || override === "") return repoPath(DOCUMENT_PATH);
  return path.isAbsolute(override) ? override : repoPath(override);
}

/** Loaded once per process: the suite reads the same bytes in every file. */
let cached: JsonObject | undefined;

/**
 * The document, parsed, or a failure that names the exact path to create.
 *
 * @returns The parsed document.
 * @throws When the file is absent, unparseable, or not a JSON object.
 */
export function loadDocument(): JsonObject {
  if (cached !== undefined) return cached;
  const absolute = documentAbsolutePath();
  if (!existsSync(absolute)) {
    throw new Error(
      `the OpenAPI ingest document is missing: ${absolute}. The drift pin lives in ` +
        `packages/api/src/parity/openapi-ingest/ and is written BEFORE the document (S1, S6); T3 creates it.`,
    );
  }
  const parsed: JsonValue = JSON.parse(readFileSync(absolute, "utf8"));
  if (!isJsonObject(parsed)) throw new Error(`${absolute} is not a JSON object`);
  cached = parsed;
  return cached;
}

/**
 * The `paths` object of the document, or a failure that says which top-level key is absent.
 *
 * @param doc - The parsed document.
 * @returns The path items.
 */
function pathsOf(doc: JsonObject): JsonObject {
  const paths = doc["paths"];
  if (!isJsonObject(paths)) throw new Error("the document has no `paths` object");
  return paths;
}

/**
 * Every operation the document declares, in document order.
 *
 * @param doc - The parsed document.
 * @returns One entry per (path template, method) pair.
 */
export function operationsOf(doc: JsonObject): readonly OperationEntry[] {
  const entries: OperationEntry[] = [];
  const paths = pathsOf(doc);
  for (const template of Object.keys(paths)) {
    const item = paths[template];
    if (!isJsonObject(item)) continue;
    for (const method of HTTP_METHODS) {
      const operation = item[method];
      if (!isJsonObject(operation)) continue;
      entries.push({ pointer: pointerOf(["paths", template, method]), method: method.toUpperCase(), template, node: operation });
    }
  }
  return entries;
}

/**
 * Every named schema under `components.schemas`, in document order.
 *
 * @param doc - The parsed document.
 * @returns One entry per schema name.
 */
export function schemasOf(doc: JsonObject): readonly SchemaEntry[] {
  const components = doc["components"];
  if (!isJsonObject(components)) return [];
  const schemas = components["schemas"];
  if (!isJsonObject(schemas)) return [];
  return Object.keys(schemas).flatMap((name) => {
    const node = schemas[name];
    return isJsonObject(node) ? [{ pointer: pointerOf(["components", "schemas", name]), name, node }] : [];
  });
}

/**
 * The properties of a schema object, each with its own pointer.
 *
 * @param entry - The schema to expand.
 * @returns One entry per declared property; empty when the schema declares none.
 */
export function propertiesOf(entry: SchemaEntry): readonly { readonly pointer: string; readonly name: string; readonly node: JsonObject }[] {
  const properties = entry.node["properties"];
  if (!isJsonObject(properties)) return [];
  return Object.keys(properties).flatMap((name) => {
    const node = properties[name];
    return isJsonObject(node)
      ? [{ pointer: `${entry.pointer}/properties/${name.replace(/~/g, "~0").replace(/\//g, "~1")}`, name, node }]
      : [];
  });
}

/** A document location for a message: the override when it was used, else repo-relative. */
export function documentLabel(): string {
  const override = process.env[DOCUMENT_OVERRIDE];
  return override === undefined ? DOCUMENT_PATH : `${override} (${REPO_ROOT} override)`;
}

/**
 * Follow one `$ref` inside the document, or hand the node back unchanged.
 *
 * Only local refs (`#/…`) are resolved: a pin that followed a remote ref would depend on the
 * network, and this suite is in the unit tier.
 *
 * @param doc - The parsed document.
 * @param node - A schema node, possibly a `$ref`.
 * @returns The referenced node, or the node itself when it carries no local ref.
 */
export function resolveLocalRef(doc: JsonObject, node: JsonObject): JsonObject {
  const ref = node["$ref"];
  if (typeof ref !== "string" || !ref.startsWith("#/")) return node;
  let current: JsonValue = doc;
  for (const raw of ref.slice(2).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isJsonObject(current)) throw new Error(`${ref} does not resolve inside the document`);
    const next: JsonValue | undefined = current[key];
    if (next === undefined) throw new Error(`${ref} does not resolve inside the document`);
    current = next;
  }
  if (!isJsonObject(current)) throw new Error(`${ref} resolves to a value that is not an object`);
  return current;
}

/**
 * The one schema whose `x-source-anchor` carries a given token.
 *
 * Found by ANCHOR and not by name on purpose: the anchor is what the document promises the
 * code says, so a pin that looked the schema up by name could pass while the name and the
 * construct it describes disagreed.
 *
 * @param doc - The parsed document.
 * @param anchor - Substring of the `x-source-anchor` the schema must carry.
 * @returns The matching schema.
 * @throws When no schema, or more than one, carries that anchor.
 */
export function schemaByAnchor(doc: JsonObject, anchor: string): SchemaEntry {
  const matches = schemasOf(doc).filter((entry) => {
    const value = entry.node["x-source-anchor"];
    return typeof value === "string" && value.includes(anchor);
  });
  if (matches.length !== 1) {
    throw new Error(`expected exactly one schema anchored on ${JSON.stringify(anchor)}, found ${matches.length}`);
  }
  const found = matches[0];
  if (found === undefined) throw new Error(`no schema anchored on ${JSON.stringify(anchor)}`);
  return found;
}

/**
 * The request-body schema of one operation, resolved through a local `$ref` when it has one.
 *
 * @param doc - The parsed document.
 * @param operation - The operation object.
 * @returns The schema, or `undefined` when the operation declares no JSON request body.
 */
export function requestSchemaOf(doc: JsonObject, operation: JsonObject): JsonObject | undefined {
  const body = operation["requestBody"];
  if (!isJsonObject(body)) return undefined;
  const content = body["content"];
  if (!isJsonObject(content)) return undefined;
  const json = content["application/json"];
  if (!isJsonObject(json)) return undefined;
  const schema = json["schema"];
  return isJsonObject(schema) ? resolveLocalRef(doc, schema) : undefined;
}
