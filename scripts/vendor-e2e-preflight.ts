/**
 * @file scripts/vendor-e2e-preflight.ts
 * @description The fail-fast gate `pnpm test:vendor-e2e` runs BEFORE vitest: it refuses to start
 * the billed, real-vendor INGEST lane unless every variable that lane needs is present and usable,
 * unless the dimension switch names both dimensions, unless no database is pinned, and unless every
 * collectable lane file passes the shared import guard.
 *
 * ## The environment comes from ONE dedicated file, and this script loads it too
 *
 * The vitest config loads `./.env.vendor-e2e` by explicit path and never the project `.env`, so the
 * rule `docs/vendor-integration-tests.md` states is INTACT here rather than overridden. This script
 * is step one of the same command, so it loads the SAME file by the SAME literal: a preflight that
 * read the shell while vitest read the file would report on a run it did not gate.
 *
 * ## A file that names a DATABASE is refused, by name
 *
 * The lane's database is the ephemeral pgvector container the run provisions for itself.
 * `DATABASE_URL` outranks the per-run `AKS_DATABASE_URL`
 * (`packages/llmwiki-kg/ts/src/database-url.ts`), so a file naming one would send the graph write,
 * the wiki's writes and the vendored pool to a server this run does not own — and the run is BILLED.
 * {@link DATABASE_PINNING_NAMES} is refused whether the name arrives from the file or from the shell,
 * because the structural guarantee covers no channel if it covers one. The offending NAME is printed;
 * a value never is.
 *
 * That refusal is structural, and structure is not proof: a name this list does not know would still
 * get through. So the lane ALSO asks the server which database it reached before it ingests anything
 * (`test/vendor/ingest-corpus.vendor-e2e.ts`, `expectPerRunDatabase`). Two guards because they fail
 * differently, and the incident they prevent is a billed run writing into the operator's data.
 *
 * ## Why this is a second script and not a `REQUIRED_VARS` edit
 *
 * `scripts/vendor-preflight.ts` guards the JEV CONTRACT suite and the graph e2e, which need exactly
 * two variables because nothing else on their path resolves a provider. This lane drives the whole
 * ingest, so it needs the CHAT and EMBEDDING configuration and the dimension switch too. Widening the
 * shared list would make `test:vendor` demand provider variables it never reads, and a preflight that
 * refuses a runnable suite is the same defect as one that passes an unrunnable one, pointing the
 * other way. The two lists answer two different questions, so they are two lists — while the IMPORT
 * GUARD is shared, because both scripts must ask exactly the same question about a file's imports.
 *
 * ## The switch is checked by VALUE, and it is the only one
 *
 * `LLMWIKI_CONTRADICTION_ENGINE` is required to be the literal `1` because `contradictionRuntime`
 * answers `undefined` for every other value: a run under any other value would ingest, compile and
 * lint with no engine and report a clean pass over a judgement that never happened. `EMBEDDING_DIM`
 * is checked as a SHAPE — a plain positive integer — because it sizes a column created once, and a
 * wrong width fails deep inside a write with a message no operator can act on. Both print a verdict
 * and never the value.
 *
 * ## Not a test, on purpose
 *
 * The filename does not end in `.test.ts`, so it matches neither the default vitest `include` nor
 * `scripts/test-partition.ts`, which enumerates `*.test.ts` under its `TEST_ROOTS`. It runs from
 * `package.json` and nowhere else.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { config as loadDotenv } from "dotenv";

import { guardFindings, guardMessage, isSet } from "./vendor-preflight-guards.ts";

/**
 * The ONE environment file this lane reads, spelled exactly as the vitest config spells it.
 *
 * Relative to the repository root, which is the working directory every `pnpm` script runs in. Never
 * the project `.env`: that name is not mentioned by this script anywhere it could be resolved.
 */
const VENDOR_E2E_ENV_FILE = "./.env.vendor-e2e";

/** The dimension switch this lane needs to name both dimensions. */
const DIMENSIONS_SWITCH_VAR = "LLMWIKI_DIMENSIONS";

/** The two dimensions this lane drives. */
const REQUIRED_DIMENSIONS: readonly string[] = ["wiki", "kg"];

/** The embedding width: a column type, so it is a positive integer or it is nothing. */
const EMBEDDING_DIM_VAR = "EMBEDDING_DIM";

/** A plain positive integer: digits only, no sign, no unit, no decimal point. */
const POSITIVE_INTEGER = /^[1-9][0-9]*$/;

/**
 * Variable names that would pin a database server, and are therefore refused.
 *
 * Two families, both refused for the same reason: the URLs this repository resolves (`DATABASE_URL`
 * first, `AKS_DATABASE_URL` second, plus the two test resolvers), and libpq's own five, which no
 * client here reads but which pin a server for anything that does. Deliberately a list rather than a
 * clever rule: the lane's own server check is what covers what this list cannot know.
 */
