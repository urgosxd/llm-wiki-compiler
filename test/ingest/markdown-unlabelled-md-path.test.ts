/**
 * @file test/ingest/markdown-unlabelled-md-path.test.ts
 * @description T7 of the markdown-ingest-collapse feature (extends S4): a `.md` URL whose
 * response carries NO usable media type is still a markdown document, and is stored
 * byte-faithfully.
 *
 * ## The hole T4 left open
 *
 * T4 taught `ingestWeb` to return a body unchanged when the response DECLARES itself
 * markdown. An independent verifier measured on T4's own tree that two routes still
 * collapse: a `.md` served as `application/octet-stream`, and a `.md` served with no
 * `Content-Type` at all. Neither is exotic -- an object-store download and a bare raw-file
 * endpoint answer exactly like that -- so the fix could pass every test and still miss the
 * deployment it was written for.
 *
 * ## The rule these cases pin
 *
 * The path's extension decides when the label does not: `.md`/`.markdown` plus an absent or
 * octet-stream media type is markdown, PROVIDED the body does not look like HTML. The
 * body-sniff is what keeps a `.md` URL that answers an HTML page on the extraction path
 * (PRESERVE case 1), and the extension is what keeps an octet-stream markdown body at a
 * NON-markdown path on it too (PRESERVE case 3) -- so the rule is narrow in both
 * directions, not "unlabelled means raw".
 *
 * ## What is asserted, and why these observations
 *
 * The stored bytes (any trim or line-ending rewrite breaks it) and the newline count (a
 * fix that unescapes but reflows breaks it) -- the same pair T4 pins, because a route that
 * answers a file must store that file. Nothing here asserts block rows: `markdown-block-search-pin.test.ts`
 * owns the end-to-end surface, and a store-side case does not need it to be about this rule.
 *
 * ## T8: what the rule must NOT claim
 *
 * The body-sniff rejects a body that opens as HTML. A body that is EMPTY after trimming is
 * not HTML either, and the rule as first written claimed it: an empty `.md` download was
 * returned as zero bytes of markdown, and the ingest died on the downstream minimum-content
 * guard (`services/ingest/document.ts:61`, "No readable content could be extracted from the
 * source.") instead of the pre-existing extraction failure ("Could not extract readable
 * content from <url>"). Both fail and write no rows, so nothing was lost -- but the error
 * a caller sees is part of the behaviour, and an unrequested change to it is a regression.
 * The T8 cases pin the baseline message; the line-ending case pins what the rule exists for.
 *
 * ## T9: the two shapes the tables left out
 *
 * The empty-body table named three of the four combinations the rule reads -- both content
 * labels for an EMPTY body, and only the unlabelled one for a WHITESPACE-only body. The
 * missing cell is the one T8's predicate is symmetric across, so it is pinned rather than
 * assumed (`carriesContent`'s `body.trim() !== ""` cannot tell the two labels apart). And the
 * rule lowercases the path's extension; nothing pinned that an upper-case `.MD` is the same
 * document, which a refactor comparing the raw path would silently break.
 */
import { describe, expect, it } from "vitest";

import type { KgPostgresHarness } from "../fixtures/kg-postgres.js";
import { wikiReachable } from "../fixtures/stack-harness.js";
import { useManagedTempRoots } from "../fixtures/temp-root.js";
import {
  countNewlines,
  ingestUrl,
  inServed,
  sourceRowCount,
  storedBody,
  withIngestStack,
  type Reply,
} from "./ingest-http-harness.js";

/** The schema must exist for these cases to mean anything. */
const harnessReachable = await wikiReachable("markdown-unlabelled-md-path");

/** A throwaway project root per case, removed by the fixture. */
const { tempRoot } = useManagedTempRoots();

/**
 * The document every case here serves: markdown a converter would visibly damage.
 *
 * Deliberately not the mermaid document the other suites use -- this file is about which
 * LABEL routes a body, and a different document keeps that visible in a failure. 12 lines,
 * 11 newlines, with an atx heading, a fence at line start and a table a converter would
 * flatten.
 */
const DOC = [
  "# Raw Download",
  "",
  "A document an object store answers without a usable label.",
  "",
  "```ts",
  "const answer = 42;",
  "```",
  "",
  "| col | value |",
  "| --- | ----- |",
  "| one | 1     |",
  "",
].join("\n");

/** An HTML page, long enough for Readability to accept it as an article. */
const HTML = [
  "<!doctype html><html><head><title>Downloaded Page</title></head><body><article>",
  "<h1>Downloaded Heading</h1>",
  "<p>An HTML page an object store labelled as a binary download, with enough prose for Readability.</p>",
  "<p>A second paragraph keeps the article over the length threshold and gives it a body to convert.</p>",
  "</article></body></html>",
].join("");

/** A fresh Stack for one case, plus the scratch project root the ingest writes into. */
async function withStack(
  run: (harness: KgPostgresHarness, root: string) => Promise<void>,
): Promise<void> {
  await withIngestStack("markdown-unlabelled-md-path", "md-unlabelled-", tempRoot, run);
}

/**
 * Ingest one served document and assert it was stored as served.
 *
 * @param harness - The provisioned Stack.
 * @param root - Project root the ingest writes into.
 * @param url - The served URL to ingest.
 */
async function expectStoredAsServed(
  harness: KgPostgresHarness,
  root: string,
  url: string,
): Promise<void> {
  await ingestUrl(root, harness, url);
  const stored = await storedBody(harness, url);
  expect(countNewlines(stored)).toBe(countNewlines(DOC));
  expect(stored).toBe(DOC);
}

