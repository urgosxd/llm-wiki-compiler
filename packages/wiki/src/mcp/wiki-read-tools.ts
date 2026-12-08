/**
 * @file src/mcp/wiki-read-tools.ts
 * @description The MCP tools that READ the compiled wiki, each addressable per Stack.
 *
 * ## Why these live apart from `tools.ts`
 *
 * `tools.ts` was already past the project's 400-line ceiling before Stack addressing
 * existed. Adding a `stackId` argument to seven registrations there would have meant
 * either a larger file or a second ceiling exemption, and the file ceiling is the one
 * rule that keeps a registrations module reviewable. The split is by READ vs WRITE,
 * which is the axis a reviewer already uses: nothing here mutates a project, so the
 * whole file can be audited for tenant isolation without also auditing ingest.
 *
 * ## Why every tool takes `stackId`, including the ones that end up from disk
 *
 * A wiki can be served from rows or from files, and which one a caller gets is not
 * something the caller should have to know in order to ask. The argument says WHICH
 * Stack to look at; the seams decide whether that Stack resolves to rows. Passing it
 * only to the readers that happen to hit a database today would bake this
 * deployment's storage shape into the tool surface.
 *
 * The argument is REQUIRED and nothing is inherited from the process environment on
 * the tool path: a single-Stack deployment must name its Stack explicitly too. S6 keeps
 * that inheritance for resources only, which have no input schema to carry an argument.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { generateAnswer } from "../commands/query.js";
import { buildContextPack } from "../context/build.js";
import type { PageContentSeam } from "../dimensions/wiki/page-content-seam.js";
import { withPageContentSeam } from "../dimensions/wiki/page-content-seam.js";
import {
  withEmbeddingStoreSource,
  withPageScan,
  withRegistrySource,
  withSourceDocuments,
} from "../dimensions/wiki/page-source-seam.js";
import { lint } from "../linter/index.js";
import { pageLinkRefs } from "../pages/read.js";
import type { PageLinkRef } from "../pages/read.js";
import { assertSafeSlug } from "../viewer/path-safety.js";
import { parseQualifiedPageId, qualifiedPageId } from "../utils/page-id.js";
import { loadSelectedRefs } from "../search/retrieval.js";
import { collectStatus } from "../status/collect.js";
import { ensureProviderAvailable } from "../utils/provider-guard.js";
import { registerPageTools } from "./pages-tools.js";
import { jsonResult } from "./result.js";
import { isRefusal, refusalResult, withRequestEnv } from "./tenant-db.js";
import type { Refusal } from "./tenant-db.js";
import { STACK_ARG_REQUIRED_NOTE, STACK_ID_SCHEMA } from "./stack-arg.js";
import { searchPagesPayload } from "./search-pages-payload.js";

/** The namespace `read_page` searches. */
const READ_DIRECTORIES = ["concepts"] as const;

/**
 * Register the read-only wiki tools.
 *
 * @param server - MCP server to register on.
 * @param root - Absolute path to the wiki project root.
 */
export function registerWikiReadTools(server: McpServer, root: string): void {
  registerQueryTool(server, root);
  registerSearchTool(server, root);
  registerReadTool(server, root);
  registerLintTool(server, root);
  registerStatusTool(server, root);
  registerContextPackTool(server, root);
  registerPageTools(server, root);
}

