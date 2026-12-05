/**
 * @file test/ingest/markdown-html-doctype-mismatch.test.ts
 * @description S1-S5 of fix/doctype-under-markdown-header: a response that DECLARES itself
 * markdown while its body opens with an HTML doctype is a server disagreeing with itself, and
 * the ingest must refuse it loudly instead of storing the markup as the document.
 *
 * ## The defect these cases were written against
 *
 * `servedAsMarkdown` (`packages/wiki/src/ingest/web.ts:181`) answered `true` for
 * `text/markdown` / `text/x-markdown` (`:183`) WITHOUT reading the body at all, and `ingestWeb`
 * stored that body verbatim (`:290`). An error page or an SPA shell answering a `.md` URL under
 * a markdown header therefore became the document's content, byte for byte, and nothing
 * downstream could tell it from real markdown.
 *
 * ## Why the guard is a doctype PREFIX test, almost never `looksLikeHtml`
 *
 * Markdown may legitimately open with an HTML block, so the leading-`<` sniff `looksLikeHtml`
 * (`:118`) uses for an UNLABELLED download would refuse real documents here. A doctype is not
 * markdown at all, which makes it the one prefix an explicit markdown declaration cannot excuse.
 * Pin (b) is what keeps that narrow: the same header with a `<div>` body is stored verbatim, and
 * the "later doctype" and `<html` cases keep the prefix reading honest in the other direction.
 *
 * ## Refusing is a THROW, deliberately
 *
 * Declining and converting is what `octet-stream` does (`:191`), and it is defensible there,
 * because an HTML body under a generic binary type is a plausible reading. Under an explicit
 * markdown header, returning `false` would hand the HTML to Readability and store Turndown PROSE
 * of it (`:294`) -- the other corruption shape, arrived at silently. So the run fails.
 *
 * ## Where the refusal surfaces (S5)
 *
 * `servedAsMarkdown` is called from `ingestWeb` (`web.ts:287`), which `fetchContent` calls
 * (`services/ingest/service.ts:160`) from `ingestSourceWithDimensions` (`service.ts:852`), with
 * no try/catch between -- exactly the route the extraction failure at `web.ts:256` takes. Both
 * are therefore caught by the same `catch` (`services/ingest/jobs/run.ts:692`) and recorded
 * `failed` (`:711`). The last two cases OBSERVE both failures on that same job record instead
 * of assuming the route.
 *
 * ## Every pin declares its class
 *
 * RED -- must fail on the pre-change tree, and was observed failing there:
 *   - "throws the dedicated error and stores NOTHING" (S3a);
 *   - "refuses <prefix> doctype without storing a row", the five S1 boundary rows;
 *   - "refuses a text/x-markdown doctype body and stores nothing", the second markdown media
 *     type: the same declaration, so the same guard and the same RED class;
 *   - "the job settles FAILED with the guard's message" (S5).
 *
 * NEGATIVE BY CONSTRUCTION -- these CANNOT be RED: they pass on the pre-change tree as well, and
 * they exist to bound the guard. If one of them fails, someone WIDENED the guard, and a boundary
 * broke rather than a case:
 *   - "widening guard: <div> body byte-identically" (S3b) -- the guard grew toward
 *     `looksLikeHtml`'s leading-"<" sniff;
 *   - "widening guard: <html> with no doctype byte-identically" (S1) -- the prefix test grew
 *     past the doctype itself;
 *   - "preserve: a doctype that is not the prefix is stored as served" (S1);
 *   - "preserve: the existing extraction failure settles the job FAILED" (S5 baseline).
 */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { createJobRegistry } from "../../packages/wiki/src/services/ingest/jobs/registry.js";
import { runIngestJob } from "../../packages/wiki/src/services/ingest/jobs/run.js";
import type { IngestJob } from "../../packages/wiki/src/services/ingest/jobs/types.js";
import type { KgPostgresHarness } from "../fixtures/kg-postgres.js";
import { wikiReachable } from "../fixtures/stack-harness.js";
import { useManagedTempRoots } from "../fixtures/temp-root.js";
import { settle } from "./document-fixtures.js";
import {
  ingestUrl,
  inServed,
  sourceRows,
  storedBody,
  withIngestStack,
  type Reply,
} from "./ingest-http-harness.js";

