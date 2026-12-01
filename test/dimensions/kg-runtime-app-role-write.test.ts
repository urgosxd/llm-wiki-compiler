/**
 * @file test/dimensions/kg-runtime-app-role-write.test.ts
 * @description The `kg` dimension's WRITE path under the application role, with
 * row-level security actually enforced.
 *
 * ## Why this file exists
 *
 * Every other suite in this repository connects as `aks`, which is a SUPERUSER
 * with `BYPASSRLS`. Measured on that connection, row-level security is INERT: the
 * policies never run, so "the two Stacks stayed apart" proves only that the SQL
 * carried a `where stack_id = ...`, never that the database would refuse a
 * mistake. That is a weaker guarantee than the word "isolation" suggests, and it
 * is exactly the gap `kg-runtime-rls-trap` names.
 *
 * Dropping to `llmwiki_app` found a real defect: `registerDocumentRow` is the one
 * write in `core/document-consolidation.ts` that does NOT call `bindCallerStack`,
 * while its two siblings do. Under the app role the document insert is refused
 * with SQLSTATE 42501 and the whole graph write fails. It is harmless today only
 * because production connects as `aks`; a role migration would break document
 * registration with no test to catch it.
 *
 * ## Why the assertion is on the whole dimension, not on one function
 *
 * A unit test that called `registerDocumentRow` directly would have caught the
 * bug. What it cannot prove is that the DIMENSION binds the tenant where the write
 * happens, so the dimension-level half of this file drives the graph write under
 * the app role too -- as the second case of this describe, deleted with its reason
 * in `odd/tasks/kg-compile-phase.md` S3.b: the graph write is now the COMPILE's, a
 * phase that takes no `CommitScope` and opens its own connection, so there is no
 * caller-supplied transaction left for a test to drop to `llmwiki_app` in. Running
 * `compile` instead would connect as `aks`, where row-level security is INERT, and
 * a green result would assert nothing about the policy this whole file exists for.
 *
 * ## Skipping is loud, never vacuous
 *
 * `set local role` needs the role to exist. Without it this suite reports
 * SKIPPED, because a body that returns early is recorded as a pass and would make
 * this file a decoration.
 */

import { afterAll, describe, expect, it } from "vitest";

// FIRST import, and it must stay first: the vendored `config` reads `process.env`
// once at import time, so this module's side effect has to run before anything
// below reaches the provider layer. Measured, not assumed.
import "./kg-runtime-provider-env.js";

import { sql } from "drizzle-orm";
import { registerDocumentRow } from "@repo/kg";
import { createKgPostgresHarness } from "../fixtures/kg-postgres.js";
import { asAppRole, sqlStateOf } from "./kg-runtime-app-role.js";

const harness = await createKgPostgresHarness("kg-app-write");
const { db, stackId, reachable } = harness;

/**
 * Is the application role available to drop into?
 *
 * Probed once, at collection time, so `skipIf` can report an honest SKIP rather
 * than a test body returning early inside a green result.
 */
const appRoleAvailable = await (async (): Promise<boolean> => {
  if (!reachable) return false;
  try {
    const rows = await db.execute(
      "select count(*)::int as n from pg_roles where rolname = 'llmwiki_app'",
    );
    return ((rows[0] as { n: number } | undefined)?.n ?? 0) > 0;
  } catch {
    return false;
  }
})();

afterAll(async () => {
  await harness.cleanup();
});

/** A document registration, with the body and source this suite asserts on. */
function registration() {
  return {
    stackId,
    source: `https://app-role.test/${stackId}.md`,
    body: "Alpha uses Beta.",
    title: "AppRole",
  };
}

describe("the kg write path under the application role", () => {
  it.skipIf(!appRoleAvailable)(
    "registers a document row, which its siblings already required a binding for",
    async () => {
      // The exact call that fails with 42501 when the tenant is unbound. Asserted
      // directly as well as through the dimension, because this is the defect: a
      // failure here names the missing binding in one line instead of surfacing as
      // a rejected graph write far from the cause.
      const documentId = await asAppRole({ db }, (tx) =>
        registerDocumentRow(tx as never, registration()),
      );

      expect(documentId).toBeTypeOf("string");
      const counted = await db.execute(
        `select count(*)::int as n from stack_documents where id = '${documentId}'`,
      );
      expect((counted[0] as { n: number }).n).toBe(1);
    },
    60_000,
  );
});

describe("row-level security refuses what the dimension must never do", () => {
  it.skipIf(!appRoleAvailable)("rejects a document write for a Stack it did not bind", async () => {
    // The policy is the reason the binding matters. Without a bound tenant the
    // insert is refused, which is the fail-CLOSED direction: no data rather than
    // all data.
    const error = await asAppRole({ db }, (tx) =>
      (tx as { execute: (q: unknown) => Promise<unknown> }).execute(sql`
        insert into stack_documents (stack_id, filename, storage_path, size_bytes, content_type, source_hash)
        values (gen_random_uuid(), 'x', 'https://forbidden.test/x.md', 1, 'text/markdown', 'h')
      `),
    ).catch((caught: unknown) => caught);

    expect(error).toBeDefined();
    // 42501 is the policy refusal; anything else would be a different failure
    // wearing the same test.
    expect(sqlStateOf(error)).toBe("42501");
  }, 60_000);
});