function registerQueryTool(server: McpServer, root: string): void {
  server.registerTool(
    "query_wiki",
    {
      title: "Query Wiki",
      description:
        "Ask a natural-language question. Selects relevant pages with the LLM, " +
        "loads them, and returns a grounded answer with citations. save=true is " +
        "REFUSED: the wiki stores concepts, and an answer is not one, so the answer " +
        "comes back with publicationRefusal and no saved slug. Set debug=true to include the " +
        "selected chunks and their scores. Requires an LLM provider. " +
        STACK_ARG_REQUIRED_NOTE,
      inputSchema: {
        question: z.string().describe("The natural-language question to answer."),
        save: z
          .boolean()
          .optional()
          .describe("Request that the answer be saved. The request is refused with the reason: "
            + "the wiki stores concepts, and an answer is not one."),
        debug: z
          .boolean()
          .optional()
          .describe("Include retrieval debug info (selected chunks/pages + scores)."),
        stackId: STACK_ID_SCHEMA,
      },
    },
    async ({ question, save, debug, stackId }) => {
      ensureProviderAvailable();
      const result = await withRequestEnv(stackId, (env) =>
        withEmbeddingStoreSource(env, (embeddingStoreSource) =>
          withRegistrySource(env, (registrySource) =>
            generateAnswer(root, question, {
              save,
              debug,
              registrySource,
              embeddingStoreSource,
              // The gate inside generateAnswer asks whether pages exist through a
              // DIFFERENT route than the source above: it builds its own page source
              // from an environment. Passing it the same one is what stops a named
              // Stack from being told "nothing is compiled" while its 73 pages sit in
              // the source that was just opened.
              env,
            }),
          ),
        ),
      );
      if (isRefusal(result)) return refusalResult(result);
      return jsonResult(result);
    },
  );
}

/**
 * The `search_pages` description, hoisted out of `registerSearchTool` because
 * that function already sits at the `max-lines-per-function` limit and this
 * operand is longer than the remaining headroom. At that ceiling the fix is
 * extraction, never compaction of the prose.
 */
const SEARCH_PAGES_DESCRIPTION =
  "Select pages relevant to a question and return their full content. " +
  "Ranks with semantic embeddings whenever an embedding store is reachable, " +
  "including one stored in a Stack's rows; otherwise it falls back to " +
  "LLM-based selection over the wiki index. Ranking from embeddings embeds " +
  "the question, so that path needs an embedding provider and bills one " +
  "embedding request per call. Requires an LLM provider. " +
  "Returns `{ pages, refs, blocks, warnings, discards, population }`: `pages` holds the full page " +
  "records, `refs` the ranked references, and `blocks` the fenced-block hits this query " +
  "matched, nearest first. A block is NOT a page: it carries " +
  "`{ sourceIdentity, contentHash, occurrence, chunkIndex, text, kind, lang, score }`, where " +
  "`kind` (`code` or `diagram`) and `lang` say what the snippet is, so a `ts` block from a " +
  "source is distinguishable from a prose page. " +
  "`blocks` is always present, and `population.block_chunks` says which of five " +
  "situations produced it: `{ considered: 0, returned: 0 }` means the block index was " +
  "read and holds no row for this Stack; `{ considered: n, returned: 0 }` with n > 0 " +
  "means the rows it holds were all attributed to a discard reason; " +
  "`{ considered: null, returned: null }` WITH a `block-search-unavailable` warning " +
  "means the read FAILED; the same nulls with NO such warning mean no block index was " +
  "consulted at all; and `{ considered: n, returned: r }` with r > 0 means rows were " +
  "admitted to ranking, of which `blocks` holds the ones the ranking answered. `blocks` " +
  "may hold fewer entries than `returned`: the fixed top-K limit this tool applies " +
  "truncates the ranking, and a rankable row the similarity read does not answer is " +
  "dropped there. Neither is a store discard. An empty `blocks` with `returned > 0` " +
  "therefore means every admitted row went unanswered by the ranking. " +
  "`discards` is ALWAYS present and ALWAYS " +
  "full: it reports what the read threw away, keyed by store (`page_body`, " +
  "`search_index`, `block_chunks`) and then by reason (`unknown_key`, `source_retracted`, " +
  "`stale_entry`, `vector_missing`), with every bucket at 0 when nothing was dropped. It is never " +
  "collapsed into a total, and a 0 means \"attributed, nothing dropped\", not " +
  "\"not attributed\". Each ref is " +
  "`{ pageId, slug, title, kind, score? }` where `kind` is `chunk`, `page` " +
  "or `index`; `score` is present only when an embedding scored that ref: " +
  "it is the cosine similarity between the query embedding and that page's " +
  "or chunk's embedding, in -1..1 where higher is more similar (in practice " +
  "roughly 0..1), and refs of kind `chunk`/`page` are ordered by it " +
  "descending. `score` is OMITTED for kind `index` refs, which are chosen " +
  "by an LLM over the index and carry no similarity. " +
  STACK_ARG_REQUIRED_NOTE;

