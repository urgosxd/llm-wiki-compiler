/**
 * @file packages/llmwiki-kg/ts/src/mcp/contradiction-blocks.test.ts
 * @description S4 and S5: the two tools that answer a quarantine block — the OPEN listing a human
 * works from, and the one-way transition that closes it by APPENDING a resolution event.
 *
 * ## Why the listing is the witness, not the resolver's echo
 *
 * A resolution is a change to a row, so every case writes through `resolve_contradiction_block` and
 * then asks `list_contradiction_blocks` what the row now holds. A tool that echoed its own request
 * would pass while the table disagreed. The READ is also how D5 is stated: the block leaves the
 * OPEN listing and stays readable as the verdict it was given.
 *
 * ## Why the LOG is the second witness (S5, Q4)
 *
 * The answer IS the resolution event: one act, one record. So every case that answers a block also
 * reads the Stack's log and asserts what the appended `ResolutionRecorded` event carries — the pair
 * the finding named, the decision, the reason, the actor and the instant — and that a refused call
 * appended nothing.
 *
 * ## Why a second resolution is a case of its own
 *
 * `open` is the only state a resolution may leave, and a second call is the one request that could
 * silently overwrite a decision nobody can reconstruct. So it is asserted separately, and the FIRST
 * decision — its status and its instant — is read back afterwards, beside the log it must not grow.
 *
 * ## Why one Stack is never asked for another's rows
 *
 * Both tables are tenant-scoped, and the failure a missing `where stack_id` produces is a
 * cross-tenant read that looks like a working listing. The isolation case stores the SAME finding id
 * on two Stacks, so a listing that ignored the Stack would answer two tokens instead of one.
 */
import { describe, expect, it } from "vitest";

import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { createEventStore } from "@repo/foundation/graph-events";
import type { StoredEvent } from "@repo/foundation/graph-events";

import type { AffectedRowInput } from "../core/contradiction/affected-rows.js";
import { contradictionEvidenceFingerprint } from "../core/lint/contradiction-evidence.js";
import { persistContradictionFindings } from "../core/lint/contradiction-store.js";
import type { ContradictionFindingInput } from "../core/lint/contradiction-store.js";
import { connectMcpClient, payloadOf, textOf } from "../mcp-harness.js";
import { kgAxisStack, withKgAxisFixture } from "../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../testing/kg-axis-suite.js";

/** The two relationship rows the stored finding names; its block is answerable over them. */
const EDGE_ROWS: readonly AffectedRowInput[] = [
  { kind: "relationship", rowId: "55555555-5555-4555-8555-555555555551" },
  { kind: "relationship", rowId: "55555555-5555-4555-8555-555555555552" },
];

/** The one entity row a node finding names: a HIGH entity finding is answerable too (S5). */
const ENTITY_ROWS: readonly AffectedRowInput[] = [
  { kind: "entity", rowId: "77777777-7777-4777-8777-777777777777" },
];

/** The sides a resolution event records for each population, as the affected rows spell them. */
const EDGE_SIDES = EDGE_ROWS.map((row) => ({ rowKind: row.kind, rowId: row.rowId }));
const ENTITY_SIDES = ENTITY_ROWS.map((row) => ({ rowKind: row.kind, rowId: row.rowId }));

/** The stored finding every case seeds; its threat is what opens a block. */
const FINDING: ContradictionFindingInput = {
  id: "kgf:0123456789abcdef",
  rule: "kg.semantic-contradiction",
  severity: "error",
  threat: "HIGH",
  tier: "provider-judgement",
  class: "relationship",
  subject: "USES",
  message: "USES carries two values the assessor judged contradictory.",
  affectedRows: EDGE_ROWS,
};

/** A second finding naming ONE entity row, for the one-side case. */
const ENTITY_FINDING: ContradictionFindingInput = {
  id: "kgf:fedcba9876543210",
  rule: "kg.semantic-type-mismatch",
  severity: "error",
  threat: "HIGH",
  tier: "provider-judgement",
  class: "entity",
  subject: "Gateway",
  message: "Gateway is declared as two classes at once.",
  affectedRows: ENTITY_ROWS,
};

/** The reason and actor every well-formed answer carries; distinct per verdict where useful. */
const JUSTIFIED_REASON = "the two values describe different periods";
const REJECTED_REASON = "the pair is a real conflict, fix the second assertion";
const ACTOR = "ana@example.test";

/** A token-shaped id no block carries. */
const UNKNOWN_TOKEN = "res_00000000000000000000000000000000";

/** One block as a case reads it. */
type Block = Record<string, unknown>;

/** One tool answer, as a case reads it. */
type Answer = Record<string, unknown>;

