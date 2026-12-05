/**
 * @file test/ingest/url-title-carriers.test.ts
 * @description A capability token in a URL path must not reach a saved document's
 * frontmatter, and this pins the carrier itself rather than the derivation alone.
 *
 * ## The defect
 *
 * `titleFromUrlPath` reads the URL's last path segment as the document's name, which is
 * right for a capability URL that carries a filename by construction. A capability URL
 * that carries a TOKEN there instead (`/s/<token>`), with no extension to strip, was
 * turned into the title verbatim with its separators spaced -- and that title is
 * persisted: `buildDocument` writes it into the frontmatter `title`, `journalIngest`
 * writes it as the journal entry's description, and `saveSource` slugs it into the
 * source's filename. So the credential landed in files, not only in an error body.
 *
 * ## Why the title value and not the whole file
 *
 * The `source` frontmatter field still carries the URL exactly as the operator gave it,
 * so a whole-file "the secret is absent" assertion would be false and would have to be
 * satisfied by changing a field this defect is not about. The leak was the TITLE being a
 * credential; the title is what this file measures.
 *
 * ## Why `fetch` is stubbed and no server is started
 *
 * The response only has to be a markdown document at the URL's own path; a stubbed
 * global `fetch` answers that without a port, a socket or a fixture host, and keeps the
 * pin to what it measures -- the title that reaches the frontmatter.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { sourceFilename } from "../../packages/wiki/src/dimensions/wiki/source-documents-store.js";
import ingestWeb from "../../packages/wiki/src/ingest/web.js";
import { buildDocument } from "../../packages/wiki/src/services/ingest/document.js";
import { parseFrontmatter } from "../../packages/wiki/src/utils/markdown.js";

/** The capability token this suite places in a URL path; never a real credential. */
const TOKEN = "probe-secret-do-not-use";

/** The word-spaced form `titleFromUrlPath` produced from {@link TOKEN} before the rule. */
const SPACED_TOKEN = TOKEN.replace(/[-_]+/g, " ");

/** A markdown document, which is what a file endpoint serves and has no `<title>` to read. */
const BODY = "# Served Document\n\nA document served as a file, with no HTML title.\n";

/** Answer every request as the same served markdown file, whatever path was asked for. */
function serveMarkdown(): void {
  vi.stubGlobal("fetch", () =>
    Promise.resolve(new Response(BODY, { status: 200, headers: { "content-type": "text/markdown" } })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a capability token in the URL path", () => {
  it("is not the frontmatter title of the document it ingested", async () => {
    serveMarkdown();
    const url = `https://docs.example.test/s/${TOKEN}`;
    const { title, content } = await ingestWeb(url);
    const document = buildDocument(title, url, {
      content,
      truncated: false,
      originalChars: content.length,
    });
    const titleLine = document.split("\n").find((line) => line.startsWith("title:"));

    // The value the frontmatter carries, read through the parser every reader uses.
    const { meta } = parseFrontmatter(document);
    expect(meta.title).toBe("Untitled");
    expect(titleLine).toMatch(/^title: Untitled$/);
    // And specifically not the spaced credential, which is what the derivation produced.
    expect(meta.title).not.toBe(SPACED_TOKEN);
    expect(meta.title).not.toContain("probe");

    // Stated, not asserted away: the raw URL still travels in `source`. This defect is
    // about the title, and a whole-file absence assertion would be false.
    expect(meta.source).toBe(url);
  });

  it("is not the filename the source is stored under", async () => {
    serveMarkdown();
    const { title } = await ingestWeb(`https://docs.example.test/s/${TOKEN}`);

    // The filename carrier was covered by construction only -- the title reaching
    // `sourceFilename` was argued, never measured. `saveSourceDocument` derives the
    // stored row's filename from the title through this one call, so the same leak
    // travelled into the document's filename.
    const filename = sourceFilename(title);
    expect(filename).toBe("untitled.md");
    expect(filename).not.toContain("probe");
    expect(filename).not.toContain("secret");
  });
});
