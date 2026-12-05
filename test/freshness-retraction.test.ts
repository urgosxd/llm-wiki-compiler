/**
 * @file test/freshness-retraction.test.ts
 * @description The retraction path against the fifth freshness state — T3, S5(b) and S5(c).
 *
 * ## What this pins, and why each case is shaped the way it is
 *
 * S5(b) case 2 — a source that is ONE OF SEVERAL owners of a page is retracted. The page never
 * loses its last owner, so it never reaches the empty-owners branch: the retraction has to leave a
 * page whose state is the one its SURVIVING owner produces. The pin asserts that literal AND
 * `not.toBe("unowned")`, because a pin that only says "not the new state" is satisfied by a bug
 * returning anything else.
 *
 * S5(b) case 1 — a source that EXCLUSIVELY owns a page is retracted. The page is REMOVED before
 * any classifier sees it, so there is no state to pin here and none is invented. The observable
 * effect is the removal itself, which is what this case asserts.
 *
 * S5(c) — a source DELETED from disk (not retracted) takes the OTHER path: `markOrphaned` writes
 * `orphaned: true` and only then deletes the source entry, so the page still has a marker when the
 * classifier asks and answers `orphaned`, never `unowned`. That is the case that proves the new
 * state cannot silently mislabel a page whose owner disappeared, and it is driven through a real
 * compile rather than a hand-built snapshot.
 *
 * ## Where the state answers are MEASURED, not declared
 *
 * Every status assertion below reads a page off disk and classifies it against a snapshot built
 * from the persisted state, through the two public entry points (`computeFreshness`,
 * `buildFreshnessSnapshot`). None inspects `state.sources` to decide what the answer "must" be.
 */

import "./fixtures/file-mode.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { AnthropicProvider } from "../packages/wiki/src/providers/anthropic.js";
import { buildFreshnessSnapshot, computeFreshness } from "../packages/wiki/src/freshness/index.js";
import { CompileStateDraft } from "../packages/wiki/src/compiler/compile-state-draft.js";
import { removeRetractedSourcePages } from "../packages/wiki/src/compiler/orphan.js";
import { compileAndReport } from "../packages/wiki/src/compiler/index.js";
import { parseFrontmatter } from "../packages/wiki/src/utils/markdown.js";
import { useCompileProject } from "./fixtures/compile-project.js";
import { useLintTempRoot } from "./fixtures/lint-temp-root.js";
import {
  readPersistedState,
  sha256Hex,
  writeSourceFile,
  writeSourceState,
} from "./fixtures/state-json.js";

/** Path of a concept page inside a project root. */
function pagePath(root: string, slug: string): string {
  return path.join(root, "wiki", "concepts", `${slug}.md`);
}

/** Whether a path exists, without caring which syscall said no. */
async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Classify a page the way a surface does: read it off disk, build the snapshot from the
 * PERSISTED state, and ask the classifier. Nothing here is hand-fed the answer.
 */
async function classifyFromDisk(root: string, slug: string): Promise<string> {
  const { meta } = parseFrontmatter(await readFile(pagePath(root, slug), "utf-8"));
  const snapshot = await buildFreshnessSnapshot(root);
  return computeFreshness({ slug, pageDirectory: "concepts", frontmatter: meta }, snapshot).freshnessStatus;
}

const page = (title: string, body: string) => `---\ntitle: ${title}\n---\n\n${body}\n`;

/** The retracted identity and the source that keeps its claim on the shared page. */
const RETRACTED = "retracted.md";
const SURVIVOR = "survivor.md";
const SHARED_SLUG = "shared-topic";

/** The kept source of the deletion case, and the source that is deleted from disk. */
const KEEP_SOURCE = "keep.md";
const KEEP_TITLE = "Keep Topic";
const DROP_SOURCE = "drop.md";
const DROP_TITLE = "Drop Topic";
const DROP_SLUG = "drop-topic";

/**
 * Drive the retraction entry point over a state the case seeded, then persist what it did.
 *
 * `removeRetractedSourcePages` — packages/wiki/src/compiler/orphan.ts:137 — is the ONE entry
 * point every retraction path reaches, so both cases below ask it rather than a stand-in.
 *
 * @param root - Project root holding the seeded state and the pages.
 * @param sources - The `filename -> { hash, concepts }` map this case wants in state.json.
 * @returns The slugs the retraction actually removed, in its own order.
 */
async function retract(
  root: string,
  sources: Record<string, { hash: string; concepts: string[] }>,
): Promise<readonly string[]> {
  await writeSourceState(root, sources);
  const draft = await CompileStateDraft.load(root);
  const removed = await removeRetractedSourcePages(root, RETRACTED, draft);
  await draft.flush(root);
  return removed;
}

/** Rendering the extraction stub answers with for one source title. */
function extractionFor(title: string): string {
  return JSON.stringify({ concepts: [{ concept: title, summary: "A topic.", is_new: true }] });
}

