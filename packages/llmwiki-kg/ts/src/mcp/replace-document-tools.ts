/**
 * @file packages/llmwiki-kg/ts/src/mcp/replace-document-tools.ts
 * @description The `replace_document` registry entry, declared in its own slice so `tools.ts`
 * stays inside the file-size budget and the entry is spliced in registration order.
 *
 * ## Why the description states the refusals, the shape and the no-auto-compile rule
 *
 * A client reads the description to decide what to send and what came back. The tool is the MCP
 * twin of `PUT /stacks/:stackId/documents/:documentId`, so the description names the same refusal
 * tokens in the established payload shape, the complete response document, the 25 MiB content cap,
 * the `.md` filename default, the route's `reason`/`actor` defaults, and the one act the tool does
 * NOT perform: compiling.
 */
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

import { REQUIRED_STACK_DESCRIPTION } from "./tool-description.js";

/** The `replace_document` description: the PUT contract over MCP, and what it leaves to the caller. */
const REPLACE_DOCUMENT_DESCRIPTION =
  "Replace one document's content in place under the SAME documentId, mirroring" +
  " PUT /stacks/:stackId/documents/:documentId through the same shared core: re-chunks in place" +
  " (deleting surplus chunks), re-extracts, reconciles the graph subjects the source no longer" +
  " states, and updates the document's live wiki source row when one is linked." +
  " The document row, filename and storage_path are kept; nothing is deleted." +
  " content is the full UTF-8 markdown string (required, capped at 25 MiB of UTF-8 bytes)." +
  " filename is optional and used only to classify the extension (default extension .md, e.g." +
  " doc.md; normalised like HTTP, so .MD and .markdown count as .md); the stored filename never" +
  " changes." +
  " reason and actor are optional and recorded on the reconciliation events; when omitted they" +
  " default to the route's own values, source_replaced and documents-api." +
  " The answer is the complete DocumentReplaceResponse JSON document: documentId, sourceHash," +
  " chunks, retiredEdges, wikiSourceUpdated, wikiSource (updated, not_linked or unchanged) and an" +
  " optional assessment." +
  " A domain refusal is a JSON payload with isError unset: { outcome: \"refused\", documentId," +
  " reason, message } plus existingDocumentId on hash_conflict, with the same tokens the PUT" +
  " answers (stack_not_found, document_not_found, already_superseded, extension_mismatch," +
  " hash_conflict, source_not_updatable, invalid_file, payload_too_large, provider_unavailable);" +
  " a missing, non-string or blank argument is an error result naming the field." +
  " It does not compile any page or graph: like the UI, call compile_wiki (wiki MCP) or the" +
  " compile-kg route afterwards when the compiled view should follow the replacement." +
  " This operation calls the configured embedding and extraction provider. " +
  REQUIRED_STACK_DESCRIPTION;

/**
 * The `replace_document` entry spliced into the registry by `./tools.ts`.
 *
 * Declared here rather than inlined there so the registry file stays inside its size budget; its
 * position in the array is its registration order.
 */
export const REPLACE_DOCUMENT_TOOLS: readonly Tool[] = [
  {
    name: "replace_document",
    description: REPLACE_DOCUMENT_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        stackId: { type: "string", description: REQUIRED_STACK_DESCRIPTION },
        documentId: {
          type: "string",
          description:
            "Required: the id of the live stack_documents row in this Stack whose content is" +
            " replaced in place. The document keeps its id, filename and storage path.",
        },
        content: {
          type: "string",
          description:
            "Required: the full replacement content as a UTF-8 markdown string, capped at 25 MiB" +
            " of UTF-8 bytes. Identical bytes are a no-op answering wikiSource unchanged.",
        },
        filename: {
          type: "string",
          description:
            "Optional: a filename such as doc.md used ONLY to classify the extension, default" +
            " extension .md (normalised like HTTP: .MD and .markdown count as .md). The stored" +
            " filename is never changed.",
        },
        reason: {
          type: "string",
          description:
            "Optional: why the source is replaced, recorded on the reconciliation events. Defaults" +
            " to source_replaced (the HTTP route's own act).",
        },
        actor: {
          type: "string",
          description:
            "Optional: who says they made this replacement, recorded as PROVIDED, NOT VERIFIED on" +
            " the reconciliation events. Defaults to documents-api (the HTTP route's own act).",
        },
      },
      required: ["stackId", "documentId", "content"],
    },
  },
];
