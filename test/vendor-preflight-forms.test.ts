/**
 * @file Pin every import FORM the vendor preflight must recognise, in both directions.
 *
 * `scripts/vendor-preflight.ts` refuses to start the billed vendor suite when a
 * `*.vendor.ts` file could load `extraction-provider-env`, the side-effect module that
 * DELETES `TYPESAFE_API_KEY` inside the worker AFTER the preflight has passed
 * (`packages/llmwiki-kg/ts/src/core/extraction-provider-env.ts:54`). The guard is a text
 * scan, so its only real risk is a form of writing the same import that the scan cannot
 * read — a hole nobody notices, because the suite then runs and the key is gone.
 *
 * THE FIXTURE IS BUILT OUTSIDE THE REPOSITORY. The preflight resolves
 * `packages/llmwiki-kg/ts/vendor` relative to its own working directory, so each case
 * writes one throwaway `*.vendor.ts` under a fresh temp root and runs the script with that
 * root as its cwd. Nothing is created inside the checkout, and the temp root is removed in
 * the same call.
 *
 * THE CHILD ENVIRONMENT IS A COPY WITH PLACEHOLDERS, never the host's values: both
 * required variables are overwritten, so a developer shell holding a real credential
 * changes neither the outcome nor what the child can read, and no value is ever printed.
 * Both refusal directions are pinned — the module named deliberately, and a specifier the
 * scan cannot read at all — because a guard that silently permitted either would be worse
 * than no guard: it would report a run that verified nothing.
 *
 * It spawns a child process, so `scripts/test-partition.ts` classifies it as integration.
 */

import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** The script under test, resolved from the repository root vitest runs in. */
const PREFLIGHT = path.resolve("scripts/vendor-preflight.ts");

/** Where the preflight looks for suite files, relative to the working directory it is given. */
const FIXTURE_SUITE = "packages/llmwiki-kg/ts/vendor/imports.vendor.ts";

/** The module that destroys the credential, spelled once. */
const PROVIDER_ENV = "../../src/core/extraction-provider-env";

/** A synthetic credential: the guard reads presence, so any non-blank text will do. */
const PLACEHOLDER_KEY = "placeholder-value-never-a-real-credential";

/** The engine switch's documented enabling literal, so the guard is the only thing tested. */
const ENGINE_ON = "1";

/** The vendor suite directory the preflight scans is the one the fixture root sets up. */
interface PreflightRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Runs the preflight over one fixture source, in a temp root that is removed afterwards.
 *
 * @param source - The body of a single `*.vendor.ts` fixture.
 * @returns The child's exit status and both streams.
 */
function runPreflight(source: string): PreflightRun {
  const root = mkdtempSync(path.join(tmpdir(), "vendor-preflight-forms-"));
  try {
    const file = path.join(root, FIXTURE_SUITE);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, source);
    const env = { ...process.env, TYPESAFE_API_KEY: PLACEHOLDER_KEY, LLMWIKI_CONTRADICTION_ENGINE: ENGINE_ON };
    const result = spawnSync(process.execPath, [PREFLIGHT], { cwd: root, env, encoding: "utf8" });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** One fixture file body, labelled by the form it writes, in the shape this file pins. */
const MODULE_FORMS: readonly (readonly [string, string])[] = [
  ["a static import declaration", `import { providerDefaults } from "${PROVIDER_ENV}";`],
  ["a binding-less side-effect import", `import "${PROVIDER_ENV}";`],
  ["an export declaration", `export { providerDefaults } from "${PROVIDER_ENV}";`],
  ["a dynamic import", `const loaded = await import("${PROVIDER_ENV}");`],
  ["a type-level typeof import", `type Loaded = typeof import("${PROVIDER_ENV}");`],
  ["a CommonJS require", `const loaded = require("${PROVIDER_ENV}");`],
  ["vi.mock", `vi.mock("${PROVIDER_ENV}", () => ({}));`],
  ["vi.doMock", `vi.doMock("${PROVIDER_ENV}", () => ({}));`],
  ["vi.importActual", `const actual = await vi.importActual("${PROVIDER_ENV}");`],
  ["vi.importMock", `const mocked = await vi.importMock("${PROVIDER_ENV}");`],
  ["a multi-line vi.mock", `vi.mock(\n  "${PROVIDER_ENV}",\n  () => ({}),\n);`],
];

/** Specifiers the scan cannot read, which it refuses instead of assuming them safe. */
const UNREADABLE_SPECIFIERS: readonly (readonly [string, string])[] = [
  ["a specifier held in a variable", `const specifier = "${PROVIDER_ENV}";\nvi.mock(specifier, () => ({}));`],
  ["a template with an interpolation", "vi.mock(`../../src/core/extraction-provider-env-${suffix}`, () => ({}));"],
  ["a template with no substitutions", "vi.mock(`../../src/core/extraction-provider-env`, () => ({}));"],
];

/** Sources that only LOOK like a hazard, and must not stop a correctly configured run. */
const ALLOWED_SOURCES: readonly (readonly [string, string])[] = [
  [
    "prose in a comment that names the module",
    `// This suite must never import ${PROVIDER_ENV}: the module deletes the key.\nconst helper = "./unrelated-helper.js";`,
  ],
  ["an unrelated literal import", `const actual = await vi.importActual("./unrelated-helper.js");`],
];

describe("vendor-preflight refusal: the provider-env module by form", () => {
  it.each(MODULE_FORMS)("refuses %s", (_form, source) => {
    const result = runPreflight(source);
    expect(result.status, `stderr: ${result.stderr}`).toBe(2);
    expect(result.stderr).toContain("extraction-provider-env");
  });
});

describe("vendor-preflight refusal: a specifier the guard cannot read", () => {
  it.each(UNREADABLE_SPECIFIERS)("refuses %s", (_form, source) => {
    const result = runPreflight(source);
    expect(result.status, `stderr: ${result.stderr}`).toBe(2);
    expect(result.stderr).toContain("non-literal");
  });
});

describe("vendor-preflight refusal: an assembled specifier (drift pin)", () => {
  // The hole this pins, measured before the fix: a specifier written as two quoted runs
  // joined by `+` matched neither guard, so the preflight exited 0 and ALLOWED a file that
  // names the module which deletes the credential. Either refusal is a real answer — the
  // module resolved by folding the runs, or the non-literal category — and 0 is neither.
  const CONCATENATED = 'vi.mock("../../src/core/extraction-provider-" + "env", () => ({}));';

  it("refuses a specifier assembled from adjacent quoted runs", () => {
    const result = runPreflight(CONCATENATED);
    expect(result.status, `stderr: ${result.stderr}`).toBe(2);
    expect(result.stderr).toMatch(/extraction-provider-env|non-literal/);
  });
});

describe("vendor-preflight permission: sources that are not a hazard", () => {
  it.each(ALLOWED_SOURCES)("allows %s", (_form, source) => {
    const result = runPreflight(source);
    expect(result.status, `stderr: ${result.stderr}`).toBe(0);
    expect(result.stdout).toContain("OK");
  });
});

// Belt and braces on the shared helper: a run that never reached the guard would make
// every refusal above pass for the wrong reason. This asserts the guard really is reached.
describe("vendor-preflight with no fixture at all", () => {
  it("reports OK, so the refusals above are the guard's answer", () => {
    const result = runPreflight("const nothing = 1;");
    expect(result.status, `stderr: ${result.stderr}`).toBe(0);
  });
});