/** The schema must exist for the storage cases to mean anything. */
const harnessReachable = await wikiReachable("markdown-html-doctype");

/** A throwaway project root per case, removed by the fixture. */
const { tempRoot } = useManagedTempRoots();

/**
 * The refusal, VERBATIM: it names the media type and carries no URL and no request data.
 *
 * The requirement is deliberate -- a redaction fix is in flight on this same file, and a message
 * that never embeds a URL cannot leak a capability secret.
 */
const REFUSAL = "a text/markdown response opens as an HTML document, which is not stored as markdown";

/** An error page or SPA shell: what a `.md` URL answers when the server does not have the file. */
const HTML_DOCUMENT = [
  "<!doctype html>",
  '<html><head><title>Not Found</title></head><body><h1>404</h1></body></html>',
].join("\n");

/** The same page minus its doctype line: it opens as `<html`, which S1 forbids refusing. */
const NO_DOCTYPE_HTML = HTML_DOCUMENT.replace("<!doctype html>\n", "");

/** Legitimate markdown that OPENS with an HTML block: what pin (b) keeps stored verbatim. */
const HTML_BLOCK_MARKDOWN = [
  '<div align="center">',
  '  <img src="logo.png" alt="logo">',
  "</div>",
  "",
  "# Rendered In Markdown",
  "",
  "A paragraph after the raw HTML block, long enough to clear the minimum content guard.",
  "",
].join("\n");

/** Markdown whose doctype is NOT its prefix: the guard is a prefix test, so this is markdown. */
const LATE_DOCTYPE_MARKDOWN = [
  "# Scripts",
  "",
  "Prose that mentions a doctype without opening with one:",
  "",
  "```html",
  "<!doctype html>",
  "```",
  "",
].join("\n");

/**
 * Bodies that ARE an HTML document once a reader strips what is not content.
 *
 * S1 names the boundaries: leading whitespace, a byte-order mark, and case. Each entry is the
 * SAME document pin (a) serves with one of those prefixes in front of it.
 */
const DISGUISED_DOCUMENTS: ReadonlyArray<readonly [string, string]> = [
  ["a bare doctype", HTML_DOCUMENT],
  ["a leading-whitespace doctype", `\n\t  ${HTML_DOCUMENT}`],
  ["an upper-case doctype", HTML_DOCUMENT.replace("<!doctype html>", "<!DOCTYPE HTML>")],
  ["a byte-order mark before the doctype", `\uFEFF${HTML_DOCUMENT}`],
  ["a byte-order mark and a newline before the doctype", `\uFEFF\n  ${HTML_DOCUMENT}`],
];

/** A fresh Stack for one case, plus the scratch project root the ingest writes into. */
async function withStack(
  run: (harness: KgPostgresHarness, root: string) => Promise<void>,
): Promise<void> {
  await withIngestStack("markdown-html-doctype", "md-doctype-", tempRoot, run);
}

/** Serve ONE reply under a markdown header and ingest it through the REAL http route. */
async function ingestServed(
  body: string,
  pathname: string,
  run: (root: string, harness: KgPostgresHarness, url: string) => Promise<void>,
): Promise<void> {
  await withStack(async (harness, root) => {
    await inServed({ headers: { "content-type": "text/markdown" }, body }, pathname, (url) =>
      run(root, harness, url));
  });
}

/**
 * Assert an error is the dedicated refusal, named and worded exactly.
 *
 * The class is checked by its `name` rather than by importing it, so these cases can be run
 * BEFORE the class exists -- a RED that fails on the defect instead of on a missing export --
 * and so the pins stay distinguishable in that run.
 *
 * @param refusal - The error {@link settle} captured from the failed ingest.
 */
