/**
 * @file packages/llmwiki-kg/ts/src/mcp/contradiction-blocks.test.ts
 * @description S4: the two tools that answer a quarantine block — the OPEN listing a human works
 * from, and the one-way transition that closes it.
 *
 * ## Why the listing is the witness, not the resolver's echo
 *
 * A resolution is a change to a row, so every case writes through `resolve_contradiction_block` and
 * then asks `list_contradiction_blocks` what the row now holds. A tool that echoed its own request
 * would pass while the table disagreed. The READ is also how D5 is stated: the block leaves the
 * OPEN listing and stays readable as the verdict it was given.
 *
 * ## Why a second resolution is a case of its own
 *
 * `open` is the only state a resolution may leave, and a second call is the one request that could
 * silently overwrite a decision nobody can reconstruct. So it is asserted separately, and the FIRST
 * decision — its status, its note and its instant — is read back afterwards.
 *
 * ## Why one Stack is never asked for another's rows
 *
 * Both tables are tenant-scoped, and the failure a missing `where stack_id` produces is a
 * cross-tenant read that looks like a working listing. The isolation case stores the SAME finding id
 * on two Stacks, so a listing that ignored the Stack would answer two tokens instead of one.
 */
import { describe, expect, it } from "vitest";

import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { contradictionEvidenceFingerprint } from "../core/lint/contradiction-evidence.js";
import { persistContradictionFindings } from "../core/lint/contradiction-store.js";
import type { ContradictionFindingInput } from "../core/lint/contradiction-store.js";
import { connectMcpClient, payloadOf, textOf } from "../mcp-harness.js";
import { kgAxisStack, withKgAxisFixture } from "../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../testing/kg-axis-suite.js";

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
};

/** What a resolver attached to its decision, distinct per call so an overwrite is visible. */
const JUSTIFIED_NOTE = "the two values describe different periods";
const REJECTED_NOTE = "the pair is a real conflict, fix the second assertion";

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

/** Store one grave finding through the real write path, which opens its block. */
async function seed(fixture: KgAxisFixture): Promise<void> {
  await fixture.db.transaction(async (tx) => {
    await persistContradictionFindings(tx, fixture.stackId, [FINDING], fingerprint(fixture.stackId));
  });
}

/** One Stack's block listing, over the real MCP transport. */
async function listBlocks(client: Client, stackId: string, status?: string): Promise<Block[]> {
  const args = status === undefined ? { stackId } : { stackId, status };
  const answer = payloadOf(await client.callTool({ name: "list_contradiction_blocks", arguments: args }));
  return answer as Block[];
}

/** The one OPEN token a seeded Stack holds. */
async function openToken(client: Client, stackId: string): Promise<string> {
  const [block] = await listBlocks(client, stackId);
  const token = block?.["token"];
  if (typeof token !== "string") throw new Error("the listing carried no open token");
  return token;
}

/** One resolution, over the real MCP transport. */
async function resolve(
  client: Client,
  stackId: string,
  token: string,
  resolution: string,
  note?: string,
): Promise<Answer> {
  const args = note === undefined ? { stackId, token, resolution } : { stackId, token, resolution, note };
  return payloadOf(
    await client.callTool({ name: "resolve_contradiction_block", arguments: args }),
  ) as Answer;
}

/** Seed one fixture Stack, connect, work, close — the teardown a failed case must also reach. */
async function withBlocks(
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

describe("list_contradiction_blocks serves the OPEN blocks of one Stack", () => {
  it("carries the token, the finding it holds, its status and both timestamps", async () => {
    await withBlocks("blocks-list", async (client, fixture) => {
      const blocks = await listBlocks(client, fixture.stackId);
      expect(blocks).toHaveLength(1);
      const [block] = blocks;
      expect(Object.keys(block ?? {}).sort()).toEqual(
        ["createdAt", "findingId", "note", "resolvedAt", "stackId", "status", "token"].sort(),
      );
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

describe("resolve_contradiction_block is a one-way transition with a note", () => {
  it("justifies a block: the verdict, the instant and the note, and it leaves the OPEN listing", async () => {
    await withBlocks("blocks-justify", async (client, fixture) => {
      const token = await openToken(client, fixture.stackId);
      const answer = await resolve(client, fixture.stackId, token, "justified", JUSTIFIED_NOTE);

      expect(answer["outcome"]).toBe("resolved");
      expect(answer["status"]).toBe("justified");
      expect(answer["note"]).toBe(JUSTIFIED_NOTE);
      expect(answer["resolvedAt"]).not.toBeNull();
      // Gone from the queue a human works from...
      expect(await listBlocks(client, fixture.stackId)).toEqual([]);
      // ...and still readable as the decision it now is, note and instant included.
      const [resolved] = await listBlocks(client, fixture.stackId, "justified");
      expect(resolved?.["token"]).toBe(token);
      expect(resolved?.["note"]).toBe(JUSTIFIED_NOTE);
      expect(resolved?.["resolvedAt"]).toBe(answer["resolvedAt"]);
    });
  });

  it("refuses a second resolution and leaves the first verdict untouched", async () => {
    await withBlocks("blocks-second", async (client, fixture) => {
      const token = await openToken(client, fixture.stackId);
      const first = await resolve(client, fixture.stackId, token, "rejected", REJECTED_NOTE);
      const second = await resolve(client, fixture.stackId, token, "justified", JUSTIFIED_NOTE);

      expect(second["outcome"]).toBe("refused");
      expect(second["reason"]).toBe("already_resolved");
      expect(second["message"]).toContain("already resolved");
      const [kept] = await listBlocks(client, fixture.stackId, "rejected");
      expect(kept?.["status"]).toBe("rejected");
      expect(kept?.["note"]).toBe(REJECTED_NOTE);
      expect(kept?.["resolvedAt"]).toBe(first["resolvedAt"]);
      expect(await listBlocks(client, fixture.stackId, "justified")).toEqual([]);
    });
  });
});

describe("a block belongs to its Stack and to no other", () => {
  it("never serves one Stack's block for another, even under the same finding id", async () => {
    await withKgAxisFixture("blocks-isolation", async (fixture) => {
      const other = await kgAxisStack(fixture.client, "blocks-isolation-other");
      await seed(fixture);
      await seed(other);
      const mcp = await connectMcpClient({ database: fixture.db }, "blocks-isolation");
      try {
        const mine = await listBlocks(mcp.client, fixture.stackId);
        const theirs = await listBlocks(mcp.client, other.stackId);
        expect(mine).toHaveLength(1);
        expect(theirs).toHaveLength(1);
        expect(mine[0]?.["token"]).not.toBe(theirs[0]?.["token"]);
        expect(mine[0]?.["stackId"]).toBe(fixture.stackId);
        // A token from the OTHER Stack names no block here, so it is refused, never resolved.
        const crossed = await resolve(mcp.client, fixture.stackId, String(theirs[0]?.["token"]), "justified");
        expect(crossed["outcome"]).toBe("refused");
        expect(crossed["reason"]).toBe("block_not_found");
        expect(textOf(await mcp.client.callTool({ name: "list_contradiction_blocks", arguments: {} })))
          .toContain("stackId");
      } finally {
        await mcp.close();
      }
    });
  });
});
