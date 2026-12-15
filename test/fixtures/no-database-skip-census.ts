/**
 * @file test/fixtures/no-database-skip-census.ts
 * @description The scanner behind the no-database skip census (T18, T18b of
 * `odd/tasks/wiki-topology-flip.md`): find every `.skipIf(` call in one source file whose condition
 * gates on database reachability, so a census can count them per collected file.
 *
 * ## Why the scanner lives here and not beside the census
 *
 * The census that consumes this module is a PIN and lives in
 * `test/dimensions/wiki-projection-sole-writer.test.ts`, next to the other repository-wide text
 * census. Its file was already at 368 of the 399 non-comment lines `max-lines` allows, and a scanner
 * written into that headroom would have been written to fit a budget rather than to be read. The
 * first version of it was exactly that, and `fallow audit` measured the cost: three functions over
 * the complexity thresholds. A `fallow-ignore-next-line` directive would have bought the same room
 * at a worse price — a suppression in reviewed material outlives the reason for it — so the scanner
 * moved out instead and every help measured here is a smaller function, not a silenced finding.
 *
 * A fixture module is NOT collected by the runner (`vitest`'s default `include` is test-shaped and
 * this file is not), so the population the census measures is unchanged by the move, and the module
 * is free to be large enough to be legible.
 *
 * ## The forms this SEES
 *
 *  1. the literal form — `.skipIf(!harness.reachable)` on any receiver (`it`, `test`, `describe`, or
 *     an alias of one) and any negation of a `.reachable` property: `!env.reachable`,
 *     `!provisionEnvStack(...).reachable`;
 *  2. the same predicate spelled through an identifier the file binds itself — the
 *     `const { db, reachable } = harness` shape `test/resolver-emission.test.ts` uses — because each
 *     `const` binding is substituted into the condition before it is judged, transitively and to a
 *     depth of three;
 *  3. a call to a reachability probe by that name, e.g. `skipIf(!(await wikiReachable("label")))`,
 *     because the substituted condition carries `reachable` in any casing;
 *  4. a gate spelled `it.skipIf` as well as `test.skipIf` and `describe.skipIf`: the receiver is not
 *     part of the pattern, only the `.skipIf(` call is.
 *
 * COMMENTS ARE STRIPPED before the scan — by the shared {@link stripComments}, so that the blanking
 * rule is the one the repository's other grep gates use, not a second copy of it — and prose about
 * the shape is therefore not a use of the shape. A census that counted the doc blocks explaining
 * the defect would forbid writing the defect down.
 *
 * ## The forms this CANNOT see, declared rather than implied
 *
 *  - a condition computed AWAY from its binding: `describe.skipIf(skipped !== "")` in
 *    `test/compile-pending-embeddings-resolved.test.ts` and
 *    `test/compile-candidate-seam-resolved.test.ts`, where `skipped` comes from a probe helper this
 *    scan cannot follow;
 *  - a computed alias of the GATE rather than of its condition: a `const dbIt = it.skipIf(...)`, a
 *    helper that wraps that call and is invoked under another name, or `it.skip` chosen by a ternary
 *    on reachability — none of those contains a `.skipIf(` call site at all;
 *  - reachability spelled without the word: `skipIf(!up)`, `skipIf(probe() === false)`;
 *  - a `//` inside a regex literal truncates the rest of that line, which could hide a site on it.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { stripComments } from "./strip-comments.js";

/**
 * The repository root, derived from this file's location (`test/fixtures/`).
 *
 * `path`, not `new URL("../..", import.meta.url)`: fallow reads a `new URL` base string as a module
 * specifier and the audit reports it as an unresolved import — see `docs/fallow-gates.md`.
 */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** One no-database skip site: where it is, and the condition it gates on, collapsed to one line. */
export interface SkipSite {
  /** 1-based line of the `.skipIf(` call. */
  readonly line: number;
  /** The condition as written, whitespace collapsed. */
  readonly condition: string;
}

/** The call shape every one of the forms above contains. */
const SKIP_GATE = /\.skipIf\s*\(/g;

/** The word a database-reachability condition carries, in any casing. */
const REACHABILITY = /reachable/i;

/** A plain `const x = <init>`: the bound name, then what it was bound to. */
const PLAIN_BINDING = /\bconst\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*([^;\n]+)/g;

/** A destructuring `const { a, b: c } = <init>`: the pattern's entries, then its initializer. */
const DESTRUCTURED_BINDING = /\bconst\s*\{([^}]*)\}\s*(?::[^=\n]+)?=\s*([^;\n]+)/g;

/**
 * A quoted literal as ONE token, or a single bracket, matched only at the position given by
 * `lastIndex` (the `y` flag). Quoted literals are alternatives ahead of the brackets so a bracket
 * inside a string is consumed as part of that string and can never move the depth.
 */
const TOKEN = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[([{]|[)\]}]/y;

/** The brackets that open a nested group, and the ones that close it. */
const OPENERS = "([{";
const CLOSERS = ")]}";

/**
 * A synthetic call site, `it.skipIf(<condition>)("a", () => {})`.
 *
 * Exported so the reach cases can exercise the scanner without a COLLECTED file spelling the shape
 * it censuses: a probe written into the pin would make the census report its own host.
 *
 * @param condition - The gate's condition, verbatim.
 * @param receiver - The receiver to spell the gate on, `it` by default.
 */
export function skipGateCall(condition: string, receiver = "it"): string {
  return `${receiver}.skipIf(${condition})("a", () => {});`;
}

