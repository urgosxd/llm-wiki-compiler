/**
 * The query core behind the `query_wiki` MCP tool and the in-process SDK.
 * Two-step LLM-powered wiki query that first selects relevant pages from the
 * wiki index, then streams an answer grounded in those pages. `save` is REFUSED
 * (`odd/tasks/wiki-concepts-only.md`, S6): an answer is derived, a concept is
 * compiled source knowledge, so no answer is ever persisted as a page.
 *
 * Step 1 - Page Selection: lives in `query-selection.ts` — ranks pages via the
 * v3 embedding pipeline, falling back (when embeddings are absent/outdated/
 * failing) to an LLM pick over LIVE, surface-eligible, pageId-keyed candidates
 * — never the rendered wiki/index.md.
 *
 * Step 2 - Answer Generation: Loads the selected pages in full and streams
 * a cited answer to the terminal. The result's identity fields (`pageIds`/
 * `refs`/`selectedPages`) are built from the HYDRATED pages — the ones actually
 * rendered into the prompt — so a selected page that failed to hydrate is never
 * reported as grounding; it surfaces as a `page-hydration-dropped` warning.
 */

import { existsSync } from "fs";
import path from "path";
import { callClaude } from "../utils/llm.js";
import { safeReadFile, parseFrontmatter } from "../utils/markdown.js";
import { languageDirective } from "../utils/output-language.js";
import * as output from "../utils/output.js";
import { verbose } from "../utils/output.js";
import { CONCEPTS_DIR } from "../utils/constants.js";
import { hasCompiledPages, withEmbeddingStoreSource, withRegistrySource } from "../dimensions/wiki/page-source-seam.js";
import { withPageContentSeam } from "../dimensions/wiki/page-content-seam.js";
import { loadSelectedRefRecords } from "../search/retrieval.js";
import type { EmbeddingStoreSource } from "../utils/embeddings-load.js";
import type { RegistryPageSource } from "../utils/page-registry.js";
import { slugFromPageId, type PageId } from "../utils/page-id.js";
import type { PageRecordWithId } from "../utils/page-registry.js";
import { selectRelevantPages, type SelectedPages } from "./query-selection.js";
import { timeStage } from "../utils/stage-timing.js";
import { maybeSaveQueryPage } from "./query-publication.js";
import { buildQueryDocument } from "./query-document.js";
import { printAnswerCitationReport, reportQueryAnswerCitations } from "./query-citation-report.js";
// Preserve the existing summary helper import for consumers/tests.
export { summarizeAnswer } from "./query-save.js";
import { appendLog, formatWikilinkList } from "../utils/activity-log.js";
import type { ChunkCitation, QueryResult, QueryWarning, RetrievalDebug } from "../utils/types.js";

/** Directories to search when loading selected pages. */
const PAGE_DIRS = [CONCEPTS_DIR];

/**
 * Load the full content of each selected wiki page.
 * Skips pages that don't exist and warns the user.
 * @param root - Absolute path to the project root directory.
 * @param slugs - Array of page slugs to load from wiki/concepts/.
 * @returns Combined page contents with slug headers for context.
 */
export async function loadSelectedPages(root: string, slugs: string[]): Promise<string> {
  const sections: string[] = [];

  for (const slug of slugs) {
    let content = "";
    for (const dir of PAGE_DIRS) {
      const candidate = await safeReadFile(path.join(root, dir, `${slug}.md`));
      if (!candidate) continue;
      const { meta } = parseFrontmatter(candidate);
      if (meta.orphaned) continue;
      content = candidate;
      break;
    }

    if (!content) {
      output.status("?", output.warn(`Page not found: ${slug}.md — skipping`));
      continue;
    }

    sections.push(`--- Page: ${slug} ---\n${content}`);
  }

  return sections.join("\n\n");
}

