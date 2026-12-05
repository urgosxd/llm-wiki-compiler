/**
 * @file packages/wiki/src/ingest/redact-url.ts
 * @description Turn a URL that failed to ingest into a string that is safe to quote back,
 * while keeping it diagnosable.
 *
 * ## The defect this exists for
 *
 * A capability URL looks like `https://host/documents/<id>/<secret>/<file>`. `ingestWeb` used to
 * interpolate that whole string into its thrown messages, and `error.message` is copied verbatim
 * into a `500 internal_error` body -- so a failed extraction answered the caller with the
 * credential it had just been given, and every OTHER consumer of that message (the host's error
 * log, the failure reason stored on a job record) received it too.
 *
 * ## The rule
 *
 * Keep the scheme and host; userinfo, query string and fragment are dropped entirely. In the
 * path, a segment is quoted verbatim ONLY when it is the FINAL segment AND carries an extension
 * from {@link QUOTABLE_PATH_EXTENSIONS} -- the text/markdown set. Every other segment, including
 * a final segment with no extension or with an extension outside that set, becomes the fixed
 * literal `<redacted>`.
 *
 * Why the earlier version of this rule was wrong, and why this one is not: it kept the last path
 * segment unconditionally, on the theory that the basename is the one segment that cannot carry
 * the credential. That theory is simply false. The credential can BE the last named segment --
 * `/s/<secret>`, `/<secret>`, and `/documents/<id>/<secret>/` (where the trailing slash is a
 * separator that the segment split filters away) all returned it, and `POST /api/ingest` accepts
 * any URL string, so every one of those shapes was reachable.
 *
 * What makes an extension-bearing basename safe to show is not its position but what this code
 * DOES with it: a filename with a known text extension is the thing `titleFromUrlPath` reads and
 * the thing `servedAsMarkdown` classifies, and it is the only path content diagnosis needs. A
 * segment with nothing this module interprets is opaque, and an opaque segment must be assumed to
 * carry a credential.
 *
 * ## Residual limits, stated rather than hidden
 *
 * - The HOST is kept because diagnosis requires it: "which source failed" is unanswerable without
 *   it. A credential embedded in the host (or in a subdomain) is outside this guard's scope.
 * - A credential that itself ends in a text extension (`/s/<secret>.md`) is indistinguishable
 *   from a filename by this rule, and is shown. No rule that preserves the filename can avoid
 *   that, and no segment can be classified as a credential by position, name or entropy: the
 *   capability route is external -- this repository does not define, mint or document it -- so
 *   guessing by length or randomness is exactly the unsound rule that leaks on the day the token
 *   is short.
 *
 * ## Why this runs where the message is BUILT, not at the HTTP boundary
 *
 * The boundary is one consumer of many. A redaction pass in `respondToThrow` would leave the log
 * line and the persisted job record echoing the same credential, and would also silently rewrite
 * every unrelated error message that happens to look like a URL. Redacting at the throw site
 * redacts all of them at once, with the same rule, because they all read the same string.
 *
 * ## Why an unparseable input does not throw
 *
 * This is an error formatter: an exception raised from it would replace the failure it was
 * called to describe with a second, unrelated one. Input it cannot parse gets a fixed string --
 * never the raw input, which may BE the credential.
 */

import { extname } from "node:path";

/** The literal that stands in for every path segment this module cannot vouch for. */
const REDACTED_SEGMENT = "<redacted>";

/** What an input that is not a parseable URL is quoted as; the input itself is never echoed. */
const UNPARSEABLE_URL = "<unparseable-url>";

/** The separator between path segments, and between the origin and the first of them. */
const PATH_SEPARATOR = "/";

/**
 * The extensions a final path segment must carry to be quoted verbatim.
 *
 * A MIRROR of `MARKDOWN_PATH_EXTENSIONS` in `./web.ts`, which stays the source of truth: that set
 * is what `servedAsMarkdown` decides a markdown-by-path body with. It is mirrored, not imported,
 * because `web.ts` imports THIS module and an import back would be a cycle -- and because
 * redaction must not depend on another module's load order. If the set in `web.ts` ever grows,
 * this constant has to grow with it.
 */
const QUOTABLE_PATH_EXTENSIONS: ReadonlySet<string> = new Set([".md", ".markdown"]);

/**
 * Is this a path segment with something in it?
 *
 * A URL pathname carries the `/` that leads each segment, so `split` produces an empty first
 * element, and a trailing slash produces an empty last one. Neither is a segment the URL named --
 * and treating the trailing one as "the filename" is one of the ways the old rule leaked.
 *
 * @param segment - One `split` result of the pathname.
 * @returns True when the segment carries a name.
 */
function namedSegment(segment: string): boolean {
  return segment !== "";
}

/**
 * Is this segment a filename this module would read as text?
 *
 * The extension is lowercased before the lookup, mirroring `servedAsMarkdown`, which does the
 * same to the same path: `/NOTES.MD` is a markdown document there, so it is quotable here.
 *
 * @param segment - One named path segment.
 * @returns True when the segment carries an extension from the quotable set.
 */
function isQuotableFilename(segment: string): boolean {
  return QUOTABLE_PATH_EXTENSIONS.has(extname(segment).toLowerCase());
}

/**
 * Rewrite a URL so it can be quoted in a diagnostic without returning its credential.
 *
 * See the file header for the rule, its justification and its residual limits. Never throws.
 *
 * @param url - The URL as received, possibly carrying a capability secret.
 * @returns `scheme://host` with every path segment replaced by `<redacted>` except a final
 *   segment that carries a known text/markdown extension; no userinfo, query or fragment; or a
 *   fixed string when `url` does not parse.
 */
export function redactUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return UNPARSEABLE_URL;
  }
  const origin = `${parsed.protocol}${PATH_SEPARATOR}${PATH_SEPARATOR}${parsed.host}`;
  const segments = parsed.pathname.split(PATH_SEPARATOR).filter(namedSegment);
  // No segment at all is a host with no path: there is nothing in it to hide or to keep.
  if (segments.length === 0) return origin;
  const last = segments.at(-1) ?? "";
  const quoted = isQuotableFilename(last) ? [last] : [];
  const opaque = segments.slice(0, segments.length - quoted.length).map(() => REDACTED_SEGMENT);
  return [origin, ...opaque, ...quoted].join(PATH_SEPARATOR);
}
