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
import { sql } from "drizzle-orm";
import { createEventStore } from "@repo/foundation/graph-events";

import { contradictionEvidenceFingerprint } from "../core/lint/contradiction-evidence.js";
import {
  persistContradictionFindings,
} from "../core/lint/contradiction-store.js";
import type { ContradictionFindingInput } from "../core/lint/contradiction-store.js";
import { KG_PROSE_CONTRADICTION_RULE } from "../core/lint/prose-contradiction-rule.js";
import {
  consolidateEntityRows,
  consolidateRelationshipRowsDetailed,
  registerDocumentRow,
} from "../core/document-consolidation.js";
import { edge, node } from "../core/kg-events/shadow-emission-harness.js";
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

/** The prose finding the prose-refute cases resolve. */
const PROSE_FINDING: ContradictionFindingInput = {
  ...FINDING,
  id: "kgf:2222222222222222",
  rule: KG_PROSE_CONTRADICTION_RULE,
  severity: "warning",
  threat: "MEDIUM",
  class: "prose",
  subject: '["policy",7,"notes.md",5,6,"b023d6f70e6d62a4"]',
  message: "The claim at policy:7 contradicts the cited notes.md lines 5-6.",
  confidence: 0.86,
  classification: "contradicted",
  severityBand: "moderate",
  explanation: "contradicted: severity band moderate",
  prose: {
    documentId: null, page: "policy", line: 7,
    claim: "The rule holds.", citation: "notes.md:5-6", fragment: "alpha\nbeta",
  },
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

/** The ground every accepted refutation states. */
const GROUND = { reason: "a newer source contradicts this edge", actor: "reviewer@example.test" };

/** A second affected side no live edge carries, for the two-sided refusal cases. */
const OTHER_SIDE = "88888888-8888-4888-8888-888888888888";

/** One live edge this suite refutes, and the document it came from. */
interface SeededEdge {
  readonly documentId: string;
  readonly edgeId: string;
}

/** Seed one live edge through the real consolidation pass, answering its row id. */
async function seedEdge(fixture: KgAxisFixture): Promise<SeededEdge> {
  return await fixture.db.transaction(async (tx) => {
    const documentId = await registerDocumentRow(tx, {
      stackId: fixture.stackId,
      source: `kg-refute-mcp/${fixture.stackId}/doc.md`,
      body: "the body",
      title: "doc.md",
    });
    const nodes = [node("Alpha"), node("Beta")];
    const names = await consolidateEntityRows(tx, fixture.stackId, documentId, nodes);
    const claims = [edge("Alpha", "Beta", "RELATES_TO", { polarity: "positive", modality: "asserted" })];
    await consolidateRelationshipRowsDetailed(tx, fixture.stackId, claims, names);
    const found = await tx.execute<{ id: string }>(sql`
      select id from ontology_relationships where stack_id = ${fixture.stackId}`);
    return { documentId, edgeId: found.at(0)?.id ?? "" };
  });
}

/** Store one finding through the real write path, with its document and affected rows. */
async function seedFinding(
  fixture: KgAxisFixture,
  finding: ContradictionFindingInput,
  documentId: string,
): Promise<void> {
  await fixture.db.transaction(async (tx) => {
    await persistContradictionFindings(
      tx,
      fixture.stackId,
      [finding],
      fingerprint(fixture.stackId),
      documentId,
    );
  });
}

/** Ask the resolver through the connected client with an arbitrary argument record. */
async function callResolve(client: Client, args: Record<string, unknown>): Promise<Answer> {
  return payloadOf(await client.callTool({ name: "resolve_contradiction", arguments: args })) as Answer;
}

/** Seed one live edge with a one-sided finding, then connect a client the tool answers through. */
async function connectRefuteClient(
  fixture: KgAxisFixture,
  slug: string,
): Promise<{ readonly client: Client; readonly edgeId: string; readonly close: () => Promise<void> }> {
  const { edgeId, documentId } = await seedEdge(fixture);
  const affectedRows = [{ kind: "relationship" as const, rowId: edgeId }];
  await seedFinding(fixture, { ...FINDING, threat: "MEDIUM", affectedRows }, documentId);
  const mcp = await connectMcpClient({ database: fixture.db }, slug);
  return { client: mcp.client, edgeId, close: async () => await mcp.close() };
}

describe("refuting a finding through the tool", () => {
  it("retires the single relationship side and answers with refutedRelationshipIds", async () => {
    await withKgAxisFixture("mcp-refute-one-side", async (fixture) => {
      const { client, edgeId, close } = await connectRefuteClient(fixture, "mcp-refute-one-side");
      try {
        const answer = await callResolve(client, {
          stackId: fixture.stackId,
          findingId: FINDING.id,
          status: "refuted",
          ...GROUND,
        });
        expect(answer["outcome"]).toBe("resolved");
        expect(answer["status"]).toBe("refuted");
        expect(answer["refutedRelationshipIds"]).toEqual([edgeId]);
        const rows = await servedRows(client, fixture.stackId);
        expect(rows[0]?.["status"]).toBe("refuted");
        const log = await createEventStore(fixture.db).readFrom<Record<string, unknown>>(
          fixture.stackId,
          "kg",
          "0",
        );
        expect(log.filter((entry) => entry.eventType === "EdgeRetired")).toHaveLength(1);
        expect(log.filter((entry) => entry.eventType === "ResolutionRecorded")).toHaveLength(1);
      } finally {
        await close();
      }
    });
  });
});

describe("the domain refusals of a refutation through the tool", () => {
  it("refuses the domain cases as payloads with isError unset, changing nothing", async () => {
    await withKgAxisFixture("mcp-refute-refusals", async (fixture) => {
      const { edgeId, documentId } = await seedEdge(fixture);
      const affectedRows = [
        { kind: "relationship" as const, rowId: edgeId },
        { kind: "relationship" as const, rowId: OTHER_SIDE },
      ];
      await seedFinding(fixture, { ...FINDING, threat: "MEDIUM", affectedRows }, documentId);
      const mcp = await connectMcpClient({ database: fixture.db }, "mcp-refute-refusals");
      try {
        const base = { stackId: fixture.stackId, findingId: FINDING.id, status: "refuted", ...GROUND };
        const omitted = await mcp.client.callTool({ name: "resolve_contradiction", arguments: base });
        expect(omitted.isError).toBeUndefined();
        expect(payloadOf(omitted)).toMatchObject({
          outcome: "refused",
          reason: "refuted_by_required",
          status: "reported",
          resolvedAt: null,
        });
        const foreign = await callResolve(mcp.client, {
          ...base,
          refutedBy: ["99999999-9999-4999-8999-999999999999"],
        });
        expect(foreign["outcome"]).toBe("refused");
        expect(foreign["reason"]).toBe("not_an_affected_relationship");
        expect(String(foreign["message"])).toContain("not_an_affected_relationship");
        const rows = await servedRows(mcp.client, fixture.stackId);
        expect(rows[0]?.["status"]).toBe("reported");
        expect(rows[0]?.["refutedRelationshipIds"]).toEqual([]);
      } finally {
        await mcp.close();
      }
    });
  });
});

describe("refuting a finding with no relationship affected row", () => {
  it("refuses no_refutable_claim as a payload with isError unset", async () => {
    await withKgAxisFixture("mcp-refute-no-claim", async (fixture) => {
      const { documentId } = await seedEdge(fixture);
      const affectedRows = [{ kind: "entity" as const, rowId: "66666666-6666-4666-8666-666666666666" }];
      await seedFinding(fixture, { ...FINDING, threat: "MEDIUM", affectedRows }, documentId);
      const mcp = await connectMcpClient({ database: fixture.db }, "mcp-refute-no-claim");
      try {
        const answer = await callResolve(mcp.client, {
          stackId: fixture.stackId,
          findingId: FINDING.id,
          status: "refuted",
          ...GROUND,
        });
        expect(answer["outcome"]).toBe("refused");
        expect(answer["reason"]).toBe("no_refutable_claim");
        expect(String(answer["message"])).toContain("no_refutable_claim");
      } finally {
        await mcp.close();
      }
    });
  });
});

describe("the refuted argument boundary on MCP", () => {
  it("refuses missing or blank reason/actor and malformed refutedBy as error results", async () => {
    await withKgAxisFixture("mcp-refute-args", async (fixture) => {
      const { client, close } = await connectRefuteClient(fixture, "mcp-refute-args");
      try {
        const base = { stackId: fixture.stackId, findingId: FINDING.id, status: "refuted" };
        const calls: readonly (readonly [Record<string, unknown>, string])[] = [
          [{ ...base, actor: GROUND.actor }, "'reason' must be provided."],
          [{ ...base, reason: "  ", actor: GROUND.actor }, "'reason' must not be blank."],
          [{ ...base, reason: GROUND.reason }, "'actor' must be provided."],
          [{ ...base, reason: GROUND.reason, actor: " " }, "'actor' must not be blank."],
          [{ ...base, ...GROUND, refutedBy: "nope" }, "'refutedBy' must be an array."],
          [{ ...base, ...GROUND, refutedBy: [7] }, "'refutedBy' must contain only strings."],
        ];
        for (const [call, expected] of calls) {
          const answer = await client.callTool({ name: "resolve_contradiction", arguments: call });
          expect(answer.isError).toBe(true);
          expect(textOf(answer)).toContain(expected);
        }
        const rows = await servedRows(client, fixture.stackId);
        expect(rows[0]?.["status"]).toBe("reported");
        expect(rows[0]?.["resolvedAt"]).toBeNull();
      } finally {
        await close();
      }
    });
  });
});

/** Store the prose finding through the real write path. */
async function seedProseFinding(fixture: KgAxisFixture): Promise<void> {
  await fixture.db.transaction((tx) =>
    persistContradictionFindings(tx, fixture.stackId, [PROSE_FINDING], fingerprint(fixture.stackId)),
  );
}

/** Every event type the Stack's log holds, in log order. */
async function eventTypesOf(fixture: KgAxisFixture): Promise<readonly string[]> {
  const entries = await createEventStore(fixture.db).readFrom<Record<string, unknown>>(fixture.stackId, "kg", "0");
  return entries.map((entry) => entry.eventType);
}

describe("refuting a prose finding through the tool", () => {
  it("records the finding-level verdict with no event and the 8 keys in order", async () => {
    await withKgAxisFixture("mcp-refute-prose", async (fixture) => {
      await seedProseFinding(fixture);
      const mcp = await connectMcpClient({ database: fixture.db }, "mcp-refute-prose");
      try {
        const answer = await callResolve(mcp.client, {
          stackId: fixture.stackId,
          findingId: PROSE_FINDING.id,
          status: "refuted",
          ...GROUND,
          refutedBy: [],
        });
        expect(Object.keys(answer)).toEqual(["outcome", "findingId", "status", "reason", "resolvedAt", "message", "refutedRelationshipIds", "refutedSourceDocumentIds"]);
        expect(answer["outcome"]).toBe("resolved");
        expect(answer["status"]).toBe("refuted");
        expect(answer["refutedRelationshipIds"]).toEqual([]);
        expect(answer["refutedSourceDocumentIds"]).toEqual([]);
        const rows = await servedRows(mcp.client, fixture.stackId);
        expect(rows[0]?.["status"]).toBe("refuted");
        expect(rows[0]?.["resolvedAt"]).toBe(answer["resolvedAt"]);
        expect(Object.keys(rows[0] ?? {}).slice(-1)).toEqual(["prose"]);
        const events = await eventTypesOf(fixture);
        expect(
          events.filter((type) => type === "ResolutionRecorded" || type === "EdgeRetired"),
        ).toEqual([]);
      } finally {
        await mcp.close();
      }
    });
  });
});

describe("a non-empty refutedBy on a prose finding through the tool", () => {
  it("refuses not_an_affected_relationship and keeps the row reported", async () => {
    await withKgAxisFixture("mcp-refute-prose-refutedby", async (fixture) => {
      await seedProseFinding(fixture);
      const mcp = await connectMcpClient({ database: fixture.db }, "mcp-refute-prose-refutedby");
      try {
        const answer = await callResolve(mcp.client, {
          stackId: fixture.stackId,
          findingId: PROSE_FINDING.id,
          status: "refuted",
          ...GROUND,
          refutedBy: ["99999999-9999-4999-8999-999999999999"],
        });
        expect(answer["outcome"]).toBe("refused");
        expect(answer["reason"]).toBe("not_an_affected_relationship");
        expect(answer["status"]).toBe("reported");
        const rows = await servedRows(mcp.client, fixture.stackId);
        expect(rows[0]?.["status"]).toBe("reported");
        expect(rows[0]?.["resolvedAt"]).toBeNull();
      } finally {
        await mcp.close();
      }
    });
  });
});
