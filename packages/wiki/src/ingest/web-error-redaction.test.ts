/**
 * @file packages/wiki/src/ingest/web-error-redaction.test.ts
 * @description Both throws of `ingestWeb` quote the URL that failed, and that URL is a credential.
 *
 * ## Why the throw site and not the wire
 *
 * `error.message` has more than one consumer: the `500 internal_error` body
 * (`api-resolutions.ts`), the host's error log, and the job records that store a failure
 * reason. Redacting at the HTTP boundary would leave every other consumer leaking, so the
 * redaction has to happen where the message is BUILT. That is what this file measures: the
 * message itself, produced by the real module over a stubbed fetch.
 *
 * ## Why the fetch is stubbed instead of served
 *
 * Each case needs exactly one response -- an HTTP failure for the fetch throw, an
 * unparseable body for the extraction throw -- and nothing about it is under test beyond the
 * message. A local server would measure the socket, not the message, and a one-shot
 * `mockResolvedValueOnce` spy falls through to the real `fetch` afterwards, so no other
 * request in the process is affected.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import ingestWeb from "./web.js";

/** A capability secret that exists only in this file. */
const SECRET = "probe-secret-do-not-use";

/** The shape the capability route serves: an id, a secret and a filename. */
const CAPABILITY_URL = `https://docs.example.test/documents/e6d20161/${SECRET}/report.md`;

/**
 * The same capability shape at a path that is NOT markdown.
 *
 * `ingestWeb` refuses a `.md` path answered `text/html` (`./markdown-html-mismatch.ts`), and that
 * refusal is not the error this case is about: the subject here is the message a FAILED
 * EXTRACTION produces. The capability shape, the secret and the unparseable body stay; only the
 * filename's extension moves, so the extraction is still what fails.
 */
const CAPABILITY_UNPARSEABLE_URL = `https://docs.example.test/documents/e6d20161/${SECRET}/report.html`;

/**
 * Serve one response to the next real `fetch` call.
 *
 * @param status - The HTTP status the response carries.
 * @param body - The decoded body.
 * @param contentType - The media type the response declares; omitted entirely when `undefined`,
 *   which is the unlabelled shape `test/ingest/markdown-unlabelled-md-path.test.ts` pins.
 */
function serveOnce(status: number, body: string, contentType?: string): void {
  const headers = contentType === undefined ? {} : { "content-type": contentType };
  const response = new Response(body, { status, headers });
  // `new Response(string, …)` writes `text/plain;charset=UTF-8` of its own accord, which is a
  // LABEL and would defeat the unlabelled shape this helper has to be able to serve.
  if (contentType === undefined) response.headers.delete("content-type");
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(response);
}

/**
 * The message of the rejection a call produces.
 *
 * @param run - The promise that must reject.
 * @returns The thrown message, verbatim.
 */
async function rejectionMessage(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("this case requires the ingest to reject, and it resolved");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a failed fetch quotes a redacted URL", () => {
  it("keeps the host, the status and the reason, and drops the secret", async () => {
    serveOnce(503, "", "text/html");

    const message = await rejectionMessage(ingestWeb(CAPABILITY_URL));

    expect(message).not.toContain(SECRET);
    expect(message).toContain("Failed to fetch https://docs.example.test/<redacted>/<redacted>/<redacted>/report.md");
    expect(message).toContain("HTTP 503");
  });

  it("keeps a plain document URL byte for byte (PRESERVE)", async () => {
    serveOnce(503, "", "text/html");

    const message = await rejectionMessage(ingestWeb("https://example.test/report.md"));

    expect(message).toBe("Failed to fetch https://example.test/report.md: HTTP 503");
  });
});

describe("an unparseable body quotes a redacted URL", () => {
  it("keeps the host and the reason, and drops the secret", async () => {
    serveOnce(200, "<html><body></body></html>", "text/html");

    const message = await rejectionMessage(ingestWeb(CAPABILITY_UNPARSEABLE_URL));

    expect(message).not.toContain(SECRET);
    expect(message).toContain("Could not extract readable content from");
    // Every segment is opaque here: a filename earns a verbatim quote only when it carries a
    // text/markdown extension, and this one deliberately does not.
    expect(message).toContain("https://docs.example.test/<redacted>/<redacted>/<redacted>/<redacted>");
  });

  it("keeps the baseline message an unlabelled empty body produces (PRESERVE)", async () => {
    // The shape `test/ingest/markdown-unlabelled-md-path.test.ts:298` names exactly: an empty
    // body with NO `Content-Type` at all. A `text/html` label is the refused pair now, so the
    // label this case serves is the absent one -- its subject is the message, not the label.
    serveOnce(200, "");

    const message = await rejectionMessage(ingestWeb("https://example.test/empty.md"));

    expect(message).toBe("Could not extract readable content from https://example.test/empty.md");
  });
});

/**
 * The shapes in which the credential IS the last named path segment.
 *
 * Keeping the basename unconditionally leaked all three: the capability route is external, so
 * a token can be a lone segment, the last of a short path, or the last before a trailing slash
 * that the segment split filters away. `POST /api/ingest` accepts any URL string, so each of
 * these is reachable from a caller.
 */
const CREDENTIAL_AS_FINAL_SEGMENT: ReadonlyArray<readonly [string, string]> = [
  ["a single-segment path", `https://docs.example.test/${SECRET}`],
  ["a short capability path", `https://docs.example.test/s/${SECRET}`],
  ["a capability path with a trailing slash", `https://docs.example.test/documents/e6d20161/${SECRET}/`],
];

describe("a credential in the final path segment is dropped too", () => {
  for (const [label, url] of CREDENTIAL_AS_FINAL_SEGMENT) {
    it(`drops the secret from the fetch failure on ${label}`, async () => {
      serveOnce(503, "", "text/html");

      const message = await rejectionMessage(ingestWeb(url));

      expect(message).not.toContain(SECRET);
      expect(message).toContain("Failed to fetch https://docs.example.test/");
      expect(message).toContain("HTTP 503");
    });

    it(`drops the secret from the extraction failure on ${label}`, async () => {
      serveOnce(200, "<html><body></body></html>", "text/html");

      const message = await rejectionMessage(ingestWeb(url));

      expect(message).not.toContain(SECRET);
      expect(message).toContain("Could not extract readable content from https://docs.example.test/");
    });
  }
});
