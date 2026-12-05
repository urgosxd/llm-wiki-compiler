/**
 * @file test/ingest/markdown-block-search-pin.test.ts
 * @description T5 of the markdown-ingest-collapse feature (S5): the end-to-end pin through
 * the REAL ingest route and the REAL MCP `search_pages` tool, plus the deliberate-collapse
 * negative that must fail that same pin.
 *
 * ## Why this is not T4's test again
 *
 * `markdown-url-faithful.test.ts` stops at the store: it asserts the stored bytes, the
 * newline count and the block rows. The deployment's symptom was one surface further out --
 * `search_pages` answering `blocks: []` with `population.block_chunks: { considered: 0 }` --
 * and a store-side test cannot describe the envelope an agent reads. This one starts at a
 * loopback document served as `text/markdown`, goes through `ingestSource` (the route
 * `fetchContent` and `ingestWeb` really serve), and asserts the TOOL's response.
 *
 * ## Why the negative exists
 *
 * A pin that only ever sees a faithful document proves nothing about the defect: it passes on
 * the happy path and would have passed on the broken deployment too if the defect had moved
 * one layer. So the SAME document arrives a second time in the shape the deployment actually
 * received -- escaped (`\#`, `\*\*`, escaped backticks) and collapsed to a single line, with
 * the fence buried mid-line -- and {@link assertPin} must THROW on it.
 *
 * That collapsed document is a LITERAL in this file and is never produced by calling a
 * production conversion function. A negative built by running the code under test would move
 * with it: a fix that changed the escaping would change the negative too, and the pin would
 * keep agreeing with itself. Because it is written out, this literal is also a fair
 * reproduction of what the pre-T4 route stored (T4's RED measured 0 newlines on that route),
 * so the negative's failure is the pre-fix failure without reverting anything.
 *
 * ## Why the block text is asserted byte for byte
 *
 * `kind: "diagram"` and `lang: "mermaid"` come from the block row's own columns, so a capture
 * that read the fence but mangled the body would still satisfy them. The fence's exact bytes
 * -- newlines, indentation and both fence lines included -- is the only assertion that says
 * the block a model receives is the block the source stated.
 */
import { createServer } from "node:http";
import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import { ingestSource } from "../../packages/wiki/src/services/ingest/service.js";
import type { SearchPagesPayload } from "../../packages/wiki/src/mcp/search-pages-payload.js";
import { searchPagesPayload } from "../fixtures/mcp-test-env.js";
import { fillBlockVectors } from "../fixtures/block-search-corpus.js";
import { useSearchStackFixture } from "../fixtures/search-embedding-corpus.js";
import { wikiReachable } from "../fixtures/stack-harness.js";
import type { KgPostgresHarness } from "../fixtures/kg-postgres.js";

// The page fallback is an LLM ranking over the live index, and this root has no pages to rank,
// so it is never reached. Stubbed anyway so an accidental call cannot leave for the network.
vi.mock("../../packages/wiki/src/utils/llm.js", () => ({ callClaude: vi.fn() }));

/** The schema must exist for these cases to mean anything. */
const harnessReachable = await wikiReachable("markdown-block-search-pin");

/** The fence the deployment's page body carried: the block text the tool must return. */
const FENCE = "```mermaid\ngraph TD\n  Alpha --> Beta\n```";

/**
 * The faithful document: real newlines, and its fence at line start.
 *
 * Written as an array of lines so the trailing newline is stated rather than invisible, and
 * so the fence's position is countable from the source: 11 lines, and the fence on 5-8.
 */
const FAITHFUL = [
  "# Diagram Source",
  "",
  "Prose before the fence, long enough to be an ordinary page body.",
  "",
  "```mermaid",
  "graph TD",
  "  Alpha --> Beta",
  "```",
  "",
  "Prose after the fence, also long enough to be an ordinary page body.",
  "",
].join("\n");

/**
 * The SAME document in the shape the deployment received it: escaped, and ONE line.
 *
 * A literal on purpose (see the header). `String.raw` keeps every backslash exactly as
 * written, so the `\#`, the `\*\*` and the escaped backticks are the extractor's output and
 * not this file's escape processing. `-->` is left alone because Turndown does not escape it.
 */
const COLLAPSED = String.raw`\# Diagram Source Prose before the fence, long enough to be an ordinary page body. \`\`\`mermaid graph TD \`Alpha\` --> \`Beta\` \`\`\` Prose after the fence, also long enough to be an ordinary page body. The \*\*emphasis\*\* on this line is left where the extractor put it, and the whole document is a single line because every newline it found was collapsed.`;

/** The question every case asks the tool. It names no block, so nothing ranks by keyword. */
const QUERY = "what does the alpha to beta diagram show";

/** One throwaway Stack per case, with the embedding provider stubbed and the root cleaned up. */
const fixture = useSearchStackFixture("markdown-block-search-pin", "md-block-pin-");

/**
 * Serve ONE document as `text/markdown` on a loopback port, for as long as `run` takes.
 *
 * A server per case rather than one for the suite: each case serves a different body, and a
 * lifecycle scoped to the case cannot answer a previous case's document. The path carries no
 * markdown extension on purpose -- the response's own content type is what makes this a
 * markdown document, which is exactly the rule T4's fix added, so the route under test is
 * the deployment's (a URL that declares itself) and not a filename convention.
 *
 * @param body - Bytes the server answers with.
 * @param run - The work to do with the served URL, while the server listens.
 */
