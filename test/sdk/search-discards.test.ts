/**
 * @file test/sdk/search-discards.test.ts
 * @description S2 of `odd/tasks/fenced-block-search.md` as an SDK consumer receives
 * it: `search()` carries `discards`, always present, split by reason, keyed per
 * `(store, reason)`.
 *
 * ## Why this is a separate file from the MCP one
 *
 * The two facades build their payloads independently (`sdk/core.ts` destructures the
 * selection, `mcp/wiki-read-tools.ts` forwards it), so a field threaded through one
 * and dropped by the other is a real defect that the other file cannot see.
 *
 * ## Why the file mode is declared per case
 *
 * The corpus here is a project on disk with no `embeddings.json`: the fallback
 * selector is the branch under test, and the ambient database the runner seeds into
 * every worker must not turn it into a Stack-backed read.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubSelectPages, useFallbackProject } from "../fixtures/fallback-stub.js";
import { bindSearchEnvironment } from "../fixtures/search-embedding-corpus.js";
import { usePerCaseFileMode, withFileMode } from "../fixtures/file-mode.js";
import { createWikiCore } from "../../packages/wiki/src/sdk/core.js";

usePerCaseFileMode();
vi.mock("../../packages/wiki/src/utils/llm.js", () => ({ callClaude: vi.fn() }));

/** The record a search that discarded nothing must carry, bucket for bucket. */
const NOTHING_DISCARDED = {
  page_body: { unknown_key: 0, source_retracted: 0, stale_entry: 0 },
  search_index: { unknown_key: 0, source_retracted: 0, stale_entry: 0 },
};

/** One live concept page, no Stack, and no embedding store, seeded per case. */
const seedProject = useFallbackProject("sdk-search-discards", { concept: "alpha", typed: "p-one" });

/** Environment as it was before {@link bindSearchEnvironment} rewrote it. */
let savedEnv: NodeJS.ProcessEnv;

beforeEach(() => {
  savedEnv = bindSearchEnvironment();
});

/**
 * Run `search()` against a file-backed project with a keyless provider.
 *
 * @param root - Project root to search.
 * @param question - Query to rank pages for.
 * @returns The facade's payload.
 */
async function searchFiles(root: string, question: string): Promise<Record<string, unknown>> {
  return withFileMode(async () => {
    const core = createWikiCore({ root, env: { ...process.env, AKS_STACK_ID: "" } });
    return (await core.search(question)) as Record<string, unknown>;
  });
}

afterEach(() => {
  process.env = savedEnv;
  vi.restoreAllMocks();
});

describe("SDK search discard attribution (S2)", () => {
  it("carries every bucket at zero when nothing was discarded", async () => {
    const root = await seedProject();
    await stubSelectPages(["concepts/alpha"]);

    const outcome = await searchFiles(root, "what is alpha");

    expect(outcome).toHaveProperty("discards");
    expect(outcome["discards"]).toEqual(NOTHING_DISCARDED);
  });

  it("splits by reason: an unknown selector key counts under page_body.unknown_key", async () => {
    const root = await seedProject();
    await stubSelectPages(["concepts/ghost"]);

    const outcome = await searchFiles(root, "what is alpha");

    expect(outcome["discards"]).toEqual({
      page_body: { unknown_key: 1, source_retracted: 0, stale_entry: 0 },
      search_index: NOTHING_DISCARDED.search_index,
    });
  });
});
