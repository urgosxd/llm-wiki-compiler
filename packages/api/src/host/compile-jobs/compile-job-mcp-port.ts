/**
 * @file packages/api/src/host/compile-jobs/compile-job-mcp-port.ts
 * @description Composition of the wiki MCP compile-job create port on T1's `acceptCompileJob`.
 *
 * The wiki MCP server declares the port structurally (`CompileJobCreatePort`) and never
 * imports this package. This builder adapts the seam's tagged outcome into the port's
 * accepted/refused shape, and `compileJobMcpPortFor` builds the deps from the host
 * environment and a mirror queue, so the host and stdio factories wire one line each.
 */
import {
  createIngestJobMirrorQueue,
  type IngestJobMirrorQueue,
} from "@repo/wiki/job-durable-registry";
import type { CompileJobCreatePort } from "@repo/wiki/mcp";
import { acceptCompileJob, type CompileJobAcceptDeps } from "./api-compile-jobs.js";
import { compileJobRouteDepsFor } from "./compile-job-wiring.js";

/**
 * Adapt the compile-job acceptance seam to the wiki MCP port.
 *
 * @param deps - Route deps whose database, lock and runner own acceptance; `undefined`
 *   leaves the port absent, which the tool answers with `jobs_unavailable`.
 * @returns The structural port, or `undefined` when the host cannot track compile jobs.
 */
export function compileJobCreatePortFor(
  deps: CompileJobAcceptDeps | undefined,
): CompileJobCreatePort | undefined {
  if (deps === undefined) return undefined;
  return async (request) => {
    const outcome = await acceptCompileJob(request, deps);
    if (outcome.outcome === "accepted") {
      return { outcome: "accepted", accepted: outcome.accepted };
    }
    return { outcome: "refused", reason: outcome.reason, message: outcome.message };
  };
}

/**
 * Build the wiki MCP compile-job port from the host environment.
 *
 * @param env - Environment the host was started with.
 * @param queue - Mirror queue shared with the host factory when supplied.
 * @param onError - Mirror failure sink, when the host reports one.
 * @returns The port, or `undefined` in the explicit file mode (no database configured).
 */
export function compileJobMcpPortFor(
  env: NodeJS.ProcessEnv,
  queue: IngestJobMirrorQueue = createIngestJobMirrorQueue(),
  onError?: (error: unknown) => void,
): CompileJobCreatePort | undefined {
  return compileJobCreatePortFor(compileJobRouteDepsFor(env, queue, onError));
}