const DATABASE_PINNING_NAMES: ReadonlySet<string> = new Set([
  "DATABASE_URL",
  "AKS_DATABASE_URL",
  "AKS_TEST_DATABASE_URL",
  "LLMWIKI_TEST_DATABASE_URL",
  "POSTGRES_URL",
  "POSTGRES_HOST",
  "PGHOST",
  "PGPORT",
  "PGDATABASE",
  "PGUSER",
  "PGPASSWORD",
]);

/** One `NAME=` or `export NAME=` declaration, which is all this script reads out of the file. */
const DECLARED_NAME = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;

/** One variable this lane cannot run without. */
interface RequiredVar {
  /** The variable name, which is not a secret. */
  readonly name: string;
  /** What cannot run while this variable is absent or unusable. */
  readonly integration: string;
  /** The only value that satisfies a switch; absent for a credential. */
  readonly enabledValue?: string;
  /** A shape a non-credential variable must match; absent for a credential. */
  readonly pattern?: RegExp;
}

/**
 * Variables this lane cannot run without, with the integration each one unlocks.
 *
 * Every entry is a NAME this lane's own path reads. None is compared against its value except the two
 * whose value is a documented literal (the engine's enabling `1`) or a documented shape (the width).
 */
const REQUIRED_VARS: readonly RequiredVar[] = [
  {
    name: "TYPESAFE_API_KEY",
    integration: "the engine's decision calls, which the ingest's post-commit assessment makes",
  },
  {
    name: "LLMWIKI_CONTRADICTION_ENGINE",
    integration: "the engine's runtime, which answers undefined for every value but 1",
    enabledValue: "1",
  },
  { name: "LLMWIKI_PROVIDER", integration: "the wiki dimension's chat and embedding provider resolution" },
  { name: DIMENSIONS_SWITCH_VAR, integration: "the wiki compile AND the graph write in one ingest" },
  {
    name: EMBEDDING_DIM_VAR,
    integration: "the embedding column this run writes, which is sized once and never altered",
    pattern: POSITIVE_INTEGER,
  },
  { name: "LLMWIKI_EMBEDDING_MODEL", integration: "the embedding model the wiki resolves and the graph bridges from" },
];

/**
 * Credentials, where ONE of the group satisfies the chat and embedding surfaces together.
 *
 * Presence-only and provider-agnostic on purpose: which member a run needs depends on
 * `LLMWIKI_PROVIDER`, whose value this script never reads. Insisting on a named member would refuse a
 * configuration that runs.
 */
const ANY_OF_VARS: readonly string[] = ["OPENAI_EMBEDDINGS_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"];

/** Variables with a documented default, reported as defaulted or configured and never echoed. */
const OPTIONAL_VARS: readonly string[] = [
  "LLMWIKI_MODEL",
  "OPENAI_EMBEDDINGS_BASE_URL",
  "OPENAI_BASE_URL",
  "LLMWIKI_JEV_BASE_URL",
  "LLMWIKI_JEV_MODEL",
  "LLMWIKI_CONTRADICTION_MAX_PAIRS",
];

/** The exit code for missing or unusable environment. `2` is "usage/config", not "test failed". */
const EXIT_MISSING_CREDENTIAL = 2;

/** Where this lane's collectable files live, relative to the repository root. */
const LANE_SUITE_DIR = "test/vendor";

/** The lane's file extension, spelled once: the same suffix the config globs. */
const LANE_SUITE_SUFFIX = ".vendor-e2e.ts";

/** The name every refusal from this script starts with. */
const LABEL = "vendor-e2e-preflight";

/**
 * True when this entry's requirement is NOT met.
 *
 * Three checks at most, each of which answers one question: is it there, is it a switch that says on,
 * is it a value of the declared shape. Never reads a credential's value into anything but a boolean.
 *
 * @param entry - The required variable.
 * @param env - The environment to read.
 * @returns Whether this variable blocks the run.
 */
function unsatisfied(entry: RequiredVar, env: NodeJS.ProcessEnv): boolean {
  if (!isSet(env, entry.name)) return true;
  return violatesDeclaredValue(entry, (env[entry.name] ?? "").trim());
}

/**
 * True when a present value contradicts what its entry declares about it.
 *
 * Two questions, and an entry declares at most one: a SWITCH names the only value that counts, a
 * SHAPE names a pattern. A credential declares neither, so any non-blank value satisfies it.
 *
 * @param entry - The required variable.
 * @param value - Its trimmed value; never printed, never stored.
 * @returns Whether the value is unusable.
 */
