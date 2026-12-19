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
 * `readPositiveInt` at `config.ts:182`, `parseJevConfig` at `config.ts:240`).
 *
 * ## One ceiling, and EACH pass is bounded by it
 *
 * `LLMWIKI_CONTRADICTION_MAX_PAIRS` is named for PAIRS, not for edge pairs, so both passes
 * read the same number: the edge pass (`evaluate.ts`, forwarded to `selectCandidatePairs`)
 * and the node pass (`runNodePass`, forwarded to `selectNodeCandidates`) each select at most
 * this many candidates. It is therefore EACH pass's ceiling and not the run's total — the
 * bill one run can cause is the SUM across the two passes, so a configured `1` still permits
 * two billed `decide()` calls on a change that has an edge pair AND a node pair, and the
 * default of 200 per pass permits up to 400. One knob, one meaning; the meaning is per pass.
 *
 * ## Off by default is the whole point
 *
 * `enabled` defaults to `false`, so a deployment that configures nothing behaves
 * exactly as it does today (S10). Only the literal `"1"`, after trimming, turns the
 * engine on: `"true"`, `"yes"`, `"0"` and a blank value do not, because a truthiness
 * test would enable an engine nobody asked for.
 *
 * ## The two cardinality declarations are the settings that decide what is detectable (S14, S15)
 *
 * One predicate's cardinality is a caller-supplied DOMAIN judgement, read here so one
 * deployment can state it in its own environment instead of in code. Both lists are
 * parsed the same way and neither is a heuristic: this module derives nothing from them,
 * and the semantic guards take each verbatim.
 *
 * - `LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES` → `exclusivePredicates`: the predicates the
 *   caller declares single-valued. The guards open a distinct-object collision under it
 *   (`core/semantic/guards.ts:449-456`), which is what makes a contradiction detectable at
 *   all.
 * - `LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES` → `multiValuedPredicates`: the predicates
 *   the caller declares multi-valued. The guards decide a distinct-object collision
 *   `compatible` under it, and the engine skips such a pair before asking the classifier,
 *   because a structural non-contradiction cannot be improved by a billed request
 *   (`core/contradiction/evaluate.ts`).
 *
 * **Both default to the empty list**, which leaves every predicate with UNKNOWN cardinality:
 * a distinct-object collision still reaches the model, so an undeclared predicate keeps the
 * behaviour U1's C2 detection depends on (`odd/tasks/predicate-cardinality.md`, D2).
 *
 * **Precedence: a declaration on the exclusive list wins over the multi-valued list.** One
 * predicate named in both is single-valued, which is the precedence the semantic guards and
 * the rendered `predicateCardinality` already share (`core/semantic/guards.ts` rule 4,
 * `core/semantic/questions.ts` `predicateCardinalityOf`).
 *
 * Duplicates are collapsed and each result is frozen, because the lists are handed to a
 * pure guard evaluator: a mutable list shared with a caller is a decision that can
 * change between two evaluations of the same pair.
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
  /**
   * The ceiling on candidates handed to the classifier per change set (S16).
   *
   * One ceiling for BOTH pair sources: the edge pass and the node pass each select at most this
   * many candidates, so a configured `1` costs at most one edge pair plus one node pair rather
   * than one edge pair plus a full default node allowance.
   */
  readonly maxPairs: number;
  /**
   * The predicates the caller declares single-valued, passed verbatim to the semantic
   * guards (S14).
   *
   * The guards OUTRANK the model, so an empty declaration makes every retrieved pair
   * `compatible` however the model voted; declaring a predicate is what makes a
   * contradiction detectable at all. Empty is the shipped default and the reason the
   * engine can honestly report zero contradictions: calling a non-single-valued
   * relation a contradiction is a domain judgement, not a code decision.
   */
  readonly exclusivePredicates: readonly string[];
  /**
   * The predicates the caller declares multi-valued, read from
   * `LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES` (S15).
   *
   * A distinct-object collision under one of these predicates is a structural
   * non-contradiction: the guards decide it `compatible` and the engine skips it before any
   * request, because the guards would override the answer anyway. Empty is the shipped
   * default, which leaves every predicate UNKNOWN and keeps the model judging collisions.
   * A predicate named on BOTH lists is single-valued: {@link exclusivePredicates} wins.
   */
  readonly multiValuedPredicates: readonly string[];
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
 * Reads a comma-separated list, trimmed, without blanks and without duplicates.
 *
 * @param env - The environment to read.
 * @returns The declared entries, frozen; empty when absent or blank.
 */
function readStringList(env: EngineEnv, name: string): readonly string[] {
  const raw = readString(env, name);
  if (raw === undefined) return Object.freeze([]);
  const entries = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  return Object.freeze([...new Set(entries)]);
}

/**
 * Parses the contradiction engine's configuration (S10, S14).
 *
 * @param env - The environment to read; defaults to `process.env`.
 * @returns A frozen configuration, disabled unless explicitly enabled, declaring no
 * exclusive and no multi-valued predicate unless the caller declares one.
 */
export function parseContradictionEngineConfig(
  env: EngineEnv = process.env,
): ContradictionEngineConfig {
  return Object.freeze({
    enabled: readString(env, "LLMWIKI_CONTRADICTION_ENGINE") === ENABLED_VALUE,
    maxPairs: readPositiveInt(env),
    exclusivePredicates: readStringList(env, "LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES"),
    multiValuedPredicates: readStringList(env, "LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES"),
  });
}
