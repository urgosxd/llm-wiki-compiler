/**
 * @file src/dimensions/wiki/prose-candidates.ts
 * @description The wiki side of the prose-contradiction port: reads `wiki.pages` prose claims and
 * resolves each claim-level citation to the EXACT fragment of `wiki.source_documents.content`.
 *
 * ## Why the grammar is reused in place and never moved
 *
 * A citation marker (`^[file.md:5-6]`, `^[file.md#L5-L6]`, `^[file.md:5, 7]`) is parsed by
 * `packages/wiki/src/utils/markdown.ts` and nowhere else. `extractClaimCitations` already returns
 * the parsed spans, and `splitProseParagraphs` already decides what counts as a prose paragraph
 * (the same slice the citation-support eval judge reads). Copying either rule here would let the
 * two drift, and a drifted reader would quote lines the linter never validated. So this module
 * imports both and spells no second span grammar.
 *
 * ## Why the claim text is stripped exactly like the citation-support slice
 *
 * `claimText` must match what `packages/wiki/src/eval/citation-support.ts:96-98,130` reads, and
 * that slice strips EVERY `^[...]` marker in the paragraph — including a malformed marker the
 * span parser refuses and therefore never returns from `extractClaimCitations`. Stripping only
 * the parsed markers would leave the malformed one inside the claim text and change the pair
 * fingerprint, so the strip pattern below is the citation-support one verbatim.
 *
 * ## Why the reported line comes from the KEPT prose block only
 *
 * Block separators are blank lines and headings, list items, blockquotes and code fences are
 * excluded by `splitProseParagraphs`. A claim string repeated inside one of those excluded blocks
 * therefore occurs EARLIER in the body than the kept paragraph that carries it, and a plain
 * substring search would report the excluded block's line. An occurrence counts only when the
 * block ending at that occurrence is one `splitProseParagraphs` kept, so the judge's paragraph
 * and the reported line always name the same block.
 *
 * ## Why line numbers are 1-based over the RAW content column
 *
 * `wiki.source_documents` stores no offsets: a citation addresses lines of the stored `content`,
 * frontmatter included (`packages/wiki/src/eval/citation-support.ts:101-120`). Slicing a
 * frontmatter-stripped body would silently quote different lines. The slice is the one
 * `readSourceLines` takes — `split("\n").slice(start - 1, end).join("\n")` — with one addition:
 * an out-of-range span answers `undefined` instead of a clamped fragment, because a citation that
 * does not resolve is a broken citation and NOT a contradiction (Q6).
 *
 * ## Why unresolved citations yield nothing
 *
 * Unknown filename, a retracted source row (excluded by `listSourceDocuments`), or a span outside
 * the document all produce NO candidate. Reporting them as candidates would let a broken citation
 * become a prose finding, which is the false positive Q6 rules out. A paragraph-form citation
 * (`^[file.md]` with no line range) has no exact span to resolve and yields nothing either.
 *
 * ## Why the reader is read-only and states its gate
 *
 * Nothing here writes, persists or calls a network. `readProseCandidates` reads rows on a tenant
 * bound through `withTenant`, orders pages by slug so two runs over one Stack agree, and forwards
 * the request's change-set gate to the pure builder.
 */
import { sql } from "drizzle-orm";
import type { DatabaseHandle } from "@repo/foundation";
import {
  proseCandidateClaimHash,
  type ProseCandidate,
  type ProseCandidatesChangeSet,
  type ProseCandidatesRequest,
} from "@repo/foundation/prose-candidates-port";

import { extractClaimCitations, splitProseParagraphs } from "../../utils/markdown.js";
import { withTenant } from "./page-store.js";
import { listSourceDocuments } from "./source-documents-store.js";

