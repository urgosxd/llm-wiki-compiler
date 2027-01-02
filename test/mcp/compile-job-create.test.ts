/**
 * @file test/mcp/compile-job-create.test.ts
 * @description `compile_job_create` handler contract with an injected stub port: the bare
 * `CompileJobAccepted` body (both content JSON and `structuredContent.result`), the
 * compile_kg-style refused payload, the absent-port refusal and exact argument/tenant errors.
 *
 * File mode: no database is configured, so the stub port is the only host seam in play and
 * the tenant helper checks the id shape without opening a connection.
 */
import "../fixtures/file-mode.js";
import { rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompileJobAccepted } from "../../packages/wiki/src/services/compile-jobs/view.js";
import { queuedCompileSteps } from "../../packages/wiki/src/services/compile-jobs/types.js";
import type {
  CompileJobCreateOutcome,
  CompileJobCreatePort,
  CompileJobCreateRequest,
} from "../../packages/wiki/src/mcp/compile-job-tools.js";
import { buildServer, callTool, type McpToolEnvelope } from "../fixtures/mcp-test-env.js";
import { scratchProjectRoot } from "../fixtures/host-scratch.js";

/** A Stack id of the shape the tenant helper requires. */
const STACK_ID = "11111111-1111-4111-8111-111111111111";

/** Fixed creation instant echoed in the accepted body. */
const AT = "2024-06-01T00:00:00.000Z";

/** The exact accepted body a host seam answers with. */
function acceptedOf(mode: "changed" | "all" = "changed"): CompileJobAccepted {
  return {
    jobId: "cmp_01J8ZQK4N7Q9V0R2T4X6B8D0FR",
    kind: "compile",
    stackId: STACK_ID,
    status: "queued",
    mode,
    createdAt: AT,
    steps: queuedCompileSteps(),
  };
}

/** A stub port that records every request and answers one fixed outcome. */
function stubPort(outcome: CompileJobCreateOutcome): {
  readonly requests: CompileJobCreateRequest[];
  readonly port: CompileJobCreatePort;
} {
  const requests: CompileJobCreateRequest[] = [];
  const port: CompileJobCreatePort = async (request) => {
    requests.push(request);
    return outcome;
  };
  return { requests, port };
}

/** Assert the bare accepted body in both content JSON and structuredContent.result. */
function expectAcceptedEnvelope(envelope: McpToolEnvelope, accepted: CompileJobAccepted): void {
  expect(envelope.isError).toBeUndefined();
  expect(envelope.structuredContent).toEqual({ result: accepted });
  expect(envelope.content).toEqual([
    { type: "text", text: JSON.stringify(accepted, null, 2) },
  ]);
}

/** Assert the compile_kg-style refused payload carried by the wiki jsonResult envelope. */
function expectRefusedEnvelope(envelope: McpToolEnvelope, reason: string, message: string): void {
  const payload = { outcome: "refused", reason, message };
  expect(envelope.isError).toBeUndefined();
  expect(envelope.structuredContent).toEqual({ result: payload });
  expect(envelope.content).toEqual([{ type: "text", text: JSON.stringify(payload, null, 2) }]);
}

let root: string;

beforeEach(async () => {
  root = await scratchProjectRoot("compile-job-create-");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("compile_job_create accepted body", () => {
  it("returns the bare CompileJobAccepted in content JSON and structuredContent.result", async () => {
    const accepted = acceptedOf();
    const { port, requests } = stubPort({ outcome: "accepted", accepted });

    const envelope = await callTool(
      buildServer(root, { compileJobCreate: port }),
      "compile_job_create",
      { stackId: STACK_ID },
    );

    expectAcceptedEnvelope(envelope, accepted);
    expect(accepted.mode).toBe("changed");
    const result = envelope.structuredContent?.result as Record<string, unknown>;
    expect(Object.keys(result).sort()).toEqual(
      ["createdAt", "jobId", "kind", "mode", "stackId", "status", "steps"],
    );
    expect(requests).toEqual([{ root, stackId: STACK_ID }]);
    expect(Object.keys(requests[0] ?? {})).toEqual(["root", "stackId"]);
  });

  it("forwards an explicit mode all to the port and returns its mode", async () => {
    const accepted = acceptedOf("all");
    const { port, requests } = stubPort({ outcome: "accepted", accepted });

    const envelope = await callTool(
      buildServer(root, { compileJobCreate: port }),
      "compile_job_create",
      { stackId: STACK_ID, mode: "all" },
    );

    expect(requests).toEqual([{ root, stackId: STACK_ID, mode: "all" }]);
    expectAcceptedEnvelope(envelope, accepted);
  });
});

describe("compile_job_create refused payloads", () => {
  it("maps a busy seam refusal to the compile_kg-style payload with isError unset", async () => {
    const { port } = stubPort({
      outcome: "refused",
      reason: "busy",
      message: "another compile is in progress",
    });

    const envelope = await callTool(
      buildServer(root, { compileJobCreate: port }),
      "compile_job_create",
      { stackId: STACK_ID },
    );

    expectRefusedEnvelope(envelope, "busy", "another compile is in progress");
  });

  it("answers jobs_unavailable with the seam message when no port is injected", async () => {
    const envelope = await callTool(buildServer(root), "compile_job_create", {
      stackId: STACK_ID,
    });

    expectRefusedEnvelope(envelope, "jobs_unavailable", "this host does not track compile jobs");
  });
});

describe("compile_job_create tenant and argument refusals", () => {
  it("refuses a malformed stackId before asking the port", async () => {
    const { port, requests } = stubPort({ outcome: "accepted", accepted: acceptedOf() });
    const bad = "not-a-stack-id";

    const envelope = await callTool(
      buildServer(root, { compileJobCreate: port }),
      "compile_job_create",
      { stackId: bad },
    );

    expect(envelope).toEqual({
      content: [
        {
          type: "text",
          text:
            `'${bad}' is not a Stack id. Stack ids are UUIDs — call list_stacks to see ` +
            "the ones this endpoint can reach.",
        },
      ],
      isError: true,
    });
    expect(requests).toEqual([]);
  });
});
