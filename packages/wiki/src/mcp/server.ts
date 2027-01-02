/**
 * MCP (Model Context Protocol) server entry point for llmwiki.
 *
 * Exposes llmwiki's automated pipelines (ingest, compile, query, search,
 * lint, read, status) as MCP tools so AI agents can drive the compiler
 * without scraping CLI output. Read-only wiki views are exposed as
 * MCP resources for direct context injection.
 *
 * Transport: stdio for the CLI, and streamable HTTP when the host mounts it.
 *
 * ## Why the server is built by a factory rather than inside the starter
 *
 * The same tool set has to be reachable two ways. stdio is what a local CLI
 * client spawns; streamable HTTP is what a REMOTE consumer uses when it must not
 * ship this binary inside its own image. Two starters that each built their own
 * `McpServer` would register the tools twice in two places, and the second copy is
 * where "the HTTP surface is missing a tool" starts. One factory, two transports.
 *
 * ## Why the instructions text lives here
 *
 * It is the server-identity payload of the initialize handshake, so it has to be
 * identical no matter which transport carried the request.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { requireDimensionsPort } from "@repo/foundation";
import type { DimensionsPort } from "@repo/foundation";
import type { Dimension } from "../dimensions/index.js";
import { INGEST_DIMENSIONS } from "../services/ingest/service.js";
import { registerWikiTools } from "./tools.js";
import type { CompileJobCreatePort } from "./compile-job-tools.js";
import { registerOkfTools } from "./okf-tools.js";
import { registerWikiResources } from "./resources.js";

/**
 * The registered tool-name list is part of this package's public MCP surface, not an internal.
 *
 * The parity suite in `packages/api/src/parity/` compares the flow declaration against the real
 * registry, and the joiner has to reach the list through a PACKAGE specifier: a deep relative path
 * from one package into another is exactly the edge the topology forbids, and the lint gate says
 * so. Re-exporting it here is the one line that gives it a name.
 */
export { WIKI_MCP_TOOL_NAMES } from "./tool-names.js";
export type { CompileJobCreatePort } from "./compile-job-tools.js";

export interface ServerOptions {
  /** Project root directory the server operates on. */
  root: string;
  /** Server version surfaced to MCP clients in the initialize handshake. */
  version: string;
  /**
   * The configured dimensions, resolved by the caller that owns the join.
   *
   * The server does not name the joining package and never will: the value crosses
   * as foundation's interface, exactly like the ingest service's own seam. Absent
   * means the ingest tool resolves the dimensions internally, which is what keeps a
   * directly-constructed server usable; {@link startMCPServer} REQUIRES it, because
   * that is the entry point the container starts and a wiring mistake there must be
   * refused at construction rather than discovered mid-ingest.
   */
  dimensionsPort?: DimensionsPort<Dimension>;
  /**
   * Host compile-job acceptance port, declared structurally so this package never imports
   * the host. Registered unconditionally: an absent port answers the seam's own
   * `jobs_unavailable` refusal with the same message text.
   */
  compileJobCreate?: CompileJobCreatePort;
}

/**
 * Build the MCP server with every tool and resource registered.
 *
 * Transport-agnostic on purpose: the caller decides how the bytes arrive.
 *
 * @param options - Root directory and the version reported to clients.
 * @returns A server that has not been connected to a transport yet.
 */
export function createWikiMcpServer(options: ServerOptions): McpServer {
  const { root, version, dimensionsPort, compileJobCreate } = options;
  const server = new McpServer({ name: "llmwiki", version }, {
    instructions:
      "llmwiki is a knowledge compiler. Use ingest_source to add raw sources, " +
      "compile_wiki to run the LLM pipeline, query_wiki for grounded answers, " +
      "search_pages to retrieve relevant pages, and run_eval to score wiki quality. " +
      "read_page, lint_wiki, wiki_status, and run_eval (fast suite, record: false) work without an API key " +
      "and do not mutate state. " +
      "ingest_job_status and ingest_jobs_list read durable async-ingest job records, so they answer " +
      "across a host restart. ingest_job_delete removes a job record that has settled or stopped " +
      "making progress, so a job that can never finish can be cleared.",
  });

  registerWikiTools(server, root, dimensionsPort, compileJobCreate);
  registerOkfTools(server, root);
  registerWikiResources(server, root);
  return server;
}

/**
 * Start the MCP server bound to stdio transport.
 * Resolves once the transport closes (typically when the parent process exits).
 *
 * @param options - Root directory and server version (the container entry passes its
 *                  own version so the server doesn't need to read package.json).
 * @throws {MissingDimensionsPortError} when the caller supplied no dimensions port.
 *   REQUIRED here, and refused at construction rather than mid-ingest: this is the
 *   entry point the `serve` mode starts, so a missing port is a wiring mistake made
 *   by whoever built this call, and the failure to refuse is the one that ships.
 */
export async function startMCPServer(options: ServerOptions): Promise<void> {
  // The refusal is the POINT of taking the port here: `requireDimensionsPort`
  // throws `MissingDimensionsPortError` naming the dimensions this server's ingest
  // tool writes, before a transport is ever connected.
  const dimensionsPort = requireDimensionsPort(options.dimensionsPort, INGEST_DIMENSIONS);
  const server = createWikiMcpServer({ ...options, dimensionsPort });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
