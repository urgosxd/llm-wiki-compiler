/**
 * @file packages/llmwiki-kg/ts/src/mcp/accept-finding-ambiguous.test.ts
 * @description S2, S3, S4: an orphan-entity finding whose subject is a name MORE THAN ONE row of
 * the Stack carries is accept-capable, and the acceptance names the occurrence it covers.
 *
 * ## Why this case is the one that had no exit
 *
 * `kg.orphan-entity` is the only row-anchored rule (`accept-finding.ts`'s `RULE_ANCHORS`), so it is
 * the only rule whose subject could ever be counted against stored rows. Two rows of one Stack may
 * carry one name, because the schema's only uniqueness is the identity key (`db/schema.sql`, the
 * `unique_identity_per_stack` block that replaced `unique_name_per_stack`), and a homonym pair that
 * nothing links produces TWO orphan findings — so a human holding one of them could not close it.
 * These cases pin the answer that replaced that dead end.
 *
 * ## Why the acceptance is about the FINDING and never about a row
 *
 * `deriveFindingId` hashes `[stackId, rule, class, subject, message, occurrence]`
 * (`core/lint/finding-id.ts`), so two same-named orphan findings already carry two ids: each id
 * names one occurrence, and the store is keyed by that id. Nothing here picks a row, and no rule
 * message, class or subject changes — so no stored acceptance is orphaned by this unit. The
 * consequence is stated as a case: an acceptance covers ONE occurrence, and the sibling finding of
 * the same name stays reported and unaccepted. That is the assertion that fails the day somebody
 * implements acceptance by name.
 *
 * ## Why the dead end is pinned as two acceptances and not as a claim about this module's text
 *
 * The behaviour a caller cares about is not that a refusal token is absent from a file: it is that a
 * human holding a finding of a name two rows carry can CLOSE it, and close the second one too, until
 * no finding of that name is left reported. That is what the third case observes, through the two
 * tools and nothing else. A pattern over this module's source would have certified its spelling
 * while the behaviour rotted, and it would fail on a rename or a reflow of behaviour nobody changed.
 *
 * ## Why the durable half is read through `lint_kg`
 *
 * `lint_kg` drops the findings its Stack accepted (`mcp/lint-kg.ts`, which loads the stored ids and
 * filters). So "the decision was stored" is observable on the same public surface an agent uses,
 * and a second copy of the SQL the sibling suite already runs for that purpose would be a fixture
 * kept true in two places. Every assertion here therefore goes through the two tools and never
 * through the store.
 *
 * ## Where the case that asserted the dead end went
 *
 * `accept-finding.test.ts` used to hold the same fixture with the OPPOSITE expectation — `refused`
 * with `subject_ambiguous` and nothing written. Coverage of that fixture is not deleted, it is
 * REPLACED by the first case below: the same two rows, the same two identity keys, now accepted and
 * pinned to the exact sentence the answer carries.
 */
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { describe, expect, it } from "vitest";

import { KG_ORPHAN_ENTITY_RULE } from "../core/lint/orphan-entity.js";
import { connectMcpClient, payloadOf } from "../mcp-harness.js";
import { withKgAxisFixture, type KgAxisFixture } from "../testing/kg-axis-suite.js";

/** The name this suite's client announces, so a server log names the suite that connected. */
const CLIENT_NAME = "accept-finding-ambiguous-test-client";

/** The name both rows carry: a homonym pair, disambiguated by identity key and not by spelling. */
const SHARED_NAME = "Jordan";

/** One served finding, narrowed to the fields these cases read. */
interface ServedFinding {
  readonly rule: string;
  readonly subject: string;
  readonly id: string;
}

/** The `lint_kg` payload as this file reads it. */
interface Report {
  readonly findings: readonly ServedFinding[];
}

/** The answer the tool gives, as this file reads it — a refusal or an acceptance, one shape. */
interface Answer {
  readonly outcome: string;
  readonly findingId: string;
  readonly rule: string | null;
  readonly reason: string;
  readonly findingCount: number;
  readonly acceptedCount: number;
  readonly message: string;
}

/** The `lint_kg` report for one Stack, read through the surface an agent would use. */
async function reportOf(client: Client, stackId: string): Promise<Report> {
  return payloadOf(await client.callTool({ name: "lint_kg", arguments: { stackId } })) as Report;
}

/** Ask `accept_finding` for one id's acceptance, as an agent asks for it. */
async function answerFor(
  client: Client,
  stackId: string,
  findingId: string,
): Promise<Answer> {
  return payloadOf(
    await client.callTool({ name: "accept_finding", arguments: { stackId, findingId } }),
  ) as Answer;
}

/** Every orphan finding a report carries, in the report's own order. */
function orphanFindings(report: Report): readonly ServedFinding[] {
  return report.findings.filter((finding) => finding.rule === KG_ORPHAN_ENTITY_RULE);
}

