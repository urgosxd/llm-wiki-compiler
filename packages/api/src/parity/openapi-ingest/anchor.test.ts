/**
 * @file packages/api/src/parity/openapi-ingest/anchor.test.ts
 * @description Pins {@link resolveAnchor} and {@link anchorProblem}: a symbolic anchor cited
 * from prose resolves to the construct it CONTAINS, and fails LOUDLY when that construct is gone.
 *
 * WHY THIS FILE EXISTS. The existing pins in this directory require that a cited line carry
 * *some* text, so a citation naming the wrong construct reads green. `coordinator.ts:774-791`
 * came to hold `blockOnVerdict` while the chokepoint sits at `:745`, and no pin noticed. An
 * anchor is only worth the citation it replaces if (a) moving the construct keeps it resolving
 * and (b) DELETING the construct breaks it.
 *
 * WHY THE MARKER GOES INSIDE THE BODY. A marker placed ABOVE a declaration is adopted by
 * whatever declaration follows once its own construct is deleted, so a deleted target can leave
 * a resolvable anchor behind — worse than the line number it replaces, which at least moves.
 * A marker inside the body cannot outlive the construct, and the sibling-adoption pin below is
 * the case that forced this shape.
 *
 * WHY THE LAST CASES BUILD A SCRATCH COPY OF A REAL FILE. A fixture file cannot show what a
 * rebase does to a real one, and the real file must never be mutated by a test. Those pins read
 * `packages/wiki/src/dimensions/coordinator.ts` at test time, write a transformed copy into
 * `mkdtempSync`, and inject a {@link SourceReader} that answers for that path only.
 *
 * Unit tier: `node:fs` reads of files already in the repository, plus one temp directory per
 * scratch pin. No child process, no git, no network, no clock.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { SourceReader } from "./anchor.js";
import { ANCHOR_MARKER, anchorProblem, citeAnchor, resolveAnchor } from "./anchor.js";
import { repoPath } from "./source-text.js";

/** The real file the scratch pins transform, cited by `docs/high-threat-resolutions.md`. */
const COORDINATOR = "packages/wiki/src/dimensions/coordinator.ts";

/** The anchor id the prose will cite for the classifier's citation chokepoint. */
const CHOKEPOINT = "citation-chokepoint";

/** The declaration that begins the real chokepoint construct. */
const CHOKEPOINT_DECLARATION = "async function classifyFindingsOf(";

/** Ten lines, because S3 names ten: the shift a rebase applies above a construct. */
const INSERTED_LINES = Array.from({ length: 10 }, (_, index) => `// inserted line ${index + 1}`);

/** The message for a marker that is neither inside a construct nor attached to one. */
const UNCONTAINED = "is neither inside a construct nor attached to one — the construct it named is gone";

/** The anchor id a module header is cited by: the shape `verdict-gate.ts:27-43` could not carry. */
const MODULE_ANCHOR = "module-header";

/** A `@file` JSDoc header, which is how this repository opens a module. */
const MODULE_HEADER = ["/**", " * @file packages/wiki/src/dimensions/verdict-gate.ts", " * @description The unreadable-declaration exemption.", " */"];

/** The first declaration below the header, so a header pin has a code line to precede. */
const BODY = 'export const EXEMPT = "unreadable";';

/** Temp directories this file created, removed once the file's tests are done. */
const scratchDirectories: string[] = [];

/** One scratch copy of the real file: the injected reader, and the lines as written. */
interface ScratchCopy {
  /** The seam handed to the resolver, answering for {@link COORDINATOR} and nothing else. */
  readonly read: SourceReader;
  /** The copy's lines, so a test can read a frozen numeric position directly. */
  readonly lines: readonly string[];
}

/**
 * How many leading spaces a line carries.
 *
 * @param line - The line to measure.
 * @returns The count of leading spaces.
 */
