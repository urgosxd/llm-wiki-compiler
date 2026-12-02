/**
 * @file vitest.vendor-e2e.config.ts
 * @description The configuration for `pnpm test:vendor-e2e` alone: the opt-in run that ingests a
 * real corpus through the REAL ingest pipeline — real Postgres, real extraction, real embeddings,
 * real contradiction engine — and reads the settled job record back.
 *
 * ## Why a third opt-in config, and not an extension of the other two
 *
 * `vitest.vendor.config.ts` is deliberately database-free and collects `packages/llmwiki-kg/ts/vendor`,
 * whose files may not import the workspace at all. `vitest.engine-e2e.config.ts` drives one seam with
 * a database but never the ingest. This lane needs all three things at once — an ingest pipeline
 * (which lives in `packages/wiki`), a migrated Postgres (pgvector, for the graph and the chunks), and
 * the providers reached through `process.env` — so it gets its own file, its own suffix and its own
 * preflight (`scripts/vendor-e2e-preflight.ts`).
 *
 * ## The environment comes from ONE dedicated file, named explicitly here
 *
 * **NOTHING IS LOADED FROM A FILE HERE.** This configuration inherits the process environment
 * exactly as it finds it, because `scripts/vendor-e2e-run.sh` — the single entry of the command —
 * has already built it: it sources one file inside a subshell with `set -a`, strips every database
 * name, and only then starts the preflight and vitest. A config that loaded a file the wrapper did
 * not would gate a different run than the one it starts, so the loading lives in exactly one place
 * and that place is a shell.
 *
 * The database guarantee therefore has two halves, and neither is a name list alone. The wrapper
 * REMOVES `DATABASE_URL` and its family from what it exports, because that name outranks the per-run
 * `AKS_DATABASE_URL` in `packages/llmwiki-kg/ts/src/database-url.ts`; the preflight REFUSES any such
 * name that survived, by NAME; and the lane still asks the server which database it reached before it
 * ingests anything. The incident they prevent is a billed run writing into the operator's data.
 *
 * ## No `include` default, one narrow glob
 *
 * Same reason the other two configs give: a suffix nothing else matches is a property of the file,
 * while an `exclude` line is a line somebody deletes. `scripts/test-partition.ts` enumerates
 * `*.test.ts` only, so neither tier can ever name a lane file.
 *
 * ## The timeout arithmetic, stated rather than rounded
 *
 * ONE attempt costs at most: `C` extraction calls + `C` page-generation calls + 1 engine decision
 * (`C = 2`, MEASURED over the corpus fixture with the repository's own chunker — see
 * `docs/vendor-ingest-e2e.md`). The adapter retry policy is the only retry: `TRANSIENT_ATTEMPTS = 3`
 * (`core/llm/retry.ts:45`) against a 30 s request timeout (`core/jev/config.ts:65`) bounds ONE billed
 * call at ~90 s worst case, and the classes that trigger it are `429`, `5xx` and a missing status.
 *
 *     4 chat calls + 1 decide, each ~90 s worst case     = 450 s per attempt
 *     3 attempts (`ATTEMPTS`)                           = 1 350 s
 *     + container adoption, schema replay, compile walk  = the remainder
 *
 * `testTimeout` is therefore 1 800 000 ms (30 min) per arm: the arithmetic above with room for the
 * database work and nothing more. `hookTimeout` is 120 000 ms because no hook here starts a
 * container — `globalSetup` resolves it before collection, so the hook ceiling bounds fixture
 * bookkeeping only.
 */
import { defineConfig } from "vitest/config";

/**
 * The only glob this run collects.
 *
 * The suffix is what keeps this lane out of every default selector, so it is named once here and
 * once in `scripts/vendor-e2e-preflight.ts` (`LANE_SUITE_SUFFIX`).
 */
const VENDOR_E2E_SUITE_GLOB = "test/vendor/**/*.vendor-e2e.ts";

/**
 * One worker at a time, and it is a COST constraint, not a performance one.
 *
 * Every test here makes billed requests no offline suite makes. Parallel files would multiply the
 * number of in-flight requests nobody counted, and the documented call budget could not be an upper
 * bound the run actually keeps.
 */
const BILLING_SAFE_MAX_WORKERS = 1;

/** `ATTEMPTS` x (`2C` chat calls + 1 decide) x ~90 s, plus the database work. See the header. */
const LIVE_TEST_TIMEOUT_MS = 1_800_000;

/** No hook here starts a container; this covers fixture bookkeeping only. */
const LIVE_HOOK_TIMEOUT_MS = 120_000;

export default defineConfig({
  test: {
    include: [VENDOR_E2E_SUITE_GLOB],
    // BOTH default hooks are kept, and each is load-bearing: the lane writes graph rows and chunk
    // rows to a migrated pgvector database, so it needs the run's resolved container URL published
    // into the worker BEFORE any module loads (the vendored config's pool reads it at import), and
    // it needs the install preflight plus the cached `dist/` build the global setup owns.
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
