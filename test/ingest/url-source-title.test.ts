/**
 * @file test/ingest/url-source-title.test.ts
 * @description A document fetched over HTTP keeps the name its URL carries.
 *
 * ## The defect
 *
 * `ingestWeb` titled every source from the page's HTML `<title>`, falling back to the
 * literal string "Untitled". That is correct for an article and wrong for every
 * document served as a file: a `.md`, `.txt`, `.pdf` or `.vtt` fetched over HTTP has no
 * `<title>` to extract, so all of them arrived named "Untitled".
 *
 * The content was never lost -- a measured 20551-byte document arrived intact and
 * compiled -- but a wiki page called "Untitled" cannot be found by a question about what
 * the document says. The assistant answered "nothing here" about a document that was
 * fully present, and that answer was correct for the page it had been given.
 *
 * ## Why the URL and not the response
 *
 * A capability URL carries the real filename in its path BY CONSTRUCTION -- the seam
 * encodes it there precisely so the extension survives the round trip. So the name is
 * available before the response body is even read, and no server header has to
 * cooperate.
 *
 * ## What must not regress
 *
 * A page that names itself is more informative than its path segment. The URL filename
 * is the fallback for a MISSING title, never a replacement for a real one.
 */
import { describe, it, expect } from "vitest";
import { titleFromUrlPathForTest } from "../../packages/wiki/src/ingest/web.js";

/** A document name nested several segments deep: the `.md` baseline, pinned by name below. */
const NESTED_MD_URL = "http://192.168.32.3:8080/documents/e6d20161/Ab3u/test.md";

/** An honest nested page slug, which the position rule refuses as a stated trade-off. */
const NESTED_SLUG_URL = "https://docs.example.test/docs/getting-started";

describe("title from a URL path", () => {
  it.each([
    ["http://192.168.32.3:8080/documents/e6d20161/Ab3u/test.md", "test"],
    ["http://h/docs/SGE-paper_v2.pdf?token=x", "SGE paper v2"],
    ["http://h/docs/talk.vtt#t=10", "talk"],
    ["https://example.com/article", "article"],
    ["http://h/docs/dashboard.html", "dashboard"],
  ])("names %s as %s", (url, expected) => {
    expect(titleFromUrlPathForTest(url)).toBe(expected);
  });

  it.each(["https://example.com/", "https://example.com", "https://example.com/?q=1"])(
    "borrows no name from %s",
    (url) => {
      // A host is not a filename. Slicing the string instead of parsing it made
      // `example.com` look like a stem with a `.com` extension, so the check has to
      // be on the PATHNAME.
      expect(titleFromUrlPathForTest(url)).toBeUndefined();
    },
  );

  it("strips the query before reading the extension", () => {
    // `paper.pdf?token=x` yields `extname === ".pdf?token=x"`, which would leave the
    // query glued onto the stem.
    expect(titleFromUrlPathForTest("http://h/a/paper.pdf?token=x")).toBe("paper");
  });

  it("takes no name from a nested extensionless segment", () => {
    // A capability URL puts its credential in the LAST segment of a nested path, and a
    // credential has no extension while a document name does. Deriving a title from it
    // published the credential as `probe secret do not use` in the document frontmatter
    // and in the ingest journal, so the segment is unusable as a title whatever it says.
    expect(
      titleFromUrlPathForTest("https://docs.example.test/s/probe-secret-do-not-use"),
    ).toBeUndefined();
  });

  it("leaves a nested extensionless slug unnamed too", () => {
    // The trade-off, stated so it is deliberate rather than discovered later: this slug
    // is an honest page name and it loses its title, because nothing distinguishes it by
    // position from a capability token. `https://example.com/article` above keeps its
    // name -- a lone segment is a root page, not a capability tail. "Untitled" is the
    // fallback, and it is honest where the leaked name was not.
    expect(titleFromUrlPathForTest(NESTED_SLUG_URL)).toBeUndefined();
  });

  // One row per boundary the rule holds: a SHORT token, not only the long probe; the
  // stated trade-off; repeated separators, which are emptied before the segment count is
  // taken and so cannot smuggle the tail through; and `/.md`.
  it.each([
    ["https://docs.example.test/s/aB3xQ9", "a short token, not just the long probe"],
    ["https://example.com/a/b", "the stated trade-off"],
    ["https://example.com//a//b", "repeated separators"],
    ["https://example.com/a/.md", "a dotted name with no extension"],
  ])("borrows no title from %s (%s)", (url) => {
    // The `/.md` row pins a DECISION: before the position rule this path produced the
    // literal title ".md" (`extname(".md")` is "", so it took the extensionless branch)
    // and it yields nothing now because a nested extensionless segment is refused, not
    // because an extension was stripped.
    expect(titleFromUrlPathForTest(url)).toBeUndefined();
  });

  it("still names a nested path that ends in a real extension", () => {
    // The `.md` baseline, asserted by name: a document name nested several segments deep
    // is a filename with an extension, and the position rule must not claim it.
    expect(titleFromUrlPathForTest(NESTED_MD_URL)).toBe("test");
  });
});

// The boundary row above that names repeated separators (`//a//b`) is a REFUSAL and does
// not discriminate: it yields `undefined` whether or not the empty segments are filtered,
// because the tail segment is nested and extensionless either way. This row is the
// PRESERVATION case that does discriminate, measured both ways: repeated separators are
// emptied before the segment count is taken, so a double-slashed root page is still a lone
// segment and keeps its name -- "article" with the filter, `undefined` without it.
describe("a double-slashed root page", () => {
  it.each([["https://example.com//article", "article"]])("keeps %s as %s", (url, expected) => {
    expect(titleFromUrlPathForTest(url)).toBe(expected);
  });
});
