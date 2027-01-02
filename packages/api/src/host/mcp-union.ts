/**
 * @file packages/api/src/host/mcp-union.ts
 * @description The ONE MCP surface this image serves: the wiki tools plus the graph tools.
 *
 * ## Why the composition lives here and nowhere else
 *
 * Both dimensions have to be named in the same module to be composed, and the topology
 * permits exactly one package to name both: `api → wiki` and `api → kg` are legal,
 * `wiki → kg` is forbidden in both directions. So this module is the only honest home for
 * the union — the wiki package must not learn that a graph exists, and the graph package
 * must not import a wiki type. Each dimension contributes its own registration through its
 * own public entry (`createWikiMcpServer`, `registerKgToolsOn`); this module only joins
 * them.
 *
 * ## Why both transports go through this composition
 *
 * An image that advertises 20 tools over stdio and 14 over HTTP is the defect this feature
 * exists to close, one transport at a time. `serve` (stdio) and the host's `/mcp`
 * (streamable HTTP) therefore both start from {@link createUnionMcpServer}: one function,
 * two transports, so a tool added here cannot reach one of them and miss the other.
 *
 * ## `list_stacks` is answered by the wiki, and that is a decision
 *
 * Both surfaces register a tool of that name. A duplicated name in one `tools/list` is a
 * defect — the client cannot tell which implementation answers — so the union excludes the
 * graph one, explicitly, via `UNION_YIELDS_TO_WIKI`. The wiki implementation reads the wiki
 * stack store the existing client already sees and needs no REST surface to be up; the
 * graph one would add an HTTP hop to `${baseUrl}/stacks` on every listing. The graph tool
 * stays registered on the standalone graph server; only this surface yields it.
 *
 * ## Why starting the composed server touches nothing
 *
 * Registering the graph tools converts schemas and installs handlers. It opens no database
 * connection, resolves no Stack and reads no config beyond the MCP config module's own
 * load-time snapshot — so the union boots in a deployment with no database at all, which is
 * how the published image starts. A tool that needs a backend fails per CALL, and it fails
 * only its own call: the wiki tools share the server but not the failure.
 *
 * ## Where the graph tools send their requests
 *
 * They are HTTP clients of a graph API (`mcp/handlers.ts`), and in the image's `host` mode
 * that API is the listener this very process binds — `startHost` mounts `createApp()` on it.
 * {@link selfServedKgBaseUrl} therefore points them at that listener when no `AKS_BASE_URL`
 * is configured, which is what makes the shipped single image answer a graph tool instead of
 * dialing a port nothing listens on. A deployment that names `AKS_BASE_URL` keeps its own
 * answer: this never overrides a configured base URL.
 *
 * `serve` (stdio) binds no listener, so the same module that decides WHICH ADDRESS the tools
 * call also provides one there: {@link startGraphListener}, a loopback ephemeral listener
 * serving the graph sub-app inside the same process. Without it the container's DEFAULT mode
 * advertised three graph tools that answered `fetch failed`.
 *
 * ## The graph tools exist only where the graph surface does
 *
 * `host --no-graph` mounts no graph surface at all — its REST routes answer 404 — so an inventory
 * still listing `query_stack`, `traverse_stack`, `get_entities`, `lint_kg` or `accept_finding`
 * would advertise five dead tools. A client reads `tools/list` as a contract and cannot tell a
 * dead tool from a broken one, so `includeGraph` is honoured HERE, in the one function that
 * decides which tools exist: switched off means ABSENT, never present and failing.
 *
 * ## Why the stdio session's listener outlives its stdin
 *
 * A piped client writes a whole session — handshake, `tools/call` — and closes stdin in one burst.
 * JSON-RPC dispatch is asynchronous and `end` is not, so the call handler reaches the self-served
 * listener AFTER stdin has already ended. Retiring the listener on `end` tore it down under the
 * in-flight call and the tool answered `fetch failed`. {@link startUnionMcpServer} therefore waits
 * for the requests the session already ACCEPTED to be answered before it closes the listener, and
 * closes the MCP transport only after that — `Protocol.close()` aborts in-flight handlers, so
 * closing it first would cancel the very call the teardown is protecting.
 *
 * ## Why the teardown also closes the graph package's POOL
 *
 * The graph tools that answer from the graph's HTTP surface open no local resource, but the ones
 * that read ROWS do: `lint_kg`, `list_findings`, `graph_health`, `accept_finding` and
 * `kg_maintenance` go through `dependencies.database ?? db`, and `db` is this package's own
 * process-wide postgres-js pool (`packages/llmwiki-kg/ts/src/db.ts`, memoized in `resolvedClient`). A
 * pooled socket is a live handle, so a session that read one row kept the event loop alive forever:
 * MEASURED, a stream of `initialize` / `tools/list` / `lint_wiki` left in ~2 s while the same stream
 * with `lint_kg` or `list_findings` was still running past 20 s. `closeDatabase()` is the pool's own
 * close path and nothing on this teardown called it — the listener's `close` was the only resource
 * this module retired. It is retired here, after the listener, because the listener's own route
 * handlers transact on that same pool while they answer the session's last call.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { requireDimensionsPort } from "@repo/foundation";
import { createApp } from "@repo/kg/server";
import { closeDatabase } from "@repo/kg/db";
import { registerKgToolsOn } from "@repo/kg/mcp";
import type { McpDependencies } from "@repo/kg/mcp";
import { createWikiMcpServer, type ServerOptions } from "@repo/wiki/mcp";
import { INGEST_DIMENSIONS } from "@repo/wiki/ingest-service";
import { hasLiveSourceDocument, updateSourceDocumentContent } from "@repo/wiki/dimensions-source-document-content";
import { listenOn } from "@repo/wiki/http-listen";
import { writeJsonError } from "@repo/wiki/viewer-respond";

import type { McpBoundAddress } from "./server.js";

/** The variable that overrides where the graph tools send their HTTP requests. */
const KG_BASE_URL_ENV_VAR = "AKS_BASE_URL";