function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/**
 * Write a transformed copy of the real coordinator into a fresh temp directory.
 *
 * @param transform - What the pin does to the real file's lines.
 * @returns The reader answering for the copy, plus the copy's lines.
 */
function scratchCopy(transform: (lines: readonly string[]) => readonly string[]): ScratchCopy {
  const original = readFileSync(repoPath(COORDINATOR), "utf8").split("\n");
  const lines = transform(original);
  const directory = mkdtempSync(path.join(tmpdir(), "cite-anchor-"));
  scratchDirectories.push(directory);
  const copy = path.join(directory, "coordinator.ts");
  writeFileSync(copy, lines.join("\n"), "utf8");
  const written = readFileSync(copy, "utf8");
  return { read: (asked) => (asked === COORDINATOR ? written : undefined), lines: written.split("\n") };
}

/**
 * The real file's lines with the marker as the first line INSIDE the chokepoint's body.
 *
 * @param lines - The file's lines, unmarked.
 * @returns The same lines, marked inside the body.
 * @throws When the real file stops declaring the chokepoint, so no pin can pass vacuously.
 */
function markInsideChokepoint(lines: readonly string[]): readonly string[] {
  const declaration = lines.findIndex((line) => line.startsWith(CHOKEPOINT_DECLARATION));
  if (declaration < 0) throw new Error(`${COORDINATOR} no longer declares ${CHOKEPOINT_DECLARATION}`);
  const open = lines.findIndex((line, index) => index > declaration && line.trim().endsWith("{"));
  const indent = " ".repeat(indentOf(lines[open + 1] ?? ""));
  return [...lines.slice(0, open + 1), `${indent}${citeAnchor(CHOKEPOINT)}`, ...lines.slice(open + 1)];
}

/**
 * The inside-marked file with {@link INSERTED_LINES} added above the construct.
 *
 * @param lines - The file's lines, unmarked.
 * @returns The same lines, marked inside, with ten lines above the declaration.
 */
function insertAboveConstruct(lines: readonly string[]): readonly string[] {
  const marked = markInsideChokepoint(lines);
  const declaration = marked.findIndex((line) => line.startsWith(CHOKEPOINT_DECLARATION));
  return [...marked.slice(0, declaration), ...INSERTED_LINES, ...marked.slice(declaration)];
}

/**
 * The inside-marked file with its whole construct deleted, the marker included.
 *
 * @param lines - The file's lines, unmarked.
 * @returns The same lines, marked inside, without the construct or its marker.
 */
function deleteConstruct(lines: readonly string[]): readonly string[] {
  const marked = markInsideChokepoint(lines);
  const declaration = marked.findIndex((line) => line.startsWith(CHOKEPOINT_DECLARATION));
  const bodyEnd = marked.findIndex((line, index) => index > declaration && line === "}");
  return [...marked.slice(0, declaration), ...marked.slice(bodyEnd + 1)];
}

/**
 * A reader answering one repository-relative path with a given text, and nothing else.
 *
 * @param text - What the file holds, or `undefined` for a file that does not exist.
 * @returns The injected reader.
 */
function readerFor(text: string | undefined): SourceReader {
  return (asked) => (asked === COORDINATOR ? text : undefined);
}

afterAll(() => {
  for (const directory of scratchDirectories) rmSync(directory, { recursive: true, force: true });
});