/** A condition on one line, so a failure names it without a newline in the middle. */
function collapsed(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Escape a word for a `RegExp`, so the `$` of an identifier cannot break the pattern. */
function escapedForPattern(word: string): string {
  return word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The 1-based line of one offset, which is what a failure has to name. */
function lineOf(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

/**
 * The text of the first argument of the call whose `(` ends at `from`, quotes respected.
 *
 * The loop consumes one TOKEN at a time and falls back to a single character only where nothing
 * token-shaped starts, so "is this character a bracket?" is asked once per bracket instead of once
 * per character. An unterminated group yields everything to the end of the text, which is the loud
 * direction: the condition is then judged on more text than it holds, never on less.
 *
 * @param text - Comment-stripped source.
 * @param from - The offset just past the call's opening parenthesis.
 */
function firstArgumentOf(text: string, from: number): string {
  let depth = 1;
  let index = from;
  while (index < text.length) {
    TOKEN.lastIndex = index;
    const match = TOKEN.exec(text);
    if (match === null) {
      index += 1;
      continue;
    }
    index = TOKEN.lastIndex;
    const token = match[0];
    if (OPENERS.includes(token)) {
      depth += 1;
      continue;
    }
    if (!CLOSERS.includes(token)) continue;
    depth -= 1;
    if (depth === 0) return collapsed(text.slice(from, index - 1));
  }
  return collapsed(text.slice(from));
}

/** The name an entry of a destructuring pattern binds, ignoring a default and a rename's source. */
function destructuredName(entry: string): string {
  return (entry.split("=")[0] ?? "").split(":").pop()?.trim() ?? "";
}

/**
 * The bindings one destructuring pattern states, each bound to `<initializer>.<name>`.
 *
 * @param pattern - The text between the braces, `a, b: alias = 1` for example.
 * @param initializer - The text the pattern destructures.
 */
function destructuredBindings(
  pattern: string,
  initializer: string,
): readonly (readonly [string, string])[] {
  return pattern
    .split(",")
    .map(destructuredName)
    .filter((name) => name !== "")
    .map((name) => [name, `${initializer}.${name}`] as const);
}

/** What each `const` in one file binds: `x` to its initializer, `{ x }` to `<initializer>.x`. */
function bindingsOf(text: string): ReadonlyMap<string, string> {
  const bindings = new Map<string, string>();
  for (const match of text.matchAll(PLAIN_BINDING)) {
    bindings.set(match[1] ?? "", (match[2] ?? "").trim());
  }
  for (const match of text.matchAll(DESTRUCTURED_BINDING)) {
    for (const [name, value] of destructuredBindings(match[1] ?? "", (match[2] ?? "").trim())) {
      bindings.set(name, value);
    }
  }
  return bindings;
}

/** One round of substitution: every bound identifier in `source` replaced by what it stands for. */
function expandOnce(bindings: ReadonlyMap<string, string>, source: string): string {
  let expanded = source;
  for (const [name, value] of bindings) {
    expanded = expanded.replace(new RegExp(`\\b${escapedForPattern(name)}\\b`, "g"), `(${value})`);
  }
  return expanded;
}

/**
 * A condition with every identifier the file binds substituted for what it was bound to.
 *
 * Up to three rounds, stopping as soon as a round changes nothing: a binding may be spelled through
 * another binding, and a chain longer than three is not followed.
 *
 * @param text - Comment-stripped source.
 * @param condition - The condition as it appears in the call.
 */
function substituted(text: string, condition: string): string {
  const bindings = bindingsOf(text);
  let current = condition;
  for (let round = 0; round < 3; round += 1) {
    const next = expandOnce(bindings, current);
    if (next === current) break;
    current = next;
  }
  return current;
}

/** Every `.skipIf(` call in one comment-stripped source, with its condition, unfiltered. */
function skipCallSites(code: string): readonly SkipSite[] {
  return [...code.matchAll(SKIP_GATE)].map((match) => ({
    line: lineOf(code, match.index),
    condition: firstArgumentOf(code, match.index + match[0].length),
  }));
}

/**
 * Every skip site in one file whose condition gates on database reachability.
 *
 * @param text - One file's contents, comments and all.
 */
export function noDatabaseSkips(text: string): readonly SkipSite[] {
  const code = stripComments(text);
  return skipCallSites(code).filter((site) => REACHABILITY.test(substituted(code, site.condition)));
}

/**
 * Every file the RUNNER collects, as repository-relative POSIX paths.
 *
 * The universe comes from `vitest` and not from a walk, for the reason
 * `test/package-selection-union.test.ts:216-224` gives about its own population: the census has to
 * answer for exactly the files a real run would execute, including whatever the config excludes.
 */
function collectedTestFiles(): readonly string[] {
  const raw = execFileSync("corepack", ["pnpm", "exec", "vitest", "list", "--filesOnly", "--json"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return (JSON.parse(raw) as { file: string }[]).map((entry) =>
    relative(REPO_ROOT, entry.file).split(sep).join("/"),
  );
}

/**
 * The census, taken once per call: every no-database skip site of every collected file, keyed by
 * that file. Files with no site are absent from the map, so an entry's presence means "this file
 * carries the shape" and never "this file was read".
 */
export function censusOfCollectedTests(): ReadonlyMap<string, readonly SkipSite[]> {
  const census = new Map<string, readonly SkipSite[]>();
  for (const file of collectedTestFiles()) {
    const sites = noDatabaseSkips(readFileSync(join(REPO_ROOT, file), "utf8"));
    if (sites.length > 0) census.set(file, sites);
  }
  return census;
}
