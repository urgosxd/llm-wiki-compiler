/**
 * @file packages/llmwiki-kg/ts/src/core/extraction-knobs-cache.test.ts
 * @description Generation knobs in the extraction version identities and the L2 chunk cache key:
 * every extraction-affecting deployment knob (max tokens, temperature, reasoning effort and each
 * of the four OpenRouter routing variables on an OpenRouter endpoint) moves `prompt_version` and
 * turns a warm cache entry into a miss, observed through the pure resolver plus an in-memory cache
 * port and the deterministic provider-call counter (no timing). Values that resolve to the same
 * request — unset vs explicit 4096, blank reasoning effort, equivalent spellings, OpenRouter
 * variables on another or lookalike host — keep the same identity and the same hit.
 */
import "./extraction-provider-env.js";

import { describe, expect, it } from "vitest";

import { parseConfig } from "../config.js";
import { chunkOutputWithCache } from "./chunk-extraction-cache-replay.js";
import {
  preflightChunkExtractions,
  type ChunkExtractionCacheKey,
  type ChunkExtractionCachePort,
  type ChunkExtractionVersions,
} from "./chunk-extraction-cache.js";
import { chunk, toolCalls } from "./extraction-harness.js";
import { documentCompileVersions, extractionPromptVersion } from "./extraction-versions.js";
import {
  DEFAULT_MAX_TRIPLETS_PER_CHUNK,
  EXTRACTION_PROMPT,
  OPEN_EXTRACTION_PROMPT,
  PROMPT_CHUNK_METADATA_TEMPLATE,
} from "./graph-prompt.js";
import { EXTRACTION_TEMPERATURE } from "./llm/constants.js";
import { extractionModelIdentity } from "./llm/endpoints.js";
import { resolveExtractionGeneration } from "./llm/extraction-generation.js";
import { validateOntology } from "./ontology.js";

const OPENROUTER_ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
const GATEWAY_ENDPOINT = "https://gateway.invalid/v1/chat/completions";
const BASE_ENV: NodeJS.ProcessEnv = {
  EXTRACTION_PROVIDER: "gateway",
  GATEWAY_URL: "https://gateway.invalid/v1",
  GATEWAY_API_KEY: "test-key",
};
/** One environment per OpenRouter routing knob, each moving the resolved provider block. */
const OPENROUTER_KNOB_ENVS: readonly NodeJS.ProcessEnv[] = [
  { LLMWIKI_OPENROUTER_ONLY: "deepinfra" },
  { LLMWIKI_OPENROUTER_PROVIDER_ORDER: "deepinfra,cohere" },
  { LLMWIKI_OPENROUTER_ALLOW_FALLBACKS: "false" },
  { LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS: "true" },
];

/** The generation ingredient a parsed environment resolves to, through the pure resolver. */
function generationFor(
  env: NodeJS.ProcessEnv = {},
  endpoint = OPENROUTER_ENDPOINT,
  temperature = EXTRACTION_TEMPERATURE,
) {
  return resolveExtractionGeneration(parseConfig({ ...BASE_ENV, ...env }), endpoint, temperature);
}

const ONTOLOGY = validateOntology({ entityTypes: ["DOCUMENTO"], relationshipTypes: ["CITA"] });
const CHUNK = chunk(0, "El informe cita la politica de retencion.");

/** The ledger/cache version tuple a parsed environment resolves to. */
function versionsFor(
  env: NodeJS.ProcessEnv = {},
  endpoint = OPENROUTER_ENDPOINT,
  temperature = EXTRACTION_TEMPERATURE,
): ChunkExtractionVersions {
  return documentCompileVersions({
    model: extractionModelIdentity(),
    contract: "strict",
    strictSchema: false,
    maxTripletsPerChunk: DEFAULT_MAX_TRIPLETS_PER_CHUNK,
    stackName: "demo",
    ontology: ONTOLOGY,
    generation: generationFor(env, endpoint, temperature),
  });
}

