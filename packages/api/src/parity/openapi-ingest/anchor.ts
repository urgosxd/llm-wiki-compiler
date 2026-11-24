/**
 * @file packages/api/src/parity/openapi-ingest/anchor.ts
 * @description Resolving a SYMBOLIC citation anchor: `path/to/file.ts#<id>` in, the construct
 * that marker is attached to out — or a loud failure naming the anchor and the file it was
 * expected in.
 *
 * WHY A SYMBOLIC ANCHOR AND NOT A LINE NUMBER. A line number is a fact about a file's LAYOUT,
 * and layout changes on every rebase: a citation that read `coordinator.ts:774-791` came to hold
 * `blockOnVerdict` while the construct the prose named sat at `:745`, and the pin stayed green
 * because the cited lines still carried *some* text. The anchor is a comment that travels WITH
 * the construct it names, so moving or renaming the construct cannot falsify the citation.
 *
 * WHY THE MARKER GOES INSIDE THE BODY. An anchor that survives the deletion of its target is
 * WORSE than a line number, because a line number at least moves when the code does. A marker
 * that merely sits ABOVE a declaration is adopted by whatever declaration follows once its own
 * construct is deleted — the stray marker then reads green over a construct it never named.
 * Resolution therefore reports which of three placements it used:
 *
 * - `inside`: the marker is indented deeper than the declaration whose body holds it, and the
 *   construct is the nearest preceding line that begins a declaration AND has strictly smaller
 *   indentation. Deleting the construct deletes the marker with it, so no deletion can leave a
 *   resolvable anchor behind. EVERY CITATION PIN USES THIS PLACEMENT.
 * - `above`: the marker sits directly above a declaration with no blank line between them, and
 *   that declaration is the next non-blank, non-comment line.
 * - `module`: the marker sits in the file's LEADING COMMENT BLOCK — the run of comment and blank
 *   lines that precedes the first line of code — and the construct is that block's FIRST line,
 *   i.e. the module header. It is legal ONLY there, and it dies with the header: delete the
 *   header and the marker goes with it, which is the deletion clause every placement must pass.
 *
 * WHY A MODULE HEADER NEEDS ITS OWN PLACEMENT. A header paragraph is a comment that belongs to no
 * declaration, so neither `inside` nor `above` can name it: an `above` marker under the header
 * would resolve to the module's first DECLARATION, a construct the prose never named. Headers are
 * heavily cited (`verdict-gate.ts:27-43` cited the unreadable-declaration exemption) and the
 * alternative was one permanent hand-numbered exception, which is a permanent hole. A `module`
 * marker is the third shape, and it is safe by the same test as the first: the target and the
 * marker share a fate.
 *
 * A `module` MARKER MUST FOLLOW AT LEAST ONE LINE OF HEADER TEXT. That condition is not
 * decoration: a marker alone in the leading block, with code beneath it, is textually identical
 * to an orphaned `above` marker whose construct was deleted — the exact shape the
 * sibling-adoption pin exists to fail — so accepting it would reopen the hole the `above`
 * refusal closed. The marker therefore goes AFTER the header's last line, and a marker placed
 * above the header's first line, or alone at the top of a file, fails loudly as `uncontained`
 * rather than silently naming whatever sits below it. No `@file` or licence tag is required of
 * the block; the only checks are position and the presence of header text above the marker.
 *
 * ONE AMBIGUITY, STATED RATHER THAN HIDDEN. A marker between the header's last line and the
 * module's first declaration is a `module` marker, not an `above` one, because it lies in the
 * leading block and it has header text above it. An author who means the first DECLARATION must
 * put the marker inside that declaration's body.
 *
 * THE ONE-LINE `above` LIMITATION, AS A NAMED CLASS: the BRACED ONE-LINER. `function a() { }`
 * carries `{`, so it has a body — an empty one that holds no line today and would hold one the
 * moment anyone expands it — and it may not take an `above` marker. Refusing it is what makes
 * the sibling-adoption case fail at all: once `a` is deleted, the surviving `function b() { }`
 * on the next line is indistinguishable from a legitimate `above` attachment, so the only
 * refusal available is to require the bodyless case. An `above` marker is legal only over a
 * declaration whose own line carries no `{`: a bodyless one-liner, which is the one shape that
 * cannot hold a marker inside.
 *
 * THE DEPTH RULE IS INDENTATION ONLY — the leading spaces a line carries, not a brace match.
 * This repository writes two-space indentation, so a marker one level deeper than its declaration
 * is unambiguous, and a brace matcher would be a parser this module does not need. Two markers
 * for the same id in one file remain an error rather than a choice between two constructs.
 *
 * WHAT IT REFUSES TO DO. It does not search the file for a line that looks like the construct,
 * and it does not fall back to an offset. "Find the nearest plausible line" would turn every
 * pin into a green that proves nothing — the same reason `source-text.ts` refuses to search.
 *
 * Unit tier: `node:fs` existence and content reads through `source-text.ts`. No child process,
 * no git, no network, no clock.
 */
