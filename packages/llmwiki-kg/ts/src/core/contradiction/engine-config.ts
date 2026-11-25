/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/engine-config.ts
 * @description The engine's own switch and its pair ceiling, parsed in the house style
 * of `core/jev/config.ts` (S10).
 *
 * ## The flag gates CODE REACHABILITY, and it is NOT the billing guard
 *
 * `LLMWIKI_CONTRADICTION_ENGINE` decides whether the engine's evaluation step runs at
 * all. It is a reachability switch, nothing more: it does not authorise spending, and
 * it cannot prevent it, because this module never touches a credential and never
 * builds a client.
 *
 * The billing guard is elsewhere and it is a different mechanism:
 * `createJevHttpClientFromEnv` (`core/jev/client.ts:228`) throws `JevConfigError`
 * before any transport exists when `TYPESAFE_API_KEY` is missing or blank — the throw
 * is at `client.ts:239-244`, and `JevConfigError` comes from
 * `core/jev/config.ts:78`. So an unconfigured deployment cannot bill on the
 * env-construction path, whether or not this flag is on. This module never reads
 * `TYPESAFE_API_KEY` and never imports the client factory; the engine accepts an
 * injected `JevDecisionClient` and is inert until a caller supplies one (S8).
 *
 * ## Why a bad pair ceiling falls back instead of throwing
 *
 * `core/jev/config.ts` makes a bad threshold fatal, and it is right to: a threshold
 * moves an entire corpus's behaviour silently. The pair ceiling is a BOUND, not a
 * correctness setting — the worst a malformed value can do is leave the engine at the
 * house default — so the house rule for a hint like this is to fall back to the
 * default and keep the trim semantics (`readString` at `config.ts:146`,
 * `readPositiveInt` at `config.ts:68`, `parseJevConfig` at `config.ts:240`).
 *
 * ## Off by default is the whole point
 *
 * `enabled` defaults to `false`, so a deployment that configures nothing behaves
 * exactly as it does today (S10). Only the literal `"1"`, after trimming, turns the
 * engine on: `"true"`, `"yes"`, `"0"` and a blank value do not, because a truthiness
 * test would enable an engine nobody asked for.
 */

import { DEFAULT_MAX_CANDIDATE_PAIRS } from "./candidates.js";

/**
 * The house default pair ceiling.
 *
 * Re-exported from the module that ENFORCES the bound (`candidates.ts`) rather than
 * restated here: two literals named the same thing drift, and the number that bounds
 * the classifier's work has exactly one home.
 */
export { DEFAULT_MAX_CANDIDATE_PAIRS };

/** Everything the engine reads from configuration. */
export interface ContradictionEngineConfig {
  /** Whether the evaluation step runs at all. Reachability only, never a billing guard. */
  readonly enabled: boolean;
  /** The ceiling on candidates handed to the classifier per change set. */
  readonly maxPairs: number;
}

/** The value of `LLMWIKI_CONTRADICTION_ENGINE` that enables the engine. */
const ENABLED_VALUE = "1";

/** An environment-shaped object; only string values are read. */
type EngineEnv = Readonly<Record<string, string | undefined>>;

/**
 * Reads a string setting, treating blank as absent.
 *
 * @param env - The environment to read.
 * @param name - The variable name.
 * @returns The trimmed value, or `undefined` when absent or blank.
 */
function readString(env: EngineEnv, name: string): string | undefined {
  const raw = env[name]?.trim();
  return raw === undefined || raw === "" ? undefined : raw;
}

/**
 * Reads the pair ceiling, falling back to the house default on any unusable value.
 *
 * @param env - The environment to read.
 * @returns The configured positive integer, or {@link DEFAULT_MAX_CANDIDATE_PAIRS}.
 */
function readPositiveInt(env: EngineEnv): number {
  const raw = readString(env, "LLMWIKI_CONTRADICTION_MAX_PAIRS");
  if (raw === undefined) return DEFAULT_MAX_CANDIDATE_PAIRS;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_MAX_CANDIDATE_PAIRS;
}

/**
 * Parses the contradiction engine's configuration (S10).
 *
 * @param env - The environment to read; defaults to `process.env`.
 * @returns A frozen configuration, disabled unless explicitly enabled.
 */
export function parseContradictionEngineConfig(
  env: EngineEnv = process.env,
): ContradictionEngineConfig {
  return Object.freeze({
    enabled: readString(env, "LLMWIKI_CONTRADICTION_ENGINE") === ENABLED_VALUE,
    maxPairs: readPositiveInt(env),
  });
}