describe("T7: a markdown document whose response does not label it", () => {
  it.skipIf(!harnessReachable)("stores a .md path served as application/octet-stream byte-faithfully", async () => {
    await withStack(async (harness, root) => {
      const reply: Reply = { headers: { "content-type": "application/octet-stream" }, body: DOC };
      await inServed(reply, "/download.md", async (url) => {
        await expectStoredAsServed(harness, root, url);
      });
    });
  });

  it.skipIf(!harnessReachable)("stores a .markdown path with NO Content-Type byte-faithfully", async () => {
    await withStack(async (harness, root) => {
      await inServed({ body: DOC }, "/notes.markdown", async (url) => {
        await expectStoredAsServed(harness, root, url);
      });
    });
  });

  it.skipIf(!harnessReachable)("stores a .md path with NO Content-Type byte-faithfully", async () => {
    await withStack(async (harness, root) => {
      await inServed({ body: DOC }, "/notes.md", async (url) => {
        await expectStoredAsServed(harness, root, url);
      });
    });
  });

  it.skipIf(!harnessReachable)("stores an upper-case .MD path with NO Content-Type byte-faithfully", async () => {
    await withStack(async (harness, root) => {
      // `extname(...).toLowerCase()` is what makes this the same document as `/notes.md`. A
      // refactor that compared the path as received would answer `false` here and collapse
      // the body through Readability, and no other case in this file would notice.
      await inServed({ body: DOC }, "/NOTES.MD", async (url) => {
        await expectStoredAsServed(harness, root, url);
      });
    });
  });
});

/**
 * A body that carries no content once trimmed, and the label it is served under.
 *
 * `undefined` means no `Content-Type` header at all, which is one of the two unlabelled
 * shapes the rule reads; the other is the literal `application/octet-stream` type.
 */
const EMPTY_BODIES: ReadonlyArray<readonly [string, string, string | undefined]> = [
  ["an empty body with NO Content-Type", "", undefined],
  ["an empty body served as application/octet-stream", "", "application/octet-stream"],
  ["a whitespace-only body with NO Content-Type", " \n\t\n", undefined],
  ["a whitespace-only body served as application/octet-stream", " \n\t\n", "application/octet-stream"],
];

describe("T8: a body with no content keeps the pre-T7 extraction failure", () => {
  for (const [label, body, contentType] of EMPTY_BODIES) {
    it.skipIf(!harnessReachable)(`rejects ${label} at a .md path with the baseline message`, async () => {
      await withStack(async (harness, root) => {
        const reply: Reply = contentType === undefined ? { body } : { headers: { "content-type": contentType }, body };
        await inServed(reply, "/empty.md", async (url) => {
          // The pre-T7 error, named exactly: the extraction pipeline could not read a
          // document out of these bytes, which is what a caller saw before this rule existed.
          await expect(ingestUrl(root, harness, url)).rejects.toThrow(
            new Error(`Could not extract readable content from ${url}`),
          );
          // And the rejection stored nothing, so the message is the only thing that moved.
          expect(await sourceRowCount(harness)).toBe(0);
        });
      });
    });
  }

  it.skipIf(!harnessReachable)("stores a CRLF body at a .md path with its terminators intact", async () => {
    await withStack(async (harness, root) => {
      // The same lines, terminated `\r\n`: an object store serves a Windows-authored file
      // exactly like this, and the stored bytes are what every citation span is measured
      // against, so a line-ending normalisation anywhere on the way in moves every line.
      const crlf = DOC.replace(/\n/g, "\r\n");
      await inServed({ body: crlf }, "/crlf.md", async (url) => {
        await ingestUrl(root, harness, url);
        expect(await storedBody(harness, url)).toBe(crlf);
      });
    });
  });
});

describe("PRESERVE: the unlabelled-.md rule does not widen to anything else", () => {
  it.skipIf(!harnessReachable)("converts an HTML body at a .md path with NO Content-Type", async () => {
    await withStack(async (harness, root) => {
      await inServed({ body: HTML }, "/page.md", async (url) => {
        await ingestUrl(root, harness, url);
        const stored = await storedBody(harness, url);
        // The body-sniff at work: the first non-whitespace character is `<`, so this is an
        // HTML document that happens to live at a `.md` path, and it is extracted.
        expect(stored).toContain("## Downloaded Heading");
        expect(stored).not.toContain("<h1>");
      });
    });
  });

  it.skipIf(!harnessReachable)("keeps a .md path served as text/plain raw", async () => {
    await withStack(async (harness, root) => {
      const reply: Reply = { headers: { "content-type": "text/plain" }, body: DOC };
      await inServed(reply, "/plain.md", async (url) => {
        await expectStoredAsServed(harness, root, url);
      });
    });
  });

  it.skipIf(!harnessReachable)("still runs a non-markdown path served as octet-stream through the HTML path", async () => {
    await withStack(async (harness, root) => {
      const reply: Reply = { headers: { "content-type": "application/octet-stream" }, body: DOC };
      await inServed(reply, "/download", async (url) => {
        await ingestUrl(root, harness, url);
        const stored = await storedBody(harness, url);
        // The extension requirement of the new rule: this path is not `.md`, so the body is
        // NOT raw and takes the same extraction it took before the rule existed -- one
        // collapsed line, markdown metacharacters escaped. That collapse is the named G2
        // gap, unchanged by T7; what this case forbids is the rule claiming this route.
        expect(stored).not.toBe(DOC);
        expect(countNewlines(stored)).toBe(0);
        expect(stored.startsWith("\\#")).toBe(true);
      });
    });
  });
});
