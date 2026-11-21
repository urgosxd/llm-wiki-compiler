/**
 * @file packages/api/src/graph-dsn-parity.test.ts
 * @description S2 of `odd/tasks/graph-dsn-parity.md`: graph READS and graph
 * WRITES resolve ONE database, `DATABASE_URL` first and `AKS_DATABASE_URL` as
 * its fallback. One case per matrix row, plus the fifth S5 asks for: the
 * measurement script in `scripts/` must agree too.
 *
 * ## The four probes, and why all four are measured
 *
 * READ — the process-wide pool behind `packages/llmwiki-kg/ts/src/db.ts:118`
 * (`resolvedClient ??= createClient(config.DATABASE_URL)`), reached through the
 * `client` that module exports. It is the pool `routes/aks.ts` wraps every graph
 * request in, so it is the one a read actually dials.
 *
 * WRITE — the handle `packages/wiki/src/dimensions/activation.ts` builds for the
 * dimensions, measured through `createDimensionsDatabase(env).db.$client`. It is
 * the pool every wiki-side write dials, and it is the surface T2 measured, so it
 * stays measured. It is NOT the graph write's own string, though: the dimension
 * layer hands `createKgDimension` an override
 * (`packages/wiki/src/dimensions/kg/index.ts:514`,
 * `options.databaseUrl ?? kgConfig.DATABASE_URL`), and that override is the
 * second producer below. Going through `resolveDimensions` instead would need
 * provider credentials and a live database (feature document, L2), which is why
 * the handle is built directly and the override is proven separately.
 *
 * RESOLVER — `resolveDatabaseUrl`, the ONE precedence S1 names. Asserted next to
 * the two surfaces rather than trusted: the write handle is NOT the injection
 * seam. `activation.ts` also stamps `options.databaseUrl` for `createKgDimension`,
 * and every graph write from the dimension layer goes through
 * `options.databaseUrl ?? kgConfig.DATABASE_URL` — so a fix that moved only the
 * handle, or only the override, would leave the split standing while the read and
 * write rows above still agreed. Comparing the resolver's own answer against both
 * surfaces is what makes that partial fix fail here.
 *
 * CONFIG — the memoised `kgConfig.DATABASE_URL`. It is the fallback operand of
 * those same five `options.databaseUrl ?? kgConfig.DATABASE_URL` sites
 * (`kg/index.ts:514`, `:597`, `:815`, `kg/reader.ts:106`,
 * `ontology-store.ts:49`), so proving this field equals the read surface proves
 * all five by inheritance, in one assertion each, without opening five pools.
 *
 * ## Why only host, port and database are compared
 *
 * postgres.js keeps the whole parsed URL, credentials included, on
 * `client.options`. Comparing that object would print a password the first time
 * an assertion failed, so {@link factsOf} projects the three connection facts S2
 * actually talks about and nothing else. The DSNs below are `u:p` placeholders on
 * private-range hosts — S9 forbids anything more real.
 *
 * ## Why every case saves, deletes and restores the environment
 *
 * `test/setup/test-database-url.ts` seeds `AKS_DATABASE_URL` into every worker,
 * so a case that inherited the process environment would be "a database is
 * configured" by accident. Each case states the presence it means and restores
 * what it found, because that seeding belongs to the run and not to this file.
 *
 * ## Why the module graph is reset per case
 *
 * `config.ts` memoises on first access (`:395`, `:400-403`, Proxy `:414-424`) and
 * `db.ts:113-119` builds its pool once, so a stale singleton would answer with
 * the previous case's DSN. Both modules are therefore imported dynamically after
 * `vi.resetModules()`.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AKS_VAR,
  DATABASE_VAR,
  factsFromDsn,
  factsOf,
  useGraphDsnEnvGuard,
  type Facts,
  type RawOptions,
} from "./graph-dsn-harness.js";

/** Only `AKS_DATABASE_URL` set: a private-range host, so nothing here is real. */
const AKS_ONLY_DSN = "postgresql://u:p@10.0.0.5:5433/aks_only";

/** Only `DATABASE_URL` set: a DIFFERENT database from {@link AKS_ONLY_DSN}. */
const DATABASE_ONLY_DSN = "postgresql://u:p@10.0.0.6:5434/database_only";

/** The vendored default both surfaces fall back to when nobody configured one. */
const VENDORED_DEFAULT_FACTS: Facts = { host: "localhost", port: "5432", database: "aks" };

/** S2 row 1's expected resolution. */
const AKS_ONLY_FACTS: Facts = { host: "10.0.0.5", port: "5433", database: "aks_only" };

