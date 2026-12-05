/**
 * @file packages/wiki/src/ingest/markdown-html-mismatch.ts
 * @description The one pair `ingestWeb` refuses: a path that asks for a markdown document,
 * answered with an HTML page.
 *
 * ## Why this pair and no other
 *
 * A `.md` URL is a request for a markdown document. A server that answers `text/html` is
 * answering a different question -- an application route, a rewrite rule or a login page in front
 * of the bucket -- and the extractor used to answer it by converting that page to prose and
 * storing it as the document, silently. Measured before this module existed: a `.md` path served
 * an HTML page produced a `wiki.source_documents` row whose content was the converted article and
 * whose identity was the `.md` URL, with nothing anywhere saying the document was never fetched.
 *
 * This is a pair, never a matrix. `text/plain` and `application/octet-stream` at a markdown path
 * are how a raw-file endpoint and an object store answer for a file they DO hold, and a path that
 * is not `.md`/`.markdown` is not a request for a markdown document at all -- a `.html` URL served
 * `text/html` is a genuinely HTML source and keeps the extraction that is the whole point of it.
 * Widening this rule to any of those turns a refusal into an outage.
 *
 * ## Why the media type arrives normalised, and the pathname arrives parsed
 *
 * `web.ts` already owns both: `mediaTypeOf` strips the parameters (`text/html; charset=utf-8` is
 * the same type) and `safePathname` parses the URL once. A second normaliser here would be a
 * second chance to disagree about `; charset=`, so this module takes their answers and owns only
 * the decision, the message and the throw.
 *
 * ## Why the error carries no cause
 *
 * A sibling unit has just fixed a capability secret escaping through an error message that
 * interpolated a URL. The message here is built from `redactUrl` for that reason, and `cause` is
 * deliberately absent: attaching the response, the raw URL or a lower-level error would hand the
 * same secret back through a different door -- as a string, as a structured field, or as an
 * attached error whose own message carries it. Nothing here needs it: the extension and the media
 * type are the whole diagnosis.
 */

import { extname } from "node:path";
import { redactUrl } from "./redact-url.js";

/** The media type that answers a question a markdown path did not ask. */
const HTML_MEDIA_TYPE = "text/html";

/** The `name` a refusal carries, which is how a caller recognises this error without importing it. */
const REFUSAL_NAME = "MarkdownPathServedAsHtmlError";

/**
 * Path extensions that make a request a request for a markdown document.
 *
 * A MIRROR of `MARKDOWN_PATH_EXTENSIONS` in `./web.ts`, kept for the reason `./redact-url.ts`
 * keeps its own: `web.ts` imports THIS module, so an import back would be a cycle. The set here
 * decides only what this module refuses; `web.ts` stays the source of truth for what it stores,
 * and a change there has to be made here too.
 */
const MARKDOWN_PATH_EXTENSIONS: ReadonlySet<string> = new Set([".md", ".markdown"]);

/**
 * The error an ingest throws when a markdown path is answered with an HTML page.
 *
 * ONE construction site, and the message is built there: the extension the request asked for, the
 * media type the server answered, and the final URL through `redactUrl`.
 *
 * `super(message)` takes no options object on purpose -- see the file header on `cause`.
 *
 * Deliberately not exported: nothing outside this module constructs or catches it by type, and a
 * refusal is recognised at the call site by {@link REFUSAL_NAME}, which its `name` carries. An
 * exported class nobody imports is dead surface, and a second place able to construct this error
 * is the second place able to attach a `cause`.
 */
class MarkdownPathServedAsHtmlError extends Error {
  /**
   * @param requestedExtension - The markdown extension the request's path carried, lowercased.
   * @param servedMediaType - The response's media type, parameters already stripped.
   * @param url - The final URL, quoted through `redactUrl` and never as received.
   */
  constructor(requestedExtension: string, servedMediaType: string, url: string) {
    super(
      `Markdown path served as HTML: ${redactUrl(url)} was requested as ${requestedExtension}` +
        ` but the server answered ${servedMediaType}`,
    );
    this.name = REFUSAL_NAME;
  }
}

/**
 * Refuse the pair: a markdown path answered with an HTML page.
 *
 * Returns for everything else, so every other route keeps the behaviour it already had.
 *
 * @param servedMediaType - The response's media type, already normalised by `mediaTypeOf`.
 * @param pathname - The request URL's pathname, already parsed by `safePathname`.
 * @param url - The final URL, for the message and nothing else.
 * @throws {MarkdownPathServedAsHtmlError} When both halves of the pair hold.
 */
export function refuseMarkdownPathServedAsHtml(
  servedMediaType: string,
  pathname: string,
  url: string,
): void {
  if (servedMediaType !== HTML_MEDIA_TYPE) return;
  const extension = extname(pathname).toLowerCase();
  if (!MARKDOWN_PATH_EXTENSIONS.has(extension)) return;
  throw new MarkdownPathServedAsHtmlError(extension, servedMediaType, url);
}
