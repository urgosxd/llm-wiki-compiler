/**
 * Fenced-block capture on SOURCE markdown (phase 1): extraction plus a pure write planner.
 *
 * Capture reads the source body string and nothing else. It does not read a chunker's
 * output, a page body or a database, because the bytes it must preserve do not survive
 * those paths: `splitIntoChunks` (`./retrieval.ts`) collapses interior blank lines,
 * replaces newlines with spaces and hard-cuts mid-fence, so an artifact produced from its
 * output could never be byte-identical. The seam is documented in `docs/fenced-blocks.md`.
 *
 * The module is deliberately I/O-free. {@link extractFencedBlocks} takes a string and
 * returns plain data; {@link planBlockWrites} takes the extracted blocks plus the live
 * rows a store already holds and returns the writes and the removals, so a SQL layer maps
 * the plan onto rows without this module knowing that SQL exists.
 *
 * This module also owns the tree's ONE fence stripper, {@link stripFencedBlocks}, moved
 * here from `linter/missing-link.ts` where it served the missing-link linter alone. It lives
 * in `utils/` because the dependency direction is `linter/ -> utils/` and never the reverse.
 * Its behaviour is unchanged by the move: a page chunker that needs fence-free text imports
 * this function rather than growing a second stripper that drifts by one rule.
 *
 * Hashing note: the full sha256 hex digest is computed with `node:crypto` directly. The
 * repository's existing helper, `hashChunkText` (`./retrieval.ts`), truncates its digest
 * to 16 hex characters because it only needs change detection within one chunk table;
 * a content hash that is part of a durable key must not be truncated, so it is not reused.
 */
import { createHash } from "node:crypto";

import { classifyFenceInfo } from "./fenced-block-classification.js";

/** One captured fenced block, exactly as it appears in the source body. */
export interface ExtractedBlock {
  /** Exact source slice: first fence character of the opening line through the last one of the closing line. */
  block: string;
  /** Lowercase sha256 hex over {@link ExtractedBlock.block}, untruncated. */
  contentHash: string;
  /** UTF-16 code-unit index of the opening fence's first character within the body. */
  position: number;
  /** What the block is: `diagram` for a `mermaid` fence, `code` for every other fence. */
  kind: "code" | "diagram";
  /** The fence's tag EXACTLY as written, or null when the opening line carried none. */
  lang: string | null;
}

/** A block row that is currently live for one source. */
export interface LiveBlockRow {
  contentHash: string;
  occurrence: number;
  position: number;
}

/** One planned write: a live occurrence reused, or a fresh occurrence at max+1. */
export interface PlannedBlockWrite extends ExtractedBlock {
  occurrence: number;
  /** True when the write lands on an existing live row, false when it needs a new row. */
  reused: boolean;
}

/** The writes to apply and the live rows to remove for one source. */
export interface BlockWritePlan {
  writes: PlannedBlockWrite[];
  removals: LiveBlockRow[];
}

/** Everything the planner needs: the captured blocks and the rows the store holds. */
export interface BlockWritePlanInput {
  blocks: readonly ExtractedBlock[];
  liveRows: readonly LiveBlockRow[];
  /**
   * Highest occurrence ever assigned per content hash, INCLUDING rows already removed.
   * Omit it only if the store never forgets an occurrence; otherwise a removed hole would
   * be handed out again, which the design forbids (a hole is never refilled).
   */
  highestAssigned?: Readonly<Record<string, number>>;
}

/** Minimum length of an opening fence run. */
export const FENCE_MIN_RUN = 3;

/** Maximum leading spaces before an opening or closing fence. */
export const MAX_FENCE_INDENT = 3;

/** Length of a full sha256 hex digest. */
export const SHA256_HEX_LENGTH = 64;

/** The two characters that may open a fence. Nothing else can, at any run length. */
const FENCE_CHARS: readonly string[] = ["`", "~"];

/** A closing fence may be followed only by whitespace. */
const CLOSING_TRAILER = /^\s*$/;

