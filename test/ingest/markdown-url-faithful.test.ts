/**
 * @file test/ingest/markdown-url-faithful.test.ts
 * @description T4 of the markdown-ingest-collapse feature (S4): a markdown document
 * served over HTTP is stored byte-faithfully instead of being run through
 * Readability + Turndown.
 *
 * ## The defect this pins
 *
 * `ingestWeb` reads the response body as text and hands it to Readability, whatever the
 * response said it was (`src/ingest/web.ts:105-112`). For a real HTML page that is the
 * whole point. For a document SERVED as markdown -- `text/markdown`, or `text/plain` at a
 * `.md` path, which is what a raw-file URL answers -- Readability+Turndown escape `#`,
 * `*` and backticks and collapse the newlines between them. The stored source is then not
 * markdown: a fence that was at line start is buried mid-line, capture finds no block,
 * and every `^[file.md:NNN]` span past the collapsed length lints as "out of bounds".
 *
 * ## Why the assertions are what they are
 *
 * Three independent observations, because each one alone is satisfied by a wrong fix:
 * the stored bytes (a trim or an EOL rewrite breaks the first), the newline count (a fix
 * that unescapes but reflows breaks the second), and the block rows (a fix that stores
 * markdown faithfully but never captures would leave the reported symptom). The span
 * check resolves through the linter's OWN parser and bound, so "it resolves" means the
 * `out of bounds` finding would not be produced.
 *
 * ## What must not change
 *
 * Every other content type still goes through Readability + Turndown. The PRESERVE cases
 * are the same served bytes -- an HTML page -- reaching that pipeline by three different
 * labels, including an HTML body at a `.md` path: the content type decides, not the
 * extension alone.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ingestSource } from "../../packages/wiki/src/services/ingest/service.js";
import { parseCitationLineRanges, parseFrontmatter } from "../../packages/wiki/src/utils/markdown.js";
import type { KgPostgresHarness } from "../fixtures/kg-postgres.js";
import { provisionStack, wikiReachable } from "../fixtures/stack-harness.js";
import { useManagedTempRoots } from "../fixtures/temp-root.js";

/** The schema must exist for these cases to mean anything. */
const harnessReachable = await wikiReachable("markdown-url-faithful");

/** A throwaway project root per case, removed by the fixture. */
const { tempRoot } = useManagedTempRoots();

/** The fence the reported symptom was about, byte for byte. */
const FENCE = "```mermaid\ngraph TD\n  Alpha --> Beta\n```";

/**
 * A faithful markdown document: real newlines, and its fence at line start.
 *
 * Written as an array of lines rather than one template literal so the trailing newline
 * is stated instead of being invisible, and so the fence's line numbers are countable
 * from the source. 11 lines, 10 newlines; the fence occupies lines 5-8.
 */
const MARKDOWN = [
  "# Diagram Source",
  "",
  "Prose before the fence.",
  "",
  "```mermaid",
  "graph TD",
  "  Alpha --> Beta",
  "```",
  "",
  "Prose after the fence.",
  "",
].join("\n");

/** The claim span {@link MARKDOWN} really supports, as a page would cite it. */
const FENCE_SPAN = "test.md:5-8";

/** A real HTML page, long enough for Readability to accept it as an article. */
const HTML_PAGE = [
  "<html><head><title>Served Page</title></head><body><article>",
  "<h1>Heading One</h1>",
  "<p>First paragraph with a <strong>bold</strong> run and enough words for Readability.</p>",
  "<p>Second paragraph, also long enough to keep the article readable as one article.</p>",
  "<ul><li>First item</li><li>Second item</li></ul>",
  "</article></body></html>",
].join("");

/** One document this suite serves, and the content type it is served under. */
interface Served { readonly contentType: string; readonly body: string }

/** Every path this suite answers, so one loopback server covers the whole matrix. */
const SERVED = new Map<string, Served>([
  ["/test.md", { contentType: "text/markdown", body: MARKDOWN }],
  ["/charset.md", { contentType: "text/markdown; charset=utf-8", body: MARKDOWN }],
  ["/cased.md", { contentType: "Text/Markdown; charset=utf-8", body: MARKDOWN }],
  ["/legacy.md", { contentType: "text/x-markdown", body: MARKDOWN }],
  ["/plain.md", { contentType: "text/plain", body: MARKDOWN }],
  ["/plain.markdown", { contentType: "text/plain", body: MARKDOWN }],
  ["/UPPEREXT.MD", { contentType: "text/plain", body: MARKDOWN }],
  // Keyed by the PATH only: the suite's server answers on `pathname`, and the query this
  // case appends to the URL is exactly what the predicate must strip before reading the
  // extension.
  ["/doc.MD", { contentType: "text/plain", body: MARKDOWN }],
  ["/page.html", { contentType: "text/html", body: HTML_PAGE }],
  ["/notes.txt", { contentType: "text/plain", body: HTML_PAGE }],
  ["/html-noext", { contentType: "text/html", body: HTML_PAGE }],
]);