/** Base system prompt body. The output-language directive is appended at call time. */
const ANSWER_SYSTEM_PROMPT_BASE =
  "Answer the question using ONLY the wiki content provided. " +
  "Cite the exact page id from each `--- Page: <page id> ---` header, as a [[concepts/example-page]] wikilink. " +
  "If the wiki doesn't contain enough information, say so.";

/**
 * Build the answer-generation system prompt, appending the configured
 * output-language directive when present (issue #37).
 */
function buildAnswerSystemPrompt(): string {
  const lang = languageDirective();
  return lang ? `${ANSWER_SYSTEM_PROMPT_BASE} ${lang}` : ANSWER_SYSTEM_PROMPT_BASE;
}

/**
 * Call the LLM with the loaded wiki pages as grounding context. When chunk
 * citations are available, they are attached as a "Most relevant excerpts"
 * section so the model can prioritise the precise paragraphs that drove
 * page selection.
 */
async function callAnswerLLM(
  question: string,
  pagesContent: string,
  chunks: ChunkCitation[],
  onToken?: (text: string) => void,
): Promise<string> {
  const provenance = chunks.length > 0 ? buildChunkProvenance(chunks) : "";
  const userMessage =
    `Question: ${question}\n\nRelevant wiki pages:\n${pagesContent}${provenance}`;
  return callClaude({
    system: buildAnswerSystemPrompt(),
    messages: [{ role: "user", content: userMessage }],
    stream: Boolean(onToken),
    onToken,
  });
}

/** Render the top chunk excerpts as a labelled section appended to the prompt. */
function buildChunkProvenance(chunks: ChunkCitation[]): string {
  const sections = chunks.map(
    (chunk) => `--- ${chunk.pageId} (chunk ${chunk.chunkIndex}) ---\n${chunk.text}`,
  );
  return `\n\nMost relevant excerpts (from chunk-level retrieval):\n${sections.join("\n\n")}`;
}

/** Options for generateAnswer — programmatic-friendly. */
interface GenerateAnswerOptions {
  /** Opt into embedding-error recovery; scoped queries default to fallback. */
  embeddingFailure?: "throw" | "fallback";
  /**
   * Where page bodies come from, when the caller holds a database handle.
   *
   * One value serves both retrieval and hydration on purpose: ranking against rows
   * and hydrating from files would validate a hit's freshness against a file that
   * may not exist, and silently drop every page of a Stack-backed wiki.
   */
  registrySource?: RegistryPageSource;
  /** Row-backed embedding store; without it retrieval only searches the file store. */
  embeddingStoreSource?: EmbeddingStoreSource;
  /**
   * Environment the run should resolve its Stack from; defaults to `process.env`.
   *
   * Threaded rather than read from the ambient process because `hasCompiledPages`
   * below asks the SAME question via a DIFFERENT route: it builds its own page source
   * from an environment. Without this the two halves of one answer can address
   * different Stacks -- the source says "73 pages" while the gate says "nothing is
   * compiled" -- and the caller gets a confident wrong answer instead of an error.
   */
  env?: NodeJS.ProcessEnv;
  /** Report/filter to hydrated grounding. Scoped queries always use this mode. */
  grounding?: "hydrated";
  /**
   * Request persistence of the answer. The request is REFUSED with the reason and the
   * answer preserved: the wiki stores concepts, and an answer is not one
   * (`odd/tasks/wiki-concepts-only.md`, S6). The flag stays accepted so a caller can
   * learn why instead of silently getting no refusal.
   */
  save?: boolean;
  /** Per-token callback for streaming. Omit for non-streaming usage. */
  onToken?: (text: string) => void;
  /** Callback fired once page selection completes — lets CLIs print reasoning before streaming. */
  onPageSelection?: (pages: string[], reasoning: string) => void;
  /** Capture chunk-level provenance + scoring detail in the result. */
  debug?: boolean;
  /**
   * Qualified page ids retrieval may draw from (D-GROUNDING-SCOPE). Narrows the store and
   * the fallback candidates BEFORE ranking, so the model only ever sees in-scope pages and
   * `pageIds` never names a page outside it. Empty = nothing may ground. Omitted = whole wiki.
   */
  pageScope?: readonly string[];
}