/**
 * A line that starts an HTML block, and therefore a region where a fence is not code.
 * This is CommonMark's block-level opening shape reduced to one discriminator: an opening
 * angle bracket followed by a tag name, a closing slash, a comment, a declaration or a
 * processing instruction. See {@link skipHtmlBlock} for the terminating approximation.
 */
const HTML_BLOCK_OPEN = /^ {0,3}<[A-Za-z!/?]/;

/** One line of the body, with the offset of its first character. */
interface SourceLine {
  /** UTF-16 code-unit index of the line's first character within the body. */
  start: number;
  /** The line's text without its terminating newline. */
  text: string;
}

/** A parsed opening fence: which character, how long the run, and where it starts. */
interface OpeningFence {
  char: string;
  length: number;
  /** Offset of the fence's first character within its line. */
  column: number;
}

/** A parsed closing fence: where its run starts and how long it is. */
interface ClosingFence {
  column: number;
  length: number;
}

/**
 * Capture every fenced block in a source body.
 *
 * @param body - Source markdown body (frontmatter already stripped).
 * @returns The captured blocks in source order; empty when the body has none.
 */
export function extractFencedBlocks(body: string): ExtractedBlock[] {
  const lines = splitSourceLines(body);
  const blocks: ExtractedBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index]!;
    const opening = parseOpeningFence(line.text);
    if (opening === null) {
      index = HTML_BLOCK_OPEN.test(line.text) ? skipHtmlBlock(lines, index) : index + 1;
      continue;
    }
    const closing = findClosingFence(lines, index + 1, opening);
    if (closing === null) {
      // An unclosed fence is not a block in phase 1. Scanning resumes on the next line so
      // one unterminated fence cannot swallow every block that follows it.
      index += 1;
      continue;
    }
    blocks.push(buildExtractedBlock(body, line, opening, lines[closing.lineIndex]!, closing.fence));
    index = closing.lineIndex + 1;
  }

  return blocks;
}

/**
 * Plan the writes and removals for one source. Pure: same input, same plan.
 *
 * Reuse rule, applied in this order and stopping at the first step that applies, over the
 * unclaimed rows that carry the block's content hash:
 *
 * 1. the row at the block's OWN position, which is what makes an unchanged document reuse
 *    every key it already had;
 * 2. the NEAREST row to the block's right, and only when the blocks still to be planned
 *    after this one can still be given rows after that row (see {@link findReusableRow}).
 *    Deleting bytes moves every fence below the deletion UP the document, so a fence's
 *    offset SHRINKS: the block that survived a deletion now sits at a SMALLER offset than
 *    the row it already owns, which is exactly why that row is to the block's RIGHT, and
 *    the smallest such offset is the smallest shift that explains the block's new
 *    position. An insertion moves fences DOWN, so a row to the RIGHT never belongs to a
 *    block that merely had bytes added above it. This is the step that keeps occurrence 3
 *    at 3 when occurrence 2 of three identical blocks goes away: the survivor's new offset
 *    equals no row's old offset, and without this step the occurrence fallback would
 *    renumber it and delete the wrong row;
 * 3. else the lowest unclaimed occurrence for that hash, which is what keeps a key when the
 *    block merely moved DOWN because something was inserted above it: there every row of
 *    that hash sits to the block's LEFT, step 2 abstains, and the low occurrence still
 *    names that block.
 *
 * Nothing is ever renumbered: a row no block claims is removed, and its occurrence is never
 * handed out again.
 *
 * @param input - Captured blocks plus the live rows the store holds for that source.
 * @returns The writes to apply and the live rows no captured block claims.
 */
export function planBlockWrites(input: BlockWritePlanInput): BlockWritePlan {
  const claimed = new Set<string>();
  const assignedThisPass = new Map<string, number>();
  const writes: PlannedBlockWrite[] = [];
  const remainingByHash = new Map<string, number>();
  for (const block of input.blocks) {
    remainingByHash.set(block.contentHash, (remainingByHash.get(block.contentHash) ?? 0) + 1);
  }

  for (const block of input.blocks) {
    const blocksAfter = (remainingByHash.get(block.contentHash) ?? 0) - 1;
    remainingByHash.set(block.contentHash, blocksAfter);
    const reusable = findReusableRow(input.liveRows, claimed, block, blocksAfter);
    if (reusable !== null) {
      claimed.add(rowKey(reusable));
      writes.push({ ...block, occurrence: reusable.occurrence, reused: true });
      continue;
    }
    writes.push({
      ...block,
      occurrence: nextOccurrence(block.contentHash, input, assignedThisPass),
      reused: false,
    });
  }

  const removals = input.liveRows.filter((row) => !claimed.has(rowKey(row)));
  return { writes, removals };
}

