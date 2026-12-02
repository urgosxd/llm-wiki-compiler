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
 * **The project `.env` is never read by this process.** The rule `docs/vendor-integration-tests.md`
 * states — no `.env` loading on any test path — is therefore INTACT for this lane, not overridden.
 * What this lane loads is `.env.vendor-e2e`, a file of its own, by an explicit path: nothing in this
 * configuration resolves a `.env` by convention, so an operator's project file cannot arrive by
 * accident. The operator creates it from the committed template at
 * `test/vendor/vendor-e2e.env.example`, which sits beside the lane rather than under `.env*` — the
 * namespace the tooling protects, and therefore one nothing in this harness writes.
 *
 * That separation is what makes the database question structural rather than defensive. The lane's
 * database is the pgvector container this run provisions for itself, and `DATABASE_URL` outranks the
 * per-run `AKS_DATABASE_URL` in `packages/llmwiki-kg/ts/src/database-url.ts` — so a `.env` carrying it
 * would point the graph write, the wiki dimension's writes and the vendored pool at the operator's
 * real database. With its own file, that variable has no way in: the preflight REFUSES
 * `.env.vendor-e2e` by NAME if it names a database, and the lane still checks where the connection
 * actually landed before it ingests anything. Two independent guards, because they fail differently
 * and the incident they prevent is a billed run writing into the operator's data.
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
import { config as loadDotenv } from "dotenv";
import { defineConfig } from "vitest/config";

/**
 * The ONE environment file this lane reads, spelled once.
 *
 * Relative to the repository root, which is the working directory every `pnpm` script runs in.
 * `scripts/vendor-e2e-preflight.ts` uses the same literal; the two must name the same file, and a
 * comment is cheaper than a third module whose whole content would be this string.
 */
export const VENDOR_E2E_ENV_FILE = "./.env.vendor-e2e";

// The dedicated file, by explicit path — never the project `.env`. See the header.
loadDotenv({ path: VENDOR_E2E_ENV_FILE });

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
