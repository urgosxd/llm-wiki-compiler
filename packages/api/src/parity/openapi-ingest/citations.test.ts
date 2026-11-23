/**
 * @file packages/api/src/parity/openapi-ingest/citations.test.ts
 * @description Pins every `<path>.ts:<line>` CITATION in the ingest contract to a line a
 * reader can actually see, so a rebase that moves code cannot leave the document pointing at
 * nothing.
 *
 * WHY THIS EXISTS APART FROM THE `x-source` PINS. `x-source` is a field the suite can walk,
 * and `x-source.test.ts` already proves each one carries the anchor it claims. The document
 * also cites code in its PROSE — a description that says "the write and the verdict share one
 * transaction (`compile-chunks.ts:306-309`)" — and no pin covered those. `e0abc9b3` re-anchored
 * 28 of them after a rebase moved their files, which is the drift this file makes mechanical.
 *
 * WHAT IT CHECKS, AND WHAT IT REFUSES TO CHECK. Per citation: the file exists, every cited
 * line is inside the file, and the citation lands on something visible. The last one is the
 * drift detector: a line that moved twenty rows down usually lands on a blank line, a lone
 * `}` or a comment terminator. This file does NOT compare quoted text against the source,
 * because most citations quote none, and a check that only ever applies to a minority of its
 * input is the green-that-proves-nothing this directory keeps refusing.
 *
 * WHY "SOMETHING VISIBLE" IS ANY LINE OF A RANGE. Five real citations end their range on the
 * closing brace of the function they name (`respond.ts:28-35`), and a comment block ends on
 * `*​/` (`compile.ts:246-250`). Those are correct citations, so the rule is "at least one cited
 * line carries text", not "the last one does".
 *
 * WHY EVERY STRING, NOT JUST `description`. A citation is equally rot-prone in a `summary`, in
 * an `x-…` extension (`x-client-action`, `x-terminal-source`) or in the `info` block, so every
 * string in the document is scanned by one walk.
 *
 * Unit tier: `node:fs` reads of files already in the repository. No child process, no git, no
 * network, no clock — the pin depends on the working tree and on nothing else.
 */
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { JsonValue } from "./document.js";
import { isJsonObject, loadDocument } from "./document.js";
import { repoPath, sourceLines } from "./source-text.js";

/** One citation as the document writes it, resolved to the lines it names. */
interface Citation {
  /** JSON pointer of the string that carries the citation, so a failure names its home. */
  readonly pointer: string;
  /** The cited file, repository-relative, exactly as the document spells it. */
  readonly file: string;
  /** The first cited line, 1-based. */
  readonly first: number;
  /** The last cited line, 1-based; equal to {@link first} for a single-line citation. */
  readonly last: number;
}

/** One string the document holds, with the pointer of the node holding it. */
interface TextNode {
  /** JSON pointer of the string node. */
  readonly pointer: string;
  /** The string's text, unchanged. */
  readonly text: string;
}

/**
 * A citation: a directory-bearing `.ts` path, then one line, a range, or a comma-separated
 * list that continues as `:line`.
 *
 * The path must carry a directory because a bare `api.ts:299` names no file from the root —
 * the document's prose shorthand, which cannot be resolved without searching for a basename
 * and is therefore not falsifiable. The lookbehind keeps the match from starting mid-path.
 */
const CITATION_SOURCE = String.raw`(?<![\w./-])((?:[A-Za-z0-9_.-]+/)+[A-Za-z0-9_.-]*\.ts):((?:\d+(?:-\d+)?)(?:\s*,\s*:\d+(?:-\d+)?)*)`;

/** Any directory-bearing citation token, whatever its line form: the completeness oracle. */
const TOKEN_SOURCE = String.raw`(?:[A-Za-z0-9_.-]+/)+[A-Za-z0-9_.-]*\.ts:\d`;

/** A citation token whose line part continues as a comma-separated list: `.ts:35, :44, :193`. */
const LIST_SOURCE = String.raw`\.ts:\d+-?\d*(?:\s*,\s*:\d+)`;