/** The loopback server every case fetches from; its origin is {@link base}. */
let server: Server;

/** `http://127.0.0.1:<ephemeral>` -- no foreign host, no fixed port, no network. */
let base = "";

/** Answer one request with the document {@link SERVED} names for its path. */
function answer(request: IncomingMessage, response: ServerResponse): void {
  const served = SERVED.get(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
  if (served === undefined) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "content-type": served.contentType });
  response.end(served.body);
}

beforeAll(async () => {
  server = createServer(answer);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no loopback port");
  base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
});

/** The environment the ingest route reads its Stack, dimensions and DSN from. */
function envFor(harness: KgPostgresHarness): NodeJS.ProcessEnv {
  return {
    ...process.env,
    DATABASE_URL: harness.url,
    AKS_STACK_ID: harness.stackId,
    LLMWIKI_DIMENSIONS: "wiki",
  };
}

/** Ingest one source through the REAL route the source type selects. */
async function ingest(root: string, harness: KgPostgresHarness, source: string): Promise<void> {
  await ingestSource(root, source, undefined, envFor(harness), { stackId: harness.stackId });
}

/** Newlines in a text: the number the collapse destroys. */
function newlines(text: string): number {
  return text.split("\n").length - 1;
}

/** Lines in a text, counted the way the citation lint counts them (`rules-citations.ts:41`). */
function lines(text: string): number {
  return text.split("\n").length;
}

/**
 * The stored body of one source row, with the pipeline's own envelope removed.
 *
 * `buildDocument` writes `<frontmatter>\n\n<body>\n` (`services/ingest/document.ts:96`)
 * and `parseFrontmatter` hands back one newline on each side of that body, so removing
 * exactly that pair is the inverse. Trimming instead would hide the trailing-newline
 * normalisation and the line-ending rewrite this pin exists to forbid.
 *
 * @param harness - The provisioned Stack.
 * @param source - Source identity the ingest used, which is this table's key.
 * @returns The body as stored, byte for byte.
 */
async function storedContent(harness: KgPostgresHarness, source: string): Promise<string> {
  const rows = await harness.db.execute<{ content: string }>(sql`
    select content from wiki.source_documents
    where stack_id = ${harness.stackId} and source_identity = ${source}
  `);
  expect(rows).toHaveLength(1);
  const { body } = parseFrontmatter(rows[0].content);
  return body.replace(/^\n/, "").replace(/\n$/, "");
}

/** The claim spans of a citation entry that RESOLVE against a stored source. */
function resolvedSpans(citation: string, stored: string): Array<{ start: number; end: number }> {
  // `parseCitationLineRanges` is the linter's own span parser (`utils/markdown.ts:246`) and
  // `range.end <= lines` is its own bound (`linter/rules-citations.ts:181`), so a span this
  // returns is one the `out of bounds` finding would not be produced for.
  const ranges = parseCitationLineRanges(citation) ?? [];
  return ranges.filter((range) => range.end <= lines(stored));
}

/** Every block row this Stack holds, as `wiki.fenced_blocks` keeps it. */
async function blockRows(harness: KgPostgresHarness): Promise<Array<{ block: string; kind: string; lang: string | null }>> {
  const rows = await harness.db.execute<{ block: string; kind: string; lang: string | null }>(sql`
    select block, kind, lang from wiki.fenced_blocks where stack_id = ${harness.stackId}
  `);
  return rows.map((row) => ({ ...row }));
}

/** Every block chunk text this Stack holds. */
async function chunkTexts(harness: KgPostgresHarness): Promise<string[]> {
  const rows = await harness.db.execute<{ text: string }>(sql`
    select text from wiki.fenced_block_chunks where stack_id = ${harness.stackId}
  `);
  return rows.map((row) => row.text);
}

/**
 * Everything a FAITHFUL ingest of {@link MARKDOWN} must leave behind.
 *
 * @param harness - The provisioned Stack.
 * @param source - Source identity the ingest used.
 */
async function expectFaithful(harness: KgPostgresHarness, source: string): Promise<void> {
  const stored = await storedContent(harness, source);
  // S4's line-count pin, and the byte pin beside it: no trim, no line-ending rewrite.
  expect(newlines(stored)).toBe(newlines(MARKDOWN));
  expect(stored).toBe(MARKDOWN);
  // The collateral damage: a span on a line the document really has must resolve.
  expect(resolvedSpans(FENCE_SPAN, stored)).toEqual([{ start: 5, end: 8 }]);
  // And the rows whose absence was the reported symptom.
  expect(await blockRows(harness)).toEqual([{ block: FENCE, kind: "diagram", lang: "mermaid" }]);
  expect(await chunkTexts(harness)).toEqual([FENCE]);
}

