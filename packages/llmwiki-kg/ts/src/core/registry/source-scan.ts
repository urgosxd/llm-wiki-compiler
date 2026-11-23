/**
 * @file packages/llmwiki-kg/ts/src/core/registry/source-scan.ts
 * @description The registry's source guards share ONE reader: every module in this directory, as
 * either the text on disk or the executable text with its comments removed.
 *
 * ## Why this is a module and not a block in each guard
 *
 * `graph-immutability-sources.test.ts` (S5) and `pair-sourcing-sources.test.ts` (S7) ask different
 * questions of the same text, and "what is in this directory" has to be the same answer in both or
 * one guard silently sees less than the other. Copying the walk and the tokenizer into the second
 * suite is the copy-into-the-next-suite pattern `case-harness.ts` records having been burned by, so
 * the file filter, the read order and the tokenizer live here once.
 *
 * ## Why BOTH readings exist
 *
 * The two guard families ask opposite questions about prose. The code scans skip comments, because a
 * module that promises not to touch something usually says so in its documentation. The designation
 * scan reads the WHOLE file, because the promise is only worth its wording if the wording stays
 * clear of the names the resolver owns — and a scan that skipped comments could not see that. One
 * walk feeds both, so the two guards can never disagree about which files exist.
 *
 * ## What this is not
 *
 * Not part of the published surface: `index.ts` does not export it, because a guard's reader is not
 * something a consumer of the registry may name. It holds no database statement and imports nothing
 * from the package.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** One module source, as one of the two readings below produced it. */
export interface ModuleSource {
  /** The file's name, inside this directory. */
  readonly file: string;
  /** Its text: comments removed for the code scans, verbatim for the designation scan. */
  readonly code: string;
}

/** The characters that open a string or a template literal. */
const QUOTES = new Set(["'", '"', "`"]);

/**
 * Index just past the string literal that starts at `start`.
 *
 * A backslash escape is skipped with the character it escapes. A `${...}` inside a template literal
 * is treated as literal text: SQL is never written inside an interpolation here, and a scan that
 * tried to balance braces would be a parser pretending to be a test.
 *
 * @param text - The source being walked.
 * @param start - Index of the opening quote.
 * @param quote - The quote character that opened it.
 * @returns Index just past the closing quote, or the end of the text when it never closes.
 */
function endOfString(text: string, start: number, quote: string): number {
  let index = start + 1;
  while (index < text.length) {
    const char = text[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === quote) return index + 1;
    index += 1;
  }
  return text.length;
}

/**
 * Index just past the line that opens with a `//` comment.
 *
 * The newline itself is NOT consumed: it is ordinary text after the comment, and the caller appends
 * it like any other character.
 *
 * @param text - The source being walked.
 * @param start - Index of the first `/`.
 * @returns Index of the newline that ends the comment, or the end of the text.
 */
function lineCommentEnd(text: string, start: number): number {
  const end = text.indexOf("\n", start);
  return end === -1 ? text.length : end;
}

/**
 * Index just past a `/* ... *&#47;` comment.
 *
 * @param text - The source being walked.
 * @param start - Index of the first `/`.
 * @returns Index just past the closing delimiter, or the end of the text when it never closes.
 */
function blockCommentEnd(text: string, start: number): number {
  const end = text.indexOf("*/", start + 2);
  return end === -1 ? text.length : end + 2;
}

/**
 * Index just past the comment that starts at `start`, or `undefined` when none starts there.
 *
 * @param text - The source being walked.
 * @param start - The index to test.
 * @returns Index just past the comment, or `undefined` for ordinary text.
 */
function commentEnd(text: string, start: number): number | undefined {
  if (text[start] !== "/") return undefined;
  const following = text[start + 1] ?? "";
  if (following === "/") return lineCommentEnd(text, start);
  return following === "*" ? blockCommentEnd(text, start) : undefined;
}

/**
 * The source with its comments removed and everything else, strings included, preserved.
 *
 * @param source - One module's text.
 * @returns The executable text of that module.
 */
function stripComments(source: string): string {
  let code = "";
  let index = 0;
  while (index < source.length) {
    const comment = commentEnd(source, index);
    if (comment !== undefined) {
      index = comment;
      continue;
    }
    const char = source[index] ?? "";
    const end = QUOTES.has(char) ? endOfString(source, index, char) : index + 1;
    code += source.slice(index, end);
    index = end;
  }
  return code;
}

/**
 * Every module name in this directory that is not a suite, ordered so a failure reads the same on
 * every run. Suites are excluded because they are not what ships: their fixtures are allowed to name
 * whatever they like, and scanning them would make every guard assert about test data.
 *
 * @returns The file names, sorted.
 */
async function moduleFiles(): Promise<readonly string[]> {
  const directory = fileURLToPath(new URL(".", import.meta.url));
  return (await readdir(directory))
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .sort();
}

/**
 * Every module in this directory as it is written on disk, comments included.
 *
 * This is what the designation scan reads: the promise not to name something is made in prose, so a
 * guard for it has to see the prose.
 *
 * @returns The sources, in file-name order.
 */
export async function rawModuleSources(): Promise<readonly ModuleSource[]> {
  const directory = fileURLToPath(new URL(".", import.meta.url));
  const sources: ModuleSource[] = [];
  for (const file of await moduleFiles()) {
    sources.push({ file, code: await readFile(path.join(directory, file), "utf-8") });
  }
  return sources;
}

/**
 * Every module in this directory, read through {@link rawModuleSources} and then stripped.
 *
 * @returns The executable text of each module, in file-name order.
 */
export async function moduleSources(): Promise<readonly ModuleSource[]> {
  return (await rawModuleSources()).map((source) => ({
    file: source.file,
    code: stripComments(source.code),
  }));
}
