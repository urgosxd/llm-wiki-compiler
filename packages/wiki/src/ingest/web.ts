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
 * "Is markdown" is decided by the response's own declaration first (`text/markdown`,
 * `text/x-markdown`, or `text/plain` at a markdown path) and, when the response declares
 * nothing usable, by the path's extension plus a body that does not open as HTML -- because
 * an object store answers `application/octet-stream` for a `.md` it is holding, and a `.md`
 * URL whose UNLABELLED body opens as an HTML page is still an HTML page. A `.md` URL that
 * answers nothing at all is neither: it keeps the extraction path, and fails there as it
 * always did.
 *
 * One pair is never converted: a markdown path answered `text/html`. The document the caller
 * asked for is a markdown file and the server sent a different one, so the ingest refuses it
 * rather than storing the page as the document -- see `./markdown-html-mismatch.ts`, which owns
 * that decision and its error. Every other media type keeps the route it had.
 *
 * A declaration is not trusted blindly either: a body that opens with an HTML doctype is an HTML
 * document whatever the header said, and it is REFUSED rather than stored as markdown.
 *
 * Throws descriptive errors on network failures, when the page cannot be parsed into readable
 * content, or when a markdown declaration carries an HTML document. The first two quote the failing
 * URL through `redactUrl`: the message keeps the host, the reason, and the filename only when its
 * extension is one `redactUrl` recognises, every other segment reads `<redacted>`, and a credential
 * ending in a recognised extension is indistinguishable from a filename and is shown -- that
 * module's own stated limit. The third never carries a URL at all, only the media type.
 */

import { JSDOM } from "jsdom";
import { extname } from "node:path";
import { Readability } from "@mozilla/readability";
import TurndownService from "turndown";
import { refuseMarkdownPathServedAsHtml } from "./markdown-html-mismatch.js";
import { redactUrl } from "./redact-url.js";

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

/** Path extensions that make an unlabelled or `text/plain` response markdown. */
const MARKDOWN_PATH_EXTENSIONS: ReadonlySet<string> = new Set([".md", ".markdown"]);

/**
 * Media types that state nothing about the body: a missing header, and the type a download
 * endpoint or object store answers for every file it holds.
 */
const UNLABELLED_MEDIA_TYPES: ReadonlySet<string> = new Set(["", "application/octet-stream"]);

/** The character every HTML document or fragment opens with. */
const HTML_OPENING = "<";

/** A byte-order mark carries no content and must not hide the first real character. */
const BYTE_ORDER_MARK = "\uFEFF";

/**
 * The prefix that makes a body an HTML DOCUMENT rather than an HTML fragment.
 *
 * Compared case-insensitively, and only at the start: a doctype further down is text, not a
 * declaration.
 */
const HTML_DOCUMENT_PREFIX = "<!doctype html";

/**
 * Raised when a response that DECLARED itself markdown carries an HTML document.
 *
 * A dedicated class rather than a bare `Error`, so the refusal is named at construction and by its
 * `name` across this module's boundary; unexported, since nothing outside needs `instanceof` it.
 * The message names the media type and NOTHING else -- a URL-less message cannot leak a secret.
 */
class MarkdownHtmlMismatchError extends Error {
  /**
   * @param mediaType - The markdown media type the response declared.
   */
  constructor(mediaType: string) {
    super(`a ${mediaType} response opens as an HTML document, which is not stored as markdown`);
    this.name = "MarkdownHtmlMismatchError";
  }
}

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
 * Does this body open as HTML?
 *
 * A `.md` URL is not proof of a markdown document: an application route, a rewrite rule or
 * a bucket that echoes the request path will answer HTML at any path it is asked for. The
 * body's own first significant character is what separates the two, and every HTML
 * document or fragment opens with `<` -- after an optional byte-order mark and any
 * leading whitespace, neither of which is content.
 *
 * @param body - The decoded response body.
 * @returns True when the body should be handed to the HTML extractor.
 */
function looksLikeHtml(body: string): boolean {
  const text = body.startsWith(BYTE_ORDER_MARK) ? body.slice(BYTE_ORDER_MARK.length) : body;
  return text.trimStart().startsWith(HTML_OPENING);
}

/**
 * Does this body open with an HTML doctype, once what is not content is stripped?
 *
 * The single-character sniff above cannot answer this: markdown may legitimately open with an
 * HTML BLOCK (`<div align="center">` is markdown, and stays markdown), while a doctype is not
 * markdown in any dialect. Only that prefix is looked for -- nowhere else in the body -- so a
 * document that merely mentions or quotes a doctype keeps the markdown path.
 *
 * The byte-order mark is stripped by the same idiom {@link looksLikeHtml} uses, so the two
 * sniffs cannot disagree about where a body really begins.
 *
 * @param body - The decoded response body.
 * @returns True when the body's first significant characters are an HTML doctype.
 */
function opensAsHtmlDocument(body: string): boolean {
  const unmarked = body.startsWith(BYTE_ORDER_MARK) ? body.slice(BYTE_ORDER_MARK.length) : body;
  // Only the prefix is lowercased, not the whole body: a source may be megabytes long.
  const opening = unmarked.trimStart().slice(0, HTML_DOCUMENT_PREFIX.length);
  return opening.toLowerCase() === HTML_DOCUMENT_PREFIX;
}

