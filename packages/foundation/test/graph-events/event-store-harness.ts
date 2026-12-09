/**
 * @file packages/foundation/test/graph-events/event-store-harness.ts
 * @description A throwaway Postgres the event-store suites own from start to finish: a private
 * `pgvector/pgvector:pg16` container, the repository's own schema runner applied to it, one seeded
 * Stack, and a handle of the exact type the store's seam describes.
 *
 * ## Why a container per suite, and never the project's database
 *
 * These suites write rows and, in the append-only suite, deliberately try to UPDATE and DELETE a row
 * as a role that holds the privilege. Pointing that at the database a developer or CI is using would
 * make the suite's subject somebody's data, and a refusal that depends on how that database was
 * granted proves nothing about this repository's SQL. So the subject database is created here, from
 * the image the repository already pins, and removed when the suite ends: what is asserted is this
 * checkout's `schema.sql` and `migration_graph_events.sql`, applied in the runner's own order.
 *
 * The port is Docker's choice (`--publish 127.0.0.1::5432`) so two suites -- or one suite and a
 * developer's own database -- cannot collide, and the port is read back from `docker port` rather
 * than assumed.
 *
 * ## Why the schema comes from `scripts/apply-schemas.sh` and not from this file
 *
 * That script is the operator's list, in dependency order: `schema.sql` first, the tenancy migration
 * that creates `llmwiki_app` later, and `migration_graph_events.sql` after both. A second copy of
 * that order here would be a second answer to "what does a complete database have", and the first
 * edit to one copy would make these suites measure a schema no operator runs. The script accepts a
 * `PSQL` wrapper precisely for the container case, so the same file that migrates a deployment
 * migrates this one.
 *
 * ## Why the driver is named here even though the store must not name it
 *
 * The store takes a `DatabaseHandle` -- `execute` and `transaction` -- and nothing more, so it never
 * touches `postgres`. A TEST has to build that handle, and the honest way to build it is the way
 * production builds it: `drizzle(postgres(url))`. `@repo/kg`'s `createClient`/`createDatabase` would
 * be the exact call, but this package may not import that dimension, which is the whole reason the
 * seam exists; `drizzle-orm` is already this package's own dependency, and the driver is the root
 * workspace's. `packages/llmwiki-kg/ts/src/foundation-database-handle.test.ts` holds the other half
 * of that claim: that the real handle satisfies the seam with no cast.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { promisify } from "node:util";

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import type { DatabaseHandle } from "../../src/index.js";
import type { GraphEventEnvelope } from "../../src/graph-events/types.js";

const run = promisify(execFile);

/** The repository's Postgres image: the one that carries the `vector` extension. */
const POSTGRES_IMAGE = "pgvector/pgvector:pg16";

/** The database and role `apply-schemas.sh` expects a fresh volume to have. */
const SUPERUSER = "aks";

/** Throwaway credential for a container that lives for one suite, on loopback. */
const THROWAWAY_PASSWORD = "probe-only";

/** The application role the tenancy migration creates and every grant in this schema names. */
export const APP_ROLE = "llmwiki_app";

/** How long a fresh container may take to accept connections. */
const READY_TIMEOUT_MS = 45_000;

/** How often readiness and the published port are re-tried while that budget lasts. */
const POLL_MS = 100;

/** Per-attempt connect timeout while the fresh container is still coming up. */
const CONNECT_TIMEOUT_SECONDS = 2;

/** How many pool connections one suite needs: a transaction, a read, and a probe. */
const POOL_SIZE = 4;

/** A running container, the handle over it, and the Stack the suite's events belong to. */
export interface EventStoreHarness {
  /** The handle the store is built over: satisfies `DatabaseHandle` with no cast. */
  readonly db: DatabaseHandle;
  /** A seeded Stack, whose id is what a transaction binds to `app.stack_id`. */
  readonly stackId: string;
  /** The connection string, for a suite that needs a second pool. */
  readonly url: string;
  /** Release the pool and remove the container. Safe to call twice. */
  stop(): Promise<void>;
}

/**
 * Start the throwaway database and apply the repository's schema to it.
 *
 * A failure after the container exists removes it before rethrowing, so a suite that cannot start
 * leaves no debris behind and no mystery container to explain.
 *
 * @returns The harness the suite runs against.
 * @throws When Docker is unavailable, the server never answers, or a schema file fails.
 */
export async function startEventStoreHarness(): Promise<EventStoreHarness> {
  const name = `ges-${randomBytes(5).toString("hex")}`;
  const url = await startContainer(name);
  try {
    await applySchemas(name);
    const client = postgres(url, {
      max: POOL_SIZE,
      connect_timeout: CONNECT_TIMEOUT_SECONDS,
      onnotice: () => undefined,
    });
    const db = drizzle(client);
    return {
      db,
      stackId: await createStack(db),
      url,
      stop: async () => {
        await client.end({ timeout: 5 });
        await removeContainer(name);
      },
    };
  } catch (error) {
    await removeContainer(name);
    throw error;
  }
}

