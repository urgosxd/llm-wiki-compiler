/**
 * @file src/dimensions/activation.ts
 * @description Reads the environment switch that decides which dimensions an
 * ingest writes to.
 *
 * Activation is environment-driven so the CLI keeps its current shape:
 *
 *   LLMWIKI_DIMENSIONS=wiki,kg
 *   AKS_STACK_ID=<uuid>       AKS_STACK_NAME=<name>      (optional, defaults to id)
 *   AKS_DATABASE_URL=<dsn>    (optional; `DATABASE_URL` wins over it, and the
 *                              vendored default answers when neither is set)
 *
 * With the variable unset or empty, only `wiki` is enabled.
 *
 * ## Which database, answered in one place
 *
 * The DSN this module hands the dimensions is `resolveDatabaseUrl`'s answer —
 * `DATABASE_URL` first, `AKS_DATABASE_URL` as its fallback — and never a
 * preference of this module's own. The dimension writer used to read
 * `AKS_DATABASE_URL` directly, so a process with both names set wrote to one
 * database and read from another. `AKS_DATABASE_URL_ENV_VAR` stays exported
 * because other modules name the variable in their refusals, not because this
 * module reads a DSN out of it.
 *
 * ## Postgres is required, for both dimensions
 *
 * The `wiki` dimension used to have a file-backed sibling. That is gone: pages
 * live in the `wiki.pages` table keyed by Stack, so building EITHER dimension
 * requires a reachable database and a stack id. A machine without them cannot
 * compile, which is a product decision recorded in
 * `odd/tasks/multi-tenant-stack-only.md`, not an incidental default.
 *
 * The stack id requirement is checked BEFORE the switch is honoured, and it is
 * checked for every enabled dimension rather than only for `kg`. Two reasons:
 *
 *   - A dimension that silently resolves to a different backend is worse than a
 *     refusal, because the caller cannot tell which one it got.
 *   - Callers that resolve dimensions only to FILTER one out (`compile`'s
 *     `forgetDeletedSources` drops `wiki` immediately) would otherwise fail on a
 *     dimension they never intended to use. Failing closed here is the honest
 *     answer: the environment is misconfigured either way.
 *
 * ## A caller that already resolved a Stack says so, and the environment is not read
 *
 * `stackId` exists for the CLI, which resolves its Stack ONCE (`selectStack`) and
 * then hands the answer down. When it is supplied, `AKS_STACK_ID` is not consulted
 * AT ALL — not merely preferred — because a second read would be a second answer to
 * the same question: the caller would work on one Stack outside and this module
 * would refuse for a missing variable that caller had already replaced.
 *
 * The refusal itself is deliberately unchanged for callers that supply nothing
 * (`resolveStackId`, and the MCP deployment binding behind it): the surfaces that
 * must refuse keep refusing.
 */

import {
  configuredDatabaseUrl,
  createClient,
  createDatabase,
  DATABASE_URL_ENV_VARS as RESOLVER_DATABASE_URL_ENV_VARS,
  DEFAULT_DATABASE_URL,
  resolveDatabaseUrl,
} from "@repo/kg";
import type { DatabaseHandle, DimensionsPort, DimensionsRequest } from "@repo/foundation";
import type { ProseCandidatesPort } from "@repo/foundation/prose-candidates-port";
import { createKgDimension } from "./kg/index.js";
import { createWikiStoreDimension } from "./wiki/database.js";
import { readProseCandidates } from "./wiki/prose-candidates.js";
import type { Dimension, DimensionName } from "./types.js";

/** Environment variable naming the enabled dimensions, comma-separated. */
export const DIMENSIONS_ENV_VAR = "LLMWIKI_DIMENSIONS";

/** Environment variable naming the knowledge stack id. */
export const AKS_STACK_ID_ENV_VAR = "AKS_STACK_ID";

