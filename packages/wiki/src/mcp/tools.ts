/**
 * MCP tool registrations for llmwiki.
 *
 * Each tool wraps an existing pipeline function (ingest, compile, query,
 * search, read, lint, status, context-pack, eval) and converts its structured result into
 * an MCP CallToolResult. Tools that need an LLM provider validate the
 * provider lazily — the server itself starts without credentials so
 * read-only tools always work.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DimensionsPort } from "@repo/foundation";
import { generateAnswer } from "../commands/query.js";
import { compileAndReport } from "../compiler/index.js";
import { buildContextPack } from "../context/build.js";
import { createDimensionsDatabase } from "../dimensions/activation.js";
import { IngestBlockedByThreat } from "../dimensions/coordinator.js";
import type { Dimension } from "../dimensions/index.js";
import {
  withEmbeddingStoreSource,
  withPageScan,
  withPageSource,
  withRegistrySource,
} from "../dimensions/wiki/page-source-seam.js";
import { createPageListingSource } from "../dimensions/wiki/page-write-sink.js";
import { runEval, DEFAULT_SAMPLE_SIZE } from "../eval/index.js";
import { lint } from "../linter/index.js";
import { getPage } from "../pages/list.js";
import type { PageListingSource, PageRef } from "../pages/list.js";
import { readPageRecord } from "../pages/read.js";
import { loadNonDefaultProfile } from "../profile/block.js";
import { pickSearchRefs, loadSelectedRefs } from "../search/retrieval.js";
import { ingestSource } from "../services/ingest/service.js";
import { collectStatus } from "../status/collect.js";
import { isSlugSafe } from "../utils/page-identity.js";
import {
  ensureCompileProviderAvailable,
  ensureProviderAvailable,
} from "../utils/provider-guard.js";
import { COMPILE_MODES, DEFAULT_COMPILE_MODE } from "../utils/types.js";
import { jsonResult, errorResult } from "./result.js";
import { registerCompileJobTools, type CompileJobCreatePort } from "./compile-job-tools.js";
import { registerJobTools } from "./job-tools.js";
import { registerResolutionTools } from "./resolution-tools.js";
import { ingestBlockedRefusal } from "./resolution-tools.js";
import { registerStackTools } from "./stack-tools.js";
import { registerWikiReadTools } from "./wiki-read-tools.js";
import { STACK_ARG_REQUIRED_NOTE, STACK_ID_SCHEMA } from "./stack-arg.js";
import { isRefusal, refusalResult, withRequestEnv } from "./tenant-db.js";

/** Register every wiki tool on the given MCP server instance. */
export function registerWikiTools(
  server: McpServer,
  root: string,
  dimensionsPort?: DimensionsPort<Dimension>,
  compileJobCreate?: CompileJobCreatePort,
): void {
  registerIngestTool(server, root, dimensionsPort);
  registerCompileTool(server, root);
  registerWikiReadTools(server, root);
  registerEvalTool(server, root);
  registerJobTools(server);
  registerCompileJobTools(server, root, compileJobCreate);
  registerStackTools(server);
  registerResolutionTools(server, root);
}

function registerIngestTool(
  server: McpServer,
  root: string,
  dimensionsPort?: DimensionsPort<Dimension>,
): void {
  server.registerTool(
    "ingest_source",
    {
      title: "Ingest Source",
      description:
        "Ingest a URL or a local .md/.txt file into the Stack named by `stackId`: the " +
        "source is fetched and extracted, its document is recorded for that Stack, and " +
        "the call returns the saved filename, character count, and whether content was " +
        "truncated to fit the size limit. " +
        STACK_ARG_REQUIRED_NOTE,
      inputSchema: {
        source: z
          .string()
          .describe("URL (http/https) or absolute path to a .md/.txt file"),
        stackId: STACK_ID_SCHEMA,
      },
    },
    async ({ source, stackId }) => {
      // @cite-anchor: ingest-source-handler
      // The tool's argument is the ONLY source of the Stack here: `withRequestEnv`
      // refuses an id this deployment cannot serve, and the service is handed the id
      // directly so it never resolves a default Stack of its own.
      // The dimensions travel beside the Stack, both injected by whoever built the
      // server: the caller that owns the join resolves them, and this tool only
      // forwards them. Omitted means the service resolves them internally, which is
      // why a directly-constructed server still ingests.
      try {
        const result = await withRequestEnv(stackId, (env) =>
          ingestSource(root, source, undefined, env, { stackId }, dimensionsPort),
        );
        if (isRefusal(result)) return refusalResult(result);
        return jsonResult(result);
      } catch (error) {
        // S1, S4: a blocked ingest is a QUESTION, and the token that answers it must reach the
        // caller. Letting it propagate would have the SDK report it as `IngestBlockedByThreat: …`
        // — an error a client can show and cannot act on.
        if (error instanceof IngestBlockedByThreat) return ingestBlockedRefusal(error);
        throw error;
      }
    },
  );
}