function expectRefusal(refusal: unknown): void {
  expect(refusal).toBeInstanceOf(Error);
  expect((refusal as Error).name).toBe("MarkdownHtmlMismatchError");
  expect((refusal as Error).message).toBe(REFUSAL);
}

/**
 * Ingest one served URL and answer with the attempt itself, however it ended.
 *
 * Wrapped as data through the shared `settle` rather than through a private try/catch, so a
 * refusal and a success are read the same way here as in every other ingest suite.
 *
 * @param root - Project root the ingest writes into.
 * @param harness - Stack that owns the source rows.
 * @param url - The served URL to ingest.
 * @returns The attempt's outcome: an error when it refused, otherwise its (empty) content.
 */
async function ingestAttempt(root: string, harness: KgPostgresHarness, url: string) {
  return settle(async () => {
    await ingestUrl(root, harness, url);
    return { content: "" };
  });
}

describe("S1/S2/S3a: a text/markdown body that opens with an HTML doctype", () => {
  it.skipIf(!harnessReachable)("RED: throws the dedicated error and stores NOTHING", async () => {
    await ingestServed(HTML_DOCUMENT, "/shell.md", async (root, harness, url) => {
      const attempted = await ingestAttempt(root, harness, url);
      // The dedicated error, not a bare Error, and the message names the media type.
      expectRefusal(attempted.error);
      // No URL and no request-identifying data: the message cannot leak a capability secret.
      expect(attempted.error?.message).not.toContain(url);
      expect(attempted.error?.message).not.toContain("127.0.0.1");
      // THE STORE, not merely the rejection: the HTML never became a document.
      expect(await sourceRows(harness, url)).toHaveLength(0);
    });
  });

  // S1's named boundaries: the same document behind whitespace, a BOM, and a case change.
  for (const [label, body] of DISGUISED_DOCUMENTS) {
    it.skipIf(!harnessReachable)(`RED: refuses ${label} without storing a row`, async () => {
      await ingestServed(body, "/disguised.md", async (root, harness, url) => {
        const attempted = await ingestAttempt(root, harness, url);
        expectRefusal(attempted.error);
        expect(await sourceRows(harness, url)).toHaveLength(0);
      });
    });
  }

  // S1's other boundaries: a later doctype, and <html> without one.
  it.skipIf(!harnessReachable)("preserve (negative by construction): a doctype that is NOT the prefix is stored as served", async () => {
    await ingestServed(LATE_DOCTYPE_MARKDOWN, "/late.md", async (root, harness, url) => {
      await ingestUrl(root, harness, url);
      // Nothing beyond the prefix is inspected: this document is markdown and stays byte-identical.
      expect(await storedBody(harness, url)).toBe(LATE_DOCTYPE_MARKDOWN);
    });
  });

  it.skipIf(!harnessReachable)("widening guard: an <html>-opening body with no doctype is stored byte-identically -- never RED by construction", async () => {
    await ingestServed(NO_DOCTYPE_HTML, "/html-no-doctype.md", async (root, harness, url) => {
      await ingestUrl(root, harness, url);
      // S1's other named boundary: `<!doctype html` IS refused, `<html` alone is not. This body is
      // the same page with only the doctype line removed, and every byte of it survives.
      // WIDENING GUARD, never RED: this passes on the pre-change tree too. If it fails, the prefix
      // test grew past the doctype itself -- a boundary broke, not a case.
      expect(await storedBody(harness, url)).toBe(NO_DOCTYPE_HTML);
    });
  });
});

