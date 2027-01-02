/**
 * @file src/mcp/compile-job-tools.ts
 * @description MCP tools over the durable compile-job table: the read-only readers
 * `compile_jobs_list` and `compile_job_status`, plus the additive write tool
 * `compile_job_create` that asks the injected host port to accept one Stack's recompile-all job.
 *
 * ## Why the readers read Postgres and not the host
 *
 * A compile job is owned by the host that accepted it (`POST /api/compile/jobs`), and
 * its live state lives in that process. MCP is a different process — stdio, or the HTTP
 * mount's own session — so the durable `wiki.compile_job` row is the copy a client on
 * this side can read, exactly as the ingest job tools read `wiki.ingest_job`.
 *
 * ## Why the create tool is a port, and why there is still no delete tool
 *
 * Accepting a compile job is the host's mutation path: Stack compile lock, durable row and
 * the detached five-step runner that owns it. The host package supplies that seam as a
 * structural port on the server options (`CompileJobCreatePort`); this package never imports
 * the host, and the tool is always registered so `tools/list` stays static. An absent port
 * answers the seam's own `jobs_unavailable` refusal, sharing the one message constant the
 * HTTP routes use (`COMPILE_JOBS_UNAVAILABLE_MESSAGE`). There is still no delete tool:
 * deleting a row would hide a job an operator still needs to see.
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
import { COMPILE_JOBS_UNAVAILABLE_MESSAGE } from "../services/compile-jobs/messages.js";
import { listCompileJobs, readCompileJob } from "../services/compile-jobs/store.js";
import { compileJobViewOf, type CompileJobAccepted } from "../services/compile-jobs/view.js";
import type { CompileMode } from "../utils/types.js";
import { COMPILE_MODES, DEFAULT_COMPILE_MODE } from "../utils/types.js";
import { listJobToolResult, readJobToolResult } from "./job-tool-read.js";
import { jsonResult } from "./result.js";
import { STACK_ARG_REQUIRED_NOTE, STACK_ID_SCHEMA } from "./stack-arg.js";
import { isRefusal, refusalResult, withRequestEnv } from "./tenant-db.js";

/** One request the tool hands the injected compile-job port. */
export interface CompileJobCreateRequest {
  /** Project root the background run mutates. */
  readonly root: string;
  /** Stack that owns the job. */
  readonly stackId: string;
  /** Explicit compile mode; absent leaves the host seam's `changed` default. */
  readonly mode?: CompileMode;
}

/** The accepted body or the structured refusal the host seam answered with. */
export type CompileJobCreateOutcome =
  | { readonly outcome: "accepted"; readonly accepted: CompileJobAccepted }
  | { readonly outcome: "refused"; readonly reason: string; readonly message: string };

/** Host compile-job acceptance port, declared structurally so wiki never imports the host. */
export type CompileJobCreatePort = (
  request: CompileJobCreateRequest,
) => Promise<CompileJobCreateOutcome>;

/** The `compile_job_create` description: recompile-all job creation and its refusals. */
const COMPILE_JOB_CREATE_DESCRIPTION =
  "Create this Stack's recompile-all compile job and return its accepted CompileJobAccepted " +
  "body as JSON: jobId, kind, stackId, status, mode, createdAt, and steps. The job runs the " +
  "five ordered steps wiki→kg→lintKg→lintCorpus→prose in the background through the same " +
  "acceptance path as POST /api/compile/jobs; the durable row and the detached runner exist " +
  "as soon as the call answers, the job becomes visible in the UI jobs panel, and it is " +
  "queried with compile_jobs_list and compile_job_status. " +
  "mode selects the compile mode: changed (the default) compiles incrementally and all " +
  "forces a full recompile on the wiki and kg steps. " +
  "Use it only for a recompile-all job: it must NOT be used for wiki-only, kg-only or " +
  "single-document compiles — those stay synchronous via compile_wiki or compile_kg. " +
  'A refusal is the JSON payload { outcome: "refused", reason, message } with isError unset: ' +
  "reason busy when another compile holds the Stack compile lock (no job is created), or " +
  "reason jobs_unavailable when this host does not track compile jobs. An unknown or " +
  "malformed stackId is an error result naming the Stack. " +
  STACK_ARG_REQUIRED_NOTE;

/** Register the durable compile-job tools: the readers and the host-backed create tool. */
export function registerCompileJobTools(
  server: McpServer,
  root: string,
  compileJobCreate?: CompileJobCreatePort,
): void {
  registerCompileJobStatusTool(server);
  registerCompileJobsListTool(server);
  registerCompileJobCreateTool(server, root, compileJobCreate);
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

/** Answer one `compile_job_create` call: unwired check, tenant resolution, then the host port. */
async function compileJobCreateResult(
  root: string,
  stackId: string,
  mode: CompileMode | undefined,
  port: CompileJobCreatePort | undefined,
) {
  if (port === undefined) {
    return jsonResult({
      outcome: "refused",
      reason: "jobs_unavailable",
      message: COMPILE_JOBS_UNAVAILABLE_MESSAGE,
    });
  }
  const result = await withRequestEnv(stackId, async () => {
    const outcome = await port({ root, stackId, ...(mode === undefined ? {} : { mode }) });
    if (outcome.outcome === "accepted") return jsonResult(outcome.accepted);
    return jsonResult({ outcome: "refused", reason: outcome.reason, message: outcome.message });
  });
  if (isRefusal(result)) return refusalResult(result);
  return result;
}

/** Register `compile_job_create`: accept the Stack's recompile-all job through the host port. */
function registerCompileJobCreateTool(
  server: McpServer,
  root: string,
  port?: CompileJobCreatePort,
): void {
  server.registerTool(
    "compile_job_create",
    {
      title: "Create Compile Job",
      description: COMPILE_JOB_CREATE_DESCRIPTION,
      inputSchema: {
        stackId: STACK_ID_SCHEMA,
        mode: z
          .enum(COMPILE_MODES)
          .optional()
          .describe(
            `${DEFAULT_COMPILE_MODE} (the default) compiles incrementally, extracting only ` +
              "new or changed sources; all forces a full recompile of the wiki and knowledge graph " +
              "steps",
          ),
      },
    },
    async ({ stackId, mode }) => await compileJobCreateResult(root, stackId, mode, port),
  );
}
