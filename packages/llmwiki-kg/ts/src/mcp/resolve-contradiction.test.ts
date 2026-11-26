/**
 * @file packages/llmwiki-kg/ts/src/mcp/resolve-contradiction.test.ts
 * @description S6: `resolve_contradiction` records a verdict about a STORED finding, and refuses
 * the three requests it cannot record.
 *
 * ## Why the reader is the witness for every write
 *
 * A resolution is a change to a row, and the only surface that says what a row holds is
 * `list_contradictions`. So each case writes through the tool and then asks the READER what the row
 * carries — never the tool's own echo — and the refusals assert the reader as well, because "wrote
 * nothing" is a claim about the table and not about the answer.
 *
 * ## Why a stored row is seeded instead of a compiled graph
 *
 * These cases are about the resolver's four outcomes, not about the engine that judged the finding:
 * the row comes from the real write path (`persistContradictionFindings`), which is the same path a
 * compile takes, so nothing is hand-inserted and nothing depends on a billed call.
 */
import { describe, expect, it } from "vitest";

import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { contradictionEvidenceFingerprint } from "../core/lint/contradiction-evidence.js";
import {
  persistContradictionFindings,
} from "../core/lint/contradiction-store.js";
import type { ContradictionFindingInput } from "../core/lint/contradiction-store.js";
import { connectMcpClient, payloadOf, textOf } from "../mcp-harness.js";
import { withKgAxisFixture, type KgAxisFixture } from "../testing/kg-axis-suite.js";

/** The stored finding every case resolves. */
const FINDING: ContradictionFindingInput = {
  id: "kgf:0123456789abcdef",
  rule: "kg.semantic-contradiction",
  severity: "error",
  threat: "HIGH",
  tier: "provider-judgement",
  class: "relationship",
  subject: "USES",
  message: "USES carries two values the assessor judged contradictory.",
};

/** A well-formed `kgf:` id no row of the fixture carries. */
const ABSENT_FINDING = "kgf:0000000000000000";

/** One tool answer, as these cases read it: the resolver's payload, keys checked by the case. */
type Answer = Record<string, unknown>;

/** The evidence reference the store records beside the row. */
function fingerprint(stackId: string): string {
  return contradictionEvidenceFingerprint({
    stackId,
    touchedEntityIds: ["66666666-6666-4666-8666-666666666666"],
    writtenRelationships: 1,
  });
}

/** Store the one finding through the real write path. */
async function seed(fixture: KgAxisFixture): Promise<void> {
  await fixture.db.transaction(async (tx) => {
    await persistContradictionFindings(tx, fixture.stackId, [FINDING], fingerprint(fixture.stackId));
  });
}

/**
 * One case, on a fixture Stack that already holds the finding: seed, connect, work, close.
 *
 * The teardown is here rather than in each case so a case states only the fact it asserts — and so
 * a case that fails mid-way still closes the client, which is what keeps a failed assertion from
 * leaking a server into the next file.
 *
 * @param slug - The fixture's slug, which names its database rows.
 * @param work - What the case does with the connected client and the Stack.
 */
async function withResolver(
  slug: string,
  work: (client: Client, fixture: KgAxisFixture) => Promise<void>,
): Promise<void> {
  await withKgAxisFixture(slug, async (fixture) => {
    await seed(fixture);
    const mcp = await connectMcpClient({ database: fixture.db }, slug);
    try {
      await work(mcp.client, fixture);
    } finally {
      await mcp.close();
    }
  });
}

/** Ask the resolver, over the real MCP transport. */
async function resolveOverMcp(
  client: Client,
  stackId: string,
  status: string,
  findingId = FINDING.id,
): Promise<Answer> {
  return payloadOf(
    await client.callTool({
      name: "resolve_contradiction",
      arguments: { stackId, findingId, status },
    }),
  ) as Answer;
}

/** What the reader says one Stack holds, over the same transport. */
async function servedRows(
  client: Client,
  stackId: string,
): Promise<ReadonlyArray<Record<string, unknown>>> {
  return payloadOf(
    await client.callTool({ name: "list_contradictions", arguments: { stackId } }),
  ) as ReadonlyArray<Record<string, unknown>>;
}

describe("the verdict a resolution records", () => {
  it("reports the new status, and the reader serves it with the instant it was resolved", async () => {
    await withResolver("contradiction-resolve-recorded", async (client, fixture) => {
      const answer = await resolveOverMcp(client, fixture.stackId, "mark_disputed");
      expect(answer["outcome"]).toBe("resolved");
      expect(answer["reason"]).toBe("resolved");
      expect(answer["findingId"]).toBe(FINDING.id);
      expect(answer["status"]).toBe("mark_disputed");
      expect(String(answer["resolvedAt"])).toMatch(/^\d{4}-\d{2}-\d{2}T/);

      const rows = await servedRows(client, fixture.stackId);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.["status"]).toBe("mark_disputed");
      expect(rows[0]?.["resolvedAt"]).toBe(answer["resolvedAt"]);
    });
  });
});

describe("the refusals about the row a call names", () => {
  it("refuses an id no finding carries, in its own words, and writes nothing", async () => {
    await withResolver("contradiction-resolve-absent", async (client, fixture) => {
      const answer = await resolveOverMcp(client, fixture.stackId, "keep_both", ABSENT_FINDING);
      expect(answer["outcome"]).toBe("refused");
      expect(answer["reason"]).toBe("finding_not_found");
      expect(answer["message"]).toBe(`Finding '${ABSENT_FINDING}' not found`);

      const rows = await servedRows(client, fixture.stackId);
      expect(rows.map((row) => row["status"])).toEqual(["reported"]);
      expect(rows[0]?.["resolvedAt"]).toBeNull();
    });
  });

  it("refuses a second resolution with its own message, keeping the first verdict", async () => {
    await withResolver("contradiction-resolve-twice", async (client, fixture) => {
      const first = await resolveOverMcp(client, fixture.stackId, "keep_both");
      const second = await resolveOverMcp(client, fixture.stackId, "human_review");
      expect(second["outcome"]).toBe("refused");
      expect(second["reason"]).toBe("already_resolved");
      expect(second["message"]).toBe(`Finding '${FINDING.id}' is already resolved as keep_both`);
      expect(second["message"]).not.toBe(first["message"]);

      const rows = await servedRows(client, fixture.stackId);
      expect(rows[0]?.["status"]).toBe("keep_both");
      expect(rows[0]?.["resolvedAt"]).toBe(first["resolvedAt"]);
    });
  });
});

describe("the vocabulary, enforced where the argument arrives", () => {
  it("refuses a status outside it, naming the values, and writes nothing", async () => {
    await withResolver("contradiction-resolve-status", async (client, fixture) => {
      const answer = await client.callTool({
        name: "resolve_contradiction",
        arguments: { stackId: fixture.stackId, findingId: FINDING.id, status: "accepted" },
      });
      expect(answer.isError).toBe(true);
      // The vocabulary travels in the refusal, so a caller learns the members without a second
      // question — and `reported` is absent on purpose: it is the state BEFORE any verdict.
      expect(textOf(answer)).toContain("human_review");
      expect(textOf(answer)).toContain("reject_claim");
      expect(textOf(answer)).not.toContain("reported");

      const rows = await servedRows(client, fixture.stackId);
      expect(rows[0]?.["status"]).toBe("reported");
      expect(rows[0]?.["resolvedAt"]).toBeNull();
    });
  });
});