/** The evidence reference the store records beside the row. */
function fingerprint(stackId: string): string {
  return contradictionEvidenceFingerprint({
    stackId,
    touchedEntityIds: ["66666666-6666-4666-8666-666666666666"],
    writtenRelationships: 1,
  });
}

/** Store findings through the real write path, which opens the blocks of the grave ones. */
async function seedFindings(
  fixture: KgAxisFixture,
  findings: readonly ContradictionFindingInput[],
): Promise<void> {
  await fixture.db.transaction(async (tx) => {
    await persistContradictionFindings(tx, fixture.stackId, findings, fingerprint(fixture.stackId));
  });
}

/** Every `ResolutionRecorded` event in one Stack's log, read from the event store. */
async function resolutionEvents(
  fixture: KgAxisFixture,
): Promise<readonly StoredEvent<Record<string, unknown>>[]> {
  const events = await createEventStore(fixture.db).readFrom<Record<string, unknown>>(
    fixture.stackId,
    "kg",
    "0",
  );
  return events.filter((event) => event.eventType === "ResolutionRecorded");
}

/** The ONE `ResolutionRecorded` event a Stack's log holds, refusing zero or many. */
async function soleResolutionEvent(
  fixture: KgAxisFixture,
): Promise<StoredEvent<Record<string, unknown>>> {
  const events = await resolutionEvents(fixture);
  expect(events).toHaveLength(1);
  const [event] = events;
  if (event === undefined) throw new Error("the log carried no ResolutionRecorded event");
  return event;
}

/** One Stack's block listing, over the real MCP transport. */
async function listBlocks(client: Client, stackId: string, status?: string): Promise<Block[]> {
  const args = status === undefined ? { stackId } : { stackId, status };
  const answer = payloadOf(
    await client.callTool({ name: "list_contradiction_blocks", arguments: args }),
  );
  return answer as Block[];
}

/** The one OPEN token a seeded Stack holds. */
async function openToken(client: Client, stackId: string): Promise<string> {
  const [block] = await listBlocks(client, stackId);
  const token = block?.["token"];
  if (typeof token !== "string") throw new Error("the listing carried no open token");
  return token;
}

/** The token of the open block that holds one finding. */
async function tokenOf(client: Client, stackId: string, findingId: string): Promise<string> {
  const blocks = await listBlocks(client, stackId);
  const token = blocks.find((block) => block["findingId"] === findingId)?.["token"];
  if (typeof token !== "string") throw new Error(`no open block holds ${findingId}`);
  return token;
}

/** One resolution, over the real MCP transport. */
async function resolve(
  client: Client,
  stackId: string,
  token: string,
  resolution: string,
  reason: string,
  actor: string,
): Promise<Answer> {
  const answer = await client.callTool({
    name: "resolve_contradiction_block",
    arguments: { stackId, token, resolution, reason, actor },
  });
  return payloadOf(answer) as Answer;
}

/** One raw call, for the requests that must be refused before any write. */
async function callResolve(client: Client, args: Record<string, unknown>): Promise<unknown> {
  return client.callTool({ name: "resolve_contradiction_block", arguments: args });
}

/** Answer one open block with the suite's justified reason and actor. */
async function justify(client: Client, stackId: string, token: string): Promise<Answer> {
  return resolve(client, stackId, token, "justified", JUSTIFIED_REASON, ACTOR);
}

/** Seed one fixture Stack, connect, work, close — the teardown a failed case must also reach. */
async function withBlocks(
  slug: string,
  work: (client: Client, fixture: KgAxisFixture) => Promise<void>,
): Promise<void> {
  await withKgAxisFixture(slug, async (fixture) => {
    await seedFindings(fixture, [FINDING]);
    const mcp = await connectMcpClient({ database: fixture.db }, slug);
    try {
      await work(mcp.client, fixture);
    } finally {
      await mcp.close();
    }
  });
}

/** The block left the OPEN queue, and its status and instant are the event's own. */
async function expectDerivedFromEvent(
  client: Client,
  fixture: KgAxisFixture,
  token: string,
  event: StoredEvent<Record<string, unknown>>,
): Promise<void> {
  expect(await listBlocks(client, fixture.stackId)).toEqual([]);
  const [resolved] = await listBlocks(client, fixture.stackId, "justified");
  expect(resolved?.["token"]).toBe(token);
  expect(resolved?.["note"]).toBeNull();
  const instant = new Date(String(resolved?.["resolvedAt"])).toISOString();
  expect(instant).toBe(event.occurredAt.toISOString());
}

