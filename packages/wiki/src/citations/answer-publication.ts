/**
 * Strict answer citation validation, independent of lock ownership and writes.
 * The caller supplies canonical document bytes; every invocation collects fresh
 * retained/pending state. I/O failures remain errors, never successful empty reports or
 * permission derived from advisory reporting.
 *
 * IT PROJECTS NOTHING. This validator used to replace `wiki/queries/<slug>.md`'s entry with
 * the proposed document's aliases, because publication wrote that page and had to judge the
 * body against the index as it would be after the write. S6 refuses the save
 * (`odd/tasks/wiki-concepts-only.md`), so there is no write to project and no
 * `queries/<slug>` identity to mint: the document is judged against the pages that exist.
 */
import type { AnswerCitationReport } from "./answer-types.js";
import { classifyAnswerCitations } from "./answer-report.js";
import { collectAnswerCitationIndex, type AnswerCitationContent } from "./answer-index.js";
import { parseFrontmatter } from "../utils/markdown.js";

export type CitationPublicationMode = "direct" | "proposal" | "approval";

/** A completed check whose current observations disallow the requested mode. */
export class CitationPublicationError extends Error {
  /** Preserve exact normalized targets and the fresh report for diagnostics. */
  constructor(
    readonly code: "pending" | "broken",
    readonly targets: string[],
    readonly report: AnswerCitationReport,
  ) {
    super(`Answer publication refused: ${code} citation targets: ${targets.join(", ")}`);
    const pending = report.citations.filter((citation) => citation.status === "pending");
    if (code === "broken" && pending.length) {
      this.message += `; pending citation targets: ${pending.map((citation) => citation.target).join(", ")}`;
    }
    this.name = "CitationPublicationError";
  }
}

/** Apply publication policy to a completed report; broken targets take priority. */
export function assertCitationPublication(report: AnswerCitationReport, mode: CitationPublicationMode): void {
  const broken = report.citations.filter((citation) => citation.status === "broken");
  if (broken.length) throw new CitationPublicationError("broken", broken.map((citation) => citation.target), report);
  const pending = report.citations.filter((citation) => citation.status === "pending");
  if (mode !== "proposal" && pending.length) {
    throw new CitationPublicationError("pending", pending.map((citation) => citation.target), report);
  }
}

/**
 * Validate the exact parsed body against the pages the index holds now.
 *
 * @param root - Project root, read for pending proposals and, on the file backend, pages.
 * @param document - The exact document whose links are being checked.
 * @param mode - Publication mode deciding whether pending targets are acceptable.
 * @param content - The page content the caller's single `withPageContentSeam` call
 *   resolved, with the backend it resolved. A source it cannot read throws, which is the
 *   only honest answer: an empty index here would accept a document whose citations were
 *   never checkable.
 * @returns The fresh report the policy accepted.
 * @throws {CitationPublicationError} when policy refuses the report.
 */
export async function validateCitationPublication(
  root: string, document: string, mode: CitationPublicationMode,
  content?: AnswerCitationContent,
): Promise<AnswerCitationReport> {
  // The body is the document after its frontmatter: classification reads links from the body
  // only, and the index no longer carries a projected entry built from that frontmatter.
  const { body } = parseFrontmatter(document);
  const report = classifyAnswerCitations(body, await collectAnswerCitationIndex(root, content));
  assertCitationPublication(report, mode);
  return report;
}