/** The two orphan ids of the shared name, refusing a report that does not carry exactly two. */
function sameNamePair(report: Report): readonly [ServedFinding, ServedFinding] {
  const orphans = orphanFindings(report);
  expect(orphans.map((finding) => finding.subject)).toEqual([SHARED_NAME, SHARED_NAME]);
  const [first, second] = orphans;
  if (first === undefined || second === undefined) throw new Error("the report carries no pair");
  return [first, second];
}

/**
 * Store the homonym pair this suite is about, and connect a client to the fixture.
 *
 * Two rows, one name, two identity keys — the same seed the replaced case used, because the schema
 * permits exactly that and nothing links either row to anything.
 *
 * @param name - The fixture name, unique per case so two cases never share stored rows.
 * @param body - The case, handed the connected client and the fixture it reads.
 */
async function withHomonymPair(
  name: string,
  body: (context: { readonly client: Client; readonly fixture: KgAxisFixture }) => Promise<void>,
): Promise<void> {
  await withKgAxisFixture(name, async (fixture) => {
    await fixture.namedEntities([
      { name: SHARED_NAME, type: "SYSTEM", identityKey: "jordan-one" },
      { name: SHARED_NAME, type: "SYSTEM", identityKey: "jordan-two" },
    ]);
    const mcp = await connectMcpClient({ database: fixture.db }, CLIENT_NAME);
    try {
      await body({ client: mcp.client, fixture });
    } finally {
      await mcp.close();
    }
  });
}

describe("accept_finding — a name two rows carry is accepted, and covers one occurrence (S2, S4)", () => {
  it("accepts the pair's finding, counts one acceptance, and says which occurrence it covers", async () => {
    await withHomonymPair("accept-ambiguous-accepted", async ({ client, fixture }) => {
      const [first] = sameNamePair(await reportOf(client, fixture.stackId));
      const answer = await answerFor(client, fixture.stackId, first.id);

      // S4: the answer no longer claims the decision cannot be made — it states what it covers.
      const expected =
        'kg.orphan-entity names the entity "Jordan", which 2 rows of this Stack carry; this' +
        " acceptance covers only the occurrence this finding names, not every row of that name";
      expect(answer.message).toBe(expected);
      expect(answer.outcome).toBe("accepted");
      expect(answer.reason).toBe("accepted");
      expect(answer.rule).toBe(KG_ORPHAN_ENTITY_RULE);
      expect(answer.findingId).toBe(first.id);
      expect(answer.acceptedCount).toBe(1);
    });
  });
});

describe("accept_finding — acceptance covers one occurrence, never the name (S3)", () => {
  it("leaves the other same-named orphan reported and unaccepted", async () => {
    await withHomonymPair("accept-ambiguous-sibling", async ({ client, fixture }) => {
      const [first, second] = sameNamePair(await reportOf(client, fixture.stackId));
      expect((await answerFor(client, fixture.stackId, first.id)).outcome).toBe("accepted");

      // The read-back: `lint_kg` drops what this Stack accepted, so what survives is exactly the
      // sibling — same name, still reported, still unaccepted. Acceptance by NAME fails here.
      const remaining = orphanFindings(await reportOf(client, fixture.stackId));
      expect(remaining.map((finding) => finding.id)).toEqual([second.id]);
      expect(remaining.map((finding) => finding.subject)).toEqual([SHARED_NAME]);

      // And the sibling is a second decision, not a row this one already covered.
      const sibling = await answerFor(client, fixture.stackId, second.id);
      expect(sibling.outcome).toBe("accepted");
      expect(sibling.acceptedCount).toBe(2);
      expect(orphanFindings(await reportOf(client, fixture.stackId))).toEqual([]);
    });
  });
});

describe("accept_finding — a name two rows carry is closed occurrence by occurrence (S2, S3)", () => {
  it("closes both occurrences of the shared name, and leaves none of them reported", async () => {
    await withHomonymPair("accept-ambiguous-pair-closed", async ({ client, fixture }) => {
      // The premise the rest of the case rests on: ONE name, TWO served occurrences of it.
      const [first, second] = sameNamePair(await reportOf(client, fixture.stackId));

      const firstDecision = await answerFor(client, fixture.stackId, first.id);
      expect(firstDecision.outcome).toBe("accepted");
      expect(firstDecision.findingId).toBe(first.id);
      expect(firstDecision.acceptedCount).toBe(1);

      // Half closed, and the name is NOT closed: what survives is the occurrence nobody decided.
      const afterFirst = orphanFindings(await reportOf(client, fixture.stackId));
      expect(afterFirst.map((finding) => finding.subject)).toEqual([SHARED_NAME]);
      expect(afterFirst.map((finding) => finding.id)).toEqual([second.id]);

      // The second decision closes the name: the pair is fully closable, one occurrence per call.
      const secondDecision = await answerFor(client, fixture.stackId, second.id);
      expect(secondDecision.outcome).toBe("accepted");
      expect(secondDecision.findingId).toBe(second.id);
      expect(secondDecision.acceptedCount).toBe(2);
      expect(orphanFindings(await reportOf(client, fixture.stackId))).toEqual([]);
    });
  });
});
