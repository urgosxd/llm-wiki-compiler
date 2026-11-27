/**
 * @file scripts/vendor-preflight.ts
 * @description The fail-fast gate `pnpm test:vendor` runs BEFORE vitest: it refuses to
 * start the billed vendor suite unless every required credential variable is present, and
 * names each one that is not.
 *
 * ## Why an explicit command must not skip
 *
 * The suite this guards used to live in the default collection, where a missing
 * `TYPESAFE_API_KEY` correctly meant "SKIPPED, and therefore UNVERIFIED". That reading does
 * not survive becoming an opt-in command: somebody who typed `pnpm test:vendor` has already
 * declared they want the vendor verified, so a skip answers a question they did not ask
 * and a green exit would report a pass for coverage that never ran. This script turns that
 * state into a refusal, exits `2`, and vitest never starts (`&&` in the script).
 *
 * ## Names only, never values
 *
 * Nothing here prints, logs or compares a credential VALUE. Presence is a boolean
 * (`trim() !== ""`), an optional variable is reported as "using default" rather than with
 * whatever it is set to, and no message quotes the environment. The single exception is
 * the variable NAME, which is not a secret and is the whole point of the message. A SWITCH
 * is the one thing compared against a value, and that value is its documented enabling
 * literal, not anything an operator chose: `LLMWIKI_CONTRADICTION_ENGINE` is required
 * because `contradictionRuntime` returns `undefined` for every value except `1`
 * (`src/core/lint/contradiction-runtime.ts:65`), so anything else would let the suite skip.
 *
 * ## The one hazard worth asserting at runtime
 *
 * `packages/llmwiki-kg/ts/src/core/extraction-provider-env.ts` DELETES `TYPESAFE_API_KEY`
 * and `LLMWIKI_CONTRADICTION_ENGINE` (its lines 54-55) so the forty-five suites that import
 * it for their `??=` defaults cannot inherit a billed door. A vendor suite that grew that
 * import would destroy the key inside its own worker, after this preflight had passed, and
 * skip silently — the exact failure S2 forbids. Two cheap checks close it: the key is
 * re-read after the report (a tripwire if an import ever mutates the environment here), and
 * every collectable vendor suite file is scanned for that module's specifier, which is the
 * channel that would actually do the damage.
 *
 * ## Not a test, on purpose
 *
 * The filename does not end in `.test.ts`, so it matches neither the default vitest
 * `include` (the `*.{test,spec}` file-name patterns) nor `scripts/test-partition.ts`, which
 * enumerates `*.test.ts` under its `TEST_ROOTS`. It is a script: it runs from
 * `package.json`, never from a suite.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * One variable the vendor suite cannot run without, and the integration it unlocks.
 *
 * `enabledValue` is present only for a SWITCH: the single value that makes it on. A
 * credential has none, because any non-blank value is a credential and this file never
 * looks at what it holds.
 */
interface RequiredVar {
  /** The variable name, which is not a secret. */
  readonly name: string;
  /** What cannot run while this variable is absent or unusable. */
  readonly integration: string;
  /** The only value that satisfies a switch; absent for a credential. */
  readonly enabledValue?: string;
}

/** The engine's reachability switch: `contradictionRuntime` needs its enabling literal. */
const ENGINE_SWITCH_VAR = "LLMWIKI_CONTRADICTION_ENGINE";

/** The only value that switch treats as on, quoted from `engine-config.ts` (`ENABLED_VALUE`). */
const ENGINE_ENABLED_VALUE = "1";

/**
 * Variables the vendor suite cannot run without, with the integration each one unlocks.
 *
 * `TYPESAFE_API_KEY` is the credential: `client.ts` refuses before any call when it is
 * absent or blank, naming the variable itself. `LLMWIKI_CONTRADICTION_ENGINE` is required
 * because the suite drives the engine's own runtime rather than rebuilding its wiring
 * (`contradiction-runtime.ts:65-68`), and that runtime answers `undefined` unless the
 * switch is on — a state this command turns into a refusal instead of a silent skip.
 */
const REQUIRED_VARS: readonly RequiredVar[] = [
  {
    name: "TYPESAFE_API_KEY",
    integration: "TypeSafe System One (JEV) decision calls",
  },
  {
    name: ENGINE_SWITCH_VAR,
    integration: "the contradiction engine's runtime, which the vendor suite calls through",
    enabledValue: ENGINE_ENABLED_VALUE,
  },
];

/**
 * Variables with a documented default in `core/jev/config.ts` (`parseJevConfig`).
 *
 * Listed so an operator can see which knobs exist and that the run is proceeding without
 * them; their VALUES are never read into a message.
 */
const OPTIONAL_VARS: readonly string[] = ["LLMWIKI_JEV_BASE_URL", "LLMWIKI_JEV_MODEL", "LLMWIKI_JEV_TIMEOUT_MS"];

/** The exit code for a missing required variable. `2` is "usage/config", not "test failed". */
const EXIT_MISSING_CREDENTIAL = 2;

