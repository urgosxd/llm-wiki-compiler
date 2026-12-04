/**
 * @file test/mcp/search-pages-blocks.test.ts
 * @description S1-S4 of `odd/tasks/block-search-tool.md` as an MCP client receives them:
 * `search_pages` returns fenced-block hits beside the pages, as their own payload field,
 * with the block store's own discard bucket.
 *
 * ## Why every case goes through `callTool`
 *
 * `pickSearchRefs` may well carry `blocks`, and a tool that forwards
 * `{ pages, refs, warnings, discards }` by hand would leave it on the floor -- and the same
 * trim takes `population` with it, which is the field that says what the block store held.
 * The shape an agent reads is the envelope, so the assertions are about what a client sees.
 *
 * ## Why the corpus is seeded through the production writes
 *
 * Pages come from `seedEmbeddedCorpus` (rows plus a v3 store whose hashes match the live
 * rows) and blocks come from `saveSourceDocument` plus the embedding pass, so a hit that
 * comes back provably came from rows a real ingest wrote.
 *
 * ## Why R3 measures BOTH sources before retracting
 *
 * The collision case is the whole point of excluding by `source_identity` rather than by
 * `content_hash`, and a suite that only ever saw one hit could pass for the wrong reason
 * -- a reader that dropped every block would satisfy "the retracted one is gone". So the
 * shared-hash premise is measured first, and after the retraction the surviving hit's
 * identity is asserted to be the LIVE source.
 */

import { describe, expect, it, vi } from "vitest";
import { searchPagesPayload } from "../fixtures/mcp-test-env.js";
import {
  FAR_BLOCK,
  TS_BLOCK,
  fillBlockVectors,
  ingestBlockSource,
} from "../fixtures/block-search-corpus.js";
import {
  seedEmbeddedCorpus,
  seedPages,
  useSearchStackFixture,
} from "../fixtures/search-embedding-corpus.js";
import { markSourceRetracted } from "../../packages/wiki/src/dimensions/wiki/source-documents-store.js";
import * as blockSearch from "../../packages/wiki/src/search/block-search.js";
import type { BlockSearchSource } from "../../packages/wiki/src/search/block-search.js";
import { hashBlockBytes } from "../../packages/wiki/src/utils/fenced-blocks.js";
import { NOTHING_DISCARDED } from "../fixtures/search-discard-record.js";

vi.mock("../../packages/wiki/src/utils/llm.js", () => ({ callClaude: vi.fn() }));

/**
 * The block seam, switchable to the answer it gives a project that keeps no block index.
 *
 * S5's fourth state is not a failing read and not an empty store: it is a deployment with
 * no block index at all, which the seam reports as `undefined` rather than as an empty
 * source. Reaching it through the backend resolver would mean a second corpus, so the seam
 * itself is switched and every other case keeps the real one.
 */
const blockSeam = vi.hoisted(() => ({ skip: false }));

vi.mock("../../packages/wiki/src/dimensions/wiki/block-search-source.js", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../packages/wiki/src/dimensions/wiki/block-search-source.js")
  >();
  return {
    ...actual,
    withBlockSearchSource: async (env: NodeJS.ProcessEnv, fn: (source: BlockSearchSource | undefined) => Promise<unknown>) =>
      blockSeam.skip ? await fn(undefined) : await actual.withBlockSearchSource(env, fn),
  };
});

const fixture = useSearchStackFixture("search-pages-blocks", "search-pages-blocks-");

/** Live source that states {@link TS_BLOCK}. */
const LIVE_SOURCE = "https://block-search-tool.test/live";

/** Source that states the SAME bytes and is then retracted; the collision case. */
const RETRACTED_SOURCE = "https://block-search-tool.test/retracted";

/** Live source whose block is embedded far from the query, so it must not win. */
const FAR_SOURCE = "https://block-search-tool.test/far";

/** Every reason a bucket carries, sorted: four of them, and never a total beside them. */
const REASONS = ["source_retracted", "stale_entry", "unknown_key", "vector_missing"];

/** One block hit as the tool's payload carries it. */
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
function blockHits(payload: unknown): BlockHit[] {
  return (payload as { blocks?: BlockHit[] }).blocks ?? [];
}

/** What one store's bucket carries, or `undefined` when the store is absent. */
function bucketOf(payload: unknown, store: string): Record<string, number> | undefined {
  return (payload as { discards?: Record<string, Record<string, number>> }).discards?.[store];
}

