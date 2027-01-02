/**
 * @file src/mcp/compile-job-tools.ts
 * @description MCP tools that read the durable compile-job table: list one Stack's
 * recent compile jobs and read one job's full wire view.
 *
 * ## Why these read Postgres and not the host
 *
 * A compile job is owned by the host that accepted it (`POST /api/compile/jobs`), and
 * its live state lives in that process. MCP is a different process — stdio, or the HTTP
 * mount's own session — so the durable `wiki.compile_job` row is the copy a client on
 * this side can read, exactly as the ingest job tools read `wiki.ingest_job`.
 *
 * ## Why there is no create or delete tool here
 *
 * Starting a compile is the host's mutation path: project lock, async compile runner
 * and the single-writer lock that owns it. A second process starting one would race the
 * host, and deleting a row would hide a job an operator still needs to see. These two
 * tools are read-only; the compile-job contract they publish is the HTTP routes' own
 * (`CompileJobView`, `{ jobs }`, and a fixed 50-row cap with no filtering or paging).
 *
 * ## Why the views go through `compileJobViewOf`
 *
 * The derived `statusReason` and `stalledSince` are a read-time projection, not stored
 * columns. Hand-projecting a row here would drop them or spell them differently from
 * the HTTP route, so both tools reuse the route's projector and share one clock/bound
 * per answer.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
// Imported by relative path, NOT through `compiler-cli`.
//
// The core's declaration build resolves a narrower graph than the root bundle, and
// these modules transitively import `llmwiki-kg`, which that build cannot resolve —
// re-exporting them from `compiler-cli.ts` broke `npm run build` with
// "Cannot find module '@repo/kg'". `src/mcp/**` ships in the ROOT bundle, which
// resolves the package fine, so reaching the source directly keeps both builds green
// without widening the core's surface.
import { listCompileJobs, readCompileJob } from "../services/compile-jobs/store.js";
import { compileJobViewOf } from "../services/compile-jobs/view.js";
import { listJobToolResult, readJobToolResult } from "./job-tool-read.js";
import { STACK_ARG_REQUIRED_NOTE, STACK_ID_SCHEMA } from "./stack-arg.js";
/** Register the durable compile-job read tools. */
export function registerCompileJobTools(server: McpServer): void {
  registerCompileJobStatusTool(server);
  registerCompileJobsListTool(server);
}

/** Register `compile_job_status`: one durable compile job projected to its wire view. */
function registerCompileJobStatusTool(server: McpServer): void {
  server.registerTool(
    "compile_job_status",
    {
      title: "Compile Job Status",
      description:
        "Read one compile job by id, returning its full compile-job view (`id`, `kind`, " +
        "`stackId`, `source`, `status`, `mode`, `createdAt`, `updatedAt`, `steps`, " +
        "`dimensions`, `lint`, and `statusReason`/`stalledSince` when they apply). Reads " +
        "the durable record the host writes, so it answers across processes. A job id this " +
        "Stack never had answers the plain-text error `No compile job '<jobId>' for this " +
        "Stack.` Read-only: it creates no job and changes nothing. " +
        STACK_ARG_REQUIRED_NOTE,
      inputSchema: {
        jobId: z.string().describe("Compile job id, of the form cmp_<ULID>."),
        stackId: STACK_ID_SCHEMA,
      },
    },
    async ({ jobId, stackId }) =>
      await readJobToolResult(
        stackId,
        (db, resolved) => readCompileJob(db, resolved, jobId),
        `No compile job '${jobId}' for this Stack.`,
        (job, options) => compileJobViewOf(job, stackId, options),
      ),
  );
}

/** Register `compile_jobs_list`: the Stack's recent compile jobs, newest transition first. */
function registerCompileJobsListTool(server: McpServer): void {
  server.registerTool(
    "compile_jobs_list",
    {
      title: "List Compile Jobs",
      description:
        "List this Stack's recent compile jobs, newest transition first, as `{ jobs }` — " +
        "each a full compile-job view (`id`, `kind`, `stackId`, `source`, `status`, `mode`, " +
        "`createdAt`, `updatedAt`, `steps`, `dimensions`, `lint`, and `statusReason`/" +
        "`stalledSince` when they apply). The listing is fixed at the store's cap of 50 jobs: " +
        "no status filter, no limit argument and no paging. Read-only: it creates no job and " +
        "changes nothing. " +
        STACK_ARG_REQUIRED_NOTE,
      inputSchema: {
        stackId: STACK_ID_SCHEMA,
      },
    },
    async ({ stackId }) =>
      await listJobToolResult(
        stackId,
        (db, resolved) => listCompileJobs(db, resolved),
        (jobs, options) => ({
          jobs: jobs.map((job) => compileJobViewOf(job, stackId, options)),
        }),
      ),
  );
}
