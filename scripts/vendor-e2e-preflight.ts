/**
 * @file scripts/vendor-e2e-preflight.ts
 * @description The fail-fast gate `pnpm test:vendor-e2e` runs BEFORE vitest: it refuses to start
 * the billed, real-vendor INGEST lane unless every variable that lane needs is present and usable,
 * unless the dimension switch names both dimensions, unless no database is pinned, and unless every
 * collectable lane file passes the shared import guard.
 *
 * ## The environment arrives ALREADY BUILT, and this script inspects only that
 *
 * `scripts/vendor-e2e-run.sh` is the single entry: it sources one file inside a subshell, strips
 * every database name, and only then reaches this script. So there is ONE channel — the effective
 * environment — and this check reads exactly what vitest will inherit. Two consequences:
 *
 *  - nothing here loads a file. A preflight that read a different source than the run would gate a
 *    run it did not start, which is the same defect as passing one it never checked.
 *  - a database name found HERE means something re-exported it after the wrapper stripped it — a
 *    caller's own shell, a CI job, a wrapper of a wrapper. That is exactly the shape worth refusing,
 *    and it is why the check stayed while the file scan went.
 *
 * ## A database name in the ENVIRONMENT is refused, by name
 *
 * The lane's database is the ephemeral pgvector container the run provisions for itself.
 * `DATABASE_URL` outranks the per-run `AKS_DATABASE_URL`
 * (`packages/llmwiki-kg/ts/src/database-url.ts`), so a run carrying one would send the graph write,
 * the wiki's writes and the vendored pool to a server this run does not own — and the run is BILLED.
 * {@link DATABASE_PINNING_NAMES} is refused in the environment this script inherits, which after the
 * wrapper's `unset` is the only place such a name could still be. The offending NAME is printed; a
 * value never is.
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

import { readFileSync } from "node:fs";
import path from "node:path";

import { guardFindings, guardMessage, isSet } from "./vendor-preflight-guards.ts";

/** The dimension switch this lane needs to name both dimensions. */
const DIMENSIONS_SWITCH_VAR = "LLMWIKI_DIMENSIONS";

/** The two dimensions this lane drives. */
const REQUIRED_DIMENSIONS: readonly string[] = ["wiki", "kg"];

/** The embedding width: a column type, so it is a positive integer or it is nothing. */
const EMBEDDING_DIM_VAR = "EMBEDDING_DIM";

/** A plain positive integer: digits only, no sign, no unit, no decimal point. */
const POSITIVE_INTEGER = /^[1-9][0-9]*$/;

/**
 * libpq's own five names and the two test resolvers, refused beside the resolver's own pair.
 *
 * THEY ARE A DIFFERENT FAMILY AND THEY STAY LITERALS. No client on this path reads them, so they cannot
 * drift from a resolver they do not share; what they do is pin a server for anything that does. The two
 * PRECEDENCE names are deliberately ABSENT: they are read from the resolver's own export at run time,
 * because spelling them here would be the second copy `test/database-url-resolver-scope.test.ts` exists
 * to forbid — and that gate is right.
 */
const LIBPQ_AND_TEST_NAMES: readonly string[] = [
  "AKS_TEST_DATABASE_URL",
  "LLMWIKI_TEST_DATABASE_URL",
  "POSTGRES_URL",
  "POSTGRES_HOST",
  "PGHOST",
  "PGPORT",
  "PGDATABASE",
  "PGUSER",
  "PGPASSWORD",
];

/** The resolver module whose own export declares the precedence names. See {@link resolverNames}. */
const RESOLVER_MODULE = "packages/llmwiki-kg/ts/src/database-url.ts";

/** A refusal this script raises rather than writes, so the exit code path is shared. */
class PreflightRefusal extends Error {}