/**
 * Does this body hold anything at all?
 *
 * A response with no usable media type and nothing in its body is an empty download, not
 * a markdown document: there is no markdown in it to store byte-faithfully. Claiming it
 * would also replace the failure every other unparseable body produces ("Could not
 * extract readable content from <url>") with the downstream minimum-content error, which
 * is a different message for the same failed ingest and not a change this rule asked for.
 *
 * @param body - The decoded response body.
 * @returns True when the body carries a non-whitespace character.
 */
function carriesContent(body: string): boolean {
  return body.trim() !== "";
}

/**
 * Is this response a markdown document that must be stored as served?
 *
 * Three rules, and the URL is an argument to two of them: a markdown content type is
 * declarative, while `text/plain` is the type a raw-file endpoint falls back to for every
 * text format it holds -- so only a markdown PATH makes it markdown. And a path ending in
 * a markdown extension is markdown even when the response labels the body with a binary
 * download type or does not label it at all, which is how a download endpoint answers for
 * a file it holds -- unless the body opens as HTML, because then the path named a document
 * the server does not have there, or unless the body holds no content at all, because an
 * empty download has no markdown in it to preserve and fails where it always failed.
 * Anything else is an HTML document as far as this module is concerned, and keeps the
 * extraction pipeline.
 *
 * @param contentType - The `Content-Type` header as received, possibly `""`.
 * @param url - The URL the body came from, whose path decides the unlabelled cases.
 * @param body - The decoded body, read by the declaration for a doctype and by the unlabelled
 *   cases for its opening character and its content.
 * @returns True when the body should be stored byte-faithfully instead of converted.
 * @throws {MarkdownHtmlMismatchError} When a markdown declaration carries an HTML document.
 */
function servedAsMarkdown(contentType: string, url: string, body: string): boolean {
  const mediaType = mediaTypeOf(contentType);
  if (MARKDOWN_CONTENT_TYPES.has(mediaType)) {
    // Declining an unlabelled body is honest -- false converts it to prose -- but a declaration may not be silently reinterpreted, so it fails loudly.
    if (opensAsHtmlDocument(body)) throw new MarkdownHtmlMismatchError(mediaType);
    return true;
  }
  const atMarkdownPath = MARKDOWN_PATH_EXTENSIONS.has(extname(safePathname(url)).toLowerCase());
  if (mediaType === PLAIN_TEXT_CONTENT_TYPE) return atMarkdownPath;
  if (!atMarkdownPath || !UNLABELLED_MEDIA_TYPES.has(mediaType)) return false;
  return carriesContent(body) && !looksLikeHtml(body);
}

/** Fetch a URL and return its readable content as markdown. */
async function fetchAndParse(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${redactUrl(url)}: HTTP ${response.status}`);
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
 * A nested segment with no extension is refused rather than named: see the rule on
 * the function itself for why that position is not a document name.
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
  const pathOnly = safePathname(url).replace(/\/+$/, "");
  const segments = pathOnly.split("/").filter((segment) => segment !== "");
  const basename = segments[segments.length - 1];
  if (basename === undefined) return undefined;
  const ext = extname(basename);
  // A nested segment with no extension cannot be vouched for, so it is not a name.
  // A capability URL puts its credential exactly there (`/s/<token>`), and a
  // credential has no extension while a document name does: naming the segment
  // published the credential as a readable title in the document frontmatter and in
  // the ingest journal, which are both files. The route that carries the capability
  // is external to this tree and has no parser here, so the rule is POSITION alone --
  // this function cannot tell a token from a page slug, and a title it cannot vouch
  // for is not worth the leak. Callers fall back to "Untitled", which is honest.
  if (ext === "" && segments.length > 1) return undefined;
  // Strip a known extension when there is one; a bare segment like `/article` is
  // already the name and must not be discarded for lacking one -- a lone segment is a
  // root page, not a capability tail. There is no such thing here as a name that IS an
  // extension: `extname(".md")` is `""`, because a leading dot marks a hidden file
  // rather than an extension. A path ending in `/.md` therefore reaches this line with
  // nothing to strip and used to yield the literal title `.md`; the position rule above
  // is what refuses it now, and that refusal is a decision, not unchanged behaviour.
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
    throw new Error(`Could not extract readable content from ${redactUrl(url)}`);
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
 * @throws On network failure, unparseable content, or an HTML document declared as markdown.
 */
export default async function ingestWeb(url: string): Promise<WebIngestResult> {
  const response = await fetchAndParse(url);
  // Before the body is read and before anything is returned: the refusal has to precede every
  // route that could store the page as the document.
  const mediaType = mediaTypeOf(response.headers.get("content-type") ?? "");
  refuseMarkdownPathServedAsHtml(mediaType, safePathname(url), url);
  const body = await response.text();
  if (servedAsMarkdown(response.headers.get("content-type") ?? "", url, body)) {
    // The URL's filename is the only title a document served as a file has: there is no
    // HTML `<title>` here to prefer over it, because there is no HTML here at all.
    return { title: titleFromUrlPath(url) ?? "Untitled", content: body };
  }
  const { title, htmlContent } = extractReadableContent(body, url);

  return { title, content: convertToMarkdown(htmlContent) };
}
