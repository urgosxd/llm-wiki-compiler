/**
 * @file test/compiler/compile-mode-probes.test.ts
 * @description Independent regression probes for wiki compile `mode` (T2/S3/S6/S7):
 * every CompileResult return path carries the resolved mode, default early exit
 * leaves state bytes untouched, and mode `all` still processes deleted sources.
 */
import "../fixtures/file-mode.js";
import { describe, expect, it, vi } from "vitest";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { compileAndReport, compileRecompiling } from "../../packages/wiki/src/compiler/index.js";
import { acquireLock, releaseLock } from "../../packages/wiki/src/utils/lock.js";
import { AnthropicProvider } from "../../packages/wiki/src/providers/anthropic.js";
import { COMPILE_MODES, DEFAULT_COMPILE_MODE } from "@repo/wiki/utils-types";
import type { CompileMode, CompileResult } from "@repo/wiki/utils-types";
import { captureProcessIo } from "../fixtures/process-io.js";
import { EMPTY_CATEGORY_ANSWER, extractionCalls, isCategoryAssignmentCall } from "../fixtures/provider-calls.js";
import { useCompileProject } from "../fixtures/compile-project.js";
import { readPersistedState, writeSourceFile } from "../fixtures/state-json.js";
import { useTempRoot } from "../fixtures/temp-root.js";

const ALPHA = "# Alpha\n\nAlpha evidence.";
const BETA = "# Beta\n\nBeta evidence.";
const BODY = "Body content. ^[a.md]";

/** Stub provider: extraction answer keyed on the source named in the system prompt. */
function extractionFor(system: string): string {
  const title = system.includes("Beta evidence.") ? "Beta" : "Alpha";
  return JSON.stringify({
    concepts: [{ concept: title, summary: `Summary of ${title}.`, is_new: true }],
  });
}

/** Install deterministic provider spies; returns the toolCall spy. */
function stub(extract: (system: string) => string = extractionFor) {
  const toolCall = vi.spyOn(AnthropicProvider.prototype, "toolCall").mockImplementation(
    async (system, messages, tools) =>
      (isCategoryAssignmentCall([system, messages, tools]) ? EMPTY_CATEGORY_ANSWER : extract(system)),
  );
  vi.spyOn(AnthropicProvider.prototype, "complete").mockResolvedValue(BODY);
  vi.spyOn(console, "log").mockImplementation(() => {});
  return { toolCall };
}

const ctx = useCompileProject({
  dirSuffix: "compile-mode-probes",
  sourceFile: "a.md",
  sourceContent: ALPHA,
});

it("default omitted mode early-exits without rewriting state.json bytes", async () => {
  const { toolCall } = stub();
  await writeSourceFile(ctx.dir, "a.md", ALPHA);
  await writeSourceFile(ctx.dir, "b.md", BETA);
  const first = await compileAndReport(ctx.dir);
  expect(first).toEqual(expect.objectContaining({ compiled: 2, skipped: 0, mode: "changed" }));
  const statePath = path.join(ctx.dir, ".llmwiki/state.json");
  const before = await readFile(statePath);
  toolCall.mockClear();
  const io = captureProcessIo();
  const second = await compileAndReport(ctx.dir);
  expect(extractionCalls(toolCall)).toHaveLength(0);
  expect(io.out()).toContain("Nothing to compile");
  expect(second).toEqual(expect.objectContaining({
    compiled: 0, skipped: 2, deleted: 0, mode: "changed",
  }));
  expect(await readFile(statePath)).toEqual(before);
});

it("mode all still processes deleted sources without extracting or resurrecting them", async () => {
  const { toolCall } = stub();
  await writeSourceFile(ctx.dir, "a.md", ALPHA);
  await writeSourceFile(ctx.dir, "b.md", BETA);
  await compileAndReport(ctx.dir);
  await rm(path.join(ctx.dir, "sources", "b.md"));
  toolCall.mockClear();
  const result = await compileAndReport(ctx.dir, { mode: "all" });
  const calls = extractionCalls(toolCall);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.[0]).toContain("Alpha evidence.");
  expect(result).toEqual(expect.objectContaining({
    compiled: 1, skipped: 0, deleted: 1, mode: "all",
  }));
  expect(Object.keys((await readPersistedState(ctx.dir)).sources)).toEqual(["a.md"]);
  const betaPage = await readFile(path.join(ctx.dir, "wiki/concepts/beta.md"), "utf-8").catch(() => undefined);
  if (betaPage !== undefined) expect(betaPage).toContain("orphaned: true");
});