/** Environment variable naming the knowledge stack's display name. */
const AKS_STACK_NAME_ENV_VAR = "AKS_STACK_NAME";

/** Environment variable overriding the graph database connection string. */
export const AKS_DATABASE_URL_ENV_VAR = "AKS_DATABASE_URL";

/**
 * The variables that can name the graph's database, in the resolver's order.
 *
 * REPUBLISHED from the one resolver, never re-spelled, and it is here for the same
 * reason {@link AKS_DATABASE_URL_ENV_VAR} is: this module is the wiki side's
 * environment seam, so it is where a wiki-side caller looks for the names. A caller
 * that has to act on ALL of them — a fixture blanking "no database configured", a
 * test asserting the precedence, any code that must not miss a name — needs the
 * complete list, and the list itself is one datum that lives in the resolver.
 *
 * WHY A RE-DECLARED CONST AND NOT A BARE `export … from`. Two reasons, both gates. A
 * bare re-export is a second `@repo/kg` specifier in this file, and the boundary
 * ratchet counts specifiers per file, so it would turn a frozen allowance into a
 * regression. And a name imported ONLY to be re-exported is not a value use: the
 * bundler drops it from `dist` with a "imported from external module … but never used"
 * warning, so the republication would exist in source and vitest but not in the
 * shipped bundle. The alias above plus this assignment is a real read of the resolver's
 * list, which is what makes the export survive bundling.
 */
export const DATABASE_URL_ENV_VARS = RESOLVER_DATABASE_URL_ENV_VARS;

/**
 * The resolver's answer for the OTHER question, republished on the same seam.
 *
 * `resolveDatabaseUrl` always answers a DSN, because a connection needs somewhere to go.
 * A caller that must not invent a destination — the compilation lock, which locks where
 * the work writes and whose own comment says a default would "succeed against the default
 * one" — needs the operator's answer instead, and it is `configuredDatabaseUrl`'s.
 *
 * Republished through this module because it is the wiki side's environment seam: a wiki
 * module reaches the resolver through here, and `utils/lock.ts` already imports this file
 * for `AKS_STACK_ID_ENV_VAR`. `scripts/link-candidates-db.ts` takes the same route.
 *
 * SOURCE-LESS ON PURPOSE, and it survives bundling for a reason the republication above
 * did not have: its consumer is `utils/lock.ts`, which imports this name from THIS module
 * and calls it, so the bundler sees a value use inside the bundle. `DATABASE_URL_ENV_VARS`
 * had no internal consumer at all, which is why that one needed a real read to survive.
 * The sourced form (`export … from "@repo/kg"`) is still refused: it would be a second
 * `@repo/kg` specifier in this file, and the boundary ratchet counts specifiers per file,
 * so it would turn a frozen allowance into a regression.
 */
export { configuredDatabaseUrl };

/** The dimension enabled when the switch is absent. */
const DEFAULT_DIMENSION: DimensionName = "wiki";

/** Every dimension this build knows how to write, in canonical run order. */
export const KNOWN_DIMENSIONS: readonly DimensionName[] = ["wiki", "kg"];

/** A request for a dimension this build cannot write, or a malformed switch. */
export class DimensionActivationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DimensionActivationError";
  }
}

/** Parse the comma-separated switch, rejecting names that are not known. */
function parseNames(raw: string | undefined): DimensionName[] {
  const trimmed = raw?.trim() ?? "";
  if (trimmed === "") return [DEFAULT_DIMENSION];

  const names: DimensionName[] = [];
  for (const token of trimmed.split(",")) {
    const name = token.trim();
    if (name === "") continue;
    if (!isKnownDimension(name)) {
      throw new DimensionActivationError(
        `Unknown dimension ${JSON.stringify(name)} in ${DIMENSIONS_ENV_VAR}. ` +
          `Known dimensions: ${KNOWN_DIMENSIONS.join(", ")}.`,
      );
    }
    if (!names.includes(name)) names.push(name);
  }
  if (names.length === 0) return [DEFAULT_DIMENSION];
  return names;
}