/** Split the body into lines, keeping each line's offset so a slice stays byte-exact. */
function splitSourceLines(body: string): SourceLine[] {
  const lines: SourceLine[] = [];
  let start = 0;
  for (;;) {
    const newline = body.indexOf("\n", start);
    if (newline === -1) {
      lines.push({ start, text: body.slice(start) });
      return lines;
    }
    lines.push({ start, text: body.slice(start, newline) });
    start = newline + 1;
  }
}

/** Parse a line as an opening fence, or null when it is anything else. */
function parseOpeningFence(line: string): OpeningFence | null {
  const column = countLeadingSpaces(line);
  if (column > MAX_FENCE_INDENT) return null;
  const char = line[column];
  if (char === undefined || !FENCE_CHARS.includes(char)) return null;
  const length = countRun(line, column, char);
  if (length < FENCE_MIN_RUN) return null;
  // Any remaining text is the info string. It never affects RECOGNITION -- the fence is a
  // fence whatever it says -- and it is the only input to the block's classification.
  return { char, length, column };
}

/** Parse a line as a closing fence for `opening`, or null when it does not close it. */
function parseClosingFence(line: string, opening: OpeningFence): ClosingFence | null {
  const column = countLeadingSpaces(line);
  if (column > MAX_FENCE_INDENT) return null;
  if (line[column] !== opening.char) return null;
  const length = countRun(line, column, opening.char);
  if (length < opening.length) return null;
  return CLOSING_TRAILER.test(line.slice(column + length)) ? { column, length } : null;
}

/** Find the first line at or after `from` that closes `opening`. */
function findClosingFence(
  lines: readonly SourceLine[],
  from: number,
  opening: OpeningFence,
): { lineIndex: number; fence: ClosingFence } | null {
  for (let lineIndex = from; lineIndex < lines.length; lineIndex += 1) {
    const fence = parseClosingFence(lines[lineIndex]!.text, opening);
    if (fence !== null) return { lineIndex, fence };
  }
  return null;
}

/**
 * Skip an HTML block, returning the index of the line that ends it.
 *
 * The terminator used here is a blank line, which is CommonMark's own end for the
 * block-level container types and a safe over-approximation for the tag-delimited ones. A
 * construct whose own terminator comes before a blank line is therefore skipped further;
 * that can only ever SUPPRESS a capture that CommonMark also would not treat as code.
 */
function skipHtmlBlock(lines: readonly SourceLine[], startIndex: number): number {
  let index = startIndex + 1;
  while (index < lines.length && lines[index]!.text.trim() !== "") index += 1;
  return index;
}

/** Build the captured block from the two fence lines, slicing the body byte-exactly. */
function buildExtractedBlock(
  body: string,
  openingLine: SourceLine,
  opening: OpeningFence,
  closingLine: SourceLine,
  closing: ClosingFence,
): ExtractedBlock {
  const start = openingLine.start + opening.column;
  const end = closingLine.start + closing.column + closing.length;
  const block = body.slice(start, end);
  // Only `block`, `contentHash` and `position` come from the fence BYTES; `kind` and `lang`
  // come from the opening line's info string and alter neither of them.
  const classification = classifyFenceInfo(openingLine.text.slice(opening.column + opening.length));
  return { block, contentHash: hashBlockBytes(block), position: start, ...classification };
}

/**
 * Hash the block's own bytes with sha256, untruncated.
 *
 * @param block - The exact captured slice.
 * @returns Lowercase hex digest, {@link SHA256_HEX_LENGTH} characters long.
 */
export function hashBlockBytes(block: string): string {
  return createHash("sha256").update(block, "utf8").digest("hex");
}