/** The slugs of the page records a payload carries, in returned order. */
function pageSlugs(payload: unknown): string[] {
  const pages = (payload as { pages?: Array<{ slug: string }> }).pages ?? [];
  return pages.map((page) => page.slug);
}

/** What one store's population carries, or `undefined` when the field is absent. */
function populationOf(payload: unknown, store: string): { considered: number | null; returned: number | null } | undefined {
  return (payload as { population?: Record<string, { considered: number | null; returned: number | null }> })
    .population?.[store];
}

/** The warning codes a payload carries, so a case names only the ones it is about. */
function warningCodes(payload: unknown): string[] {
  return ((payload as { warnings?: Array<{ code: string }> }).warnings ?? []).map((warning) => warning.code);
}

/**
 * Replace the block source with one whose read throws: the state S1 calls a FAILED read.
 *
 * Extracted because two cases measure that one state from different angles -- the warning and
 * the full discard record on one side, the unmeasured population on the other -- and a second
 * copy of the stub would drift from this one.
 */
function stubFailingBlockSource(): void {
  vi.spyOn(blockSearch, "createBlockSearchSource").mockReturnValue({
    search: async () => {
      throw new Error("block index unreachable");
    },
  });
}

/**
 * Run one call with the seam's "this project keeps no block index" answer, restoring it after.
 *
 * @param run - The call to make while the seam reports no block source.
 * @returns Whatever the call returned.
 */
async function withoutBlockIndex<T>(run: () => Promise<T>): Promise<T> {
  blockSeam.skip = true;
  try {
    return await run();
  } finally {
    blockSeam.skip = false;
  }
}

/**
 * The payload of ONE query against a Stack whose deployment keeps no block index at all.
 *
 * @returns The tool's payload, whose block store was never consulted.
 */
async function noBlockIndexPayload(): Promise<unknown> {
  const { harness, root } = fixture();
  await seedEmbeddedCorpus(harness);
  return await withoutBlockIndex(async () => await searchPagesPayload(root, harness.stackId, "what is alpha"));
}

/** The expected block hit for one source, without its score (asserted by closeness). */
function expectedHit(identity: string, block: string): Omit<BlockHit, "score"> {
  return {
    sourceIdentity: identity,
    contentHash: hashBlockBytes(block),
    occurrence: 1,
    chunkIndex: 0,
    text: block,
    kind: "code",
    lang: "ts",
  };
}

/** R1 -- S1/S2: a matching block comes back through the tool, with its kind and its source. */
function blockThroughTheToolCase(): void {
  it("returns a matching block through search_pages, carrying its kind, lang and source", async () => {
    const { harness, root } = fixture();
    await ingestBlockSource(harness, LIVE_SOURCE, TS_BLOCK);
    await fillBlockVectors(harness);

    const payload = await searchPagesPayload(root, harness.stackId, "how do I type a constant");

    expect(blockHits(payload)).toHaveLength(1);
    expect(blockHits(payload)[0]).toMatchObject(expectedHit(LIVE_SOURCE, TS_BLOCK));
    expect(blockHits(payload)[0]?.score).toBeCloseTo(1, 4);
    // `returned` counts servable rows, so it is 1 here and not a constant zero.
    expect(populationOf(payload, "block_chunks")).toEqual({ considered: 1, returned: 1 });
  });
}

/** R2 -- S2: a page hit and a block hit in one response, both present and distinguishable. */
function pageAndBlockTogetherCase(): void {
  it("returns a page hit and a block hit in the same response, and neither is dropped", async () => {
    const { harness, root } = fixture();
    await seedEmbeddedCorpus(harness);
    await ingestBlockSource(harness, LIVE_SOURCE, TS_BLOCK);
    await ingestBlockSource(harness, FAR_SOURCE, FAR_BLOCK);
    const embedded = await fillBlockVectors(harness);
    const query = "what is alpha";

    const payload = await searchPagesPayload(root, harness.stackId, query);

    // The page half is the one every current consumer already reads.
    expect(pageSlugs(payload)).toEqual(["alpha", "beta"]);
    // The block half arrives as its OWN field: two blocks, ordered by cosine, nearest first.
    expect(blockHits(payload).map((hit) => hit.sourceIdentity)).toEqual([LIVE_SOURCE, FAR_SOURCE]);
    // Distinguishable on the wire: a page is a `concepts/<slug>` ref, a block names a SOURCE.
    const refIds = ((payload as { refs?: Array<{ pageId: string }> }).refs ?? []).map((ref) => ref.pageId);
    expect(refIds.every((id) => id.startsWith("concepts/"))).toBe(true);
    expect(blockHits(payload).every((hit) => hit.sourceIdentity.startsWith("https://"))).toBe(true);
    // A block is not disguised as a page: no page record carries the block's text.
    expect(JSON.stringify((payload as { pages?: unknown }).pages)).not.toContain("const answer: number = 42;");
    // ONE query embedding for BOTH stores: the page index and the block index are separate
    // tables, and ranking both against one question must not bill two provider requests.
    expect(embedded.filter((text) => text === query)).toHaveLength(1);
  });
}

