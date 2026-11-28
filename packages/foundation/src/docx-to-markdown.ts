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
 * ## A Word table becomes a GFM pipe table, and a merged cell degrades honestly
 *
 * `convertToHtml` emits a real `<table>` for a Word table — frequently
 * `<table><tr><td>…` with no `<thead>`, `<tbody>` or `<th>` at all, because Word does
 * not mark a header row — and Turndown has no `table` rule, so its default rules walk
 * the cells as block elements and produce one paragraph per cell. A hand-written
 * `table` rule replaces that with the pipe syntax every markdown consumer reads.
 *
 * Why hand-written and not `turndown-plugin-gfm`: the plugin is a second dependency
 * for a single node type this module already visits, and it would not answer the
 * harder half — it has no handling for `colspan`/`rowspan` either.
 *
 * The rule decides deterministically where GFM says nothing:
 *
 * - **Header row.** The `<th>` cells are the header when the table has any. When it
 *   has none — the common case for a DOCX — the FIRST `<tr>` is promoted to the header.
 *   It is rendered once, as the header: promotion keeps every row visible without
 *   repeating one, so the rendered row count never depends on semantic markup.
 * - **Ragged rows.** Every row is padded with empty cells up to the widest row's cell
 *   count. Nothing is truncated, so that padding is the only invented content.
 * - **Merged cells.** `colspan`/`rowspan` have no GFM representation. Rather than
 *   duplicate a merged cell into phantom columns or drop the cells it covers, a table
 *   carrying any span above 1 fails this rule's filter, so Turndown's default rules
 *   render it exactly as before: every cell's text, one paragraph per cell — nothing
 *   invented, nothing lost beyond the structure GFM cannot carry.
 *
 * Each cell's inner HTML is processed through Turndown, so inline marks survive, and
 * then every `|` is escaped, inner newlines collapse to one space and the result is
 * trimmed — a raw `|` would otherwise open a column the author never wrote.
 *
 * ## A document with no table is byte-identical
 *
 * This change adds one rule and touches no option, no existing rule and no other code
 * path. The filter matches a node only when `nodeName` is `TABLE`, and Turndown
 * consults rules per node it visits, so a document containing no `<table>` never
 * reaches this code — every format this converter already handled keeps its bytes.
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
 * The slice of a parsed element this rule reads.
 *
 * A rule's node is a DOM element in `@types/turndown`, and this package does not
 * compile against the DOM library (the converter runs in Node), so the rule takes
 * `unknown` and narrows to exactly what it uses here.
 */
interface TurndownElement {
  nodeName: string;
  innerHTML: string;
  children: ArrayLike<TurndownElement>;
  getAttribute(name: string): string | null;
}

/** The section elements a table's rows may be wrapped in. mammoth emits none of them. */
const TABLE_SECTIONS = new Set(["THEAD", "TBODY", "TFOOT"]);

/** Every row of THIS table, in document order, wrapped in a section element or not. */
function tableRows(table: TurndownElement): TurndownElement[] {
  const rows: TurndownElement[] = [];
  for (const child of Array.from(table.children)) {
    const candidates = TABLE_SECTIONS.has(child.nodeName) ? Array.from(child.children) : [child];
    for (const row of candidates) {
      if (row.nodeName === "TR") rows.push(row);
    }
  }
  return rows;
}

/** Whether any cell spans more than one column or row, which GFM cannot express. */
function hasMergedCell(rows: TurndownElement[]): boolean {
  return rows.some((row) =>
    Array.from(row.children).some((cell) =>
      ["colspan", "rowspan"].some((span) => Number(cell.getAttribute(span) ?? "1") > 1),
    ),
  );
}

/** One cell as a GFM cell: inline marks kept, `|` escaped, newlines collapsed, trimmed. */
function cellMarkdown(cell: TurndownElement, turndown: TurndownService): string {
  return turndown
    .turndown(cell.innerHTML)
    .replaceAll("|", "\\|")
    .replace(/\s*\n\s*/g, " ")
    .trim();
}

/** The table as a GFM pipe table: header row, separator row, then the body rows. */
function renderTable(node: unknown, turndown: TurndownService): string {
  const rows = tableRows(node as TurndownElement).map((row) => Array.from(row.children));
  if (rows.length === 0) return "";
  const width = rows.reduce((widest, row) => Math.max(widest, row.length), 0);
  const declared = rows.findIndex((row) => row.some((cell) => cell.nodeName === "TH"));
  const headerAt = declared === -1 ? 0 : declared;
  // `headerAt` is always in range — 0 when no `<th>` was found, otherwise a real
  // index — but `noUncheckedIndexedAccess` (the KG tsconfig this module is
  // type-checked under) types the lookup as absent, so the fallback keeps the row
  // list total without an assertion the compiler cannot verify.
  const header = rows[headerAt] ?? [];
  const body = rows.filter((_row, index) => index !== headerAt);
  const line = (cells: TurndownElement[]): string => {
    const texts = cells.map((cell) => cellMarkdown(cell, turndown));
    while (texts.length < width) texts.push("");
    return `| ${texts.join(" | ")} |`;
  };
  const separator = `| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
  return `\n\n${[line(header), separator, ...body.map(line)].join("\n")}\n\n`;
}

/**
 * The `table` rule: render a GFM pipe table, or decline so the default rules keep it.
 *
 * The filter declines a table carrying a merged cell, which is how S2's honesty
 * requirement is implemented without a second code path: Turndown falls back to the
 * same default rules that produced the paragraph form before this rule existed, so a
 * merged table's output is the old output byte for byte.
 */
function createPipeTableRule(turndown: TurndownService) {
  return {
    filter: (node: unknown) => {
      const element = node as TurndownElement;
      return element.nodeName === "TABLE" && !hasMergedCell(tableRows(element));
    },
    replacement: (_content: string, node: unknown) => renderTable(node, turndown),
  };
}

/**
 * Convert the bytes of a `.docx` document into markdown.
 *
 * The bytes are read as an Office Open XML archive, never as text: a `.docx` is a
 * zip container, so any attempt to decode it as UTF-8 yields binary noise rather
 * than a document.
 *
 * @param bytes - The raw bytes of a `.docx` file, exactly as stored.
 * @returns Markdown whose headings and lists still say what the document said, whose
 *   prose is byte-identical to the author's text, and whose tables are GFM pipe tables
 *   — except a table with merged cells, which keeps the paragraph form (see the file
 *   header).
 * @throws When the bytes are not a readable Office Open XML archive, with mammoth's
 *   own rejection so the caller can format it for its own surface.
 */
export async function convertDocxToMarkdown(bytes: Uint8Array): Promise<string> {
  const { value: html } = await mammoth.convertToHtml({ buffer: Buffer.from(bytes) });
  const turndown = new TurndownService(TURNDOWN_OPTIONS);
  turndown.addRule("table", createPipeTableRule(turndown));

  return turndown.turndown(html).trim();
}
