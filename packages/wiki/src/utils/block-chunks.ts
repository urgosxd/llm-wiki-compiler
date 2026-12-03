/**
 * @file packages/wiki/src/utils/block-chunks.ts
 * @description Cut ONE captured fenced block into chunks on the block's own line boundaries.
 *
 * ## Why this is not the page chunker
 *
 * `splitIntoChunks` (`utils/retrieval.ts:37`) is built for prose and is destructive on code: it
 * splits on blank-line runs and `.trim()`s every paragraph, so an interior blank-line run inside a
 * fence is collapsed; it rejoins sentences with single spaces, so a block's newlines become
 * spaces; and `hardCut` (`:123`) slices any remaining over-long text at exactly `CHUNK_MAX_CHARS`,
 * which lands mid-fence. All three are acceptable for a page body, whose chunk only has to be
 * readable, and none of them is acceptable here: a block is stored verbatim precisely because its
 * bytes cannot be reproduced from a damaged copy (S1).
 *
 * ## The contract, stated as an equation
 *
 * `splitBlockIntoChunks(block).join("\n") === block`, always. Every cut removes exactly one `\n`
 * between two complete lines, so the separator puts it back and the pieces reassemble to the
 * block byte for byte. That is also what distinguishes this from a fixed-width cut: `hardCut`
 * pieces reassemble with `join("")`, never with `join("\n")`.
 *
 * ## What happens to a single line longer than the limit
 *
 * It becomes its own chunk and the chunk exceeds the limit. The boundary rule wins over the size
 * bound, deliberately: the alternative is a cut inside a line, which is the exact damage this
 * module exists to avoid, and a caller that needs a hard size bound has to see the oversized chunk
 * rather than a silently mangled one. Fence lines (` ``` `) are short, so this is a pathological
 * line inside a fence -- a minified bundle, say -- and not the ordinary case.
 */
import { CHUNK_MAX_CHARS } from "./constants.js";

/** A single LF, the separator a cut removes and the join restores. */
const LINE_SEPARATOR = "\n";

/**
 * Cut one block into chunks of complete lines, no chunk larger than `maxChars` where possible.
 *
 * @param block - The captured block, exactly as `extractFencedBlocks` returned it.
 * @param maxChars - Upper bound for one chunk; defaults to the page chunker's own limit so a
 *   block chunk and a page chunk are comparable in size. Overridden only by callers that mean it.
 * @returns The pieces in order, each a run of whole lines; empty only for an empty block.
 */
export function splitBlockIntoChunks(block: string, maxChars: number = CHUNK_MAX_CHARS): string[] {
  if (block.length === 0) return [];

  const chunks: string[] = [];
  let lines: string[] = [];
  let length = 0;

  for (const line of block.split(LINE_SEPARATOR)) {
    // A continuation line costs its own characters plus the separator that was just removed.
    const added = lines.length === 0 ? line.length : line.length + LINE_SEPARATOR.length;
    if (lines.length > 0 && length + added > maxChars) {
      chunks.push(lines.join(LINE_SEPARATOR));
      lines = [line];
      length = line.length;
      continue;
    }
    lines.push(line);
    length += added;
  }

  if (lines.length > 0) chunks.push(lines.join(LINE_SEPARATOR));
  return chunks;
}
