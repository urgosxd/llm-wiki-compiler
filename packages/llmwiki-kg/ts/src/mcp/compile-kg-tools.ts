/**
 * @file packages/llmwiki-kg/ts/src/mcp/compile-kg-tools.ts
 * @description The `compile_kg` registry entry, declared in its own slice so `tools.ts` stays
 * inside the file-size budget and the entry is spliced in registration order.
 *
 * ## Why the description states both branches, the compile mode and the refusals
 *
 * `compile_kg` is the MCP face of `POST /stacks/:stackId/compile-kg` (with only `stackId`) and of
 * `POST /stacks/:stackId/documents/:doc_id/compile` (with `documentId`), so a client reading the
 * description has to learn the things it would otherwise assume the other way: the tool compiles
 * the Stack's knowledge graph ONLY and never the wiki (which is `compile_wiki`), `mode` selects
 * `changed` (the default, incremental compilation) or `all` (re-extracts every chunk) on both
 * branches, `dryRun` applies ONLY with `documentId` because the Stack-level route has no dry run,
 * the accepted answer is the route's 200 body unchanged rather than a wrapper, and the refusals come
 * in two shapes — the route's own tokens in a refused JSON payload with `isError` unset, and
 * argument errors as `isError` results naming the field.
 */
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

import { COMPILE_MODES } from "../routes/ingest/models.js";
import { REQUIRED_STACK_DESCRIPTION } from "./tool-description.js";

/** The `compile_kg` description: both KG compile routes over MCP. */
const COMPILE_KG_DESCRIPTION =
  "Compile the knowledge graph (KG) of one AKS Knowledge Stack. It compiles the Stack's knowledge" +
  " graph only; it does not compile the wiki (call compile_wiki for that), and it never writes a" +
  " page." +
  " Use it after replace_document or an ingest when the compiled knowledge graph should follow" +
  " those changes." +
  " With only stackId it mirrors POST /stacks/:stackId/compile-kg through that route's exported" +
  " handler and core: it compiles every live document of the Stack sequentially under the compile" +
  " lock and returns the Stack-level CompileKgResultDto summary as JSON, exactly the route's 200" +
  " body unmodified: stackId, documents (one entry per live document with documentId, filename," +
  " status, counters, durationMs, and an optional error or skip reason) and totals (documents," +
  " compiled, skipped, failed, findingsCreated, durationMs, reusedChunks, extractedChunks," +
  " skippedDocuments). A withheld contradiction is not a" +
  " refusal on this branch: the 200 body carries that document as status failed with its error" +
  " sentence." +
  " With documentId it mirrors POST /stacks/:stackId/documents/:doc_id/compile through that" +
  " route's exported handler and core: it compiles that single document and returns the" +
  " CompileResultDto body unmodified (document_id, chunks_read, entities_extracted," +
  " entities_in_stack, relationships_extracted, relationships_written, relationships_in_stack," +
  " descriptions_synthesized, extraction_pending, contradiction_assessment," +
  " contradiction_findings, contradiction_reason, contradiction_detail, reused_chunks," +
  " extracted_chunks)." +
  " mode selects the compile mode on both branches: changed (the default) compiles incrementally," +
  " reusing cached chunk extractions and skipping unchanged documents, while all re-extracts every" +
  " chunk. The mode is never echoed as a key in a response body; the additive counters (and" +
  " the changed-mode plan numbers) report what it did." +
  " dryRun applies ONLY with documentId: true returns the CompilePlan spend-brake plan (dry_run," +
  " planned_chunks, planned_chat_requests, cap, would_refuse, reused_chunks) and writes nothing," +
  " while false or absent runs the real compile. In changed mode planned_chunks counts the cache-miss" +
  " extraction requests and reused_chunks counts chunks reused from the L1 ledger or L2 cache." +
  " dryRun true without documentId is refused with the" +
  " invalid_request token because the Stack-level compile-kg route has no dry run; dryRun false" +
  " without documentId behaves as absent." +
  " Results are the bare route bodies per branch (CompileKgResultDto, CompileResultDto or" +
  " CompilePlan), never wrapped in an outcome discriminator." +
  " Refusals on the documentId branch: 409 busy becomes a refused payload" +
  " { outcome: \"refused\", documentId, reason: \"busy\", message } with isError unset; 409" +
  " compile_withheld_by_contradiction becomes { outcome: \"refused\", documentId, reason," +
  " message, pending } keeping the route's pending object (tokens, findingIds, nextStep) whole;" +
  " any tokenless detail (404 unknown document, 409 no stored chunks or verdict, 413 over cap," +
  " 500 cap defect or validation array) becomes an error result carrying the HTTP sentence" +
  " verbatim." +
  " A Stack-level domain refusal is a JSON payload with isError unset:" +
  " { outcome: \"refused\", reason, message } carrying the route's own tokens (invalid_request," +
  " unknown_stack, stack_inactive, stack_lookup_failed, busy, provider_unavailable," +
  " internal_error)." +
  " Argument errors are error results naming the field: a missing, non-string or blank stackId;" +
  " a non-string, blank or non-UUID documentId; a non-boolean dryRun; a non-string mode" +
  " (Error: 'mode' must be a string.) or a mode outside all and changed" +
  " (Error: 'mode' must be one of all, changed.)." +
  " This operation calls the configured extraction provider; a dry run calls none. " +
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
        documentId: {
          type: "string",
          description:
            "Optional: the UUID of one document in this Stack to compile. When present the tool" +
            " routes to POST /stacks/:stackId/documents/:doc_id/compile and returns its" +
            " CompileResultDto body. Single-document compile respects the same mode option (changed by" +
            " default). Omit to compile the whole Stack through POST /stacks/:stackId/compile-kg.",
        },
        dryRun: {
          type: "boolean",
          description:
            "Optional: spend-brake plan, ONLY with documentId. true returns the CompilePlan" +
            " (dry_run, planned_chunks, planned_chat_requests, cap, would_refuse, reused_chunks)" +
            " and writes nothing; false or absent runs the real compile. In changed mode" +
            " planned_chunks counts cache-miss extraction requests and reused_chunks counts reused" +
            " chunks. true without documentId is refused" +
            " invalid_request because the Stack-level compile-kg route has no dry run; false" +
            " without documentId behaves as absent.",
        },
        mode: {
          type: "string",
          enum: [...COMPILE_MODES],
          description:
            "Optional: compile mode on either branch, default changed. changed compiles" +
            " incrementally, reusing cached chunk extractions and skipping unchanged documents;" +
            " all compiles every live document and re-extracts every chunk. An unknown value is" +
            " refused as an argument error.",
        },
      },
      required: ["stackId"],
    },
  },
];
