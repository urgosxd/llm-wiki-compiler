/**
 * @file packages/llmwiki-kg/ts/src/core/chunk-extraction-cache-replay.ts
 * @description The provider-answer stage of graph extraction: request one chunk's RAW tool-call
 * arguments, interpret them through the selected admission contract, and — when the route injected
 * an L2 cache port — replay a cached raw answer through the SAME parse/admission branch with the
 * CURRENT `chunkIndex`, or extract, validate and store the fresh raw payload.
 *
 * Keeping this stage beside `chunk-extraction-cache.ts` (rather than inside the fold) is what lets
 * `graph-extraction.ts` stay under the house line cap while the opt-in cache adds no behaviour to a
 * caller that passes no port: `mode:"all"` and the wiki `kg` dimension keep their exact old path.
 *
 * A cache row is only written for a plain-object answer carrying a `triplets` or `entities` array,
 * never for a provider failure or a shape-mangled envelope; a stored row that fails validation or
 * replay is treated as a miss (extract fresh and upsert over it), and any cache-port fault is
 * swallowed so a cache can never fail a compile.
 */
import {
  chunkCacheKey,
  isUsableChunkExtractionRaw,
  type ChunkExtractionCacheSettings,
} from "./chunk-extraction-cache.js";
import type { ExtractionOptions } from "./graph-extraction.js";
import {
  isShapeMangled,
  parseJsonLoosely,
  parseStandaloneEntities,
  parseTriplets,
  type StandaloneEntity,
  type Triplet,
} from "./graph-parse.js";
import {
  buildExtractionPrompt,
  buildOpenExtractionPrompt,
  buildOpenToolSchema,
  buildToolSchema,
  type ToolSchema,
} from "./graph-prompt.js";
import { callTool } from "./llm_clients.js";
import { withProviderRetry } from "./llm/retry.js";
import { countSchemaViolations } from "./llm/schema-validation.js";
import { strictSchemaEnabled } from "./llm/strict-policy.js";
import {
  admitStandaloneEntities,
  parseTripletsWithOntology,
  type Ontology,
  type RejectedTriplet,
  type RejectedTripletDetail,
} from "./ontology.js";
import {
  OpenAdmissionError,
  admitOpenTriplets,
  type CatalogMismatch,
  type OpenRejection,
} from "./open-admission.js";
import type { TripletTruncation } from "./graph-prompt.js";
import type { ChunkResult } from "./extraction-types.js";

/** What one open chunk contributed beyond the legacy triplets and entities. */
interface OpenChunkExtras {
  readonly outsideCatalog: readonly CatalogMismatch[];
  readonly rejections: readonly OpenRejection[];
  readonly truncation: TripletTruncation | undefined;
}

/** What one chunk contributed: admitted triplets, what was dropped, and nodes. */
export interface ChunkOutput {
  readonly triplets: readonly Triplet[];
  readonly rejected: readonly RejectedTriplet[];
  readonly standalone: readonly StandaloneEntity[];
  /** Rejected triplets paired with the rows they must produce (enforcing contracts only). */
  readonly rejectedDetails: readonly RejectedTripletDetail[];
  /** Type positions the payload put outside the schema's enums (diagnostic only). */
  readonly schemaViolations: number;
  /** Whether the provider answered with no usable envelope at all. */
  readonly shapeMangled: boolean;
  /** Why this chunk produced nothing, or `undefined` when it answered. */
  readonly failure?: unknown;
  /** What only an open run reports; absent on an enforcing run. */
  readonly open?: OpenChunkExtras;
}

/** An answer carrying either a result or the reason there is none. */
function emptyOutput(failure?: unknown): ChunkOutput {
  return {
    triplets: [],
    rejected: [],
    standalone: [],
    rejectedDetails: [],
    shapeMangled: false,
    schemaViolations: 0,
    ...(failure === undefined ? {} : { failure }),
  };
}

/** Counts schema violations attributable to the provider on a non-strict run. */
function advisoryViolations(
  argumentsJson: string,
  schema: ToolSchema,
  ontology: Ontology | undefined,
): number {
  if (ontology === undefined || strictSchemaEnabled()) {
    return 0;
  }
  return countSchemaViolations(argumentsJson, schema);
}

