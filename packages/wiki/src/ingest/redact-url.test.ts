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

describe("redactUrl keeps the URL diagnosable and never the credential", () => {
  it("drops the secret, and keeps the host, the filename and a placeholder", () => {
    const redacted = redactUrl(CAPABILITY_URL);

    expect(redacted).not.toContain(SECRET);
    expect(redacted).toContain("docs.example.test");
    expect(redacted).toContain("report.md");
    expect(redacted).toContain("<redacted>");
  });

  it("replaces every earlier segment with the same fixed placeholder", () => {
    expect(redactUrl(`http://h:8080/a/b/${SECRET}/doc.md`)).toBe(
      "http://h:8080/<redacted>/<redacted>/<redacted>/doc.md",
    );
  });

  it("drops the query string and the fragment whole", () => {
    const redacted = redactUrl(`${CAPABILITY_URL}?token=${SECRET}#t=${SECRET}`);

    expect(redacted).not.toContain(SECRET);
    expect(redacted).not.toContain("?");
    expect(redacted).not.toContain("#");
    expect(redacted).toBe("https://docs.example.test/<redacted>/<redacted>/<redacted>/report.md");
  });

  it("leaves a path that is only its filename unchanged (PRESERVE)", () => {
    // The pre-existing message for a plain document URL: one segment, and it is the
    // filename this module actually reads, so there is nothing to hide and no placeholder
    // to add. `test/ingest/markdown-unlabelled-md-path.test.ts` quotes the same shape.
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