/** Count the leading spaces of a line. */
function countLeadingSpaces(line: string): number {
  let count = 0;
  while (count < line.length && line[count] === " ") count += 1;
  return count;
}

/** Count the run of `char` starting at `start`. */
function countRun(line: string, start: number, char: string): number {
  let end = start;
  while (end < line.length && line[end] === char) end += 1;
  return end - start;
}

/** A live row's identity inside one source: the hash/occurrence pair is unique there. */
function rowKey(row: LiveBlockRow): string {
  return `${row.contentHash}:${row.occurrence}`;
}

/**
 * Find the live row an extracted block may claim.
 *
 * Preference order, stopping at the first step that applies, over the unclaimed rows with
 * the block's content hash:
 *
 * 1. the row at the block's OWN position -- an unchanged document reuses every key it had;
 * 2. the row nearest to the block's RIGHT, meaning the smallest stored offset that is
 *    greater than the block's position. Deleting bytes moves every fence below the
 *    deletion UP the document, so a fence's offset SHRINKS: a block that survived a
 *    deletion sits at a SMALLER offset than the row it already owns, which is exactly why
 *    that row is to the block's right, and the nearest one is the smallest shift that
 *    explains the block's new position. A row to its left would have had to move DOWN,
 *    which only an insertion above the block does, so it is not a candidate here -- the
 *    exact match in step 1 already covers an offset that did not change at all. This step
 *    is also ORDER-PRESERVING gated: it applies only when at least `blocksAfter` of the
 *    unclaimed same-hash rows, in occurrence order, still stand after the candidate, so
 *    the blocks still to be planned can still find rows of their own. Without the gate a
 *    paragraph inserted above two identical blocks would hand the FIRST block the SECOND
 *    block's row and swap both identities;
 * 3. else the lowest unclaimed occurrence for that hash, which is what keeps a key when the
 *    block moved DOWN because something was inserted above it: the row then sits to the
 *    block's left, step 2 abstains, and the lowest occurrence is the one that block owns.
 *
 * Rows this function does not return are removed by the planner; no occurrence is
 * renumbered here.
 *
 * @param rows - Every live row the store holds for this source.
 * @param claimed - Rows already claimed by an earlier block, keyed by {@link rowKey}.
 * @param block - The extracted block looking for a row.
 * @param blocksAfter - Extracted blocks with this block's content hash still to be planned.
 * @returns The row to reuse, or null when the block needs a fresh occurrence.
 */
function findReusableRow(
  rows: readonly LiveBlockRow[],
  claimed: ReadonlySet<string>,
  block: ExtractedBlock,
  blocksAfter: number,
): LiveBlockRow | null {
  const open = rows
    .filter((row) => row.contentHash === block.contentHash && !claimed.has(rowKey(row)))
    .sort((left, right) => left.occurrence - right.occurrence);

  const exact = open.find((row) => row.position === block.position);
  if (exact !== undefined) return exact;

  let nearestRight: LiveBlockRow | null = null;
  for (const row of open) {
    if (row.position > block.position && (nearestRight === null || row.position < nearestRight.position)) {
      nearestRight = row;
    }
  }
  // Order-preserving gate: claiming this row must leave a row after it, in occurrence order,
  // for every same-hash block the planner has not reached yet.
  if (nearestRight !== null && blocksAfter <= open.length - 1 - open.indexOf(nearestRight)) {
    return nearestRight;
  }
  return open[0] ?? null;
}

/**
 * A line that could open or close a code fence: up to three spaces, then three or more.
 */