/**
 * Run the two-step page-selection + answer-generation pipeline and return
 * a structured QueryResult. This is the programmatic entry point used by
 * the MCP server and any non-CLI consumer.
 *
 * @param root - Absolute path to the project root directory.
 * @param question - The natural language question to answer.
 * @param options - Streaming + save behaviour controls.
 * @returns Answer text, selected slugs, reasoning, and saved slug if applicable.
 */
export async function generateAnswer(
  root: string,
  question: string,
  options: GenerateAnswerOptions = {},
): Promise<QueryResult> {
  // Ask whether PAGES exist, not whether the derived index file does. The index is
  // a projection of the pages; requiring it refused a Stack-backed project whose
  // pages are all present but whose filesystem is empty.
  if (!(await hasCompiledPages(root, options.env))) {
    throw new Error("No compiled pages found. Run the compile_wiki MCP tool first.");
  }

  const scoped = options.pageScope !== undefined;
  const hydratedGrounding = scoped || options.grounding === "hydrated";
  const selection = await timeStage("query.retrieval", () => selectRelevantPages(root, question, Boolean(options.debug), options.pageScope, {
    embeddingFailure: options.embeddingFailure ?? (scoped ? "fallback" : "throw"),
    registrySource: options.registrySource,
    embeddingStoreSource: options.embeddingStoreSource,
  }));
  // Human/log surfaces use the QUALIFIED pageId so same-slug pages
  // (`concepts/foo` vs `papers/foo`) are distinguishable; the structured
  // `selectedPages` API field stays bare slugs for back-compat (buildResultFields).
  const pages = selection.refs.map((ref) => ref.pageId);
  verbose(`retrieval: ${selection.refs.length} page(s) selected, ${selection.chunks.length} chunk(s) used`);
  options.onPageSelection?.(pages, selection.reasoning);

  // Hydrate via the qualified-id loader (confined, namespace-correct per pageId):
  // a `papers/foo` ref loads wiki/<papers-dir>/foo.md, never wiki/concepts/foo.md.
  // Scoped and explicitly hydrated queries use the live pairs as their grounding
  // identity. Ordinary public queries retain their selected-ref contract.
  const hydratedPairs = await loadSelectedRefRecords(root, selection.refs, options.registrySource);
  const pagesContent = renderRefRecords(hydratedPairs);
  verbose(`context pack: ${pagesContent.length} chars`);

  if (!pagesContent) {
    return buildEmptyResult(selection, hydratedGrounding ? hydratedPairs : undefined);
  }

  // Hydrated mode restricts excerpts to the reported live parents; ordinary
  // queries preserve the public prompt, including excerpts beyond the ref cap.
  const hydratedIds = new Set(hydratedPairs.map((pair) => pair.pageId));
  const promptChunks = hydratedGrounding
    ? selection.chunks.filter((chunk) => hydratedIds.has(chunk.pageId)) : selection.chunks;
  const answer = await timeStage("query.answer", () => callAnswerLLM(question, pagesContent, promptChunks, options.onToken));
  // Advisory citation report over the canonical saved body: a snapshot for the
  // caller, never permission to publish. Its failure preserves the answer.
  // The index is read through the page-content seam, entered ONCE here: a Stack's
  // pages are rows, so a citation check that walks `wiki/` finds no page and calls
  // every citation broken. The seam's own backend answer is handed down rather than
  // resolved again, so this command cannot read rows for one reader and disk for another.
  const { document, body } = buildQueryDocument(question, answer, new Date().toISOString());
  const citationFields = await withPageContentSeam(options.env ?? process.env,
    (seam, backend) => reportQueryAnswerCitations(root, body, { seam, backend }), { root });
  const publication = maybeSaveQueryPage({
    root, question, answer, save: Boolean(options.save), document,
    // Passed for shape, not for effect: this step writes nothing and resolves no index. The
    // query pipeline hands one resolved environment to every step of one answer, and a
    // special case here would be the drift the seam exists to prevent.
    env: options.env,
  });

  // Preserve the public activity log for ordinary CLI/MCP questions, even when
  // not saved as pages. Explicitly scoped reads retain their no-activity-log
  // contract; a save-requested scoped answer is still a request the journal records.
  // Log only after generation succeeds, using the selected grounding policy.
  const resultFields = buildResultFields(selection, hydratedGrounding ? hydratedPairs : undefined);
  if (options.save === true || options.pageScope === undefined) {
    await appendLog(root, "query", question, {
      details: resultFields.pageIds.length > 0 ? [`Pages: ${formatWikilinkList(resultFields.pageIds)}`] : [],
      // The journal is appended as ROWS for whichever Stack the environment names, so
      // this entry belongs to the Stack the CALLER asked about -- the same environment
      // retrieval and hydration above were opened with. Left to its default it would
      // resolve the deployment's Stack instead, and a single host serving several
      // tenants would write one tenant's question into another's journal.
      env: options.env,
    });
  }

  return { answer, ...publication, ...resultFields, ...citationFields };
}

