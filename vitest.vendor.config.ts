/**
 * @file vitest.vendor.config.ts
 * @description The configuration for `pnpm test:vendor` alone: the opt-in run that asks
 * real, BILLED vendor endpoints a question.
 *
 * ## Why this file exists separately from `vitest.config.ts`
 *
 * Three reasons, in order of how much they cost when ignored.
 *
 * 1. **The default run must not collect this suite, and the default config is not the place
 *    to say so.** `vitest.config.ts` overrides only `exclude`, so the default `include`
 *    still reaches every `*.test.ts` under `packages/`. The vendor suite is named
 *    `*.vendor.ts` and driven from here instead: a name no default selector matches is a
 *    property of the file, while an `exclude` entry is a line somebody deletes. See
 *    D1/D8 in `odd/tasks/vendor-integration-suite.md`.
 *
 * 2. **The extraction-provider environment module must never be loaded by this process.**
 *    `packages/llmwiki-kg/ts/src/core/extraction-provider-env.ts` sets seven provider
 *    values and then DELETES `TYPESAFE_API_KEY` (line 54) and
 *    `LLMWIKI_CONTRADICTION_ENGINE` (line 55) as `delete process.env[...]` statements. That
 *    is correct for the forty-five suites that import it for its `??=` defaults, and fatal
 *    here: the deletion happens in the worker before this suite's module body reads the
 *    key, so a real call would be made with no credential and fail with an auth error that
 *    looks like a bad key. The vendor process therefore loads `vitest.vendor.config.ts`,
 *    which imports nothing from the workspace, and the suite imports only `src/core/jev/*`
 *    and `src/core/llm/json.ts`. `scripts/vendor-preflight.ts` fails the command if a
 *    vendor suite file grows that import.
 *
 * 3. **Nothing here may seed or resolve a database.** Neither setup hook of the default
 *    config is repeated, and each omission is deliberate:
 *    - `setupFiles: ["./test/setup/test-database-url.ts"]` publishes the run's database URL
 *      into `LLMWIKI_TEST_DATABASE_URL` and `AKS_DATABASE_URL` in EVERY worker before any
 *      test module loads, and deletes `AKS_DATABASE_URL` under the no-database hatch. It
 *      exists so database-backed suites cannot inherit the production port. This suite's
 *      import graph is `core/jev/{client,config,payload,redact,types}` plus
 *      `core/llm/{json,errors,retry}` — HTTP and JSON only, no pool, no DSN — so there is
 *      no consumer here for it to protect, and running it would assert nothing.
 *    - `globalSetup: "./test/global-setup.ts"` verifies that `node_modules` is a pnpm tree
 *      (refusing with the install command when it is not) and builds `dist/` once so
 *      spawning suites do not race on tsup's clean+write cycle. This config collects no
 *      unit or integration file and spawns no `node dist/api.js` child, so the build it
 *      caches is 42 s of work for artifacts nothing under `vendor/` imports.
 */

import { defineConfig } from "vitest/config";

/**
 * The only glob this run collects.
 *
 * Deliberately narrow rather than a default `include` with an extra `exclude`: an include
 * that names one directory cannot collect a second file by accident when a neighbouring
 * tree moves.
 */
const VENDOR_SUITE_GLOB = "packages/llmwiki-kg/ts/vendor/**/*.vendor.ts";

/**
 * One worker at a time, and it is a COST constraint, not a performance one.
 *
 * Every test in the collected suite makes a real request that the vendor bills per token.
 * Parallel files would multiply the number of in-flight requests nobody counted, and a
 * retry policy that spends its budget concurrently is a bill nobody predicted. One worker
 * with file parallelism off makes the stated call budget an upper bound this run can
 * actually keep.
 */
const BILLING_SAFE_MAX_WORKERS = 1;

export default defineConfig({
  test: {
    include: [VENDOR_SUITE_GLOB],
    maxWorkers: BILLING_SAFE_MAX_WORKERS,
    fileParallelism: false,
    // No coverage and no watch: this is a one-shot, explicitly requested check whose result
    // is read once. Coverage is simply not configured here, which leaves it off, and
    // `watch: false` keeps an accidental bare `vitest --config vitest.vendor.config.ts` from
    // sitting open on a bill.
    watch: false,
  },
});
