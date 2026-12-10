/**
 * @file packages/api/src/host/retraction-harness.ts
 * @description The world a source-retraction suite runs against: a bound host on a scratch project,
 * the Stack the fixture installed, the row counts a refusal must not move, and the request shape the
 * retraction endpoint is called with.
 *
 * ## Why this is a fixture and not three copies of four helpers
 *
 * `api-source-retraction.test.ts`, `api-source-retraction-coherence.test.ts` and
 * `api-source-retraction-auth.test.ts` boot the same listener over the same scratch root and ask the
 * same two questions of the database — does this identity still have a document row, and how many job
 * rows does the Stack hold. The copies drifted in the only way copies do, and the codebase health
 * tool measured four clone groups across them. The home is beside the suites, matching
 * `api-resolutions-harness.ts` and `running-host.ts`: a host harness has to import `./server.js`, and
 * `test/fixtures/` is fenced from importing `packages/api` by the boundary ratchet (`wiki must not
 * import api`), which is the rule that moved this file here on its first gate run.
 *
 * ## Why the lifecycle is registered HERE rather than retyped per suite
 *
 * A suite that forgets to close a host leaks a listener and a pool into the next case; one that
 * closes it twice throws. The arrays and the release live together, so a case calls
 * {@link cleanupRetractionHosts} from its own `afterEach` — one line, no shape to get wrong, and the
 * pre-existing suites that still carry an inline copy of this keep working exactly as they did.
 */
import path from "node:path";
import { expect } from "vitest";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { DatabaseHandle } from "@repo/foundation";
import { buildViewerSnapshot } from "@repo/wiki/viewer-snapshot";
import { createDimensionsDatabase } from "@repo/wiki/dimensions-activation";
import { startHost, type HostHandle } from "./server.js";
import { scratchProjectRoot } from "../../../../test/fixtures/host-scratch.js";

/** A bound host, the Stack it serves, and the scratch root it was booted over. */
export interface HostWorld {
  /** `http://host:port` the listener actually bound. */
  readonly origin: string;
  /** The Stack `useStackEnv` installed for this suite. */
  readonly stackId: string;
  /** The project root the mutation endpoints write under. */
  readonly root: string;
}

/** One request's status with its parsed body. */
export interface WireAnswer {
  /** HTTP status the listener answered with. */
  readonly status: number;
  /** Parsed JSON body. */
  readonly body: Record<string, unknown>;
}

/** A Stack's two row counts, the pair a rejected request must leave identical. */
export interface StoredRowCounts {
  /** `stack_documents` rows in the Stack. */
  readonly documents: number;
  /** `wiki.ingest_job` rows in the Stack. */
  readonly jobs: number;
}

/** Every host and scratch root these helpers created, released by {@link cleanupRetractionHosts}. */
const hosts: HostHandle[] = [];
const roots: string[] = [];

/**
 * The REAL `fetch`, taken at module load, before any suite can install a provider double.
 *
 * `installFetchStub` replaces the global with a double that answers two provider paths and 404s
 * everything else, so a request to the host under test sent through the global is answered by the
 * double instead of by the listener. Capturing the reference here keeps the two wires apart for
 * every suite that reuses this harness, including the ones that ingest first.
 */
const WIRE_FETCH = globalThis.fetch;

/** The Stack `useStackEnv` installed; a suite cannot run without one. */
function retractionStackId(): string {
  const id = process.env["AKS_STACK_ID"];
  if (id === undefined) throw new Error("useStackEnv installed no AKS_STACK_ID");
  return id;
}

/**
 * Boot a host over a fresh scratch project, which is what mounts the mutation endpoints.
 *
 * @param prefix - Distinguishes this suite's temp dirs from a neighbour's in the same run.
 * @param prepare - Runs BEFORE the snapshot is built, so a suite can write its sources first.
 * @returns The origin, the Stack and the root.
 */
export async function startRetractionHost(
  prefix: string,
  prepare?: (root: string) => Promise<void> | void,
): Promise<HostWorld> {
  const root = await scratchProjectRoot(prefix);
  roots.push(root);
  await prepare?.(root);
  const handle = await startHost({
    viewerSnapshot: await buildViewerSnapshot(root),
    port: 0,
    projectRoot: root,
  });
  hosts.push(handle);
  return { origin: `http://${handle.host}:${handle.port}`, stackId: retractionStackId(), root };
}

/** Close every host and remove every scratch root the cases so far created. */
export async function cleanupRetractionHosts(): Promise<void> {
  for (const host of hosts.splice(0)) await host.close();
  const { rm } = await import("node:fs/promises");
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
}

/** Run one unit of work on a scratch database handle, closed afterwards. */
export async function withDatabase<T>(run: (db: DatabaseHandle) => Promise<T>): Promise<T> {
  const { db, close } = createDimensionsDatabase();
  try {
    return await run(db);
  } finally {
    await close();
  }
}

/** One `count(*)` over a statement these helpers build. */
async function countRows(statement: SQL): Promise<number> {
  return withDatabase(async (db) => (await db.execute<{ n: number }>(statement))[0]?.n ?? 0);
}

/** How many document rows this Stack holds, all identities together. */
export async function documentCount(): Promise<number> {
  return countRows(sql`select count(*)::int as n from stack_documents where stack_id = ${retractionStackId()}`);
}

