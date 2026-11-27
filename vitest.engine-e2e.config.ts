/**
 * @file vitest.engine-e2e.config.ts
 * @description The configuration for `pnpm test:engine-e2e` alone: the opt-in run that drives the
 * contradiction engine's COMMITTED seam against a real database and the REAL JEV client.
 *
 * ## Why this is a second opt-in config and not an extension of `vitest.vendor.config.ts`
 *
 * The vendor suite deliberately stays database-free: neither default setup hook is repeated there
 * (`vitest.vendor.config.ts:29-43`), because its import graph is HTTP and JSON only and a container
 * would assert nothing. This suite is the opposite requirement — the production source under test
 * takes a `Database` (`relationshipEdgesOnTransaction(tx: Database)`,
 * `packages/llmwiki-kg/ts/src/core/contradiction/neighbourhood-on-transaction.ts:112`), so it needs
 * a migrated Postgres, which the default run's hooks already resolve. Copying the vendor config
 * would produce a run whose container never starts; extending it would put a container inside a
 * suite that is deliberately free of one. Hence: its own file, its own file-name suffix, both
 * default hooks kept.
 *
 * ## Why the default collection cannot see this suite
 *
 * `vitest.config.ts` overrides only `exclude` (`:78-82`), so the DEFAULT `include` still applies —
 * `**\/*.{test,spec}.?(c|m)[jt]s?(x)` — and a file named `*.e2e.ts` matches none of it. The
 * property that keeps this suite out of `vitest run`, `test:unit` and `test:integration` is the
 * FILE NAME, not an `exclude` line somebody deletes. `scripts/test-partition.ts` enumerates
 * `*.test.ts` only, so the same name keeps it out of the tier lists.
 *
 * ## The container is started BEFORE collection, never inside a test
 *
 * `globalSetup` (below) resolves ONE pgvector container per run and publishes its URL, and the
 * harness the suite imports creates and migrates this process's own database as the module loads.
 * Both happen before a single test body runs, so **no Docker start and no schema creation is
 * budgeted inside the test's timeout** — the timeout covers what a test body can actually pay for:
 * adopting the run's database, a schema probe, seeding three entities and two relationship rows,
 * and ONE billed decision.
 *
 * ## The timeout budget, stated as arithmetic rather than as a round number
 *
 * `TRANSIENT_ATTEMPTS` is 3 and `DEFAULT_JEV_TIMEOUT_MS` is 30 s
 * (`packages/llmwiki-kg/ts/src/core/llm/retry.ts:45`,
 * `packages/llmwiki-kg/ts/src/core/jev/config.ts:65`), so ONE `decide()` call can spend up to
 * 90 s of request time before its retry budget is exhausted. 180 s leaves 90 s of headroom for the
 * database work, which is measured in milliseconds at this size. `hookTimeout` is smaller on
 * purpose: this file has no hook that starts anything.
 *
 * THE BUDGET BELOW WAS MET ONCE, on 2026-11-27 (both cases green, `decisions` 1, billed 503.4 ms):
 * an OBSERVATION of one call, not a measurement — no constant below was tightened, and none may be.
 */
import { defineConfig } from "vitest/config";

/**
 * The only glob this run collects.
 *
 * Narrow rather than a default `include` plus an `exclude`, for the reason the vendor config gives
 * (`vitest.vendor.config.ts:46-53`): a glob that names the suffix cannot collect a neighbouring
 * tree when it moves, and it is the same suffix that keeps the file out of every default selector.
 */
const ENGINE_E2E_SUITE_GLOB = "packages/llmwiki-kg/ts/src/**/*.e2e.ts";

/**
 * One worker at a time, and it is a COST constraint rather than a performance one.
 *
 * Every `decide()` this run makes is billed. Parallel files would multiply the number of in-flight
 * requests nobody counted, and the stated per-run decision budget could not be an upper bound.
 */
const BILLING_SAFE_MAX_WORKERS = 1;

/** Database adoption + schema probe + seed + `TRANSIENT_ATTEMPTS` x `DEFAULT_JEV_TIMEOUT_MS`. */
const LIVE_TEST_TIMEOUT_MS = 180_000;

/** No hook in this suite starts a container; this covers fixture bookkeeping only. */
const LIVE_HOOK_TIMEOUT_MS = 60_000;

export default defineConfig({
  test: {
    include: [ENGINE_E2E_SUITE_GLOB],
    // Kept from the default config, and each is load-bearing here: this suite writes rows to a
    // migrated database, so it needs the run's resolved URL published into the worker before any
    // module loads, and the install preflight plus the cached `dist/` build that the global setup
    // owns. Omitting either — as the vendor config deliberately does — breaks this suite.
    setupFiles: ["./test/setup/test-database-url.ts"],
    globalSetup: "./test/global-setup.ts",
    maxWorkers: BILLING_SAFE_MAX_WORKERS,
    fileParallelism: false,
    // No watch: this is a one-shot, explicitly requested run whose result is read once.
    watch: false,
    testTimeout: LIVE_TEST_TIMEOUT_MS,
    hookTimeout: LIVE_HOOK_TIMEOUT_MS,
  },
});
