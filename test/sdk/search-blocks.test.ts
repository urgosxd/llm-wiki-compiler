/**
 * @file test/sdk/search-blocks.test.ts
 * @description S1/S3 of `odd/tasks/block-search-tool.md` as an SDK consumer receives it:
 * `search()` returns fenced-block hits beside the pages, and a project with no block
 * index answers with an empty `blocks` and the block store's bucket still present at zero.
 *
 * ## Why this is a separate file from the MCP one
 *
 * The two facades build their answers independently (`sdk/core.ts` destructures the
 * selection, `mcp/wiki-read-tools.ts` forwards it), so a field threaded through one and
 * dropped by the other is a real defect the other file cannot see.
 *
 * ## Why the file-backed case is here at all
 *
 * A project with no Stack has no block index and no block source, so the selection must
 * answer `blocks: []` while the discard record keeps every bucket -- an absent key would
 * read as "this build does not attribute that store", which is the distinction S3 exists
 * for.
 */

import { describe, expect, it, vi } from "vitest";
import { rm } from "node:fs/promises";
import { seedFallbackProject, stubSelectPages } from "../fixtures/fallback-stub.js";
import {
  FAR_BLOCK,
  TS_BLOCK,
  fillBlockVectors,
  ingestBlockSource,
} from "../fixtures/block-search-corpus.js";
import {
  bindSearchEnvironment,
  seedEmbeddedCorpus,
  useSearchStackFixture,
} from "../fixtures/search-embedding-corpus.js";
import { usePerCaseFileMode, withFileMode } from "../fixtures/file-mode.js";
import { createWikiCore } from "../../packages/wiki/src/sdk/core.js";
import { hashBlockBytes } from "../../packages/wiki/src/utils/fenced-blocks.js";

// Both backends are covered on purpose: the Stack-backed case needs the database it was
// seeded with, the file-backed one declares the absence of a database for itself.
usePerCaseFileMode();

vi.mock("../../packages/wiki/src/utils/llm.js", () => ({ callClaude: vi.fn() }));

const fixture = useSearchStackFixture("sdk-search-blocks", "sdk-search-blocks-");

/** Live source whose block is the query's nearest neighbour. */
const NEAR_SOURCE = "https://sdk-block-search.test/near";

/** Second live source, embedded far from the query. */
const FAR_SOURCE = "https://sdk-block-search.test/far";

/** One block hit as the facade's payload carries it. */
interface BlockHit {
  sourceIdentity: string;
  contentHash: string;
  occurrence: number;
  chunkIndex: number;
  text: string;
  kind: string;
  lang: string | null;
  score: number;
}

/** The block hits a payload carries, or none when the key is missing entirely. */
function blockHits(outcome: unknown): BlockHit[] {
  return (outcome as { blocks?: BlockHit[] }).blocks ?? [];
}

/** What one store's bucket carries, or `undefined` when the store is absent. */
function bucketOf(outcome: unknown, store: string): Record<string, number> | undefined {
  return (outcome as { discards?: Record<string, Record<string, number>> }).discards?.[store];
}

describe("SDK search over a Stack-backed corpus", () => {
  it("returns blocks beside pages, each block carrying its kind, lang and source", async () => {
    const { harness, root, env } = fixture();
    await seedEmbeddedCorpus(harness);
    await ingestBlockSource(harness, NEAR_SOURCE, TS_BLOCK);
    await ingestBlockSource(harness, FAR_SOURCE, FAR_BLOCK);
    await fillBlockVectors(harness);

    const outcome = await createWikiCore({ root, env: env() }).search("how do I type a constant");

    // Ordered by cosine, nearest first, and a block is its own shape: source identity,
    // block key, the readable kind/lang, and the chunk's text.
    expect(blockHits(outcome).map((hit) => hit.sourceIdentity)).toEqual([NEAR_SOURCE, FAR_SOURCE]);
    expect(blockHits(outcome)[0]).toMatchObject({
      sourceIdentity: NEAR_SOURCE,
      contentHash: hashBlockBytes(TS_BLOCK),
      occurrence: 1,
      chunkIndex: 0,
      text: TS_BLOCK,
      kind: "code",
      lang: "ts",
    });
    expect(blockHits(outcome)[0]?.score).toBeCloseTo(1, 4);
    // The page half is untouched: the same slugs the corpus holds, still ranked from rows.
    expect(((outcome as { pages?: Array<{ slug: string }> }).pages ?? []).map((page) => page.slug))
      .toEqual(["alpha", "beta"]);
  });
});

describe("SDK search over a file-backed corpus with no block index", () => {
  it("answers blocks: [] and keeps the block store's bucket present at zero", async () => {
    // The mode and the corpus are per-CASE rather than per-file: the Stack-backed case above
    // needs the database the fixture seeded, and this one declares the absence of a database
    // for the duration of one body.
    const savedEnv = bindSearchEnvironment();
    const root = await seedFallbackProject("sdk-search-blocks-files", { concept: "alpha", typed: "p-one" });
    try {
      await withFileMode(async () => {
        await stubSelectPages(["concepts/alpha"]);

        const outcome = await createWikiCore({ root, env: { ...process.env, AKS_STACK_ID: "" } })
          .search("what is alpha");

        expect((outcome as { blocks?: unknown }).blocks).toEqual([]);
        expect(bucketOf(outcome, "block_chunks")).toEqual({
          source_retracted: 0,
          stale_entry: 0,
          unknown_key: 0,
          vector_missing: 0,
        });
        // The page half and its warning are the behaviour this change must not touch.
        expect(((outcome as { refs?: Array<{ kind: string }> }).refs ?? []).map((ref) => ref.kind))
          .toEqual(["index"]);
      });
    } finally {
      process.env = savedEnv;
      vi.restoreAllMocks();
      await rm(root, { recursive: true, force: true });
    }
  });
});
