/**
 * Web URL ingestion module.
 * Fetches a URL, extracts readable content using Mozilla Readability,
 * and converts the result to clean markdown via Turndown.
 *
 * A response that IS markdown is not passed through that pipeline: Readability is an
 * HTML article extractor, and Turndown escapes the markdown it is handed (`\#`, `\*`,
 * escaped backticks) while collapsing the newlines between them. A `.md` served by a raw
 * file URL therefore arrived as one long escaped line, its fences buried mid-line, which
 * no fence detector can see and no `^[file.md:NNN]` span can resolve. Such a body is
 * returned exactly as served; every other content type still takes the HTML path.
 *
 * Throws descriptive errors on network failures or when the page
 * cannot be parsed into readable content.
 */

import { JSDOM } from "jsdom";
import { extname } from "node:path";
import { Readability } from "@mozilla/readability";
import TurndownService from "turndown";

interface WebIngestResult {
  title: string;
  content: string;
}

/**
 * Content types whose body is markdown by declaration, whatever the URL's path says.
 *
 * `text/x-markdown` is the pre-standard media type and is still what several servers and
 * raw-file endpoints answer with, so it is a markdown document on the same footing.
 */
const MARKDOWN_CONTENT_TYPES: ReadonlySet<string> = new Set(["text/markdown", "text/x-markdown"]);

/** The one content type whose MEANING depends on the URL's path. */
const PLAIN_TEXT_CONTENT_TYPE = "text/plain";

/** Path extensions that make a `text/plain` response a markdown document. */
const MARKDOWN_PATH_EXTENSIONS: ReadonlySet<string> = new Set([".md", ".markdown"]);

/**
 * The media type a response reports, lowercased and without its parameters.
 *
 * The parameters are stripped rather than compared: `text/markdown; charset=utf-8` is a
 * markdown document, and a charset is a property of the bytes, not of the format.
 *
 * @param contentType - The `Content-Type` header as received, possibly `""`.
 * @returns The bare media type, or `""` when the header named none.
 */
function mediaTypeOf(contentType: string): string {
  return contentType.split(";")[0].trim().toLowerCase();
}

/**
 * Is this response a markdown document that must be stored as served?
 *
 * Three rules, and the third is why the URL is an argument: a markdown content type is
 * declarative, while `text/plain` is the type a raw-file endpoint falls back to for every
 * text format it holds -- so only a markdown PATH makes it markdown. Anything else is an
 * HTML document as far as this module is concerned, and keeps the extraction pipeline.
 *
 * @param contentType - The `Content-Type` header as received, possibly `""`.
 * @param url - The URL the body came from, whose path decides the `text/plain` case.
 * @returns True when the body should be stored byte-faithfully instead of converted.
 */
function servedAsMarkdown(contentType: string, url: string): boolean {
  const mediaType = mediaTypeOf(contentType);
  if (MARKDOWN_CONTENT_TYPES.has(mediaType)) return true;
  if (mediaType !== PLAIN_TEXT_CONTENT_TYPE) return false;
  return MARKDOWN_PATH_EXTENSIONS.has(extname(safePathname(url)).toLowerCase());
}

/** Fetch a URL and return its readable content as markdown. */
async function fetchAndParse(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
  }
  return response;
}

/**
 * The filename a URL's path ends with, as a human-readable title.
 *
 * A capability URL carries the real filename in its path by construction, so a
 * document served this way has a title available even when the response has no HTML
 * `<title>` to extract -- which is every `.md`, `.txt`, `.pdf` and `.vtt` fetched this
 * way. Without it those sources were all titled "Untitled", and a wiki page called
 * "Untitled" cannot be found by a question about what the document is about.
 *
 * Query and fragment are stripped first: `paper.pdf?token=x` otherwise yields
 * `extname === ".pdf?token=x"`, so the stem would keep the whole query string.
 *
 * @param url - The URL the content came from.
 * @returns The cleaned filename stem, or `undefined` when the path has no name.
 */
export function titleFromUrlPathForTest(url: string): string | undefined {
  return titleFromUrlPath(url);
}

function titleFromUrlPath(url: string): string | undefined {
  // `new URL` rather than string slicing: on `https://example.com/` the pathname is
  // `/`, while slicing the whole string hands back `example.com` and `extname` then
  // reads `.com` as a filename extension.
  const pathname = safePathname(url);
  const pathOnly = pathname.replace(/\/+$/, "");
  const basename = pathOnly.slice(pathOnly.lastIndexOf("/") + 1);
  if (basename === "") return undefined;
  // Strip a known extension when there is one; a bare segment like `/article` is
  // already the name and must not be discarded for lacking one. Only a name that
  // IS an extension (a path ending in `/.md`) yields nothing.
  const ext = extname(basename);
  const stem = (ext === "" ? basename : basename.slice(0, -ext.length))
    .replace(/[-_]+/g, " ")
    .trim();
  return stem === "" ? undefined : stem;
}

/** The pathname of a URL, or `""` when the string is not parseable as one. */
function safePathname(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

/** Extract readable content from raw HTML using Readability. */
function extractReadableContent(html: string, url: string): { title: string; htmlContent: string } {
  const dom = new JSDOM(html, { url });
  const reader = new Readability(dom.window.document);
  const article = reader.parse();

  if (!article || !article.content) {
    throw new Error(`Could not extract readable content from ${url}`);
  }

  // The URL's filename is preferred over "Untitled" but never over a real HTML
  // title: a page that names itself is more informative than its path segment.
  return {
    title: article.title || titleFromUrlPath(url) || "Untitled",
    htmlContent: article.content,
  };
}

/** Convert HTML to clean markdown using Turndown. */
function convertToMarkdown(html: string): string {
  const turndown = new TurndownService({ headingStyle: "atx" });
  return turndown.turndown(html);
}

/**
 * Ingest a web URL and return its content as markdown.
 *
 * A markdown response is returned byte for byte, with no trim and no line-ending
 * normalisation: those bytes are what the fence detector and every citation span are
 * measured against, so rewriting them would move every line number in the document.
 *
 * @param url - The URL to fetch and convert.
 * @returns An object with the extracted title and markdown content.
 * @throws On network failure or unparseable content.
 */
export default async function ingestWeb(url: string): Promise<WebIngestResult> {
  const response = await fetchAndParse(url);
  const body = await response.text();
  if (servedAsMarkdown(response.headers.get("content-type") ?? "", url)) {
    // The URL's filename is the only title a document served as a file has: there is no
    // HTML `<title>` here to prefer over it, because there is no HTML here at all.
    return { title: titleFromUrlPath(url) ?? "Untitled", content: body };
  }
  const { title, htmlContent } = extractReadableContent(body, url);

  return { title, content: convertToMarkdown(htmlContent) };
}
