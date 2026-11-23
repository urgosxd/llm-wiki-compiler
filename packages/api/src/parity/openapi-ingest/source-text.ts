/**
 * @file packages/api/src/parity/openapi-ingest/source-text.ts
 * @description Reading the CODE side of the drift pin: a repository-relative path and a
 * 1-based line number in, the bytes on that line out.
 *
 * WHY EVERYTHING ELSE GOES THROUGH THIS MODULE. An `x-source` is a promise in a JSON file
 * that a named line of TypeScript still says what the document claims. The promise is only
 * worth anything if the reader resolves it the same way twice, so there is one resolver:
 * relative to the repository root, computed once from `import.meta.url` rather than the
 * ambient cwd, and never from a stored absolute path (a committed absolute path is a path
 * that rots on the next machine).
 *
 * WHAT IT REFUSES TO DO. It does not search for a line that contains the anchor. A shifted
 * line is exactly the drift this suite exists to catch, so "find the nearest line that
 * matches" would turn every pin into a green that proves nothing. A missing file is an
 * error with the path in it, never an empty string.
 *
 * Unit tier: `node:fs` reads of files already in the repository. No child process, no git,
 * no network, no clock.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

/**
 * Absolute repository root, derived from this file's own location.
 *
 * FIVE levels, because this suite lives at `packages/api/src/parity/openapi-ingest/`: the file's
 * directory, then `parity`, `src`, `api`, `packages`, and the root. A wrong count is the worst
 * failure this module can have, because it does not throw — every subsequent `x-source` read
 * simply resolves to a path that does not exist, and a `null`-ish absence reads exactly like a
 * file that was deleted. `locator.test.ts` therefore pins what this constant resolves to
 * instead of trusting the arithmetic.
 */
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");

/**
 * The repository-relative path of one source file, made absolute.
 *
 * @param relative - Path from the repository root, as an `x-source` spells it.
 * @returns The absolute path to read.
 */
export function repoPath(relative: string): string {
  return path.join(REPO_ROOT, relative);
}

/**
 * One source file's whole text.
 *
 * @param relative - Repository-relative path.
 * @returns The file's text, unchanged.
 */
export function readSource(relative: string): string {
  const absolute = repoPath(relative);
  if (!existsSync(absolute)) {
    throw new Error(`x-source names a file that does not exist: ${relative}`);
  }
  return readFileSync(absolute, "utf8");
}

/**
 * One source file, split into lines, each line keeping its own text but not its newline.
 *
 * @param relative - Repository-relative path.
 * @returns The file's lines, 0-indexed here and 1-indexed in every `x-source`.
 */
export function sourceLines(relative: string): readonly string[] {
  return readSource(relative).split("\n");
}

/**
 * The text of one line, or `undefined` when the line is past the end of the file.
 *
 * `undefined` rather than `""` on purpose: a line number one past the end is a different
 * fault from a line whose content changed, and a caller that cannot tell them apart fails
 * with the wrong message.
 *
 * @param relative - Repository-relative path.
 * @param line - 1-based line number, as an `x-source` spells it.
 * @returns The line's text without its newline, or `undefined` past the end of the file.
 */
export function lineAt(relative: string, line: number): string | undefined {
  if (!Number.isInteger(line) || line < 1) return undefined;
  return sourceLines(relative)[line - 1];
}

/**
 * The number of lines a source file has, so a pin can say "line 900 of 902" when it drifts.
 *
 * @param relative - Repository-relative path.
 * @returns The file's line count.
 */
export function lineCount(relative: string): number {
  return sourceLines(relative).length;
}