import { existsSync } from "node:fs";
import { readSource, repoPath } from "./source-text.js";

/**
 * The marker, exactly one comment line holding the anchor id.
 *
 * The id is deliberately decoupled from the symbol name, so renaming the construct cannot break
 * a citation, and it is unique within its file, so a duplicate is an error rather than a choice
 * between two constructs. Where the line sits is what {@link resolveAnchor} reports.
 */
export const ANCHOR_MARKER = /^\s*\/\/\s*@cite-anchor:\s*([a-z0-9]+(?:-[a-z0-9]+)*)\s*$/;

/** The one-line marker a writer emits for an anchor id. */
const MARKER_TEMPLATE = "// @cite-anchor:";

/** The opening forms of a comment line, which the construct search skips. */
const COMMENT_OPENERS = ["//", "/*", "*"];

/** The decorator form, which begins a declaration without a following space. */
const DECORATOR = "@";

/** The character that opens a body, and the reason a braced one-liner cannot take `above`. */
const BODY_OPENER = "{";

/** The words a line must begin with to count as a declaration. */
const DECLARATION_PREFIXES = ["export", "default", "declare", "async", "function", "class", "const", "let", "var", "interface", "type", "enum", "namespace", "abstract"];

/**
 * Reads one source file by repository-relative path.
 *
 * The injection seam: production reads the working tree, and a test answers for a scratch copy
 * so the repository's own files are never mutated.
 *
 * @param path - Repository-relative path, as a citation spells it.
 * @returns The file's text, or `undefined` when the file does not exist.
 */
export type SourceReader = (path: string) => string | undefined;

/**
 * Where a marker sat relative to the construct it named.
 *
 * `inside` is the placement every pin requires; `above` is legal only over a bodyless one-liner;
 * `module` names the file's leading comment block, i.e. its header.
 */
export type AnchorPlacement = "inside" | "above" | "module";

/**
 * The marker line a writer places for an anchor id.
 *
 * The line is unindented: a writer placing a marker INSIDE a body indents it to the body's own
 * depth, which is what makes the enclosing declaration findable.
 *
 * @param id - The anchor id, in the kebab-case grammar {@link ANCHOR_MARKER} accepts.
 * @returns The comment line to insert.
 */
export function citeAnchor(id: string): string {
  return `${MARKER_TEMPLATE} ${id}`;
}

/**
 * The production reader: a repository-relative path, resolved through `source-text.ts`.
 *
 * The default for {@link resolveAnchor}, so a caller that names no seam reads the working tree.
 *
 * @param path - Repository-relative path.
 * @returns The file's text, or `undefined` when the repository does not hold that file.
 */
const readRepositorySource: SourceReader = (path) => (existsSync(repoPath(path)) ? readSource(path) : undefined);

/** An anchor whose construct was found: where it is, what it says, and how it was attached. */
export interface ResolvedAnchor {
  /** Which of the five outcomes this is. */
  readonly kind: "resolved";
  /** The placement that found the construct. */
  readonly placement: AnchorPlacement;
  /** The cited file, repository-relative. */
  readonly file: string;
  /** The cited anchor id. */
  readonly id: string;
  /** The 1-based line of the construct the marker names. */
  readonly line: number;
  /** The construct's own text, so a reader can see what the citation landed on. */
  readonly text: string;
}

/** An anchor whose file the repository does not hold. */
export interface MissingFileAnchor {
  /** Which of the five outcomes this is. */
  readonly kind: "no-file";
  /** The cited file, repository-relative. */
  readonly file: string;
  /** The cited anchor id. */
  readonly id: string;
}

/** An anchor whose file no longer carries the marker at all. */
export interface MissingAnchor {
  /** Which of the five outcomes this is. */
  readonly kind: "no-anchor";
  /** The cited file, repository-relative. */
  readonly file: string;
  /** The cited anchor id. */
  readonly id: string;
}