describe("list_contradiction_blocks serves the OPEN blocks of one Stack", () => {
  it("carries the token, the finding it holds, its status and both timestamps", async () => {
    await withBlocks("blocks-list", async (client, fixture) => {
      const blocks = await listBlocks(client, fixture.stackId);
      expect(blocks).toHaveLength(1);
      const [block] = blocks;
      const keys = ["createdAt", "findingId", "note", "resolvedAt", "stackId", "status", "token"];
      expect(Object.keys(block ?? {}).sort()).toEqual(keys.sort());
      expect(block?.["token"]).toMatch(/^res_[0-9a-f]{32}$/);
      expect(block?.["stackId"]).toBe(fixture.stackId);
      expect(block?.["findingId"]).toBe(FINDING.id);
      expect(block?.["status"]).toBe("open");
      expect(block?.["note"]).toBeNull();
      expect(block?.["resolvedAt"]).toBeNull();
      expect(typeof block?.["createdAt"]).toBe("string");
    });
  });
});

describe("the answer appends ONE resolution event and the block row derives from it", () => {
  it("records the pair, decision, reason, actor and instant, and the row follows the fold", async () => {
    await withBlocks("blocks-justify", async (client, fixture) => {
      const token = await openToken(client, fixture.stackId);
      const answer = await justify(client, fixture.stackId, token);

      expect(answer["outcome"]).toBe("resolved");
      expect(answer["status"]).toBe("justified");
      expect(answer["note"]).toBeNull();
      expect(answer["resolvedAt"]).not.toBeNull();
      const event = await soleResolutionEvent(fixture);
      expect(event.payload).toEqual({
        eventType: "ResolutionRecorded",
        findingId: FINDING.id,
        sides: EDGE_SIDES,
        decision: "justified",
        reason: JUSTIFIED_REASON,
        actor: ACTOR,
      });
      await expectDerivedFromEvent(client, fixture, token, event);
    });
  });
});

describe("one-side and two-side findings both answer", () => {
  it("answers a one-side entity finding and a two-side edge finding", async () => {
    await withKgAxisFixture("blocks-sides", async (fixture) => {
      await seedFindings(fixture, [FINDING, ENTITY_FINDING]);
      const mcp = await connectMcpClient({ database: fixture.db }, "blocks-sides");
      try {
        const entityToken = await tokenOf(mcp.client, fixture.stackId, ENTITY_FINDING.id);
        const edgeToken = await tokenOf(mcp.client, fixture.stackId, FINDING.id);
        const entity = await resolve(mcp.client, fixture.stackId, entityToken, "rejected", REJECTED_REASON, ACTOR);
        const edge = await justify(mcp.client, fixture.stackId, edgeToken);

        expect([entity["status"], edge["status"]]).toEqual(["rejected", "justified"]);
        const events = await resolutionEvents(fixture);
        expect(events).toHaveLength(2);
        const byFinding = new Map(events.map((event) => [event.payload["findingId"], event]));
        expect(byFinding.get(ENTITY_FINDING.id)?.payload["sides"]).toEqual(ENTITY_SIDES);
        expect(byFinding.get(FINDING.id)?.payload["sides"]).toEqual(EDGE_SIDES);
      } finally {
        await mcp.close();
      }
    });
  });
});

describe("a second answer is refused and appends no second event", () => {
  it("refuses it with already_resolved and leaves the log and the first verdict untouched", async () => {
    await withBlocks("blocks-second", async (client, fixture) => {
      const token = await openToken(client, fixture.stackId);
      const first = await resolve(client, fixture.stackId, token, "rejected", REJECTED_REASON, ACTOR);
      const second = await justify(client, fixture.stackId, token);

      expect(second["outcome"]).toBe("refused");
      expect(second["reason"]).toBe("already_resolved");
      expect(second["message"]).toContain("already resolved");
      const event = await soleResolutionEvent(fixture);
      expect(event.payload).toMatchObject({ decision: "rejected", reason: REJECTED_REASON, actor: ACTOR });
      const [kept] = await listBlocks(client, fixture.stackId, "rejected");
      expect(kept?.["status"]).toBe("rejected");
      expect(kept?.["note"]).toBeNull();
      expect(kept?.["resolvedAt"]).toBe(first["resolvedAt"]);
      expect(await listBlocks(client, fixture.stackId, "justified")).toEqual([]);
    });
  });
});

/** Every malformed answer this suite drives, with the field its refusal must name. */
const MALFORMED: readonly (readonly [string, Record<string, unknown>, string])[] = [
  ["no-reason", { resolution: "justified", actor: ACTOR }, "'reason' must be provided"],
  ["no-actor", { resolution: "justified", reason: JUSTIFIED_REASON }, "'actor' must be provided"],
  ["blank-reason", { resolution: "justified", reason: "   ", actor: ACTOR }, "'reason' must not be blank"],
  ["blank-actor", { resolution: "justified", reason: JUSTIFIED_REASON, actor: " " }, "'actor' must not be blank"],
  ["numeric-reason", { resolution: "justified", reason: 7, actor: ACTOR }, "'reason' must be a string"],
  ["numeric-actor", { resolution: "justified", reason: JUSTIFIED_REASON, actor: 7 }, "'actor' must be a string"],
  [
    "bad-resolution",
    { resolution: "maybe", reason: JUSTIFIED_REASON, actor: ACTOR },
    "'resolution' must be one of",
  ],
];

