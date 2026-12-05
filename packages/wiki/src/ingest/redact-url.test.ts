/**
 * @file packages/wiki/src/ingest/redact-url.test.ts
 * @description The redaction rule a capability URL passes through before it is quoted back.
 *
 * ## The defect
 *
 * A capability URL is `https://host/documents/<id>/<secret>/<file>`. `ingestWeb` interpolated
 * the whole thing into two thrown messages, and `respondToThrow` copies `error.message` into a
 * `500 internal_error` body verbatim. So one failed extraction answered the caller with its own
 * credential, and every other consumer of that message -- a logged error, a persisted job record
 * -- received it too.
 *
 * ## Why the filename is not simply kept
 *
 * The first version of this rule kept the LAST path segment unconditionally, and that leaks as
 * soon as the credential IS the last named segment: `/s/<secret>`, `/<secret>`, and
 * `/documents/<id>/<secret>/` all returned the secret. So the only segment kept verbatim is one
 * that carries a filename extension this code recognises as text/markdown -- the one thing
 * `titleFromUrlPath` and `servedAsMarkdown` actually read. Everything else is opaque.
 *
 * ## What is pinned here
 *
 * The helper's contract, and nothing about `ingestWeb` (that is `web-error-redaction.test.ts`).
 * The secret is SYNTHETIC throughout: no real capability token appears in this repository.
 */
import { describe, expect, it } from "vitest";
import { redactUrl } from "./redact-url.js";

/** A capability secret that exists only in this file. */
const SECRET = "probe-secret-do-not-use";

/** The shape the capability route serves: an id, a secret and a filename. */
const CAPABILITY_URL = `https://docs.example.test/documents/e6d20161/${SECRET}/report.md`;

describe("the documented capability shape stays diagnosable", () => {
  it("drops the secret, and keeps the host, the filename and a placeholder", () => {
    const redacted = redactUrl(CAPABILITY_URL);

    expect(redacted).not.toContain(SECRET);
    expect(redacted).toContain("docs.example.test");
    expect(redacted).toContain("report.md");
    expect(redacted).toContain("<redacted>");
    expect(redacted).toBe("https://docs.example.test/<redacted>/<redacted>/<redacted>/report.md");
  });

  it("replaces every earlier segment with the same fixed placeholder", () => {
    expect(redactUrl(`http://h:8080/a/b/${SECRET}/doc.md`)).toBe(
      "http://h:8080/<redacted>/<redacted>/<redacted>/doc.md",
    );
  });
});

describe("being the last segment is not an exemption", () => {
  it.each([
    ["a single-segment path", `https://docs.example.test/${SECRET}`, "https://docs.example.test/<redacted>"],
    ["a short capability path", `https://docs.example.test/s/${SECRET}`, "https://docs.example.test/<redacted>/<redacted>"],
    [
      "a capability path whose secret segment ends with a slash",
      `https://docs.example.test/documents/e6d20161/${SECRET}/`,
      "https://docs.example.test/<redacted>/<redacted>/<redacted>",
    ],
  ])("redacts the credential on %s", (_label, url, expected) => {
    // The trailing slash is a separator, not a segment: filtering it away must not promote the
    // secret to "the last segment, therefore the filename".
    const redacted = redactUrl(url);

    expect(redacted).not.toContain(SECRET);
    expect(redacted).toBe(expected);
  });

  it("keeps a final segment only when it is a filename with a known text extension", () => {
    expect(redactUrl("https://example.test/docs/notes.md")).toBe("https://example.test/<redacted>/notes.md");
    // The comparison lowercases the extension, mirroring `servedAsMarkdown` on the same path.
    expect(redactUrl("https://example.test/docs/NOTES.MD")).toBe("https://example.test/<redacted>/NOTES.MD");
    // An extension outside that set is not a filename this code reads, so it is not shown either.
    expect(redactUrl(`https://example.test/docs/${SECRET}.pdf`)).toBe(
      "https://example.test/<redacted>/<redacted>",
    );
    expect(redactUrl("https://example.test/docs/notes")).toBe("https://example.test/<redacted>/<redacted>");
  });
});

describe("everything but scheme and host is dropped from the authority", () => {
  it("drops the query string and the fragment whole", () => {
    const redacted = redactUrl(`${CAPABILITY_URL}?token=${SECRET}#t=${SECRET}`);

    expect(redacted).not.toContain(SECRET);
    expect(redacted).not.toContain("?");
    expect(redacted).not.toContain("#");
    expect(redacted).toBe("https://docs.example.test/<redacted>/<redacted>/<redacted>/report.md");
  });

  it("drops credentials carried in the URL's userinfo", () => {
    expect(redactUrl(`https://${SECRET}:${SECRET}@docs.example.test/s/${SECRET}/report.md`)).toBe(
      "https://docs.example.test/<redacted>/<redacted>/report.md",
    );
  });
});

describe("a plain document URL and an unparseable one", () => {
  it("leaves a path that is only its filename unchanged (PRESERVE)", () => {
    // The pre-existing message for a plain document URL: one segment, and it is a filename this
    // module reads, so there is nothing to hide and no placeholder to add.
    // `test/ingest/markdown-unlabelled-md-path.test.ts:298` quotes the same shape.
    expect(redactUrl("https://example.test/report.md")).toBe("https://example.test/report.md");
  });

  it("names only the host when the path carries no segment", () => {
    expect(redactUrl("https://example.test/")).toBe("https://example.test");
  });

  it("answers a fixed string for input it cannot parse, instead of throwing", () => {
    // An error formatter that throws would replace the failure it was called to describe.
    // The unparseable input is not echoed either: it may BE the credential.
    const unparseable = `not a parsed url ${SECRET}`;

    expect(redactUrl(unparseable)).toBe("<unparseable-url>");
    expect(redactUrl(unparseable)).not.toContain(SECRET);
  });
});