/**
 * Create the container and wait for it to publish a reachable server.
 *
 * @param name - The container name this suite owns.
 * @returns The connection string on loopback.
 */
async function startContainer(name: string): Promise<string> {
  await run("docker", [
    "run", "-d", "--name", name,
    "-e", `POSTGRES_USER=${SUPERUSER}`,
    "-e", `POSTGRES_PASSWORD=${THROWAWAY_PASSWORD}`,
    "-e", `POSTGRES_DB=${SUPERUSER}`,
    "-p", "127.0.0.1::5432",
    POSTGRES_IMAGE,
  ]);
  const url = `postgres://${SUPERUSER}:${THROWAWAY_PASSWORD}@127.0.0.1:${await publishedPort(name)}/${SUPERUSER}`;
  await waitUntilReady(url);
  return url;
}

/**
 * The host port Docker assigned to the container's 5432.
 *
 * @param name - The container name.
 * @returns The port, as soon as Docker reports the mapping.
 * @throws When no mapping appears inside the readiness budget.
 */
async function publishedPort(name: string): Promise<string> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const { stdout } = await run("docker", ["port", name, "5432"]).catch(() => ({ stdout: "" }));
    const port = stdout.trim().split(":").pop() ?? "";
    if (port !== "") return port;
    await sleep(POLL_MS);
  }
  throw new Error(`${POSTGRES_IMAGE} published no port for ${name} within ${READY_TIMEOUT_MS}ms`);
}

/**
 * Poll the server until it answers, so a suite never races the entrypoint.
 *
 * @param url - The connection string.
 * @throws When no answer arrives inside the readiness budget, or Docker refused the connection.
 */
async function waitUntilReady(url: string): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let lastError: unknown = new Error("the server was never asked");
  while (Date.now() < deadline) {
    const probe = postgres(url, {
      max: 1,
      connect_timeout: CONNECT_TIMEOUT_SECONDS,
      onnotice: () => undefined,
    });
    try {
      await probe`select 1`;
      await probe.end({ timeout: 5 });
      return;
    } catch (error) {
      lastError = error;
      await probe.end({ timeout: 5 }).catch(() => undefined);
      await sleep(POLL_MS);
    }
  }
  throw new Error(`no server answered ${url} within ${READY_TIMEOUT_MS}ms: ${String(lastError)}`);
}

/**
 * Apply every schema and migration the operator runner registers, in its own order.
 *
 * `PSQL` is the wrapper the script documents for a containerised server: the file lives on the host,
 * so it is piped to `psql` running INSIDE the container.
 *
 * @param name - The container name.
 * @throws When the script exits non-zero, with its stderr in the message.
 */
async function applySchemas(name: string): Promise<void> {
  const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
  const script = path.join(repoRoot, "scripts", "apply-schemas.sh");
  await run("bash", [script], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PSQL: `docker exec -i ${name} psql -U ${SUPERUSER} -d ${SUPERUSER}`,
    },
  });
}

/**
 * Seed one Stack, since every event row references `public.stacks(id)`.
 *
 * A suite that needs a log of its own -- the replay suite does, because every append into the
 * harness Stack is visible to a whole-log read -- calls this and binds the Stack it got.
 *
 * @param db - The handle over the fresh database.
 * @returns The new Stack's id.
 */
export async function createStack(db: DatabaseHandle): Promise<string> {
  const suffix = randomBytes(4).toString("hex");
  const rows = await db.execute<{ id: string }>(
    sql`insert into public.stacks (name, domain) values (${`event-store ${suffix}`}, ${`event-store-${suffix}`}) returning id`,
  );
  const stackId = rows[0]?.id;
  if (stackId === undefined) throw new Error("the seeded Stack returned no id");
  return stackId;
}

/**
 * Stop and remove the container. Best effort: a suite that already stopped it must not fail here.
 *
 * @param name - The container name.
 */
async function removeContainer(name: string): Promise<void> {
  await run("docker", ["rm", "-f", name]).catch(() => undefined);
}

/**
 * Run one unit of work inside a transaction bound to the harness Stack.
 *
 * This is the shape every production caller has: a transaction that already knows which tenant it is
 * for, which is what makes `append` able to write `stack_id` without taking it as a parameter.
 *
 * @param harness - The harness whose Stack is bound.
 * @param work - The unit of work.
 * @returns Whatever `work` returned, after the commit.
 * @typeParam T - The unit of work's result.
 */
export function inTransaction<T>(
  harness: EventStoreHarness,
  work: (tx: DatabaseHandle) => Promise<T>,
): Promise<T> {
  return inStackTransaction(harness, harness.stackId, work);
}

/**
 * Run one unit of work bound to a Stack of the caller's choosing.
 *
 * @param harness - The harness whose database is used.
 * @param stackId - The Stack to bind to `app.stack_id`.
 * @param work - The unit of work.
 * @returns Whatever `work` returned, after the commit.
 * @typeParam T - The unit of work's result.
 */
export function inStackTransaction<T>(
  harness: EventStoreHarness,
  stackId: string,
  work: (tx: DatabaseHandle) => Promise<T>,
): Promise<T> {
  return harness.db.transaction(async (tx) => {
    await bindTenant(tx, stackId);
    return work(tx);
  });
}

