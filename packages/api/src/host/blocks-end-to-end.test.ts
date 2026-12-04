/**
 * @file packages/api/src/host/blocks-end-to-end.test.ts
 * @description S6-S12 of `odd/tasks/block-extraction-empty.md` (E1-E5): a fenced block is written to
 * a real file, ingested through `POST /api/ingest`, compiled by that same request, and read back by
 * the MCP `search_pages` tool -- the whole route a deployment takes, and nothing shorter.
 *
 * ## The hole these cases fill
 *
 * The block pipeline shipped in phases, every unit passed, and `search_pages` answered `blocks: []`
 * in production. Nothing in the tree went from a real ingest of a MARKDOWN FILE holding a fence to a
 * returned block: `test/mcp/search-pages-blocks.test.ts` starts at `saveSourceDocument`,
 * `test/block-chunk-embeddings.test.ts` starts there too and reads the table, and
 * `utils/fenced-blocks-store.test.ts` stops at capture. So a regression in the route's composition,
 * in the ingest transaction's capture call, or in the compile's embedding pass could take every
 * block out of production and leave all of them green.
 *
 * ## What each case asserts, and the S# it discharges
 *
 *   E1 (S6)  a `mermaid` fence -> one block, `kind: "diagram"`, `lang: "mermaid"`, its source.
 *   E2 (S7)  a `ts` fence -> `kind: "code"`, `lang: "ts"`.
 *   E3 (S8)  the returned text IS the fence, byte for byte -- not the page chunker's trimmed and
 *            hard-cut copy of it, which is what `splitIntoChunks` hands a model.
 *   E4 (S9)  a file with NO fence -> zero blocks, no failure, no warning, every bucket at zero.
 *   E5 (S10) `DELETE /stacks/:id/sources/:identity` takes the blocks out of search.
 *
 * ## What is doubled, and what is not
 *
 * The MODEL TRANSPORTS only, with the pair the tree already installs for a real compile:
 * `stubCompileProvider` (`test/fixtures/compile-provider.ts`) for extraction and page rendering, and
 * `vi.spyOn(embeddingProvider, "getEmbeddingProvider")` for the embedding transport -- the same pair
 * `test/retraction-three-stores.test.ts` uses, and the reason the page index and the block vectors
 * are written by the production passes instead of by hand. Routes, transactions, capture, the
 * ranking query and the MCP tool are the shipped ones.
 */
// FIRST, and from the ONE module that owns this environment: the vendored config parses
// `process.env` at import time, so the values have to be in place before anything reads it.
import "../../../../test/dimensions/kg-runtime-provider-env.js";

import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isSettled } from "@repo/wiki/job-registry";
import { readIngestJob } from "@repo/wiki/job-store";
import * as embeddingProvider from "../../../wiki/src/utils/embedding-provider.js";
import { hashBlockBytes } from "../../../wiki/src/utils/fenced-blocks.js";
import type { BlockHit } from "../../../wiki/src/search/block-search.js";
import { searchPagesPayload } from "../../../../test/fixtures/mcp-test-env.js";
import { extractionAnswer, stubCompileProvider } from "../../../../test/fixtures/compile-provider.js";
import { NOTHING_DISCARDED } from "../../../../test/fixtures/search-discard-record.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import {
  cleanupRetractionHosts,
  deleteSource,
  seedDocumentRow,
  startRetractionHost,
  withDatabase,
  type HostWorld,
} from "./retraction-harness.js";

// Declared rather than inherited: these cases are about the wiki dimension's own compile, so the
// route composes that one alone and no graph extraction is crossed (the shipped switch defaults to
// `wiki` too, so this states the route rather than narrowing it). The chat provider is named with a
// key that is NOT a credential -- both the compile and `search_pages` ask the credential door before
// they run, and `stubCompileProvider` replaces the transport they would have reached.
vi.hoisted(() => {
  process.env["LLMWIKI_DIMENSIONS"] = "wiki";
  process.env["LLMWIKI_PROVIDER"] = "anthropic";
  process.env["ANTHROPIC_API_KEY"] = "offline-key";
  delete process.env["TYPESAFE_API_KEY"];
});

/** The REAL `fetch`, taken before any double can replace the global; the host is addressed through it. */
const WIRE_FETCH = globalThis.fetch;

/** Dimensions of every vector here: the width `wiki.fenced_block_chunks.vector` declares. */
const DIMS = 768;

/** The mermaid fence exactly as the source states it: the bytes E1, E3 and E5 compare against. */
const MERMAID_BLOCK = "```mermaid\ngraph TD; A-->B;\n```";

/** The `ts` fence E2 compares against: a different tag, and therefore the other `kind`. */
const TS_BLOCK = "```ts\nconst answer: number = 42;\n```";