const FENCE_MARKER = /^ {0,3}(`{3,}|~{3,})(.*)$/u;

/** A code fence that is currently open, and what will close it. */
interface OpenFence {
  /** The fence character: a backtick or a tilde. */
  readonly char: string;
  /** How many of that character opened it; a shorter run inside cannot close it. */
  readonly length: number;
}

/**
 * Whether a marker line closes the fence that is open.
 *
 * The character must match — a tilde fence is not closed by backticks — and the run must be
 * at least as long as the one that opened it, so a nested longer fence stays content. The
 * tail must be blank: a closing fence carries no info string, and reading `` ```ts `` inside
 * a fence as its end would reopen the prose early and resume matching inside the code.
 *
 * @param marker - The marker line's capture: run first, tail second.
 * @param open - The fence currently open.
 * @returns True when this line ends the open fence.
 */
function closesFence(marker: RegExpExecArray, open: OpenFence): boolean {
  return marker[1][0] === open.char && marker[1].length >= open.length &&
    marker[2].trim() === "";
}

/**
 * What an opening fence that nothing closes means to {@link stripFencedBlocks}.
 *
 * BOTH READINGS ARE DEFENSIBLE, THEY DISAGREE, AND NEITHER IS A DEFAULT IN DISGUISE: every
 * caller states which one it wants, and the default only preserves the behaviour this
 * function already had before a second caller existed.
 *
 * - `drop-remainder` — the reading markdown gives: a block nobody closed runs to the end of
 *   the text. Inventing a close nobody wrote would resume reading inside a block that never
 *   ended, which is what the missing-link linter must not do: a name in code is not a mention.
 *   THE DEFAULT, byte for byte, so no existing caller changes by omission.
 * - `keep-as-text` — the reading `extractFencedBlocks` already applies to the same bytes: an
 *   unclosed fence is NOT a block, so nothing is dropped. The page chunker takes this one,
 *   because page bodies are model output, where a malformed fence is expected, and because
 *   dropping the remainder would silently truncate the text a model receives.
 */
export type UnterminatedFencePolicy = "drop-remainder" | "keep-as-text";

/**
 * The body with every fenced code block removed.
 *
 * Pure, line-oriented and deliberately small: a fence becomes invisible NOT because it is
 * reformatted but because it is never copied into the result, so nothing downstream can read
 * a name out of it. What an unterminated fence means is the caller's decision, stated by
 * {@link UnterminatedFencePolicy}: by default it runs to the end of the text, which is what
 * the markdown it imitates does — inventing a close nobody wrote would resume matching inside
 * a block that never ended — while `keep-as-text` restores the whole unclosed tail instead.
 *
 * @param body - Markdown with the frontmatter block already removed.
 * @param unterminated - What an opening fence nothing closes means; defaults to
 *   `drop-remainder`, this function's original behaviour.
 * @returns The same markdown minus its fenced blocks.
 */
export function stripFencedBlocks(
  body: string,
  unterminated: UnterminatedFencePolicy = "drop-remainder",
): string {
  const kept: string[] = [];
  // The open fence's opening line and every line it has swallowed so far, in order: a fence
  // that never closes is only knowable at the end, so the lines are held, not yet decided.
  const swallowed: string[] = [];
  let open: OpenFence | undefined;
  for (const line of body.split("\n")) {
    const marker = FENCE_MARKER.exec(line);
    if (open === undefined) {
      if (marker === null) kept.push(line);
      else {
        open = { char: marker[1][0], length: marker[1].length };
        swallowed.push(line);
      }
      continue;
    }
    if (marker !== null && closesFence(marker, open)) {
      open = undefined;
      swallowed.length = 0;
      continue;
    }
    swallowed.push(line);
  }
  // Still open at the end of the text: the tail belongs to a fence nobody closed. Discard it
  // under `drop-remainder`, or put every swallowed line back — opening fence included — under
  // `keep-as-text`, so that reading loses no byte of the page.
  if (open !== undefined && unterminated === "keep-as-text") kept.push(...swallowed);
  return kept.join("\n");
}

/** The next occurrence for a content hash: max ever assigned for it, plus one. */
function nextOccurrence(
  contentHash: string,
  input: BlockWritePlanInput,
  assignedThisPass: Map<string, number>,
): number {
  const liveMax = input.liveRows.reduce(
    (max, row) => (row.contentHash === contentHash && row.occurrence > max ? row.occurrence : max),
    0,
  );
  const next =
    Math.max(liveMax, assignedThisPass.get(contentHash) ?? 0, input.highestAssigned?.[contentHash] ?? 0) +
    1;
  assignedThisPass.set(contentHash, next);
  return next;
}
