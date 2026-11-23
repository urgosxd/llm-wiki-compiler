/**
 * @file packages/llmwiki-kg/ts/src/core/registry/source-scan.ts
 * @description The registry's two source guards share ONE reader: every module in this directory,
 * as executable text with its comments removed.
 *
 * ## Why this is a module and not a block in each guard
 *
 * `graph-immutability-sources.test.ts` (S5) and `pair-sourcing-sources.test.ts` (S7) ask different
 * questions of the same text, and "what can execute in this directory" has to be the same answer in
 * both or one guard silently sees less than the other. Copying the walk and the tokenizer into the
 * second suite is the copy-into-the-next-suite pattern `case-harness.ts` records having been burned
 * by, so the file filter, the comment stripping and the read order live here once.
 *
 * ## Why comments are stripped and strings are not
 *
 * The modules' documentation talks about exactly what they refuse to do — `case-store.ts` says it
 * never touches `superseded_at` — so a raw text scan would fail on the files that keep the promise.
 * Strings and template literals are where SQL lives, and a table named inside one IS executable
 * text, so only comments are removed.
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

/** One module source, comment-free, so a scan sees only what can execute. */
export interface ModuleSource {
  /** The file's name, inside this directory. */
  readonly file: string;
  /** Its text, comments removed and everything else preserved. */
  readonly code: string;
}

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
 * The source with its comments removed and everything else, strings included, preserved.
 *
 * @param source - One module's text.
 * @returns The executable text of that module.
 */
function stripComments(source: string): string {
  let code = "";
  let index = 0;
  while (index < source.length) {
    const char = source[index] ?? "";
    const following = source[index + 1] ?? "";
    if (char === "/" && following === "/") {
      const end = source.indexOf("\n", index);
      index = end === -1 ? source.length : end;
      continue;
    }
    if (char === "/" && following === "*") {
      const end = source.indexOf("*/", index + 2);
      index = end === -1 ? source.length : end + 2;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      const end = endOfString(source, index, char);
      code += source.slice(index, end);
      index = end;
      continue;
    }
    code += char;
    index += 1;
  }
  return code;
}

/**
 * Every module in this directory that is not a suite, read and stripped.
 *
 * The directory is this file's own, so a guard cannot accidentally scan wherever its process was
 * started. Suites are excluded because they are not what ships: their fixtures are allowed to name
 * whatever they like, and scanning them would make every guard assert about test data.
 *
 * @returns The sources, ordered by file name so a failure reads the same on every run.
 */
export async function moduleSources(): Promise<readonly ModuleSource[]> {
  const directory = fileURLToPath(new URL(".", import.meta.url));
  const names = (await readdir(directory))
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .sort();
  const sources: ModuleSource[] = [];
  for (const file of names) {
    const text = await readFile(path.join(directory, file), "utf-8");
    sources.push({ file, code: stripComments(text) });
  }
  return sources;
}