/** R3 -- S1/S7: the collision case, through the tool, measured in BOTH directions. */
function retractedSourceCollisionCase(): void {
  it("keeps the live source's block when a retracted source quotes the SAME content hash", async () => {
    const { harness, root } = fixture();
    await seedPages(harness);
    await ingestBlockSource(harness, RETRACTED_SOURCE, TS_BLOCK);
    await ingestBlockSource(harness, LIVE_SOURCE, TS_BLOCK);
    await fillBlockVectors(harness);

    const before = await searchPagesPayload(root, harness.stackId, "how do I type a constant");
    // The premise, measured before anything is retracted: one content hash, two sources,
    // so a reader keyed on the hash cannot tell these rows apart afterwards.
    expect(blockHits(before).map((hit) => hit.sourceIdentity).sort()).toEqual([LIVE_SOURCE, RETRACTED_SOURCE].sort());
    expect(new Set(blockHits(before).map((hit) => hit.contentHash))).toEqual(new Set([hashBlockBytes(TS_BLOCK)]));

    expect(await markSourceRetracted(harness.db, harness.stackId, RETRACTED_SOURCE)).toBe(1);

    const after = await searchPagesPayload(root, harness.stackId, "how do I type a constant");
    // BOTH directions: the survivor is the LIVE source, and the retracted identity is gone.
    expect(blockHits(after).map((hit) => hit.sourceIdentity)).toEqual([LIVE_SOURCE]);
    expect(blockHits(after).map((hit) => hit.sourceIdentity)).not.toContain(RETRACTED_SOURCE);
    // The withheld row is attributed to the block store, not to the page or index stores.
    expect(bucketOf(after, "block_chunks")?.["source_retracted"]).toBe(1);
  });
}

/** R4 -- S3/S4: the block bucket is always present, at zero, and never summed into a total. */
function blockBucketAlwaysPresentCase(): void {
  it("carries the block store's bucket at zero when nothing was discarded, with no total", async () => {
    const { harness, root } = fixture();
    await seedEmbeddedCorpus(harness);

    const payload = await searchPagesPayload(root, harness.stackId, "what is alpha");

    expect(Object.keys((payload as { discards: object }).discards).sort()).toEqual([
      "block_chunks",
      "page_body",
      "search_index",
    ]);
    expect(blockHits(payload)).toEqual([]);
    expect(bucketOf(payload, "block_chunks")).toEqual({
      source_retracted: 0,
      stale_entry: 0,
      unknown_key: 0,
      vector_missing: 0,
    });
    // No reason is summed: the bucket is the four reasons and nothing beside them.
    expect(Object.keys(bucketOf(payload, "block_chunks") ?? {}).sort()).toEqual(REASONS);
  });

  it("counts a block chunk with a NULL vector under vector_missing instead of omitting it", async () => {
    const { harness, root } = fixture();
    await seedEmbeddedCorpus(harness);
    await ingestBlockSource(harness, LIVE_SOURCE, TS_BLOCK);
    await fillBlockVectors(harness);
    // Ingested AFTER the pass, so this row is served-but-unembedded: the state S4 names.
    await ingestBlockSource(harness, FAR_SOURCE, FAR_BLOCK);

    const payload = await searchPagesPayload(root, harness.stackId, "how do I type a constant");

    expect(blockHits(payload).map((hit) => hit.sourceIdentity)).toEqual([LIVE_SOURCE]);
    expect(bucketOf(payload, "block_chunks")).toEqual({
      source_retracted: 0,
      stale_entry: 0,
      unknown_key: 0,
      vector_missing: 1,
    });
  });
}

