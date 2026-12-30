/**
 * @file src/services/compile-jobs/store.ts
 * @description Durable read/write of `wiki.compile_job` under the tenant seam.
 *
 * Every statement runs inside `withTenant` AND repeats `where stack_id = ...`, because
 * the policy is inert under a bypassing role (the reason `page-store.ts` documents).
 * The upsert applies only when the incoming snapshot is not older than the stored row,
 * so a late write cannot undo a settle; equal timestamps apply, exactly as in the
 * ingest store.
 */
import { sql } from "drizzle-orm";
import { withTenant } from "../../dimensions/wiki/page-store.js";
import type { DimensionOutcome } from "../../dimensions/outcome.js";
import { COMPILE_MODES, DEFAULT_COMPILE_MODE, type CompileMode } from "../../utils/types.js";
import { mintCompileJobId } from "./id.js";
import {
  queuedCompileSteps,
  type CompileJob,
  type CompileJobLint,
  type CompileJobStatus,
  type CompileStep,
  type CreateCompileJobInput,
} from "./types.js";

/** The database handle shape, taken from `withTenant` like the ingest store does. */
type Database = Parameters<typeof withTenant>[0];

/** How many jobs a listing returns when the caller does not say otherwise. */
const DEFAULT_LIST_LIMIT = 50;

/** Largest listing this module returns: the ingest queue's 50-job cap. */
const MAX_LIST_LIMIT = 50;

/** The columns every compile-job select returns, with timestamps as text. */
const COMPILE_JOB_COLUMNS = sql`job_id, status, mode, steps, lint, dimensions,
  to_json(created_at) #>> '{}' as created_at,
  to_json(updated_at) #>> '{}' as updated_at`;

/** The closed set of persisted statuses. */
const STATUSES: ReadonlySet<string> = new Set(["running", "done", "failed", "busy", "partial"]);

/** The lint snapshot a fresh job carries before any step reports one. */
const INITIAL_LINT: CompileJobLint = {
  verdict: "proceed",
  byDimension: {},
  findingsByDimension: {},
};

/** One row as the database returns it. */
export type StoredCompileJobRow = {
  readonly job_id: unknown;
  readonly status: unknown;
  readonly mode: unknown;
  readonly steps: unknown;
  readonly lint: unknown;
  readonly dimensions: unknown;
  readonly created_at: unknown;
  readonly updated_at: unknown;
};

/** True when `value` is a non-null, non-array object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** True when `value` is one of the persisted compile-job statuses. */
function isCompileJobStatus(value: unknown): value is CompileJobStatus {
  return typeof value === "string" && STATUSES.has(value);
}

/** True when `value` names one of the wiki compile modes. */
function isCompileMode(value: unknown): value is CompileMode {
  return typeof value === "string" && (COMPILE_MODES as readonly string[]).includes(value);
}

/** Normalize a timestamp column value to UTC ISO-8601 with millisecond precision. */
function isoOf(value: unknown): string | undefined {
  const parsed = new Date(String(value));
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : undefined;
}

/**
 * Map one database row onto a snapshot, or decline when it is not readable.
 *
 * Exported because the reaper reads rows straight from `wiki.compile_job` too.
 *
 * @param row - Row with the columns this module selects.
 * @returns The snapshot, or `undefined` for an unreadable row.
 */
export function parseStoredCompileJob(row: StoredCompileJobRow): CompileJob | undefined {
  const createdAt = isoOf(row.created_at);
  const updatedAt = isoOf(row.updated_at);
  if (
    typeof row.job_id !== "string" ||
    createdAt === undefined ||
    updatedAt === undefined ||
    !isCompileJobStatus(row.status) ||
    !isCompileMode(row.mode) ||
    !Array.isArray(row.steps) ||
    !isRecord(row.lint) ||
    !Array.isArray(row.dimensions)
  ) {
    return undefined;
  }
  return {
    id: row.job_id,
    status: row.status,
    mode: row.mode,
    createdAt,
    updatedAt,
    steps: row.steps as readonly CompileStep[],
    lint: row.lint as unknown as CompileJobLint,
    dimensions: row.dimensions as readonly DimensionOutcome[],
  };
}