/**
 * The citation count a parser regression would have to break to slip past this file.
 *
 * The document carries 204 citations today. The floor is deliberately BELOW that: a pin that
 * pinned the exact number would redden on every honest documentation edit, while a floor still
 * catches the real failure — a parser that silently stopped understanding a form and reported a
 * smaller, greener set.
 */
const MINIMUM_CITATIONS = 190;

/** The file the fabricated test cases are derived from: this one, so it cannot go missing. */
const SELF = "packages/api/src/parity/openapi-ingest/citations.test.ts";

/** The JSON pointer of a child node. */
function childPointer(pointer: string, segment: string): string {
  return `${pointer}/${segment.replace(/~/g, "~0").replace(/\//g, "~1")}`;
}

/** Every string a JSON value holds, in document order. */
function textNodesOf(value: JsonValue, pointer: string, into: TextNode[]): void {
  if (typeof value === "string") {
    into.push({ pointer, text: value });
    return;
  }
  if (isJsonObject(value)) {
    for (const key of Object.keys(value)) textNodesOf(value[key], childPointer(pointer, key), into);
    return;
  }
  if (Array.isArray(value)) visitItems(value as readonly JsonValue[], pointer, into);
}

/** Every string an array holds — the index is part of the pointer, so a failure can be found. */
function visitItems(items: readonly JsonValue[], pointer: string, into: TextNode[]): void {
  items.forEach((item, index) => textNodesOf(item, childPointer(pointer, String(index)), into));
}

/** Every string the document holds, with the pointer of the node that holds it. */
function documentTextNodes(): readonly TextNode[] {
  const into: TextNode[] = [];
  textNodesOf(loadDocument(), "#", into);
  return into;
}

/** Every citation one string carries, in the order the document writes them. */
function citationsIn(node: TextNode): readonly Citation[] {
  return [...node.text.matchAll(new RegExp(CITATION_SOURCE, "g"))].flatMap((match) => {
    const file = match[1] ?? "";
    const refs = [...(match[2] ?? "").matchAll(/(\d+)(?:-(\d+))?/g)];
    return refs.map((ref) => ({
      pointer: node.pointer,
      file,
      first: Number(ref[1]),
      last: ref[2] === undefined ? Number(ref[1]) : Number(ref[2]),
    }));
  });
}

/** What one scan of the document found, with the counts a reader needs to trust it. */
interface CitationScan {
  /** How many citation tokens the document carries, whatever their line form. */
  readonly tokens: number;
  /** How many the citation parser understood — equal to {@link tokens} when no form is missed. */
  readonly groups: number;
  /** How many groups carried a comma-separated list, a form with its own risk of being missed. */
  readonly lists: number;
  /** Every line the citations name, one entry per cited line. */
  readonly citations: readonly Citation[];
}

/** Scan the document once and report every citation the parser sees, with its coverage. */
function scanDocument(): CitationScan {
  const nodes = documentTextNodes();
  const tokens = nodes.reduce((sum, node) => sum + [...node.text.matchAll(new RegExp(TOKEN_SOURCE, "g"))].length, 0);
  const groups = nodes.reduce((sum, node) => sum + [...node.text.matchAll(new RegExp(CITATION_SOURCE, "g"))].length, 0);
  const lists = nodes.reduce((sum, node) => sum + [...node.text.matchAll(new RegExp(LIST_SOURCE, "g"))].length, 0);
  return { tokens, groups, lists, citations: nodes.flatMap(citationsIn) };
}

/** Every citation the document carries. */
function citations(): readonly Citation[] {
  return scanDocument().citations;
}

/** One citation as the document spells it, so a message can be pasted into a search. */
function spell(citation: Citation): string {
  const lines = citation.first === citation.last ? `${citation.first}` : `${citation.first}-${citation.last}`;
  return `${citation.file}:${lines}`;
}

/** The lines of one cited file, read once per file per process. */
const lineCache = new Map<string, readonly string[]>();

/** The lines of a cited file, or `undefined` when the file does not exist. */
function linesOf(file: string): readonly string[] | undefined {
  if (!existsSync(repoPath(file))) return undefined;
  const cached = lineCache.get(file);
  if (cached !== undefined) return cached;
  const lines = sourceLines(file);
  lineCache.set(file, lines);
  return lines;
}