it("mode all re-extracts on every run (no snapshot reuse between all runs)", async () => {
  const { toolCall } = stub();
  await writeSourceFile(ctx.dir, "a.md", ALPHA);
  await writeSourceFile(ctx.dir, "b.md", BETA);
  await compileAndReport(ctx.dir, { mode: "all" });
  toolCall.mockClear();
  const again = await compileAndReport(ctx.dir, { mode: "all" });
  expect(extractionCalls(toolCall)).toHaveLength(2);
  expect(again).toEqual(expect.objectContaining({ compiled: 2, skipped: 0, mode: "all" }));
});

it("fills mode on lock-busy refusals for default and all", async () => {
  await writeSourceFile(ctx.dir, "a.md", ALPHA);
  const held = await acquireLock(ctx.dir, { quiet: true });
  expect(held).toBe(true);
  try {
    const def = await compileAndReport(ctx.dir);
    expect(def).toEqual(expect.objectContaining({
      busy: true, mode: "changed", compiled: 0, skipped: 0, deleted: 0,
    }));
    const all = await compileAndReport(ctx.dir, { mode: "all" });
    expect(all).toEqual(expect.objectContaining({
      busy: true, mode: "all", compiled: 0, skipped: 0, deleted: 0,
    }));
    expect(all.errors).toEqual(["Could not acquire .llmwiki/lock — another compile is in progress."]);
  } finally {
    await releaseLock(ctx.dir);
  }
});

it("fills mode on recompile refusal and success; refusal writes nothing", async () => {
  const { toolCall } = stub();
  await writeSourceFile(ctx.dir, "a.md", ALPHA);
  await writeSourceFile(ctx.dir, "b.md", BETA);
  await compileAndReport(ctx.dir);
  const stateBefore = await readFile(path.join(ctx.dir, ".llmwiki/state.json"));
  toolCall.mockClear();
  const refused = await compileRecompiling(ctx.dir, ["concepts/does-not-exist"]);
  expect(refused.errors.length).toBeGreaterThan(0);
  expect(refused).toEqual(expect.objectContaining({ compiled: 0, skipped: 0, pages: [], mode: "changed" }));
  expect(await readFile(path.join(ctx.dir, ".llmwiki/state.json"))).toEqual(stateBefore);
  expect(extractionCalls(toolCall)).toHaveLength(0);
  const ok = await compileRecompiling(ctx.dir, ["alpha"]);
  expect(ok.errors).toEqual([]);
  expect(ok.mode).toBe("changed");
  expect(extractionCalls(toolCall)).toHaveLength(1);
});

it("fills mode on a result carrying extraction errors", async () => {
  stub(() => JSON.stringify({ concepts: [] }));
  await writeSourceFile(ctx.dir, "a.md", ALPHA);
  const result = await compileAndReport(ctx.dir, { mode: "all" });
  expect(result.errors).toContain("No concepts extracted from a.md");
  expect(result.mode).toBe("all");
});

describe("empty corpus default mode", () => {
  const root = useTempRoot(["sources"]);
  it("echoes resolved changed mode on the nothing-to-compile early exit", async () => {
    const io = captureProcessIo();
    const result = await compileAndReport(root.dir);
    expect(io.out()).toContain("Nothing to compile");
    expect(result).toEqual(expect.objectContaining({
      compiled: 0, skipped: 0, deleted: 0, mode: "changed",
    }));
  });
});

it("exports the runtime compile-mode contract from @repo/wiki/utils-types", () => {
  expect(COMPILE_MODES).toEqual(["changed", "all"]);
  expect(DEFAULT_COMPILE_MODE).toBe("changed");
  const modes: readonly CompileMode[] = COMPILE_MODES;
  expect(modes).toContain(DEFAULT_COMPILE_MODE);
  const readMode = (result: CompileResult): CompileMode | undefined => result.mode;
  expect(readMode({
    compiled: 0, skipped: 0, deleted: 0, concepts: [], pages: [], errors: [], mode: "all",
  })).toBe("all");
});
