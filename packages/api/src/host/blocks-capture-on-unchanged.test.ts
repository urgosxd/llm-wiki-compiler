/**
 * @file packages/api/src/host/blocks-capture-on-unchanged.test.ts
 * @description S5 of `odd/tasks/block-extraction-empty.md`: a source ingested BEFORE capture
 * shipped is captured by a later ingest of the SAME bytes, on the unchanged path.
 *
 * ## The hole this pins
 *
 * `saveSourceDocument` returns `unchanged` for identical bytes BEFORE it reaches the capture
 * call, so a row whose `fenced_blocks_captured_at` is null -- "nobody ever looked" -- is never
 * measured by any later ingest: it owns zero block rows forever and `search_pages` answers
 * `blocks: []` with every discard bucket at zero. The marker is what separates that state from a
 * measured zero (`docs/fenced-blocks.md:372-376`), and nothing read it here.
 *
 * ## How the pre-capture row is built
 *
 * Through the real route, never by inventing a row: a real markdown file is ingested with
 * `compile: true`, and then ONLY that source's block artifacts are removed -- its chunks, its
 * block rows, and its capture marker -- leaving `content_hash` and `content` untouched. That is
 * the exact state of a document ingested before the capture phase existed.
 *
 * ## What is doubled
 *
 * The model transports only, with the pair the tree already installs for a real compile:
 * `stubCompileProvider` and `vi.spyOn(embeddingProvider, "getEmbeddingProvider")`. The route,
 * the ingest transaction, the capture, the compile's block-embedding pass and the MCP tool are
 * the shipped ones.
 */
// FIRST, and from the ONE module that owns this environment: the vendored config parses
// `process.env` at import time, so the values have to be in place before anything reads it.
import "../../../../test/dimensions/kg-runtime-provider-env.js";

import { writeFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import type { DatabaseHandle } from "@repo/foundation";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindStack } from "../../../wiki/src/utils/embeddings-tenant.js";
import * as embeddingProvider from "../../../wiki/src/utils/embedding-provider.js";
import type { BlockHit } from "../../../wiki/src/search/block-search.js";
import { searchPagesPayload } from "../../../../test/fixtures/mcp-test-env.js";
import { extractionAnswer, stubCompileProvider } from "../../../../test/fixtures/compile-provider.js";
import { NOTHING_DISCARDED } from "../../../../test/fixtures/search-discard-record.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import {
  cleanupRetractionHosts,
  startRetractionHost,
  withDatabase,
  type HostWorld,
} from "./retraction-harness.js";

vi.hoisted(() => {
  // The chat provider is named with a key that is NOT a credential: the route's compile and the
  // MCP tool both pass the credential door before they run, and `stubCompileProvider` replaces
  // the transport they would have reached. The dimension switch keeps its shipped default
  // (`wiki`), which is the route these cases describe.
  Object.assign(process.env, {
    LLMWIKI_PROVIDER: "anthropic",
    ANTHROPIC_API_KEY: "offline-key",
  });
  delete process.env.TYPESAFE_API_KEY;
});

/** The REAL `fetch`, taken before any double can replace the global; the host is addressed through it. */
const WIRE_FETCH = globalThis.fetch;

/** The fence the source states, and the exact bytes the served block must equal. */
const FENCE = "```mermaid\ngraph TD; A-->B;\n```";

/** The page the extraction double reports, so the compile has something to write. */
const CONCEPT = "Diagram Source";

/** The question the tool is asked; the embedder is fixed, so the row scores 1 whoever asks. */
const QUESTION = "graph TD; A-->B; mermaid diagram";

/** The vector width `wiki.fenced_block_chunks.vector` declares. */
const WIDTH = 768;

/** A 768-component vector whose cosine angle is decided by `seed`. */
function vector(seed: number): number[] {
  const values = new Array<number>(WIDTH).fill(0.5);
  values[0] = seed;
  return values;
}

/** Replace both model transports; no network, no key, no timing. */
function installProviders(): void {
  stubCompileProvider({
    extraction: () => extractionAnswer([CONCEPT]),
    body: () => "Body of the page.\n",
  });
  vi.spyOn(embeddingProvider, "getEmbeddingProvider").mockReturnValue({
    embed: async () => vector(0.95),
    embedBatch: async (texts: string[]) => texts.map(() => vector(0.95)),
  } as unknown as ReturnType<typeof embeddingProvider.getEmbeddingProvider>);
}

/** The one file every case writes, so a failure names it without a case-specific spelling. */
const SOURCE_FILE = "diagram-note.md";

/**
 * POST one compiled ingest request to a world's Stack and answer the route's parsed body.
 *
 * Throws with the response text when the route does not answer 200, because a refused ingest is
 * a broken world rather than an assertion this file is making.
 */
async function ingest(world: HostWorld, source: string): Promise<Record<string, unknown>> {
  const request = { method: "POST", headers: { "content-type": "application/json" } };
  const res = await WIRE_FETCH(`${world.origin}/api/ingest?stackId=${world.stackId}`, {
    ...request,
    body: JSON.stringify({ source, compile: true }),
  });
  if (res.status !== 200) throw new Error(`ingest answered ${res.status}: ${await res.text()}`);
  return (await res.json()) as Record<string, unknown>;
}

/** Boot a host over a scratch root holding ONE file, and ingest that file through the route. */
async function ingestedWorld(document: string): Promise<{ world: HostWorld; identity: string }> {
  installProviders();
  const world = await startRetractionHost("blocks-unchanged-", (root) =>
    writeFile(path.join(root, SOURCE_FILE), document, "utf8"),
  );
  const identity = path.join(world.root, SOURCE_FILE);
  await ingest(world, identity);
  return { world, identity };
}

