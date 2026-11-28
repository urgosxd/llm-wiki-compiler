/**
 * @file packages/foundation/src/docx-to-markdown.ts
 * @description The ONE `.docx`-to-markdown conversion both dimensions reuse.
 *
 * ## Why this module lives in `@repo/foundation`
 *
 * Two surfaces must turn a Word document into the same markdown a hand-written
 * `.md` source would produce: the wiki/compiler ingest path
 * (`packages/wiki/src/ingest/docx.ts`) and the KG server ingest path. They may not
 * import each other — `eslint.config.mjs` forbids `wiki -> kg` and `kg -> wiki` in
 * both directions — so a converter placed in either dimension is unreachable from
 * the other, and a second `mammoth` call site in the second dimension is a
 * duplicate converter that drifts silently the first time either is edited (spec
 * S5: one converter, no boundary crossed). `@repo/foundation` is the only place
 * both sides reach: it is the bottom layer both already declare
 * (`packages/wiki/package.json`, `packages/llmwiki-kg/ts/package.json`), neither
 * boundary pattern matches it, and this module imports no dimension type, which is
 * what keeps the bottom layer the bottom layer. The manifest publishes it as a
 * seventh subpath (`"./docx-to-markdown"`) for the same reason every other shared
 * rule here has its own subpath: a consumer names the rule, not the internals.
 *
 * ## Why `convertToHtml` plus Turndown, and not one of the shortcuts
 *
 * A `.docx` is a zip of Office Open XML parts, so there is no text to read and the
 * conversion choice decides what the extractor downstream ever sees. The three
 * candidates were measured against a fixture carrying a Heading 1, a paragraph, a
 * three-item bulleted list and a 2x2 table (the content of
 * `test/fixtures/documents/structure.docx`):
 *
 * - `mammoth.extractRawText` — the plain-text call the wiki adapter used — LOSES
 *   both the heading and the list: every paragraph arrives as bare prose, so the
 *   heading hierarchy and the list membership are gone before chunking. A document
 *   organised by headings then chunks as indistinguishable paragraphs.
 * - `mammoth.convertToMarkdown` — recovers the heading and the list, but ESCAPES
 *   punctuation that is not markdown syntax: the sentence in the fixture comes back
 *   as `Revenue grew across every region this quarter\.`, so the converter's output
 *   is not byte-identical to the equivalent hand-written `.md` and every downstream
 *   text comparison (and every quoted span the read surface shows) carries a
 *   backslash the author never typed. Its declaration is also untyped in
 *   `mammoth/lib/index.d.ts`.
 * - `mammoth.convertToHtml` plus Turndown — recovers the heading and the list AND
 *   reproduces the paragraph byte-identically, because the HTML mammoth emits
 *   carries the author's text unescaped and Turndown escapes only what markdown
 *   needs. It is also the shape this repository already uses for the other
 *   structure-preserving source, HTML (`packages/wiki/src/ingest/web.ts`), with the
 *   same `headingStyle: "atx"`.
 *
 * Hence this module: `convertToHtml` for structure, Turndown for markdown, and
 * `bulletListMarker: "-"` so a converted list reads like the hand-written markdown
 * it is meant to equal.
 *
 * ## Known limitation: a table is FLATTENED, and that is asserted as true
 *
 * A Word table becomes consecutive paragraphs whose cell texts survive in reading
 * order, with no pipe-table syntax. This is not a defect of the choice above: all
 * three candidates flatten it, so table STRUCTURE is a property of the ecosystem
 * rather than of this module. The test for it states what is true (cell texts
 * present, in order, and no `|` in the output) instead of promising table support,
 * and no table plugin is added here — one would be a second converter shape for a
 * single input form nobody has asked to preserve.
 *
 * ## Errors are propagated, not swallowed
 *
 * A `.docx` that is not an Office Open XML archive makes `mammoth.convertToHtml`
 * reject, and this module lets that rejection travel. Whether to wrap it in an
 * operator-facing message is a decision each surface owns — the wiki adapter names
 * the file and the format; a request handler formats a response — and a central
 * wrapper here would force one wording on both. Nothing is caught, and no failure
 * is turned into an empty string: "unreadable archive" and "document with no text"
 * must stay distinguishable at the call site.
 *
 * ## Why the DEFAULT imports
 *
 * Both dependencies ship CommonJS only (`module.exports = ...`) with an
 * `export =` declaration. Under this project's `esModuleInterop` the default import
 * is the supported interop shape; named imports (`import { convertToHtml } from
 * "mammoth"`) type-check in some setups but resolve to `undefined` at runtime and
 * fail only when a real document is converted. The same reasoning is documented in
 * `packages/wiki/src/ingest/docx.ts`, which is why it is not restated in code.
 */
import mammoth from "mammoth";
import TurndownService from "turndown";

/**
 * The Turndown configuration: the same ATX headings the HTML ingest path uses
 * (`packages/wiki/src/ingest/web.ts`), and `-` bullets so a converted list reads like
 * the hand-written markdown it is meant to equal.
 */
const TURNDOWN_OPTIONS = {
  headingStyle: "atx",
  bulletListMarker: "-",
} as const;

/**
 * Convert the bytes of a `.docx` document into markdown.
 *
 * The bytes are read as an Office Open XML archive, never as text: a `.docx` is a
 * zip container, so any attempt to decode it as UTF-8 yields binary noise rather
 * than a document.
 *
 * @param bytes - The raw bytes of a `.docx` file, exactly as stored.
 * @returns Markdown whose headings and lists still say what the document said, and
 *   whose prose is byte-identical to the author's text. A table is flattened to
 *   paragraphs of cell text — see the file header.
 * @throws When the bytes are not a readable Office Open XML archive, with mammoth's
 *   own rejection so the caller can format it for its own surface.
 */
export async function convertDocxToMarkdown(bytes: Uint8Array): Promise<string> {
  const { value: html } = await mammoth.convertToHtml({ buffer: Buffer.from(bytes) });
  const turndown = new TurndownService(TURNDOWN_OPTIONS);

  return turndown.turndown(html).trim();
}
