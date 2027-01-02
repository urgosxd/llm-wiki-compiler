/**
 * @file test/mcp/compile-job-create-store.test.ts
 * @description `compile_job_create` against a real Stack and durable store: unknown Stack
 * refusal, absent-port refusal leaving the store unchanged, and invalid `mode` refused at
 * schema validation through a real MCP client before any port call or job row.
 */
import { beforeEach, expect, it } from "vitest";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { listCompileJobs } from "../../packages/wiki/src/services/compile-jobs/store.js";
import type { CompileJobAccepted } from "../../packages/wiki/src/services/compile-jobs/view.js";
import { queuedCompileSteps } from "../../packages/wiki/src/services/compile-jobs/types.js";
import type {
  CompileJobCreatePort,
  CompileJobCreateRequest,
} from "../../packages/wiki/src/mcp/compile-job-tools.js";
import type { ProbeStack } from "../dimensions/harness-lifecycle.js";
import { useIngestJobSurface } from "../fixtures/ingest-job-rows.js";
import {
  buildServer,
  callTool,
  withMcpClient,
  type McpToolEnvelope,
} from "../fixtures/mcp-test-env.js";
import { textOf } from "../fixtures/mcp-stack-rows.js";

/** The exact SDK validation refusal for a `mode` outside the Zod enum. */
const INVALID_MODE_REFUSAL =
  "MCP error -32602: Input validation error: Invalid arguments for tool " +
  'compile_job_create: Invalid option: expected one of "changed"|"all" at mode';

/** A Stack id the provisioned database never had. */
const UNKNOWN_STACK = "0b6d1f2e-3c4a-4b5c-8d9e-0f1a2b3c4d5e";

const surface = useIngestJobSurface("compile-job-create-store", "1000");

let stack: ProbeStack;

beforeEach(() => {
  stack = surface.stack();
});

/** A stub port that records calls and answers one fixed accepted outcome. */
function stubPort(calls: CompileJobCreateRequest[]): CompileJobCreatePort {
  const accepted: CompileJobAccepted = {
    jobId: "cmp_01J8ZQK4N7Q9V0R2T4X6B8D0FR",
    kind: "compile",
    stackId: stack.harness.stackId,
    status: "queued",
    mode: "changed",
    createdAt: "2024-06-01T00:00:00.000Z",
    steps: queuedCompileSteps(),
  };
  return async (request) => {
    calls.push(request);
    return { outcome: "accepted", accepted };
  };
}

/** Join text blocks of a direct handler envelope. */
function directText(envelope: McpToolEnvelope): string {
  return envelope.content.map((block) => block.text).join("");
}

it("refuses an unknown Stack with the shared refusal and never calls the port", async () => {
  if (!stack.harness.reachable) return;
  const calls: CompileJobCreateRequest[] = [];

  const envelope = await callTool(
    buildServer(surface.root(), { compileJobCreate: stubPort(calls) }),
    "compile_job_create",
    { stackId: UNKNOWN_STACK },
  );

  expect(envelope).toEqual({
    content: [{ type: "text", text: `No Stack '${UNKNOWN_STACK}' exists.` }],
    isError: true,
  });
  expect(calls).toEqual([]);
});

it("answers jobs_unavailable with no port and leaves the job store unchanged", async () => {
  if (!stack.harness.reachable) return;
  const db = stack.harness.db;
  const stackId = stack.harness.stackId;
  const before = await listCompileJobs(db, stackId);

  const envelope = await callTool(buildServer(surface.root()), "compile_job_create", {
    stackId,
  });

  expect(directText(envelope)).toBe(
    JSON.stringify(
      {
        outcome: "refused",
        reason: "jobs_unavailable",
        message: "this host does not track compile jobs",
      },
      null,
      2,
    ),
  );
  expect(await listCompileJobs(db, stackId)).toEqual(before);
});

it("refuses an invalid mode at schema validation, calls no port and creates no job row", async () => {
  if (!stack.harness.reachable) return;
  const db = stack.harness.db;
  const stackId = stack.harness.stackId;
  const calls: CompileJobCreateRequest[] = [];
  const server = buildServer(surface.root(), { compileJobCreate: stubPort(calls) });

  await withMcpClient(server, async (client) => {
    for (const mode of ["bogus", "", "ALL"]) {
      const result = await client.callTool({
        name: "compile_job_create",
        arguments: { stackId, mode },
      });
      expect(result.isError, mode).toBe(true);
      // `callTool` may answer the task-augmented variant, which carries no `content`.
      expect(textOf(result as CallToolResult), mode).toBe(INVALID_MODE_REFUSAL);
    }
  });

  expect(calls).toEqual([]);
  expect(await listCompileJobs(db, stackId)).toEqual([]);
});
