/**
 * @file packages/llmwiki-kg/ts/src/mcp/compile-kg-tools.ts
 * @description The `compile_kg` registry entry, declared in its own slice so `tools.ts` stays
 * inside the file-size budget and the entry is spliced in registration order.
 *
 * ## Why the description states the KG-only scope, the shape and the refusals
 *
 * `compile_kg` is the MCP face of `POST /stacks/:stackId/compile-kg`, so a client reading the
 * description has to learn the three things it would otherwise assume the other way: the tool
 * compiles the Stack's knowledge graph ONLY and never the wiki (which is `compile_wiki`), the
 * accepted answer is the route's 200 `CompileKgResultDto` body unchanged rather than a wrapper,
 * and the refusals come in two shapes — the route's own tokens in a refused JSON payload with
 * `isError` unset, and argument errors as `isError` results naming the field.
 */
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

import { REQUIRED_STACK_DESCRIPTION } from "./tool-description.js";

/** The `compile_kg` description: the stack-level compile contract over MCP. */
const COMPILE_KG_DESCRIPTION =
  "Compile the knowledge graph (KG) of one AKS Knowledge Stack, mirroring" +
  " POST /stacks/:stackId/compile-kg through that route's exported handler and core: it compiles" +
  " every live document of the Stack sequentially under the compile lock and returns the" +
  " Stack-level CompileKgResultDto summary as JSON, exactly the route's 200 body unmodified:" +
  " stackId, documents (one entry per live document with documentId, filename, status, counters," +
  " durationMs, and an optional error or skip reason) and totals (documents, compiled, skipped," +
  " failed, findingsCreated, durationMs)." +
  " Use it after replace_document or an ingest when the compiled knowledge graph should follow" +
  " those changes. It compiles the Stack's knowledge graph only; it does not compile the wiki" +
  " (call compile_wiki for that)." +
  " A withheld contradiction is not a refusal: the 200 body carries that document as status" +
  " failed with its error sentence." +
  " A domain refusal is a JSON payload with isError unset: { outcome: \"refused\", reason," +
  " message } carrying the route's own tokens (invalid_request, unknown_stack, stack_inactive," +
  " stack_lookup_failed, busy, provider_unavailable, internal_error); a missing, non-string or" +
  " blank stackId is an error result naming the field." +
  " This operation calls the configured extraction provider. " +
  REQUIRED_STACK_DESCRIPTION;

/**
 * The `compile_kg` entry spliced into the registry by `./tools.ts`.
 *
 * Declared here rather than inlined there so the registry file stays inside its size budget; its
 * position in the array is its registration order.
 */
export const COMPILE_KG_TOOLS: readonly Tool[] = [
  {
    name: "compile_kg",
    description: COMPILE_KG_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        stackId: { type: "string", description: REQUIRED_STACK_DESCRIPTION },
      },
      required: ["stackId"],
    },
  },
];
