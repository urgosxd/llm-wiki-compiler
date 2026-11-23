/**
 * @file packages/llmwiki-kg/ts/src/mcp/kg-maintenance.test.ts
 * @description `kg_maintenance` — ONE MCP tool whose `mode` reaches the three maintenance
 * operations the graph dimension already serves over HTTP.
 *
 * ## What is pinned
 *
 * The advertised contract (`mode` restricted to the three accepted values, both arguments
 * required), the refusal for a missing or unknown mode naming the accepted set, the order of the
 * two argument checks, and one case per mode proving the dispatch reaches the operation that mode
 * names rather than a single handler answering all three.
 *
 * ## Why "distinct underlying logic" is asserted as a SHAPE and not as timing
 *
 * The three operations answer with three different result documents — the reclassification report
 * (`catalog_version`, `selected`, `truncated`), the retention report (`dryRun`, `matchedCount`,
 * `deletedCount`) and the backfill result (`entities_considered`) — because each one forwards what
 * its own core function returned. So each case asserts the keys its own operation produces AND the
 * absent keys of the other two: a tool that answered one handler for every mode would pass a
 * presence-only assertion for whichever mode it actually ran, and fail the absence half here.
 *
 * ## Why the fixtures are empty Stacks
 *
 * Each operation is exercised for real, against a per-run database, and an empty Stack keeps them
 * deterministic and credential-free: no candidate is selected for reclassification and no candidate
 * is considered for the backfill, so no classifier and no model is ever called. The classifier is
 * injected for that reason — the last case pins what happens when the deployment has none, which is
 * the same sentence the HTTP route answers with 503.
 */
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { describe, expect, it } from "vitest";

import { parseJevConfig } from "../core/jev/config.js";
import { ScriptedJevClient } from "../core/jev/doubles.js";
import { createDatabase, createTransactionRunner } from "../db.js";
import type { Database } from "../db.js";
import { connectMcpClient, payloadOf, textOf } from "../mcp-harness.js";
import type { ClassificationRuntime } from "../routes/ingest/classify-stage.js";
import { NOT_CONFIGURED_DETAIL } from "../routes/reclassify/router.js";
import { freshDatabaseUrl, newStack } from "../schema-open-classification-harness.js";
import { withClient } from "../testing/per-run-database.js";
import type { KgMaintenanceDependencies } from "./handlers.js";
import { MCP_TOOLS } from "./tools.js";

/** The name this suite's client announces, so a server log names the suite that connected. */
const CLIENT_NAME = "kg-maintenance-test-client";

/** The three modes the tool accepts, as the advertised schema must enumerate them. */
const MODES = ["reclassify", "prune", "synthesize"] as const;

/** A well-formed Stack id, so a refused call is refused for its MODE rather than for its Stack. */
const STACK_ID = "1146a0e7-dc44-4eac-bd62-606549aa86ce";

/** What one maintenance case is handed: a connected client, its database, a Stack, and the call. */
interface MaintenanceSurface {
  readonly client: Client;
  readonly database: Database;
  readonly stackId: string;
  readonly call: (args: Record<string, unknown>) => Promise<unknown>;
}

/** The tool definition the registry advertises, or `undefined` when it advertises none. */
function advertised() {
  return MCP_TOOLS.find((tool) => tool.name === "kg_maintenance");
}

/** The modes the advertised `mode` property enumerates. */
function advertisedModes(): readonly string[] {
  const properties = advertised()?.inputSchema.properties as
    | Record<string, { enum?: readonly string[] }>
    | undefined;
  return properties?.["mode"]?.enum ?? [];
}

/** Whether an answer was flagged as an error; the protocol omits the field for a success. */
function flaggedError(result: unknown): boolean {
  return (result as { isError?: boolean }).isError === true;
}

/** A classifier that fails the run if anything ever calls it, since no fixture candidate exists. */
function neverCalledRuntime(): ClassificationRuntime {
  return { client: new ScriptedJevClient([]), config: parseJevConfig({}) };
}

/**
 * A connected client against a per-run database holding one empty Stack, with a bound call.
 *
 * @param slug - The Stack's own name, unique per case.
 * @param decisions - The runtime factory the tool is given, so no case reads the environment.
 * @param body - The case, handed the connected client, the database, the Stack id and the call.
 */
async function withMaintenance(
  slug: string,
  decisions: () => ClassificationRuntime | undefined,
  body: (surface: MaintenanceSurface) => Promise<void>,
): Promise<void> {
  await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    const database = createDatabase(client);
    const maintenance: KgMaintenanceDependencies = {
      run: createTransactionRunner(database),
      decisions,
    };
    const mcp = await connectMcpClient({ database, maintenance }, CLIENT_NAME);
    try {
      await body({
        client: mcp.client,
        database,
        stackId,
        call: (args) => mcp.client.callTool({ name: "kg_maintenance", arguments: args }),
      });
    } finally {
      await mcp.close();
    }
  });
}

/**
 * The answer one argument-level call gets, as the two things a refusal case reads.
 *
 * No database is injected: these cases are refused before anything is read, which is also the proof
 * that a refused call connects nothing.
 *
 * @param args - The raw tool arguments.
 * @returns Whether the answer was flagged, and its text.
 */
