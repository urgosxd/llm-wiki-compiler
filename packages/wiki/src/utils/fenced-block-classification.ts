/**
 * @file packages/wiki/src/utils/fenced-block-classification.ts
 * @description What a fence's info string says about the block: a closed-set `kind` and the
 * fence's own language tag, kept verbatim.
 *
 * ## The rule, which is the whole module
 *
 *   a fence WITH a language tag  -> lang = the tag VERBATIM; kind = 'diagram' when the tag
 *                                   is `mermaid`, compared CASE-INSENSITIVELY
 *   a fence with NO tag          -> kind = 'code', lang = null (never '')
 *   everything else              -> kind = 'code'
 *
 * ## Why only the comparison is case-insensitive
 *
 * The document stated the tag's characters. Lowercasing them on the way into storage would
 * be inventing a convention over a structural fact: a later reader that reproduces the block
 * has to reproduce what the source said, and `Mermaid` is what it said. So the comparison
 * lowercases a COPY and the returned value keeps the original spelling.
 *
 * ## Why this is not part of `fenced-blocks.ts`
 *
 * Recognition and classification are two questions with two inputs: recognition reads the
 * fence RUN and decides whether there is a block at all, while classification reads the info
 * string and decides what kind of block it is. Keeping the rule in one place means the
 * verbatim guarantee is stated once, and the byte-exact extraction keeps its own file.
 */

/** The one tag that names a diagram, lowercase. Only the comparison uses this spelling. */
const DIAGRAM_TAG = "mermaid";

/** A block's classification: its closed-set kind and its verbatim language tag. */
export interface BlockClassification {
  /** `diagram` for a `mermaid` tag, `code` for every other fence. */
  kind: "code" | "diagram";
  /** The tag exactly as the opening line wrote it, or null when that line carried none. */
  lang: string | null;
}

/**
 * Classify a block from the info string that follows its opening fence run.
 *
 * The tag is the FIRST whitespace-delimited word of the info string: the recognition
 * contract (`docs/fenced-blocks.md`, "The recognition contract") allows an optional info
 * string to end of line, so a fence may carry further words after the tag, and those belong
 * to the info string rather than to the tag.
 *
 * `lang` is the tag's own characters, unmodified -- see the file header for why normalising
 * it would store a convention where the document stated a fact.
 *
 * @param infoString - Everything after the opening fence run, to the end of the line.
 * @returns The kind, and the tag verbatim or null when the info string holds no tag.
 */
export function classifyFenceInfo(infoString: string): BlockClassification {
  const tag = firstWord(infoString);
  if (tag === null) return { kind: "code", lang: null };
  return { kind: tag.toLowerCase() === DIAGRAM_TAG ? "diagram" : "code", lang: tag };
}

/** The first whitespace-delimited word of `text`, or null when it holds no word at all. */
function firstWord(text: string): string | null {
  const words = text
    .trim()
    .split(/\s+/)
    .filter((word) => word !== "");
  return words[0] ?? null;
}
