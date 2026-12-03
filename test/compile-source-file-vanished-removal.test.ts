/**
 * @file test/compile-source-file-vanished-removal.test.ts
 * @description What a source that VANISHED ON ITS OWN does to the pages it alone owned.
 *
 * ## Why this file exists
 *
 * The retraction ruling (D1) splits the removal pass BY CAUSE, not by backend and not by a
 * toggle:
 *
 *     last owner is a RETRACTED identity   → the page is DELETED, and the removal is recorded
 *     last owner vanished any other way    → the page is MARKED (base behaviour), bytes kept
 *
 * Only one of those two causes was ever intended to destroy a page. `rm`, a rename, and a
 * selection change all reach the compiler as the same `buckets.deleted` entry as a retraction
 * (`packages/wiki/src/compiler/hasher.ts:172`-`:195`: `{ file, status: "deleted" }`, with a
 * `reason` only for `deselected`), so a removal keyed on the BUCKET destroys pages nobody asked
 * to destroy — permanently, and with nothing recording it on the file backend.
 *
 * This file pins the MARK side of that split, on the backend where a page really is a file:
 * after `rm`, and after a rename (`mv`), the page must still be there, still carry
 * `orphaned: true`, and still be reported by the status read. A `mv` that deletes is a silent
 * failure; so is a retraction that only marks — and that other direction is pinned in
 * `packages/api/src/host/api-source-retraction-document-id-marks.test.ts`, where a real Stack
 * retraction must remove the page and record it.
 */

