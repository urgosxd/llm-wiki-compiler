/**
 * @file src/mcp/pages-tools.ts
 * @description The `list_pages` MCP tool: one Stack's compiled pages, read-only.
 *
 * ## Why this tool exists
 *
 * `search_pages` ranks pages against a question and `read_page` fetches one by slug,
 * and neither answers the question an agent asks before either of those: WHAT is
 * compiled here. A listing is the cheapest way for an agent to find a page's slug
 * before reading it, and the alternative today is a search with a fabricated
 * question, whose ranking decides which pages a caller is even allowed to see.
 *
 * ## Why it sits on `listPages` and not on a reader of its own
 *
 * `listPages` (`pages/list.ts`) is the operation: it filters, sorts and pages, and it
 * already takes a `pageSource`, which is the seam that answers rows for a Stack and
 * leaves the on-disk scan in place when the project has none. A second listing built
 * here would have to re-implement the archive/orphan filters and the cursor contract,
 * and the copy that drifted would be the one a caller got. The tool therefore decides
 * only WHICH arguments exist and how a refusal is reported.
 *
 * ## Why the Stack is resolved here rather than inside `listPages`
 *
 * `listPages` takes no `stackId`: it takes the source that Stack resolves to. The
 * resolution is the same one every Stack-scoped read uses — `withRequestEnv` refuses a
 * Stack this deployment cannot serve, `withPageSource` turns the resolved authority
 * into the listing source — so `list_pages` cannot disagree with `wiki_status` or
 * `read_page` about which backend answered, and an unknown Stack is a refusal rather
 * than an empty listing that reads as "nothing is compiled".
 *
 * ## Why the description says read-only in words
 *
 * This repository has no `annotations`/`readOnlyHint`/`idempotent` key on any tool, so
 * the read-only promise has no machine-readable field to live in. It is stated in the
 * description AND it is true of the handler: the only thing this module calls is a
 * read of pages.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { isDatabaseConfigured } from "../dimensions/activation.js";
import { NO_DATABASE_CONFIGURED } from "../dimensions/stack-authority.js";
import type { StackAuthority } from "../dimensions/stack-authority.js";
import { listPages } from "../pages/list.js";
import { withPageSource } from "../dimensions/wiki/page-source-seam.js";
import { jsonResult } from "./result.js";
import { isRefusal, refusalResult, withRequestEnv } from "./tenant-db.js";
import { STACK_ARG_REQUIRED_NOTE, STACK_ID_SCHEMA } from "./stack-arg.js";

/**
 * The `list_pages` description.
 *
 * Module-level rather than inline: the boundary between "a row without a body" and
 * "a row with one" is what a caller plans around, so it is stated in full instead of
 * being trimmed to fit a function's line budget.
 */
const LIST_PAGES_DESCRIPTION =
  "List this Stack's compiled wiki pages, one page per row, ordered by page " +
  "directory then slug. Read-only: nothing is compiled, written or moved. " +
  "Each row carries `slug`, `pageDirectory`, `title`, `summary`, `tags` and `links`; " +
  "page BODIES are omitted unless `includeBody` is true, so the listing is cheap by " +
  "default and the body is opt-in. `limit` bounds one batch (1..200) and `cursor` " +
  "continues it: the answer carries a `cursor` only when another batch follows, so " +
  "its ABSENCE means the listing is exhausted. Archived and orphaned pages are " +
  "excluded unless `includeArchived` or `includeOrphaned` says otherwise. A " +
  "`warnings` key appears when this project's compile journal is pending or " +
  "unreadable, so partial post-crash state is never presented as a complete listing. " +
  STACK_ARG_REQUIRED_NOTE;

/**
 * The `list_pages` argument shape.
 *
 * `stackId` is required, and the optional arguments are exactly the ones `listPages`
 * reads: nothing here is invented for the tool, because an argument the operation
 * ignores would advertise a filter that does not filter.
 */
function listPagesInputSchema() {
  return {
    stackId: STACK_ID_SCHEMA,
    limit: z
      .number()
      .int()
      .min(1)
      .max(200)
      .optional()
      .describe("How many pages to return in this batch (1..200; all of them when omitted)."),
    cursor: z
      .string()
      .optional()
      .describe("Opaque continuation cursor taken from a previous answer's `cursor`."),
    includeBody: z
      .boolean()
      .optional()
      .describe("Include each page's full markdown `body` (default false)."),
    includeArchived: z
      .boolean()
      .optional()
      .describe("Include pages frontmatter-flagged `archived: true` (default false)."),
    includeOrphaned: z
      .boolean()
      .optional()
      .describe("Include pages frontmatter-flagged `orphaned: true` (default false)."),
  };
}

/**
 * Register the `list_pages` tool.
 *
 * @param server - MCP server to register on.
 * @param root - Absolute path to the wiki project root.
 */
export function registerPageTools(server: McpServer, root: string): void {
  server.registerTool(
    "list_pages",
    {
      title: "List Pages",
      description: LIST_PAGES_DESCRIPTION,
      inputSchema: listPagesInputSchema(),
    },
    async (options) => {
      const listed = await withRequestEnv(options.stackId, (env) =>
        // `pageSource === undefined` keeps the on-disk scan, so a project with no Stack
        // rows and a Stack-backed one are answered by the same call.
        withPageSource(
          env,
          (pageSource) => listPages(root, { ...options, pageSource }),
          pageSourceAuthority(env),
        ),
      );
      // An unknown or unreachable Stack is a REFUSAL: an empty listing would be a
      // well-formed answer to a question the caller did not ask.
      if (isRefusal(listed)) return refusalResult(listed);
      return jsonResult(listed);
    },
  );
}

/**
 * The backend THIS deployment can answer from, when the seam would decide otherwise.
 *
 * ## Why the tool states it at all
 *
 * `withRequestEnv` carries the caller's Stack id into the request environment, and the
 * seam settles a NAMED id as the row backend before it ever looks at whether a database
 * is configured. On a deployment with no database there are no rows to read, so that
 * settlement would hand the listing a handle to the vendored default DSN and fail on a
 * connection instead of reading the pages that are on disk. Naming the file authority
 * here is what makes S2 true: rows and disk BOTH answer, decided by the one predicate
 * that already decides it everywhere else.
 *
 * With a database configured this returns `undefined`, so the seam stays the only
 * decider and a named Stack resolves to its rows exactly as `wiki_status` does.
 *
 * @param env - The request environment the call runs with.
 * @returns The file authority when nothing can hold rows, else `undefined`.
 */
function pageSourceAuthority(env: NodeJS.ProcessEnv): StackAuthority | undefined {
  return isDatabaseConfigured(env) ? undefined : { kind: "file", reason: NO_DATABASE_CONFIGURED };
}
