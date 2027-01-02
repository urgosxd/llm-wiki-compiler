/**
 * @file test/mcp/union-inventory.ts
 * @description The tool inventory the one image must advertise, in ONE place.
 *
 * ## Why this is a module and not a literal in each suite
 *
 * Two suites assert the same inventory for different reasons: `one-image-both-mcp-surfaces`
 * because the union's CONTENT is the feature (S3), and `mcp-auth-policy` because an authenticated
 * request must reach that same surface rather than a reduced one (S5). Two copies of a 28-name
 * array drift the moment a tool is added, and the copy that drifts silently weakens whoever kept
 * it — so the literal lives here and both suites import it.
 *
 * This module intentionally contains no `describe`/`it`: importing it from a suite must not
 * register a second copy of that suite's cases.
 */

/**
 * The union the one image must advertise, sorted: the 20 wiki tools this server registers plus the
 * twenty-one KG tools, minus the duplicate — `list_stacks` is a name collision, and the wiki
 * implementation is the one that answers, so the union is 40 names and not 41. The three KG
 * additions the flow-parity work made are `list_findings`, `graph_health` and `kg_maintenance`;
 * `list_contradictions`, `list_contradiction_verdicts` and `resolve_contradiction` came later, with
 * the contradiction engine — the reader, the reader of the evaluations it was billed for, and the
 * resolver of the rows it persists — and are here for the same reason: all three are served by this
 * image, so an inventory that omitted any of them would be a lie about the surface.
 * `contradiction_veracity` is the derived view over the rows the verdict reader serves, and it is
 * here for that reason too. `retire_relationship` is the override path over extraction: it appends
 * one `EdgeRetired` event for a live relationship row and lets the projector write the mark.
 * `supersede_relationship` is the supersession act beside it: it appends one `EdgeSuperseded` event
 * and lets the same single projector mark the row replaced, and `supersede_document` is the same
 * act one grain up: one `DocumentSuperseded` event and the `stack_documents` mark in the same
 * transaction. `compile_kg` is the MCP face of the whole-stack KG compile route: it compiles one
 * Stack's knowledge graph through that route's exported handler and does not compile the wiki.
 *
 * SORTED IS LOAD-BEARING, not cosmetic. The union advertises in registration order (wiki tools
 * first, then this package's registry order, which puts `lint_kg` before `accept_finding` and both
 * last), while every suite that asserts this inventory sorts the advertised names before comparing
 * — so the literal is a sorted snapshot of the union's CONTENT, never of its registration order.
 */
export const EXPECTED_UNION_TOOLS: readonly string[] = [
  "accept_finding",
  // The WRITE compile-job tool: creates the Stack's recompile-all job through the host
  // acceptance seam (`packages/wiki/src/mcp/compile-job-tools.ts`).
  "compile_job_create",
  // The MCP face of `GET /api/compile/jobs/:jobId`: one durable compile-job view, read-only
  // (`packages/wiki/src/mcp/compile-job-tools.ts`).
  "compile_job_status",
  // The MCP face of `GET /api/compile/jobs`: this Stack's recent compile jobs, capped at 50,
  // read-only (`packages/wiki/src/mcp/compile-job-tools.ts`).
  "compile_jobs_list",
  // The MCP face of `POST /stacks/:stackId/compile-kg`, through the route's exported handler:
  // compiles one Stack's knowledge graph and does not compile the wiki (`mcp/compile-kg.ts`).
  "compile_kg",
  "compile_wiki",
  // The DERIVED veracity view: one aggregate document over the verdict rows the verdict reader
  // serves, refused with a status when the Stack holds no verdict row at all
  // (`mcp/contradiction-veracity.ts`).
  "contradiction_veracity",
  "export_okf",
  "get_context_pack",
  "get_entities",
  // The graph health report: `measureStackHealth`, the SIXTEEN axis records behind the route's
  // `scope.statement` — a different payload family from `lint_kg`'s nine axes beside a verdict.
  "graph_health",
  "ingest_job_delete",
  "ingest_job_status",
  "ingest_jobs_list",
  "ingest_source",
  // The mode-selected maintenance operations, ONE tool whose required `mode` is
  // `reclassify` | `prune` | `synthesize`, forwarding to the three routes' own core functions.
  "kg_maintenance",
  "lint_kg",
  "lint_wiki",
  // The STORED contradiction evaluations: one row per candidate the engine was BILLED for, the ones
  // the confidence gate withheld included, so the answer it paid for is readable instead of merely
  // counted (`mcp/contradiction-verdicts.ts`).
  // The QUARANTINE queue a grave judgement opens: the blocks table's reader, whose default answer
  // is the OPEN blocks a human still owes a decision for (`mcp/contradiction-blocks.ts`).
  "list_contradiction_blocks",
  "list_contradiction_verdicts",
  // The STORED contradiction findings: the one reader of `kg_contradiction_findings`, served over
  // both transports (see `mcp/contradictions.ts`), so the table stops being write-only.
  "list_contradictions",
  // The findings listing: one Stack's current lint findings as a list, which is MEDIUM's transport
  // for a finding (no acceptance filter, no verdict, no axes — see `list-findings.ts`).
  "list_findings",
  "list_link_candidates",
  "list_pages",
  "list_pending_resolutions",
  "list_stacks",
  "query_stack",
  "query_wiki",
  "read_page",
  // The MCP face of the existing document-replacement PUT, through the same shared core
  // (`mcp/replace-document.ts`): re-chunks, re-extracts and reconciles in place under the same
  // documentId, with the same wiki-corpus bridge and the same refusal tokens.
  "replace_document",
  // The WRITE half of the contradiction surface: `list_contradictions` reads the stored rows and
  // this records a human's verdict about one of them (`mcp/resolve-contradiction.ts`), on both
  // transports. It applies nothing to the graph.
  "resolve_contradiction",
  // The one-way transition that answers a block, with justified and rejected as ONE argument the way
  // `resolve_pending_resolution` takes justify and reject.
  "resolve_contradiction_block",
  "resolve_pending_resolution",
  // The override path over extraction: retires one live `ontology_relationships` row by appending
  // ONE `EdgeRetired` event and projecting the mark (`mcp/retire-relationship.ts`).
  "retire_relationship",
  "run_eval",
  "search_pages",
  // The document axis of the supersession act: marks one live `stack_documents` row replaced by
  // appending ONE `DocumentSuperseded` event and writing its mark in the same transaction
  // (`mcp/supersede-document.ts`).
  "supersede_document",
  // The supersession act: replaces one live `ontology_relationships` row by appending ONE
  // `EdgeSuperseded` event and projecting the mark (`mcp/supersede-relationship.ts`).
  "supersede_relationship",
  "traverse_stack",
  "wiki_status",
];