describe("a symbolic citation anchor resolves to the construct it names", () => {
  it("reports the placement it used: inside a body, or above a bodyless one-liner", () => {
    const inside = ["export function writeVerdict(): void {", "  // @cite-anchor: write-verdict", "  return;", "}"].join("\n");
    const expected = { kind: "resolved", placement: "inside", file: COORDINATOR, id: "write-verdict", line: 1, text: "export function writeVerdict(): void {" };
    expect(ANCHOR_MARKER.exec(citeAnchor("write-verdict"))?.[1]).toBe("write-verdict");
    expect(resolveAnchor(COORDINATOR, "write-verdict", readerFor(inside))).toEqual(expected);
    const above = ["// @cite-anchor: verdict-grammar", "/** The two decisions. */", 'export type VerdictDecision = "proceed" | "review";'].join("\n");
    expect(resolveAnchor(COORDINATOR, "verdict-grammar", readerFor(above))).toEqual({ kind: "resolved", placement: "above", file: COORDINATOR, id: "verdict-grammar", line: 3, text: 'export type VerdictDecision = "proceed" | "review";' });
    expect(anchorProblem(COORDINATOR, "verdict-grammar", readerFor(above))).toBeUndefined();
  });

  it("names the file when the cited file does not exist", () => {
    expect(resolveAnchor(COORDINATOR, CHOKEPOINT, readerFor(undefined))).toEqual({ kind: "no-file", file: COORDINATOR, id: CHOKEPOINT });
    expect(anchorProblem(COORDINATOR, CHOKEPOINT, readerFor(undefined))).toBe(`cites ${COORDINATOR}#${CHOKEPOINT}, and ${COORDINATOR} does not exist in the repository`);
  });

  it("fails when the file no longer carries the marker", () => {
    const text = ["export function writeVerdict(): void {", "  return;", "}"].join("\n");
    expect(resolveAnchor(COORDINATOR, CHOKEPOINT, readerFor(text))).toEqual({ kind: "no-anchor", file: COORDINATOR, id: CHOKEPOINT });
    expect(anchorProblem(COORDINATOR, CHOKEPOINT, readerFor(text))).toBe(`${COORDINATOR} no longer carries the anchor ${CHOKEPOINT} — the construct it named is gone`);
  });
});

describe("a marker that names no single construct fails loudly", () => {
  it("fails, naming both duplicate lines, when one file carries the id twice", () => {
    const text = ["// @cite-anchor: write-verdict", "export const first = 1;", "// @cite-anchor: write-verdict", "export const second = 2;"].join("\n");
    expect(resolveAnchor(COORDINATOR, "write-verdict", readerFor(text))).toEqual({ kind: "ambiguous", file: COORDINATOR, id: "write-verdict", lines: [1, 3] });
    expect(anchorProblem(COORDINATOR, "write-verdict", readerFor(text))).toBe(`${COORDINATOR} carries the anchor write-verdict more than once (lines 1, 3)`);
  });

  it("fails with one message when the marker is neither inside a construct nor attached to one", () => {
    const strayBrace = ["// @cite-anchor: gone", "}", ""].join("\n");
    const message = `the anchor gone in ${COORDINATOR} ${UNCONTAINED}`;
    expect(resolveAnchor(COORDINATOR, "gone", readerFor(strayBrace))).toEqual({ kind: "uncontained", file: COORDINATOR, id: "gone" });
    expect(anchorProblem(COORDINATOR, "gone", readerFor("// @cite-anchor: gone"))).toBe(message);
    expect(anchorProblem(COORDINATOR, "gone", readerFor(strayBrace))).toBe(message);
  });

  it("refuses to adopt the sibling that takes a deleted construct's place", () => {
    const file = ["// @cite-anchor: a-anchor", "function a() { }", "function b() { }"];
    const deleted = file.filter((line) => !line.startsWith("function a(")).join("\n");
    expect(resolveAnchor(COORDINATOR, "a-anchor", readerFor(deleted))).toEqual({ kind: "uncontained", file: COORDINATOR, id: "a-anchor" });
    const problem = anchorProblem(COORDINATOR, "a-anchor", readerFor(deleted));
    expect(problem).toContain("a-anchor");
    expect(problem).toContain(COORDINATOR);
    expect(problem).toBe(`the anchor a-anchor in ${COORDINATOR} ${UNCONTAINED}`);
  });
});