/** In-memory cache port keyed by the full cache key, exposing how many keys were written. */
function memoryPort(): ChunkExtractionCachePort & { readonly keys: () => readonly string[] } {
  const rows = new Map<string, Record<string, unknown>>();
  const id = (key: ChunkExtractionCacheKey) => JSON.stringify(key);
  return {
    keys: () => [...rows.keys()],
    read: async (key) => rows.get(id(key)),
    write: async (key, raw) => { rows.set(id(key), raw); },
  };
}

/** Extracts one fixture chunk through the L2 cache and reports whether it was reused. */
async function extractWith(port: ChunkExtractionCachePort, versions: ChunkExtractionVersions) {
  const { reused } = await chunkOutputWithCache(CHUNK, "demo", undefined, {
    contract: "strict",
    chunkCache: { port, versions },
  });
  return { reused };
}

/** Asserts versions A warm the cache, B miss it, and B triggers a second provider call. */
async function expectInvalidation(a: ChunkExtractionVersions, b: ChunkExtractionVersions) {
  const port = memoryPort();
  expect((await extractWith(port, a)).reused).toBe(false);
  expect(toolCalls()).toBe(1);
  expect((await extractWith(port, a)).reused).toBe(true);
  expect(toolCalls()).toBe(1);
  const warm = await preflightChunkExtractions({
    stackId: CHUNK.stackId, chunks: [CHUNK], versions: a, read: (key) => port.read(key),
  });
  expect(warm).toEqual({ reusedChunks: 1, extractedChunks: 0 });
  const cold = await preflightChunkExtractions({
    stackId: CHUNK.stackId, chunks: [CHUNK], versions: b, read: (key) => port.read(key),
  });
  expect(cold).toEqual({ reusedChunks: 0, extractedChunks: 1 });
  expect((await extractWith(port, b)).reused).toBe(false);
  expect(toolCalls()).toBe(2);
  expect(port.keys()).toHaveLength(2);
}

/** Asserts every variant moves only promptVersion, leaving model and ontology versions alone. */
function expectPromptOnlyMoves(
  base: ChunkExtractionVersions,
  variants: readonly ChunkExtractionVersions[],
) {
  for (const variant of variants) {
    expect(variant.promptVersion).not.toBe(base.promptVersion);
    expect(variant.modelVersion).toBe(base.modelVersion);
    expect(variant.ontologyVersion).toBe(base.ontologyVersion);
  }
}

describe("the resolved extraction budget and effort", () => {
  it("hashes the effective max tokens: unset, blank and explicit 4096 are one identity", () => {
    const base = generationFor();
    expect(base.maxTokens).toBe(4096);
    const same = [{}, { LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "" }, { LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "4096" },
      { LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "0" }, { LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "abc" }];
    for (const env of same) expect(generationFor(env)).toEqual(base);
    expect(generationFor({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "2048" })).not.toEqual(base);
  });

  it("carries reasoning effort as null when unset and the normalized value when set", () => {
    const base = generationFor();
    expect(base.reasoningEffort).toBeNull();
    expect(generationFor({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "" }).reasoningEffort).toBeNull();
    expect(generationFor({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: " Low " }).reasoningEffort).toBe("low");
    expect(generationFor({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "low" })).not.toEqual(
      generationFor({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "high" }),
    );
  });

  it("carries the endpoint temperature input verbatim", () => {
    expect(generationFor({}, OPENROUTER_ENDPOINT, 0.1).temperature).toBe(0.1);
    expect(generationFor({}, OPENROUTER_ENDPOINT, 0.1)).not.toEqual(
      generationFor({}, OPENROUTER_ENDPOINT, 0.2),
    );
  });
});

