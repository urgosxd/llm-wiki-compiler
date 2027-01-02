/**
 * @file src/mcp/job-tool-read.ts
 * @description Shared read plumbing for the durable job MCP tools (ingest and compile).
 *
 * Both job families read a tenant-scoped table written by another process, resolve the
 * clock and stuck bound per call so a long-lived server follows an operator's change, and
 * answer a Stack refusal or a missing row with the same envelope shape. Keeping that here
 * leaves each tool module with its own contract — names, descriptions, schemas and
 * projections — and one copy of the plumbing both rely on.
 */
import { resolveIngestJobStuckAfterMs } from "../services/ingest/jobs/status.js";
import type { JobStatusOptions } from "../services/ingest/jobs/status.js";
import { errorResult, jsonResult } from "./result.js";
import { isRefusal, refusalResult, withTenantDatabase } from "./tenant-db.js";
import type { TenantDatabase } from "./tenant-db.js";

/** A tool result envelope a job read answers with. */
type JobToolResult = ReturnType<typeof errorResult> | ReturnType<typeof jsonResult>;

/**
 * The clock and the stuck bound a tool answer is described with.
 *
 * Resolved per call rather than at module load: a long-lived server would otherwise keep
 * describing rows against the bound it started with, and an operator who tuned the env
 * var would see no change without a restart. `new Date()` is the real instant for a tool
 * call — unlike the viewer route there is no host seam to pin, and the derivation itself
 * takes its clock as an argument.
 */
export function jobStatusOptions(): JobStatusOptions {
  return { now: new Date(), stuckAfterMs: resolveIngestJobStuckAfterMs() };
}

/**
 * Read one durable job row through the tenant seam and answer its rendered view.
 *
 * A Stack refusal is returned as the shared refusal envelope; an absent row answers the
 * caller's family-specific missing-job sentence, plain text and without a structured code.
 *
 * @param stackId - Stack the call names.
 * @param read - The family's single-row read.
 * @param missingMessage - The exact sentence a Stack that never had the id answers.
 * @param render - Projects the row with the read's clock and bound options.
 * @returns The MCP tool result.
 */
export async function readJobToolResult<T>(
  stackId: string,
  read: (db: TenantDatabase, resolved: string) => Promise<T | undefined>,
  missingMessage: string,
  render: (job: T, options: JobStatusOptions) => unknown,
): Promise<JobToolResult> {
  const result = await withTenantDatabase(read, stackId);
  if (isRefusal(result)) return refusalResult(result);
  if (result === undefined) return errorResult(missingMessage);
  return jsonResult(render(result, jobStatusOptions()));
}

/**
 * List one Stack's durable job rows and answer their rendered payload.
 *
 * One options object is resolved per answer and passed to every row, so two rows of the
 * same listing cannot disagree about whether the same silence counts as stuck.
 *
 * @param stackId - Stack the call names.
 * @param list - The family's listing read.
 * @param render - Projects the whole listing with one clock and bound options object.
 * @returns The MCP tool result.
 */
export async function listJobToolResult<T>(
  stackId: string,
  list: (db: TenantDatabase, resolved: string) => Promise<readonly T[]>,
  render: (jobs: readonly T[], options: JobStatusOptions) => unknown,
): Promise<JobToolResult> {
  const result = await withTenantDatabase(list, stackId);
  if (isRefusal(result)) return refusalResult(result);
  return jsonResult(render(result, jobStatusOptions()));
}