/** Ask the MCP `search_pages` tool: a question and a named Stack, as an agent asks it. */
async function askTool(world: HostWorld): Promise<{ hits: BlockHit[]; payload: unknown }> {
  const payload = await searchPagesPayload(world.root, world.stackId, QUESTION);
  return { hits: (payload as { blocks?: BlockHit[] }).blocks ?? [], payload };
}

/** Run one unit of work against this Stack on a transaction the tenant is BOUND in. */
async function onStack<T>(stackId: string, run: (tx: DatabaseHandle) => Promise<T>): Promise<T> {
  return withDatabase((db) =>
    db.transaction(async (tx) => {
      await bindStack(tx, stackId);
      return await run(tx);
    }),
  );
}

/** What the block side of the store holds for one source. */
interface StoredBlockState {
  /** Capture marker as text, or null when nobody has looked. */
  readonly marker: string | null;
  /** Live `wiki.fenced_blocks` rows. */
  readonly blocks: number;
  /** `wiki.fenced_block_chunks` rows. */
  readonly chunks: number;
  /** The chunks whose `vector` is still NULL, which the ranking withholds. */
  readonly nullVectors: number;
}

/** Read one source's capture marker together with its block and chunk counts. */
async function storedBlockState(stackId: string, identity: string): Promise<StoredBlockState> {
  return onStack(stackId, async (tx) => {
    const marker = await tx.execute<{ at: string | null }>(sql`
      select fenced_blocks_captured_at::text as at from wiki.source_documents
      where stack_id = ${stackId} and source_identity = ${identity}
    `);
    const blocks = await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from wiki.fenced_blocks
      where stack_id = ${stackId} and source_identity = ${identity}
    `);
    const chunks = await tx.execute<{ n: number; nulls: number }>(sql`
      select count(*)::int as n, count(*) filter (where vector is null)::int as nulls
      from wiki.fenced_block_chunks
      where stack_id = ${stackId} and source_identity = ${identity}
    `);
    return {
      marker: marker[0]?.at ?? null,
      blocks: blocks[0]?.n ?? 0,
      chunks: chunks[0]?.n ?? 0,
      nullVectors: chunks[0]?.nulls ?? 0,
    };
  });
}

/**
 * Reduce one ingested source to the row every document ingested before capture shipped holds: no
 * chunks, no block rows, no capture marker -- and the same `content` and `content_hash`.
 */
async function stripBlockArtifacts(stackId: string, identity: string): Promise<void> {
  await onStack(stackId, async (tx) => {
    await tx.execute(sql`
      delete from wiki.fenced_block_chunks
      where stack_id = ${stackId} and source_identity = ${identity}
    `);
    await tx.execute(sql`
      delete from wiki.fenced_blocks
      where stack_id = ${stackId} and source_identity = ${identity}
    `);
    await tx.execute(sql`
      update wiki.source_documents set fenced_blocks_captured_at = null
      where stack_id = ${stackId} and source_identity = ${identity}
    `);
  });
}

useStackEnv("blocks-capture-on-unchanged");

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupRetractionHosts();
});

describe("an unchanged re-ingest captures a source that predates capture (S5)", () => {
  it("measures the pre-capture row on the same bytes and serves its block", async () => {
    const document = `a prose paragraph\n\n${FENCE}\n\nanother paragraph\n`;
    const { world, identity } = await ingestedWorld(document);
    // Non-vacuity: the FIRST ingest really captured the fence, so the stripped state below is a
    // removal of artifacts that existed rather than a corpus that never held a block.
    expect(await storedBlockState(world.stackId, identity)).toMatchObject({ blocks: 1, chunks: 1 });

    await stripBlockArtifacts(world.stackId, identity);
    // The reconstructed row: the marker is null, so nothing has ever measured this source.
    const preCapture = await storedBlockState(world.stackId, identity);
    expect(preCapture).toEqual({ marker: null, blocks: 0, chunks: 0, nullVectors: 0 });

    // The SAME bytes, through the SAME route: this is the short-circuit the defect lives in.
    const again = await ingest(world, identity);

    // The contract this fix must not break: the coordinator still reads a no-op.
    expect.soft(again["writeStatus"]).toBe("unchanged");

    // The block comes back as a diagram, from the source that stated it, with its fence intact.
    const { hits, payload } = await askTool(world);
    expect.soft(hits).toHaveLength(1);
    expect.soft(hits[0]).toMatchObject({
      sourceIdentity: identity,
      chunkIndex: 0,
      occurrence: 1,
      kind: "diagram",
      lang: "mermaid",
    });
    expect.soft(hits[0]?.text).toBe(FENCE);

    // Nothing was discarded, so the rows exist and were rankable rather than filtered out.
    expect.soft((payload as { discards: unknown }).discards).toEqual(NOTHING_DISCARDED);
    expect.soft((payload as { warnings: unknown }).warnings).toEqual([]);

    const after = await storedBlockState(world.stackId, identity);
    // The marker is stamped: the capture this test forced was measured, not guessed.
    expect.soft(after.marker).not.toBeNull();
    // Corroboration: one block, one chunk, and its vector was filled by the compile's pass.
    expect.soft(after).toMatchObject({ blocks: 1, chunks: 1, nullVectors: 0 });
  });
});