function registerSearchTool(server: McpServer, root: string): void {
  server.registerTool(
    "search_pages",
    {
      title: "Search Pages",
      description: SEARCH_PAGES_DESCRIPTION,
      inputSchema: {
        question: z.string().describe("The query used to rank pages."),
        stackId: STACK_ID_SCHEMA,
      },
    },
    async ({ question, stackId }) => {
      ensureProviderAvailable();
      // The three hit sources are composed in `search-pages-payload.ts`, which is why this body
      // is three statements: the tool decides WHICH tools exist and how a refusal is reported,
      // and that module decides what a search result IS.
      const found = await searchPagesPayload(root, question, stackId);
      if (isRefusal(found)) return refusalResult(found);
      // S6: degrade warnings ride the RESULT payload (not a log) so an agent SEES that an
      // outdated index meant lexical-only contribution. S2: `discards` rides it for the same
      // reason -- an envelope that forwarded only `{ pages, refs, warnings }` would leave the
      // attribution where no client reads it. `blocks` is present unconditionally: an ADDED key
      // beside the rest, never a renamed or removed one.
      return jsonResult(found);
    },
  );
}

/**
 * What one `read_page` argument addresses: which directories to search, and under
 * which page part.
 *
 * A BARE slug is searched across the wiki's one page category, `concepts`. A
 * QUALIFIED id (`<namespace>/<page-part>`) addresses exactly one directory — an
 * explicit namespace is never second-guessed, and a namespace that is not one of the
 * wiki's directories addresses nothing, which is why the list comes back EMPTY rather
 * than falling back to the bare order.
 *
 * `qualified` is reported so the caller can answer with the id it was asked with
 * without parsing the argument a second time.
 *
 * @param slug - The `read_page` argument, bare or qualified.
 * @returns The directories to try, the page part to look up, and whether the argument
 *   named a namespace.
 */
function lookupScope(slug: string): {
  directories: readonly (typeof READ_DIRECTORIES)[number][];
  pageSlug: string;
  qualified: boolean;
} {
  const parsed = parseQualifiedPageId(slug);
  if (parsed === null) {
    return { directories: READ_DIRECTORIES, pageSlug: slug, qualified: false };
  }
  return {
    directories: READ_DIRECTORIES.filter((directory) => directory === parsed.namespace),
    pageSlug: parsed.pagePart,
    qualified: true,
  };
}

/**
 * Resolve one page by slug or qualified page id, through the page-content seam.
 *
 * ## Why the seam, and not a backend of its own
 *
 * Which storage answers is not this tool's question. `withPageContentSeam` resolves the
 * run's authority ONCE and hands back the single-page projection, so `read_page` cannot
 * disagree with any sibling consumer about which backend served a page. Choosing a
 * backend HERE is what produced two truths one layer down, and this function no longer
 * has the branch to choose with.
 *
 * ## The lookup order is the tool's contract, not the backend's
 *
 * The wiki holds ONE page category, `concepts` (`odd/tasks/wiki-concepts-only.md`, S2),
 * so a BARE slug is searched across that one directory and resolves identically on both
 * backends. `queries` was a second category until it was removed; a qualified id naming
 * it addresses nothing, which is why such a read answers "not found" rather than
 * reaching across to `concepts`.
 *
 * A QUALIFIED id (`concepts/x`) addresses that one directory and never any other,
 * because an explicit namespace is what the caller used to disambiguate. A namespace
 * that is not a wiki directory addresses nothing, so the list comes back EMPTY and the
 * answer is `null`.
 *
 * Orphaned pages are skipped, exactly as before: serving one would answer with a body no
 * compilation claims any more.
 *
 * ## Why the page part is validated HERE
 *
 * `getPage` — the single-page read on every backend — refuses a page part that could
 * never be a page (`assertSafeSlug`: separators, NUL, `.`/`..`, empty), while the seam's
 * ROW projection reaches the column without that check. Calling the same function keeps
 * ONE refusal vocabulary for the argument, whichever backend answered, instead of letting
 * the message depend on storage.
 *
 * @param slug - Page slug without the `.md` extension, or a qualified page id.
 * @param seam - The page-content seam for this run's resolved backend.
 * @returns The page, or `null` when the resolved backend has no such page.
 */