/**
 * Persist one compile-job snapshot, replacing whatever was stored.
 *
 * @param db - Database handle.
 * @param stackId - Tenant the job belongs to; also what the RLS policy binds.
 * @param job - The complete snapshot to store.
 */
export async function saveCompileJob(db: Database, stackId: string, job: CompileJob): Promise<void> {
  await withTenant(db, stackId, async (tx) => {
    await tx.execute(sql`
      insert into wiki.compile_job
        (stack_id, job_id, status, mode, steps, lint, dimensions, created_at, updated_at)
      values (
        ${stackId}, ${job.id}, ${job.status}, ${job.mode},
        ${JSON.stringify(job.steps)}::jsonb,
        ${JSON.stringify(job.lint)}::jsonb,
        ${JSON.stringify(job.dimensions)}::jsonb,
        ${job.createdAt}::timestamptz, ${job.updatedAt}::timestamptz
      )
      on conflict (stack_id, job_id) do update set
        status = excluded.status,
        mode = excluded.mode,
        steps = excluded.steps,
        lint = excluded.lint,
        dimensions = excluded.dimensions,
        updated_at = excluded.updated_at
      where compile_job.updated_at <= excluded.updated_at
    `);
  });
}

/**
 * Mint a new compile job and insert its first snapshot.
 *
 * @param db - Database handle.
 * @param stackId - Tenant that owns the new job.
 * @param input - Optional initial steps, lint, dimensions and clock.
 * @returns The created snapshot, id `cmp_<ULID>`.
 */
export async function createCompileJob(
  db: Database,
  stackId: string,
  input: CreateCompileJobInput = {},
): Promise<CompileJob> {
  const at = (input.now ?? new Date()).toISOString();
  const job: CompileJob = {
    id: mintCompileJobId(),
    status: input.status ?? "running",
    mode: input.mode ?? DEFAULT_COMPILE_MODE,
    createdAt: at,
    updatedAt: at,
    steps: input.steps ?? queuedCompileSteps(),
    lint: input.lint ?? INITIAL_LINT,
    dimensions: input.dimensions ?? [],
  };
  await saveCompileJob(db, stackId, job);
  return job;
}

/**
 * Read one compile job by id for one tenant.
 *
 * @param db - Database handle.
 * @param stackId - Tenant the caller is asking about.
 * @param jobId - `cmp_<ULID>` identity.
 * @returns The snapshot, or `undefined` when this Stack never had that job.
 */
export async function readCompileJob(
  db: Database,
  stackId: string,
  jobId: string,
): Promise<CompileJob | undefined> {
  const rows = await withTenant(db, stackId, (tx) =>
    tx.execute<StoredCompileJobRow>(sql`
      select ${COMPILE_JOB_COLUMNS}
      from wiki.compile_job
      where stack_id = ${stackId} and job_id = ${jobId}
    `),
  );
  const row = rows[0];
  return row === undefined ? undefined : parseStoredCompileJob(row);
}

/**
 * List this Stack's compile jobs, newest transition first.
 *
 * @param db - Database handle.
 * @param stackId - Tenant whose jobs are listed.
 * @param limit - Cap on returned rows; clamped to `[1, MAX_LIST_LIMIT]`.
 * @returns Every readable snapshot, newest first.
 */
export async function listCompileJobs(
  db: Database,
  stackId: string,
  limit: number = DEFAULT_LIST_LIMIT,
): Promise<readonly CompileJob[]> {
  const capped = Math.min(Math.max(1, Math.trunc(limit)), MAX_LIST_LIMIT);
  const found = await withTenant(db, stackId, (tx) =>
    tx.execute<StoredCompileJobRow>(sql`
      select ${COMPILE_JOB_COLUMNS}
      from wiki.compile_job
      where stack_id = ${stackId}
      order by updated_at desc
      limit ${capped}
    `),
  );
  return found.flatMap((row) => {
    const job = parseStoredCompileJob(row);
    return job === undefined ? [] : [job];
  });
}
