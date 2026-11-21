/**
 * @file test/fixtures/stack-refusal-assertions.ts
 * @description The three things every "a database is configured and no Stack was declared"
 * refusal must say, asserted in ONE place.
 *
 * ## Why the assertions live here
 *
 * Six suites assert this refusal — the authority, the resolver, the ingest path, the
 * masquerade guard, graph retirement, and the wording case itself. Spelled out at each
 * site they were a clone group the health gate reported, and the same three lines six
 * times is also how one site silently keeps an older wording while the others move. One
 * helper means the next wording change fails in one place and is fixed in one place.
 *
 * ## What it pins, and why each is a fact an operator needs
 *
 *   - a database IS configured, naming the family the resolver reads (`DATABASE_URL` /
 *     `AKS_DATABASE_URL`) rather than only the fallback — an operator who set the primary
 *     name must not be sent to check the other one;
 *   - NO Stack was declared for the run — without it, the likely guesses are a corrupt
 *     database or a bad credential, and neither is what happened;
 *   - the other way out: unsetting the names makes the run file-backed instead of refused.
 *
 * The literals are pinned rather than derived from the resolver's list on purpose: this is
 * user-facing text, so a change to it has to fail a test that names what it said.
 */

import { expect } from "vitest";

/** The stem clause: a database is configured, and it names both variables. */
const CONFIGURED_CLAUSE = "A database is configured (DATABASE_URL / AKS_DATABASE_URL)";

/** The second fact: nothing declared a Stack for this run. */
const NO_STACK_CLAUSE = "no Stack was declared";

/** The second way out, named rather than left to be guessed. */
const FILE_BACKED_ESCAPE = "unset DATABASE_URL and AKS_DATABASE_URL to run file-backed";

/**
 * Assert a refusal states both facts, and names unsetting the variable as the other way out.
 *
 * @param message - The refusal text a run actually raised, never a rebuilt copy of it.
 */
export function expectRefusalNamesBothFacts(message: string): void {
  expect(message).toContain(CONFIGURED_CLAUSE);
  expect(message).toContain(NO_STACK_CLAUSE);
  expect(message).toContain(FILE_BACKED_ESCAPE);
}

/**
 * Assert a run refused by both facts, and that it provisioned nothing on the way out.
 *
 * The pair is one assertion because it is one claim: the count the caller took BEFORE the
 * call must be unchanged afterwards, or a refusal that creates the Stack it then reports
 * missing would still satisfy the message. Two suites held this tail line for line, which
 * is why it lives here.
 *
 * @param outcome - What the call produced: the error it raised, or `undefined`.
 * @param countStacks - Reads the row count again, after the refusal.
 * @param before - The count the caller measured before the call.
 * @param why - The failure message, naming what must not have been created.
 */
export async function expectRefusedWithoutProvisioning(
  outcome: unknown,
  countStacks: () => Promise<number>,
  before: number,
  why: string,
): Promise<void> {
  expect(outcome).toBeInstanceOf(Error);
  expectRefusalNamesBothFacts((outcome as Error).message);
  expect(await countStacks(), why).toBe(before);
}