/** Reads standalone entities, enforcing the ontology when one is supplied. */
function standaloneFor(
  argumentsJson: string,
  ontology: Ontology | undefined,
): readonly StandaloneEntity[] {
  const parsed = parseStandaloneEntities(argumentsJson);
  return ontology === undefined ? parsed : admitStandaloneEntities(parsed, ontology);
}

/**
 * Asks the model for one chunk's RAW tool-call arguments, retrying a transient failure.
 *
 * Split from interpretation so a cached answer can be replayed through the SAME parse/admission
 * branch as a fresh one without a provider call.
 */
async function requestChunkArguments(
  chunk: ChunkResult,
  stackName: string,
  ontology: Ontology | undefined,
  options: ExtractionOptions,
): Promise<string> {
  // A negative guard, not a switch: only `open` leaves the enforcing path. `persist`
  // deliberately falls through here — it enforces the declaration like `strict` does,
  // and its refused rows travel on so both classes are stored with their reason.
  const open = options.contract === "open" && ontology !== undefined;
  const prompt = open
    ? buildOpenExtractionPrompt(chunk.content, chunk.chunkIndex, stackName, ontology, options)
    : buildExtractionPrompt(chunk.content, chunk.chunkIndex, stackName, ontology);
  const schema = open ? buildOpenToolSchema(ontology) : buildToolSchema(ontology);
  return await withProviderRetry(() => callTool(prompt, schema));
}

/** Interprets one chunk's answer under the ENFORCING contract (`strict` or `persist`). */
function interpretEnforcedChunk(
  argumentsJson: string,
  ontology: Ontology | undefined,
): ChunkOutput {
  const schema = buildToolSchema(ontology);
  const standalone = standaloneFor(argumentsJson, ontology);
  const shapeMangled = isShapeMangled(argumentsJson);
  const schemaViolations = advisoryViolations(argumentsJson, schema, ontology);
  if (ontology === undefined) {
    return {
      triplets: parseTriplets(argumentsJson),
      rejected: [],
      standalone,
      rejectedDetails: [],
      shapeMangled,
      schemaViolations,
    };
  }
  const parsed = parseTripletsWithOntology(argumentsJson, ontology);
  return {
    triplets: parsed.triplets,
    rejected: parsed.rejected,
    standalone,
    // The triplets travel on so their EDGE becomes a row too, and their endpoints'
    // classes travel with them.
    rejectedDetails: parsed.rejectedTriplets,
    shapeMangled,
    schemaViolations,
  };
}

/** Interprets one chunk's answer under the OPEN contract, with the same quirks as before. */
function interpretOpenChunk(
  argumentsJson: string,
  chunk: ChunkResult,
  ontology: Ontology,
  options: ExtractionOptions,
): ChunkOutput {
  try {
    const admitted = admitOpenTriplets(argumentsJson, ontology, {
      chunkIndex: chunk.chunkIndex,
      ...(options.maxTripletsPerChunk === undefined
        ? {}
        : { maxTripletsPerChunk: options.maxTripletsPerChunk }),
    });
    return {
      triplets: admitted.triplets,
      // The declaration turned nothing away: what it does not name is reported in
      // `open.outsideCatalog` as KEPT.
      rejected: [],
      // The rescued endpoints of the open contract were never in a rejected triplet:
      // the scan refused them for structure, and the declaration admitted the rest.
      standalone: [...admitted.entities, ...admitted.rescued],
      rejectedDetails: [],
      shapeMangled: isShapeMangled(argumentsJson),
      schemaViolations: 0,
      open: {
        outsideCatalog: admitted.outsideCatalog,
        rejections: admitted.rejected,
        truncation: admitted.truncation,
      },
    };
  } catch (error) {
    // `OpenAdmissionError` is rethrown rather than absorbed: it means this module and the
    // oracle-parity parser disagreed about an answer, which is a bug here and must not be
    // laundered into "the provider failed for this chunk".
    if (error instanceof OpenAdmissionError) throw error;
    return emptyOutput(error);
  }
}