/** R5 -- S9: the page-only payload every current consumer reads, pinned value for value. */
function pageOnlyUnchangedCase(): void {
  it("returns the page-only payload unchanged when the query matches no block", async () => {
    const { harness, root } = fixture();
    await seedEmbeddedCorpus(harness);

    const payload = await searchPagesPayload(root, harness.stackId, "what is alpha");

    // The keys are exactly these: `blocks` is ADDED, and nothing existing moved or went away.
    expect(Object.keys(payload as object).sort())
      .toEqual(["blocks", "discards", "pages", "population", "refs", "warnings"]);
    expect(blockHits(payload)).toEqual([]);
    expect(pageSlugs(payload)).toEqual(["alpha", "beta"]);
    expect((payload as { refs: unknown[] }).refs.map((ref) => (ref as { slug: string }).slug)).toEqual(["alpha", "beta"]);
    expect((payload as { refs: unknown[] }).refs.map((ref) => (ref as { kind: string }).kind)).toEqual(["chunk", "chunk"]);
    expect((payload as { warnings: unknown[] }).warnings).toEqual([]);
    // The canonical zero record, unchanged: three stores, four reasons, every one at zero.
    expect((payload as { discards: unknown }).discards).toEqual(NOTHING_DISCARDED);
  });
}

/**
 * S1 -- a block read that FAILED is reported, not answered with silent emptiness.
 *
 * A failed read and an empty block store look identical on `blocks` and on the discard record: a
 * discard is a row a rule withheld, and a failure withheld nothing because it produced no rows to
 * classify. So the failure has to travel somewhere a client reads, or the one case it most needs
 * to see -- "there may be blocks you are not getting" -- is the one it cannot see.
 */
function blockReadFailureCase(): void {
  it("reports a failed block read in warnings, keeping blocks empty and every discard bucket", async () => {
    const { harness, root } = fixture();
    await seedEmbeddedCorpus(harness);
    stubFailingBlockSource();

    const payload = await searchPagesPayload(root, harness.stackId, "what is alpha");

    // The page answer survives the failure: no rethrow, and nothing on the page side moved.
    expect(pageSlugs(payload)).toEqual(["alpha", "beta"]);
    expect(blockHits(payload)).toEqual([]);
    // The record is still FULL, every bucket at zero -- a failed read classified no row.
    expect((payload as { discards: unknown }).discards).toEqual(NOTHING_DISCARDED);
    // So the failure rides `warnings`, naming the block search and what it cost the caller.
    expect((payload as { warnings: unknown }).warnings).toEqual([
      {
        code: "block-search-unavailable",
        message: "The fenced-block index could not be read (block index unreachable), "
          + "so no block hit is reported beside these pages; the page results are unaffected.",
      },
    ]);
  });
}

describe("search_pages block hits", () => {
  blockThroughTheToolCase();
  pageAndBlockTogetherCase();
  retractedSourceCollisionCase();
  blockBucketAlwaysPresentCase();
  blockReadFailureCase();
  pageOnlyUnchangedCase();
});

/** S5(i) -- read, and holds no row: a measured zero, which `considered: null` would deny. */
function measuredZeroCase(): void {
  it("reports a measured zero when the block index was read and holds no row", async () => {
    const { harness, root } = fixture();
    await seedEmbeddedCorpus(harness);

    const payload = await searchPagesPayload(root, harness.stackId, "what is alpha");

    expect(populationOf(payload, "block_chunks")).toEqual({ considered: 0, returned: 0 });
    expect(warningCodes(payload)).toEqual([]);
  });
}

/** S5(ii) -- read, and every row attributed away: the same empty `blocks`, a different count. */
function allAttributedAwayCase(): void {
  it("reports rows it read and attributed away, which a zero-row store cannot produce", async () => {
    const { harness, root } = fixture();
    await seedEmbeddedCorpus(harness);
    await ingestBlockSource(harness, RETRACTED_SOURCE, TS_BLOCK);
    expect(await markSourceRetracted(harness.db, harness.stackId, RETRACTED_SOURCE)).toBe(1);

    const payload = await searchPagesPayload(root, harness.stackId, "how do I type a constant");

    expect(blockHits(payload)).toEqual([]);
    expect(populationOf(payload, "block_chunks")).toEqual({ considered: 1, returned: 0 });
    expect(bucketOf(payload, "block_chunks")?.["source_retracted"]).toBe(1);
    expect(warningCodes(payload)).toEqual([]);
  });
}