async function refusalFor(args: Record<string, unknown>): Promise<{ flagged: boolean; text: string }> {
  const mcp = await connectMcpClient({}, CLIENT_NAME);
  try {
    const answer = await mcp.client.callTool({ name: "kg_maintenance", arguments: args });
    return { flagged: flaggedError(answer), text: textOf(answer) };
  } finally {
    await mcp.close();
  }
}

/** What the reclassification report must carry, and the other two modes' keys it must not. */
function expectReclassificationPayload(payload: Record<string, unknown>): void {
  expect(payload["mode"]).toBe("reclassify");
  expect(payload["selected"]).toEqual({ entities: 0, relationships: 0 });
  expect(payload["truncated"]).toBe(false);
  expect(payload).toHaveProperty("catalog_version");
  expect(payload).not.toHaveProperty("dryRun");
  expect(payload).not.toHaveProperty("entities_considered");
}

/** What the retention report must carry, and the other two modes' keys it must not. */
function expectRetentionPayload(payload: Record<string, unknown>): void {
  expect(payload["mode"]).toBe("prune");
  expect(payload["dryRun"]).toBe(true);
  expect(payload["matchedCount"]).toBe(0);
  expect(payload["deletedCount"]).toBe(0);
  expect(payload["retentionDays"]).toBe(30);
  expect(typeof payload["cutoff"]).toBe("string");
  expect(payload).not.toHaveProperty("selected");
  expect(payload).not.toHaveProperty("entities_considered");
}

/** What the backfill result must carry, and the other two modes' keys it must not. */
function expectBackfillPayload(payload: Record<string, unknown>, stackId: string): void {
  expect(payload["mode"]).toBe("synthesize");
  expect(payload["stack_id"]).toBe(stackId);
  expect(payload["entities_considered"]).toBe(0);
  expect(payload["entities_synthesized"]).toBe(0);
  expect(payload["entities_skipped"]).toBe(0);
  expect(payload).not.toHaveProperty("dryRun");
  expect(payload).not.toHaveProperty("selected");
}

describe("kg_maintenance is advertised with a closed set of modes", () => {
  it("requires both arguments and enumerates exactly the three modes", () => {
    expect(advertised(), "MCP_TOOLS advertises no kg_maintenance").toBeDefined();
    expect(advertised()?.inputSchema.required).toEqual(["stackId", "mode"]);
    expect(advertisedModes()).toEqual([...MODES]);
  });
});

describe("kg_maintenance refuses a mode it does not have", () => {
  it("names the accepted modes when the mode is missing", async () => {
    const refusal = await refusalFor({ stackId: STACK_ID });
    expect(refusal.flagged).toBe(true);
    for (const mode of MODES) expect(refusal.text).toContain(mode);
  });

  it("names the accepted modes when the mode is unknown", async () => {
    const refusal = await refusalFor({ stackId: STACK_ID, mode: "compact" });
    expect(refusal.flagged).toBe(true);
    expect(refusal.text).toContain("compact");
    for (const mode of MODES) expect(refusal.text).toContain(mode);
  });
});

describe("the mode checks run after the Stack check", () => {
  it("refuses the Stack before the mode when both are wrong", async () => {
    const refusal = await refusalFor({ stackId: "not-a-uuid" });
    expect(refusal.flagged).toBe(true);
    expect(refusal.text).toContain("is not a Stack id");
  });
});

describe("each mode reaches its own operation", () => {
  it("mode reclassify answers the reclassification report", async () => {
    await withMaintenance("s2-maintenance-reclassify", neverCalledRuntime, async ({ call, stackId }) => {
      const answer = await call({ stackId, mode: "reclassify" });
      expect(flaggedError(answer)).toBe(false);
      expectReclassificationPayload(payloadOf(answer) as Record<string, unknown>);
    });
  });

  it("mode prune answers the retention report and deletes nothing by default", async () => {
    await withMaintenance("s2-maintenance-prune", neverCalledRuntime, async ({ call, stackId }) => {
      const answer = await call({ stackId, mode: "prune" });
      expect(flaggedError(answer)).toBe(false);
      expectRetentionPayload(payloadOf(answer) as Record<string, unknown>);
    });
  });

  it("mode synthesize answers the backfill result", async () => {
    await withMaintenance("s2-maintenance-synthesize", neverCalledRuntime, async ({ call, stackId }) => {
      const answer = await call({ stackId, mode: "synthesize" });
      expect(flaggedError(answer)).toBe(false);
      expectBackfillPayload(payloadOf(answer) as Record<string, unknown>, stackId);
    });
  });
});

describe("mode reclassify refuses when the deployment has no classifier", () => {
  it("answers the HTTP route's own 503 sentence", async () => {
    await withMaintenance("s2-maintenance-unconfigured", () => undefined, async ({ call, stackId }) => {
      const answer = await call({ stackId, mode: "reclassify" });
      expect(flaggedError(answer)).toBe(true);
      expect(textOf(answer)).toBe(`Error: ${NOT_CONFIGURED_DETAIL}`);
    });
  });
});
