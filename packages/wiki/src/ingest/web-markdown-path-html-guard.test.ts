/**
 * @file packages/wiki/src/ingest/web-markdown-path-html-guard.test.ts
 * @description T1 of the ingest-md-path-html-refusal feature (S1-S11): a `.md`/`.markdown` path
 * answered `text/html` is refused and stores nothing, plus the exclusions that keep the rule one
 * pair and the coexistence of the sibling doctype guard.
 *
 * Every pin runs the REAL route (`ingestSource` -> `fetchContent` -> `ingestWeb` ->
 * `saveSourceDocument`) against a provisioned Stack and reads `wiki.source_documents` back with
 * its own SQL: only the real pipe can be asked both "does it throw" and "did it store". The
 * response is a one-shot `fetch` spy, because the media type is the subject and a socket's
 * headers would be one more thing that can be wrong. The verdict is in each test's NAME.
 */
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { KgPostgresHarness } from "../../../../test/fixtures/kg-postgres.js";
import { provisionStack, wikiReachable } from "../../../../test/fixtures/stack-harness.js";
import { useManagedTempRoots } from "../../../../test/fixtures/temp-root.js";
import { ingestSource } from "../services/ingest/service.js";
import { parseFrontmatter } from "../utils/markdown.js";

/** The schema must exist for these cases to mean anything. */
const harnessReachable = await wikiReachable("md-path-html-guard");

/** A throwaway project root per case, removed by the fixture. */
const { tempRoot } = useManagedTempRoots();

/** A capability secret that exists only in this file. */
const SECRET = "probe-secret-do-not-use";

/** The shape the capability route serves: an id, a secret and a filename. */
const SECRET_URL = `https://docs.example.test/documents/e6d20161/${SECRET}/report.md`;

/** A plain document URL, for the cases whose subject is not the credential. */
const DOCUMENT_URL = "https://docs.example.test/report.md";

/** A path with no markdown extension: the legitimately-HTML source. */
const ARTICLE_URL = "https://docs.example.test/article";

/** A literal `.html` path: the example S1 names for "an HTML source is a genuine source". */
const HTML_URL = "https://docs.example.test/page.html";

/**
 * The markdown document the controls serve: bytes a converter would visibly damage.
 *
 * A heading, a fence at line start, and a table a converter flattens -- so "stored byte for
 * byte" is a claim a passage through Readability and Turndown cannot fake.
 */
const DOC = [
  "# Raw Report",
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
const HTML_DOC = [
  "<!doctype html><html><head><title>Downloaded Page</title></head><body><article>",
  "<h1>Downloaded Heading</h1>",
  "<p>An HTML page sitting at a markdown path, with enough prose for Readability.</p>",
  "<p>A second paragraph keeps the article over the length threshold and gives it a body.</p>",
  "</article></body></html>",
].join("");

/** The heading the extracted prose carries, and the tag the conversion must have removed. */
const PROSE_HEADING = "## Downloaded Heading";

/** Serve one 200 response, with `contentType`, to the next real `fetch` call. */
function serveOnce(body: string, contentType: string): void {
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    new Response(body, { status: 200, headers: { "content-type": contentType } }),
  );
}

/** A fresh Stack for one case, plus the scratch project root the ingest writes into. */
async function withStack(
  run: (harness: KgPostgresHarness, root: string) => Promise<void>,
): Promise<void> {
  const { harness, release } = await provisionStack("md-path-html-guard");
  try {
    await run(harness, await tempRoot("md-path-html-guard-"));
  } finally {
    await release();
  }
}

/** Ingest one URL through the REAL route an http URL takes, on one fresh Stack's own env. */
async function ingestUrl(harness: KgPostgresHarness, root: string, url: string): Promise<void> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: harness.url,
    AKS_STACK_ID: harness.stackId,
    LLMWIKI_DIMENSIONS: "wiki",
  };
  await ingestSource(root, url, undefined, env, { stackId: harness.stackId });
}