/** Where the opt-in suite lives, relative to the repository root. */
const VENDOR_SUITE_DIR = "packages/llmwiki-kg/ts/vendor";

/** The suite file extension, spelled once. */
const VENDOR_SUITE_SUFFIX = ".vendor.ts";

/**
 * The import forms that would delete the key inside a worker (see the file header).
 *
 * The form list is MIRRORED from `local/dimension-boundary`
 * (`scripts/eslint-rules/dimension-boundary.mjs`), which visits exactly these and no others:
 * a static `from "…"` declaration (including `import type` and `export … from`), the
 * side-effect `import "…"`, a dynamic `import()` — which is also the type-level
 * `typeof import()` — a `require()`, and the four Vitest factories `mock`, `doMock`,
 * `importActual` and `importMock`. The two gates now widen together instead of drifting:
 * the looser pattern this replaces matched `mock(` but MISSED `vi.doMock(`, and it missed
 * `vi.importActual(` entirely — the one that matters most, because it evaluates the module
 * body in the worker and deletes `TYPESAFE_API_KEY` AFTER this preflight has passed.
 *
 * Anchored to FORM plus a single-line specifier, never to "a quote somewhere before the
 * module name": prose in the suite's own header once sat between two apostrophes and
 * matched that looser shape, so a correctly configured run refused itself. `[^"'\n]*` keeps
 * a match inside one line, so a sentence merely naming the module can never satisfy it.
 */
const PROVIDER_ENV_MODULE = new RegExp(
  String.raw`(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\b(?:require|doMock|importActual|importMock|mock)\s*\(\s*)` +
    String.raw`["'][^"'\n]*extraction-provider-env[^"'\n]*["']`,
);

/**
 * The same loader forms carrying a first argument that is NOT a string literal.
 *
 * `local/dimension-boundary` reports such a specifier as its own category rather than
 * ignoring it, on the grounds that a gate cannot verify what it cannot read. This script
 * can only refuse, so it refuses: a vendor suite file whose module is chosen at runtime is a
 * file whose import graph this check did not see. A template literal is in this category
 * too — a template is not a string literal, even without substitutions.
 */
