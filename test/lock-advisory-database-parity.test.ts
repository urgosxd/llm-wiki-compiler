/**
 * @file The compilation lock lands in the SAME database the work uses.
 *
 * The defect this measures: `lock.ts` resolved `AKS_DATABASE_URL` alone while the
 * work it guards resolved the centralised precedence (`DATABASE_URL` first). Two
 * resolutions that both succeed and disagree mean the `pg_advisory_lock` is taken in
 * one database and the writes happen in another — and an advisory lock in the wrong
 * database is not a weaker lock, it is NO lock, because nothing else contends for
 * that session and that namespace.
 *
 * ## Why the assertion reads `pg_locks` and never the resolver
 *
 * Both ends of the old defect returned a perfectly good string, so asking either one
 * what it resolved would have passed on the broken code. The only question with an
 * answer is where the lock LANDED, which `pg_locks` reports per database.
 *
 * ## Why two databases, provisioned here
 *
 * `createSuiteDatabase` is not memoised, so two calls give two databases with the
 * schema applied. `perRunDatabase()` is deliberately NOT used: it rewrites
 * `AKS_DATABASE_URL` and the test resolver's override, which are the very inputs
 * this file has to control.
 *
 * `AKS_STACK_ID` is set in every case that expects a database lock, because the lock
 * is stack-gated by design (a project with no Stack locks a FILE, not a database).
 * That gate is asserted below so the fix cannot be mistaken for "every project now
 * locks Postgres".
 */

import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { acquireLock, releaseLock } from "../packages/wiki/src/utils/lock.js";
import { lockRegistry } from "../packages/wiki/src/utils/lock-postgres.js";
import { createSuiteDatabase } from "./fixtures/per-run-database.js";

/** Fail-fast bound for this file's own probe connections. */
const CONNECT_TIMEOUT_SECONDS = 10;

/** The database `DATABASE_URL` names — the one the work inherits. */
const PRIMARY = await createSuiteDatabase("lock-parity-primary");

/** The database `AKS_DATABASE_URL` names — the lock's old preference. */
const FALLBACK = await createSuiteDatabase("lock-parity-fallback");

/**
 * Advisory locks granted in THIS database.
 *
 * Filtered to this database because `pg_locks` is cluster-wide: both databases here
 * live on one server, so an unfiltered count would report the other one's lock.
 */
const ADVISORY_IN_THIS_DATABASE = `
  select count(*)::int as held
    from pg_locks l
   where l.locktype = 'advisory'
     and l.database = (select oid from pg_database where datname = current_database())
`;

/** How many advisory locks the database behind `url` reports right now. */
async function advisoryLocksIn(url: string): Promise<number> {
  const probe = postgres(url, {
    max: 1,
    connect_timeout: CONNECT_TIMEOUT_SECONDS,
    onnotice: () => undefined,
  });
  try {
    const rows = (await probe.unsafe(ADVISORY_IN_THIS_DATABASE)) as Array<{ held: number }>;
    return rows[0]?.held ?? -1;
  } finally {
    await probe.end({ timeout: 0 }).catch(() => undefined);
  }
}

/** A Stack keyed by `stackId`, with both database names pointing at different databases. */
function bothNames(stackId: string | undefined): NodeJS.ProcessEnv {
  const env: Record<string, string> = {
    DATABASE_URL: PRIMARY.url,
    AKS_DATABASE_URL: FALLBACK.url,
  };
  if (stackId !== undefined) env["AKS_STACK_ID"] = stackId;
  return env as NodeJS.ProcessEnv;
}

/** How many advisory locks each database reports right now. */
async function counts(): Promise<{ primary: number; fallback: number }> {
  return {
    primary: await advisoryLocksIn(PRIMARY.url),
    fallback: await advisoryLocksIn(FALLBACK.url),
  };
}

describe("the compilation lock and the work resolve one database", () => {
  let root: string;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "lock-parity-")));
  });

  afterEach(async () => {
    // Released HERE, not only in the test body: an assertion that fails before its own
    // `releaseLock` would otherwise leave the session holding a lock in the database the
    // NEXT test counts, and that test would fail for a reason that reads like a product
    // bug. The registry is process-global, so it is emptied in the same place.
    for (const held of lockRegistry.values()) await held.release();
    lockRegistry.clear();
    await rm(root, { recursive: true, force: true });
  });

  afterAll(async () => {
    await PRIMARY.drop();
    await FALLBACK.drop();
  });

  it("takes the lock in the DATABASE_URL database, not the AKS_DATABASE_URL one", async () => {
    const env = bothNames(randomUUID());

    expect(await acquireLock(root, { quiet: true, env })).toBe(true);
    expect(await counts()).toEqual({ primary: 1, fallback: 0 });

    await releaseLock(root, env);
    expect(await counts()).toEqual({ primary: 0, fallback: 0 });
  });

  it("still reaches the fallback name when it is the only one naming a database", async () => {
    const env = { AKS_STACK_ID: randomUUID(), AKS_DATABASE_URL: FALLBACK.url } as NodeJS.ProcessEnv;

    expect(await acquireLock(root, { quiet: true, env })).toBe(true);
    expect(await advisoryLocksIn(FALLBACK.url)).toBe(1);
    expect(await advisoryLocksIn(PRIMARY.url)).toBe(0);

    await releaseLock(root, env);
    expect(await advisoryLocksIn(FALLBACK.url)).toBe(0);
  });

  it("takes no database lock when the environment names no Stack", async () => {
    const env = bothNames(undefined);

    // The file lock, by design: a project with no Stack is not cross-host protected.
    expect(await acquireLock(root, { quiet: true, env })).toBe(true);
    expect(await advisoryLocksIn(PRIMARY.url)).toBe(0);
    expect(await advisoryLocksIn(FALLBACK.url)).toBe(0);

    await releaseLock(root, env);
  });
});