/**
 * Render hydrated ref records into the answer-LLM grounding sections, headed by
 * each page's QUALIFIED `pageId` (so same-slug `concepts/foo` vs `papers/foo`
 * stay distinguishable) and carrying the page title + summary above the body —
 * reconstructed from the parsed record, NOT raw frontmatter (which would leak
 * arbitrary keys). Empty title/summary lines are omitted.
 */
function renderRefRecords(pairs: PageRecordWithId[]): string {
  return pairs.map(renderRefRecord).join("\n\n");
}

/** Render one `{pageId, record}` pair as a qualified-id section with metadata. */
function renderRefRecord({ pageId, record }: PageRecordWithId): string {
  const lines = [`--- Page: ${pageId} ---`];
  if (record.title) lines.push(`# ${record.title}`);
  if (record.summary) lines.push(`> ${record.summary}`);
  lines.push(record.body);
  return lines.join("\n");
}

/** Build the empty-pages result while preserving any debug/chunk context. */
function buildEmptyResult(selection: SelectedPages, hydratedPairs?: PageRecordWithId[]): QueryResult {
  return { answer: "", ...buildResultFields(selection, hydratedPairs), answerCitations: { version: 1, citations: [] } };
}

/**
 * The shared identity/diagnostic fields of a {@link QueryResult}, built from
 * selected refs by default, matching public behavior. With hydrated pairs,
 * drop unreadable refs and report them as `page-hydration-dropped` warnings.
 */
function buildResultFields(
  selection: SelectedPages,
  hydratedPairs?: PageRecordWithId[],
): Omit<QueryResult, "answer" | "saved"> {
  const hydratedIds = hydratedPairs && new Set(hydratedPairs.map((pair) => pair.pageId));
  const refs = hydratedIds ? selection.refs.filter((ref) => hydratedIds.has(ref.pageId)) : selection.refs;
  const droppedIds = selection.refs
    .filter((ref) => hydratedIds && !hydratedIds.has(ref.pageId))
    .map((ref) => ref.pageId);
  return {
    selectedPages: refs.map((ref) => slugFromPageId(ref.pageId)),
    pageIds: refs.map((ref) => ref.pageId),
    refs,
    reasoning: selection.reasoning,
    debug: selection.debug,
    ...warningsField(selection, droppedIds),
  };
}

/**
 * Surface selection warnings plus any hydration drop on the result, OMITTING
 * the key entirely when there is nothing to report (S6).
 */