const COMPUTED_SPECIFIER_FORM = /\b(?:import|require|doMock|importActual|importMock|mock)\s*\(\s*[^"')\s]/;

/** Why a file is refused when its import graph names the provider environment module. */
const PROVIDER_ENV_REASON =
  "imports the provider environment module, which DELETES TYPESAFE_API_KEY inside the worker " +
  "(extraction-provider-env.ts:54)";

/** Why a file is refused when the module it loads cannot be read from its source. */
const COMPUTED_SPECIFIER_REASON =
  "loads a module through a non-literal specifier, so this check cannot verify which module " +
  "it is; use a string literal specifier the guard can read";

/** True when the variable holds a non-blank value. Never returns or logs the value. */
function isSet(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = env[name];
  return typeof value === "string" && value.trim() !== "";
}

/**
 * True when the variable is present and, for a switch, holds its enabling literal.
 *
 * Never reads a credential's value into anything but this boolean.
 *
 * @param env - The environment to read.
 * @param entry - The required variable.
 * @returns Whether the suite may rely on it.
 */
function isSatisfied(env: NodeJS.ProcessEnv, entry: RequiredVar): boolean {
  if (!isSet(env, entry.name)) return false;
  return entry.enabledValue === undefined || env[entry.name]?.trim() === entry.enabledValue;
}

/**
 * The required variables that are absent, blank, or set to a value nothing accepts.
 *
 * @param env - The environment to read.
 * @returns The offending entries, in declaration order.
 */
function missingRequired(env: NodeJS.ProcessEnv): readonly RequiredVar[] {
  return REQUIRED_VARS.filter((entry) => !isSatisfied(env, entry));
}

/**
 * The line naming one offending variable, which is either absent or set to something unusable.
 *
 * @param env - The environment to read, for presence only.
 * @param entry - The required variable.
 * @returns One report line naming the exact variable.
 */
function missingLine(env: NodeJS.ProcessEnv, entry: RequiredVar): string {
  return isSet(env, entry.name)
    ? `  unusable: ${entry.name} (must be the literal ${String(entry.enabledValue)})`
    : `  missing: ${entry.name}`;
}

/**
 * The message for unusable required environment, naming each variable and the integration it blocks.
 *
 * @param missing - The offending entries.
 * @param env - The environment to read, for presence only.
 * @returns The multi-line refusal written to stderr.
 */
function missingMessage(missing: readonly RequiredVar[], env: NodeJS.ProcessEnv): string {
  return [
    "vendor-preflight: REFUSING to start the vendor suite — required environment is missing.",
    ...missing.map((entry) => missingLine(env, entry)),
    "",
    `cannot run: ${missing.map((entry) => entry.integration).join("; ")}`,
    "the vendor suite would otherwise SKIP these integrations and exit 0, which is exactly what",
    "this opt-in command exists to prevent: you asked for the contract to be verified.",
    "set the variable(s) named above in this shell and re-run `pnpm test:vendor`.",
    "(no credential value was read, printed or compared by this check; a switch is compared",
    "against its documented enabling literal, and an optional variable is never echoed)",
  ].join("\n");
}

/**
 * The line reporting an optional variable as defaulted, or as configured.
 *
 * "configured" and "using default" are the only facts reported: an operator who set the
 * variable knows what they set, and this run never echoes it.
 *
 * @param env - The environment to read.
 * @param name - The optional variable.
 * @returns One report line.
 */
function optionalReport(env: NodeJS.ProcessEnv, name: string): string {
  return `  optional: ${name} ${isSet(env, name) ? "configured (value not printed)" : "using default"}`;
}

/** One refused vendor suite file, with the reason it was refused. */
interface GuardFinding {
  /** Repository-relative path. */
  readonly file: string;
  /** Which guard fired, in words an operator can act on. */
  readonly reason: string;
}

/**
 * Every collectable vendor suite file, in the form this script reports and reads.
 *
 * @param root - Repository root.
 * @returns Repository-relative POSIX paths of the `*.vendor.ts` files under the suite directory.
 */
function vendorSuiteFiles(root: string): string[] {
  const directory = path.join(root, VENDOR_SUITE_DIR);
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .map((entry) => entry.split(path.sep).join("/"))
    .filter((entry) => entry.endsWith(VENDOR_SUITE_SUFFIX))
    .map((entry) => `${VENDOR_SUITE_DIR}/${entry}`);
}

/**
 * The vendor suite files this preflight refuses, with the reason for each.
 *
 * Two guards, not one: a literal specifier naming the provider environment module is the
 * channel that would delete the key, and a non-literal specifier is a channel this script
 * cannot read at all. The second is reported as its own category instead of being assumed
 * safe — an unread specifier is an unverified one.
 *
 * @param root - Repository root.
 * @returns Offending files with their reasons, empty when the suite passes.
 */
function guardFindings(root: string): GuardFinding[] {
  return vendorSuiteFiles(root).flatMap((file) => {
    const source = readFileSync(path.join(root, file), "utf8");
    if (PROVIDER_ENV_MODULE.test(source)) return [{ file, reason: PROVIDER_ENV_REASON }];
    if (COMPUTED_SPECIFIER_FORM.test(source)) return [{ file, reason: COMPUTED_SPECIFIER_REASON }];
    return [];
  });
}

/**
 * The refusal written when a vendor suite file's imports cannot be cleared.
 *
 * @param findings - The refused files and their reasons.
 * @returns The multi-line refusal for stderr.
 */
function guardMessage(findings: readonly GuardFinding[]): string {
  return [
    "vendor-preflight: REFUSING to start — a vendor suite file's imports cannot be cleared:",
    ...findings.map((finding) => `  ${finding.file} ${finding.reason}`),
  ].join("\n");
}

/**
 * Runs the preflight and returns the exit code to use.
 *
 * @param root - Repository root.
 * @param env - The environment to read.
 * @returns `0` when the suite may run, `2` on any missing credential or on any import the
 * guard cannot clear (the key-destroying module, or a specifier that is not a literal).
 */
function preflight(root: string, env: NodeJS.ProcessEnv): number {
  const missing = missingRequired(env);
  if (missing.length > 0) {
    process.stderr.write(`${missingMessage(missing, env)}\n`);
    return EXIT_MISSING_CREDENTIAL;
  }
  const findings = guardFindings(root);
  if (findings.length > 0) {
    process.stderr.write(`${guardMessage(findings)}\n`);
    return EXIT_MISSING_CREDENTIAL;
  }
  return 0;
}

/**
 * Entry point: report, refuse or hand over to vitest.
 *
 * The key surviving to the end of this function is asserted rather than assumed: the
 * absence check above already passed, so a key that disappeared since is a mutation by an
 * import, not a missing variable.
 *
 * @returns Nothing; sets `process.exitCode`.
 */
function main(): void {
  const root = process.cwd();
  const code = preflight(root, process.env);
  if (code !== 0) {
    process.exitCode = code;
    return;
  }
  const survived = isSet(process.env, "TYPESAFE_API_KEY");
  if (!survived) {
    process.stderr.write(
      "vendor-preflight: REFUSING to start — TYPESAFE_API_KEY was present and is now ABSENT in this process,\n" +
        "so something imported the provider environment module that deletes it (extraction-provider-env.ts:54).\n",
    );
    process.exitCode = EXIT_MISSING_CREDENTIAL;
    return;
  }
  const lines = [
    `vendor-preflight: OK — ${REQUIRED_VARS.map((entry) => entry.name).join(", ")} present and usable ` +
      "(no value printed)",
    ...OPTIONAL_VARS.map((name) => optionalReport(process.env, name)),
    "vendor-preflight: starting the vendor suite (real calls are billed; maxWorkers 1, fileParallelism off).",
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
  process.exitCode = 0;
}

main();