/** A source file that holds no fence at all: E4's input. */
const PLAIN_DOCUMENT = "a prose paragraph\n\nanother paragraph\n";

/** The concept title the extraction double reports; the page's slug is derived from it. */
const TITLE = "Diagram Source";

/** Every case asks one question: the embedder is a fixed vector, so similarity is 1 for every row. */
const QUESTION = "graph TD; A-->B; mermaid diagram";

/** A source file holding ONE fence, wrapped in the prose S1 states. */
function documentHolding(block: string): string {
  return `a prose paragraph\n\n${block}\n\nanother paragraph\n`;
}

/**
 * A 768-dimension vector whose cosine angle is decided by `seed`.
 *
 * The fill is `0.5` because it is exactly representable in the `float4` pgvector column, so the
 * similarity this file's assertions read is the number stated here rather than a rounding.
 *
 * @param seed - Component that decides the similarity order.
 * @returns The query or chunk vector.
 */
function vector(seed: number): number[] {
  const values = new Array<number>(DIMS).fill(0.5);
  values[0] = seed;
  return values;
}

/**
 * Replace the embedding transport with a scripted one; no network, no key, no timing.
 *
 * Installed for the WHOLE route, so the page index and the block vectors are written by the
 * production passes (`embeddings-refresh` and `block-chunk-embeddings`) rather than by hand -- and a
 * block read that answered `blocks: []` because nobody embedded anything is what this catches.
 */
function installEmbedder(): void {
  vi.spyOn(embeddingProvider, "getEmbeddingProvider").mockReturnValue({
    embed: async () => vector(0.95),
    embedBatch: async (texts: string[]) => texts.map(() => vector(0.95)),
  } as unknown as ReturnType<typeof embeddingProvider.getEmbeddingProvider>);
}

/** The chat transport the compile reaches: extraction plus page rendering, from the shared double. */
function installChat(): void {
  stubCompileProvider({
    extraction: () => extractionAnswer([TITLE]),
    body: () => "Body of the page.\n",
  });
}

/** Boot a host over a scratch root holding exactly ONE source file, and name its identity. */
async function bootWorld(
  name: string,
  document: string,
): Promise<{ world: HostWorld; identity: string }> {
  installChat();
  installEmbedder();
  const identityPath: { value: string } = { value: "" };
  const world = await startRetractionHost("blocks-e2e-", async (root) => {
    identityPath.value = path.join(root, name);
    await writeFile(identityPath.value, document, "utf8");
  });
  return { world, identity: identityPath.value };
}