/** S5(iii) -- the read FAILED: nulls, never `0`, plus the warning that names the failure. */
function readFailedCase(): void {
  it("reports nulls and the failure warning when the block read threw", async () => {
    const { harness, root } = fixture();
    await seedEmbeddedCorpus(harness);
    stubFailingBlockSource();

    const payload = await searchPagesPayload(root, harness.stackId, "what is alpha");

    expect(populationOf(payload, "block_chunks")).toEqual({ considered: null, returned: null });
    expect(warningCodes(payload)).toEqual(["block-search-unavailable"]);
  });
}

/** S5(iv) -- never consulted: the same nulls with NO warning, which is all that separates it from (iii). */
function neverConsultedCase(): void {
  it("reports the same nulls and NO warning when no block index was consulted at all", async () => {
    const payload = await noBlockIndexPayload();

    expect(blockHits(payload)).toEqual([]);
    expect(populationOf(payload, "block_chunks")).toEqual({ considered: null, returned: null });
    expect(warningCodes(payload)).toEqual([]);
  });
}

/**
 * S4 -- the new field is ADDITIVE: the discard record is still full and spelled as before.
 *
 * A population of nulls is the state most likely to tempt a writer into trimming the record
 * ("nothing was measured, so nothing to report"), so this pins the whole three-store,
 * four-reason shape beside it, at zero. That `vector_missing` still means "row exists with a
 * NULL vector" is pinned by the NULL-vector case above, which counts exactly those rows.
 */
function discardsUnderUnmeasuredPopulationCase(): void {
  it("keeps every discard bucket, spelled as before, when no population was measured", async () => {
    const payload = await noBlockIndexPayload();

    expect((payload as { discards: unknown }).discards).toEqual(NOTHING_DISCARDED);
    const reasons = Object.entries(bucketOf(payload, "block_chunks") ?? {});
    expect(reasons.map(([reason]) => reason).sort()).toEqual(REASONS);
    expect(reasons.every(([, count]) => typeof count === "number")).toBe(true);
  });
}

/**
 * The equivalence the state table relies on, pinned so a SIXTH disappearance cannot hide.
 *
 * A warning-less response whose block population is unmeasured can only be the never-consulted
 * state: every other empty-`blocks` situation either measures the store (`considered` a number)
 * or warns. The converse -- a warning implies the nulls -- is `readFailedCase`, so this case
 * pins the pair, not one half of it.
 */
function neverConsultedIsTheOnlyWarninglessNullCase(): void {
  it("reports an unmeasured block population without a warning only when nothing was consulted", async () => {
    const payload = await noBlockIndexPayload();

    expect(populationOf(payload, "block_chunks")).toEqual({ considered: null, returned: null });
    expect(warningCodes(payload)).not.toContain("block-search-unavailable");
    expect(blockHits(payload)).toEqual([]);
    // No store measured anywhere in this payload: that is what makes it the never-consulted one.
    const populations = Object.values(
      (payload as { population: Record<string, { considered: unknown }> }).population,
    );
    expect(populations.every((entry) => entry.considered === null)).toBe(true);
  });
}

/** C2 -- the two stores this read does not own are `null`/`null`, never a measured-looking zero. */
function unmeasuredStoresCase(): void {
  it("reports the two stores it does not own as unmeasured, beside a measured block store", async () => {
    const { harness, root } = fixture();
    await seedEmbeddedCorpus(harness);

    const payload = await searchPagesPayload(root, harness.stackId, "what is alpha");

    // C2: `null`, never `0` -- "not measured" must not be readable as "measured zero".
    expect(populationOf(payload, "page_body")).toEqual({ considered: null, returned: null });
    expect(populationOf(payload, "search_index")).toEqual({ considered: null, returned: null });
    // And the block store in the SAME payload is measured, so the nulls are not a global constant.
    expect(populationOf(payload, "block_chunks")).toEqual({ considered: 0, returned: 0 });
  });
}

/**
 * S5 -- the block-store situations an empty `blocks` can come from, told apart from the payload.
 *
 * Every case asserts the ONE field that separates it from its neighbour, so a field that
 * became constant fails the pair rather than all four equally: (i) and (iv) differ on
 * `considered` being a measured `0` rather than `null`, (i) and (ii) on that `0` being a
 * real count, and (iii) and (iv) on the warning the failed read appends. C2's two unmeasured
 * stores are pinned beside them, so a `null` that spread to every store would fail too.
 */
describe("search_pages block store population (S1, S5)", () => {
  measuredZeroCase();
  allAttributedAwayCase();
  readFailedCase();
  neverConsultedCase();
  unmeasuredStoresCase();
  discardsUnderUnmeasuredPopulationCase();
  neverConsultedIsTheOnlyWarninglessNullCase();
});