/** One `wiki.pages` row as the candidate reader consumes it. */
export interface ProseCandidatePage {
  /** `wiki.pages.slug`. */
  readonly slug: string;
  /** The frontmatter-stripped page body, as `wiki.pages.body` stores it. */
  readonly body: string;
  /** `wiki.pages.source_identity`; `null` when the page names no source. */
  readonly sourceIdentity: string | null;
}

/** One live `wiki.source_documents` row, indexed by the filename a page cites. */
export interface ProseCandidateDocument {
  /** `wiki.source_documents.filename`, the name a citation addresses. */
  readonly filename: string;
  /** `wiki.source_documents.source_identity`. */
  readonly sourceIdentity: string;
  /** `wiki.source_documents.content`, raw bytes as line-numbered by citations. */
  readonly content: string;
  /** `wiki.source_documents.content_hash`, the cache key material. */
  readonly contentHash: string;
}

/** The corpus one pass reads: the Stack's pages, its live documents and the gate. */
export interface ProseCandidateCorpus {
  /** The pages the pass may read, in the order candidates should be emitted. */
  readonly pages: readonly ProseCandidatePage[];
  /** The Stack's LIVE source documents (retracted rows excluded by the store). */
  readonly documents: readonly ProseCandidateDocument[];
  /** The change-set gate that narrows which pages may yield candidates. */
  readonly changeSet: ProseCandidatesChangeSet;
}

/** One split prose paragraph, located back in the page body so its line can be reported. */
interface LocatedParagraph {
  readonly text: string;
  /** 1-based line of the paragraph's first non-whitespace character. */
  readonly line: number;
  /** Where the next paragraph search starts, so identical paragraphs stay in order. */
  readonly nextCursor: number;
}

/** One `wiki.pages` row as Postgres returns it. */
type CandidatePageRow = {
  readonly slug: string;
  readonly body: string | null;
  readonly source_identity: string | null;
};

/**
 * Every `^[...]` marker, the citation-support strip pattern verbatim
 * (`packages/wiki/src/eval/citation-support.ts:96-98`), so malformed markers leave the claim too.
 */
const CLAIM_MARKER_PATTERN = /\^\[[^\]]+\]/g;

/**
 * Count 1-based lines up to `offset` in `body`.
 *
 * @param body - The page body.
 * @param offset - Character index of the paragraph's first text character.
 * @returns The 1-based line number.
 */
function lineAt(body: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset; index += 1) {
    if (body.charCodeAt(index) === 10) line += 1;
  }
  return line;
}

/**
 * Whether the occurrence ending at `end` is a prose block `splitProseParagraphs` kept.
 *
 * The prefix is re-split through the same exported helper rather than a copied separator regex:
 * an occurrence inside a code fence, list item, blockquote or heading ends a prefix whose last
 * block starts with that excluded marker, so the helper drops it and the last KEPT block is some
 * earlier paragraph — never this occurrence.
 *
 * @param body - The page body.
 * @param end - Character index just past the candidate occurrence.
 * @param paragraph - The kept paragraph text being located.
 * @returns `true` when the block ending at `end` is this kept paragraph.
 */
function isKeptProseBlock(body: string, end: number, paragraph: string): boolean {
  const kept = splitProseParagraphs(body.slice(0, end));
  return kept[kept.length - 1] === paragraph;
}

/**
 * Find the occurrence of one kept paragraph and report the line its first text character sits on.
 *
 * @param body - The page body.
 * @param paragraph - One paragraph returned by `splitProseParagraphs`.
 * @param cursor - How far the previous kept paragraph reached.
 * @returns The located paragraph, or `undefined` when no kept occurrence exists.
 */
function locateParagraph(
  body: string,
  paragraph: string,
  cursor: number,
): LocatedParagraph | undefined {
  for (let index = body.indexOf(paragraph, cursor); index >= 0; index = body.indexOf(paragraph, index + 1)) {
    if (!isKeptProseBlock(body, index + paragraph.length, paragraph)) continue;
    const leadingWhitespace = paragraph.length - paragraph.trimStart().length;
    return {
      text: paragraph,
      line: lineAt(body, index + leadingWhitespace),
      nextCursor: index + paragraph.length,
    };
  }
  return undefined;
}

