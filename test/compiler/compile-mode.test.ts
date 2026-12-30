/**
 * @file test/compiler/compile-mode.test.ts
 * @description Wiki compile `mode`: default `changed` preserves the incremental
 * skip, while `all` treats every source as changed, bypasses the extraction
 * snapshot cache, and still honours `changeFilter` and the empty-corpus early exit.
 */

import "../fixtures/file-mode.js";
import { describe, expect, it, vi } from "vitest";
import { compileAndReport } from "../../packages/wiki/src/compiler/index.js";
import { snapshotExtraction } from "../../packages/wiki/src/compiler/extraction-snapshot.js";
import { AnthropicProvider } from "../../packages/wiki/src/providers/anthropic.js";
import type { SourceState } from "../../packages/wiki/src/utils/types.js";
import { captureProcessIo } from "../fixtures/process-io.js";
import {
  EMPTY_CATEGORY_ANSWER,
  extractionCalls,
  isCategoryAssignmentCall,
} from "../fixtures/provider-calls.js";
import { useCompileProject } from "../fixtures/compile-project.js";
import {
  sha256Hex,
  writeSourceFile,
  writeTestStateJson,
} from "../fixtures/state-json.js";
import { useTempRoot } from "../fixtures/temp-root.js";

const ALPHA_CONTENT = "# Alpha\n\nAlpha evidence.";
const BETA_CONTENT = "# Beta\n\nBeta evidence.";
const GAMMA_CONTENT = "# Gamma\n\nGamma evidence.";
const STUB_BODY = "Body content. ^[a.md]";
const SHARED_EXTRACTION = JSON.stringify({
  concepts: [{ concept: "Shared", summary: "Shared summary.", is_new: true }],
});

/** One-concept extraction keyed on the source named in the system prompt. */
function extractionForSource(system: string): string {
  const title = system.includes("Beta evidence.") ? "Beta" : "Alpha";
  return JSON.stringify({
    concepts: [{ concept: title, summary: `Summary of ${title}.`, is_new: true }],
  });
}

/** Stub the provider and silence terminal output; returns call spies. */
function stubProvider(
  extraction: (system: string) => string = extractionForSource,
  body = STUB_BODY,
) {
  const toolCall = vi.spyOn(AnthropicProvider.prototype, "toolCall").mockImplementation(
    async (system, messages, tools) => {
      if (isCategoryAssignmentCall([system, messages, tools])) return EMPTY_CATEGORY_ANSWER;
      return extraction(system);
    },
  );
  const complete = vi.spyOn(AnthropicProvider.prototype, "complete").mockResolvedValue(body);
  vi.spyOn(console, "log").mockImplementation(() => {});
  return { toolCall, complete };
}

/** Seed two independent sources in a compile project root. */
async function seedTwoSources(root: string): Promise<void> {
  await writeSourceFile(root, "a.md", ALPHA_CONTENT);
  await writeSourceFile(root, "b.md", BETA_CONTENT);
}

/** One unchanged SourceState carrying a matching extraction snapshot. */
function snapshotted(content: string, concept: string, slug: string): SourceState {
  return {
    hash: sha256Hex(content),
    concepts: [slug],
    compiledAt: "t",
    extraction: snapshotExtraction(content, [{
      concept,
      summary: `Summary of ${concept}.`,
      is_new: true,
    }]),
  };
}

/** Seed unchanged state with valid extraction snapshots for both sources. */
async function seedSnapshotState(root: string): Promise<void> {
  await seedTwoSources(root);
  await writeTestStateJson(root, {
    version: 1,
    indexHash: "",
    sources: {
      "a.md": snapshotted(ALPHA_CONTENT, "Alpha", "alpha"),
      "b.md": snapshotted(BETA_CONTENT, "Beta", "beta"),
    },
  });
}

const ctx = useCompileProject({
  dirSuffix: "compile-mode",
  sourceFile: "a.md",
  sourceContent: ALPHA_CONTENT,
});

