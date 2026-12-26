/**
 * @file packages/llmwiki-kg/ts/src/core/compile-lock.ts
 * @description Non-blocking, session-scoped PostgreSQL advisory locks for the KG compile phase.
 *
 * ## Why session-scoped and on a reserved connection
 *
 * A compile calls a provider between its write transactions, so the lock may not live inside a
 * transaction (`pg_try_advisory_xact_lock` would end at COMMIT/ROLLBACK, and holding a transaction
 * across the provider call is S44's forbidden shape). An advisory lock belongs to a SESSION, and a
 * pooled client hands connections back after each query, so the lock is taken on a connection
 * RESERVED for the whole run and released (with the connection closed) in the caller's `finally`.
 *
 * ## Why non-blocking
 *
 * The routes answer `409 busy` when another compile holds the key; a blocking acquisition would
 * hold the HTTP request open instead of saying so. `tryAcquire` takes every key or none: a busy key
 * releases what it already took and returns `undefined`.
 *
 * ## Keys
 *
 * The two-int form keeps this package's keys in their own namespace, a function of the Stack or
 * document id (never of a host or path). A hash collision can only serialize two unrelated compiles;
 * it can never admit two writers into one key.
 */
import { configuredDatabaseUrl } from "../database-url.js";
import { createClient } from "../db.js";

/** Namespace for the KG compile locks (not the wiki compiler's). */
const LOCK_NAMESPACE = 0x4b47;

/** Seconds to wait for a connection before treating the lock as unavailable. */
const CONNECT_TIMEOUT_SECONDS = 10;

/** A held set of compile locks; `release` is idempotent. */
export interface HeldCompileLocks {
  /** Release every key taken and close the reserved connection. Safe to call twice. */
  release(): Promise<void>;
}

/** The lock seam the compile routes consult before they compile anything. */
export interface CompileLock {
  /**
   * Try to take every key without waiting.
   *
   * @param keys - Stable identities to lock, in a deterministic order.
   * @returns The held lock, or `undefined` when any key is already held.
   */
  tryAcquire(keys: readonly string[]): Promise<HeldCompileLocks | undefined>;
}

/** The Stack-wide compile key: held by `POST /stacks/:stackId/compile-kg`. */
export function stackCompileLockKey(stackId: string): string {
  return `kg:compile:stack:${stackId}`;
}

/** The per-document compile key: held by a document compile and by the whole-stack run. */
export function documentCompileLockKey(documentId: string): string {
  return `kg:compile:document:${documentId}`;
}

/** A lock bound to one database DSN. */
export function createCompileLock(dsn: string): CompileLock {
  return { tryAcquire: (keys) => tryAcquireCompileLocks(dsn, keys) };
}

/**
 * The production lock: dials the DSN the environment NAMED, never the vendored default.
 *
 * `database-url.ts` states the rule for a compilation lock: locking against the default would take
 * a lock in a database nothing else touches, which excludes nobody while the code believes it holds
 * exclusivity. A deployment with no database configured therefore gets a loud refusal instead.
 */
export const defaultCompileLock: CompileLock = {
  tryAcquire: (keys) => {
    const dsn = configuredDatabaseUrl();
    if (dsn === undefined) {
      throw new Error(
        "The compile lock requires a configured database: set DATABASE_URL or AKS_DATABASE_URL.",
      );
    }
    return tryAcquireCompileLocks(dsn, keys);
  },
};

/** A connection checked out of the pool, holding the advisory locks. */
type ReservedConnection = Awaited<ReturnType<ReturnType<typeof createClient>["reserve"]>>;

/** The client owning a reserved connection. */
type PostgresClient = ReturnType<typeof createClient>;

/** Tries one key on the reserved session. */
async function tryKey(reserved: ReservedConnection, key: string): Promise<boolean> {
  const rows = await reserved<{ acquired: boolean }[]>`
    select pg_try_advisory_lock(${LOCK_NAMESPACE}::int, hashtext(${key})::int) as acquired
  `;
  return rows[0]?.acquired === true;
}

/** Unlocks the keys already taken, swallowing a failure that closing the connection makes moot. */
async function unlockKeys(
  reserved: ReservedConnection,
  keys: readonly string[],
): Promise<void> {
  for (const key of keys) {
    try {
      await reserved`select pg_advisory_unlock(${LOCK_NAMESPACE}::int, hashtext(${key})::int)`;
    } catch {
      // Closing the connection drops its advisory locks anyway.
    }
  }
}

/**
 * Tries every key on one reserved session, all or none.
 *
 * @param dsn - PostgreSQL connection string.
 * @param keys - Keys to take, in order.
 * @returns The held lock, or `undefined` when any key was busy.
 * @throws When the connection itself cannot be established.
 */
export async function tryAcquireCompileLocks(
  dsn: string,
  keys: readonly string[],
): Promise<HeldCompileLocks | undefined> {
  const client = createClient(dsn, CONNECT_TIMEOUT_SECONDS);
  let reserved: ReservedConnection;
  try {
    reserved = await client.reserve();
  } catch (error) {
    await client.end({ timeout: 0 });
    throw error;
  }
  const acquired: string[] = [];
  try {
    for (const key of keys) {
      if (!(await tryKey(reserved, key))) {
        await unlockKeys(reserved, acquired);
        await reserved.release();
        await client.end({ timeout: 0 });
        return undefined;
      }
      acquired.push(key);
    }
  } catch (error) {
    await unlockKeys(reserved, acquired);
    await reserved.release();
    await client.end({ timeout: 0 });
    throw error;
  }
  return { release: releaseSession(reserved, client, acquired) };
}

/** Builds the idempotent release closure for one reserved connection. */
function releaseSession(
  reserved: ReservedConnection,
  client: PostgresClient,
  keys: readonly string[],
): () => Promise<void> {
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    await unlockKeys(reserved, keys);
    await reserved.release();
    await client.end({ timeout: 0 });
  };
}