/** S2 rows 2 and 3's expected resolution. */
const DATABASE_ONLY_FACTS: Facts = { host: "10.0.0.6", port: "5434", database: "database_only" };

/** The script's DSN precedence, guarded structurally; see its case for why. */
const RESOLVER_NAME = /([Dd]atabase[Uu]rl|[Dd]sn)/;

/*
 * WHY THESE PROBES MAY NAME THE KG PACKAGE DIRECTLY
 *
 * This file lives in `packages/api/`, the sanctioned joiner: API_ZONE
 * (`eslint.config.mjs:75`) sets `no-restricted-imports: "off"` and registers no
 * `local/dimension-boundary` (eslint.config.mjs:304-312), because `api` is the one zone
 * allowed to import both dimensions. So the kg reaches below are LEGAL here, and a
 * reader who "fixes" them into relative paths or into wiki-side aliases would be
 * re-introducing a ban that does not apply to this directory — and, in the alias case,
 * a second path to the same singleton.
 *
 * It also means the probes name exactly what production imports: `@repo/kg` for the
 * barrel (`resolveDatabaseUrl`, `kgConfig`) and `@repo/kg/db` for the process-wide pool
 * that `db.ts:118` memoises. The same file could not have lived under `test/`: `test/**`
 * is on the WIKI side of the boundary, where every reach into the kg tree — package name
 * or relative walk — is a reported violation, and a test cannot probe KG surfaces and
 * hold no allowance at once. That is why this file is here rather than beside the other
 * dimension tests.
 */

/** The script whose precedence S3 names as the inverse asymmetry. */
const SCRIPT_SOURCE = fileURLToPath(
  new URL("../../../scripts/measure-graph-expansion.ts", import.meta.url),
);

/**
 * The RESOLVER probe: what the shared precedence itself answers for `env`.
 *
 * @returns The connection the single resolver names.
 */
async function resolverSurface(): Promise<Facts> {
  const module = (await import("@repo/kg")) as unknown as {
    readonly resolveDatabaseUrl?: (env: NodeJS.ProcessEnv) => string;
  };
  const resolve = module.resolveDatabaseUrl;
  if (resolve === undefined) {
    throw new Error("@repo/kg does not export resolveDatabaseUrl");
  }
  return factsFromDsn(resolve(process.env));
}

/**
 * The CONFIG probe: the memoised singleton every spelled site falls back to.
 *
 * @returns The connection `kgConfig.DATABASE_URL` names.
 */
async function configSurface(): Promise<Facts> {
  const { kgConfig } = await import("@repo/kg");
  return factsFromDsn(kgConfig.DATABASE_URL);
}

/**
 * The READ surface: the pool `db.ts:118` memoises, read through its options.
 *
 * Creating the pool does not connect, so this needs no database; the pool is
 * drained afterwards so the case leaves no handle behind.
 *
 * @returns The connection the read path would dial.
 */
async function readSurface(): Promise<Facts> {
  const { client, closeDatabase } = await import("@repo/kg/db");
  const facts = factsOf(client.options);
  await closeDatabase();
  return facts;
}

/**
 * The WRITE surface: the handle the dimension layer builds, read through its pool.
 *
 * `DimensionsDatabase.db` is the drizzle handle the graph dimension is bound to,
 * and `$client` is that handle's driver — the same pool its writes commit on.
 *
 * @returns The connection the write path would dial.
 */
async function writeSurface(): Promise<Facts> {
  const { createDimensionsDatabase } = await import(
    "../../../packages/wiki/src/dimensions/activation.js"
  );
  const handle = createDimensionsDatabase(process.env);
  try {
    const { options } = (handle.db as unknown as { $client: { options: RawOptions } }).$client;
    return factsOf(options);
  } finally {
    await handle.close();
  }
}

/** What each probed surface resolved to, all measured on one environment. */
interface Surfaces {
  readonly read: Facts;
  readonly write: Facts;
  readonly resolver: Facts;
  readonly config: Facts;
}

/**
 * Every surface, measured against the current environment.
 *
 * Write first, then read: that is the order production has (`activation.ts`
 * builds the handle at startup, reads follow), so the read is measured against a
 * `config` the write path has already had its chance to resolve (S4's
 * "resolved once, before first access, and injected"). The resolver and config
 * probes follow, and both answer from the same environment either way.
 *
 * @returns What each surface resolves to.
 */