describe("the resolved OpenRouter provider block", () => {
  it("builds the OpenRouter provider block only on an openrouter.ai endpoint", () => {
    const env = {
      LLMWIKI_OPENROUTER_PROVIDER_ORDER: "deepinfra,cohere",
      LLMWIKI_OPENROUTER_ALLOW_FALLBACKS: "false",
      LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS: "true",
    };
    expect(generationFor(env, OPENROUTER_ENDPOINT).openRouterProvider).toEqual({
      order: ["deepinfra", "cohere"],
      allow_fallbacks: false,
      require_parameters: true,
    });
    expect(generationFor(env, GATEWAY_ENDPOINT).openRouterProvider).toBeNull();
  });

  it("keeps the identity invariant to LLMWIKI_OPENROUTER_* on a non-OpenRouter host", () => {
    const base = generationFor({}, GATEWAY_ENDPOINT);
    for (const env of OPENROUTER_KNOB_ENVS) {
      expect(generationFor(env, GATEWAY_ENDPOINT)).toEqual(base);
    }
  });
});

const PROMPT_BASE = {
  strictTemplate: EXTRACTION_PROMPT,
  openTemplate: OPEN_EXTRACTION_PROMPT,
  chunkMetadataTemplate: PROMPT_CHUNK_METADATA_TEMPLATE,
  contract: "strict" as const,
  strictSchema: false,
  maxTripletsPerChunk: DEFAULT_MAX_TRIPLETS_PER_CHUNK,
  stackName: "demo",
  generation: generationFor(),
};

/** The prompt version a parsed environment resolves to. */
function promptVersionFor(
  env: NodeJS.ProcessEnv = {},
  endpoint = OPENROUTER_ENDPOINT,
  temperature = EXTRACTION_TEMPERATURE,
): string {
  return extractionPromptVersion({
    ...PROMPT_BASE,
    generation: generationFor(env, endpoint, temperature),
  });
}

describe("the prompt version includes the generation ingredient", () => {
  it("uses the prompt-v2 prefix and changes with max tokens", () => {
    expect(promptVersionFor()).toMatch(/^prompt-v2:[0-9a-f]{12}$/);
    expect(promptVersionFor({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "4096" })).toBe(promptVersionFor());
    expect(promptVersionFor({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "2048" })).not.toBe(promptVersionFor());
  });

  it("changes with temperature and with reasoning effort", () => {
    expect(promptVersionFor({}, OPENROUTER_ENDPOINT, 0.2)).not.toBe(promptVersionFor());
    expect(promptVersionFor({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "low" })).not.toBe(promptVersionFor());
    expect(promptVersionFor({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "low" })).not.toBe(
      promptVersionFor({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "high" }),
    );
  });

  it("changes with each LLMWIKI_OPENROUTER_* variable on an OpenRouter endpoint", () => {
    const base = promptVersionFor();
    for (const env of OPENROUTER_KNOB_ENVS) expect(promptVersionFor(env)).not.toBe(base);
  });

  it("stays invariant to LLMWIKI_OPENROUTER_* on a non-OpenRouter endpoint", () => {
    const base = promptVersionFor({}, GATEWAY_ENDPOINT);
    const env = {
      LLMWIKI_OPENROUTER_PROVIDER_ORDER: "deepinfra,cohere",
      LLMWIKI_OPENROUTER_ALLOW_FALLBACKS: "false",
      LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS: "true",
    };
    expect(promptVersionFor(env, GATEWAY_ENDPOINT)).toBe(base);
  });
});

describe("the document compile versions bundle includes the generation ingredient", () => {
  it("moves documentCompileVersions promptVersion for every knob, leaving model and ontology", () => {
    const base = versionsFor();
    const variants = [
      versionsFor({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "2048" }),
      versionsFor({}, OPENROUTER_ENDPOINT, 0.2),
      versionsFor({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "low" }),
      ...OPENROUTER_KNOB_ENVS.map((env) => versionsFor(env)),
    ];
    expectPromptOnlyMoves(base, variants);
    expect(versionsFor({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "4096" }).promptVersion).toBe(
      base.promptVersion,
    );
  });
});

