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
 * ## The rule, and why it is this rule
 *
 * Keep the scheme and host. Keep the LAST path segment, which is the filename. Replace EVERY
 * earlier path segment with the fixed literal `<redacted>`. Drop the query string and the
 * fragment entirely.
 *
 * The reason no segment can be treated as safe by inspection: THIS REPOSITORY DOES NOT DEFINE,
 * MINT OR DOCUMENT THE CAPABILITY ROUTE. `/documents/<id>/<secret>/<file>` is somebody else's
 * URL grammar, handed to the compiler as a source string, so no segment can be identified as the
 * secret by position, by name or by entropy -- guessing by length or randomness is exactly the
 * unsound rule that leaks the token on the day it is short. The only path segment this code
 * INTERPRETS is the filename: `titleFromUrlPath` (and `servedAsMarkdown`, which reads the same
 * pathname's extension) reads the basename and nothing else, and that is why the basename is the
 * one segment that carries no credential. Every earlier segment is opaque to this module, so
 * every earlier segment must be assumed to carry one.
 *
 * The query string and the fragment go because nothing in this module reads them and they are
 * the other documented place a token lives (`?token=...`). A placeholder is used rather than
 * deletion so the reader can still see how deep the path was: `<redacted>/<redacted>/<file>`
 * says the document was nested, where a collapsed path would not.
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

/** The literal that stands in for every path segment this module cannot vouch for. */
const REDACTED_SEGMENT = "<redacted>";

/** What an input that is not a parseable URL is quoted as; the input itself is never echoed. */
const UNPARSEABLE_URL = "<unparseable-url>";

/** The separator between path segments, and between the origin and the first of them. */
const PATH_SEPARATOR = "/";

/**
 * Is this a path segment with something in it?
 *
 * A URL pathname carries the `/` that leads each segment, so `split` produces an empty first
 * element, and a trailing slash produces an empty last one. Neither is a segment the URL named.
 *
 * @param segment - One `split` result of the pathname.
 * @returns True when the segment carries a name.
 */
function namedSegment(segment: string): boolean {
  return segment !== "";
}

/**
 * Rewrite a URL so it can be quoted in a diagnostic without returning its credential.
 *
 * See the file header for the rule and its justification. Never throws.
 *
 * @param url - The URL as received, possibly carrying a capability secret.
 * @returns `scheme://host` with every path segment before the filename replaced by
 *   `<redacted>`, no query and no fragment; or a fixed string when `url` does not parse.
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
  const filename = segments.at(-1);
  // No segment at all is a host with no path: there is nothing in it to hide or to keep.
  if (filename === undefined) return origin;
  const opaque = segments.slice(0, -1).map(() => REDACTED_SEGMENT);
  return [origin, ...opaque, filename].join(PATH_SEPARATOR);
}