/** Narrow a token to a known dimension name. */
function isKnownDimension(name: string): name is DimensionName {
  return (KNOWN_DIMENSIONS as readonly string[]).includes(name);
}

/**
 * The dimensions the switch enables, in the order it lists them.
 *
 * THE ONE READER of `LLMWIKI_DIMENSIONS`. Every question about which dimensions
 * are on is answered here, and a caller that needs the answer earlier than
 * {@link resolveDimensions} — such as the Stack pre-check that decides whether this
 * run needs a Stack at all, which provisions nothing — asks this function instead of
 * parsing the variable a second time.
 *
 * WHY THAT IS NOT MERELY TIDY. A textual copy alongside this one answers correctly
 * only while the two stay in step, so the second copy is where a change lands
 * unimplemented. It already happened: the Stack pre-check kept duplicates and left
 * an unknown name for later, so `LLMWIKI_DIMENSIONS=nope` enabled nothing there and
 * that caller skipped its dimension work in silence, while this module refuses the
 * very same environment.
 *
 * It also refuses, rather than only reporting: a caller that asks about the switch
 * here meets the same `DimensionActivationError` the resolver would raise, in the
 * same words, and meets it before spending a database round trip.
 *
 * @param env - Environment to read; defaults to `process.env`.
 * @returns The enabled dimension names, de-duplicated; `["wiki"]` when the switch
 *   is absent, empty, or made only of separators.
 * @throws {DimensionActivationError} on a name this build cannot write.
 */
export function enabledDimensionNames(env: NodeJS.ProcessEnv = process.env): DimensionName[] {
  return parseNames(env[DIMENSIONS_ENV_VAR]);
}

/**
 * A database handle plus the one way to release it.
 *
 * The client is carried alongside the handle because closing the drizzle object
 * is not how a pool is drained -- the driver's `end()` is, and only the value
 * that created the client can call it. Returning both keeps that pairing
 * explicit instead of reaching through drizzle internals at each call site.
 */
export interface DimensionsDatabase {
  /** Drizzle handle the dimensions are bound to. */
  readonly db: DatabaseHandle;
  /** Drain the pool. Safe to call once per handle. */
  close(): Promise<void>;
}

/**
 * Whether this run's environment NAMES a database.
 *
 * THE ONE ANSWER to "is there a database behind this run", and the discriminator
 * the Stack authority reads to tell a file-backed wiki -- a supported mode -- from
 * a deployment whose Stack went missing. Both look like "no Stack id" to a guard, and
 * only the second may fail, so the two must not be separated by a guess at a site.
 *
 * WHY IT ASKS THE RESOLVER AND COMPARES AGAINST THE VENDORED DEFAULT. The question
 * is whether the operator NAMED a database, and `resolveDatabaseUrl` answers it
 * with the precedence every other surface uses: `DATABASE_URL` first,
 * `AKS_DATABASE_URL` as its fallback, and the vendored default only when BOTH name
 * nothing. So the default is exactly the value that means "nobody named one", and
 * comparing against it is what keeps this predicate from re-spelling the variable
 * names a second time — which is how it came to answer `false` for a deployment
 * whose `DATABASE_URL` named a database the pool was already dialling.
 *
 * A blank value is NOT configured: `DATABASE_URL=" "` in a shell means what leaving
 * it unset means, and the resolver trims before it decides, so treating it as
 * configured would send a run that named no database after a connection nobody
 * asked for.
 *
 * It deliberately does not answer {@link createDimensionsDatabase}'s question. That
 * one asks "which DSN do I dial" and ALWAYS answers one; this one asks whether the
 * operator answered it, where the vendored default is exactly the wrong answer,
 * because it would make every run look configured. One residue follows, and it is
 * harmless: an environment that spells the vendored DSN verbatim reports `false`,
 * the same answer naming nothing gives, and both dial the same database.
 *
 * @param env - Environment to read; defaults to `process.env`.
 * @returns True when `DATABASE_URL` or `AKS_DATABASE_URL` names a database.
 */