describe("the chunk cache misses when an extraction budget or effort knob changes", () => {
  it("misses when LLMWIKI_KG_EXTRACTION_MAX_TOKENS changes (2048 vs 4096)", async () => {
    await expectInvalidation(
      versionsFor({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "2048" }),
      versionsFor({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "4096" }),
    );
  });

  it("hits when unset max_tokens and explicit 4096 resolve to the same value", async () => {
    const port = memoryPort();
    const unset = versionsFor();
    const explicit = versionsFor({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "4096" });
    expect(explicit.promptVersion).toBe(unset.promptVersion);
    await extractWith(port, unset);
    expect((await extractWith(port, explicit)).reused).toBe(true);
    expect(toolCalls()).toBe(1);
  });

  it("misses when EXTRACTION_TEMPERATURE changes", async () => {
    await expectInvalidation(
      versionsFor({}, OPENROUTER_ENDPOINT, 0.1),
      versionsFor({}, OPENROUTER_ENDPOINT, 0.2),
    );
  });

  it("misses when LLMWIKI_KG_EXTRACTION_REASONING_EFFORT goes from unset to low", async () => {
    await expectInvalidation(
      versionsFor(),
      versionsFor({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "low" }),
    );
  });

  it("misses when LLMWIKI_KG_EXTRACTION_REASONING_EFFORT goes from low to high", async () => {
    await expectInvalidation(
      versionsFor({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "low" }),
      versionsFor({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "high" }),
    );
  });
});

describe("the chunk cache misses when an OpenRouter routing variable changes", () => {
  it("misses when LLMWIKI_OPENROUTER_ONLY changes on an OpenRouter endpoint", async () => {
    await expectInvalidation(versionsFor(), versionsFor({ LLMWIKI_OPENROUTER_ONLY: "deepinfra" }));
  });

  it("misses when LLMWIKI_OPENROUTER_PROVIDER_ORDER changes on an OpenRouter endpoint", async () => {
    await expectInvalidation(
      versionsFor(),
      versionsFor({ LLMWIKI_OPENROUTER_PROVIDER_ORDER: "deepinfra,cohere" }),
    );
  });

  it("misses when LLMWIKI_OPENROUTER_ALLOW_FALLBACKS changes on an OpenRouter endpoint", async () => {
    await expectInvalidation(
      versionsFor(),
      versionsFor({ LLMWIKI_OPENROUTER_ALLOW_FALLBACKS: "false" }),
    );
  });

  it("misses when LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS changes on an OpenRouter endpoint", async () => {
    await expectInvalidation(
      versionsFor(),
      versionsFor({ LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS: "true" }),
    );
  });
});

describe("the chunk cache stays invariant to OpenRouter variables off OpenRouter", () => {
  it("hits across LLMWIKI_OPENROUTER_* values on a non-OpenRouter endpoint", async () => {
    const port = memoryPort();
    const base = versionsFor({}, GATEWAY_ENDPOINT);
    const configured = versionsFor(
      {
        LLMWIKI_OPENROUTER_PROVIDER_ORDER: "deepinfra,cohere",
        LLMWIKI_OPENROUTER_ALLOW_FALLBACKS: "false",
        LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS: "true",
      },
      GATEWAY_ENDPOINT,
    );
    expect(configured.promptVersion).toBe(base.promptVersion);
    await extractWith(port, base);
    expect((await extractWith(port, configured)).reused).toBe(true);
    expect(toolCalls()).toBe(1);
  });
});

describe("the chunk cache distinguishes more extraction values", () => {
  it("misses when LLMWIKI_KG_EXTRACTION_REASONING_EFFORT goes from unset to none", async () => {
    await expectInvalidation(
      versionsFor(),
      versionsFor({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "none" }),
    );
  });

  it("misses between ONLY and PROVIDER_ORDER naming the same single provider", async () => {
    await expectInvalidation(
      versionsFor({ LLMWIKI_OPENROUTER_ONLY: "deepinfra" }),
      versionsFor({ LLMWIKI_OPENROUTER_PROVIDER_ORDER: "deepinfra" }),
    );
  });
});

