/**
 * @file packages/api/src/graph-dsn-harness.ts
 * @description The scaffolding the graph-DSN probes share: one `{host, port, database}`
 * projection and one environment guard, used by `graph-dsn-parity.test.ts` and
 * `graph-dsn-override.test.ts`.
 *
 * ## Why this is a module and not a copy in each probe
 *
 * The two probes measure the same rule on different surfaces, so they need the same two
 * things: a credential-free projection of a connection, and a case environment that says
 * exactly which DSN names are present. Spelled twice, those are two answers to one
 * question — the drift this whole feature is about, relocated into its own tests. The
 * health gate said the same thing in numbers before this file existed: two clone groups,
 * 12 and 13 lines, both of them this scaffolding.
 *
 * ## What it deliberately does NOT contain
 *
 * No DSN literals and no expected values. Each probe states its own fixtures, because a
 * shared fixture constant would make two different rows look like one measurement.
 *
 * ## Why the projection drops the credential
 *
 * postgres.js keeps the whole parsed URL, credentials included, on `client.options`.
 * Comparing that object would print a password the first time an assertion failed, so
 * only host, port and database leave these functions — the three facts S2 talks about.
 *
 * ## Why it lives in the joiner zone
 *
 * Both probes reach the wiki layer and the kg package on purpose, which only `api` may
 * do: `API_ZONE` carries no boundary prohibition (`eslint.config.mjs:304-312`).
 */

import { afterEach, beforeEach, vi } from "vitest";

/** Variable the graph write path reads first, and the read path's fallback. */
export const AKS_VAR = "AKS_DATABASE_URL";

/** Variable that must win wherever both names are set. */
export const DATABASE_VAR = "DATABASE_URL";

/** The parts of postgres.js's parsed options the probes read; nothing else. */
export interface RawOptions {
  readonly host?: readonly string[] | undefined;
  readonly port?: readonly number[] | undefined;
  readonly database?: string | undefined;
}

/** A connection, as S2 compares one. Strings, because the driver mixes shapes. */
export interface Facts {
  readonly host: string;
  readonly port: string;
  readonly database: string;
}

/**
 * Project parsed options onto the three facts S2 compares.
 *
 * postgres.js parses `host` and `port` into ARRAYS on every client, even for a
 * single-host URL, so the comparison uses the first element of each and never the raw
 * options object.
 *
 * @param options - Parsed connection options from a live (never dialled) client.
 * @returns Host, port and database, as strings.
 */
export function factsOf(options: RawOptions): Facts {
  return {
    host: String(options.host?.[0] ?? ""),
    port: String(options.port?.[0] ?? ""),
    database: String(options.database ?? ""),
  };
}

/**
 * Project a DSN string onto the same three facts the parsed clients are read as.
 *
 * @param dsn - A connection string as a resolver or a caller handed it over.
 * @returns Host, port and database, as strings.
 */
export function factsFromDsn(dsn: string): Facts {
  const url = new URL(dsn);
  return {
    host: url.hostname,
    port: url.port,
    database: url.pathname.replace(/^\//, ""),
  };
}

/**
 * Give every case in the importing file its own environment, and the module graph with it.
 *
 * `test/setup/test-database-url.ts` seeds `AKS_DATABASE_URL` into every worker, so a case
 * that inherited the process environment would be "a database is configured" by accident.
 * The guard removes both names before each case and puts back exactly what it found —
 * a value returns as itself, an absent variable returns as absent — because that seeding
 * belongs to the run and not to the probe.
 *
 * The module graph is reset with the environment, for the same reason: `config.ts`
 * memoises on first access and `db.ts` builds its pool once, so a stale singleton would
 * answer with the previous case's DSN.
 *
 * Registered at import time, so an importing file's own `beforeEach` runs AFTER the reset
 * and can add its own per-case state on top of a clean environment.
 */
export function useGraphDsnEnvGuard(): void {
  let savedAks: string | undefined;
  let savedDatabase: string | undefined;

  beforeEach(() => {
    savedAks = process.env[AKS_VAR];
    savedDatabase = process.env[DATABASE_VAR];
    delete process.env[AKS_VAR];
    delete process.env[DATABASE_VAR];
    vi.resetModules();
  });

  afterEach(() => {
    if (savedAks === undefined) delete process.env[AKS_VAR];
    else process.env[AKS_VAR] = savedAks;
    if (savedDatabase === undefined) delete process.env[DATABASE_VAR];
    else process.env[DATABASE_VAR] = savedDatabase;
  });
}