/** An anchor one file carries more than once, which names no single construct. */
export interface AmbiguousAnchor {
  /** Which of the five outcomes this is. */
  readonly kind: "ambiguous";
  /** The cited file, repository-relative. */
  readonly file: string;
  /** The cited anchor id. */
  readonly id: string;
  /** Every 1-based line that carries the id, in file order. */
  readonly lines: readonly number[];
}

/** An anchor that is neither inside a construct nor attached to one: the construct is gone. */
export interface UncontainedAnchor {
  /** Which of the five outcomes this is. */
  readonly kind: "uncontained";
  /** The cited file, repository-relative. */
  readonly file: string;
  /** The cited anchor id. */
  readonly id: string;
}

/** Every outcome of resolving one anchor. */
export type AnchorResolution = ResolvedAnchor | MissingFileAnchor | MissingAnchor | AmbiguousAnchor | UncontainedAnchor;

/** An outcome that is not a successful resolution. */
type AnchorFailure = Exclude<AnchorResolution, ResolvedAnchor>;

/**
 * Whether a trimmed line opens a comment.
 *
 * @param trimmed - The line, already trimmed.
 * @returns True when the line is a comment.
 */
function isComment(trimmed: string): boolean {
  return COMMENT_OPENERS.some((opener) => trimmed.startsWith(opener));
}

/**
 * Whether a trimmed line begins a declaration, which is what a construct must do.
 *
 * @param trimmed - The line, already trimmed.
 * @returns True when the line begins a declaration.
 */
function beginsDeclaration(trimmed: string): boolean {
  if (trimmed.startsWith(DECORATOR)) return true;
  return DECLARATION_PREFIXES.some((prefix) => trimmed === prefix || trimmed.startsWith(`${prefix} `));
}

/**
 * How many leading spaces a line carries, which is the depth rule's whole input.
 *
 * @param line - The line to measure.
 * @returns The count of leading spaces.
 */
function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/**
 * Every 1-based line in a file that carries the marker with one id.
 *
 * @param lines - The file's lines, 0-indexed here and 1-indexed in the answer.
 * @param id - The anchor id to look for.
 * @returns The matching line numbers, in file order; empty when the file carries none.
 */
function markerLines(lines: readonly string[], id: string): readonly number[] {
  return lines.flatMap((line, index) => {
    const match = ANCHOR_MARKER.exec(line);
    return match !== null && match[1] === id ? [index + 1] : [];
  });
}

/**
 * The declaration whose body an `inside` marker sits in: the nearest preceding declaration line
 * with strictly smaller indentation.
 *
 * @param lines - The file's lines.
 * @param marker - The 0-based index of the marker line.
 * @returns The declaration's 0-based index, or `undefined` when the marker is not indented under one.
 */
function enclosingDeclaration(lines: readonly string[], marker: number): number | undefined {
  const indent = indentOf(lines[marker] ?? "");
  for (let position = marker - 1; position >= 0; position -= 1) {
    const text = lines[position] ?? "";
    if (beginsDeclaration(text.trim()) && indentOf(text) < indent) return position;
  }
  return undefined;
}

/**
 * The BODYLESS one-line declaration an `above` marker is attached to.
 *
 * A blank line breaks the attachment, comments between the marker and the declaration do not,
 * and a declaration whose own line carries `{` is refused: it has a body, so its marker belongs
 * inside it (see the module header's braced-one-liner class).
 *
 * @param lines - The file's lines.
 * @param marker - The 0-based index of the marker line.
 * @returns The declaration's 0-based index, or `undefined` when nothing is attached.
 */
function attachedDeclaration(lines: readonly string[], marker: number): number | undefined {
  for (let position = marker + 1; position < lines.length; position += 1) {
    const trimmed = (lines[position] ?? "").trim();
    if (trimmed === "") return undefined;
    if (isComment(trimmed)) continue;
    return beginsDeclaration(trimmed) && !trimmed.includes(BODY_OPENER) ? position : undefined;
  }
  return undefined;
}

/**
 * The 0-based index of the first line of CODE, i.e. one past the file's leading comment block.
 *
 * Blank lines belong to the leading block: this repository separates a `@file` header from the
 * imports it introduces with one, and a header is still the header.
 *
 * @param lines - The file's lines.
 * @returns The first code line's index, or the line count when the file is all comment.
 */
function leadingBlockEnd(lines: readonly string[]): number {
  const code = lines.findIndex((line) => {
    const trimmed = line.trim();
    return trimmed !== "" && !isComment(trimmed);
  });
  return code < 0 ? lines.length : code;
}

