/**
 * @file packages/llmwiki-kg/ts/src/core/section-chunking.ts
 * @description Section-aware chunking: ATX heading stack, per-section splitting
 * and the bounded header every chunk carries.
 *
 * The pure LlamaIndex-parity splitter stays in `chunking.ts`. This module sits
 * beside it, works on the section structure of markdown and calls `splitText`
 * with its default 1024/200 sentence strategy inside each section body, then
 * prepends the header BEFORE the chunk is trimmed, hashed or embedded.
 */

import { DEFAULT_CHUNK_OVERLAP, DEFAULT_CHUNK_SIZE, splitText } from "./chunking.js";
import type { TokenCounter } from "./chunking.js";
import { countTokens } from "./tokenizer.js";

/**
 * Header template prepended to every chunk, with its exact bytes pinned by test.
 *
 * `{body}` receives the section chunk produced by {@link splitText}; the other
 * placeholders come from the composed context, the document title and the
 * section heading path.
 */
export const CHUNK_HEADER_TEMPLATE =
  "document: {document}\nsection: {section}\ncontext: {context}\n\n{body}";

/** Token ceiling for the bounded `context:` preamble. */
export const CHUNK_CONTEXT_MAX_TOKENS = 300;

/** What every chunk needs beyond its text and section path. */
export interface ChunkContext {
  /** Document title placed on the `document:` header line. */
  readonly title: string;
}

/** Separator between heading stack entries in a section path. */
const SECTION_PATH_SEPARATOR = " > ";

/** Every placeholder in {@link CHUNK_HEADER_TEMPLATE}, matched in one pass. */
const HEADER_PLACEHOLDER = /\{(document|section|context|body)\}/g;

/** Section path used when no heading applies. */
const NO_SECTION_PATH = "—";

/** ATX heading marker used when removing heading lines from the prose excerpt. */
const HEADING_PREFIX = /^#{1,6}\s/;