function warningsField(
  selection: SelectedPages,
  droppedIds: PageId[],
): { warnings?: QueryResult["warnings"] } {
  const warnings: QueryWarning[] = selection.warnings.map((w) => ({ code: w.code, message: w.message }));
  if (droppedIds.length > 0) {
    warnings.push({
      code: "page-hydration-dropped",
      message: `Selected page(s) failed to hydrate and were dropped from grounding: ${droppedIds.join(", ")}.`,
    });
  }
  return warnings.length === 0 ? {} : { warnings };
}

/**
 * Run a two-step LLM-powered query against the knowledge wiki.
 * @param root - Absolute path to the project root directory.
 * @param question - The natural language question to answer.
 * @param options - Command options (e.g. --save, whose request is refused with a reason).
 */
export default async function queryCommand(
  root: string,
  question: string,
  options: { save?: boolean; debug?: boolean },
): Promise<void> {
  if (!(await hasCompiledPages(root))) {
    output.status("!", output.error("No compiled pages found. Run the compile_wiki MCP tool first."));
    return;
  }

  output.header("Selecting relevant pages");

  // Resolved once for the whole answer: retrieval, hydration and citation checks
  // all address the same backend, so a Stack-backed wiki cannot rank a page from
  // a row and then fail to read it from a file that was never written.
  const result = await withRegistrySource(process.env, (registrySource) =>
    withEmbeddingStoreSource(process.env, (embeddingStoreSource) =>
    generateAnswer(root, question, {
      save: options.save,
      debug: options.debug,
      registrySource,
      embeddingStoreSource,
      // Same environment the two seams above were opened with. `process.env` here is
      // correct -- this is the CLI, whose Stack IS the process -- but it must be
      // passed rather than left to the default, or the gate and the source it guards
      // resolve independently.
      env: process.env,
      onToken: (text) => process.stdout.write(text),
      onPageSelection: (pages, reasoning) => {
        output.status("i", output.dim(`Reasoning: ${reasoning}`));
        output.status("*", output.info(`Selected ${pages.length} page(s): ${pages.join(", ")}`));
        output.header("Generating answer");
      },
    })),
  );

  // Newline after streamed answer so subsequent terminal output formats cleanly.
  process.stdout.write("\n");

  if (result.debug) printDebugSnapshot(result.debug);

  if (!result.answer) {
    output.status("!", output.error("No matching pages found. Try refining your question."));
    return;
  }

  if (result.answerCitations) printAnswerCitationReport(result.answerCitations);

  printPublicationOutcome(result);
}

/**
 * Report a requested save that was refused.
 *
 * Only the refusal is printable. A save cannot succeed any more (S6), so the old `saved`
 * branch is gone, and with it the `Tip: use --save` advert: pointing a user at a flag whose
 * only outcome is a refusal is the dead advert this codebase deletes rather than softens.
 */
function printPublicationOutcome(result: QueryResult): void {
  if (!result.publicationRefusal) return;
  output.status("!", output.error(result.publicationRefusal.message));
  process.exitCode = 1;
}

/** Render the retrieval debug snapshot to the terminal for human inspection. */
function printDebugSnapshot(debug: RetrievalDebug): void {
  output.header("Retrieval debug");
  output.status(
    "i",
    output.dim(
      `Source: ${debug.usedChunks ? "chunk-level" : "page-level"}; ` +
      `reranked: ${debug.reranked ? "yes" : "no"}`,
    ),
  );
  for (const page of debug.pages) {
    output.status("•", `${page.pageId} (best chunk score ${page.score.toFixed(3)})`);
  }
  for (const chunk of debug.chunks) {
    const preview = chunk.text.slice(0, DEBUG_CHUNK_PREVIEW_CHARS).replace(/\s+/g, " ").trim();
    output.status(
      "·",
      output.dim(`${chunk.pageId}#${chunk.chunkIndex} score=${chunk.score.toFixed(3)} :: ${preview}…`),
    );
  }
}

/** Maximum chunk preview length printed in --debug output. */
const DEBUG_CHUNK_PREVIEW_CHARS = 120;
