/**
 * @file src/dimensions/wiki/candidate-source.ts
 * @description The review-candidate seam: rows for a Stack, files for a project.
 *
 * ## Why a seam rather than a rewrite of every caller
 *
 * Twenty-one modules read and write candidates through `candidate-read.ts` and
 * `candidates.ts`. Changing those signatures would have touched every one of them to
 * move a single storage decision, so the decision lives HERE instead: the read and
 * write modules resolve which backend answers, and callers keep their shape.
 *
 * ## Why the handle is opened per call, not threaded
 *
 * The candidate call sites are scattered across review commands, import paths, the
 * viewer and the trust layer. None of them owns a database handle, and threading one
 * through would change twenty signatures to move one lookup. Opening and closing per
 * call costs a connection and keeps every caller unchanged.
 *
 * ## Why absence is a distinct answer from failure
 *
 * A Stack that has never staged a candidate is not an error, and a Stack whose rows
 * cannot be read is not an empty queue. Collapsing the two would make a broken
 * connection look like "nothing pending", and a reviewer would see an empty queue
 * instead of a fault.
 */

import { createDimensionsDatabase, AKS_STACK_ID_ENV_VAR } from "../activation.js";
import { stackIdOf } from "../stack-authority.js";
import type { StackAuthority } from "../stack-authority.js";
import type { DatabaseHandle } from "@repo/foundation";
import {
  deleteStoredCandidate,
  getStoredCandidate,
  listStoredCandidates,
} from "./candidate-store.js";
import type { ReviewCandidate } from "../../utils/types.js";

/**
 * Read, list and delete one Stack's candidates.
 *
 * There is no `save` member. The store's write half is retired — no production site
 * ever staged a review candidate, and `compileAndReport` throws rather than promote
 * one (`packages/wiki/src/compiler/index.ts:352-353`) — so a source that still
 * advertised a write would describe a capability the product does not have. Test
 * fixtures that need a row seed it with their own SQL.
 *
 * Every method is scoped to the Stack the handle was opened for, so a caller cannot
 * accidentally read another tenant's queue by passing the wrong root.
 */
export interface CandidateRowsSource {
  /** Every pending candidate, newest-first. */
  list(): Promise<ReviewCandidate[]>;
  /** One candidate by id, or undefined when this Stack has none. */
  get(candidateId: string): Promise<ReviewCandidate | undefined>;
  /** Remove one candidate, reporting whether a row was actually removed. */
  remove(candidateId: string): Promise<boolean>;
}

/** The Stack this run is bound to, or undefined when the environment names none. */
function candidateStackId(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const stackId = (env[AKS_STACK_ID_ENV_VAR] ?? "").trim();
  return stackId === "" ? undefined : stackId;
}

/**
 * The Stack whose queue this call answers for.
 *
 * A supplied authority WINS over the environment, because that is the entire point of
 * resolving one: a caller that resolved a Stack from the id IT was given holds a Stack
 * whose id appears in NO environment variable, so re-reading `AKS_STACK_ID` here answered
 * "file mode" and counted `.llmwiki/candidates` instead of the Stack's rows — a second
 * resolution, and a different backend from the one the caller was handed.
 *
 * No code path creates a Stack. The one an authority names exists because its owner created
 * it over `POST /stacks`, or because an operator seeded it from the boot declaration.
 *
 * With no authority the environment decides, exactly as it always has, so the CLI and
 * every other caller that owns no authority keeps its behaviour byte-identical.
 *
 * @param env - Environment read only when the caller supplied no authority.
 * @param authority - The Stack the caller already resolved, when it has one.
 * @returns The Stack id, or `undefined` to keep using `.llmwiki/candidates`.
 */
function resolvedStackId(env: NodeJS.ProcessEnv, authority?: StackAuthority): string | undefined {
  return authority === undefined ? candidateStackId(env) : stackIdOf(authority);
}

/**
 * Build the row source for an open handle.
 *
 * @param db - The database handle, already scoped by the caller.
 * @param stackId - The Stack whose queue this source answers for.
 * @returns A source the read modules can use interchangeably.
 */
function candidateRowsSource(db: DatabaseHandle, stackId: string): CandidateRowsSource {
  return {
    list: () => listStoredCandidates(db, stackId),
    get: (candidateId) => getStoredCandidate(db, stackId, candidateId),
    remove: (candidateId) => deleteStoredCandidate(db, stackId, candidateId),
  };
}

/**
 * Run `fn` against the candidate rows source for this environment.
 *
 * Returns `undefined` to `fn` when no Stack is configured, which is what keeps every
 * existing file-backed caller byte-identical. The handle is closed before returning,
 * whatever `fn` does.
 *
 * @param env - Environment to read the Stack from when no authority is supplied.
 * @param fn - Receives the row source, or `undefined` to keep using `.llmwiki/candidates`.
 * @param authority - The Stack the caller already resolved, when it has one.
 *
 *   Threaded so a caller that resolved ONE authority reads the rows of THAT Stack instead
 *   of asking the environment again: an environment can name no Stack while the
 *   resolved authority names one, and the two answers must not diverge inside one run.
 *   Omitted, the environment decides and every existing file-backed caller is unchanged.
 * @returns Whatever `fn` returns.
 */
export async function withCandidateSource<T>(
  env: NodeJS.ProcessEnv,
  fn: (source: CandidateRowsSource | undefined) => Promise<T>,
  authority?: StackAuthority,
): Promise<T> {
  const stackId = resolvedStackId(env, authority);
  if (stackId === undefined) return fn(undefined);
  const dimensionsDb = createDimensionsDatabase(env);
  try {
    return await fn(candidateRowsSource(dimensionsDb.db, stackId));
  } finally {
    await dimensionsDb.close();
  }
}