/** Ingest one source through `POST /api/ingest`, compiled by the same request. */
async function ingest(world: HostWorld, identity: string): Promise<Record<string, unknown>> {
  const res = await WIRE_FETCH(`${world.origin}/api/ingest?stackId=${world.stackId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source: identity, compile: true }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

/** Ask the MCP `search_pages` tool, exactly as an agent asks: a question and a named Stack. */
async function search(world: HostWorld): Promise<{ hits: BlockHit[]; payload: unknown }> {
  const payload = await searchPagesPayload(world.root, world.stackId, QUESTION);
  const blocks = (payload as { blocks?: BlockHit[] }).blocks ?? [];
  return { hits: blocks, payload };
}

/** One store's discard bucket, as the tool's payload carries it. */
function bucketOf(payload: unknown, store: string): Record<string, number> | undefined {
  return (payload as { discards?: Record<string, Record<string, number>> }).discards?.[store];
}

/** Settle the job a `202` named, reading it through the store a poller uses. */
async function settle(world: HostWorld, jobId: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const job = await withDatabase((db) => readIngestJob(db, world.stackId, jobId));
    if (job !== undefined && isSettled(job)) return;
    if (Date.now() > deadline) throw new Error(`job ${jobId} did not settle in 30000ms`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * Boot a host over ONE source file, ingest it COMPILED through the route, and answer what the MCP
 * tool then sees.
 *
 * The three steps E1-E3 share, in one place, so no case can quietly skip one of them -- a case that
 * booted and never ingested would answer `blocks: []` and fail loudly rather than pass on nothing.
 */
async function ingestAndSearch(
  name: string,
  document: string,
): Promise<{ identity: string; hits: BlockHit[] }> {
  const { world, identity } = await bootWorld(name, document);
  await ingest(world, identity);
  return { identity, hits: (await search(world)).hits };
}

/** E1 -- S6: a `mermaid` fence arrives as a diagram, with its tag and the source that stated it. */
function diagramFenceCase(): void {
  it("E1: a mermaid fence ingested through the route and compiled returns as a diagram block", async () => {
    const { identity, hits } = await ingestAndSearch(
      "diagram-note.md", documentHolding(MERMAID_BLOCK),
    );

    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      sourceIdentity: identity,
      contentHash: hashBlockBytes(MERMAID_BLOCK),
      occurrence: 1,
      chunkIndex: 0,
      kind: "diagram",
      lang: "mermaid",
    });
    // Ranked by the vector the compile's pass wrote, not by absence: a NULL vector would be
    // withheld as `vector_missing` and score nothing at all.
    expect(hits[0]?.score).toBeCloseTo(1, 4);
  });
}

/** E2 -- S7: the same route, a `ts` fence, and the OTHER classification. */
function codeFenceCase(): void {
  it("E2: a ts fence ingested the same way returns as a code block carrying its tag", async () => {
    const { identity, hits } = await ingestAndSearch("code-note.md", documentHolding(TS_BLOCK));

    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      sourceIdentity: identity,
      contentHash: hashBlockBytes(TS_BLOCK),
      kind: "code",
      lang: "ts",
    });
    // The pair with E1 is what proves the TAG decides the kind, not the file or the position.
    expect(hits[0]?.kind).not.toBe("diagram");
  });
}

/** E3 -- S8: the bytes a model receives are the fence's, not the page chunker's copy of them. */
function fenceBytesCase(): void {
  it("E3: the returned block text IS the fence, byte for byte", async () => {
    const { hits } = await ingestAndSearch("diagram-bytes.md", documentHolding(MERMAID_BLOCK));

    // EQUALITY against the exact fence, because the damage this rule names is a delta:
    // `extractParagraphs` trims every piece it splits and `hardCut` slices mid-fence at the chunk
    // budget, so a trimmed or cut copy of the diagram would still CONTAIN its inner lines.
    expect(hits[0]?.text).toBe(MERMAID_BLOCK);
    // The three lines, spelled out: both fences and the untouched body between them.
    expect(hits[0]?.text.split("\n")).toEqual(["```mermaid", "graph TD; A-->B;", "```"]);
  });
}

/** E4 -- S9: a file with no fence is MEASURED as zero blocks, and is not a failure. */
function noFenceCase(): void {
  it("E4: a file with no fence produces no blocks, no failure and no warning", async () => {
    const { world, identity } = await bootWorld("plain-note.md", PLAIN_DOCUMENT);

    const ingested = await ingest(world, identity);
    const { hits, payload } = await search(world);

    // Non-vacuity: the file really was ingested AND compiled, so the zero below is a measured zero
    // and not the answer of a route that never read the file.
    expect(ingested["compiled"]).toMatchObject({ compiled: 1, errors: [] });
    expect(hits).toEqual([]);
    expect((payload as { warnings: unknown }).warnings).toEqual([]);
    expect((payload as { discards: unknown }).discards).toEqual(NOTHING_DISCARDED);
  });
}

/** E5 -- S10: the retraction route takes the source's blocks out of what a search serves. */
function retractionCase(): void {
  it("E5: retracting the source through the DELETE route takes its blocks out of search", async () => {
    const { world, identity } = await bootWorld("retracted-note.md", documentHolding(MERMAID_BLOCK));
    await ingest(world, identity);
    // The DELETE route locates a source by its `stack_documents.storage_path`, the row the KG
    // dimension registers at ingest. This route composes the wiki dimension alone (see the switch
    // above), so the LOCATOR is established with the harness's own helper. The block rows this case
    // is about are the ingest's, never seeded.
    await seedDocumentRow(identity, "hash-blocks-end-to-end");
    // Non-vacuity: the block IS served before the retraction, so the empty answer afterwards is the
    // retraction's doing and not a corpus that never held a block.
    expect((await search(world)).hits).toHaveLength(1);

    const answer = await deleteSource(world, identity);
    expect(answer.status).toBe(202);
    await settle(world, String(answer.body["jobId"]));

    const after = await search(world);
    expect(after.hits).toEqual([]);
    // The rows are DELETED by the retraction, so the reader withheld nothing: an honest zero, not
    // a `source_retracted` count standing in for rows that are still there.
    expect(bucketOf(after.payload, "block_chunks")).toEqual(NOTHING_DISCARDED.block_chunks);
  });
}

// One Stack per case, installed in `process.env` and restored afterwards, so no case can read
// another's rows and every block hit came from the file its own case wrote.
useStackEnv("blocks-end-to-end");

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupRetractionHosts();
});

describe("a fenced block survives the whole route: ingest, compile, search_pages (S6-S12)", () => {
  diagramFenceCase();
  codeFenceCase();
  fenceBytesCase();
  noFenceCase();
  retractionCase();
});