describe("S4: a markdown document served over HTTP", () => {
  it.skipIf(!harnessReachable)("stores text/markdown byte-faithfully, with its lines, its span and its fence", async () => {
    await withHarness(async (harness) => {
      const root = await tempRoot("md-url-faithful-");
      await ingest(root, harness, `${base}/test.md`);
      await expectFaithful(harness, `${base}/test.md`);
    });
  });

  // One rule per label the fix names: two markdown content types (a charset parameter is
  // ignored, not compared) and the two markdown extensions that make `text/plain` a
  // markdown document.
  //
  // The last three are HEADER ROBUSTNESS rather than new rules: HTTP media types are
  // case-insensitive and a URL may carry a query, so a predicate that compared the raw
  // header or took `extname` of the whole URL would still pass the cases above and fail
  // only on these. They pass on both sides of T7 by design -- a regression guard, not a RED.
  for (const [label, pathname] of [
    ["text/markdown with a charset parameter", "/charset.md"],
    ["text/x-markdown", "/legacy.md"],
    ["text/plain at a .md path", "/plain.md"],
    ["text/plain at a .markdown path", "/plain.markdown"],
    ["a mixed-case media type with a parameter", "/cased.md"],
    ["text/plain at an upper-case .MD path", "/UPPEREXT.MD"],
    ["text/plain at a .MD path carrying a query string", "/doc.MD?token=x"],
  ] as const) {
    it.skipIf(!harnessReachable)(`keeps ${label} raw too`, async () => {
      await withHarness(async (harness) => {
        const root = await tempRoot("md-url-label-");
        await ingest(root, harness, `${base}${pathname}`);
        expect(await storedContent(harness, `${base}${pathname}`)).toBe(MARKDOWN);
      });
    });
  }
});

describe("S3: the stored newline count of both routes, printed", () => {
  it.skipIf(!harnessReachable)("measures the URL route against the local-file route", async () => {
    await withHarness(async (harness) => {
      const root = await tempRoot("md-url-newlines-");
      const file = path.join(root, "test.md");
      await writeFile(file, MARKDOWN, "utf-8");
      await ingest(root, harness, `${base}/test.md`);
      await ingest(root, harness, file);

      const urlStored = await storedContent(harness, `${base}/test.md`);
      const fileStored = await storedContent(harness, file);
      console.info(
        `[S3] served markdown: ${newlines(MARKDOWN)} newlines; ` +
          `URL route stored: ${newlines(urlStored)}; file route stored: ${newlines(fileStored)}`,
      );

      // The file route is the reference: it was already faithful, so it must stay so.
      expect(newlines(fileStored)).toBe(newlines(MARKDOWN));
      expect(fileStored).toBe(MARKDOWN);
    });
  });
});

describe("PRESERVE: every other content type still goes through Readability + Turndown", () => {
  // One content type is NOT "every other": `text/html` at a `.md`/`.markdown` path is refused by
  // `ingestWeb` (`./packages/wiki/src/ingest/markdown-html-mismatch.ts`), because a `.md` URL asks
  // for a markdown document and an HTML page answers a different question. The principle these
  // cases pin survives intact and is what the first case proves: the content type, not the
  // extension, decides that extraction runs. The refused pair is pinned where it belongs, in
  // `packages/wiki/src/ingest/web-markdown-path-html-guard.test.ts`.
  for (const [label, pathname] of [
    ["a text/html page", "/page.html"],
    ["text/plain at a path that is not markdown", "/notes.txt"],
    ["text/html at a path with no markdown extension", "/html-noext"],
  ] as const) {
    it.skipIf(!harnessReachable)(`converts ${label} to markdown`, async () => {
      await withHarness(async (harness) => {
        const root = await tempRoot("md-url-preserve-");
        await ingest(root, harness, `${base}${pathname}`);
        const stored = await storedContent(harness, `${base}${pathname}`);
        // Readability lifts the lone `<h1>` to `<h2>` and Turndown writes atx headings
        // with a `*` bullet marker three spaces wide; both are the pipeline's own output
        // and neither is this task's business to change.
        expect(stored).toContain("## Heading One");
        expect(stored).toContain("**bold**");
        expect(stored).toMatch(/^\*\s+First item$/m);
        // Converted, not raw: the markup the page came in with did not survive.
        expect(stored).not.toContain("<h1>");
      });
    });
  }
});

/** Run `body` against a fresh Stack and retire it whatever the body does. */
async function withHarness(body: (harness: KgPostgresHarness) => Promise<void>): Promise<void> {
  const { harness, release } = await provisionStack("md-url-faithful");
  try {
    await body(harness);
  } finally {
    await release();
  }
}