async function readPageBySlug(
  slug: string,
  seam: PageContentSeam,
): Promise<{
  slug: string;
  title: string;
  summary: string;
  body: string;
  links: readonly PageLinkRef[];
} | null> {
  const { directories, pageSlug, qualified } = lookupScope(slug);
  for (const pageDirectory of directories) {
    // Per directory, where the lookup would have reached a reader: the refusal fires at
    // the same point it did when the read was delegated to `getPage`.
    assertSafeSlug(pageSlug);
    const page = await seam.get(pageDirectory, pageSlug);
    if (page === null || page.orphaned) continue;
    const body = page.body ?? "";
    // `links` comes from the body the backend answered with, so the wire object cannot
    // differ by source: they are the page's own wikilinks, never the curated overlay,
    // which is a different (review-added) edge set.
    return {
      // A bare read reports the bare stem it found; a qualified read reports the id it
      // was given, which is the form a caller can pass straight back.
      slug: qualified ? qualifiedPageId(pageDirectory, page.slug) : page.slug,
      title: page.title,
      summary: page.summary,
      body,
      links: pageLinkRefs(body),
    };
  }
  return null;
}

/**
 * Test seam for {@link readPageBySlug}, which builds its own environment lookup.
 *
 * Exists so the suite can inject a specific Stack instead of mutating global env, and
 * so the row path can be exercised without constructing an MCP server. It runs the SAME
 * resolver the tool runs: a test seam with its own backend choice would stop testing the
 * tool's read path the moment the two drifted apart.
 *
 * @param root - Absolute path to the wiki project root.
 * @param slug - Page slug without the `.md` extension, or a qualified page id.
 * @param stackId - Stack whose pages should be read.
 * @returns The page, or `null` when that Stack has no such page.
 */
export async function readPageBySlugForTest(
  root: string,
  slug: string,
  stackId: string,
): Promise<{ slug: string; title: string; summary: string; body: string } | null> {
  const env = { ...process.env, AKS_STACK_ID: stackId };
  return await withPageContentSeam(env, async (seam) => await readPageBySlug(slug, seam), { root });
}

function registerReadTool(server: McpServer, root: string): void {
  server.registerTool(
    "read_page",
    {
      title: "Read Page",
      description:
        "Read one compiled wiki page by `slug`, including its frontmatter and full " +
        "body. `slug` is either a bare page slug (`retrieval`) or a qualified page id " +
        "(`concepts/retrieval`). A bare slug is searched across the wiki's one page " +
        "category, concepts/; a qualified id searches ONLY the namespace it names. " +
        "Read-only. Returns the page plus " +
        "`links`: an array of `{ slug, label }` describing the page's OUTGOING " +
        "wikilinks, where `slug` is the target page's bare slug or qualified page id " +
        "— the same form this tool accepts — so it can be passed straight back to " +
        "`read_page` to follow the reference, and `label` is the " +
        "anchor text the page used (the target text itself when the wikilink has no " +
        "alias). `links` is always an array and is empty when the page links " +
        "nowhere. " +
        STACK_ARG_REQUIRED_NOTE,
      inputSchema: {
        slug: z
          .string()
          .describe(
            "Page slug without the .md extension (`retrieval`), or a qualified page id " +
              "naming its directory (`concepts/retrieval`).",
          ),
        stackId: STACK_ID_SCHEMA,
      },
    },
    async ({ slug, stackId }) => {
      const page = await withRequestEnv(stackId, (env) =>
        // The seam resolves the backend ONCE; the tool never learns which one answered,
        // so it cannot pick a backend that a sibling consumer disagrees with.
        withPageContentSeam(env, async (seam) => await readPageBySlug(slug, seam), { root }),
      );
      // A nonexistent Stack is a REFUSAL, distinct from a missing page: the caller
      // asked about a wiki that is not there, so "Page not found" would be true and
      // misleading at once.
      if (isRefusal(page)) return refusalResult(page);
      // Thrown, not returned as an isError result: this tool has always surfaced a
      // missing page as a rejection, and a caller that switches on the outcome would
      // silently start seeing "success" for a slug that does not exist.
      if (page === null) throw new Error(`Page not found: ${slug}`);
      return jsonResult(page);
    },
  );
}