/**
 * The claim text: the paragraph minus EVERY citation marker, trimmed.
 *
 * Byte-identical to `stripCitationMarkers` in the citation-support judge
 * (`packages/wiki/src/eval/citation-support.ts:96-98`): malformed markers the span parser dropped
 * leave here too, so the pair fingerprint matches the slice the judge hashes.
 *
 * @param paragraph - The prose paragraph.
 * @returns The bare claim text.
 */
function claimTextOf(paragraph: string): string {
  return paragraph.replace(CLAIM_MARKER_PATTERN, "").trim();
}

/**
 * Slice the exact cited fragment out of the raw document content.
 *
 * @param document - The cited document.
 * @param start - 1-based inclusive start line.
 * @param end - 1-based inclusive end line.
 * @returns The fragment, or `undefined` when the range falls outside the document.
 */
function citedSpanText(
  document: ProseCandidateDocument,
  start: number,
  end: number,
): string | undefined {
  if (start < 1 || end < start) return undefined;
  const lines = document.content.split("\n");
  if (document.content.length === 0 || end > lines.length) return undefined;
  return lines.slice(start - 1, end).join("\n");
}

/**
 * Assemble one candidate from the facts the paragraph and its resolved span carry.
 *
 * @param page - The page the claim came from.
 * @param pageLine - 1-based line of the paragraph in the page body.
 * @param claimText - The bare claim text.
 * @param citation - The raw marker interior as written.
 * @param citedFile - The cited filename.
 * @param lines - The resolved 1-based range.
 * @param spanText - The exact cited fragment.
 * @param document - The cited document row.
 * @returns The candidate.
 */
function candidateOf(
  page: ProseCandidatePage,
  pageLine: number,
  claimText: string,
  citation: string,
  citedFile: string,
  lines: { start: number; end: number },
  spanText: string,
  document: ProseCandidateDocument,
): ProseCandidate {
  return {
    pageSlug: page.slug,
    pageLine,
    pageSourceIdentity: page.sourceIdentity,
    claimText,
    claimHash: proseCandidateClaimHash(claimText, spanText),
    citedFile,
    citation,
    lineStart: lines.start,
    lineEnd: lines.end,
    spanText,
    citedSourceIdentity: document.sourceIdentity,
    contentHash: document.contentHash,
  };
}

/**
 * Candidates for one prose paragraph: one per resolvable span its citations name.
 *
 * @param page - The page the paragraph belongs to.
 * @param paragraph - The located paragraph.
 * @param documents - Live documents indexed by filename.
 * @returns Zero or more candidates, in citation and span order.
 */
function paragraphCandidates(
  page: ProseCandidatePage,
  paragraph: LocatedParagraph,
  documents: ReadonlyMap<string, ProseCandidateDocument>,
): ProseCandidate[] {
  const citations = extractClaimCitations(paragraph.text);
  if (citations.length === 0) return [];
  const claimText = claimTextOf(paragraph.text);
  const candidates: ProseCandidate[] = [];
  for (const citation of citations) {
    for (const span of citation.spans) {
      if (span.lines === undefined) continue;
      const document = documents.get(span.file);
      if (document === undefined) continue;
      const spanText = citedSpanText(document, span.lines.start, span.lines.end);
      if (spanText === undefined) continue;
      candidates.push(
        candidateOf(
          page,
          paragraph.line,
          claimText,
          citation.raw,
          span.file,
          span.lines,
          spanText,
          document,
        ),
      );
    }
  }
  return candidates;
}

/**
 * Every candidate one page yields, paragraph by paragraph in document order.
 *
 * @param page - The page to read.
 * @param documents - Live documents indexed by filename.
 * @returns The page's candidates.
 */