/**
 * The rows this Stack holds for one source identity, read by this file's own SQL: a refusal and a
 * write that rolled back look identical from the call site, and different here.
 */
async function rowsFor(
  harness: KgPostgresHarness,
  identity: string,
): Promise<{ source_identity: string; content: string }[]> {
  const rows = await harness.db.execute<{ source_identity: string; content: string }>(sql`
    select source_identity, content from wiki.source_documents
    where stack_id = ${harness.stackId} and source_identity = ${identity}
  `);
  return rows.map((row) => ({ ...row }));
}

/**
 * The body of one stored source with the pipeline's envelope removed: `buildDocument` writes
 * `<frontmatter>\n\n<body>\n` and `parseFrontmatter` hands back one newline on each side, so
 * dropping exactly that pair is the inverse. Trimming would hide a trailing-newline rewrite.
 */
async function storedBody(harness: KgPostgresHarness, identity: string): Promise<string | undefined> {
  const rows = await rowsFor(harness, identity);
  if (rows.length === 0) return undefined;
  const { body } = parseFrontmatter(rows[0].content);
  return body.replace(/^\n/, "").replace(/\n$/, "");
}

/** The error a call rejects with, or `undefined` when it resolved. */
async function failureOf(run: Promise<unknown>): Promise<unknown> {
  try {
    await run;
    return undefined;
  } catch (error) {
    return error;
  }
}

/** Ingest one URL that MUST be refused, and assert the refusal and the empty table. */
async function expectRefused(
  harness: KgPostgresHarness,
  root: string,
  url: string,
  expectedMessage: string,
): Promise<unknown> {
  const failure = await failureOf(ingestUrl(harness, root, url));
  expect(await rowsFor(harness, url)).toEqual([]);
  expectRedactedRefusal(failure, expectedMessage);
  return failure;
}

/** Ingest one HTML page that must STILL be converted, and assert the prose and the row. */
async function expectConvertedToProse(
  harness: KgPostgresHarness,
  root: string,
  url: string,
): Promise<void> {
  await ingestUrl(harness, root, url);
  const stored = await storedBody(harness, url);
  expect(stored).toBeDefined();
  expect(stored).toContain(PROSE_HEADING);
  expect(stored).not.toContain("<h1>");
}

/**
 * The redacted form of {@link SECRET_URL}: what the message is allowed to quote.
 *
 * Written out rather than computed through `redactUrl`, because an expectation that called the
 * function under test would agree with any change to it.
 */
const REDACTED_SECRET_URL =
  "https://docs.example.test/<redacted>/<redacted>/<redacted>/report.md";

/**
 * Assert a rejection IS this refusal: the named error, the exact message, and no second door.
 *
 * One helper because every S5a case owes the same four observations, and a case that grew its
 * own copy would be the place the `cause` assertion quietly went missing.
 *
 * @param failure - The value the ingest rejected with.
 * @param expectedMessage - The message this case expects, verbatim.
 */