/** Route extraction by the source title present in the system prompt; no vendor is reached. */
function stubLLM(): void {
  vi.spyOn(AnthropicProvider.prototype, "toolCall").mockImplementation(
    async (system: string) => extractionFor(system.includes("drop") ? DROP_TITLE : KEEP_TITLE),
  );
  vi.spyOn(AnthropicProvider.prototype, "complete").mockResolvedValue("Body. ^[keep.md]");
  vi.spyOn(console, "log").mockImplementation(() => {});
}

describe("the retraction path against the unowned state (S5b)", () => {
  const env = useLintTempRoot("freshness-retraction");

  /**
   * CASE 2 — one of several owners is retracted, and the page survives with the rest.
   *
   * Entry point: `removeRetractedSourcePages` — packages/wiki/src/compiler/orphan.ts:137. Its
   * population rule skips every slug a live source also claims (findSharedConcepts), so the
   * removal batch is empty and only the source entry goes (orphan.ts:165).
   */
  it("keeps the page with its surviving owner and classifies it, never unowned [S5b case 2]", async () => {
    const original = page("Shared Topic", "Owned by two sources.");
    await env.writeConcept(SHARED_SLUG, original);
    await env.writeSource(SURVIVOR, "survivor body");
    const removed = await retract(env.dir, {
      [RETRACTED]: { hash: sha256Hex("retracted body"), concepts: [SHARED_SLUG] },
      [SURVIVOR]: { hash: sha256Hex("survivor body"), concepts: [SHARED_SLUG] },
    });

    // The page was NOT in the removal batch, and it is still on disk untouched.
    expect(removed).toEqual([]);
    expect(await readFile(pagePath(env.dir, SHARED_SLUG), "utf-8")).toBe(original);
    // Only the retracted entry left the state; the survivor still claims the slug.
    expect(Object.keys((await readPersistedState(env.dir)).sources)).toEqual([SURVIVOR]);

    const status = await classifyFromDisk(env.dir, SHARED_SLUG);
    expect(status).toBe("fresh");
    expect(status).not.toBe("unowned");
  });

  /**
   * CASE 1 — the page's ONLY owner is retracted, so the page is removed and never classified.
   *
   * Same entry point (orphan.ts:137); an exclusively-owned slug goes through `removalForOrphan`
   * (orphan.ts:228) before the batch is applied. NOT A STATE PIN: there is no page left for the
   * classifier to see, so this case asserts the removal and nothing about a state.
   */
  it("removes an exclusively-owned page before classification, so no state is observable [S5b case 1]", async () => {
    const slug = "exclusive-topic";
    await env.writeConcept(slug, page("Exclusive Topic", "One owner only."));
    const removed = await retract(env.dir, {
      [RETRACTED]: { hash: sha256Hex("retracted body"), concepts: [slug] },
    });

    // The removal the case is about: reported, and the page file is actually gone.
    expect(removed).toEqual([slug]);
    expect(await exists(pagePath(env.dir, slug))).toBe(false);
    expect((await readPersistedState(env.dir)).sources[RETRACTED]).toBeUndefined();
  });
});

describe("a source deleted from disk, not retracted (S5c)", () => {
  const project = useCompileProject({
    dirSuffix: "freshness-retraction",
    sourceFile: KEEP_SOURCE,
    sourceContent: `# ${KEEP_TITLE}\n\nAbout keep.`,
  });

  beforeEach(async () => {
    await writeSourceFile(project.dir, DROP_SOURCE, `# ${DROP_TITLE}\n\nAbout drop.`);
    stubLLM();
  });

  /**
   * The deletion path: the compiler's deleted bucket routes here — `markOrphaned`
   * (packages/wiki/src/compiler/orphan.ts:84), which writes `orphaned: true` at orphan.ts:103
   * BEFORE it deletes the state entry at orphan.ts:105.
   */
  it("marks the page orphaned and classifies it orphaned, never unowned [S5c]", async () => {
    expect((await compileAndReport(project.dir)).errors).toEqual([]);
    // Deleted from disk — NOT retracted. Nothing recorded this disappearance, so the
    // marking path is the one that runs.
    await rm(path.join(project.dir, "sources", DROP_SOURCE));
    expect((await compileAndReport(project.dir)).deleted).toBe(1);

    const { meta } = parseFrontmatter(await readFile(pagePath(project.dir, DROP_SLUG), "utf-8"));
    // The marker the marking path wrote, and the evidence-eraser it ran afterwards.
    expect(meta.orphaned).toBe(true);
    expect((await readPersistedState(project.dir)).sources[DROP_SOURCE]).toBeUndefined();

    const status = await classifyFromDisk(project.dir, DROP_SLUG);
    expect(status).toBe("orphaned");
    expect(status).not.toBe("unowned");
  });
});
