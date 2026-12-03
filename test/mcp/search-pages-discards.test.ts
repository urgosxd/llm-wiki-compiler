/**
 * @file test/mcp/search-pages-discards.test.ts
 * @description S2 of `odd/tasks/fenced-block-search.md` as an MCP consumer receives
 * it: `search_pages` carries `discards` in its payload, keyed per `(store, reason)`,
 * with every bucket present at zero on a search that dropped nothing.
 *
 * ## Why the envelope, and not the selection value
 *
 * `pickSearchRefs` now returns the field, but a tool that forwards `{ pages, refs,
 * warnings }` by hand would leave it on the floor — the shape an agent actually reads
 * is the envelope. Both halves of this file are measured through `callTool`, so the
 * assertion is about what a client sees.
 */

import { describe, expect, it, vi } from "vitest";
import { searchPagesPayload } from "../fixtures/mcp-test-env.js";
import { stubSelectPages } from "../fixtures/fallback-stub.js";
import {
  seedEmbeddedCorpus,
  seedPages,
  useSearchStackFixture,
} from "../fixtures/search-embedding-corpus.js";

vi.mock("../../packages/wiki/src/utils/llm.js", () => ({ callClaude: vi.fn() }));

/** The record a search that discarded nothing must carry, bucket for bucket. */
const NOTHING_DISCARDED = {
  page_body: { unknown_key: 0, source_retracted: 0, stale_entry: 0 },
  search_index: { unknown_key: 0, source_retracted: 0, stale_entry: 0 },
};

const fixture = useSearchStackFixture("search-pages-discards", "search-pages-discards-");

describe("search_pages discard attribution (S2)", () => {
  it("carries every bucket at zero on a ranked result", async () => {
    const { harness, root } = fixture();
    await seedEmbeddedCorpus(harness);

    const payload = await searchPagesPayload(root, harness.stackId, "what is alpha");

    expect(payload).toHaveProperty("discards");
    expect((payload as { discards: unknown }).discards).toEqual(NOTHING_DISCARDED);
  });

  it("reports a selector key that names no page under page_body.unknown_key", async () => {
    const { harness, root } = fixture();
    await seedPages(harness);
    await stubSelectPages(["concepts/ghost"]);

    const payload = await searchPagesPayload(root, harness.stackId, "what is alpha");

    expect((payload as { discards: unknown }).discards).toEqual({
      page_body: { unknown_key: 1, source_retracted: 0, stale_entry: 0 },
      search_index: NOTHING_DISCARDED.search_index,
    });
  });
});
