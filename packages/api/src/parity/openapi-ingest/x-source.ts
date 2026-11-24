/**
 * @file packages/api/src/parity/openapi-ingest/x-source.ts
 * @description Splitting one `x-source` extension into the file and line it names.
 *
 * WHAT THIS FILE NO LONGER DOES, AND WHY. It used to resolve a citation to the line it promised
 * and fail when the anchor had drifted (`assertXSourceHolds`, over `x-source-anchor`), and it used
 * to refuse a malformed extension (`X_SOURCE_PATTERN` through `xSourceString`). Both were checks
 * over a document, and documentation is consult-only (`AGENTS.md`, "Documentation is
 * consult-only"): no gate may fail because a document drifted, is uncited or is miscited. The
 * shape check lost its last consumer with the remaining citation-class pins, so it went with
 * them: what remains is the parse a test needs to name a line it reads ON PURPOSE, which is a
 * read of the code, not a check of the citation.
 *
 * The anchor mechanism itself is not gone: `anchor.ts` and `anchor.test.ts` still resolve a
 * marker against `mkdtemp` copies of a fixture, which is a test of the tool and not of a
 * document.
 *
 * Unit tier: no reads at all; `splitXSource` inspects only the value handed to it.
 */

/** One resolved point in the code. */
export interface SourcePoint {
  /** Repository-relative file the anchor is claimed on. */
  readonly file: string;
  /** 1-based line number the anchor is claimed on. */
  readonly line: number;
}

/**
 * Split a well-formed `x-source` into its file and line.
 *
 * @param xSource - A value shaped `packages/…:line`.
 * @returns The file and line it names.
 */
export function splitXSource(xSource: string): SourcePoint {
  const cut = xSource.lastIndexOf(":");
  return { file: xSource.slice(0, cut), line: Number(xSource.slice(cut + 1)) };
}