function registerLintTool(server: McpServer, root: string): void {
  server.registerTool(
    "lint_wiki",
    {
      title: "Lint Wiki",
      description:
        "Run rule-based quality checks (broken wikilinks, orphans, duplicates, " +
        "empty pages, broken citations). Returns structured diagnostics plus a `health` " +
        "block of eight axes: coverage, freshness, fake source, broken wikilinks, " +
        "link-graph integrity, orphan concepts, missing links and duplicate titles. The " +
        "last three are the maintenance axes. `orphan-concept` and `missing-link` are the " +
        "two rules among them and both report `info`; A8 duplicate title DETECTS NOTHING, " +
        "it measures the findings the shipped `duplicate-concept` rule already reports, " +
        "which are errors and were failing this lint before the axis existed. The new " +
        "axes emit no findings of their own, so their counts cannot enter any failure " +
        "path, and duplication reaches the aggregation because an existing error rule " +
        "already did, before this unit existed. Each measured axis reports its count, the " +
        "population it was measured against and a sentence naming that population; an " +
        "axis that could not be measured comes back with `state: \"no-verificado\"` and " +
        "a `reason`, and its `count` and `population` are `0` figures that must not be " +
        "read as a measurement — the `state` is what tells them apart, and no " +
        "`populationLabel` is issued. No LLM call, and nothing is written. " +
        STACK_ARG_REQUIRED_NOTE,
      inputSchema: { stackId: STACK_ID_SCHEMA },
    },
    async ({ stackId }) => {
      // `lint` IS Stack-addressed now: it resolves its page corpus, its source
      // documents and its freshness snapshot from the env it is handed. Passing the
      // per-request env is what makes a `stackId` argument mean something, and NOT
      // passing it would read whichever Stack the process happens to be bound to.
      // The remaining rule that is not Stack-addressed is `journal-health`, whose
      // subject (revert batches) does not exist for a row corpus.
      const summary = await withRequestEnv(stackId, (env) => lint(root, env));
      if (isRefusal(summary)) return refusalResult(summary);
      return jsonResult(summary);
    },
  );
}

/**
 * The `wiki_status` description. Module-level, not inline, because the tool function is
 * already at its line budget (`max-lines-per-function`) and a description is a constant.
 */
const STATUS_TOOL_DESCRIPTION =
  "Summarize the wiki: page count, source count, last compile time, pending source " +
  "changes, and freshness-derived page health. stalePages lists concept slugs whose " +
  "source changed or partially disappeared since last compile. orphanedPages lists " +
  "concept slugs of pages STILL PRESENT that are frontmatter-flagged orphaned OR whose " +
  "recorded owners have all disappeared; a page REMOVED at retraction is deliberately " +
  "not here. removedPages lists the pages that were removed because their last owning " +
  "source was retracted, each entry carrying its slug, the retracted `sourceIdentity` " +
  "and `removedAt`, so a page that vanished with its source is distinguishable from a " +
  "page that was never compiled; removedPages and removedCount are OMITTED, never " +
  "empty, when this project keeps no removal ledger, because `[]` would assert that " +
  "nothing was ever removed. stateStatus reports state.json readability " +
  "(ok | missing | corrupt) so corrupt state is never silent. sourceDocuments lists every " +
  "stored source identity with its state (`live`, or `retracted` for a source this Stack has " +
  "deleted but still holds a row for), so a REMOVED source is distinguishable from one that " +
  "was never ingested; the key is omitted when this read cannot report states, and its length " +
  "need not match `sources`, which counts files on disk. Each list (stalePages, " +
  "orphanedPages, pendingChanges, removedPages) is capped at 100 entries for response " +
  "size; the corresponding *Count fields (staleCount, orphanedCount, " +
  "pendingChangesCount, removedCount) give the true totals, so removedCount is the " +
  "real figure and removedPages is the capped one. Read-only — never modifies the " +
  "workspace. " +
  STACK_ARG_REQUIRED_NOTE;

