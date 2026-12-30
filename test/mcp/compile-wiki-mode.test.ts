/**
 * @file test/mcp/compile-wiki-mode.test.ts
 * @description `compile_wiki` exposes the wiki compile mode: an optional `mode` enum
 * (`changed` default, `all` forced full) advertised through `tools/list`, forwarded to
 * `compileAndReport` only when the caller supplied it, and refused by the SDK input
 * validation before the handler runs when the value is outside the enum.
 *
 * ## Why the invalid case goes through a real client
 *
 * `callTool()` in `test/fixtures/mcp-test-env.ts` invokes the handler directly and skips
 * the schema validation entirely. The refusal under test IS the SDK's validation, so it
 * must travel over `InMemoryTransport` the way an agent's call does; a fixture-based case
 * would stay green after the schema stopped rejecting the value.
 *
 * ## Why the forwarding cases arm a compiler double
 *
 * The options object the tool hands `compileAndReport` is the whole contract of S3 at
 * this surface: an omitted `mode` must leave it byte-identical to the pre-mode shape
 * (`{ env }`), while an explicit `mode` must arrive unchanged. The double records the
 * options and fills the resolved `mode` the real compiler fills on every result; the
 * compiler's own `compile-mode` suite pins that default resolution.
 */
import "../fixtures/file-mode.js";
import { rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompileOptions, CompileResult } from "../../packages/wiki/src/utils/types.js";
import {
  STACK_ID,
  callCompile,
  payloadOf,
  textOf,
  withCompileWikiClient,
} from "./compile-wiki-mode-harness.js";
import { scratchProjectRoot } from "../fixtures/host-scratch.js";

/** What the compiler double recorded. */
const recorded = vi.hoisted(() => ({
  calls: [] as Array<{ root: string; options: CompileOptions }>,
}));

vi.mock("../../packages/wiki/src/compiler/index.js", () => ({
  compileAndReport: (root: string, options: CompileOptions = {}): Promise<CompileResult> => {
    recorded.calls.push({ root, options });
    return Promise.resolve({
      compiled: 0,
      skipped: 0,
      deleted: 0,
      concepts: [],
      pages: [],
      errors: [],
      mode: options.mode ?? "changed",
    });
  },
}));

let root: string;

beforeEach(async () => {
  root = await scratchProjectRoot("compile-wiki-mode-");
  recorded.calls.length = 0;
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key-not-actually-used");
  vi.stubEnv("LLMWIKI_PROVIDER", "anthropic");
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe("compile_wiki mode schema", () => {
  it("advertises mode as an optional changed|all enum with the default stated", async () => {
    const tool = await withCompileWikiClient(root, async (client) => {
      const listed = await client.listTools();
      return listed.tools.find((entry) => entry.name === "compile_wiki");
    });
    if (tool === undefined) throw new Error("compile_wiki is not listed");
    const schema = tool.inputSchema as {
      required?: string[];
      properties?: { mode?: { enum?: unknown; description?: string } };
    };
    const mode = schema.properties?.mode;
    if (mode === undefined) throw new Error("compile_wiki declares no mode property");

    expect(mode.enum).toEqual(["changed", "all"]);
    expect(mode.description).toContain("changed");
    expect(mode.description).toContain("default");
    expect(mode.description).toContain("all");
    expect(mode.description).toContain("changed (the default)");
    expect(schema.required).toEqual(["stackId"]);
    expect(tool.description).toContain("changed (the default)");
    expect(tool.description).toContain("forced full");
    expect(tool.description).toContain("no fallback");
    expect(tool.description).toContain("resources");
  });
});

describe("compile_wiki mode forwarding", () => {
  it("forwards no mode key when omitted, keeping the base options and the changed default", async () => {
    const result = await withCompileWikiClient(root, (client) => callCompile(client, { stackId: STACK_ID }));

    expect(result.isError).toBeFalsy();
    const [call] = recorded.calls;
    expect(recorded.calls).toHaveLength(1);
    expect(call?.options.env?.AKS_STACK_ID).toBe(STACK_ID);
    expect(Object.keys(call?.options ?? {})).toEqual(["env"]);
    expect(payloadOf(result).mode).toBe("changed");
  });

  it("forwards an explicit mode changed or all to compileAndReport and echoes it", async () => {
    const seen: Array<[string, unknown]> = [];
    for (const mode of ["changed", "all"] as const) {
      recorded.calls.length = 0;
      const result = await withCompileWikiClient(root, (client) => callCompile(client, { stackId: STACK_ID, mode }));
      expect(result.isError, mode).toBeFalsy();
      expect(recorded.calls, mode).toHaveLength(1);
      expect(recorded.calls[0]?.options.mode, mode).toBe(mode);
      seen.push([mode, payloadOf(result).mode]);
    }
    expect(seen).toEqual([
      ["changed", "changed"],
      ["all", "all"],
    ]);
  });
});

describe("compile_wiki invalid mode refusal", () => {
  it("refuses an unknown mode through the real client before the handler runs", async () => {
    const refusal =
      "MCP error -32602: Input validation error: Invalid arguments for tool compile_wiki: " +
      'Invalid option: expected one of "changed"|"all" at mode';
    await withCompileWikiClient(root, async (client) => {
      for (const mode of ["bogus", "", "ALL"]) {
        recorded.calls.length = 0;
        const result = await callCompile(client, { stackId: STACK_ID, mode });
        expect(result.isError, mode).toBe(true);
        expect(textOf(result), mode).toBe(refusal);
        expect(recorded.calls, `${mode} must not reach the compiler`).toHaveLength(0);
      }
    });
  });
});