/**
 * Run one unit of work inside a transaction that carries `role` AND the tenant binding.
 *
 * The role is dropped first and the tenant bound after it, in that order: `SET LOCAL ROLE` is
 * transaction-scoped, and a binding set before it would be evaluated against a scope the statements
 * no longer run in -- the defect `test/fixtures/role-scoped-db.ts` records.
 *
 * @param harness - The harness whose Stack is bound.
 * @param role - The role every statement in the unit of work runs as.
 * @param work - The unit of work.
 * @returns Whatever `work` returned, after the commit.
 * @typeParam T - The unit of work's result.
 */
export function inRoleTransaction<T>(
  harness: EventStoreHarness,
  role: string,
  work: (tx: DatabaseHandle) => Promise<T>,
): Promise<T> {
  return harness.db.transaction(async (tx) => {
    await tx.execute(sql.raw(`set local role ${role}`));
    await bindTenant(tx, harness.stackId);
    return work(tx);
  });
}

/**
 * Bind the tenant the way every caller in this tree does: transaction-locally.
 *
 * @param tx - The transaction to bind.
 * @param stackId - The Stack the unit of work belongs to.
 */
export async function bindTenant(tx: DatabaseHandle, stackId: string): Promise<void> {
  await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
}

/**
 * How many events the log holds, counted as the superuser so no policy can hide a row.
 *
 * @param harness - The harness to count in.
 * @returns The row count.
 */
export async function countEvents(harness: EventStoreHarness): Promise<number> {
  const rows = await harness.db.execute<{ total: number }>(
    sql`select count(*)::int as total from public.graph_events`,
  );
  return rows[0]?.total ?? -1;
}

/**
 * The SQLSTATE a thrown value carries, wherever in its cause chain it lives.
 *
 * Drizzle wraps a driver error, so a suite asserting on a refusal has to look one level down; this is
 * the same walk the store performs, kept in the harness because the suites need it for refusals the
 * store does not translate (a privilege error, for instance).
 *
 * @param error - Whatever was thrown.
 * @returns The SQLSTATE, or `undefined` when the chain carries none.
 */
export function sqlStateOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null && typeof current === "object"; depth += 1) {
    const candidate = current as { code?: unknown; cause?: unknown };
    if (typeof candidate.code === "string") return candidate.code;
    current = candidate.cause;
  }
  return undefined;
}

/**
 * A promise one step of a suite settles and another step waits on.
 *
 * Used by the concurrency suite to state the INTERLEAVING it needs (the winner is still holding its
 * index entry when the loser reaches its insert) instead of paying for it with a sleep.
 */
export interface Deferred<T> {
  /** Resolved once, when {@link Deferred.settle} is called. */
  readonly promise: Promise<T>;
  /** Settle the promise. Calling it twice is a no-op for the first value. */
  settle(value: T): void;
}

/**
 * Build a {@link Deferred}.
 *
 * @returns The deferred value.
 * @typeParam T - What it resolves to.
 */
export function deferred<T>(): Deferred<T> {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, settle: (value: T) => settle(value) };
}

/**
 * Wait until a session is blocked on the stream-version unique index.
 *
 * The concurrency suite needs one ordering fact: the loser is waiting on the winner's uncommitted
 * index entry BEFORE the winner commits. A sleep would be a guess about how long that takes; this
 * asks the server, which knows, and fails loudly when the state never arrives rather than asserting
 * on a race that was not staged.
 *
 * @param harness - The harness to observe.
 * @param timeoutMs - How long the blocked insert may take to appear.
 * @throws When no session reaches that wait inside the budget.
 */
export async function waitForBlockedInsert(
  harness: EventStoreHarness,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await harness.db.execute<{ total: number }>(sql`
      select count(*)::int as total from pg_stat_activity
      where datname = current_database()
        and wait_event_type = 'Lock'
        and query ilike 'insert into public.graph_events%'`);
    if ((rows[0]?.total ?? 0) > 0) return;
    await sleep(POLL_MS);
  }
  throw new Error(`no session was blocked on the event insert within ${timeoutMs}ms`);
}

/**
 * One event as an appender states it, with everything but identity and version defaulted.
 *
 * @param streamKey - The stream's domain identity.
 * @param streamVersion - The version this event registers.
 * @param overrides - Any field this suite needs to state differently.
 * @returns The envelope.
 */
export function graphEvent(
  streamKey: string,
  streamVersion: number,
  overrides: Partial<GraphEventEnvelope<Record<string, unknown>>> = {},
): GraphEventEnvelope<Record<string, unknown>> {
  return {
    graphKind: "kg",
    streamKind: "node",
    streamKey,
    streamVersion,
    eventType: "node.declared",
    schemaVersion: 1,
    jobId: null,
    payload: { key: streamKey, version: streamVersion },
    metadata: { sourceHash: "sha256-of-the-source" },
    occurredAt: new Date("2026-01-02T03:04:05.678Z"),
    ...overrides,
  };
}