function registerStatusTool(server: McpServer, root: string): void {
  server.registerTool(
    "wiki_status",
    {
      title: "Wiki Status",
      description: STATUS_TOOL_DESCRIPTION,
      inputSchema: { stackId: STACK_ID_SCHEMA },
    },
    async ({ stackId }) => {
      const status = await withRequestEnv(stackId, (env) =>
        withPageScan(env, (pageScan) =>
          withSourceDocuments(env, (sourceDocuments) =>
            // `env`, explicitly: the compile state is Stack-scoped, and every
            // default in `collectStatus` resolves to `process.env` — the deployment
            // this process serves, not the Stack the caller named.
            collectStatus(root, { pageScan, sourceDocuments, env }),
          ),
        ),
      );
      if (isRefusal(status)) return refusalResult(status);
      return jsonResult(status);
    },
  );
}

/** Typed schema for `get_context_pack`; the return type is what makes `args` infer. */
function contextPackInputSchema() {
  return {
    prompt: z
      .string()
      .describe("Free-text task or topic to assemble context for."),
    budget: z
      .number()
      .optional()
      .describe("Approximate output token budget (default 8000)."),
    depth: z
      .number()
      .optional()
      .describe("Graph neighborhood depth, 0..2 (default 1, 0 disables expansion)."),
    topPages: z
      .number()
      .optional()
      .describe("Max primary pages (default 5, max 20)."),
    topChunks: z
      .number()
      .optional()
      .describe("Max semantic chunks to surface (default 8, max 50)."),
    omitRoot: z
      .boolean()
      .optional()
      .describe("Emit `project.root` as null instead of the absolute path."),
    includeSources: z
      .boolean()
      .optional()
      .describe(
        "Materialize `primary[].sourceWindows` from claim-level citations " +
          "(reads files under `sources/` only; path-confined).",
      ),
    stackId: STACK_ID_SCHEMA,
  };
}

/** Inline arg shape for {@link buildContextPackFromArgs}. */
interface ContextPackToolArgs {
  prompt: string;
  budget?: number;
  depth?: number;
  topPages?: number;
  topChunks?: number;
  omitRoot?: boolean;
  includeSources?: boolean;
  stackId: string;
}

/**
 * Per-call adapter that fans the tool args into `buildContextPack`.
 *
 * Wrapped in BOTH retrieval seams for the same reason `query_wiki` is. They are not
 * interchangeable: the store says which vectors exist, the registry says which of
 * their pages are still live. With only the store, every chunk is discarded as stale
 * and the pack returns an empty `chunks` array that reads as "nothing was relevant".
 */
async function buildContextPackFromArgs(
  root: string,
  args: ContextPackToolArgs,
): Promise<Awaited<ReturnType<typeof buildContextPack>> | Refusal> {
  return withRequestEnv(args.stackId, (env) =>
    withRegistrySource(env, (registryPageSource) =>
      withEmbeddingStoreSource(env, (embeddingStoreSource) =>
        buildContextPack({
          root,
          prompt: args.prompt,
          budget: args.budget,
          depth: args.depth,
          topPages: args.topPages,
          topChunks: args.topChunks,
          omitRoot: args.omitRoot,
          includeSources: args.includeSources,
          embeddingStoreSource,
          registryPageSource,
          // The same environment the two seams above were opened with. The pack
          // builds its page list, its counts, its freshness and its review-queue
          // length from an environment of its own; defaulted, that is `process.env`
          // -- the deployment, not the Stack the caller named.
          env,
        }),
      ),
    ),
  );
}

function registerContextPackTool(server: McpServer, root: string): void {
  server.registerTool(
    "get_context_pack",
    {
      title: "Get Context Pack",
      description:
        "Build an agent-ready evidence pack for `prompt` over the compiled " +
        "wiki: primary pages, semantic chunks, graph neighbors, citations, " +
        "warnings, and suggested next actions. Returns the same v1 JSON " +
        "envelope as `llmwiki context --json`. Read-only; no provider " +
        "credentials required. Use this to PREPARE evidence; use " +
        "`query_wiki` to GENERATE a grounded natural-language answer. " +
        STACK_ARG_REQUIRED_NOTE,
      inputSchema: contextPackInputSchema(),
    },
    async (args) => {
      const pack = await buildContextPackFromArgs(root, args);
      if (isRefusal(pack)) return refusalResult(pack);
      return jsonResult(pack);
    },
  );
}