export function isDatabaseConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveDatabaseUrl(env) !== DEFAULT_DATABASE_URL;
}

/**
 * Build the database handle every dimension is backed by.
 *
 * Constructing a client does NOT connect: postgres-js pools lazily, so a process
 * that never writes a page never opens a socket. That is what lets `compile`
 * hold a handle without requiring a reachable database up front -- the failure,
 * when there is one, is reported by the query that actually needed it.
 *
 * @param env - Environment to read the DSN from; defaults to `process.env`.
 * @returns The handle and its closer.
 */
export function createDimensionsDatabase(env: NodeJS.ProcessEnv = process.env): DimensionsDatabase {
  const client = createClient(resolveDatabaseUrl(env), DB_CONNECT_TIMEOUT_SECONDS);
  return {
    db: createDatabase(client),
    close: () => client.end({ timeout: DB_CLOSE_TIMEOUT_SECONDS }),
  };
}

/** Seconds to wait for a connection before failing, matching the KG dimension. */
const DB_CONNECT_TIMEOUT_SECONDS = 10;

/** Seconds to allow a pool to drain on close. */
const DB_CLOSE_TIMEOUT_SECONDS = 5;

/** Options for {@link resolveDimensions}. */
export interface ResolveDimensionsOptions {
  /** Project root, used to locate project state (not a storage medium for pages). */
  readonly root: string;
  /** Source of the environment values; defaults to `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
  /** Detect-only graph mode; see {@link createKgDimension}. */
  readonly kgDryRun?: boolean;
  /**
   * Stack these dimensions are bound to, when the caller already resolved one.
   *
   * Supplied and non-blank: used as-is, and `AKS_STACK_ID` is never read. Absent
   * or blank: the environment decides, exactly as before, so every existing caller
   * is unaffected.
   */
  readonly stackId?: string;
  /**
   * The database handle to bind the wiki dimension to.
   *
   * REQUIRED, and deliberately not optional. Every dimension is Postgres-backed
   * now, so a caller without a handle cannot build one. It is a required
   * argument rather than an optional one checked at runtime for a specific
   * reason: the switch DEFAULTS to `wiki`, so every existing caller enables it.
   * An optional field would let all of them compile and then fail inside ingest,
   * far from the line that forgot to pass it. Making it required turns each of
   * those into a compile error at the call site instead.
   */
  readonly db: DatabaseHandle;
  /**
   * Restrict resolution to these dimensions, intersected with the switch.
   *
   * Exists because one caller wants a single dimension and must NOT build the
   * others: `compile`'s graph-retirement path needs `kg` and would otherwise
   * construct the wiki too, demanding a Stack id for a dimension it discards.
   * Filtering after construction made that build unavoidable; asking for a
   * subset before construction is what avoids it.
   *
   * Still honours `LLMWIKI_DIMENSIONS`: `only` narrows, it never enables a
   * dimension the environment disabled.
   */
  readonly only?: readonly DimensionName[];
  /**
   * How this document's graph extraction treats a candidate its ontology refuses.
   *
   * Three values, spelled where the seam is rather than imported from the graph: this
   * module reaches the `kg` dimension through its own options, and the union is the
   * dimension's own vocabulary. Forwarded verbatim — absent stays absent, so a run that
   * named no contract keeps its byte-identical extraction path.
   */
  readonly ontologyContract?: "open" | "strict" | "persist";
}

/**
 * Read the Stack id every dimension is keyed by, refusing an absent one.
 *
 * One Stack per ingest is the whole isolation model: without it there is no
 * tenant to key a row by, so there is nothing sensible to write.
 *
 * @param env - Environment to read.
 * @param dimension - Dimension being resolved, named in the error.
 * @returns The trimmed Stack id.
 * @throws {DimensionActivationError} when it is unset or blank.
 */