/**
 * What the union needs: the wiki server's own options, plus where the graph tools should call.
 *
 * `kgBaseUrl` is OPTIONAL on purpose. Absent means "let the graph MCP config decide", which
 * is exactly what the standalone stdio server does — so a caller that does not know a
 * reachable graph API leaves the configured value (or its loopback default) in place rather
 * than inventing one.
 */
export interface UnionServerOptions extends ServerOptions {
  /** Base URL the graph tools call; absent leaves the graph MCP config's own resolution. */
  readonly kgBaseUrl?: string;
  /**
   * Whether the graph tools are part of the inventory. Absent means YES, the union.
   *
   * `false` is how `host --no-graph` says "this deployment has no graph surface": the graph
   * tools are then NOT registered, so no graph-only name can be advertised (the wiki still answers
   * `list_stacks`), and no caller can reach a tool whose only route this process does not mount.
   * The default is the union, so a caller that says nothing keeps the 40-name surface.
   */
  readonly includeGraph?: boolean;
}

/**
 * Build the server both transports serve.
 *
 * Transport-agnostic, like `createWikiMcpServer`: the caller decides how the bytes arrive,
 * and this function decides only WHICH tools exist.
 *
 * @param options - Root, version, dimensions port, and the graph tools' base URL.
 * @returns A server carrying the wiki tools, the graph tools, and nothing connected yet.
 */
export function createUnionMcpServer(options: UnionServerOptions): McpServer {
  const server = createWikiMcpServer(options);
  if (options.includeGraph === false) return server;
  // The graph registration is LAST and additive: it cannot remove, rename or shadow a wiki
  // tool, and the one name both dimensions declare is excluded at the source. The wiki-corpus
  // ports are composed HERE because this package is the sanctioned joiner: the KG tool declares
  // them structurally and never imports the wiki, while the one image must update
  // `wiki.source_documents` on a Class II replacement exactly as its HTTP PUT does.
  const kgDependencies: McpDependencies = {
    ...(options.kgBaseUrl === undefined ? {} : { baseUrl: options.kgBaseUrl }),
    wikiSourceUpdate: updateSourceDocumentContent,
    wikiSourceProbe: hasLiveSourceDocument,
  };
  registerKgToolsOn(server, kgDependencies);
  return server;
}

/**
 * What the stdio transport needs beyond a transport-agnostic server: something to close when the
 * session ends.
 */
export interface UnionStdioOptions extends UnionServerOptions {
  /**
   * Closed once the session's own in-flight requests are answered, and only then.
   *
   * A listener this process bound exists to answer THIS session's graph tools and nothing else, so
   * it must not outlive it: an open server handle keeps the event loop alive, and `serve` is
   * documented to exit 0 when its client closes stdin. It must not DIE before it either — a piped
   * client's last request is still dispatching when its stdin ends.
   */
  readonly onSessionEnd?: () => Promise<void> | void;
}

/** How long the teardown waits for the requests the session already accepted to be answered. */
const DRAIN_DEADLINE_MS = 5_000;

/** The two members of a JSON-RPC frame the drain follows: an id, and whether it is a request. */
interface DrainFrame {
  readonly id?: string | number;
  readonly method?: string;
}