/** Interprets one RAW answer through the branch the selected contract names. */
function interpretChunkAnswer(
  argumentsJson: string,
  chunk: ChunkResult,
  ontology: Ontology | undefined,
  options: ExtractionOptions,
): ChunkOutput {
  if (options.contract === "open" && ontology !== undefined) {
    return interpretOpenChunk(argumentsJson, chunk, ontology, options);
  }
  try {
    return interpretEnforcedChunk(argumentsJson, ontology);
  } catch (error) {
    // The retries are spent. Report WHY the chunk produced nothing; whether that
    // is fatal is decided by the caller, the only place that knows how many
    // chunks succeeded.
    return emptyOutput(error);
  }
}

/** One fresh chunk: provider call (retried), then the same interpretation path as a replay. */
async function freshChunkOutput(
  chunk: ChunkResult,
  stackName: string,
  ontology: Ontology | undefined,
  options: ExtractionOptions,
): Promise<{ readonly output: ChunkOutput; readonly rawText?: string }> {
  let argumentsJson: string;
  try {
    argumentsJson = await requestChunkArguments(chunk, stackName, ontology, options);
  } catch (error) {
    return { output: emptyOutput(error) };
  }
  return { output: interpretChunkAnswer(argumentsJson, chunk, ontology, options), rawText: argumentsJson };
}

/** Reads the cache port, treating any fault as a miss. */
async function readCachedRaw(
  cache: ChunkExtractionCacheSettings,
  key: ReturnType<typeof chunkCacheKey>,
): Promise<unknown> {
  try {
    return await cache.port.read(key);
  } catch {
    return undefined;
  }
}

/** Writes the cache port, treating any fault as a no-op: a cache never fails a compile. */
async function writeCachedRaw(
  cache: ChunkExtractionCacheSettings,
  key: ReturnType<typeof chunkCacheKey>,
  raw: Record<string, unknown>,
): Promise<void> {
  try {
    await cache.port.write(key, raw);
  } catch {
    // Best effort: the extraction already succeeded and the cache is an optimization.
  }
}

/** The jsonb payload a fresh raw answer parses to, when its shape is usable. */
function cacheableRawPayload(rawText: string | undefined): Record<string, unknown> | undefined {
  if (rawText === undefined) return undefined;
  const payload = parseJsonLoosely(rawText);
  return isUsableChunkExtractionRaw(payload) ? payload : undefined;
}

/** Replays one cached raw answer through the same branch and rejects an unusable replay. */
function replayCachedOutput(
  raw: unknown,
  chunk: ChunkResult,
  ontology: Ontology | undefined,
  options: ExtractionOptions,
): ChunkOutput | undefined {
  try {
    const output = interpretChunkAnswer(JSON.stringify(raw), chunk, ontology, options);
    return output.failure === undefined ? output : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One chunk's output, reusing a usable cache row (opt-in) or extracting and caching it.
 *
 * @param chunk - The chunk to interpret.
 * @param stackName - The Stack name for the prompt's metadata line.
 * @param ontology - The resolved ontology, or `undefined` when none was supplied.
 * @param options - The selected contract, budget and optional cache settings.
 * @returns The folded chunk output and whether it came from the cache.
 */
export async function chunkOutputWithCache(
  chunk: ChunkResult,
  stackName: string,
  ontology: Ontology | undefined,
  options: ExtractionOptions,
): Promise<{ readonly output: ChunkOutput; readonly reused: boolean }> {
  const cache = options.chunkCache;
  if (cache === undefined) {
    const fresh = await freshChunkOutput(chunk, stackName, ontology, options);
    return { output: fresh.output, reused: false };
  }
  const key = chunkCacheKey(chunk, cache.versions);
  const raw = await readCachedRaw(cache, key);
  if (isUsableChunkExtractionRaw(raw)) {
    const replayed = replayCachedOutput(raw, chunk, ontology, options);
    if (replayed !== undefined) return { output: replayed, reused: true };
  }
  const fresh = await freshChunkOutput(chunk, stackName, ontology, options);
  if (fresh.output.failure === undefined && !fresh.output.shapeMangled) {
    const payload = cacheableRawPayload(fresh.rawText);
    if (payload !== undefined) await writeCachedRaw(cache, key, payload);
  }
  return { output: fresh.output, reused: false };
}