/** How many job rows this Stack holds, in the store the enqueue path writes. */
async function jobCount(): Promise<number> {
  return countRows(sql`select count(*)::int as n from wiki.ingest_job where stack_id = ${retractionStackId()}`);
}

/**
 * How many document rows this Stack holds for ONE source identity.
 *
 * ## Why this is a raw read
 *
 * `GET /stacks/:stackId/documents` is the public listing for these rows, and it answers
 * `DocumentResponse`, which carries `filename` and NOT `storage_path`. So the public read can name a
 * document by title, but it cannot attribute a count to the IDENTITY a `DELETE` takes -- and an
 * absence asserted against a removal is the absence of rows for that identity. Reading the row by
 * `storage_path` is therefore the only way to pair a zero with the identity the request named; a
 * caller that only needs "what does this Stack hold" should use the listing instead.
 *
 * @param identity - The source identity, which is what `storage_path` records.
 */
export async function documentsFor(identity: string): Promise<number> {
  // A FORGOTTEN document is closed, not erased (S21e), so the served population is what a retraction
  // moves out of the reads — the same predicate `documentCount` and the document listing apply.
  return countRows(sql`
    select count(*)::int as n from stack_documents
    where stack_id = ${retractionStackId()} and storage_path = ${identity}
      and forgotten_at is null
  `);
}

/** Both Stack-wide counts at one instant, so a comparison is one assertion. */
export async function storedRowCounts(): Promise<StoredRowCounts> {
  return { documents: await documentCount(), jobs: await jobCount() };
}

/**
 * Insert one `stack_documents` row for a source identity, as an ingest leaves it.
 *
 * The id is RETURNED because a caller publishing these rows has to name the row it published:
 * `GET /stacks/:stackId/sources` answers one entry per document keyed by `documentId`, so an
 * assertion on that member needs the value Postgres chose. Suites that only need the row ignore it.
 *
 * @param identity - The source identity, which is what `storage_path` records.
 * @param sourceHash - Content hash; two rows may share an identity but never this value per Stack.
 * @returns The `stack_documents.id` the row was given.
 */
export async function seedDocumentRow(identity: string, sourceHash: string): Promise<string> {
  return withDatabase(async (db) => {
    const rows = await db.execute<{ id: string }>(sql`
      insert into stack_documents (stack_id, filename, storage_path, size_bytes, source_hash)
      values (
        ${retractionStackId()}, ${path.basename(identity)}, ${identity}, ${1}, ${sourceHash}
      )
      returning id
    `);
    const id = rows[0]?.id;
    if (id === undefined) throw new Error("insert into stack_documents returned no row");
    return id;
  });
}

/** Insert a job row that is still in flight, as a running ingest leaves one. */
export async function seedRunningJob(source: string): Promise<void> {
  const id = "ing_runningsourceseeding0000";
  const stamp = new Date().toISOString();
  const payload = {
    id,
    source,
    createdAt: stamp,
    updatedAt: stamp,
    ingest: { status: "running", attempts: [] },
    compile: { status: "queued", progress: null },
  };
  await withDatabase(async (db) => {
    await db.execute(sql`
      insert into wiki.ingest_job
        (stack_id, job_id, source, ingest_status, compile_status, payload, created_at, updated_at)
      values (
        ${retractionStackId()}, ${id}, ${source}, ${"running"}, ${"queued"},
        ${JSON.stringify(payload)}::jsonb, ${stamp}::timestamptz, ${stamp}::timestamptz
      )
    `);
  });
}

/**
 * DELETE one source identity from a world's Stack.
 *
 * The identity is percent-encoded into ONE segment, which is how a client sends a path or a URL: the
 * endpoint decodes the remainder, so an identity with slashes arrives intact.
 *
 * @param world - The host and Stack to address.
 * @param identity - Source identity, in clear text.
 * @param apiKey - Value for `X-API-Key`; omitted when the suite runs without a configured key.
 * @returns The status with the parsed body.
 */
export async function deleteSource(
  world: HostWorld,
  identity: string,
  apiKey?: string,
): Promise<WireAnswer> {
  const res = await WIRE_FETCH(
    `${world.origin}/stacks/${world.stackId}/sources/${encodeURIComponent(identity)}`,
    {
      method: "DELETE",
      headers: {
        origin: world.origin,
        ...(apiKey === undefined ? {} : { "x-api-key": apiKey }),
      },
    },
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/**
 * Assert a refusal that moved nothing: the status, the exact code and the same stored counts.
 *
 * The assertion is the one every rejection case already made, in one place, so a case cannot check
 * two of the three effects and quietly drop the third.
 *
 * @param answer - What the request answered.
 * @param status - HTTP status the refusal must carry.
 * @param code - `error.code` the refusal must carry, with any message.
 * @param before - Counts taken before the request.
 */
export async function expectRefusal(
  answer: WireAnswer,
  status: number,
  code: string,
  before: StoredRowCounts,
): Promise<void> {
  expect(answer.status).toBe(status);
  expect(answer.body).toEqual({ error: { code, message: expect.any(String) } });
  expect(await storedRowCounts()).toEqual(before);
}