/**
 * Follow the requests this session accepted and has not answered yet.
 *
 * WHY the transport and not the tool handlers: the union joins registrations owned by two packages
 * and must not reach into either of them to wrap a handler. Every request the session accepts
 * arrives through `transport.onmessage` and every answer leaves through `transport.send`, so one
 * mechanism covers the wiki tools and the graph tools, and it covers a request DESPATCHED but not
 * yet at its HTTP call — which is exactly the window the defect lived in. A handler-level counter
 * would start too late, because the dispatch itself is what the `end` event beats.
 *
 * `server.connect` CHAINS any `onmessage` already present, so assigning here keeps the protocol's
 * own dispatch intact. The answer is counted only once the write has FLUSHED, so the listener is
 * retired after the reply is out, never before.
 *
 * @param transport - The transport the session will use, BEFORE `connect` installs its handler.
 * @returns The wait the session's end hook uses.
 */
function trackInFlightRequests(transport: StdioServerTransport): { whenDrained(): Promise<void> } {
  const unanswered = new Set<string>();
  let resolveDrained: (() => void) | undefined;
  const noteAnswered = (id: string): void => {
    unanswered.delete(id);
    if (unanswered.size > 0) return;
    resolveDrained?.();
    resolveDrained = undefined;
  };
  const chained = transport.onmessage;
  transport.onmessage = (message: JSONRPCMessage): void => {
    const frame = message as DrainFrame;
    if (frame.method !== undefined && frame.id !== undefined) unanswered.add(String(frame.id));
    chained?.(message);
  };
  const send = transport.send.bind(transport);
  transport.send = (message: JSONRPCMessage): Promise<void> => {
    const frame = message as DrainFrame;
    return send(message).then(() => {
      if (frame.id !== undefined) noteAnswered(String(frame.id));
    });
  };
  return {
    whenDrained: () =>
      new Promise<void>((resolve) => {
        if (unanswered.size === 0) {
          resolve();
          return;
        }
        const timer = setTimeout(resolve, DRAIN_DEADLINE_MS);
        // A teardown timer must never be the reason `serve` outlives its client: it BOUNDS the wait
        // for a call nobody will finish, it does not extend it for a call that will.
        timer.unref();
        resolveDrained = () => {
          clearTimeout(timer);
          resolve();
        };
      }),
  };
}

/**
 * Retire everything one stdio session opened, in the order that keeps its last answer honest.
 *
 * The listener first: the session's final `tools/call` reaches a graph route through it, and those
 * routes transact on the pool. The pool second: it is the handle that outlives the session when
 * nothing closes it, and `serve` is documented to exit 0 once its client closes stdin.
 *
 * A failing close is REPORTED and does not reorder the two: stderr is the only channel a stdio
 * server may write to, and a teardown that swallowed the reason the process stayed alive would
 * leave the next reader exactly where the defect left this one.
 *
 * @param onSessionEnd - The session's own close hook, when the caller supplied one.
 */
async function endSession(onSessionEnd?: () => Promise<void> | void): Promise<void> {
  try {
    await onSessionEnd?.();
  } finally {
    await closeDatabase().catch((error: unknown) => {
      process.stderr.write(`[kg] could not close the database pool: ${String(error)}\n`);
    });
  }
}

/**
 * Start the union over stdio, for the container's default mode.
 *
 * The dimensions port is REQUIRED here for the same reason `startMCPServer` requires it:
 * `serve` is an entry point a deployment starts, and a wiring mistake that handed the ingest
 * tool no port must be refused at construction rather than discovered mid-ingest. The graph
 * tools need no such port — they reach a graph API over HTTP or fail their own call.
 *
 * The `end` hook is installed whether or not the caller supplied a session hook, because the pool
 * is this process's own resource and not the listener's: a deployment that named an external graph
 * API closes nothing of ours there, and a session that read rows still has to leave.
 *
 * @param options - Root, version, dimensions port, the graph tools' base URL, and the session's
 *   own close hook.
 * @throws {MissingDimensionsPortError} when the caller supplied no dimensions port.
 */
export async function startUnionMcpServer(options: UnionStdioOptions): Promise<void> {
  const dimensionsPort = requireDimensionsPort(options.dimensionsPort, INGEST_DIMENSIONS);
  const server = createUnionMcpServer({ ...options, dimensionsPort });
  const transport = new StdioServerTransport();
  const onSessionEnd = options.onSessionEnd;
  // `end`, NOT `transport.onclose`: the SDK's stdio transport notifies `onclose` from its own
  // `close()`, and it listens for `data` and `error` only — an ended stdin never reaches it.
  // `serve` exits because an ended stdin leaves the process with no handles, so a listener bound
  // for this session would keep it alive forever without this line — and would die too early,
  // under an in-flight graph call, without the wait. The MCP server is deliberately NOT closed
  // first: `Protocol.close()` aborts in-flight request handlers, which is the call being drained.
  const drain = trackInFlightRequests(transport);
  process.stdin.once("end", () => {
    void drain.whenDrained().then(() => endSession(onSessionEnd));
  });
  await server.connect(transport);
}

