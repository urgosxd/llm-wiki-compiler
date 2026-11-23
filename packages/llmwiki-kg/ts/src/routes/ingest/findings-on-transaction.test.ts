/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/findings-on-transaction.test.ts
 * @description S1.2: the gate's finding read, obtainable on a transaction the CALLER owns, so a
 * lint can see the rows a compile just wrote inside that transaction instead of the graph as it
 * stood before the compile.
 *
 * ## The property, and why it can only be observed from two connections
 *
 * A read that joins the caller's transaction sees that transaction's uncommitted rows; every other
 * reader does not. Both halves are asserted at once HERE, with no sleep and no timing assertion:
 * the insert has already returned before either read starts, so the difference between the two
 * answers is transaction visibility and nothing else. The read that follows the commit closes the
 * opposite explanation — that the insert had simply not happened yet — by showing the same row to
 * a reader outside the transaction.
 *
 * ## Why the accepted-id half is in the same case
 *
 * The accepted filter is the escape hatch of the whole enforcement, and it lives BELOW the finding
 * read: the gate drops the findings a Stack has accepted before anything folds them into a
 * decision. A seam that returned findings without that filter would let a human's decision be
 * silently ignored on the ingest path. So the same rows are read twice — once with the raw lint,
 * once through the caller-transaction read — and the difference between them is exactly the one
 * stored acceptance.
 *
 * The fixtures are `../ingest-harness.js`'s, the ones `compile-verdict-refusal.test.ts` uses: a
 * real Stack, a real bound tenant and the real acceptance store, so nothing here re-implements the
 * tenancy or the writer it is exercising.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env["EXTRACTION_PROVIDER"] = "gateway";
  process.env["EMBEDDING_PROVIDER"] = "gateway";
  process.env["GATEWAY_URL"] = "https://gateway.invalid/v1";
  process.env["GATEWAY_API_KEY"] = "test-key-not-a-credential";
  process.env["EMBEDDING_MODEL"] = "hf:nomic-ai/nomic-embed-text-v1.5";
  process.env["EMBEDDING_DIM"] = "768";
  process.env["EXTRACTION_MODEL"] = "hf:deepseek-ai/DeepSeek-V4.1-Flash-1017";
  delete process.env["TYPESAFE_API_KEY"];
});

import { sql } from "drizzle-orm";

import { recordAcceptance } from "../../core/lint/finding-acceptances.js";
import type { KgIdentifiedFinding } from "../../core/lint/findings.js";
import { readFindingsOnTransaction } from "../../core/lint/findings-on-transaction.js";
import { lintKgStack } from "../../core/lint/lint-stack.js";
import {
  createStack,
  database,
  deleteFixtureRows,
  skipReason,
  useDomainPrefix,
} from "../ingest-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";

useDomainPrefix("findings-on-tx");

/**
 * The findings the gate would see, read on a transaction THIS FILE opens as the caller.
 *
 * `withFixtureTenant` is the existing fixture tenant binding, not a second one: it hands the
 * callback one transaction with `app.stack_id` already set, which is the shape every production
 * caller of the read has.
 *
 * @param stackId - The Stack to read.
 * @returns The accepted-filtered findings, in the lint's own order.
 */
async function readAsCaller(stackId: string): Promise<readonly KgIdentifiedFinding[]> {
  return withFixtureTenant(database(), { stackId }, (tx) =>
    readFindingsOnTransaction(tx, stackId),
  );
}

/**
 * The raw lint's findings, unfiltered, on a transaction of its own.
 *
 * The control half: it proves that a finding the caller-transaction read does not report is still
 * produced by the rule, so its absence is the acceptance filter and not a row that disappeared.
 *
 * @param stackId - The Stack to lint.
 * @returns Every finding the rules produced.
 */
async function rawFindings(stackId: string): Promise<readonly KgIdentifiedFinding[]> {
  return withFixtureTenant(database(), { stackId }, async (tx) => {
    const result = await lintKgStack(tx, stackId);
    return result.findings;
  });
}

beforeEach(async () => {
  await deleteFixtureRows();
});

afterEach(async () => {
  await deleteFixtureRows();
});

describe.skipIf(skipReason !== false)("findings read on a transaction the caller owns (S1.2)", () => {
  it("sees a row only that transaction can see, and still drops an accepted finding", async () => {
    const stackId = await createStack();
    // Nothing written yet: an empty answer here is what makes the later one about the write.
    expect(await readAsCaller(stackId)).toEqual([]);

    const observed = await withFixtureTenant(database(), { stackId }, async (tx) => {
      await tx.execute(
        sql`insert into ontology_entities (stack_id, name, type)
            values (${stackId}, 'Ledger', 'SYSTEM')`,
      );
      const inside = await readFindingsOnTransaction(tx, stackId);
      // A DIFFERENT connection, while the write above is still uncommitted.
      const fromAnotherConnection = await readAsCaller(stackId);
      return { inside, fromAnotherConnection };
    });

    // The read joined the caller's transaction: one orphan, from a real rule over the real row.
    expect(observed.inside.map((finding) => finding.rule)).toEqual(["kg.orphan-entity"]);
    // And nothing else can see that row yet, which is the visibility the compile needs.
    expect(observed.fromAnotherConnection).toEqual([]);

    // After the commit the row is durable, so the empty answer above was visibility only.
    expect((await readAsCaller(stackId)).map((finding) => finding.rule)).toEqual([
      "kg.orphan-entity",
    ]);

    // The S2.2 parity half: the accepted-id filter runs BELOW the read, so a human's decision
    // still removes the finding from what the gate would judge.
    const finding = observed.inside[0];
    if (finding === undefined) throw new Error("the linter reported no finding to accept");
    await recordAcceptance(database(), {
      stackId,
      findingId: finding.id,
      rule: finding.rule,
    });
    expect(await readAsCaller(stackId)).toEqual([]);
    // Same rows, one stored decision apart: the rule still produces the finding it produced.
    expect((await rawFindings(stackId)).map((candidate) => candidate.id)).toEqual([finding.id]);
  });
});
