/**
 * @file THE single place a page read is resolved to rows or to disk.
 *
 * ## Why this module exists
 *
 * Two modules need the same decision: `page-source-seam.ts` runs every `with*` helper
 * through it, and `page-content-seam.ts` builds the three page projections it hands its
 * callers. Keeping the resolver in either one made the other import it, and since the
 * first one also consumes the seam, the pair imported each other — a cycle that survived
 * only because both modules export functions and evaluate nothing at module scope. That
 * is a hazard, not a design: the next module to attach to this graph inherits an import
 * graph nobody reasoned about.
 *
 * So the decision lives HERE, in a module that imports neither of them:
 *
 *     page-backend-resolution  <-  page-content-seam  <-  page-source-seam
 *
 * One direction, no back edge. A new consumer is added on the right and imports
 * leftwards; nothing here may ever import rightwards.
 *
 * ## What "the decision" is, exactly
 *
 * {@link authorityFor} resolves the Stack authority once: that authority's `kind` is
 * THE answer to "rows or disk", and `env` does not decide it — `env` only supplies the
 * caller-supplied Stack id, which is precedence 1 of `resolveStackAuthority`.
 *
 * {@link withResolvedBackend} is the one place that opens and closes a dimensions
 * handle, and the one place that branches on that `kind`. Everything above it is a body:
 * the file body runs with no database, the stack body receives an open handle and the
 * resolved tenant.
 *
 * It is kept free of any page SHAPE on purpose. A listing, a scan, a raw page, a
 * registry, an embedding store, a remover, a state read and the three page-content
 * projections are all bodies plugged into the same runner, so adding one cannot fork
 * the decision — and there is no second notion of "is this a Stack".
 */

import { createDimensionsDatabase, AKS_STACK_ID_ENV_VAR } from "../activation.js";
import { resolveStackAuthority, type StackAuthority } from "../stack-authority.js";

/**
 * The Stack one seam call works on: the one the caller resolved, or a fresh answer.
 *
 * The id `env` carries is precedence 1 of {@link resolveStackAuthority} and is handed
 * over as the request's caller-supplied id, so a run whose environment already names a
 * Stack never reaches the database for it. What `env` does NOT do is decide the mode:
 * that is the authority's `kind`, answered once by that function.
 *
 * @param env - Environment the call was given.
 * @param supplied - An authority the caller already resolved, when it has one.
 * @returns The authority to branch on.
 * @throws {StackAuthorityError} when a database is configured and no Stack resolves.
 */
export async function authorityFor(
  env: NodeJS.ProcessEnv,
  supplied: StackAuthority | undefined,
): Promise<StackAuthority> {
  if (supplied !== undefined) return supplied;
  return await resolveStackAuthority({ stackId: env[AKS_STACK_ID_ENV_VAR], env });
}

/** The `stack` kind of the authority, as the shared runner hands it to a body. */
export type ResolvedStack = Extract<StackAuthority, { kind: "stack" }>;

/** The database handle the dimension factories accept, as the runner opens it. */
export type SeamDatabaseHandle = ReturnType<typeof createDimensionsDatabase>["db"];

/**
 * Run one body against whichever backend the authority names, and own the handle.
 *
 * THE ONE PLACE a seam call opens and closes a dimensions handle, and the one place that
 * reads the authority's `kind`. It decides nothing: the authority was resolved before it
 * is called ({@link authorityFor}), so `file` here means "the resolved answer was the
 * file mode", never "some variable was empty" -- the distinction this whole change
 * exists for.
 *
 * The two bodies stay the caller's, so each seam keeps its own shape -- a listing, a
 * scan, a remover beside its batch transaction, the empty seam bundle, a state read --
 * without a union that would hide how they differ. Every one of them used to repeat the
 * same four lines before its own body, which is what the duplication gate counted.
 *
 * The handle is closed before returning, whatever the body does.
 *
 * EXPORTED, and living in its own module, because the page-content seam
 * (`page-content-seam.ts`) is a CONSUMER of this decision rather than a second copy of
 * it: one resolver there turns it into the three page projections, and the legacy
 * adapters in `page-source-seam.ts` read that resolver instead of branching again. A
 * second branch anywhere is how the same command ended up serving rows to one axis and
 * disk to another.
 *
 * @param env - Environment the handle is opened with.
 * @param authority - The Stack this run already resolved, or `undefined` to resolve one from
 *   `env`.
 * @param bodies - `file` runs with no database; `stack` receives the open handle and the
 *   resolved `stack` authority.
 * @returns Whatever the body returned.
 * @throws {StackAuthorityError} when a database is configured and no Stack resolves.
 */
export async function withResolvedBackend<T>(
  env: NodeJS.ProcessEnv,
  authority: StackAuthority | undefined,
  bodies: {
    readonly file: () => Promise<T>;
    readonly stack: (db: SeamDatabaseHandle, stack: ResolvedStack) => Promise<T>;
  },
): Promise<T> {
  const resolved = await authorityFor(env, authority);
  if (resolved.kind === "file") return await bodies.file();
  const dimensionsDb = createDimensionsDatabase(env);
  try {
    return await bodies.stack(dimensionsDb.db, resolved);
  } finally {
    await dimensionsDb.close();
  }
}