/**
 * The module header a `module` marker names: the leading comment block's FIRST line.
 *
 * Two conditions, both positional: the marker sits before the first line of CODE, and at least
 * one comment line of the block precedes it. The second is what keeps a lone marker at the top of
 * a file from reading as a header — see the module header's "must follow header text" paragraph.
 *
 * @param lines - The file's lines.
 * @param marker - The 0-based index of the marker line.
 * @returns The header line's 0-based index, or `undefined` when the marker names no header.
 */
function moduleHeaderLine(lines: readonly string[], marker: number): number | undefined {
  if (marker >= leadingBlockEnd(lines)) return undefined;
  const header = lines.slice(0, marker).findIndex((line) => isComment(line.trim()));
  return header < 0 ? undefined : header;
}

/**
 * The resolution a found construct produces.
 *
 * @param file - The cited file, repository-relative.
 * @param id - The cited anchor id.
 * @param lines - The file's lines.
 * @param position - The construct's 0-based index.
 * @param placement - How the marker was attached to it.
 * @returns The resolved anchor.
 */
function located(file: string, id: string, lines: readonly string[], position: number, placement: AnchorPlacement): ResolvedAnchor {
  return { kind: "resolved", placement, file, id, line: position + 1, text: lines[position] ?? "" };
}

/**
 * Resolve one marker line: the header it sits under, the construct it is inside, the construct it
 * is attached to, or the failure when it is neither.
 *
 * The header comes first and is not a preference: a marker before the first line of code cannot
 * be `inside` anything, and treating it as `above` would name the module's first declaration.
 *
 * @param file - The cited file, repository-relative.
 * @param id - The cited anchor id.
 * @param lines - The file's lines.
 * @param marker - The 0-based index of the marker line.
 * @returns The resolution for this one marker.
 */
function resolveMarker(file: string, id: string, lines: readonly string[], marker: number): AnchorResolution {
  const header = moduleHeaderLine(lines, marker);
  if (header !== undefined) return located(file, id, lines, header, "module");
  const inside = enclosingDeclaration(lines, marker);
  if (inside !== undefined) return located(file, id, lines, inside, "inside");
  const above = attachedDeclaration(lines, marker);
  if (above !== undefined) return located(file, id, lines, above, "above");
  return { kind: "uncontained", file, id };
}

/**
 * Resolve one symbolic anchor against a file.
 *
 * @param file - The cited file, repository-relative, exactly as the prose spells it.
 * @param id - The cited anchor id.
 * @param read - The source seam; defaults to the repository's own working tree.
 * @returns The resolution: where the construct is and how it was attached, or which fault broke it.
 */
export function resolveAnchor(file: string, id: string, read: SourceReader = readRepositorySource): AnchorResolution {
  const text = read(file);
  if (text === undefined) return { kind: "no-file", file, id };
  const lines = text.split("\n");
  const markers = markerLines(lines, id);
  if (markers.length === 0) return { kind: "no-anchor", file, id };
  const only = markers.length === 1 ? markers[0] : undefined;
  return only === undefined ? { kind: "ambiguous", file, id, lines: markers } : resolveMarker(file, id, lines, only - 1);
}

/**
 * The failure message for one fault, always naming the anchor id and the cited file.
 *
 * @param failure - The resolution that is not a success.
 * @returns The message, whose shape is pinned by `anchor.test.ts`.
 */
function describeProblem(failure: AnchorFailure): string {
  switch (failure.kind) {
    case "no-file":
      return `cites ${failure.file}#${failure.id}, and ${failure.file} does not exist in the repository`;
    case "no-anchor":
      return `${failure.file} no longer carries the anchor ${failure.id} — the construct it named is gone`;
    case "ambiguous":
      return `${failure.file} carries the anchor ${failure.id} more than once (lines ${failure.lines.join(", ")})`;
    case "uncontained":
      return `the anchor ${failure.id} in ${failure.file} is neither inside a construct nor attached to one — the construct it named is gone`;
  }
}

/**
 * Why one symbolic anchor does not resolve, or `undefined` when it does.
 *
 * The pin-facing shape: a citation either resolves silently or reports one message a reader can
 * act on, and the message names both the anchor and the file it was expected in.
 *
 * @param file - The cited file, repository-relative.
 * @param id - The cited anchor id.
 * @param read - The source seam; defaults to the repository's own working tree.
 * @returns `undefined` when resolved, otherwise the message describing the fault.
 */
export function anchorProblem(file: string, id: string, read: SourceReader = readRepositorySource): string | undefined {
  const resolution = resolveAnchor(file, id, read);
  return resolution.kind === "resolved" ? undefined : describeProblem(resolution);
}
