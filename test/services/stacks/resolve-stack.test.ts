/**
 * @file test/services/stacks/resolve-stack.test.ts
 * @description The Stack a command works on: the id the caller named, or a refusal
 * that names what is missing — and never a Stack created on the way past.
 *
 * ## What these cases pin
 *
 * Two rules: an explicitly configured Stack is used AS GIVEN (no lookup, no second
 * answer), and a caller that named no Stack is REFUSED by name without a row being
 * written. The second rule is the reversal of a contract, on purpose (S1 and S12 of
 * `odd/tasks/stack-authority-per-request.md`): this file used to assert that an
 * unconfigured run fell back to a default Stack that the resolver materialized, and
 * now asserts that nothing is materialized at all. The table is read around the
 * refusal, because a resolver that provisions the Stack it then reports as missing
 * would pass a message-only assertion.
 *
 * ## Why the rows are read through SQL, on the suite's own database
 *
 * `select id from stacks` is the only observation that answers "did the resolver write
 * anything": asking the product would let a bug answer for itself. The whole id list is
 * compared before and after rather than a count alone, so the assertion also names WHICH
 * rows exist. The database is this process's own (`test/fixtures/per-run-database.ts`), so
 * no live or shared database is read.
 */

import { afterAll, describe, expect, it } from "vitest";
import { expectRefusalNamesBothFacts } from "../../fixtures/stack-refusal-assertions.js";
import type { DatabaseHandle } from "@repo/foundation";

import { createKgPostgresHarness } from "../../fixtures/kg-postgres.js";
import {
  missingStackRefusal,
  resolveStackForCommand,
} from "../../../packages/wiki/src/services/stacks/resolve-stack.js";

const harness = await createKgPostgresHarness("resolve-stack");
const { db, reachable } = harness;

afterAll(() => harness.cleanup());

describe("the shared refusal stem", () => {
  it("names the resolver's whole family of variables, never a single member", () => {
    // DURABLE GUARD, and it needs no database: every refusal about a configured database
    // is built from this one stem, in this module, so a change to it lands everywhere at
    // once — including in the MCP suites that pin the wording and that a scoped grep can
    // miss (it did: two `test/mcp/` pins were left behind by exactly this change).
    const stem = missingStackRefusal("something happened.", "Do something.");

    expect(stem).toContain("A database is configured (DATABASE_URL / AKS_DATABASE_URL)");
    // The old single-member stem, forbidden: an operator who set the primary name must
    // never be told only about the fallback.
    expect(stem).not.toContain("AKS_DATABASE_URL is configured");
  });
});

/**
 * The id of every Stack row, in id order, read through SQL.
 *
 * @param handle - Handle to read through.
 * @returns Every Stack id the database holds.
 */
async function stackIds(handle: DatabaseHandle): Promise<readonly string[]> {
  const rows = await handle.execute<{ id: string }>("select id from stacks order by id");
  return rows.map((row) => row.id);
}

describe.skipIf(!reachable)("resolveStackForCommand", () => {
  it("refuses by name when no Stack is configured, and creates no row", async () => {
    const before = await stackIds(db);

    // Both facts from ONE call, so the count below still follows a single refusal.
    const refusal = await resolveStackForCommand(db, {}).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(Error);
    expectRefusalNamesBothFacts((refusal as Error).message);

    // After the throw, not before: a resolver that provisions on its way out would still
    // satisfy the message assertion above.
    expect(
      await stackIds(db),
      "a refusal must not create the Stack it then reports as missing",
    ).toEqual(before);
  });

  it("returns a configured Stack as given, creating no row", async () => {
    const before = await stackIds(db);

    const stackId = await resolveStackForCommand(db, { AKS_STACK_ID: harness.stackId });

    expect(stackId).toBe(harness.stackId);
    expect(await stackIds(db), "an explicit Stack is used as given, not provisioned").toEqual(before);
  });
});
