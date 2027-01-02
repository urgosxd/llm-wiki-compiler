/**
 * @file test/mcp/compile-job-create-surface.test.ts
 * @description `compile_job_create` as a client sees it through a real `tools/list`
 * handshake: exact description, required `stackId`, and optional `mode` enum.
 */
import { rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withListedToolsAt } from "../fixtures/mcp-test-env.js";
import { scratchProjectRoot } from "../fixtures/host-scratch.js";

/** The shared suffix every Stack-scoped description carries, pinned literally. */
const STACK_NOTE =
  "The Stack must be passed explicitly: it is required, with no default and no " +
  "fallback. MCP resources are not tools and have no input schema; they resolve the " +
  "Stack from the server environment instead.";

/** The exact `compile_job_create` description a client reads. */
const CREATE_DESCRIPTION =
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
  STACK_NOTE;

let root: string;

beforeEach(async () => {
  root = await scratchProjectRoot("compile-job-create-surface-");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("compile_job_create in tools/list", () => {
  it("advertises the exact description and the recompile-all scope statement", async () => {
    const tool = await withListedToolsAt(root, (tools) => tools.get("compile_job_create"));

    expect(tool?.description).toBe(CREATE_DESCRIPTION);
    const phrases = [
      "recompile-all",
      "wiki→kg→lintKg→lintCorpus→prose",
      "UI jobs panel",
      "compile_jobs_list",
      "compile_job_status",
      "must NOT be used for wiki-only, kg-only or single-document compiles",
      "stay synchronous via compile_wiki or compile_kg",
      "no fallback",
      "resources",
    ];
    for (const phrase of phrases) expect(tool?.description, phrase).toContain(phrase);
  });

  it("requires stackId and advertises mode as an optional changed|all enum", async () => {
    const tool = await withListedToolsAt(root, (tools) => tools.get("compile_job_create"));
    if (tool === undefined) throw new Error("compile_job_create is not listed");
    const properties = tool.inputSchema.properties ?? {};

    expect(tool.inputSchema.required).toEqual(["stackId"]);
    expect(Object.keys(properties).sort()).toEqual(["mode", "stackId"]);
    expect(properties.stackId?.description).toContain("no default");
    expect(properties.stackId?.description).toContain("no fallback");
    expect(properties.stackId?.description).toContain("resources");
    expect(properties.mode?.enum).toEqual(["changed", "all"]);
    expect(properties.mode?.description).toContain("changed (the default)");
    expect(properties.mode?.description).toContain("all");
  });
});