import "./fixtures/file-mode.js";
import { beforeEach, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { compileAndReport } from "../packages/wiki/src/compiler/index.js";
import { AnthropicProvider } from "../packages/wiki/src/providers/anthropic.js";
import { collectStatus } from "../packages/wiki/src/status/collect.js";
import { parseFrontmatter } from "../packages/wiki/src/utils/markdown.js";
import { useCompileProject } from "./fixtures/compile-project.js";

const ctx = useCompileProject({ dirSuffix: "vanished-source", sourceContent: "# S\n\nSENTINEL." });

/** The one concept this source produces. */
const SLUG = "exclusive-topic";

/**
 * The artifact this page lives in.
 *
 * A FUNCTION, not a constant: `ctx.dir` is assigned by the fixture's `beforeEach`, so a
 * module-level `path.join(ctx.dir, ...)` would capture the empty string and every read would
 * resolve against the working directory instead of the project.
 *
 * @returns Absolute path to the concept page's artifact under this test's root.
 */
function artifactPath(): string {
  return path.join(ctx.dir, "wiki", "concepts", `${SLUG}.md`);
}

/** The page's parsed frontmatter, read from disk — the durable page, not a provider answer. */
async function pageMeta(): Promise<Record<string, unknown>> {
  return (await parseFrontmatter(await readFile(artifactPath(), "utf8"))).meta;
}

/**
 * Print the page's post-compile state, so the literal survives into the log file.
 *
 * @param label - Which cause this run is about (`rm` or `mv`).
 * @returns The surviving artifact's frontmatter, for assertions that read it.
 */
async function printPublishedState(label: string): Promise<Record<string, unknown>> {
  const reads = {
    artifactExists: existsSync(artifactPath()),
    meta: existsSync(artifactPath()) ? await pageMeta() : null,
    orphanedPages: (await collectStatus(ctx.dir)).orphanedPages,
  };
  process.stdout.write(`after-${label} ${JSON.stringify(reads)}\n`);
  return reads.meta ?? {};
}

/**
 * Assert that a compile which LOST this source did not destroy the page: present, marked, published,
 * and not reported as a removal.
 *
 * Both non-retraction causes end here, and the reason they end in one helper rather than two copies
 * is that the claim is one claim: a cause that is not a retraction may mark, and may not delete.
 *
 * @param label - Which cause this run is about, for the printed literal.
 * @param result - The compile's own result, whose `orphanedPages` may not name a marked page.
 * @returns The surviving artifact's frontmatter, for a caller with extra assertions.
 */
async function expectMarkedAndPublished(
  label: string,
  result: Awaited<ReturnType<typeof compileAndReport>>,
): Promise<Record<string, unknown>> {
  const meta = await printPublishedState(label);
  // The page SURVIVES, with base's mark in its bytes: nothing recorded a retraction for this
  // identity, so the removal pass has no ground to destroy it.
  expect(existsSync(artifactPath())).toBe(true);
  expect(meta.orphaned).toBe(true);
  // Survives ON A PUBLIC READ too: the status surface lists pages that are STILL PRESENT and marked,
  // so this is not merely a file on disk the wiki has forgotten.
  expect((await collectStatus(ctx.dir)).orphanedPages).toContain(SLUG);
  // And the run reports NO removal: the removed-pages figure is for retractions, so a marked page
  // must not be named there (that would claim a deletion nothing performed).
  expect(result.orphanedPages ?? []).toEqual([]);
  return meta;
}

beforeEach(async () => {
  await mkdir(path.join(ctx.dir, "sources", "only"), { recursive: true });
  await rm(path.join(ctx.dir, "sources", "sample.md"), { force: true });
  await writeFile(path.join(ctx.dir, "sources", "only", "a.md"), "# S\n\nSENTINEL.");
  // Recursive selection, so the corpus is `sources/only/a.md` and a rename inside it is a rename
  // of a SOURCE rather than a file leaving the selection (that cause is
  // `test/recursive-source-compile.test.ts`, which covers deselection).
  await writeFile(
    path.join(ctx.dir, ".llmwiki", "config.json"),
    JSON.stringify({ version: 1, sources: { recursive: true, exclude: [] } }),
  );
  vi.spyOn(AnthropicProvider.prototype, "toolCall").mockImplementation(async () =>
    JSON.stringify({ concepts: [{ concept: "Exclusive Topic", summary: "s.", is_new: true }] }));
  vi.spyOn(AnthropicProvider.prototype, "complete").mockImplementation(
    async () => "Claim. ^[only/a.md:1-2]");
  vi.spyOn(console, "log").mockImplementation(() => {});
});

it("marks the page of a source file deleted with rm, and keeps it published", async () => {
  expect((await compileAndReport(ctx.dir)).errors).toEqual([]);
  expect(existsSync(artifactPath())).toBe(true);
  await rm(path.join(ctx.dir, "sources", "only", "a.md"));
  const second = await compileAndReport(ctx.dir);
  expect(second.errors).toEqual([]);
  // AN `rm` IS NOT A RETRACTION: the page is marked, as base did, and the run reports no removal.
  await expectMarkedAndPublished("rm", second);
});

it("does not destroy the page of a source file renamed to a new path inside the selection", async () => {
  expect((await compileAndReport(ctx.dir)).errors).toEqual([]);
  expect(existsSync(artifactPath())).toBe(true);
  await mkdir(path.join(ctx.dir, "sources", "moved"));
  await rename(
    path.join(ctx.dir, "sources", "only", "a.md"),
    path.join(ctx.dir, "sources", "moved", "a.md"),
  );
  const second = await compileAndReport(ctx.dir);
  expect(second.errors).toEqual([]);
  const meta = await printPublishedState("mv-inside-selection");
  // A RENAME MUST NOT DESTROY THE PAGE. The old key is a deleted entry in the same bucket a
  // retraction arrives in, so a removal keyed on the bucket destroys pages on an ordinary rename.
  // Same bytes at the new path, so the moved source re-produces the concept and the page is live;
  // what must NOT happen is the run claiming (or performing) a removal on the way — the transient
  // mark is erased by the regeneration, the deletion would not be.
  expect(existsSync(artifactPath())).toBe(true);
  expect(meta.orphaned).not.toBe(true);
  expect(meta.sources).toEqual(["moved/a.md"]);
  expect(second.orphanedPages ?? []).toEqual([]);
});

it("marks the page of a source file renamed OUT of the selection, and keeps its bytes", async () => {
  expect((await compileAndReport(ctx.dir)).errors).toEqual([]);
  expect(existsSync(artifactPath())).toBe(true);
  // The file still exists on disk; only its SOURCE KEY moved, because a `rename` to an extension
  // the corpus does not select leaves the old key deleted and creates no new one. This is the
  // rename that used to lose data outright: nothing re-produces the page, so a removal here is
  // permanent, and the mark is what makes it recoverable.
  await rename(path.join(ctx.dir, "sources", "only", "a.md"), path.join(ctx.dir, "sources", "only", "a.txt"));
  const second = await compileAndReport(ctx.dir);
  expect(second.errors).toEqual([]);
  // A RENAME OUT OF THE CORPUS IS NOT A RETRACTION either: same claim, same assertions.
  await expectMarkedAndPublished("mv-out-of-selection", second);
});
