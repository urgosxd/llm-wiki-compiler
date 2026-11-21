/**
 * @file packages/llmwiki-kg/ts/src/mcp/lint-kg.test.ts
 * @description S9: the KG lint the health report composes is reachable as an MCP tool, and the
 * tool answers with THAT lint — not with a second composition of its own.
 *
 * ## Why the expected value is computed from `lintKgStack` and not written out here
 *
 * The claim under test is sameness: the tool serves what the aggregate entry point composes. A
 * hand-written expectation would pin a second copy of nine axis ids and a finding list, and the
 * day the lint gained an axis the copy would keep passing while the tool served a stale report.
 * So the fixture is read twice through two surfaces — the entry point, and the tool an MCP client
 * calls — and the two answers are compared. `lintKgStack`'s own suite pins its content; this one
 * pins that the tool carries it.
 *
 * ## Why the assertion goes through a real client
 *
 * `callTool` is a function a test can call directly, and a tool registered in no `tools/list`
 * would still pass that way. An agent reaches a tool by reading the inventory the server
 * advertises, so the case drives the SDK's own client over the in-memory transport: the tool has
 * to be listed AND answer.
 *
 * ## Why the fixture holds one orphan entity
 *
 * An empty Stack would make "the tool returned the composition" true of an empty answer. One
 * entity nothing links gives A5 exactly one finding to report, so the finding list is non-empty
 * and its content is checked, not merely its length.
 */
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import { createDatabase } from "../db.js";
import { lintKgStack } from "../core/lint/lint-stack.js";
import { payloadOf, textOf } from "../mcp-harness.js";
import type { McpDependencies } from "./handlers.js";
import { freshDatabaseUrl, newStack } from "../schema-open-classification-harness.js";
import { withClient } from "../testing/per-run-database.js";
import { createMcpServer } from "./server.js";

/** The one rule a Stack holding one unlinked entity can produce, and the words it emits. */
const ORPHAN_FINDING = {
  rule: "kg.orphan-entity",
  severity: "info",
  tier: "deterministic",
  class: "entity",
  subject: "Ledger",
  message: 'entity "Ledger" has no relationship in this index',
} as const;

/** The lint's own answer, as the tool is expected to carry it. */
interface LintPayload {
  readonly findings: readonly unknown[];
  readonly axes: readonly { readonly axis: string }[];
}

/**
 * Connect a real MCP client to the tool surface.
 *
 * The database handle is injected rather than resolved from the environment: the fixture lives in
 * a per-run database, and a tool that opened the process pool would read whatever Stack the
 * machine happens to hold. The two cases that never reach a read pass no dependencies at all,
 * which is also the proof that listing a tool and refusing a call connect nothing.
 *
 * @param dependencies - Where the tools read from; the production defaults otherwise.
 * @returns The connected client and how to close both ends.
 */
async function connect(dependencies: McpDependencies = {}): Promise<{
  readonly client: Client;
  readonly close: () => Promise<void>;
}> {
  const server = createMcpServer(dependencies);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "lint-kg-test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

/** One Stack holding a single entity no relationship touches. */
async function stackWithOneOrphan(client: Sql, slug: string): Promise<string> {
  const stackId = await newStack(client, slug);
  await client`
    insert into ontology_entities (stack_id, name, type)
    values (${stackId}, 'Ledger', 'SYSTEM')`;
  return stackId;
}

describe("lint_kg — the MCP twin of the KG lint, as advertised", () => {
  it("advertises the tool with the report-only description it can be held to", async () => {
    const { client, close } = await connect();
    try {
      const listed = (await client.listTools()).tools;
      const tool = listed.find((candidate) => candidate.name === "lint_kg");
      expect(tool).toBeDefined();
      // The two claims S9a and L2 require the wording to make, because a client that reads no
      // further must not read this as a repair command or as a model-backed analysis.
      expect(tool?.description).toContain("No LLM call, and nothing is written.");
      expect(tool?.inputSchema.required).toEqual(["stackId"]);
    } finally {
      await close();
    }
  });
});

describe("lint_kg — the findings and axes it answers with", () => {
  it("returns the findings the lint composed and the nine axis ids it composes them with", async () => {
    await withClient(freshDatabaseUrl(), async (client) => {
      const stackId = await stackWithOneOrphan(client, "mcp-lint-kg");
      const database = createDatabase(client);
      const expected = await lintKgStack(database, stackId);

      const mcp = await connect({ database });
      try {
        const answer = await mcp.client.callTool({
          name: "lint_kg",
          arguments: { stackId },
        });
        const payload = payloadOf(answer) as LintPayload;

        expect(payload.findings).toEqual([ORPHAN_FINDING]);
        expect(payload.findings).toEqual(expected.findings);
        expect(expected.axes).toHaveLength(9);
        expect(payload.axes.map((axis) => axis.axis)).toEqual(
          expected.axes.map((axis) => axis.axis),
        );
      } finally {
        await mcp.close();
      }
    });
  });

  it("refuses a call that names no Stack, in the wording every graph tool uses", async () => {
    const { client, close } = await connect();
    try {
      const answer = await client.callTool({ name: "lint_kg", arguments: {} });
      expect(textOf(answer)).toBe("Error: 'stackId' must be provided.");
      expect(answer.isError).toBe(true);
    } finally {
      await close();
    }
  });
});
