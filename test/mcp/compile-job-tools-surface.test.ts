/**
 * @file test/mcp/compile-job-tools-surface.test.ts
 * @description The `compile_jobs_list` and `compile_job_status` tools as a CLIENT sees them.
 *
 * The description and input schema are the contract an agent reads before it calls, so this
 * file goes through a real `tools/list` handshake over the SDK's in-memory transport rather
 * than invoking handlers. The handlers themselves are proven against Postgres in
 * `test/mcp/compile-job-tools.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rm } from "node:fs/promises";
import {
  withListedToolsAt,
  type ListedTool,
} from "../fixtures/mcp-test-env.js";
import { scratchProjectRoot } from "../fixtures/host-scratch.js";

/** The shared suffix every Stack-scoped description carries, pinned literally. */
const STACK_NOTE =
  "The Stack must be passed explicitly: it is required, with no default and no " +
  "fallback. MCP resources are not tools and have no input schema; they resolve the " +
  "Stack from the server environment instead.";

/** The exact `compile_jobs_list` description a client reads. */
const LIST_DESCRIPTION =
  "List this Stack's recent compile jobs, newest transition first, as `{ jobs }` — " +
  "each a full compile-job view (`id`, `kind`, `stackId`, `source`, `status`, `mode`, " +
  "`createdAt`, `updatedAt`, `steps`, `dimensions`, `lint`, and `statusReason`/" +
  "`stalledSince` when they apply). The listing is fixed at the store's cap of 50 jobs: " +
  "no status filter, no limit argument and no paging. Read-only: it creates no job and " +
  "changes nothing. " +
  STACK_NOTE;

/** The exact `compile_job_status` description a client reads. */
const STATUS_DESCRIPTION =
  "Read one compile job by id, returning its full compile-job view (`id`, `kind`, " +
  "`stackId`, `source`, `status`, `mode`, `createdAt`, `updatedAt`, `steps`, " +
  "`dimensions`, `lint`, and `statusReason`/`stalledSince` when they apply). Reads " +
  "the durable record the host writes, so it answers across processes. A job id this " +
  "Stack never had answers the plain-text error `No compile job '<jobId>' for this " +
  "Stack.` Read-only: it creates no job and changes nothing. " +
  STACK_NOTE;

/** One advertised tool's input shape, flattened for branch-free assertions. */
interface ToolShape {
  readonly names: readonly string[];
  readonly required: readonly string[];
  readonly descriptions: Readonly<Record<string, string>>;
}

let root: string;

beforeEach(async () => {
  root = await scratchProjectRoot("compile-job-tools-surface-");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/**
 * The advertised input shape of one tool, or a thrown failure naming the missing tool.
 *
 * @param tools - Every advertised tool, keyed by name.
 * @param name - Tool whose schema is read.
 * @returns Its property names, required fields and property descriptions.
 */
function shapeOf(tools: Map<string, ListedTool>, name: string): ToolShape {
  const tool = tools.get(name);
  if (tool === undefined) throw new Error(`${name} is not advertised by tools/list`);
  const properties = tool.inputSchema.properties ?? {};
  const descriptions = Object.fromEntries(
    Object.entries(properties).map(([field, value]) => [field, value.description ?? ""]),
  );
  return {
    names: Object.keys(properties),
    required: tool.inputSchema.required ?? [],
    descriptions,
  };
}

describe("compile-job tools in tools/list", () => {
  it("advertises both tools with their exact descriptions", async () => {
    const [list, status] = await withListedToolsAt(root, (tools) => [
      tools.get("compile_jobs_list"),
      tools.get("compile_job_status"),
    ] as const);

    expect(list?.description).toBe(LIST_DESCRIPTION);
    expect(status?.description).toBe(STATUS_DESCRIPTION);
    expect(list?.description).toContain("cap of 50");
    expect(status?.description).toContain("No compile job '<jobId>' for this Stack.");
  }, 30_000);

  it("requires stackId on both and admits no status or limit on the listing", async () => {
    const [list, status] = await withListedToolsAt(root, (tools) => [
      shapeOf(tools, "compile_jobs_list"),
      shapeOf(tools, "compile_job_status"),
    ] as const);

    expect(list.required).toEqual(["stackId"]);
    expect(list.names).toEqual(["stackId"]);
    expect(list.descriptions.stackId).toContain("no fallback");
    expect([...status.required].sort()).toEqual(["jobId", "stackId"]);
    expect([...status.names].sort()).toEqual(["jobId", "stackId"]);
    expect(status.descriptions.stackId).toContain("no default");
    expect(status.descriptions.jobId).toBe("Compile job id, of the form cmp_<ULID>.");
  }, 30_000);
});
