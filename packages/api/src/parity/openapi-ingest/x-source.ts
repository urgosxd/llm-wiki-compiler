/**
 * @file packages/api/src/parity/openapi-ingest/x-source.ts
 * @description Resolving one `x-source` + `x-source-anchor` pair to the line of code it
 * promises, and failing with the node's JSON pointer when the promise does not hold.
 *
 * WHY THERE ARE TWO EXTENSIONS AND NOT ONE. `x-source: "packages/api/src/host/api.ts:880"`
 * says WHERE, and on its own it is unfalsifiable: any line number that exists satisfies it,
 * so inserting twenty lines above the dispatcher would leave every pin green while every
 * citation pointed at prose. `x-source-anchor` says WHAT the line must still contain — the
 * path literal for an operation, the guard token or field name for a property — so a shifted
 * line fails, which is the only failure S2 is worth having.
 *
 * WHY THE ANCHOR IS A SUBSTRING TEST AND NOT AN EQUALITY TEST. An equality test would pin
 * whitespace, so reformatting the dispatcher would redden the contract without changing what
 * it promises. A substring test pins the token a reader would check by hand.
 *
 * Unit tier: one file read per cited file per assertion. No child process, no git, no network.
 */
import type { JsonObject, JsonValue } from "./document.js";
import { lineAt, lineCount } from "./source-text.js";

/** The shape every `x-source` must have: a repository-relative file and a 1-based line. */
export const X_SOURCE_PATTERN = /^(packages|src|scripts)\/.+:\d+$/;

/** One resolved point in the code. */
export interface SourcePoint {
  /** Repository-relative file the anchor is claimed on. */
  readonly file: string;
  /** 1-based line number the anchor is claimed on. */
  readonly line: number;
}

/**
 * The `x-source` string of a node, failing with the pointer when it is absent or malformed.
 *
 * @param pointer - The node's JSON pointer, used verbatim in the failure.
 * @param node - The node carrying the extension.
 * @returns The extension's value.
 */
export function xSourceString(pointer: string, node: JsonObject): string {
  const value: JsonValue | undefined = node["x-source"];
  if (typeof value !== "string") throw new Error(`${pointer} has no x-source; a field without one is an invented field`);
  if (!X_SOURCE_PATTERN.test(value)) throw new Error(`${pointer} has a malformed x-source: ${JSON.stringify(value)}`);
  return value;
}

/**
 * The anchor a node claims for its `x-source`.
 *
 * @param pointer - The node's JSON pointer, used verbatim in the failure.
 * @param node - The node carrying the extension.
 * @returns The anchor token that must appear on the cited line.
 */
function anchorString(pointer: string, node: JsonObject): string {
  const value: JsonValue | undefined = node["x-source-anchor"];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${pointer} has no x-source-anchor, so its x-source cannot be falsified`);
  }
  return value;
}

/**
 * Split a well-formed `x-source` into its file and line.
 *
 * @param xSource - A value that already passed {@link X_SOURCE_PATTERN}.
 * @returns The file and line it names.
 */
export function splitXSource(xSource: string): SourcePoint {
  const cut = xSource.lastIndexOf(":");
  return { file: xSource.slice(0, cut), line: Number(xSource.slice(cut + 1)) };
}

/**
 * The line a node's `x-source` names, failing when the file or the line is gone.
 *
 * @param pointer - The node's JSON pointer, used verbatim in the failure.
 * @param point - The resolved source point.
 * @returns The text of the cited line.
 */
function resolveLine(pointer: string, point: SourcePoint): string {
  const text = lineAt(point.file, point.line);
  if (text === undefined) {
    throw new Error(`${pointer}: ${point.file}:${point.line} is past the end of the file (${lineCount(point.file)} lines)`);
  }
  return text;
}

/**
 * Every way one node's `x-source` can fail, checked in order, or nothing when it holds.
 *
 * @param pointer - The node's JSON pointer.
 * @param node - The node carrying `x-source` and `x-source-anchor`.
 */
export function assertXSourceHolds(pointer: string, node: JsonObject): void {
  const point = splitXSource(xSourceString(pointer, node));
  const anchor = anchorString(pointer, node);
  const text = resolveLine(pointer, point);
  if (!text.includes(anchor)) {
    throw new Error(`${pointer}: ${point.file}:${point.line} no longer contains ${JSON.stringify(anchor)}; it reads ${JSON.stringify(text.trim())}`);
  }
}