it("defaults to changed: unchanged sources skip extraction and early-exit", async () => {
  const { toolCall } = stubProvider();
  await seedTwoSources(ctx.dir);
  const first = await compileAndReport(ctx.dir);
  expect(first.mode).toBe("changed");
  toolCall.mockClear();
  const second = await compileAndReport(ctx.dir);
  expect(extractionCalls(toolCall)).toHaveLength(0);
  expect(second).toEqual(expect.objectContaining({
    compiled: 0, skipped: 2, deleted: 0, mode: "changed",
  }));
});

it("mode all re-extracts and re-renders every unchanged source", async () => {
  const { toolCall, complete } = stubProvider();
  await seedTwoSources(ctx.dir);
  await compileAndReport(ctx.dir);
  toolCall.mockClear();
  complete.mockClear();
  const result = await compileAndReport(ctx.dir, { mode: "all" });
  expect(extractionCalls(toolCall)).toHaveLength(2);
  expect(complete.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(result).toEqual(expect.objectContaining({
    compiled: 2, skipped: 0, mode: "all",
  }));
  expect(result.pages).toEqual(expect.arrayContaining(["alpha", "beta"]));
});

it("mode all bypasses matching extraction snapshots", async () => {
  await seedSnapshotState(ctx.dir);
  const { toolCall } = stubProvider();
  const changed = await compileAndReport(ctx.dir);
  expect(extractionCalls(toolCall)).toHaveLength(0);
  expect(changed).toEqual(expect.objectContaining({ compiled: 0, skipped: 2, mode: "changed" }));
  const all = await compileAndReport(ctx.dir, { mode: "all" });
  expect(extractionCalls(toolCall)).toHaveLength(2);
  expect(all).toEqual(expect.objectContaining({ compiled: 2, skipped: 0, mode: "all" }));
});

it("mode all bypasses snapshots that changed mode reuses for shared owners", async () => {
  await seedTwoSources(ctx.dir);
  await writeTestStateJson(ctx.dir, {
    version: 1,
    indexHash: "",
    sources: {
      "a.md": snapshotted(ALPHA_CONTENT, "Shared", "shared"),
      "b.md": snapshotted(BETA_CONTENT, "Shared", "shared"),
    },
  });
  const { toolCall, complete } = stubProvider(() => SHARED_EXTRACTION, "Shared body. ^[a.md]");
  await writeSourceFile(ctx.dir, "c.md", GAMMA_CONTENT);
  const changed = await compileAndReport(ctx.dir);
  expect(extractionCalls(toolCall)).toHaveLength(1);
  expect(changed).toEqual(expect.objectContaining({ compiled: 1, skipped: 2, mode: "changed" }));
  const prompts = complete.mock.calls.map(([system]) => system).join("\n");
  expect(prompts).toContain("Alpha evidence.");
  expect(prompts).toContain("Beta evidence.");
  toolCall.mockClear();
  const all = await compileAndReport(ctx.dir, { mode: "all" });
  expect(extractionCalls(toolCall)).toHaveLength(3);
  expect(all).toEqual(expect.objectContaining({ compiled: 3, skipped: 0, mode: "all" }));
});

it("applies changeFilter before forced-full promotion", async () => {
  const { toolCall } = stubProvider();
  await seedTwoSources(ctx.dir);
  await compileAndReport(ctx.dir);
  toolCall.mockClear();
  const seen: string[] = [];
  const result = await compileAndReport(ctx.dir, {
    mode: "all",
    changeFilter: (change) => {
      seen.push(`${change.file}:${change.status}`);
      return change.file === "a.md";
    },
  });
  expect(seen).toEqual(["a.md:unchanged", "b.md:unchanged"]);
  expect(extractionCalls(toolCall)).toHaveLength(1);
  expect(extractionCalls(toolCall)[0]?.[0]).toContain("Alpha evidence.");
  expect(result).toEqual(expect.objectContaining({ compiled: 1, mode: "all" }));
});

describe("wiki compile mode — empty corpus", () => {
  const root = useTempRoot(["sources"]);

  it("mode all echoes itself on the nothing-to-compile early exit", async () => {
    const io = captureProcessIo();
    const result = await compileAndReport(root.dir, { mode: "all" });
    expect(io.out()).toContain("Nothing to compile");
    expect(result).toEqual(expect.objectContaining({
      compiled: 0, skipped: 0, deleted: 0, mode: "all",
    }));
  });
});