describe("a real file's anchor survives a move and dies with its construct", () => {
  it("still resolves after ten lines are inserted above the construct, where the line number does not", () => {
    const unshifted = resolveAnchor(COORDINATOR, CHOKEPOINT, scratchCopy(markInsideChokepoint).read);
    expect(unshifted).toMatchObject({ kind: "resolved", placement: "inside" });
    if (unshifted.kind !== "resolved") throw new Error("the inside-marked copy must resolve before a shift can be measured");
    const shifted = scratchCopy(insertAboveConstruct);
    expect(resolveAnchor(COORDINATOR, CHOKEPOINT, shifted.read)).toEqual({ ...unshifted, line: unshifted.line + INSERTED_LINES.length });
    expect(shifted.lines[unshifted.line - 1]).not.toBe(unshifted.text);
  });

  it("fails, naming the anchor and the file, when the construct and its marker are deleted", () => {
    const { read } = scratchCopy(deleteConstruct);
    expect(resolveAnchor(COORDINATOR, CHOKEPOINT, read)).toEqual({ kind: "no-anchor", file: COORDINATOR, id: CHOKEPOINT });
    const problem = anchorProblem(COORDINATOR, CHOKEPOINT, read);
    expect(problem).toContain(CHOKEPOINT);
    expect(problem).toContain(COORDINATOR);
    expect(problem).toBe(`${COORDINATOR} no longer carries the anchor ${CHOKEPOINT} — the construct it named is gone`);
  });
});

describe("a marker in the leading comment block names the module header", () => {
  it("resolves to the header's first line when the marker follows the header's text", () => {
    const text = [...MODULE_HEADER, citeAnchor(MODULE_ANCHOR), "", BODY].join("\n");
    expect(resolveAnchor(COORDINATOR, MODULE_ANCHOR, readerFor(text))).toEqual({ kind: "resolved", placement: "module", file: COORDINATOR, id: MODULE_ANCHOR, line: 1, text: MODULE_HEADER[0] });
    expect(anchorProblem(COORDINATOR, MODULE_ANCHOR, readerFor(text))).toBeUndefined();
  });

  it("fails, naming the anchor and the file, when the module header is deleted with the marker in it", () => {
    const marked = [...MODULE_HEADER, citeAnchor(MODULE_ANCHOR), "", BODY].join("\n");
    expect(resolveAnchor(COORDINATOR, MODULE_ANCHOR, readerFor(marked))).toMatchObject({ placement: "module" });
    expect(resolveAnchor(COORDINATOR, MODULE_ANCHOR, readerFor(["", BODY].join("\n")))).toEqual({ kind: "no-anchor", file: COORDINATOR, id: MODULE_ANCHOR });
    const problem = anchorProblem(COORDINATOR, MODULE_ANCHOR, readerFor(["", BODY].join("\n")));
    expect(problem).toContain(MODULE_ANCHOR);
    expect(problem).toContain(COORDINATOR);
    expect(problem).toBe(`${COORDINATOR} no longer carries the anchor ${MODULE_ANCHOR} — the construct it named is gone`);
  });

  it("tells a deleted header from a deleted file: the first is no-anchor, the second is no-file", () => {
    expect(resolveAnchor(COORDINATOR, MODULE_ANCHOR, readerFor(["", BODY].join("\n"))).kind).toBe("no-anchor");
    expect(resolveAnchor(COORDINATOR, MODULE_ANCHOR, readerFor(undefined))).toEqual({ kind: "no-file", file: COORDINATOR, id: MODULE_ANCHOR });
  });

  it("does not treat a marker below the first code line as a module anchor", () => {
    const text = [...MODULE_HEADER, "", "export function writeVerdict(): void {", `  ${citeAnchor("write-verdict")}`, "  return;", "}"].join("\n");
    expect(resolveAnchor(COORDINATOR, "write-verdict", readerFor(text))).toEqual({ kind: "resolved", placement: "inside", file: COORDINATOR, id: "write-verdict", line: 6, text: "export function writeVerdict(): void {" });
  });
});
