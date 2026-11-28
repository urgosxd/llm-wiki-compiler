/**
 * @file src/ingest/docx.ts
 * @description Word (`.docx`) ingestion module: a thin adapter over the one shared
 * `.docx`-to-markdown converter.
 *
 * A `.docx` is a zip container of Office Open XML parts, so it cannot be read as
 * UTF-8 text the way `src/ingest/file.ts` reads a `.md`, and there is no cheap
 * content signal to sniff: the extension is the only reliable format evidence. That
 * is why `.docx` gets its own `SourceType` member and its own adapter (S5 — one
 * format-dispatch seam, never a per-format branch inside the pipeline).
 *
 * ## The format knowledge does NOT live here
 *
 * Everything that decides what a Word document becomes — which `mammoth` call, the
 * HTML/`Turndown` pipeline, the ATX heading style, the `-` bullet marker, the GFM
 * pipe-table rule and the merged-cell degradation that declines it, and the reasoning
 * behind each choice — belongs to
 * `packages/foundation/src/docx-to-markdown.ts`, published as
 * `@repo/foundation/docx-to-markdown`. That module is the ONE converter: the KG
 * server ingest path reads `.docx` bytes too, the two dimensions may not import each
 * other, and a second `mammoth` call site is a duplicate converter that drifts the
 * first time either side is edited. The interop rationale for the CommonJS default
 * imports lives there as well, next to the imports it describes.
 *
 * ## What this adapter still owns
 *
 * - **Path to bytes.** It reads the file (`readFile`) and hands raw bytes to the
 *   converter; the converter never touches the filesystem, so the same function
 *   serves a request body and a local path.
 * - **The title**, through the shared `titleFromFilename`, so a `.docx` is named
 *   like a `.md`.
 * - **The failure wording** (`describeDocxFailure`). The converter deliberately
 *   propagates mammoth's rejection instead of centralising a message, so each
 *   surface formats it for its own reader; here the reader is an operator running a
 *   local ingest and the message must name the file and say the file is not a valid
 *   `.docx` archive — mammoth's own text names neither.
 * - **The emptiness policy, by NOT owning it.** A document that parses and holds no
 *   text returns its empty content and the shared `enforceMinContent` guard rejects
 *   it (S7, and the manager ruling in L6). Teaching this adapter to throw would give
 *   every format its own copy of a rule that must stay identical across web, file,
 *   image, transcript, PDF and DOCX.
 *
 * `content` is MARKDOWN, not plain text — the intended behaviour change: the body is
 * what the extractor downstream reads, so a heading or a list flattened into prose is
 * structure lost before chunking.
 *
 * Reading only: this adapter performs no write, so ingest atomicity (S6) is untouched
 * by anything in this file.
 */

import { readFile } from "fs/promises";
import { convertDocxToMarkdown } from "@repo/foundation/docx-to-markdown";
import { titleFromFilename, type IngestedSource } from "./shared.js";

/**
 * Build the actionable message for an unparseable `.docx`.
 *
 * The underlying archive error ("Can't find end of central directory and zipfile
 * comment was not found") names neither the document nor the format. An operator
 * needs both: which file, and that the file is not really a `.docx`.
 *
 * @param filePath - Path that was passed to the adapter.
 * @param error - Whatever the shared converter rejected with.
 * @returns A one-line message naming the file, the format and the cause.
 */
function describeDocxFailure(filePath: string, error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  return `Failed to parse DOCX "${filePath}". The file is not a valid .docx (Office Open XML) archive: ${reason}`;
}

/**
 * Ingest a local `.docx` file and return its markdown with a document title.
 *
 * @param filePath - Absolute or relative path to a `.docx` file.
 * @returns The title derived from the filename and the converted markdown.
 * @throws When the file cannot be read or is not a valid `.docx` archive.
 */
export default async function ingestDocx(filePath: string): Promise<IngestedSource> {
  const bytes = await readFile(filePath);
  const title = titleFromFilename(filePath);

  let content: string;
  try {
    content = await convertDocxToMarkdown(bytes);
  } catch (error) {
    throw new Error(describeDocxFailure(filePath, error));
  }

  // No empty-content check here on purpose — see the header: the shared guard owns it.
  return { title, content };
}
