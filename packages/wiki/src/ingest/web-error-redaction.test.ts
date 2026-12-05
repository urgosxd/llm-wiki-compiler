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
 * Serve one response to the next real `fetch` call.
 *
 * @param status - The HTTP status the response carries.
 * @param body - The decoded body.
 * @param contentType - The media type the response declares.
 */
function serveOnce(status: number, body: string, contentType: string): void {
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    new Response(body, { status, headers: { "content-type": contentType } }),
  );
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

    const message = await rejectionMessage(ingestWeb(CAPABILITY_URL));

    expect(message).not.toContain(SECRET);
    expect(message).toContain("Could not extract readable content from");
    expect(message).toContain("https://docs.example.test/<redacted>/<redacted>/<redacted>/report.md");
  });

  it("keeps the baseline message for a plain document URL (PRESERVE)", async () => {
    // The message `test/ingest/markdown-unlabelled-md-path.test.ts:298` names exactly.
    serveOnce(200, "", "text/html");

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