/** A line a reader can see: after trimming, it carries at least one alphanumeric character. */
function showsText(line: string): boolean {
  return /[A-Za-z0-9]/.test(line.trim());
}

/** The failure for a citation whose file does not exist, or nothing when it does. */
function missingFileProblem(citation: Citation): readonly string[] {
  if (linesOf(citation.file) !== undefined) return [];
  return [`${citation.pointer} cites ${spell(citation)}, and ${citation.file} does not exist in the repository`];
}

/** The failure for a citation whose lines fall outside its file, or nothing when they fit. */
function boundsProblem(citation: Citation): readonly string[] {
  const lines = linesOf(citation.file);
  if (lines === undefined) return [];
  if (citation.first >= 1 && citation.first <= citation.last && citation.last <= lines.length) return [];
  return [`${citation.pointer} cites ${spell(citation)}, which ${citation.file} does not have: ${lines.length} lines`];
}

/** The failure for a citation that lands on no visible line, or nothing when it does. */
function visibilityProblem(citation: Citation): readonly string[] {
  const lines = linesOf(citation.file);
  if (lines === undefined) return [];
  const cited = lines.slice(citation.first - 1, citation.last);
  if (cited.some(showsText)) return [];
  return [`${citation.pointer} cites ${spell(citation)}, which holds no line with text — the citation drifted`];
}

/** The 1-based number of the first line of a file matching a predicate, for fabrication. */
function lineMatching(file: string, predicate: (line: string) => boolean): number {
  const index = (linesOf(file) ?? []).findIndex(predicate);
  if (index < 0) throw new Error(`${file} holds no line to fabricate a citation against`);
  return index + 1;
}

describe("every code citation lands on something a reader can see", () => {
  it("names only files that exist, and reports each citation whose file does not", () => {
    const problems = citations().flatMap(missingFileProblem);
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("keeps every cited line inside the file it names", () => {
    const problems = citations().flatMap(boundsProblem);
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("lands every citation on a line with text, not a blank, a lone brace or a terminator", () => {
    const problems = citations().flatMap(visibilityProblem);
    expect(problems, problems.join("\n")).toEqual([]);
  });
});

describe("the citation parser reads every form the document uses", () => {
  it("understands each directory-bearing token it scans, and reports what it found", () => {
    const scan = scanDocument();
    const single = scan.citations.filter((citation) => citation.first === citation.last).length;
    const range = scan.citations.length - single;
    const report = `extracted ${scan.citations.length} citations from ${scan.groups} tokens: ${single} single-line, ${range} in a range or a list (${scan.lists} tokens carry a comma-separated list)`;
    expect(scan.groups, `${report} — the parser skipped a form it must read`).toBe(scan.tokens);
    expect(scan.citations.length, report).toBeGreaterThanOrEqual(MINIMUM_CITATIONS);
    expect([range > 10, scan.lists > 0], report).toEqual([true, true]);
  });
});

describe("the citation pin can fail", () => {
  it("rejects a citation to a file that does not exist", () => {
    const absent: Citation = { pointer: "#/fabricated", file: "packages/api/src/host/absent-module.ts", first: 1, last: 1 };
    expect(missingFileProblem(absent).join("\n")).toContain("does not exist in the repository");
  });

  it("rejects a citation past the end of its file", () => {
    const past: Citation = { pointer: "#/fabricated", file: SELF, first: (linesOf(SELF) ?? []).length + 9, last: (linesOf(SELF) ?? []).length + 10 };
    expect(boundsProblem(past).join("\n")).toContain("does not have");
  });

  it("rejects a citation on a blank line, a lone brace and a comment terminator", () => {
    const shapes = [(line: string) => line.trim() === "", (line: string) => line.trim() === "}", (line: string) => line.trim() === "*/"];
    const problems = shapes.map((predicate) => {
      const line = lineMatching(SELF, predicate);
      return visibilityProblem({ pointer: "#/fabricated", file: SELF, first: line, last: line }).join("\n");
    });
    expect(problems.filter((problem) => problem.includes("holds no line with text"))).toEqual(problems);
  });
});