async function withServedDocument(body: string, run: (url: string) => Promise<void>): Promise<void> {
  const served = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/markdown" });
    response.end(body);
  });
  await new Promise<void>((resolve) => served.listen(0, "127.0.0.1", resolve));
  try {
    const address = served.address();
    if (address === null || typeof address === "string") throw new Error("no loopback port");
    await run(`http://127.0.0.1:${address.port}/doc`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      served.close((error) => (error === undefined ? resolve() : reject(error)));
    });
  }
}

/**
 * Ingest one served URL into a Stack through the REAL route `detectSourceType` selects.
 *
 * @param root - Project root the ingest writes its source file into.
 * @param harness - Stack that owns the source rows.
 * @param url - The served document to ingest.
 */
async function ingestServed(root: string, harness: KgPostgresHarness, url: string): Promise<void> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: harness.url,
    AKS_DATABASE_URL: harness.url,
    AKS_STACK_ID: harness.stackId,
    LLMWIKI_DIMENSIONS: "wiki",
  };
  await ingestSource(root, url, undefined, env, { stackId: harness.stackId });
}

/**
 * How many rows the two block tables hold for this Stack.
 *
 * The pair the deployment had to INFER from `considered: 0`: `blocks` says capture ran at all,
 * `chunks` says the chunk write it owns landed. Either at zero is a different defect, so both
 * are read rather than one standing in for the other.
 *
 * @param harness - Stack whose block tables to count.
 * @returns The row count of `wiki.fenced_blocks` and of `wiki.fenced_block_chunks`.
 */
async function blockRowCounts(harness: KgPostgresHarness): Promise<{ blocks: number; chunks: number }> {
  const rows = await harness.db.execute<{ blocks: string | number; chunks: string | number }>(sql`
    select
      (select count(*) from wiki.fenced_blocks where stack_id = ${harness.stackId}) as blocks,
      (select count(*) from wiki.fenced_block_chunks where stack_id = ${harness.stackId}) as chunks
  `);
  return { blocks: Number(rows[0].blocks), chunks: Number(rows[0].chunks) };
}

/**
 * Ask the REAL `search_pages` tool one question of one Stack.
 *
 * The tool is registered and called exactly as every other MCP search suite does it
 * (`buildServer` + `callTool` over the production registrations), and the payload is the
 * `structuredContent.result` a client reads.
 *
 * @param root - Project root the server is registered against.
 * @param stackId - Stack the call names.
 * @returns The tool's typed response envelope.
 */
async function searchBlocks(root: string, stackId: string): Promise<SearchPagesPayload> {
  return (await searchPagesPayload(root, stackId, QUERY)) as SearchPagesPayload;
}

/**
 * Every envelope assertion S5 makes, extracted so BOTH sides run the identical pin.
 *
 * Field names are the response type's own: `blocks` carries `BlockHit` records
 * (`kind`, `lang`, `text`) and `population.block_chunks` is the block store's
 * `StorePopulation` (`considered`, `returned`). `considered` is asserted `> 0` rather than
 * `=== 1` because the pin is about the store being READ and non-empty; the exact row count
 * belongs to the row assignment beside it.
 *
 * Synchronous on purpose: the negative wraps this in `expect(() => …).toThrow()`, and an
 * async helper would answer a promise that never rejects into that matcher.
 *
 * @param payload - The `search_pages` envelope under test.
 */
function assertPin(payload: SearchPagesPayload): void {
  expect(payload.population.block_chunks.considered).toBeGreaterThan(0);
  expect(payload.blocks).toHaveLength(1);
  expect(payload.blocks[0].kind).toBe("diagram");
  expect(payload.blocks[0].lang).toBe("mermaid");
  expect(payload.blocks[0].text).toBe(FENCE);
}

describe("S5: a mermaid fence, end to end from the served document to search_pages", () => {
  it.skipIf(!harnessReachable)("returns the fence as a diagram block through the tool, byte for byte", async () => {
    const { harness, root } = fixture();
    await withServedDocument(FAITHFUL, async (url) => {
      await ingestServed(root, harness, url);
      await fillBlockVectors(harness);
      assertPin(await searchBlocks(root, harness.stackId));
    });
    expect(await blockRowCounts(harness)).toEqual({ blocks: 1, chunks: 1 });
  });

  it.skipIf(!harnessReachable)("throws the SAME pin on the document collapsed the way the deployment received it", async () => {
    const { harness, root } = fixture();
    // The premise, measured on the literal: one line, so no fence can sit at line start.
    expect(COLLAPSED.split("\n")).toHaveLength(1);
    await withServedDocument(COLLAPSED, async (url) => {
      await ingestServed(root, harness, url);
      await fillBlockVectors(harness);
      const payload = await searchBlocks(root, harness.stackId);
      // Pinned to the exact bound the pin's first assertion fails on, not a bare
      // `toThrow()`: any throw would satisfy that matcher, including one from an
      // unrelated failure further down `assertPin`, so the negative could pass for the
      // wrong reason and stop being a statement about the block population.
      expect(() => assertPin(payload)).toThrow(/to be greater than 0/);
      // The deployment's own payload, number for number: read, and holding nothing.
      expect(payload.population.block_chunks).toEqual({ considered: 0, returned: 0 });
      expect(payload.blocks).toEqual([]);
    });
    expect(await blockRowCounts(harness)).toEqual({ blocks: 0, chunks: 0 });
  });
});
