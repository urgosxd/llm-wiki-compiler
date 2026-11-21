/**
 * @file The structural pin: ONE resolver, and no other source file re-spelling the
 * database-URL precedence.
 *
 * A behavioural test cannot catch a second copy being written next month — by the time
 * a second copy disagrees, both copies return a perfectly good string and only a
 * production incident says which one was wrong. So this gate reads the source tree
 * itself: outside the reviewed allow-list below, no module may name `DATABASE_URL` or
 * `AKS_DATABASE_URL` as a literal or read one off an environment object.
 *
 * ## Scope: the set that actually resolves a database URL
 *
 * Every tree that answers "which database" — the wiki dimension and the lock, the KG
 * package that owns the resolver, the API layer that joins both, and `scripts/`. A pin
 * over one file, or over a directory chosen by convenience, would pass while the copy
 * it was written for lives one level away.
 *
 * ## What it deliberately does NOT flag
 *
 * Property reads of an ALREADY-RESOLVED value — `config.DATABASE_URL`,
 * `kgConfig.DATABASE_URL`, `DATABASE_URL_ENV_VARS.join(" / ")` — are the result of the
 * one resolution, not a second copy of it. Flagging those would force the allow-list to
 * grow until the pin meant nothing, so the matchers name the two env objects (`env`,
 * `process.env`) and exact string literals, and a negative control below proves it.
 *
 * ## Why comments are stripped
 *
 * A docstring explaining WHY the precedence is centralised must name it. Prose is
 * blanked before matching (strings are kept verbatim), so the explanation survives
 * while a name smuggled through a string cannot.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { stripComments } from "./fixtures/strip-comments.js";

/** Repository root, from this file's own location. */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Every source tree that resolves a database URL, repository-relative. */
const SCAN_ROOTS: readonly string[] = [
  "packages/wiki/src",
  "packages/llmwiki-kg/ts/src",
  "packages/api/src",
  "packages/foundation/src",
  "scripts",
];

/**
 * The pin's own file name, skipped by path.
 *
 * This file necessarily names the literals it hunts, so a walk that ever covers
 * `test/` would find its own definitions and report itself. Excluding it by path is
 * the only way the pin can scan a tree that contains it.
 */
const PIN_FILE = path.basename(fileURLToPath(import.meta.url));

/**
 * Where a direct read of one of the two names is reviewed and accepted.
 *
 * Four entries, each a different question, and no entry is "this file is convenient".
 */
const ALLOWED: readonly { readonly file: string; readonly reason: string }[] = [
  {
    file: "packages/llmwiki-kg/ts/src/database-url.ts",
    reason: "THE resolver: the precedence is declared here once, as an ordered list of names",
  },
  {
    file: "packages/wiki/src/dimensions/activation.ts",
    reason: "the wiki seam: republishes the names so wiki-side refusals can quote them; it resolves nothing itself",
  },
  {
    file: "packages/api/src/graph-dsn-harness.ts",
    reason: "hermetic test-env save/clear/restore for the graph-DSN probes; it sets and restores, never resolves",
  },
  {
    file: "scripts/schema-parity-check.ts",
    reason:
      "ALLOW-LISTED GAP, not an approval: it names DATABASE_URL as the psql target and declares no " +
      "precedence PAIR, so it cannot disagree about which of two names wins - but it is also blind to " +
      "AKS_DATABASE_URL, so a deployment that sets only the fallback gets 'schema parity needs a " +
      "connection' from a database that is in fact configured",
  },
];

/** The allow-list as a set, so the per-file check is a lookup rather than a scan. */
const ALLOWED_FILES: ReadonlySet<string> = new Set(ALLOWED.map((entry) => entry.file));

/** A string literal whose entire value is one of the names: a declaration or an argument. */
const NAME_LITERAL = /(["'`])(?:AKS_)?DATABASE_URL\1/;

/** A property read off an environment object: `env.DATABASE_URL`, `process.env.AKS_DATABASE_URL`. */
const ENV_PROPERTY_READ = /(?:\bprocess\.env|\benv)\.(?:AKS_)?DATABASE_URL\b/;

/** A bracketed environment read: `env["DATABASE_URL"]`, `process.env['AKS_DATABASE_URL']`. */
const ENV_INDEX_READ = /(?:\bprocess\.env|\benv)\[\s*(["'`])(?:AKS_)?DATABASE_URL\1\s*\]/;

/** Every shape a direct read can take, checked per line. */
const MATCHERS: readonly RegExp[] = [NAME_LITERAL, ENV_PROPERTY_READ, ENV_INDEX_READ];

/** Every recursive `.ts` file under `dir`, as repository-relative POSIX paths. */
function listSources(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.endsWith(".ts") &&
        !entry.name.endsWith(".test.ts") &&
        entry.name !== PIN_FILE,
    )
    .map((entry) => path.relative(REPO_ROOT, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));
}

/** The population this pin actually reads: every scanned source file, repository-relative. */
const SOURCES: readonly string[] = SCAN_ROOTS.flatMap((root) => listSources(path.join(REPO_ROOT, root))).sort();

/** The 1-based lines of `source` where a name is read directly, comments excluded. */
function directNameReads(source: string): number[] {
  const hits: number[] = [];
  stripComments(source)
    .split("\n")
    .forEach((line, index) => {
      if (MATCHERS.some((matcher) => matcher.test(line))) hits.push(index + 1);
    });
  return hits;
}

describe("one resolver, and no second copy of its precedence", () => {
  it("scans the population it claims: every tree that resolves a database URL", () => {
    // A broken walk would otherwise make this pin pass by scanning nothing, and a
    // silently stale allow-list would make it pass while reading the wrong tree.
    expect(SOURCES.length).toBeGreaterThan(500);
    expect(SOURCES).toContain("packages/wiki/src/utils/lock.ts");
    expect(SOURCES).toContain("scripts/link-candidates-db.ts");
    expect(SOURCES).toContain("packages/llmwiki-kg/ts/src/database-url.ts");
    for (const entry of ALLOWED) expect(SOURCES).toContain(entry.file);
  });

  it("reports every direct read of a database-URL name outside the reviewed allow-list", () => {
    const offenders = SOURCES.filter((file) => !ALLOWED_FILES.has(file)).flatMap((file) =>
      directNameReads(readFileSync(path.join(REPO_ROOT, file), "utf8")).map((line) => `${file}:${line}`),
    );

    expect(offenders).toEqual([]);
  });

  it("does not flag an already-resolved read, and does flag a direct one", () => {
    // Negative control: results of the one resolution, not copies of it.
    expect(directNameReads("const url = kgConfig.DATABASE_URL;")).toEqual([]);
    expect(directNameReads("const url = config.DATABASE_URL;")).toEqual([]);
    expect(directNameReads('const names = DATABASE_URL_ENV_VARS.join(" / ");')).toEqual([]);

    // Positive control: the three shapes of a second copy.
    expect(directNameReads('const VAR = "AKS_DATABASE_URL";')).toEqual([1]);
    expect(directNameReads('const url = process.env.DATABASE_URL;')).toEqual([1]);
    expect(directNameReads('const url = env["DATABASE_URL"];')).toEqual([1]);
  });
});