function expectRedactedRefusal(failure: unknown, expectedMessage: string): void {
  expect(failure).toBeInstanceOf(Error);
  const error = failure as Error;
  expect(error.name).toBe("MarkdownPathServedAsHtmlError");
  expect(error.message).toBe(expectedMessage);
  // S3: nothing on the error can hand the raw URL back through a second door.
  expect(error.cause).toBeUndefined();
  expect(error.message).not.toContain(SECRET);
  expect(JSON.stringify(error)).not.toContain(SECRET);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("S5a (RED-then-GREEN): a markdown path answered text/html is refused", () => {
  it.skipIf(!harnessReachable)("stores zero rows, and rejects with the named redacted error", async () => {
    await withStack(async (harness, root) => {
      serveOnce(HTML_DOC, "text/html");

      const failure = await failureOf(ingestUrl(harness, root, SECRET_URL));

      // The rows are read BEFORE the error is asserted, and deliberately: on the tree without
      // this rule the ingest resolves, and the failure this assertion prints is the stored row
      // itself -- the HTML page in `wiki.source_documents` under this URL's own identity, which
      // is the whole reason the refusal exists. Asserting the rejection first would have hidden
      // it behind "promise resolved".
      expect(await rowsFor(harness, SECRET_URL)).toEqual([]);

      expectRedactedRefusal(
        failure,
        `Markdown path served as HTML: ${REDACTED_SECRET_URL} was requested as .md` +
          " but the server answered text/html",
      );
    });
  });

  it.skipIf(!harnessReachable)("refuses the pair when the media type carries a charset parameter", async () => {
    await withStack(async (harness, root) => {
      serveOnce(HTML_DOC, "text/html; charset=utf-8");

      await expectRefused(
        harness,
        root,
        DOCUMENT_URL,
        "Markdown path served as HTML: https://docs.example.test/report.md was requested as .md" +
          " but the server answered text/html",
      );
    });
  });

  it.skipIf(!harnessReachable)("refuses a .markdown path served as text/html", async () => {
    await withStack(async (harness, root) => {
      serveOnce(HTML_DOC, "text/html");

      await expectRefused(
        harness,
        root,
        "https://docs.example.test/notes.markdown",
        "Markdown path served as HTML: https://docs.example.test/notes.markdown was requested" +
          " as .markdown but the server answered text/html",
      );
    });
  });
});

describe("S9 boundary (RED-then-GREEN): the refusal has no body condition", () => {
  it.skipIf(!harnessReachable)("refuses an EMPTY text/html body at a .md path, and stores nothing", async () => {
    await withStack(async (harness, root) => {
      // S1 keys on the header pair alone, so an empty body is the pair and is refused. Before
      // this rule the same input produced the EXTRACTION failure, and before that S5a's shape
      // produced a row -- either way the refusal is new, which is what makes this RED-then-GREEN.
      // The unlabelled empty body keeps that extraction failure; `web-error-redaction.test.ts`
      // pins it, and this case must not be read as its opposite.
      serveOnce("", "text/html");

      await expectRefused(
        harness,
        root,
        DOCUMENT_URL,
        "Markdown path served as HTML: https://docs.example.test/report.md was requested as .md" +
          " but the server answered text/html",
      );
    });
  });
});

describe("S6 coexistence (both refusals in one tree)", () => {
  it.skipIf(!harnessReachable)("fails if the sibling's body check is reached before my header check: a doctype body at a .md path served text/html is MY refusal", async () => {
    await withStack(async (harness, root) => {
      // `HTML_DOC` opens `<!doctype html`, so the sibling's predicate (`web.ts:144`) is
      // satisfiable for this exact body; the media type is what decides which refusal fires,
      // and mine runs before the body is read at all (`web.ts:296` then `:297`).
      serveOnce(HTML_DOC, "text/html");

      const failure = await expectRefused(
        harness,
        root,
        SECRET_URL,
        `Markdown path served as HTML: ${REDACTED_SECRET_URL} was requested as .md` +
          " but the server answered text/html",
      );

      expect((failure as Error).name).not.toBe("MarkdownHtmlMismatchError");
    });
  });

  it.skipIf(!harnessReachable)("fails if an extension check widened past the media type: a doctype body at a .md path served text/markdown is the SIBLING's refusal", async () => {
    await withStack(async (harness, root) => {
      // The sibling's branch: the response DECLARED markdown and its body is an HTML document
      // (`web.ts:190-193`). My pair never sees it -- the media type is not `text/html`.
      serveOnce(HTML_DOC, "text/markdown");

      const failure = await failureOf(ingestUrl(harness, root, DOCUMENT_URL));

      expect(failure).toBeInstanceOf(Error);
      const error = failure as Error;
      expect(error.name).toBe("MarkdownHtmlMismatchError");
      expect(error.name).not.toBe("MarkdownPathServedAsHtmlError");
      expect(error.message).toBe(
        "a text/markdown response opens as an HTML document, which is not stored as markdown",
      );
      expect(await rowsFor(harness, DOCUMENT_URL)).toEqual([]);
    });
  });
});

describe("S5b (negative by construction): a .md path served as markdown is untouched", () => {
  it.skipIf(!harnessReachable)("stores a text/markdown body byte for byte", async () => {
    await withStack(async (harness, root) => {
      serveOnce(DOC, "text/markdown");
      await ingestUrl(harness, root, DOCUMENT_URL);
      expect(await storedBody(harness, DOCUMENT_URL)).toBe(DOC);
    });
  });
});

describe("S5c (negative by construction): a non-markdown path served text/html still converts", () => {
  it.skipIf(!harnessReachable)("stores the extracted prose and keeps the row", async () => {
    await withStack(async (harness, root) => {
      serveOnce(HTML_DOC, "text/html");
      await expectConvertedToProse(harness, root, ARTICLE_URL);
    });
  });
});

describe("S1 example (negative by construction): a .html path served text/html still converts", () => {
  it.skipIf(!harnessReachable)("stores the extracted prose for a literal .html path and keeps the row", async () => {
    await withStack(async (harness, root) => {
      // S1's own example, and the case a rule keyed on "not `.md`" alone could still break.
      serveOnce(HTML_DOC, "text/html");
      await expectConvertedToProse(harness, root, HTML_URL);
    });
  });
});

describe("S1 exclusion (negative by construction): application/xhtml+xml is not the pair", () => {
  it.skipIf(!harnessReachable)("still EXTRACTS an xhtml response at a .md path, as it does today", async () => {
    await withStack(async (harness, root) => {
      // S1 names `application/xhtml+xml` in its exclusion list, and nothing pinned it -- so a
      // later widening of the pair would have failed nowhere.
      //
      // What today's tree does with this pair was OBSERVED before this assertion was written:
      // the stored body came back as the extracted prose below, not as the raw document. The
      // branch that decides it is `web.ts:141` -- `application/xhtml+xml` is not in
      // `UNLABELLED_MEDIA_TYPES` (`web.ts:63`, which holds only `""` and
      // `application/octet-stream`), so `!UNLABELLED_MEDIA_TYPES.has(mediaType)` is true and
      // `servedAsMarkdown` answers false. The body therefore keeps the extraction pipeline,
      // which is the `text/html` route, and NOT the raw route the octet-stream pins above show.
      serveOnce(HTML_DOC, "application/xhtml+xml");
      await ingestUrl(harness, root, DOCUMENT_URL);
      const stored = await storedBody(harness, DOCUMENT_URL);
      expect(stored).toBeDefined();
      expect(stored).toContain(PROSE_HEADING);
      expect(stored).not.toContain("<h1>");
      // Not the raw document either: the extension branch did not claim it.
      expect(stored).not.toBe(HTML_DOC);
    });
  });
});

describe("S5d (negative by construction): the other media types at a .md path keep today's behaviour", () => {
  /** The two labelled types a `.md` request is answered with today, without a refusal. */
  const KEPT_TODAY: readonly string[] = ["text/plain", "application/octet-stream"];

  for (const contentType of KEPT_TODAY) {
    it.skipIf(!harnessReachable)(`keeps a ${contentType} body at a .md path raw, as today`, async () => {
      await withStack(async (harness, root) => {
        serveOnce(DOC, contentType);
        await ingestUrl(harness, root, DOCUMENT_URL);
        expect(await storedBody(harness, DOCUMENT_URL)).toBe(DOC);
      });
    });
  }

  it.skipIf(!harnessReachable)("still runs an octet-stream HTML body at a .md path through extraction", async () => {
    await withStack(async (harness, root) => {
      // The extension alone does not make a document: this body is HTML, so it takes the
      // extraction path it takes today, and the new refusal must not claim it.
      serveOnce(HTML_DOC, "application/octet-stream");
      await ingestUrl(harness, root, DOCUMENT_URL);
      const stored = await storedBody(harness, DOCUMENT_URL);
      expect(stored).toContain(PROSE_HEADING);
      expect(stored).not.toContain("<h1>");
    });
  });
});