function violatesDeclaredValue(entry: RequiredVar, value: string): boolean {
  if (entry.enabledValue !== undefined) return value !== entry.enabledValue;
  if (entry.pattern !== undefined) return !entry.pattern.test(value);
  return false;
}

/**
 * The line naming one offending variable, absent or unusable.
 *
 * @param entry - The required variable.
 * @param env - The environment to read, for presence only.
 * @returns One report line naming the exact variable.
 */
function missingLine(entry: RequiredVar, env: NodeJS.ProcessEnv): string {
  if (!isSet(env, entry.name)) return `  missing: ${entry.name}`;
  if (entry.enabledValue !== undefined) return `  unusable: ${entry.name} (must be the literal ${entry.enabledValue})`;
  return `  unusable: ${entry.name} (must be a plain positive integer; the value was not printed)`;
}

/**
 * The refusal written for missing or unusable environment.
 *
 * @param missing - The offending entries.
 * @param env - The environment to read, for presence only.
 * @returns The multi-line refusal written to stderr.
 */
function missingMessage(missing: readonly RequiredVar[], env: NodeJS.ProcessEnv): string {
  return [
    `${LABEL}: REFUSING to start the real-vendor ingest lane — required environment is missing.`,
    ...missing.map((entry) => missingLine(entry, env)),
    "",
    `cannot run: ${missing.map((entry) => entry.integration).join("; ")}`,
    "the lane would otherwise ingest nothing it could judge, or judge nothing it ingested, and exit 0 —",
    "which is exactly what this opt-in command exists to prevent.",
    `the file this command reads: ${VENDOR_E2E_ENV_FILE} (names are looked for there and in the shell)`,
    "set the variable(s) named above and re-run `pnpm test:vendor-e2e`.",
    "(no credential value was read, printed or compared by this check; a switch is compared",
    "against its documented enabling literal, and a shape against a digits-only pattern)",
  ].join("\n");
}

/**
 * The variable NAMES a dotenv-style file declares, comments and blanks skipped.
 *
 * Presence-only by construction: the regex stops at the name, so nothing after the `=` is captured.
 *
 * @param text - The file's contents.
 * @returns Every name the file assigns, in file order.
 */
function declaredNames(text: string): readonly string[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const match = DECLARED_NAME.exec(line.trim());
    return match === null ? [] : [match[1] as string];
  });
}

/**
 * The database-pinning names the lane's own file declares.
 *
 * @param root - Repository root.
 * @returns The offending names, empty when the file names none or does not exist.
 */
function pinnedInFile(root: string): readonly string[] {
  const file = path.join(root, VENDOR_E2E_ENV_FILE);
  if (!existsSync(file)) return [];
  return declaredNames(readFileSync(file, "utf8")).filter((name) => DATABASE_PINNING_NAMES.has(name));
}

/**
 * The database-pinning names the SHELL carries, minus the ones the file already named.
 *
 * A shell export pins a server exactly as well as a file does, so the container guarantee has to
 * cover both channels or it covers neither.
 *
 * @param env - The environment after the lane's own file has been loaded into it.
 * @param fromFile - The names the file already reported, so none is reported twice.
 * @returns The offending names, empty when the shell names none.
 */
function pinnedInShell(env: NodeJS.ProcessEnv, fromFile: readonly string[]): readonly string[] {
  return [...DATABASE_PINNING_NAMES].filter((name) => !fromFile.includes(name) && isSet(env, name));
}

/**
 * The refusal written when this run would carry a pinned database.
 *
 * @param pinned - The refused names, with the channel each arrived through.
 * @returns The multi-line refusal for stderr.
 */
function pinnedMessage(pinned: ReadonlyArray<{ name: string; source: string }>): string {
  return [
    `${LABEL}: REFUSING to start — this run would carry a pinned database.`,
    ...pinned.map((entry) => `  pinned: ${entry.name} (from ${entry.source})`),
    "",
    "the lane's database is the ephemeral pgvector testcontainer the run provisions for itself;",
    "a pinned database makes this BILLED run write somewhere it does not own, and DATABASE_URL",
    "outranks the per-run connection string the test chain publishes",
    "(packages/llmwiki-kg/ts/src/database-url.ts).",
    `remove the name(s) above from ${VENDOR_E2E_ENV_FILE} and from this shell, then re-run.`,
    "(the NAME is printed, and no value ever is: a pinned host is a configuration fact, not a secret)",
  ].join("\n");
}

/** The dimension names `LLMWIKI_DIMENSIONS` enables, lowercased, in the order it lists them. */
function enabledDimensions(env: NodeJS.ProcessEnv): readonly string[] {
  return (env[DIMENSIONS_SWITCH_VAR] ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name !== "");
}

/**
 * The refusal written when the dimension switch does not name both dimensions, or `undefined`.
 *
 * @param env - The environment to read.
 * @returns The refusal, or `undefined` when both dimensions are enabled.
 */
