/**
 * @file src/linter/coverage-store.ts
 * @description The ONE place the lint coverage reads resolve the Stack and its tenant
 * (`odd/tasks/wiki-health-lint.md` T2/T3, S3 A1, S1).
 *
 * WHY THIS EXISTS AS ITS OWN MODULE. A1 has two directions, and they read two different
 * tables of the same Stack: `wiki.source_compile_state ⋈ wiki.pages` for the page side and
 * `wiki.source_compile_state` for the source side. Resolving "which database, which Stack,
 * which tenant" twice would be two answers to one question — and the answers could drift
 * (one honouring a Stack id, the other falling back to an env default) without any test
 * noticing, because both would still return rows. So both directions come through
 * {@link readCoverage}: one resolution, one rule about what "database-backed" means.
 *
 * A FUTURE SEAM SHOULD ABSORB THIS. `dimensions/wiki/page-source-seam.ts` owns the canonical
 * resolver, `withResolvedBackend`, but it is private to that module and it exposes no seam
 * for a compile-state ⋈ pages join. This module therefore reuses the same public primitives
 * that seam uses (`resolveStackAuthority`, `isDatabaseConfigured`) rather than inventing a
 * second notion of "database-backed". When `page-source-seam.ts` grows a compile-state seam,
 * it should absorb this file and the duplication disappears at its source, not here.
 *
 * REPORT ONLY. Everything handed to {@link readCoverage} is a reader: SELECTs inside the
 * tenant transaction, nothing written, nothing corrected (S2).
 */

import type { DatabaseHandle } from "@repo/foundation";
import {
  AKS_STACK_ID_ENV_VAR,
  createDimensionsDatabase,
  isDatabaseConfigured,
} from "../dimensions/activation.js";
import { resolveStackAuthority } from "../dimensions/stack-authority.js";
import { withTenant } from "../dimensions/wiki/page-store.js";

/** One direction's read, run inside the Stack's tenant transaction. */
export type CoverageRead<T> = (tx: DatabaseHandle, stackId: string) => Promise<T>;

/**
 * Run one coverage read against the Stack this environment names, or answer `undefined`.
 *
 * `undefined` is a real answer, not a failure: a file-backed project has no Stack at all,
 * so it has no compile state to measure. The axes then report `no-verificado` through the
 * substrate rather than a coverage nobody measured (`packages/wiki/src/linter/health.ts`).
 *
 * @param env - Environment naming the Stack and its database.
 * @param read - The direction's SELECTs, run bound to the tenant.
 * @returns Whatever `read` produced, or `undefined` when this run has no Stack.
 */
export async function readCoverage<T>(
  env: NodeJS.ProcessEnv,
  read: CoverageRead<T>,
): Promise<T | undefined> {
  if (!isDatabaseConfigured(env)) return undefined;
  const database = createDimensionsDatabase(env);
  try {
    const authority = await resolveStackAuthority({
      stackId: env[AKS_STACK_ID_ENV_VAR],
      env,
      db: database.db,
    });
    if (authority.kind === "file") return undefined;
    return await withTenant(
      database.db,
      authority.stackId,
      async (tx) => await read(tx, authority.stackId),
    );
  } finally {
    await database.close();
  }
}