async function measureSurfaces(): Promise<Surfaces> {
  const write = await writeSurface();
  const read = await readSurface();
  const resolver = await resolverSurface();
  const config = await configSurface();
  return { read, write, resolver, config };
}

/**
 * S5's assertions: each surface resolves to the row, and all four agree.
 *
 * Each side is labelled so a failure names the surface that moved. The resolver
 * and the config field are compared against the READ surface explicitly, because
 * that is the pair T2 could not see: the write handle agreeing with the read
 * proves nothing about the override `activation.ts` stamps, nor about the field
 * the five spelled sites fall back to.
 *
 * @param measured - What every surface resolved to.
 * @param expected - The connection S2's row names.
 */
function expectParity(measured: Surfaces, expected: Facts): void {
  expect({ surface: "read", ...measured.read }).toEqual({ surface: "read", ...expected });
  expect({ surface: "write", ...measured.write }).toEqual({ surface: "write", ...expected });
  expect({ surface: "resolver", ...measured.resolver }).toEqual({
    surface: "resolver",
    ...expected,
  });
  expect({ surface: "config", ...measured.config }).toEqual({ surface: "config", ...expected });
  expect(measured.write).toEqual(measured.read);
  expect(measured.resolver).toEqual(measured.read);
  expect(measured.config).toEqual(measured.read);
}

/**
 * Every identifier an `import { … } from "…"` statement brings into a file.
 *
 * @param source - The file's text.
 * @returns The imported names, in source order.
 */
function importedNames(source: string): string[] {
  return [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*["'][^"']+["']/g)]
    .flatMap((match) => match[1].split(","))
    .map((name) => name.trim())
    .filter((name) => name !== "");
}

/**
 * The environment each case states, restored afterwards; see the harness.
 *
 * One guard for both probes in this directory: the seeding it removes belongs to the run,
 * and a second copy of this block is the drift the harness exists to prevent.
 */
useGraphDsnEnvGuard();

describe("S2 — graph reads and graph writes resolve one database", () => {
  it("only AKS_DATABASE_URL set: both surfaces resolve to it", async () => {
    process.env[AKS_VAR] = AKS_ONLY_DSN;

    expectParity(await measureSurfaces(), AKS_ONLY_FACTS);
  });

  it("only DATABASE_URL set: both surfaces resolve to it", async () => {
    process.env[DATABASE_VAR] = DATABASE_ONLY_DSN;

    expectParity(await measureSurfaces(), DATABASE_ONLY_FACTS);

    // CHECKLIST A: the graph dimension exists only when a database is
    // "configured", and that predicate read `AKS_DATABASE_URL` alone — so this
    // deployment was told it had no database while the pool above dialled
    // `DATABASE_URL`. One assertion, because the rule is one: an environment
    // whose only connection name is `DATABASE_URL` is configured.
    const { isDatabaseConfigured } = await import(
      "../../../packages/wiki/src/dimensions/activation.js"
    );
    expect(isDatabaseConfigured(process.env)).toBe(true);
  });

  it("both set at different databases: DATABASE_URL wins on both surfaces", async () => {
    process.env[AKS_VAR] = AKS_ONLY_DSN;
    process.env[DATABASE_VAR] = DATABASE_ONLY_DSN;

    expectParity(await measureSurfaces(), DATABASE_ONLY_FACTS);
  });

  it("neither set: both surfaces resolve to the vendored default", async () => {
    expectParity(await measureSurfaces(), VENDORED_DEFAULT_FACTS);
  });

  it("the measurement script resolves through the shared resolver, not its own", () => {
    // STRUCTURAL, never executed: `scripts/measure-graph-expansion.ts` calls
    // `main()` at module scope, so importing it would run a measurement — and the
    // executed form would need a live database besides. What this guards is the
    // SECOND precedence path, the one that publishes numbers, not runtime
    // behaviour: a script with its own AKS-only expression keeps generating
    // measurements from a database the product never reads.
    const source = readFileSync(SCRIPT_SOURCE, "utf8");

    expect(source).not.toMatch(/process\.env\s*\.\s*AKS_DATABASE_URL/);
    expect(source).not.toMatch(/process\.env\s*\.\s*DATABASE_URL/);
    expect(source).not.toMatch(/createClient\(\s*process\.env/);

    const resolvers = importedNames(source).filter((name) => RESOLVER_NAME.test(name));
    expect(resolvers).not.toEqual([]);
    const called = resolvers.filter((name) => new RegExp(`\\b${name}\\s*\\(`).test(source));
    expect(called).not.toEqual([]);
  });
});