describe("the chunk cache treats equivalent spellings as one identity", () => {
  it("hits across equivalent spellings that resolve to one generation identity", async () => {
    const port = memoryPort();
    const pairs: readonly (readonly [NodeJS.ProcessEnv, NodeJS.ProcessEnv])[] = [
      [
        { LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: " Low " },
        { LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "low" },
      ],
      [
        { LLMWIKI_OPENROUTER_ALLOW_FALLBACKS: "off" },
        { LLMWIKI_OPENROUTER_ALLOW_FALLBACKS: "false" },
      ],
      [
        { LLMWIKI_OPENROUTER_ONLY: " deepinfra , deepinfra ," },
        { LLMWIKI_OPENROUTER_ONLY: "deepinfra" },
      ],
    ];
    for (const [first, second] of pairs) {
      const a = versionsFor(first);
      const b = versionsFor(second);
      expect(b).toEqual(a);
      await extractWith(port, a);
      expect((await extractWith(port, b)).reused).toBe(true);
    }
    expect(toolCalls()).toBe(pairs.length);
  });
});

describe("the chunk cache treats lookalike OpenRouter hosts as non-OpenRouter", () => {
  it("treats subdomain and lookalike OpenRouter hosts as non-OpenRouter", () => {
    const env = {
      LLMWIKI_OPENROUTER_ONLY: "deepinfra",
      LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS: "true",
    };
    const gateway = promptVersionFor(env, GATEWAY_ENDPOINT);
    const endpoints = [
      "https://api.openrouter.ai/api/v1/chat/completions",
      "https://openrouter.ai.evil.invalid/api/v1/chat/completions",
    ];
    for (const endpoint of endpoints) {
      expect(generationFor(env, endpoint).openRouterProvider).toBeNull();
      expect(promptVersionFor(env, endpoint)).toBe(gateway);
    }
  });
});

describe("the generation identity boundary probes", () => {
  it("collapses invalid max-token spellings to 4096 and misses 4096 vs 4097", async () => {
    const spellings = ["", "0", "-1", "1.5", "abc", " 4096 "];
    const base = versionsFor();
    for (const spelling of spellings) {
      const env = { LLMWIKI_KG_EXTRACTION_MAX_TOKENS: spelling };
      expect(generationFor(env)).toEqual(generationFor());
      expect(versionsFor(env)).toEqual(base);
    }
    await expectInvalidation(
      versionsFor({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "4096" }),
      versionsFor({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "4097" }),
    );
  });

  it("keeps one promptVersion across endpoint URLs on the same scheme", () => {
    const otherUrl = "https://other-gateway.invalid/v1";
    const otherEndpoint = `${otherUrl}/chat/completions`;
    const moved = versionsFor({ GATEWAY_URL: otherUrl }, otherEndpoint);
    expect(moved).toEqual(versionsFor({}, GATEWAY_ENDPOINT));
    expect(promptVersionFor({ GATEWAY_URL: otherUrl }, otherEndpoint)).toBe(
      promptVersionFor({}, GATEWAY_ENDPOINT),
    );
    expect(promptVersionFor({}, "https://openrouter.ai/api/v2/chat/completions")).toBe(
      promptVersionFor(),
    );
  });

  it("moves the L1 promptVersion for every hashed knob, including reasoning none", () => {
    const base = versionsFor();
    const variants = [
      versionsFor({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "2048" }),
      versionsFor({}, OPENROUTER_ENDPOINT, 0.2),
      versionsFor({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "none" }),
      ...OPENROUTER_KNOB_ENVS.map((env) => versionsFor(env)),
    ];
    expectPromptOnlyMoves(base, variants);
  });
});