describe.each(MALFORMED)("a malformed answer — %s", (slug, overrides, message) => {
  it("is refused as an argument error and leaves the row and the log unchanged", async () => {
    await withBlocks(`blocks-malformed-${slug}`, async (client, fixture) => {
      const token = await openToken(client, fixture.stackId);
      const result = await callResolve(client, { stackId: fixture.stackId, token, ...overrides });

      expect((result as { isError?: boolean }).isError).toBe(true);
      expect(textOf(result)).toContain(message);
      expect(await resolutionEvents(fixture)).toEqual([]);
      const [block] = await listBlocks(client, fixture.stackId);
      expect(block?.["token"]).toBe(token);
      expect(block?.["status"]).toBe("open");
      expect(block?.["resolvedAt"]).toBeNull();
    });
  });
});

/** Two degenerate findings: one names no row, and one names three. */
const DEGENERATE: readonly (readonly [string, readonly AffectedRowInput[]])[] = [
  ["zero", []],
  [
    "three",
    [
      { kind: "entity", rowId: "88888888-8888-4888-8888-888888888881" },
      { kind: "entity", rowId: "88888888-8888-4888-8888-888888888882" },
      { kind: "entity", rowId: "88888888-8888-4888-8888-888888888883" },
    ],
  ],
];

/** Seed one degenerate finding, answer its block, and assert nothing was appended or moved. */
async function expectUnanswerable(label: string, rows: readonly AffectedRowInput[]): Promise<void> {
  const slug = `blocks-degenerate-${label}`;
  await withKgAxisFixture(slug, async (fixture) => {
    await seedFindings(fixture, [{ ...ENTITY_FINDING, affectedRows: rows }]);
    const mcp = await connectMcpClient({ database: fixture.db }, slug);
    try {
      const token = await openToken(mcp.client, fixture.stackId);
      const answer = await justify(mcp.client, fixture.stackId, token);
      expect(answer["outcome"]).toBe("refused");
      expect(answer["reason"]).toBe("unanswerable");
      expect(answer["message"]).toContain("cannot be answered");
      expect(await resolutionEvents(fixture)).toEqual([]);
      const [block] = await listBlocks(mcp.client, fixture.stackId);
      expect(block?.["status"]).toBe("open");
    } finally {
      await mcp.close();
    }
  });
}

describe.each(DEGENERATE)("a finding naming %s affected rows", (label, rows) => {
  it("is refused without appending a resolution or moving the block", async () => {
    await expectUnanswerable(label, rows);
  });
});

describe("a token no block carries is refused and appends nothing", () => {
  it("answers block_not_found and leaves the log empty", async () => {
    await withBlocks("blocks-unknown-token", async (client, fixture) => {
      const answer = await justify(client, fixture.stackId, UNKNOWN_TOKEN);

      expect(answer["outcome"]).toBe("refused");
      expect(answer["reason"]).toBe("block_not_found");
      expect(await resolutionEvents(fixture)).toEqual([]);
      expect(await listBlocks(client, fixture.stackId)).toHaveLength(1);
    });
  });
});

describe("a block belongs to its Stack and to no other", () => {
  it("never serves one Stack's block for another, even under the same finding id", async () => {
    await withKgAxisFixture("blocks-isolation", async (fixture) => {
      const other = await kgAxisStack(fixture.client, "blocks-isolation-other");
      await seedFindings(fixture, [FINDING]);
      await seedFindings(other, [FINDING]);
      const mcp = await connectMcpClient({ database: fixture.db }, "blocks-isolation");
      try {
        const mine = await listBlocks(mcp.client, fixture.stackId);
        const theirs = await listBlocks(mcp.client, other.stackId);
        expect(mine).toHaveLength(1);
        expect(theirs).toHaveLength(1);
        expect(mine[0]?.["token"]).not.toBe(theirs[0]?.["token"]);
        expect(mine[0]?.["stackId"]).toBe(fixture.stackId);
        // A token from the OTHER Stack names no block here, so it is refused, never resolved.
        const crossed = await justify(mcp.client, fixture.stackId, String(theirs[0]?.["token"]));
        expect(crossed["outcome"]).toBe("refused");
        expect(crossed["reason"]).toBe("block_not_found");
        const unlisted = await mcp.client.callTool({ name: "list_contradiction_blocks", arguments: {} });
        expect(textOf(unlisted)).toContain("stackId");
      } finally {
        await mcp.close();
      }
    });
  });
});
