/**
 * @file packages/llmwiki-kg/ts/src/core/stack-authority.test.ts
 * @description The KG stack authority's four rules, through the exported entry point only.
 *
 * ## What these tests are for
 *
 * S1 of `odd/tasks/kg-stack-authority.md` is a decision, not an implementation detail: **no default
 * Stack exists**, so a request that names no Stack is REFUSED and nothing may fall back to an
 * environment variable. Three of the four rule cases below are therefore refusal cases, and the
 * fourth exists only to prove that a Stack id sitting in `AKS_STACK_ID` cannot satisfy an unnamed
 * request even when the Stack it names really exists in the database.
 *
 * The fifth case is not a rule: it is a regression pin for the boundary between a blank id and an
 * absent one (see `blankStackIdIsNotAbsent`). Nothing here pins a behaviour this suite does not
 * already exercise, so it has no RED of its own.
 *
 * ## Why the sentences are literals here
 *
 * The refusals are a byte-identical property of the API (S2), so the expected text is written out
 * in full instead of being imported from the resolver. An imported constant would keep passing
 * after someone reworded it, which is the one change this file is here to catch.
 *
 * ## Why every case runs inside a transaction
 *
 * `resolveStack` binds the caller's tenant with `set_config(..., true)`, which is TRANSACTION-local.
 * On a pooled handle the binding would be discarded before the `stacks` read and an existing Stack
 * would answer 404 for the reason `routes/fixture-tenant.ts` documents at length. Real callers hand
 * the resolver a transaction, so these do too.
 *
 * ## Why each case is a named function
 *
 * The four cases are declared as module-level functions and registered one line each, because the
 * file-size rule counts a function body it can see and one `describe` holding four inline `it`
 * bodies exceeds it. The names are the specification; the registration block is bookkeeping.
 */

import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { withFixtureTenant } from "../routes/fixture-tenant.js";
import {
  currentDomainPrefix,
  database,
  skipReason,
  trackFixtureStack,
  useDomainPrefix,
} from "./consolidation-harness.js";
import { resolveStackAuthority } from "./stack-authority.js";
import type { KgStackAuthority, StackAuthorityRequest } from "./stack-authority.js";

/** The refusal for a request that names no Stack, byte for byte (S1, S2). */
const ABSENT_SELECTION_DETAIL = "Either stackId (UUID) or domain (slug) must be provided";

/** The refusal for a Stack id nothing answers to; the id is interpolated, not fixed. */
function notFoundDetail(stackId: string): string {
  return `Stack '${stackId}' not found`;
}

useDomainPrefix("stack-authority");

let sequence = 0;

/** A domain unique to this call and inside this file's cleanup namespace. */
function uniqueDomain(label: string): string {
  sequence += 1;
  return `${currentDomainPrefix()}${label}-${Date.now().toString(36)}-${String(sequence)}`;
}

/** Creates a fixture Stack and returns its id. */
async function createStack(label: string): Promise<string> {
  const domain = uniqueDomain(label);
  const rows = await withFixtureTenant(database(), { domain }, (tx) =>
    tx.execute<{ id: string }>(sql`
      insert into stacks (name, domain)
      values (${`Stack authority fixture ${label}`}, ${domain})
      returning id
    `),
  );
  const row = rows[0];
  if (row === undefined) {
    throw new Error("insert into stacks returned no row");
  }
  trackFixtureStack(row.id);
  return row.id;
}

/** The authority, asked the way a real caller asks: on one transaction. */
async function authorityFor(request: StackAuthorityRequest): Promise<KgStackAuthority> {
  return database().transaction((tx) => resolveStackAuthority(tx, request));
}

/** Rule 1: a named, existing Stack comes back as itself. */
async function namedStackResolves(): Promise<void> {
  const stackId = await createStack("named");

  const authority = await authorityFor({ stackId });

  expect(authority.ok).toBe(true);
  expect(authority).toMatchObject({ ok: true, stack: { id: stackId } });
}

/** Rule 2: naming nothing is refused with the sentence the API already answers with. */
async function absentSelectionIsRefused(): Promise<void> {
  const authority = await authorityFor({});

  expect(authority).toEqual({
    ok: false,
    error: { status: 422, body: { detail: ABSENT_SELECTION_DETAIL } },
  });
}

/** Rule 3: an id nothing answers to is refused 404, echoing the id it was given. */
async function unknownIdIsRefused(): Promise<void> {
  const anonymous = "00000000-0000-4000-8000-000000000000";

  const authority = await authorityFor({ stackId: anonymous });

  expect(authority).toEqual({
    ok: false,
    error: { status: 404, body: { detail: notFoundDetail(anonymous) } },
  });
}

/**
 * Rule 2b, a regression pin rather than a rule: a BLANK id is not an ABSENT one.
 *
 * `resolveStack`'s guard asks `stackId === null` (`core/stack_resolver.ts:228`), not whether the id
 * is truthy, so `""` is not the absent case: it reaches the `stacks` query and leaves as whatever
 * the database says about a blank uuid. That is the observable pinned here. A later "friendlier"
 * change — normalizing a blank id to absent, the mistake this module's own doc comment warns
 * against — would reclassify it and must fail here first.
 *
 * Only the rejection is asserted: the Postgres error text is version-dependent, so asserting it
 * would pin the server's version rather than this package's behaviour.
 */
async function blankStackIdIsNotAbsent(): Promise<void> {
  const outcome = await authorityFor({ stackId: "" }).then(
    (authority) => (authority.ok ? "resolved" : `refused ${String(authority.error.status)}`),
    () => "rejected",
  );

  expect(outcome).toBe("rejected");
}

/**
 * Rule 4: the absence of a default, proven against a Stack that really exists.
 *
 * The env value is not a decoy id: it is the id of a Stack created moments earlier, so a fallback
 * reading it WOULD succeed and this case would fail. That is the whole point.
 */
async function environmentDefaultIsIgnored(): Promise<void> {
  const existingStackId = await createStack("env-named");
  const previous = process.env["AKS_STACK_ID"];
  process.env["AKS_STACK_ID"] = existingStackId;
  try {
    const authority = await authorityFor({});

    expect(authority).toEqual({
      ok: false,
      error: { status: 422, body: { detail: ABSENT_SELECTION_DETAIL } },
    });
  } finally {
    if (previous === undefined) {
      delete process.env["AKS_STACK_ID"];
    } else {
      process.env["AKS_STACK_ID"] = previous;
    }
  }
}

describe.skipIf(skipReason !== false)("resolveStackAuthority (live database)", () => {
  it("resolves a named stack to the stack the caller named", namedStackResolves);
  it("refuses a request that names no stack, with the existing sentence", absentSelectionIsRefused);
  it("refuses an unknown stack id, naming the id it was given", unknownIdIsRefused);
  it("does not treat a blank stack id as an absent one", blankStackIdIsNotAbsent);
  it("proves no default exists: AKS_STACK_ID can never satisfy an unnamed request", environmentDefaultIsIgnored);
});
