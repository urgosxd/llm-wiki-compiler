/**
 * @file packages/api/src/parity/openapi-ingest/x-source.ts
 * @description Reading one `x-source` extension: its shape, and the file and line it names.
 *
 * WHAT THIS FILE NO LONGER DOES, AND WHY. It used to resolve a citation to the line it promised
 * and fail when the anchor had drifted (`assertXSourceHolds`, over `x-source-anchor`). That was a
 * check over a document, and documentation is consult-only (`AGENTS.md`, "Documentation is
 * consult-only"): no gate may fail because a document drifted, is uncited or is miscited. What
 * remains is what a reader of the artifact needs — a well-formed `packages/…:line` and the
 * parse of it — plus the property-set comparisons that locate a schema in the code it names.
 *
 * The anchor mechanism itself is not gone: `anchor.ts` and `anchor.test.ts` still resolve a
 * marker against `mkdtemp` copies of a fixture, which is a test of the tool and not of a
 * document.
 *
 * Unit tier: no reads at all; both functions inspect the value handed to them.
 */
import type { JsonObject, JsonValue } from "./document.js";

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
 * Split a well-formed `x-source` into its file and line.
 *
 * @param xSource - A value that already passed {@link X_SOURCE_PATTERN}.
 * @returns The file and line it names.
 */
export function splitXSource(xSource: string): SourcePoint {
  const cut = xSource.lastIndexOf(":");
  return { file: xSource.slice(0, cut), line: Number(xSource.slice(cut + 1)) };
}
