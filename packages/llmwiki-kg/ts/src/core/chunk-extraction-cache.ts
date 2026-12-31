/**
 * @file packages/llmwiki-kg/ts/src/core/chunk-extraction-cache.ts
 * @description The L2 chunk extraction cache port, its tenant-scoped store and the read-only
 * preflight the routes use to plan extraction counts: one row per RAW provider answer keyed by
 * `(stack_id, content_hash, model_version, prompt_version, ontology_version)`.
 *
 * ## What is stored, and what is never stored
 *
 * `raw` holds the provider's `argumentsJson` payload as the jsonb OBJECT it parses to -- never a
 * parsed `ExtractionResult`, so a replay runs the SAME parse and admission branch as a fresh
 * answer and re-folds with the CURRENT `chunkIndex` (`graph-extraction.ts`). A payload is only
 * stored when it is a plain object carrying a `triplets` or `entities` array; a provider failure
 * or a shape-mangled answer is never written, and a row that fails this validation on read is
 * treated as a cache miss (re-extract and upsert over it).
 *
 * ## Best-effort by construction
 *
 * The cache is an optimization, never a source of truth: the routes wrap each read/write in its
 * own short transaction, and the extraction stage catches store errors so a cache fault can never
 * fail a compile. Writes only touch `chunk_extractions` -- the cache never writes graph rows or
 * `graph_events`.
 *
 * ## Residual sensitivity
 *
 * The key covers the effective content hash and the three version identities. The extraction
 * generation knobs (max tokens, temperature, reasoning effort and the resolved OpenRouter provider
 * block) are covered through `prompt_version`, which hashes their resolved values. The prompt no
 * longer carries `chunk_index`; its framing (`stack_name` plus the chunk body) is hashed through
 * `prompt_version`, and re-folded cached answers are attributed to the current `chunkIndex`.
 */
import { sql } from "drizzle-orm";

import type { Database } from "../db.js";
import { effectiveContentHash } from "./extraction-versions.js";
import { bindCallerStack } from "./stack_resolver.js";

/** The three version columns one cache key carries. */
export interface ChunkExtractionVersions {
  readonly modelVersion: string;
  readonly promptVersion: string;
  readonly ontologyVersion: string;
}

/** One chunk cache key: tenant, effective chunk hash and the version tuple. */
export interface ChunkExtractionCacheKey extends ChunkExtractionVersions {
  readonly stackId: string;
  readonly contentHash: string;
}

/** The callbacks the provider stage uses; injected so no database handle reaches extraction. */
export interface ChunkExtractionCachePort {
  read(key: ChunkExtractionCacheKey): Promise<unknown>;
  write(key: ChunkExtractionCacheKey, raw: Record<string, unknown>): Promise<void>;
}

/** What the routes inject into `extractGraphFromChunks` to opt into the L2 cache. */
export interface ChunkExtractionCacheSettings {
  readonly port: ChunkExtractionCachePort;
  readonly versions: ChunkExtractionVersions;
}

/** How many chunks one document reused from L2 versus extracted from the provider. */
export interface ChunkExtractionRunReport {
  readonly extractedChunks: number;
  readonly reusedChunks: number;
}

/** The chunk fields a cache key and preflight need. */
export interface ChunkExtractionCandidate {
  readonly content: string;
  readonly contentHash?: string | undefined;
}

/** A transaction runner with the same shape the routes inject. */
type CacheTransactionRunner = <T>(work: (tx: Database) => Promise<T>) => Promise<T>;

/**
 * The cache key of one chunk: the tenant, the effective content hash and the three versions.
 *
 * @param chunk - The chunk, with its Stack and optional stored content hash.
 * @param versions - The document compile's version tuple.
 * @returns The key the row is read and written on.
 */
export function chunkCacheKey(
  chunk: { readonly stackId: string; readonly content: string; readonly contentHash?: string | undefined },
  versions: ChunkExtractionVersions,
): ChunkExtractionCacheKey {
  return {
    stackId: chunk.stackId,
    contentHash: effectiveContentHash(chunk.contentHash, chunk.content),
    modelVersion: versions.modelVersion,
    promptVersion: versions.promptVersion,
    ontologyVersion: versions.ontologyVersion,
  };
}

/**
 * Whether a raw payload is a plain object carrying a usable envelope array.
 *
 * @param value - The candidate raw answer.
 * @returns True when it is an object with a `triplets` or `entities` array.
 */
