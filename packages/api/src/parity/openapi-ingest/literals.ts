/**
 * @file packages/api/src/parity/openapi-ingest/literals.ts
 * @description Reading the members a source construct DECLARES — a union's values, a
 * `Set`'s members, an interface's properties, an object literal's keys — so a pin compares
 * the document against what the code says instead of against a copy written here.
 *
 * WHY A FORWARD SCAN AND NOT A LINE MATCH. Every construct this must read spans lines:
 * `IngestStatus` opens on `types.ts:75` and closes five lines later, `isSettled` opens at
 * `registry.ts:74` and names its four statuses across `:76-79`. An `x-source` names one
 * line, so the cited line is the START and the scan finds the END by the only rule that fits
 * all of them: keep reading until a line ends the statement (`;`) after at least one member
 * has been seen. That is why `SETTLED_INGEST` (three members, one line, ends in `;`) and
 * `isSettled` (zero members on its opening line) both resolve correctly with one rule.
 *
 * WHY THE SCAN IS BOUNDED. An unbounded scan would silently absorb the next construct and
 * report a union that the code does not have. The bound is a line budget, and running out of
 * it is an error rather than a truncated answer.
 *
 * Unit tier: `node:fs` reads. No child process, no git, no network.
 */
import { sourceLines } from "./source-text.js";

/** How far past a cited line a construct may run before the scan gives up. */
const SCAN_BUDGET_LINES = 40;

/** A double- or single-quoted string literal on one line. */
const QUOTED = /"([^"\\]*)"|'([^'\\]*)'/g;

/** An interface or object-literal member name at the current depth. */
const MEMBER = /^\s*(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*:/;

/**
 * The quoted literals on one line, in order.
 *
 * @param text - One line of source.
 * @returns Every single-line string literal's body.
 */
export function quotedOnLine(text: string): readonly string[] {
  return [...text.matchAll(QUOTED)].map((match) => match[1] ?? match[2] ?? "");
}

/**
 * The members a construct starting at `citedLine` declares, read forward to its end.
 *
 * @param file - Repository-relative source file.
 * @param citedLine - The 1-based line the document's `x-source` names.
 * @returns The distinct quoted members, in the order they appear.
 */
export function membersFrom(file: string, citedLine: number): readonly string[] {
  const lines = sourceLines(file);
  const found = new Set<string>();
  for (let index = citedLine - 1; index < lines.length && index < citedLine - 1 + SCAN_BUDGET_LINES; index += 1) {
    const text = lines[index] ?? "";
    for (const literal of quotedOnLine(text)) found.add(literal);
    if (found.size > 0 && /;\s*$/.test(text)) return [...found];
  }
  throw new Error(`${file}:${citedLine} does not name a construct with members within ${SCAN_BUDGET_LINES} lines`);
}

/**
 * The property names an interface or object literal declares, from its opening brace.
 *
 * Comment lines are skipped by construction: `MEMBER` requires an identifier and a colon, and
 * a JSDoc line has neither at its start.
 *
 * @param file - Repository-relative source file.
 * @param citedLine - The 1-based line the document's `x-source` names.
 * @returns The property names, in declaration order.
 */
export function propertyNamesFrom(file: string, citedLine: number): readonly string[] {
  const lines = sourceLines(file).slice(citedLine - 1);
  const names: string[] = [];
  let depth = 0;
  for (const text of lines) {
    if (depth === 1) {
      const name = MEMBER.exec(text)?.[1];
      if (name !== undefined) names.push(name);
    }
    depth += (text.match(/\{/g) ?? []).length - (text.match(/\}/g) ?? []).length;
    if (depth <= 0 && names.length >= 0 && text.includes("}")) break;
  }
  if (names.length === 0) throw new Error(`${file}:${citedLine} declares no properties`);
  return names;
}

/**
 * The keys of the object literal a helper passes to `writeJson(res, 409, …)`.
 *
 * @param file - Repository-relative source file.
 * @param citedLine - The 1-based line the document's `x-source` names for the helper.
 * @returns The body's own top-level keys, in declaration order.
 */
export function writeJsonBodyKeys(file: string, citedLine: number): readonly string[] {
  const lines = sourceLines(file).slice(citedLine - 1);
  const opened = lines.findIndex((text) => /writeJson\(\s*res\s*,\s*409\s*,\s*\{/.test(text));
  if (opened === -1) throw new Error(`${file}:${citedLine} no longer passes an object literal to writeJson(res, 409, …)`);
  const keys: string[] = [];
  let depth = 0;
  for (const text of lines.slice(opened)) {
    if (depth === 1) {
      const key = MEMBER.exec(text)?.[1];
      if (key !== undefined) keys.push(key);
    }
    depth += (text.match(/\{/g) ?? []).length - (text.match(/\}/g) ?? []).length;
    if (depth <= 0) break;
  }
  if (keys.length === 0) throw new Error(`${file}:${citedLine} passes an empty object to writeJson(res, 409, …)`);
  return keys;
}
