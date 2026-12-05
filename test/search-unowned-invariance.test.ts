/**
 * @file test/search-unowned-invariance.test.ts
 * @description S6 — the retrieval pin that makes S4 honest. A page with no owning
 * source is a PUBLISHED state, never an enforced one: it must still be RETRIEVED.
 *
 * This is a MEASUREMENT, not a declaration. The pre-change number was measured on
 * the pre-change tree through this same `pickSearchRefs` pipeline with the query
 * `"what is alpha"`: FOUR refs, backed by four `buildSurfaceEligibleCandidates`
 * entries. The corpus below is that stack — the four concept pages the selector is
 * asked for, none of them owned by a source.
 *
 * The invariant is stated the way the spec states it: the same refs the pages would
 * retrieve with their state IGNORED (`state.json` removed, so every page is
 * `unverified` instead of `unowned`). A filter that hid an ownerless page would move
 * the count and drop its slug, and this file fails.
 */

import "./fixtures/file-mode.js";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { rm } from "fs/promises";
import path from "path";
import { stubSelectPages, useFallbackProject } from "./fixtures/fallback-stub.js";
import { writePage } from "./fixtures/write-page.js";
import { writeState } from "../packages/wiki/src/utils/state.js";
import { buildFreshnessSnapshot, computeFreshness } from "../packages/wiki/src/freshness/index.js";
import { CONCEPTS_DIR, STATE_FILE } from "../packages/wiki/src/utils/constants.js";
import type { WikiState } from "../packages/wiki/src/utils/types.js";

vi.mock("../packages/wiki/src/utils/llm.js", () => ({ callClaude: vi.fn() }));

/** Byte-for-byte the query the S6 measurement used on the pre-change tree. */
const FIXED_QUERY = "what is alpha";

/** The measured stack: the fixture's own concept plus three more that no source owns. */
const CONCEPTS = ["alpha", "handwritten-a", "handwritten-b", "handwritten-c"];

/** The stack's concept page ids, in the order the selector is asked for them. */
const SELECTION = CONCEPTS.map((slug) => `concepts/${slug}`);

/** The number the pre-change tree returned for {@link FIXED_QUERY} on this stack. */
const MEASURED_REFS = 4;

const project = useFallbackProject("s6-unowned-retrieval", { concept: "alpha", typed: "paper-c" });

/** A project root holding the measured stack. */
async function seedCorpus(): Promise<string> {
  const root = await project();
  for (const slug of CONCEPTS.slice(1)) {
    await writePage(path.join(root, CONCEPTS_DIR), slug, { title: slug }, "Body.");
  }
  return root;
}

/** Record an ownership snapshot that owns NOTHING, so every page is genuinely ownerless. */
async function writeOwnerlessState(root: string): Promise<void> {
  const state: WikiState = { version: 2, indexHash: "", sources: {} };
  await writeState(root, state);
}

/** One concept page record, as the collector hands it to `computeFreshness`. */
function conceptPage(slug: string) {
  return { slug, pageDirectory: "concepts" as const, frontmatter: {} };
}

describe("retrieval invariance for the unowned state (S4, S6)", () => {
  let pickSearchRefs: typeof import("../packages/wiki/src/search/retrieval.js").pickSearchRefs;

  beforeEach(async () => {
    vi.resetModules();
    ({ pickSearchRefs } = await import("../packages/wiki/src/search/retrieval.js"));
  });
  afterEach(() => vi.restoreAllMocks());

  /** The page ids the fixed query retrieves, with the selector asked for every corpus page. */
  async function refPageIds(root: string): Promise<string[]> {
    await stubSelectPages(SELECTION);
    const { refs } = await pickSearchRefs(root, FIXED_QUERY);
    return refs.map((ref) => ref.pageId);
  }

  it("retrieves the ownerless pages for the fixed query [S4, S6]", async () => {
    const root = await seedCorpus();
    await writeOwnerlessState(root);

    // Non-vacuity: the corpus really is ownerless AND its state really was read,
    // so an empty result cannot be excused as "never measured".
    const freshness = await buildFreshnessSnapshot(root);
    expect(freshness.stateStatus).toBe("ok");
    expect(computeFreshness(conceptPage("handwritten-a"), freshness).freshnessStatus).toBe("unowned");

    const pageIds = await refPageIds(root);

    // The exact count the pre-change tree measured, and the ownerless slugs inside it.
    expect(pageIds).toHaveLength(MEASURED_REFS);
    expect(pageIds).toEqual(SELECTION);
    expect(pageIds).toEqual(expect.arrayContaining(["concepts/handwritten-a", "concepts/handwritten-c"]));
  });

  it("returns the same refs it returns with those pages' state ignored [S6]", async () => {
    const root = await seedCorpus();
    await writeOwnerlessState(root);
    const withState = await refPageIds(root);

    // "State ignored" is the same corpus without `state.json`: every page then
    // classifies `unverified` instead of `unowned`, a different label reached
    // through a different branch of `classify`.
    await rm(path.join(root, STATE_FILE));
    expect((await buildFreshnessSnapshot(root)).stateStatus).toBe("missing");
    const withoutState = await refPageIds(root);

    expect(withoutState).toEqual(withState);
    expect(withoutState).toHaveLength(MEASURED_REFS);
  });
});
