/**
 * @file packages/llmwiki-kg/ts/src/mcp/graph-health.test.ts
 * @description `graph_health` — the maintenance axis set the HTTP health route serves, on MCP.
 *
 * ## Why a tool exists instead of declaring `lint_kg` as the twin
 *
 * Measured before building: `GET /domain/kg/stacks/:stackId/graph/health` answers
 * `measureStackHealth` (`core/health/report.ts`), which is SIXTEEN records — the seven attribution,
 * staleness, endpoint and class-composition axes plus the nine the lint composes — behind a
 * `scope.statement`, and no findings at all; `lint_kg` answers the lint's nine axes beside a
 * `findings` list and a `verdict`, with none of the seven attribution/staleness/endpoint records.
 * Two different payload families, so `lint_kg` is not this operation's twin and the tool is built.
 *
 * ## What is pinned
 *
 * That the tool serves exactly what the route's producer returns — compared against
 * `measureStackHealth` itself rather than against a written-out report, so the case cannot keep
 * passing while the served shape drifts — that it is advertised, and that it refuses an absent
 * `stackId` and a Stack id nothing answers for, in the words the HTTP route uses (404 is the
 * route's answer for that Stack, and a transport that answered an empty report instead would be
 * telling a client the Stack is healthy and empty).
 */
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { describe, expect, it } from "vitest";

import { measureStackHealth } from "../core/health/report.js";
import { createDatabase } from "../db.js";
import type { Database } from "../db.js";
import { connectMcpClient, payloadOf, textOf } from "../mcp-harness.js";
import { freshDatabaseUrl, newStack } from "../schema-open-classification-harness.js";
import { withClient } from "../testing/per-run-database.js";
import { MCP_TOOLS } from "./tools.js";

/** The name this suite's client announces, so a server log names the suite that connected. */
const CLIENT_NAME = "graph-health-test-client";

/** A well-formed Stack id no fixture created, so the lookup resolves nothing. */
const UNKNOWN_STACK = "3f1a6c2e-8a1b-4c5d-9e7f-0a1b2c3d4e5f";

/** Whether an answer was flagged as an error; the protocol omits the field for a success. */
function flaggedError(result: unknown): boolean {
  return (result as { isError?: boolean }).isError === true;
}

/**
 * A connected client against a per-run database holding one empty Stack, and the body under test.
 *
 * @param slug - The Stack's own name, unique per case.
 * @param body - The case, handed the connected client, the database and the Stack id.
 */
async function withEmptyStack(
  slug: string,
  body: (context: { readonly client: Client; readonly database: Database; readonly stackId: string }) => Promise<void>,
): Promise<void> {
  await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    const database = createDatabase(client);
    const mcp = await connectMcpClient({ database }, CLIENT_NAME);
    try {
      await body({ client: mcp.client, database, stackId });
    } finally {
      await mcp.close();
    }
  });
}

describe("graph_health is advertised", () => {
  it("registers the tool with a required stackId", () => {
    const tool = MCP_TOOLS.find((entry) => entry.name === "graph_health");
    expect(tool, "MCP_TOOLS advertises no graph_health").toBeDefined();
    expect(tool?.inputSchema.required).toEqual(["stackId"]);
  });
});

describe("graph_health serves the report the HTTP route serves", () => {
  it("answers measureStackHealth's document, scope statement and all", async () => {
    await withEmptyStack("s2-graph-health-axes", async ({ client, database, stackId }) => {
      const answer = await client.callTool({ name: "graph_health", arguments: { stackId } });
      expect(flaggedError(answer)).toBe(false);
      const served = payloadOf(answer);
      const produced = await measureStackHealth(database, stackId);
      expect(served).toEqual(JSON.parse(JSON.stringify(produced)));
      expect(served).toHaveProperty("scope.statement", produced.scope.statement);
      expect((served as { axes: readonly unknown[] }).axes.length).toBe(produced.axes.length);
      expect(produced.axes.length).toBeGreaterThan(9);
    });
  });

  it("refuses a Stack id nothing answers for, as the HTTP route's 404 does", async () => {
    await withEmptyStack("s2-graph-health-unknown", async ({ client }) => {
      const answer = await client.callTool({
        name: "graph_health",
        arguments: { stackId: UNKNOWN_STACK },
      });
      expect(flaggedError(answer)).toBe(true);
      expect(textOf(answer)).toBe(`Error: Stack '${UNKNOWN_STACK}' not found`);
    });
  });

  it("refuses a call that names no Stack", async () => {
    const mcp = await connectMcpClient({}, CLIENT_NAME);
    try {
      const answer = await mcp.client.callTool({ name: "graph_health", arguments: {} });
      expect(flaggedError(answer)).toBe(true);
      expect(textOf(answer)).toBe("Error: 'stackId' must be provided.");
    } finally {
      await mcp.close();
    }
  });
});
