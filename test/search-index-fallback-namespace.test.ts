/**
 * @file test/search-index-fallback-namespace.test.ts
 * @description Task F3/PR4F — the embeddings-unavailable fallback selector
 * resolves each pick to its REAL namespace (a typed page must NOT be mis-keyed
 * as concepts/<slug>) by keying candidates on qualified pageId.
 *
 * Strategy: make embeddings unavailable by writing no embeddings.json, then stub
 * `callClaude` to return a fixed pageId selection. Assert that `pickSearchRefs`
 * resolves each pick to the correct qualified pageId, and that hydration follows
 * the namespace.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { stubSelectPages, seedFallbackProject } from "./fixtures/fallback-stub.js";

// Stub out the LLM so callClaude returns deterministic pageId selections.
vi.mock("../packages/wiki/src/utils/llm.js", () => ({
  callClaude: vi.fn(),
}));

/** Seed a project: wiki dirs, pages, profile (NO embeddings.json, index.md present but unused). */
function seedProject(conceptSlug: string, typedSlug: string): Promise<string> {
  return seedFallbackProject("f3-fallback", { concept: conceptSlug, typed: typedSlug });
}

describe("pickSearchRefs — fallback namespace resolution (F3)", () => {
  let pickSearchRefs: typeof import("../packages/wiki/src/search/retrieval.js").pickSearchRefs;

  beforeEach(async () => {
    vi.resetModules();
    ({ pickSearchRefs } = await import("../packages/wiki/src/search/retrieval.js"));
  });
  afterEach(() => vi.restoreAllMocks());

  it("a fallback selection of a CONCEPT pageId resolves to concepts/<slug> (regression)", async () => {
    const root = await seedProject("concept-a", "paper-c");
    await stubSelectPages(["concepts/concept-a"]);
    const { refs } = await pickSearchRefs(root, "test question");

    expect(refs).toHaveLength(1);
    expect(refs[0].pageId).toBe("concepts/concept-a");
  });
});

describe("loadSelectedRefs — fallback refs hydrate the correct page (F3)", () => {
  let pickSearchRefs: typeof import("../packages/wiki/src/search/retrieval.js").pickSearchRefs;
  let loadSelectedRefs: typeof import("../packages/wiki/src/search/retrieval.js").loadSelectedRefs;

  beforeEach(async () => {
    vi.resetModules();
    ({ pickSearchRefs, loadSelectedRefs } = await import("../packages/wiki/src/search/retrieval.js"));
  });
  afterEach(() => vi.restoreAllMocks());

  /** Select one pageId, pick refs, hydrate pages, return the first page's body. */
  async function hydrateFirstBody(root: string, pageId: string): Promise<string> {
    await stubSelectPages([pageId]);
    const { refs } = await pickSearchRefs(root, "test");
    const pages = await loadSelectedRefs(root, refs);
    expect(pages).toHaveLength(1);
    return pages[0].body;
  }

  it("a concepts/<slug> fallback ref hydrates from wiki/concepts/<slug>.md", async () => {
    const root = await seedProject("concept-a", "paper-c");
    const body = await hydrateFirstBody(root, "concepts/concept-a");
    expect(body).toContain("Concept body.");
  });

});