/** One ATX heading line: one to six hashes, a whitespace character, then text. */
const HEADING_LINE = /^(#{1,6})\s(.*)$/;

/** A leading YAML frontmatter block at the very start of the text. */
const FRONTMATTER_BLOCK = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** A single-line `description:` scalar inside a frontmatter block. */
const DESCRIPTION_LINE = /^description:[ \t]*(.*?)[ \t]*$/m;

/** One entry of the heading stack. */
interface HeadingEntry {
  readonly level: number;
  readonly text: string;
}

/** One section: its heading path and its body lines, heading line included. */
interface Section {
  readonly path: string;
  readonly lines: readonly string[];
}

/** Parses one line as an ATX heading, tolerating a CRLF line ending. */
function headingOf(line: string): HeadingEntry | undefined {
  const content = line.endsWith("\r") ? line.slice(0, -1) : line;
  const match = HEADING_LINE.exec(content);
  if (match === null) {
    return undefined;
  }
  return {
    level: (match[1] ?? "").length,
    text: content.replace(/^#{1,6}/, "").trim(),
  };
}

/**
 * Splits `text` into sections, keeping a heading stack.
 *
 * A heading pops every stack entry of level >= its own, pushes itself, and starts
 * a new section whose body begins with the heading line. Content before the first
 * heading is a section whose path is the em dash.
 */
function sectionsOf(text: string): Section[] {
  const sections: Section[] = [];
  const stack: HeadingEntry[] = [];
  let lines: string[] = [];
  let path = NO_SECTION_PATH;
  const flush = (): void => {
    if (lines.some((line) => line.trim() !== "")) {
      sections.push({ path, lines: [...lines] });
    }
    lines = [];
  };
  for (const line of text.split("\n")) {
    const heading = headingOf(line);
    if (heading === undefined) {
      lines.push(line);
      continue;
    }
    flush();
    while (stack.length > 0 && (stack[stack.length - 1]?.level ?? 0) >= heading.level) {
      stack.pop();
    }
    stack.push(heading);
    path = stack.map((entry) => entry.text).join(SECTION_PATH_SEPARATOR);
    lines.push(line);
  }
  flush();
  return sections;
}

/** Removes matching surrounding quotes from a frontmatter scalar. */
function unwrapQuotes(value: string): string {
  if (value.length < 2) {
    return value;
  }
  const first = value[0];
  const last = value[value.length - 1];
  if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
    return value.slice(1, -1);
  }
  return value;
}

/** The non-empty `description:` scalar of a leading frontmatter block, if any. */
function frontmatterDescriptionOf(text: string): string | undefined {
  const block = FRONTMATTER_BLOCK.exec(text);
  if (block === null) {
    return undefined;
  }
  const match = DESCRIPTION_LINE.exec(block[1] ?? "");
  if (match === null) {
    return undefined;
  }
  const scalar = unwrapQuotes((match[1] ?? "").trim()).replace(/\s+/g, " ").trim();
  return scalar === "" ? undefined : scalar;
}

/** Leading prose with the frontmatter block and heading lines removed, spaces normalized. */
function proseExcerptOf(text: string): string {
  const withoutFrontmatter = text.replace(FRONTMATTER_BLOCK, "");
  const proseLines = withoutFrontmatter
    .split(/\r?\n/)
    .filter((line) => !HEADING_PREFIX.test(line));
  return proseLines.join("\n").replace(/\s+/g, " ").trim();
}

/** Longest code-point prefix of `text` within the preamble token ceiling. */
function prefixWithinBudget(text: string, counter: TokenCounter): string {
  const characters = Array.from(text);
  let low = 0;
  let high = characters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (counter(characters.slice(0, middle).join("")) <= CHUNK_CONTEXT_MAX_TOKENS) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  let result = characters.slice(0, low).join("");
  while (result !== "" && counter(result) > CHUNK_CONTEXT_MAX_TOKENS) {
    result = Array.from(result).slice(0, -1).join("");
  }
  return result.trim();
}

/** Bounds `text` to the preamble token ceiling, preferring whole-space boundaries. */
function boundTokens(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (countTokens(normalized) <= CHUNK_CONTEXT_MAX_TOKENS) {
    return normalized;
  }
  const words = normalized.split(" ");
  let end = 0;
  while (end < words.length) {
    const candidate = words.slice(0, end + 1).join(" ");
    if (countTokens(candidate) > CHUNK_CONTEXT_MAX_TOKENS) {
      break;
    }
    end += 1;
  }
  return end > 0 ? words.slice(0, end).join(" ") : prefixWithinBudget(normalized, countTokens);
}

/** Deterministic bounded preamble: frontmatter description, leading prose, or title. */
function preambleFor(title: string, text: string): string {
  const description = frontmatterDescriptionOf(text);
  if (description !== undefined) {
    return boundTokens(description);
  }
  const excerpt = proseExcerptOf(text);
  const bounded = boundTokens(excerpt === "" ? title : excerpt);
  return bounded === "" ? boundTokens(title) : bounded;
}

/** Renders the header template around one section chunk body in one substitution pass. */
function renderChunk(title: string, section: string, context: string, body: string): string {
  const values: Readonly<Record<string, string>> = { document: title, section, context, body };
  return CHUNK_HEADER_TEMPLATE
    .replace(HEADER_PLACEHOLDER, (_match: string, key: string) => values[key] ?? "")
    .trim();
}

/**
 * Splits a markdown document by ATX headings and composes each chunk's header.
 *
 * Sections are split with the existing 1024/200 sentence-strategy chunker; the
 * header is prepended before trimming and returned content is what gets hashed
 * and embedded. Blank input yields no chunks.
 *
 * @param text - The document text to chunk.
 * @param context - The required chunk context carrying the document title.
 * @param counter - Injectable token counter for the section splitter.
 * @returns The composed chunk contents, in document order.
 */
export function composeSectionChunks(
  text: string,
  context: ChunkContext,
  counter: TokenCounter = countTokens,
): string[] {
  if (text.trim() === "") {
    return [];
  }
  const preamble = preambleFor(context.title, text);
  const chunks: string[] = [];
  for (const section of sectionsOf(text)) {
    const body = section.lines.join("\n");
    if (body.trim() === "") {
      continue;
    }
    for (const piece of splitText(body, DEFAULT_CHUNK_SIZE, DEFAULT_CHUNK_OVERLAP, counter)) {
      if (piece.trim() === "") {
        continue;
      }
      chunks.push(renderChunk(context.title, section.path, preamble, piece));
    }
  }
  return chunks;
}
