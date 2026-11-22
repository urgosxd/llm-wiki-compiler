/**
 * @file test/mcp/union-inventory.ts
 * @description The tool inventory the one image must advertise, in ONE place.
 *
 * ## Why this is a module and not a literal in each suite
 *
 * Two suites assert the same inventory for different reasons: `one-image-both-mcp-surfaces`
 * because the union's CONTENT is the feature (S3), and `mcp-auth-policy` because an authenticated
 * request must reach that same surface rather than a reduced one (S5). Two copies of a 21-name
 * array drift the moment a tool is added, and the copy that drifts silently weakens whoever kept
 * it — so the literal lives here and both suites import it.
 *
 * This module intentionally contains no `describe`/`it`: importing it from a suite must not
 * register a second copy of that suite's cases.
 */

/**
 * The union the one image must advertise, sorted: the 16 wiki tools this server registers plus the
 * six KG tools, minus the duplicate — `list_stacks` is a name collision, and the wiki
 * implementation is the one that answers, so the union is 21 names and not 22.
 *
 * SORTED IS LOAD-BEARING, not cosmetic. The union advertises in registration order (wiki tools
 * first, then this package's registry order, which puts `lint_kg` before `accept_finding` and both
 * last), while every suite that asserts this inventory sorts the advertised names before comparing
 * — so the literal is a sorted snapshot of the union's CONTENT, never of its registration order.
 */
export const EXPECTED_UNION_TOOLS: readonly string[] = [
  "accept_finding",
  "compile_wiki",
  "export_okf",
  "get_context_pack",
  "get_entities",
  "ingest_job_delete",
  "ingest_job_status",
  "ingest_jobs_list",
  "ingest_source",
  "lint_kg",
  "lint_wiki",
  "list_pending_resolutions",
  "list_stacks",
  "query_stack",
  "query_wiki",
  "read_page",
  "resolve_pending_resolution",
  "run_eval",
  "search_pages",
  "traverse_stack",
  "wiki_status",
];
