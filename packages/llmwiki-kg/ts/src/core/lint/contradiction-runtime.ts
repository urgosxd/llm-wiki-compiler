/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-runtime.ts
 * @description The one place the contradiction LINT rule obtains a decision client: a positive
 * configuration check, and `undefined` when the deployment configured nothing (S4, S5).
 *
 * ## Why this is not a second `classificationRuntime`
 *
 * It is the same shape and it is deliberately not the same function: `routes/ingest/classify-stage.ts`
 * builds the runtime the CLASSIFIER walks, and this one builds the runtime the contradiction engine
 * walks, which has its own switch (`LLMWIKI_CONTRADICTION_ENGINE`) and its own pair ceiling. Merging
 * them would couple two switches that exist to be read separately — a deployment may want
 * classification on and the semantic engine off, which is the shipped default.
 *
 * ## Why "unconfigured" is decided POSITIVELY and before a client exists
 *
 * `createJevHttpClientFromEnv` THROWS `JevConfigError` when `TYPESAFE_API_KEY` is missing or blank
 * (`core/jev/client.ts:239-244`), so a caller that tried and caught would be reading its own
 * exception text to decide what the environment said. This module asks the two questions the
 * environment can answer — is the engine switched on, and is a credential present — and answers
 * `undefined` before any client, socket or timeout exists. The rule above it then answers `[]`, so
 * an unconfigured deployment pays nothing and reports nothing (S4).
 *
 * ## Why the engine switch is one of the two questions
 *
 * `parseContradictionEngineConfig` defaults `enabled` to `false`, and that default is the engine's
 * own contract: a deployment that configures nothing must behave exactly as it did before the
 * engine existed. Wiring the engine onto the ingest path does not change that — it makes the engine
 * REACHABLE, and the switch is what a deployment turns to make it RUN.
 */
import { createJevHttpClientFromEnv } from "../jev/client.js";
import type { JevFetch } from "../jev/client.js";
import { parseJevConfig } from "../jev/config.js";
import type { JevEnv } from "../jev/config.js";
import type { JevDecisionClient } from "../jev/types.js";
import { parseContradictionEngineConfig } from "../contradiction/engine-config.js";
import type { ContradictionEngineConfig } from "../contradiction/engine-config.js";

/** Everything the lint rule's engine run needs: the client, its model and the parsed switch. */
export interface ContradictionRuntime {
  /** The substitutable adapter: the real HTTP client in production, a double in tests. */
  readonly client: JevDecisionClient;
  /** The model id every request carries, read from the same configuration the client used. */
  readonly model: string;
  /** The engine's own switch and pair ceiling. */
  readonly config: ContradictionEngineConfig;
}

/**
 * Builds the contradiction engine's runtime, or reports that none is configured.
 *
 * @param env - The environment to read; defaults to `process.env`.
 * @param fetchImpl - Optional transport override, so a suite can prove no socket is opened.
 * @returns The runtime, or `undefined` when no credential is configured or the engine is off.
 * @throws {JevConfigError} When a configured value is unparseable or inconsistent — the same
 *   refusal the classifier's runtime raises, and never a silently different threshold.
 */
export function contradictionRuntime(
  env: JevEnv = process.env,
  fetchImpl?: JevFetch,
): ContradictionRuntime | undefined {
  const config = parseContradictionEngineConfig(env);
  const apiKey = env["TYPESAFE_API_KEY"]?.trim() ?? "";
  // Both doors are checked BEFORE the factory: it throws on a missing credential, and reading its
  // error text to decide what the environment said is the guessing this positive check replaces.
  if (!config.enabled || apiKey === "") return undefined;
  return {
    client: createJevHttpClientFromEnv(env, fetchImpl),
    model: parseJevConfig(env).model,
    config,
  };
}