/**
 * The resolver's own precedence list, read from its source at run time.
 *
 * ## Why the file is READ instead of imported
 *
 * `packages/llmwiki-kg/ts/src/database-url.ts` declares the names ONCE (`database-url.ts:73`), and the
 * wiki seam republishes them (`packages/wiki/src/dimensions/activation.ts:100`). This script may import
 * neither: `scripts/` reaching into the KG package is the wiki→kg edge the boundary forbids, and the
 * wiki package's exports point at TypeScript SOURCE, which a plain `node` process cannot load. So the
 * list is READ, exactly as `test/database-url-resolver-scope.test.ts` reads the tree it pins.
 *
 * ## Why it FAILS CLOSED
 *
 * A parse that found nothing would silently drop the two names from the refusal — the worst outcome
 * here, because the check would still print OK. An unreadable or unparsable list therefore REFUSES the
 * run by name, through {@link PreflightRefusal}.
 *
 * @param root - Repository root.
 * @returns The resolver's declared names, in precedence order.
 */
function resolverNames(root: string): readonly string[] {
  const source = readFileSync(path.join(root, RESOLVER_MODULE), "utf8");
  const declaration = /DATABASE_URL_ENV_VARS\s*=\s*\[([^\]]*)\]/.exec(source);
  const quoted = declaration?.[1]?.match(/"([A-Z_]+)"/g) ?? [];
  const names = quoted.map((literal) => literal.slice(1, -1));
  if (names.length === 0) {
    throw new PreflightRefusal(
      `${LABEL}: REFUSING to start — the resolver's name list could not be read from ${RESOLVER_MODULE}.`,
    );
  }
  return names;
}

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
    "the wrapper sources one file (VENDOR_E2E_ENV_FILE, default ./.env) and exports what it holds,",
    "so a name missing here is a name that file does not carry.",
    "set the variable(s) named above in that file and re-run `pnpm test:vendor-e2e`.",
    "(no credential value was read, printed or compared by this check; a switch is compared",
    "against its documented enabling literal, and a shape against a digits-only pattern)",
  ].join("\n");
}

/**
 * The database-pinning names the EFFECTIVE environment still carries.
 *
 * This is the shape the wrapper exists to remove, so anything found here arrived through a channel the
 * wrapper does not cover — the caller's shell, a CI job, an outer wrapper. Refused rather than
 * stripped again: silently repairing a caller's environment would hide whoever set it, and the next
 * run would inherit the same mistake.
 *
 * @param env - The environment this process inherited.
 * @returns The offending names, empty when none is present.
 */
function pinnedNames(root: string, env: NodeJS.ProcessEnv): readonly string[] {
  return [...resolverNames(root), ...LIBPQ_AND_TEST_NAMES].filter((name) => isSet(env, name));
}

/**
 * The refusal written when this run would carry a pinned database.
 *
 * @param pinned - The refused names.
 * @returns The multi-line refusal for stderr.
 */
function pinnedMessage(pinned: readonly string[]): string {
  return [
    `${LABEL}: REFUSING to start — this run would carry a pinned database.`,
    ...pinned.map((name) => `  pinned: ${name}`),
    "",
    "the lane's database is the ephemeral pgvector testcontainer the run provisions for itself;",
    "a pinned database makes this BILLED run write somewhere it does not own, and DATABASE_URL",
    "outranks the per-run connection string the test chain publishes",
    "(packages/llmwiki-kg/ts/src/database-url.ts).",
    "the wrapper (scripts/vendor-e2e-run.sh) strips these names from the file it sources, so this one",
    "arrived through a channel it does not cover: unset it where the command is started and re-run.",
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
  const pinned = pinnedNames(root, env);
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
  let refusal: string | undefined;
  try {
    refusal = refusalOf(root, env);
  } catch (error) {
    // A refusal RAISED rather than written (an unreadable resolver list) is still a refusal: exit 2,
    // never a stack trace an operator reads as a crash.
    if (!(error instanceof PreflightRefusal)) throw error;
    refusal = error.message;
  }
  if (refusal === undefined) return 0;
  process.stderr.write(`${refusal}\n`);
  return EXIT_MISSING_CREDENTIAL;
}

/** The success report: names, never values, and only facts an operator can act on. */
function successReport(env: NodeJS.ProcessEnv): string {
  return [
    `${LABEL}: OK — ${REQUIRED_VARS.map((entry) => `${entry.name} ok`).join(", ")} (no value printed)`,
    "  environment: inherited from the wrapper's subshell (no database name); the lane's database is the per-run testcontainer",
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
  // No file is loaded here: the wrapper already built this environment. See the header.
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
