/** Recursive selection must survive real compilation, retirement, page marking and reselection. */
import "./fixtures/file-mode.js";
import { beforeEach, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { compileAndReport } from "../packages/wiki/src/compiler/index.js";
import { AnthropicProvider } from "../packages/wiki/src/providers/anthropic.js";
import { parseFrontmatter } from "../packages/wiki/src/utils/markdown.js";
import { readState } from "../packages/wiki/src/utils/state.js";
import { collectStatus } from "../packages/wiki/src/status/collect.js";
import * as embeddings from "../packages/wiki/src/utils/embeddings.js";
import { useCompileProject } from "./fixtures/compile-project.js";

const sourceA = "# Evidence A\n\nA_SENTINEL contributes shared and exclusive knowledge.";
const sourceC = "# Evidence C\n\nC_SENTINEL shares nothing with the other two.";
const ctx = useCompileProject({ dirSuffix: "recursive-selection", sourceContent: sourceA });
const requests: string[] = [];

/** Change only source selection; source bytes remain untouched. */
async function select(exclude: string[] = []): Promise<void> {
  await writeFile(path.join(ctx.dir, ".llmwiki/config.json"), JSON.stringify({
    version: 1, sources: { recursive: true, exclude },
  }));
}

beforeEach(async () => {
  requests.length = 0;
  await mkdir(path.join(ctx.dir, "sources/a"));
  await mkdir(path.join(ctx.dir, "sources/b"));
  await mkdir(path.join(ctx.dir, "sources/c"));
  await rename(path.join(ctx.dir, "sources/sample.md"), path.join(ctx.dir, "sources/a/notes.md"));
  await writeFile(path.join(ctx.dir, "sources/b/notes.md"), "# Evidence B\n\nB_SENTINEL shared knowledge.");
  // A third source that shares NO concept with the others: its page is the S2 survivor whose
  // artifact must come out of a neighbouring removal byte for byte, because nothing regenerates it.
  await writeFile(path.join(ctx.dir, "sources/c/notes.md"), sourceC);
  await select();
  vi.spyOn(AnthropicProvider.prototype, "toolCall").mockImplementation(async (system) => {
    requests.push(system);
    const names = system.includes("A_SENTINEL")
      ? ["Shared Topic", "Exclusive Topic"]
      : system.includes("C_SENTINEL") ? ["C Only Topic"] : ["Shared Topic"];
    return JSON.stringify({ concepts: names.map((concept) => ({ concept, summary: "Evidence summary.", is_new: true })) });
  });
  vi.spyOn(AnthropicProvider.prototype, "complete").mockImplementation(async (system) => {
    requests.push(system);
    return "Evidence-based claim. ^[a/notes.md:1-2, b/notes.md:1-2]";
  });
  vi.spyOn(embeddings, "updateEmbeddingsLockedCore").mockResolvedValue({ embedded: [], eligible: [], pruned: [] });
  vi.spyOn(console, "log").mockImplementation(() => {});
});

/** The artifact path of one concept page. */
function conceptArtifact(slug: string): string {
  return path.join(ctx.dir, "wiki/concepts", `${slug}.md`);
}

/** Inspect the durable page, not the provider's unvalidated response. */
async function page(slug: string) {
  return parseFrontmatter(await readFile(conceptArtifact(slug), "utf8"));
}

/** Whether a concept page's artifact exists, checked rather than assumed. */
function conceptPageExists(slug: string): boolean {
  return existsSync(conceptArtifact(slug));
}

/** The concept artifacts on disk right now, and whether the exclusive page's file is one of them. */
async function artifactTree(): Promise<{ ls: string[]; exclusiveTopicArtifact: boolean }> {
  return {
    ls: (await readdir(path.join(ctx.dir, "wiki/concepts"))).sort(),
    exclusiveTopicArtifact: conceptPageExists("exclusive-topic"),
  };
}

/**
 * Print the artifact tree AFTER the deselecting compile, and hand the survivor's bytes back.
 *
 * The file backend is the only one where a page really is a file, so it is the only place S2's
 * "untouched, byte for byte" can be compared against bytes that were actually read. A deselecting
 * compile no longer removes anything (D1: only a RETRACTED identity is removed), so what this
 * prints is the MARKED tree -- which is the observer that would catch a deselection deleting again.
 *
 * @param survivorBytesBefore - The survivor's artifact bytes, read before the mark beside it.
 * @returns The survivor's artifact bytes as they are now.
 */
async function printArtifactEvidence(survivorBytesBefore: string): Promise<string> {
  const survivorBytesAfter = await readFile(conceptArtifact("c-only-topic"), "utf8");
  process.stdout.write(`after-deselect ${JSON.stringify({
    ...(await artifactTree()),
    survivorSlug: "c-only-topic",
    survivorBytesIdentical: survivorBytesAfter === survivorBytesBefore,
    survivorBytes: survivorBytesAfter,
  })}\n`);
  return survivorBytesAfter;
}

it("marks the page a deselected source alone produced, and rebuilds it on reselection", async () => {
  expect((await compileAndReport(ctx.dir)).errors).toEqual([]);
  expect(Object.keys((await readState(ctx.dir)).sources).sort()).toEqual(
    ["a/notes.md", "b/notes.md", "c/notes.md"],
  );
  expect((await page("shared-topic")).meta.sources).toEqual(["a/notes.md", "b/notes.md"]);
  // The S2 survivor's artifact BYTES before its neighbour is removed, so "untouched, byte for byte"
  // is compared against something rather than asserted into the void. `c-only-topic` is the right
  // survivor: it shares no concept with `a/notes.md`, so the run that removes `exclusive-topic`
  // never regenerates it. (`shared-topic` is NOT byte-identical across that run, and legitimately
  // so: losing `a`'s contribution re-renders it from `b` alone -- a different, correct behaviour,
  // which is why the byte-identity claim is pinned on a page the removal must not touch at all.)
  const survivorBytesBefore = await readFile(conceptArtifact("c-only-topic"), "utf8");
  process.stdout.write(`before-deselect ${JSON.stringify(await artifactTree())}\n`);
  requests.length = 0;
  await select(["a"]);
  expect((await compileAndReport(ctx.dir)).errors).toEqual([]);
  expect(await readFile(path.join(ctx.dir, "sources/a/notes.md"), "utf8")).toBe(sourceA);
  expect(Object.keys((await readState(ctx.dir)).sources).sort()).toEqual(["b/notes.md", "c/notes.md"]);
  // The artifact tree, measured and PRINTED rather than asserted from above.
  const survivorBytesAfter = await printArtifactEvidence(survivorBytesBefore);
  // A DESELECTION IS NOT A RETRACTION (D1). The page whose LAST owner was deselected is MARKED, as
  // base did: its artifact stays, it carries `orphaned: true`, and the status read still lists it.
  // The cause is a selection change, and nothing recorded it as a retraction, so the removal pass
  // has no ground to destroy bytes a human can still read (and re-select the source back from).
  expect(conceptPageExists("exclusive-topic")).toBe(true);
  expect((await page("exclusive-topic")).meta.orphaned).toBe(true);
  expect((await collectStatus(ctx.dir)).orphanedPages).toContain("exclusive-topic");
  // S2: the survivor a live source still owns came out byte for byte identical -- same artifact,
  // same bytes, nothing rewritten by the removal beside it.
  expect(survivorBytesAfter).toBe(survivorBytesBefore);
  const shared = await page("shared-topic");
  expect(shared.meta.sources).toEqual(["b/notes.md"]);
  expect(shared.body).toContain("^[b/notes.md:1-2]");
  expect(shared.body).not.toContain("a/notes.md");
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.join("\n")).not.toContain("A_SENTINEL");
  requests.length = 0;
  await select();
  expect((await compileAndReport(ctx.dir)).errors).toEqual([]);
  expect(requests.join("\n")).toContain("A_SENTINEL");
  expect((await readState(ctx.dir)).sources["a/notes.md"].concepts).toContain("exclusive-topic");
  // Reselection rebuilds the page from its source again, and it is a LIVE page, not a marked one.
  expect(conceptPageExists("exclusive-topic")).toBe(true);
  expect((await page("exclusive-topic")).meta.orphaned).not.toBe(true);
});
