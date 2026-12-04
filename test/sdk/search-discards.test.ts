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
import { NOTHING_DISCARDED } from "../fixtures/search-discard-record.js";
import { bindSearchEnvironment } from "../fixtures/search-embedding-corpus.js";
import { usePerCaseFileMode, withFileMode } from "../fixtures/file-mode.js";
import { createWikiCore } from "../../packages/wiki/src/sdk/core.js";

usePerCaseFileMode();
vi.mock("../../packages/wiki/src/utils/llm.js", () => ({ callClaude: vi.fn() }));

/** One live concept page, no Stack, and no embedding store, seeded per case. */
const seedProject = useFallbackProject("sdk-search-discards", { concept: "alpha", typed: "p-one" });

/** Environment as it was before {@link bindSearchEnvironment} rewrote it. */
let savedEnv: NodeJS.ProcessEnv;

/** What a store reports when this read did not measure its population: `null`, never `0`. */
const NOTHING_MEASURED = { considered: null, returned: null };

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
  it("carries a population for every store, unmeasured on the file backend", async () => {
    const root = await seedProject();
    await stubSelectPages(["concepts/alpha"]);

    const outcome = await searchFiles(root, "what is alpha");

    // A file-backed project keeps no block index, so no store's population was measured;
    // `null` says so, and `0` would claim a measurement this read never took. The SDK
    // facade must forward it, or the payload is truthful on the MCP surface and silent here.
    expect(outcome["population"]).toEqual({
      page_body: NOTHING_MEASURED,
      search_index: NOTHING_MEASURED,
      block_chunks: NOTHING_MEASURED,
    });
  });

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
      page_body: { unknown_key: 1, source_retracted: 0, stale_entry: 0, vector_missing: 0 },
      search_index: NOTHING_DISCARDED.search_index,
      block_chunks: NOTHING_DISCARDED.block_chunks,
    });
  });
});