function dimensionsRefusal(env: NodeJS.ProcessEnv): string | undefined {
  const enabled = enabledDimensions(env);
  if (REQUIRED_DIMENSIONS.every((dimension) => enabled.includes(dimension))) return undefined;
  return [
    `${LABEL}: REFUSING to start — the dimension switch does not enable both dimensions.`,
    `  ${DIMENSIONS_SWITCH_VAR} enables: ${enabled.join(", ") || "(nothing)"}`,
    `  this lane needs: ${REQUIRED_DIMENSIONS.join(" and ")}`,
    "one dimension alone would let every assertion about the other pass over a run it never joined.",
  ].join("\n");
}

/**
 * The refusal written when a lane file's imports cannot be cleared, or `undefined`.
 *
 * @param root - Repository root.
 * @returns The refusal, or `undefined` when every collectable lane file passes the guard.
 */
function guardRefusal(root: string): string | undefined {
  const findings = guardFindings(root, LANE_SUITE_DIR, LANE_SUITE_SUFFIX);
  return findings.length === 0 ? undefined : guardMessage(LABEL, findings);
}

/**
 * The first refusal this environment and tree earn, in the order an operator should read them.
 *
 * @param root - Repository root.
 * @param env - The environment to read.
 * @returns The refusal text, or `undefined` when the lane may run.
 */
function refusalOf(root: string, env: NodeJS.ProcessEnv): string | undefined {
  const fromFile = pinnedInFile(root);
  const pinned = [
    ...fromFile.map((name) => ({ name, source: VENDOR_E2E_ENV_FILE })),
    ...pinnedInShell(env, fromFile).map((name) => ({ name, source: "the shell this command was started from" })),
  ];
  if (pinned.length > 0) return pinnedMessage(pinned);
  const missing = REQUIRED_VARS.filter((entry) => unsatisfied(entry, env));
  if (missing.length > 0) return missingMessage(missing, env);
  return dimensionsRefusal(env) ?? guardRefusal(root);
}

/**
 * Runs the preflight and returns the exit code to use.
 *
 * @param root - Repository root.
 * @param env - The environment to read.
 * @returns `0` when the lane may run, `2` on any refusal.
 */
function preflight(root: string, env: NodeJS.ProcessEnv): number {
  const refusal = refusalOf(root, env);
  if (refusal === undefined) return 0;
  process.stderr.write(`${refusal}\n`);
  return EXIT_MISSING_CREDENTIAL;
}

/** The success report: names, never values, and only facts an operator can act on. */
function successReport(env: NodeJS.ProcessEnv): string {
  return [
    `${LABEL}: OK — ${REQUIRED_VARS.map((entry) => `${entry.name} ok`).join(", ")} (no value printed)`,
    `  environment file: ${VENDOR_E2E_ENV_FILE} (never the project .env)`,
    "  database: none pinned — the lane's database is the per-run testcontainer",
    `  credentials: ${ANY_OF_VARS.map((name) => `${name} ${isSet(env, name) ? "present" : "absent"}`).join(", ")}`,
    `  dimensions enabled: ${enabledDimensions(env).join(", ")}`,
    `  ${EMBEDDING_DIM_VAR}: plain positive integer (value not printed)`,
    ...OPTIONAL_VARS.map(
      (name) => `  optional: ${name} ${isSet(env, name) ? "configured (value not printed)" : "using default"}`,
    ),
    `${LABEL}: starting the real-vendor ingest lane (every provider call is billed; maxWorkers 1, fileParallelism off).`,
  ].join("\n");
}

/**
 * Entry point: report, refuse or hand over to vitest.
 *
 * The key surviving to the end of this function is asserted rather than assumed: the presence check
 * already passed, so a key that disappeared since is a mutation by an import, not a missing variable.
 *
 * @returns Nothing; sets `process.exitCode`.
 */
function main(): void {
  const root = process.cwd();
  // The SAME file the vitest config loads, by the same literal. The project `.env` is never named.
  loadDotenv({ path: VENDOR_E2E_ENV_FILE, quiet: true });
  const code = preflight(root, process.env);
  if (code !== 0) {
    process.exitCode = code;
    return;
  }
  if (!isSet(process.env, "TYPESAFE_API_KEY")) {
    process.stderr.write(
      `${LABEL}: REFUSING to start — TYPESAFE_API_KEY was present and is now ABSENT in this process,\n` +
        "so something imported the provider environment module that deletes it (extraction-provider-env.ts:54).\n",
    );
    process.exitCode = EXIT_MISSING_CREDENTIAL;
    return;
  }
  process.stdout.write(`${successReport(process.env)}\n`);
  process.exitCode = 0;
}

main();