describe("S1/S2: the second declared markdown media type", () => {
  // The SECOND markdown media type (S1) is the same declaration, so it meets the same guard.
  it.skipIf(!harnessReachable)("RED-eligible, unlike pin (b): refuses a text/x-markdown doctype body and stores nothing", async () => {
    const reply: Reply = { headers: { "content-type": "text/x-markdown" }, body: HTML_DOCUMENT };
    await withStack(async (harness, root) => {
      await inServed(reply, "/legacy-doctype.md", async (url) => {
        const attempted = await ingestAttempt(root, harness, url);
        // The same named error, and its message names THIS media type: the guard reads the header.
        // The `as Error` cast is why a mutation RED reads as `TypeError: …reading 'name'` -- it
        // wraps `undefined` on the pre-change tree, a cast artifact rather than a broken assertion
        // -- so the GREEN run at :240 is what tells the two apart.
        expect((attempted.error as Error).name).toBe("MarkdownHtmlMismatchError");
        expect(attempted.error?.message).toBe(
          "a text/x-markdown response opens as an HTML document, which is not stored as markdown",
        );
        // THE STORE, through the same zero-row query the other reject pins use.
        expect(await sourceRows(harness, url)).toHaveLength(0);
      });
    });
  });
});

describe("S3b: a text/markdown body that opens with <div>", () => {
  it.skipIf(!harnessReachable)("widening guard: a <div>-opening markdown body is stored byte-identically -- never RED by construction", async () => {
    await ingestServed(HTML_BLOCK_MARKDOWN, "/block.md", async (root, harness, url) => {
      await ingestUrl(root, harness, url);
      // WIDENING GUARD, never RED: this line passes on both sides of the fix. It fails only if
      // someone extends the guard toward `looksLikeHtml`'s leading-"<" sniff, which would refuse
      // legitimate markdown -- a boundary broken, not a case. `expect(...).toBe` is byte identity:
      // the stored body must equal the served body, character for character.
      expect(await storedBody(harness, url)).toBe(HTML_BLOCK_MARKDOWN);
    });
  });
});

/** Scratch roots the job cases created, removed on teardown. */
const scratchRoots: string[] = [];

/** A project root for one job, remembered so teardown removes it. */
async function scratchRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "md-doctype-job-")));
  scratchRoots.push(root);
  return root;
}

afterAll(async () => {
  for (const root of scratchRoots.splice(0)) await rm(root, { recursive: true, force: true });
});

/**
 * Run one real ingest JOB for a served URL and return its settled record.
 *
 * Both S5 cases use it, so "the guard surfaces where the extraction failure surfaces" is one
 * measurement of one route rather than two assumptions: neither failure is caught anywhere
 * between `ingestWeb` and `jobs/run.ts:692`.
 *
 * The record is the production `IngestJob`, not a shape invented here: the status and the error
 * these cases read are the job's own, exactly as an operator reads them.
 *
 * @param reply - What the loopback server answers.
 * @param pathname - The path the served URL carries.
 * @returns The settled job record, which every case then reads assertions out of.
 */
async function settledJob(reply: Reply, pathname: string): Promise<IngestJob | undefined> {
  let settled: IngestJob | undefined;
  await inServed(reply, pathname, async (url) => {
    const registry = createJobRegistry();
    const created = registry.create(url, new Date());
    await runIngestJob({ root: await scratchRoot(), registry, job: created, compile: false });
    settled = registry.get(created.id);
  });
  return settled;
}

describe("S5: the refusal reaches the caller where the extraction failure does", () => {
  it("RED: the job settles FAILED with the guard's message, storing nothing", async () => {
    const settled = await settledJob({ headers: { "content-type": "text/markdown" }, body: HTML_DOCUMENT }, "/job.md");
    expect(settled?.ingest.status, JSON.stringify(settled)).toBe("failed");
    expect(settled?.ingest.error).toBe(REFUSAL);
  });

  it("preserve (negative by construction): the existing extraction failure settles the job FAILED the same way", async () => {
    // `web.ts:256`: an HTML body Readability cannot read an article out of. Same catch, same
    // record, same status -- which is what makes the guard's route the existing failure's route.
    const settled = await settledJob({ headers: { "content-type": "text/html" }, body: "" }, "/empty.html");
    expect(settled?.ingest.status, JSON.stringify(settled)).toBe("failed");
    expect(settled?.ingest.error).toMatch(/^Could not extract readable content from /);
  });
});