function requireStackId(env: NodeJS.ProcessEnv, dimension: DimensionName): string {
  const stackId = env[AKS_STACK_ID_ENV_VAR]?.trim() ?? "";
  if (stackId === "") {
    throw new DimensionActivationError(
      `${DIMENSIONS_ENV_VAR} enables "${dimension}" but ${AKS_STACK_ID_ENV_VAR} is not set. ` +
        `Set it to the knowledge stack the documents belong to.`,
    );
  }
  return stackId;
}

/**
 * The Stack one dimension is bound to: the caller's, or the environment's.
 *
 * @param options - Resolution options, which may carry a resolved Stack.
 * @param env - Environment to read the Stack id from when none was supplied.
 * @param dimension - Dimension being resolved, named in the refusal.
 * @returns The trimmed Stack id.
 * @throws {DimensionActivationError} when nothing supplied one and the variable is blank.
 */
function stackIdFor(
  options: ResolveDimensionsOptions,
  env: NodeJS.ProcessEnv,
  dimension: DimensionName,
): string {
  const supplied = options.stackId?.trim() ?? "";
  if (supplied !== "") return supplied;
  return requireStackId(env, dimension);
}

/**
 * Build the wiki dimension over Postgres, or refuse when no handle was supplied.
 *
 * @param options - Resolution options, possibly carrying a database.
 * @param env - Environment to read the Stack id from.
 * @returns The Postgres-backed wiki dimension.
 * @throws {DimensionActivationError} when no Stack id is available.
 */
function resolveWiki(options: ResolveDimensionsOptions, env: NodeJS.ProcessEnv): Dimension {
  // The handle is checked first because it is the caller-level mistake: an
  // operator who forgot `{ db }` controls that argument directly, while the
  // Stack id lives in the environment. Reporting the environment first would
  // send them to the wrong place when both are missing.
  const stackId = stackIdFor(options, env, "wiki");
  // `root` is required by the dimension, not by this function: pages are rows,
  // but the raw markdown is still written under `sources/` so `compile` can
  // discover it. Until Wave 4 moves those bytes, the dimension needs both.
  return createWikiStoreDimension({ db: options.db, stackId, root: options.root, env });
}

/**
 * Build the enabled dimensions, in commit order.
 *
 * `kg` requires a stack id UNLESS the caller supplied one: a graph write without
 * one would scatter every project's entities into a single unnamed stack, so a
 * missing id is an error rather than a silent default.
 *
 * @param options - Project root plus optional environment, dry-run flag and Stack.
 * @throws {DimensionActivationError} on an unknown dimension or missing stack id.
 */
/**
 * The Stack these dimensions will write to, resolved the same way they resolve it.
 *
 * The outbox needs this and must not re-derive it. The dimemensions take their
 * Stack from the environment through {@link requireStackId}, so a second reader --
 * parsing `AKS_STACK_ID` again in the caller -- would be a second answer to the same
 * question, and the two would disagree the moment one of them changed.
 *
 * @param env - Environment to read the Stack id from.
 * @returns The Stack id every enabled dimension is bound to.
 * @throws {DimensionActivationError} when `AKS_STACK_ID` is missing.
 */
export function resolveStackId(env: NodeJS.ProcessEnv = process.env): string {
  return requireStackId(env, "wiki");
}

/**
 * The wiki-side prose-candidates port over a database handle: the reader the KG prose pass asks.
 *
 * Constructed on the wiki side and handed to the KG dimension through `KgDimensionOptions` for the
 * same reason the `wikiSourceUpdate` bridge is: the KG side may never import the wiki's reader, and
 * the wiki side may not reach the KG's engine, so the composition root joins them. The returned
 * port reads only (no finding, no write, no vendor call) and honors the change-set gate the caller
 * puts on every request.
 *
 * @param db - The handle the wiki reader reads `wiki.pages` and `wiki.source_documents` through.
 * @returns The port the prose pass consumes.
 */
