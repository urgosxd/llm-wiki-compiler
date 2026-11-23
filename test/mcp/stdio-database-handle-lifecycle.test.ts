/**
 * @file test/mcp/stdio-database-handle-lifecycle.test.ts
 * @description A piped `serve` session must EXIT after stdin ends even when a tool it called
 * opened the process's database pool.
 *
 * ## The defect this pins
 *
 * Observed by running the hand procedure at `odd/tasks/flow-surface-parity.md` §14: with only
 * `initialize` / `tools/list` / `lint_wiki` in the stream the process left in ~2 s, and after
 * `list_findings`, `graph_health`, `kg_maintenance` or `lint_kg` — every tool that reads rows
 * through `dependencies.database ?? db` (`packages/llmwiki-kg/ts/src/mcp/*.ts`) — it was still
 * alive past 20 s and had to be killed. `serve` is documented to exit 0 when its client closes
 * stdin, and `docker run -i` (the shipped one-shot shape) hangs on the same handle.
 *
 * ## What keeps the loop alive, and so what is measured
 *
 * The graph tools that answer from the graph's HTTP surface open no local resource: the union
 * dials the listener `serve` binds for its own session, and that listener is retired on `end`
 * (`packages/api/src/host/mcp-union.ts`). The tools that read ROWS instead go through the package's
 * process-wide postgres-js pool — `getClient()` in `packages/llmwiki-kg/ts/src/db.ts`, memoized in
 * `resolvedClient` — and a live pooled socket is a live handle. `closeDatabase()` exists for exactly
 * that pool and nothing on the `serve` teardown path called it, so the socket outlived the session
 * and the event loop with it.
 *
 * ## Why the fixture is a real database and not a dead port
 *
 * A closed port makes the pool fail its first connect, which is a different lifecycle from a
 * connection that SUCCEEDED and now sits idle — and the idle one is the measured defect. So the
 * child gets this process's per-run database, the same one the KG suites use.
 *
 * The Stack id is well-formed and names no row on purpose: the subject is the HANDLE the read
 * opens, not the answer it produces, and a fixture row would add a second premise without changing
 * which handle is left open.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { launch, type Running } from "../fixtures/launcher-harness.js";
import { useMcpRoot } from "../fixtures/mcp-test-env.js";
import { perRunDatabase } from "../fixtures/per-run-database.js";
import { testDotenvEnv } from "../fixtures/test-dotenv.js";

/** Bound on the wait for a stopped child to leave; past it the session is wedged, not slow. */
const EXIT_BUDGET_MS = 15_000;

/** The id of the tool call whose reply this file reads. */
const CALL_ID = 2;

/** One JSON-RPC frame, as far as this file reads it. */
interface RpcReply {
  readonly id?: number;
  readonly result?: {
    readonly isError?: boolean;
    readonly content?: readonly { readonly type?: string; readonly text?: string }[];
  };
}

/**
 * The three messages a faithful piped client writes, in the order a session requires.
 *
 * Written as one burst and then closed, because that is the shape `docker run -i` produces and the
 * shape the teardown has to survive: dispatch is asynchronous and `end` is not.
 *
 * @param tool - The tool to call.
 * @param stackId - The Stack the call names.
 * @returns The newline-terminated frames to write.
 */
function pipedSession(tool: string, stackId: string): string[] {
  return [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "stdio-database-handle-lifecycle", version: "1" },
      },
    },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: CALL_ID, method: "tools/call", params: { name: tool, arguments: { stackId } } },
  ].map((frame) => JSON.stringify(frame));
}

/**
 * The child's environment: the committed corpus, then this run's own database for BOTH DSNs.
 *
 * `AKS_BASE_URL` is deleted so `serve` binds its own graph listener, exactly as the procedure's
 * step 14 runs it. `AKS_STACK_ID` is blanked so no ambient Stack answers for the id under test.
 *
 * @param databaseUrl - The per-run database.
 * @returns The environment to hand the spawned `serve` child.
 */
function databaseEnvironment(databaseUrl: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...testDotenvEnv(),
    AKS_DATABASE_URL: databaseUrl,
    DATABASE_URL: databaseUrl,
    AKS_STACK_ID: "",
    // The wiki dimension alone: the graph tools are registered on the union regardless, and the
    // subject is the pool a graph read opens, not the ingest wiring.
    LLMWIKI_DIMENSIONS: "wiki",
  };
  delete env["AKS_BASE_URL"];
  return env;
}

/** The reply to {@link CALL_ID}, or `undefined` when the child never wrote one. */
function callReply(stdout: string): RpcReply | undefined {
  for (const line of stdout.split("\n")) {
    if (line.trim() === "") continue;
    const parsed = JSON.parse(line) as RpcReply;
    if (parsed.id === CALL_ID) return parsed;
  }
  return undefined;
}

/**
 * Run one piped session to completion and report how it ended.
 *
 * @param root - The root the child serves.
 * @param env - The child's environment.
 * @param frames - The frames to write before closing stdin.
 * @returns Whether the child left within the budget, its exit code, and what it said.
 */
async function pipedSessionOutcome(
  root: string,
  env: NodeJS.ProcessEnv,
  frames: readonly string[],
): Promise<{
  readonly left: boolean;
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}> {
  const running: Running = launch(["serve", "--root", root], root, env);
  try {
    for (const frame of frames) running.send(frame);
    running.closeStdin();
    const left = await Promise.race([
      running.exited.then(() => true),
      sleep(EXIT_BUDGET_MS).then(() => false),
    ]);
    if (!left) {
      return { left, code: null, stdout: running.stdout(), stderr: running.stderr() };
    }
    const { code, stdout, stderr } = await running.exited;
    return { left, code, stdout, stderr };
  } finally {
    running.terminate();
  }
}

/** The database this process owns, created once for the file. */
const suite = await perRunDatabase();

it("leaves after stdin ends when a tool read the database", async () => {
  const root = useMcpRoot("stdio-database-handle-");
  const stackId = randomUUID();
  const outcome = await pipedSessionOutcome(root.value, databaseEnvironment(suite.url), pipedSession("list_findings", stackId));

  // The read really happened, and it did not die at a socket: the tool answered its list.
  const reply = callReply(outcome.stdout);
  expect(reply, `the tool must answer before stdin ends; stderr: ${outcome.stderr}`).toBeDefined();

  // S6: `serve` exits 0 when its client closes stdin — including after a database read.
  expect(
    outcome.left,
    `serve was still running ${EXIT_BUDGET_MS}ms after stdin ended; stdout: ${outcome.stdout}; stderr: ${outcome.stderr}`,
  ).toBe(true);
  expect(outcome.code).toBe(0);
}, 120_000);
