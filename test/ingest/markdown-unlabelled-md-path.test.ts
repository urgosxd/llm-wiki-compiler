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
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { ingestSource } from "../../packages/wiki/src/services/ingest/service.js";
import { parseFrontmatter } from "../../packages/wiki/src/utils/markdown.js";
import type { KgPostgresHarness } from "../fixtures/kg-postgres.js";
import { provisionStack, wikiReachable } from "../fixtures/stack-harness.js";
import { useManagedTempRoots } from "../fixtures/temp-root.js";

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

/** One response a case serves: its headers (possibly none) and its bytes. */
interface Reply {
  readonly headers?: Readonly<Record<string, string>>;
  readonly body: string;
}

/**
 * Answer every request on a fresh loopback port with ONE reply, for as long as `run` takes.
 *
 * The server is scoped to the case rather than to the suite: each case differs by the
 * header the response does or does not carry, and a case-scoped lifecycle cannot answer a
 * previous case's bytes. `headers` is spread rather than defaulted, so a reply that carries
 * none reaches the client as a response with no `Content-Type` at all -- which is exactly
 * the route this file exists to pin.
 *
 * @param reply - Headers and body to answer with.
 * @param pathname - The path the served URL carries, which the rule under test reads.
 * @param run - Work to do with the served URL while the server listens.
 */
async function inServed(
  reply: Reply,
  pathname: string,
  run: (url: string) => Promise<void>,
): Promise<void> {
  const served = createServer((_request, response) => {
    response.writeHead(200, { ...reply.headers });
    response.end(reply.body);
  });
  served.listen(0, "127.0.0.1");
  await once(served, "listening");
  try {
    await run(`http://127.0.0.1:${portOf(served)}${pathname}`);
  } finally {
    served.close();
    await once(served, "close");
  }
}

/**
 * The ephemeral port a bound server answers on.
 *
 * @param server - A server between its `listening` and `close` events.
 * @returns The port the operating system assigned it.
 */
function portOf(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("server is not bound");
  return address.port;
}

/** A fresh Stack for one case, plus the scratch project root the ingest writes into. */
async function withStack(
  run: (harness: KgPostgresHarness, root: string) => Promise<void>,
): Promise<void> {
  const { harness, release } = await provisionStack("markdown-unlabelled-md-path");
  try {
    await run(harness, await tempRoot("md-unlabelled-"));
  } finally {
    await release();
  }
}

/**
 * Ingest one URL through the REAL route `detectSourceType` selects for an http URL.
 *
 * @param root - Project root the ingest writes its source file into.
 * @param harness - Stack that owns the source rows.
 * @param url - The served URL to ingest.
 */
async function ingestUrl(root: string, harness: KgPostgresHarness, url: string): Promise<void> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: harness.url,
    AKS_STACK_ID: harness.stackId,
    LLMWIKI_DIMENSIONS: "wiki",
  };
  await ingestSource(root, url, undefined, env, { stackId: harness.stackId });
}

/**
 * The body of one stored source, with the pipeline's own envelope removed.
 *
 * `buildDocument` writes `<frontmatter>\n\n<body>\n` and `parseFrontmatter` hands back one
 * newline on each side of the body, so dropping exactly that pair is the inverse. Trimming
 * would hide a trailing-newline normalisation, which is one of the rewrites this file
 * exists to forbid.
 *
 * @param harness - The provisioned Stack.
 * @param identity - The source identity the ingest used, which is this table's key.
 * @returns The body as stored, byte for byte.
 */
async function storedBody(harness: KgPostgresHarness, identity: string): Promise<string> {
  const rows = await harness.db.execute<{ content: string }>(sql`
    select content from wiki.source_documents
    where stack_id = ${harness.stackId} and source_identity = ${identity}
  `);
  expect(rows).toHaveLength(1);
  const { body } = parseFrontmatter(rows[0].content);
  return body.replace(/^\n/, "").replace(/\n$/, "");
}

/** Newlines in a text: the count the collapse destroys. */
function countNewlines(text: string): number {
  return text.split("\n").length - 1;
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
 * How many source rows this Stack holds: a rejected ingest must leave none behind.
 *
 * @param harness - The provisioned Stack.
 * @returns The row count in `wiki.source_documents` for this Stack.
 */
async function sourceRowCount(harness: KgPostgresHarness): Promise<number> {
  const rows = await harness.db.execute<{ count: number }>(sql`
    select count(*)::int as count from wiki.source_documents where stack_id = ${harness.stackId}
  `);
  return rows[0].count;
}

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