/**
 * The graph API an operator named, or `undefined` when nothing is configured.
 *
 * ONE reader for "is an external graph API configured", because two callers need it for opposite
 * reasons and a second copy of the trim-and-compare would let them disagree: {@link selfServedKgBaseUrl}
 * refuses to answer when it is set, and a caller that has to decide whether to
 * bind a listener at all asks this BEFORE it has an address to offer.
 *
 * @param env - The environment to read; the process's own by default.
 * @returns The configured value, trimmed, or `undefined` when it is absent or blank.
 */
export function configuredKgBaseUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const configured = (env[KG_BASE_URL_ENV_VAR] ?? "").trim();
  return configured === "" ? undefined : configured;
}

/**
 * The base URL a graph tool should call when this process serves the graph itself.
 *
 * Two answers, and the first one is a refusal to answer: when `AKS_BASE_URL` is configured
 * the operator has already said where the graph API is, and the graph MCP config has already
 * read it, so this returns `undefined` and the configured value stands. Only when nothing is
 * configured does the listener this host bound become the answer — the graph sub-app is
 * mounted on it, so a tool call is answered by the process that accepted it.
 *
 * @param bound - The address the listener actually bound, never the requested one: `--port 0`
 *   only becomes a number after `listen`, and a tool call dialing `0` would be dead on arrival.
 * @param env - The environment to read; the process's own by default.
 * @returns The loopback-reachable base URL, or `undefined` when a configured one applies.
 */
export function selfServedKgBaseUrl(
  bound: McpBoundAddress,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (configuredKgBaseUrl(env) !== undefined) return undefined;
  return `http://${bound.host}:${bound.port}`;
}

/** The graph prefix the union's graph tools call — and the only prefix a self-served listener serves. */
const KG_TOOL_PATH_PREFIX = "/aks/v1";

/**
 * Does one URL belong to the prefix the union's graph tools call?
 *
 * @param url - The request URL, query string included.
 * @returns Whether the graph tool surface owns it.
 */
function isKgToolPath(url: string | undefined): boolean {
  const pathname = (url ?? "/").split("?")[0] ?? "/";
  return pathname === KG_TOOL_PATH_PREFIX || pathname.startsWith(`${KG_TOOL_PATH_PREFIX}/`);
}

/** A graph-only listener this process bound: the address it ACTUALLY got, and its close path. */
export interface GraphListenerHandle extends McpBoundAddress {
  /** Stop accepting, drop every open connection, and resolve once the listener is closed. */
  close(): Promise<void>;
}

/**
 * Bind the graph sub-app alone, on loopback, on an OS-assigned port.
 *
 * This is the smallest listener that can answer a graph tool in `serve` mode, and deliberately
 * NOT `startHost` with the viewer switched off: no snapshot, no mutation mount, no job registry,
 * no `/mcp`, no reaper. `createApp()` builds without binding and connects to nothing, so a boot
 * that calls this still opens no database connection.
 *
 * Two properties are structural rather than configured:
 *
 *  - the bind address is loopback and is NOT a parameter, so no caller can widen it; and
 *  - only {@link KG_TOOL_PATH_PREFIX} is dispatched, so the graph app's WRITE routes
 *    (`/documents`, `/ingest`, `/synthesize`, `POST /stacks`) are not published on a port
 *    `serve` opened on its own initiative. The union's graph tools call nothing else.
 *
 * @returns The bound address and a close path.
 */
export async function startGraphListener(): Promise<GraphListenerHandle> {
  const graph = createApp();
  const server = http.createServer((req, res) => {
    if (!isKgToolPath(req.url)) {
      writeJsonError(res, 404, "not_found", `this listener serves only ${KG_TOOL_PATH_PREFIX}`);
      return;
    }
    graph(req, res);
  });
  await listenOn(server, 0, LOOPBACK_HOST);
  const address = server.address() as AddressInfo | null;
  if (address === null) throw new Error("graph listener bound but address is null");
  let closing: Promise<void> | undefined;
  return {
    host: LOOPBACK_HOST,
    port: address.port,
    close: () =>
      (closing ??= new Promise<void>((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)));
        // A tool call's keep-alive socket would otherwise hold the process open past the session
        // that needed it, and `serve` exits 0 when its client closes stdin.
        server.closeAllConnections();
      })),
  };
}

/** The only address a self-served graph listener may bind: loopback, never `0.0.0.0`. */
const LOOPBACK_HOST = "127.0.0.1";
