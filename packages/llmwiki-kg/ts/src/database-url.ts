/**
 * @file packages/llmwiki-kg/ts/src/database-url.ts
 * @description The single resolution of the graph's connection string: one
 * precedence, shared by every surface that opens a pool.
 *
 * ## Why this module exists
 *
 * The connection string used to be resolved wherever it was needed. The read pool
 * took the vendored config's `DATABASE_URL`; the dimension writer preferred
 * `AKS_DATABASE_URL`; a measurement script read `AKS_DATABASE_URL` and nothing
 * else. Each answer looked defensible on its own, and together they let a write
 * land in a database no read ever consults — the one failure that reports success
 * on both ends, so nobody learns about it. A per-caller resolution cannot be
 * repaired by editing every caller the same way: the next caller is written by
 * someone who never learned the rule.
 *
 * ## Why this file imports nothing
 *
 * A leaf cannot take part in an import cycle, and it can be imported by anything —
 * the wiki dimension, the KG routes, a script — without dragging the zod config, a
 * pool builder or a provider SDK along with it. `config.ts` re-exports both names
 * below, so a caller that already depends on the package's `config` subpath needs
 * no new entry in the package's `exports` map.
 *
 * ## Why the direction is this one
 *
 * `DATABASE_URL` wins and `AKS_DATABASE_URL` is its fallback, because that is the
 * contract both docker entrypoints already publish:
 * `DATABASE_URL="${DATABASE_URL:-${AKS_DATABASE_URL:-}}"`. An operator who sets
 * both has therefore always been asking for `DATABASE_URL`, and every surface that
 * resolved the other way round was answering a different question than the one
 * their entrypoint promised. The direction is a published contract, not a
 * preference, so it is implemented once and never re-decided per caller.
 *
 * ## Why TWO entry points and ONE resolution
 *
 * {@link resolveDatabaseUrl} always answers a string, because a database connection
 * needs somewhere to go; {@link configuredDatabaseUrl} answers the different question
 * the callers that must not invent a destination are asking: did the operator NAME
 * one? The compilation lock is the case that made the difference dangerous. Locking
 * against a vendored default would, in the lock's own words, "succeed against the
 * default one" — a lock taken in a database nothing else touches, which excludes
 * nobody while the code around it believes it holds exclusivity.
 *
 * So the pair is deliberately not two resolutions: {@link resolveDatabaseUrl} is
 * `configuredDatabaseUrl(env) ?? DEFAULT_DATABASE_URL`, and nothing else. The
 * precedence, the trimming and the empty-means-absent rule live in ONE loop, so the
 * two questions cannot answer differently about which name wins.
 */

/**
 * The connection string dialled when neither variable names one.
 *
 * Named once because it IS one fact: the vendored schema default, the compiled-in
 * fallback the product has always had. Spelling the literal at each surface is
 * exactly how two surfaces end up one host apart.
 */
export const DEFAULT_DATABASE_URL = "postgresql://aks:aks@localhost:5432/aks";

/**
 * The variables that can name the graph's database, most- to least-preferred.
 *
 * ONE DATUM, because it is one fact: this ORDER is the precedence, and
 * {@link resolveDatabaseUrl} is nothing but an iteration over it. A second copy —
 * a caller's fallback, a fixture's blanking list, a test that spells the two names
 * to assert their order — is exactly the drift that let the writer and the reader
 * disagree in the first place. Anything that needs the names reads them here.
 *
 * The order is the entrypoints' published contract, not a preference:
 * `DATABASE_URL="${DATABASE_URL:-${AKS_DATABASE_URL:-}}"`. Adding a name here is a
 * deployment decision, and it becomes the resolver's behaviour everywhere at once.
 */
export const DATABASE_URL_ENV_VARS = ["DATABASE_URL", "AKS_DATABASE_URL"] as const;

/**
 * The value of `name` in `env`, or `undefined` when it names nothing.
 *
 * Absent, empty and whitespace-only are one answer here: a variable holding spaces
 * is not a connection string, and trimming at this point is what keeps
 * `DATABASE_URL=" "` from reaching the driver as a DSN and failing the pool lazily,
 * long after the configuration was read.
 *
 * @param env - Environment to read; never modified.
 * @param name - Variable name.
 * @returns The trimmed value, or `undefined` when the variable names nothing.
 */
function present(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

/**
 * The graph's connection string as the ENVIRONMENT named it, or `undefined`.
 *
 * The same loop as {@link resolveDatabaseUrl} and nothing else besides, because the
 * callers that must not default are asking the same precedence question: the
 * compilation lock (which must lock where the work writes, and whose own comment says
 * a default would "succeed against the default one") and
 * `isDatabaseConfigured` (which asks whether the operator answered, where the vendored
 * default is exactly the wrong answer). A caller that needs a destination calls
 * {@link resolveDatabaseUrl}; a caller that needs the operator's answer calls this.
 *
 * @param env - Environment to read; never modified. Defaults to `process.env`.
 * @returns The trimmed DSN the environment names, or `undefined` when it names none.
 */
export function configuredDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const name of DATABASE_URL_ENV_VARS) {
    const value = present(env, name);
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * The graph's connection string: the first name in
 * {@link DATABASE_URL_ENV_VARS} that names something, else {@link DEFAULT_DATABASE_URL}.
 *
 * Every caller that dials the graph asks here — the process-wide read pool, the
 * dimension writer's handle and its per-dimension override, the memoised config
 * those callers inherit, the Stack config seam, and the measurement script — so the
 * four cases of the matrix (only the first name, only the second, both, neither)
 * answer the same way on all of them.
 *
 * The precedence is not re-decided here either: it is the order of the list, read
 * once, so this function and the fixtures that must blank "every name" cannot
 * disagree about which names there are.
 *
 * @param env - Environment to read; never modified. Defaults to `process.env`.
 * @returns The trimmed DSN the caller must dial.
 */
export function resolveDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return configuredDatabaseUrl(env) ?? DEFAULT_DATABASE_URL;
}
