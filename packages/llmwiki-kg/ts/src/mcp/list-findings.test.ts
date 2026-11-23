/**
 * @file packages/llmwiki-kg/ts/src/mcp/list-findings.test.ts
 * @description `list_findings` — the MEDIUM tier's MCP transport for listing a Stack's current
 * lint findings, without the report machinery `lint_kg` carries.
 *
 * ## What is pinned, and why each half is pinned through the client
 *
 * Four properties: the tool is ADVERTISED (a tool the registry omits is one no agent can pick), a
 * well-formed call answers the Stack's findings as a JSON LIST and is not an error, an empty
 * finding set is a SUCCESSFUL empty answer rather than a refusal, and an absent `stackId` is
 * refused with `isError: true`.
 *
 * Every case drives the SDK's own client over the in-memory transport, so the inventory and the
 * dispatch are both exercised the way an agent reaches them: a case that only called `callTool`
 * would pass with the tool registered in no `tools/list`.
 *
 * ## Why the finding is compared against `lintKgStack`
 *
 * The claim is sameness: `list_findings` serves the finding objects the aggregate entry point
 * composes, not a second composition of its own. A hand-written expectation would pin a copy of a
 * finding's fields and keep passing after the lint changed, so the fixture's report is read twice —
 * through the entry point and through the tool — and the two lists are compared.
 */
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import { createDatabase } from "../db.js";
import type { Database } from "../db.js";
import { lintKgStack } from "../core/lint/lint-stack.js";
import { connectMcpClient, payloadOf, textOf } from "../mcp-harness.js";
import { freshDatabaseUrl, newStack } from "../schema-open-classification-harness.js";
import { withClient } from "../testing/per-run-database.js";
import { MCP_TOOLS } from "./tools.js";

/** The name this suite's client announces, so a server log names the suite that connected. */
const CLIENT_NAME = "list-findings-test-client";

/** One served finding, narrowed to the fields these cases read. */
interface ServedFinding {
  readonly id: string;
  readonly rule: string;
  readonly subject: string;
}

/** A well-formed Stack id no fixture created, so the lookup resolves nothing. */
const UNRESOLVED_STACK = "3f1a6c2e-8a1b-4c5d-9e7f-0a1b2c3d4e5f";

/** A connected client, the database behind it, and the Stack the fixture created. */
interface Surface {
  readonly client: Client;
  readonly database: Database;
  readonly stackId: string;
}

/** The tool definition the registry advertises, or `undefined` when it advertises none. */
function advertised() {
  return MCP_TOOLS.find((tool) => tool.name === "list_findings");
}

/** Whether an answer was flagged as an error; the protocol omits the field for a success. */
function flaggedError(result: unknown): boolean {
  return (result as { isError?: boolean }).isError === true;
}

/** One entity no relationship touches, so A5 has exactly one finding to report. */
async function oneOrphan(client: Sql, stackId: string): Promise<void> {
  await client`
    insert into ontology_entities (stack_id, name, type)
    values (${stackId}, 'Ledger', 'SYSTEM')`;
}

/** Nothing at all: no entity, no relationship, therefore no finding. */
function nothing(): Promise<void> {
  return Promise.resolve();
}

/**
 * A per-run database holding one Stack, a connected client, and the body under test.
 *
 * One fixture instead of a copy per case: each case would otherwise repeat the connection
 * prologue and its teardown, and the two copies would drift apart the first time either changed.
 *
 * @param slug - The Stack's own name, unique per case.
 * @param seed - What the Stack holds before the tool is called.
 * @param body - The case, handed the connected client, the database and the Stack id.
 */
async function withSurface(
  slug: string,
  seed: (client: Sql, stackId: string) => Promise<void>,
  body: (surface: Surface) => Promise<void>,
): Promise<void> {
  await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    await seed(client, stackId);
    const database = createDatabase(client);
    const mcp = await connectMcpClient({ database }, CLIENT_NAME);
    try {
      await body({ client: mcp.client, database, stackId });
    } finally {
      await mcp.close();
    }
  });
}

/** One `list_findings` answer, unparsed, so a case can read both its flag and its body. */
async function answerFor(client: Client, stackId: string): Promise<unknown> {
  return await client.callTool({ name: "list_findings", arguments: { stackId } });
}

describe("list_findings is advertised", () => {
  it("registers the tool with a required stackId", () => {
    const tool = advertised();
    expect(tool, "MCP_TOOLS advertises no list_findings").toBeDefined();
    expect(tool?.inputSchema.required).toEqual(["stackId"]);
  });
});

describe("list_findings answers the Stack's findings as a list", () => {
  it("serves the findings lintKgStack composes, and is not an error", async () => {
    await withSurface("s2-list-findings-orphan", oneOrphan, async ({ client, database, stackId }) => {
      const answer = await answerFor(client, stackId);
      expect(flaggedError(answer)).toBe(false);
      const served = JSON.parse(textOf(answer)) as readonly ServedFinding[];
      const composed = (await lintKgStack(database, stackId)).findings;
      expect(served).toEqual(JSON.parse(JSON.stringify(composed)));
      expect(served.map((finding) => finding.rule)).toEqual(["kg.orphan-entity"]);
      expect(served[0]?.id.startsWith("kgf:")).toBe(true);
    });
  });

  it("answers an empty list, not a refusal, for a Stack with no findings", async () => {
    await withSurface("s2-list-findings-empty", nothing, async ({ client, stackId }) => {
      const answer = await answerFor(client, stackId);
      expect(flaggedError(answer)).toBe(false);
      expect(payloadOf(answer)).toEqual([]);
    });
  });
});

describe("list_findings — a Stack id nothing holds is refused, never answered `[]` (S4)", () => {
  it("refuses it in graph_health's words, and still lists a Stack that exists", async () => {
    // A MEDIUM listing that answers "no findings" for a Stack that does not exist is the same
    // lie `lint_kg` told: the refusal envelope is what tells a client the id was wrong rather
    // than the graph clean. The valid half is pinned beside it — the same client still answers
    // the real Stack's own list — so the refusal is not a blanket one.
    await withSurface("s2-list-findings-unresolved", nothing, async ({ client, stackId }) => {
      const unknown = await answerFor(client, UNRESOLVED_STACK);
      expect(flaggedError(unknown)).toBe(true);
      expect(textOf(unknown)).toBe(`Error: Stack '${UNRESOLVED_STACK}' not found`);

      const known = await answerFor(client, stackId);
      expect(flaggedError(known)).toBe(false);
      expect(payloadOf(known)).toEqual([]);
    });
  });

  it("refuses a call that names no Stack", async () => {
    const mcp = await connectMcpClient({}, CLIENT_NAME);
    try {
      const answer = await mcp.client.callTool({ name: "list_findings", arguments: {} });
      expect(flaggedError(answer)).toBe(true);
      expect(textOf(answer)).toBe("Error: 'stackId' must be provided.");
    } finally {
      await mcp.close();
    }
  });
});