function pageCandidates(
  page: ProseCandidatePage,
  documents: ReadonlyMap<string, ProseCandidateDocument>,
): ProseCandidate[] {
  const candidates: ProseCandidate[] = [];
  let cursor = 0;
  for (const paragraph of splitProseParagraphs(page.body)) {
    const located = locateParagraph(page.body, paragraph, cursor);
    if (located === undefined) continue;
    cursor = located.nextCursor;
    candidates.push(...paragraphCandidates(page, located, documents));
  }
  return candidates;
}

/**
 * Index live documents by the filename a page cites.
 *
 * Last row wins for a duplicated filename, matching the linter's own `sourceTextByFilename`
 * index so both readers resolve one citation to the same document.
 *
 * @param documents - Live documents.
 * @returns Filename to document.
 */
function byFilename(
  documents: readonly ProseCandidateDocument[],
): Map<string, ProseCandidateDocument> {
  const index = new Map<string, ProseCandidateDocument>();
  for (const document of documents) index.set(document.filename, document);
  return index;
}

/**
 * Turn a change set into the page predicate the builder applies.
 *
 * @param changeSet - The request's gate.
 * @returns `true` for a slug this pass may read.
 */
function pageGate(changeSet: ProseCandidatesChangeSet): (slug: string) => boolean {
  if (changeSet.scope === "all") return () => true;
  const allowed = new Set(changeSet.pageSlugs);
  return (slug) => allowed.has(slug);
}

/**
 * Turn an in-memory corpus into prose candidates.
 *
 * Pure: no database, no filesystem, no network, no clock. Candidates keep the pages' order and,
 * inside each page, paragraph, citation and span order.
 *
 * @param corpus - The pages, live documents and gate.
 * @returns The candidates this corpus yields.
 */
export function buildProseCandidates(corpus: ProseCandidateCorpus): readonly ProseCandidate[] {
  const documents = byFilename(corpus.documents);
  const allowed = pageGate(corpus.changeSet);
  const candidates: ProseCandidate[] = [];
  for (const page of corpus.pages) {
    if (!allowed(page.slug)) continue;
    candidates.push(...pageCandidates(page, documents));
  }
  return candidates;
}

/**
 * Read one Stack's concept pages in a deterministic order (slug ascending).
 *
 * @param db - The database handle.
 * @param stackId - The Stack whose pages to read.
 * @returns The page corpus rows.
 */
async function listCandidatePages(
  db: DatabaseHandle,
  stackId: string,
): Promise<ProseCandidatePage[]> {
  const rows = await withTenant(db, stackId, (tx) =>
    tx.execute<CandidatePageRow>(sql`
      select slug, body, source_identity
        from wiki.pages
       where stack_id = ${stackId}
         and page_directory = 'concepts'
       order by slug asc
    `),
  );
  return rows.map((row) => ({
    slug: row.slug,
    body: row.body ?? "",
    sourceIdentity: row.source_identity,
  }));
}

/**
 * Read the prose candidates of one Stack from its stored wiki rows.
 *
 * Read-only: the pages come from `wiki.pages`, the documents from the store's live listing (so a
 * retracted row can never back a candidate), and the gate travels from the request unchanged.
 *
 * @param db - The database handle.
 * @param request - The Stack and the change-set gate.
 * @returns The candidates, page slug order.
 */
export async function readProseCandidates(
  db: DatabaseHandle,
  request: ProseCandidatesRequest,
): Promise<readonly ProseCandidate[]> {
  const pages = await listCandidatePages(db, request.stackId);
  const documents = await listSourceDocuments(db, request.stackId);
  return buildProseCandidates({
    pages,
    documents: documents.map((row) => ({
      filename: row.filename,
      sourceIdentity: row.sourceIdentity,
      content: row.content,
      contentHash: row.contentHash,
    })),
    changeSet: request.changeSet,
  });
}