export function isUsableChunkExtractionRaw(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Array.isArray(record["triplets"]) || Array.isArray(record["entities"]);
}

/**
 * Reads one cached raw answer, treating a missing or malformed row as a miss.
 *
 * @param tx - The short transaction carrying the read; the tenant is bound here.
 * @param key - The chunk cache key.
 * @returns The usable raw payload, or `undefined` for a miss.
 */
async function readChunkExtractionRow(
  tx: Database,
  key: ChunkExtractionCacheKey,
): Promise<unknown> {
  await bindCallerStack(tx, key.stackId, null);
  const rows = await tx.execute<{ raw: unknown }>(sql`
    select raw from chunk_extractions
    where stack_id = ${key.stackId}
      and content_hash = ${key.contentHash}
      and model_version = ${key.modelVersion}
      and prompt_version = ${key.promptVersion}
      and ontology_version = ${key.ontologyVersion}
    limit 1
  `);
  const raw = rows[0]?.raw;
  return isUsableChunkExtractionRaw(raw) ? raw : undefined;
}

/**
 * Upserts one validated raw answer, never storing a malformed value.
 *
 * @param tx - The short transaction carrying the write; the tenant is bound here.
 * @param key - The chunk cache key.
 * @param raw - The raw payload to store.
 */
async function writeChunkExtractionRow(
  tx: Database,
  key: ChunkExtractionCacheKey,
  raw: unknown,
): Promise<void> {
  if (!isUsableChunkExtractionRaw(raw)) return;
  await bindCallerStack(tx, key.stackId, null);
  await tx.execute(sql`
    insert into chunk_extractions
      (stack_id, content_hash, model_version, prompt_version, ontology_version, raw)
    values (${key.stackId}, ${key.contentHash}, ${key.modelVersion}, ${key.promptVersion},
      ${key.ontologyVersion}, ${JSON.stringify(raw)}::jsonb)
    on conflict (stack_id, content_hash, model_version, prompt_version, ontology_version)
    do update set raw = excluded.raw, cached_at = now()
  `);
}

/**
 * Builds the cache port the route injects: each read or write is its own short transaction.
 *
 * @param run - How this deployment opens a short transaction.
 * @returns The port the extraction stage calls.
 */
export function createChunkExtractionCachePort(
  run: CacheTransactionRunner,
): ChunkExtractionCachePort {
  return {
    read: (key) => run((tx) => readChunkExtractionRow(tx, key)),
    write: (key, raw) => run((tx) => writeChunkExtractionRow(tx, key, raw)),
  };
}

/** The input one read-only preflight needs: Stack, chunks, versions and a raw reader. */
export interface ChunkCachePreflightInput {
  readonly stackId: string;
  readonly chunks: readonly ChunkExtractionCandidate[];
  readonly versions: ChunkExtractionVersions;
  readonly read: (key: ChunkExtractionCacheKey) => Promise<unknown>;
}

/**
 * Counts how many chunks would be reused versus extracted, reading and never writing.
 *
 * @param input - The Stack, stored chunks, versions and raw cache reader.
 * @returns The reuse/extraction split the plan and spend brake consume.
 */
export async function preflightChunkExtractions(
  input: ChunkCachePreflightInput,
): Promise<ChunkExtractionRunReport> {
  let reusedChunks = 0;
  for (const chunk of input.chunks) {
    const key = chunkCacheKey({ ...chunk, stackId: input.stackId }, input.versions);
    let raw: unknown;
    try {
      raw = await input.read(key);
    } catch {
      raw = undefined;
    }
    if (isUsableChunkExtractionRaw(raw)) reusedChunks += 1;
  }
  return { reusedChunks, extractedChunks: input.chunks.length - reusedChunks };
}

/**
 * The read-only preflight on an existing transaction, writing nothing.
 *
 * @param tx - The read transaction; the tenant is bound per row read.
 * @param input - The Stack, stored chunks and versions.
 * @returns The reuse/extraction split.
 */
export async function preflightChunkExtractionsOnTransaction(
  tx: Database,
  input: Omit<ChunkCachePreflightInput, "read">,
): Promise<ChunkExtractionRunReport> {
  return await preflightChunkExtractions({
    ...input,
    read: (key) => readChunkExtractionRow(tx, key),
  });
}
