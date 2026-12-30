/**
 * Independent T3 probes for the MCP compile_wiki `mode` contract (S3/S5/S6).
 * Keeps the non-string/null/array/object mode refusals and the missing-stackId refusal
 * through a real Client; the description pins, omitted/explicit forwarding and the
 * string-invalid refusal live in `compile-wiki-mode.test.ts`.
 */
import "../fixtures/file-mode.js";
import { rm } from "node:fs/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  STACK_ID,
  callCompile,
  textOf,
  withCompileWikiClient,
} from "./compile-wiki-mode-harness.js";
import { scratchProjectRoot } from "../fixtures/host-scratch.js";

const probeCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock("../../packages/wiki/src/compiler/index.js", () => ({
  compileAndReport: () => {
    probeCalls.count += 1;
    return Promise.resolve({
      compiled: 0, skipped: 0, deleted: 0, concepts: [], pages: [], errors: [], mode: "changed",
    });
  },
}));

let root: string;

beforeEach(async () => {
  root = await scratchProjectRoot("compile-wiki-mode-probes-");
  vi.stubEnv("LLMWIKI_PROVIDER", "anthropic");
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key-not-actually-used");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("refuses non-string/null mode and missing stackId before the handler", async () => {
  await withCompileWikiClient(root, async (client) => {
    for (const mode of [42, true, null, ["all"], { mode: "all" }] as unknown[]) {
      probeCalls.count = 0;
      const result = await callCompile(client, { stackId: STACK_ID, mode });
      expect([result.isError, textOf(result).includes("MCP error -32602"), probeCalls.count], String(mode))
        .toEqual([true, true, 0]);
    }
    probeCalls.count = 0;
    const missing = await callCompile(client, { mode: "bogus" });
    expect([missing.isError, textOf(missing).includes("MCP error -32602"), probeCalls.count])
      .toEqual([true, true, 0]);
  });
});