function registerCompileTool(server: McpServer, root: string): void {
  server.registerTool(
    "compile_wiki",
    {
      title: "Compile Wiki",
      description:
        "Run the compile pipeline: extract concepts from sources, generate wiki pages, " +
        "resolve interlinks, and rebuild the index. " +
        `mode selects the compile mode: ${DEFAULT_COMPILE_MODE} (the default) extracts only ` +
        "new or changed sources and skips unchanged ones, while all is a forced full " +
        "compile that re-extracts and re-renders every source. " +
        "Requires an LLM provider with credentials. " +
        STACK_ARG_REQUIRED_NOTE,
      inputSchema: {
        stackId: STACK_ID_SCHEMA,
        mode: z
          .enum(COMPILE_MODES)
          .optional()
          .describe(
            `${DEFAULT_COMPILE_MODE} (the default) compiles incrementally, extracting only ` +
              "new or changed sources and skipping unchanged ones; all forces a full compile " +
              "that re-extracts and re-renders every source",
          ),
      },
    },
    async ({ stackId, mode }) => {
      ensureCompileProviderAvailable();
      // Compile WRITES pages, so the Stack it is given decides which tenant the output
      // lands in. The run's environment IS that Stack: the pipeline resolves every
      // seam, the compile state, the database handle and the journal from it, and every
      // one of those defaults to `process.env` — the deployment this process serves,
      // not the Stack the caller named. So the per-request env is handed over
      // explicitly rather than left implicit. An omitted mode is not forwarded, leaving
      // the options object identical to the pre-mode shape; the compiler resolves its own
      // default.
      const result = await withRequestEnv(stackId, (env) =>
        compileAndReport(root, { env, ...(mode === undefined ? {} : { mode }) }),
      );
      if (isRefusal(result)) return refusalResult(result);
      return jsonResult(result);
    },
  );
}

function registerEvalTool(server: McpServer, root: string): void {
  server.registerTool(
    "run_eval",
    {
      title: "Run Eval",
      description:
        "Run the wiki quality eval harness. fast suite checks health and citation " +
        "coverage without LLM calls. full suite also LLM-judges a sample of citations " +
        "(requires an LLM provider). " +
        "Set record: true to append results to eval history (default false — read-only). " +
        STACK_ARG_REQUIRED_NOTE,
      inputSchema: {
        suite: z
          .enum(["fast", "full"])
          .optional()
          .default("fast")
          .describe(
            "fast=no LLM calls, full=includes citation support (requires LLM provider)",
          ),
        sampleSize: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe(
            `Citations to sample for citation support (full suite only, default ${DEFAULT_SAMPLE_SIZE})`,
          ),
        record: z
          .boolean()
          .optional()
          .default(false)
          .describe(
            "Append results to eval history (default false; set true to persist a checkpoint)",
          ),
        stackId: STACK_ID_SCHEMA,
      },
    },
    async ({ suite, sampleSize, record, stackId }) => {
      // `runEval` reads the project through the same env the seams use, so wrapping it
      // is enough to make the eval describe the named Stack instead of the bound one.
      const report = await withRequestEnv(stackId, () =>
        runEval(root, suite, sampleSize ?? DEFAULT_SAMPLE_SIZE, record ?? false),
      );
      if (isRefusal(report)) return refusalResult(report);
      return jsonResult(report);
    },
  );
}

/** A 64-character lowercase-hex sha256 digest — the same grammar the manifest and the CLI's `--sha256` flag enforce. */
const ARTIFACT_SHA256_PATTERN = /^[0-9a-f]{64}$/;