export function proseCandidatesPortFor(db: DatabaseHandle): ProseCandidatesPort {
  return { read: (request) => readProseCandidates(db, request) };
}

export function resolveDimensions(options: ResolveDimensionsOptions): Dimension[] {
  const env = options.env ?? process.env;
  const names = enabledDimensionNames(env);
  const dimensions: Dimension[] = [];

  for (const name of KNOWN_DIMENSIONS) {
    if (!names.includes(name)) continue;
    if (options.only !== undefined && !options.only.includes(name)) continue;
    if (name === "wiki") {
      dimensions.push(resolveWiki(options, env));
      continue;
    }
    const stackId = stackIdFor(options, env, "kg");
    const stackName = env[AKS_STACK_NAME_ENV_VAR]?.trim() || stackId;
    // The SAME resolution the handle above dials, handed down as the dimension's
    // override. Two answers here would be the very split this module exists to
    // close: `options.databaseUrl ?? kgConfig.DATABASE_URL` consumes this value,
    // so it has to be `resolveDatabaseUrl`'s and not a preference of ours.
    const databaseUrl = resolveDatabaseUrl(env);
    dimensions.push(
      createKgDimension({
        stackId,
        stackName,
        databaseUrl,
        proseCandidates: proseCandidatesPortFor(options.db),
        ...(options.kgDryRun === true ? { dryRun: true } : {}),
        ...(options.ontologyContract === undefined
          ? {}
          : { contract: options.ontologyContract }),
      }),
    );
  }

  return dimensions;
}

/**
 * Narrow a port request's `only` to the names this build can write, refusing the rest.
 *
 * REFUSING, never filtering. `DimensionsRequest.only` is `readonly string[]` at the
 * seam, so an unknown name is a real input rather than a type error, and a port that
 * dropped it would answer "resolved, empty set". For the compiler that means graph
 * retirement vanishing with a success -- the exact silent-skip bug the switch itself
 * already refuses -- reintroduced one layer up at the new seam.
 *
 * @param only - The dimension names the caller may receive.
 * @returns Those names, de-duplicated, in the caller's order.
 * @throws {DimensionActivationError} on a name this build cannot write.
 */
function narrowOnly(only: readonly string[]): DimensionName[] {
  const names: DimensionName[] = [];
  for (const name of only) {
    if (!isKnownDimension(name)) {
      throw new DimensionActivationError(
        `Unknown dimension ${JSON.stringify(name)} requested of the DimensionsPort. ` +
          `Known dimensions: ${KNOWN_DIMENSIONS.join(", ")}.`,
      );
    }
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * The dimensions port this build composes when its caller supplies none.
 *
 * WHY THE DEFAULT LIVES HERE. This file already imports `@repo/kg` -- it is the
 * pinned `wiki -> kg` boundary site -- so composing the port here needs no new import
 * and no new boundary allowance. It also keeps the port out of every published entry:
 * the compiler holds a port that answers with THIS build's resolution, and a caller
 * that already has dimensions of its own passes them in instead.
 *
 * Stateless, and cheap enough to compose per run: `resolve` delegates to
 * {@link resolveDimensions}, which opens no connection (the pool connects lazily) and
 * keeps every refusal it already had. Nothing here detects, defaults to an empty set,
 * or swallows an error.
 *
 * @returns A port resolving exactly what this module's own resolution resolves.
 */
export function createDefaultDimensionsPort(): DimensionsPort<Dimension> {
  return {
    resolve: (request: DimensionsRequest) =>
      resolveDimensions({
        root: request.root,
        db: request.db,
        env: request.env,
        only: narrowOnly(request.only),
        stackId: request.stackId,
      }),
  };
}
