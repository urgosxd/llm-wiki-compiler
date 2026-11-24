/**
 * @file packages/api/src/parity/openapi-ingest/prose-citations.test.ts
 * @description The prose pins for `docs/high-threat-resolutions.md` and
 * `docs/ingest-api-contract.md` (S4, S5): ONE extractor reads BOTH citation forms — `path.ts#<id>`
 * and `path.ts:NNN[-MMM]`, each in both path spellings — out of a page, every anchor citation must
 * resolve through `anchor.ts` to the construct its marker sits inside, and the page's line
 * citations must be EXACTLY the recorded remainder, no more and no less.
 *
 * WHY THE PROSE PAGES NEEDED THEIR OWN PINS. `citations.test.ts` walks the OpenAPI document's
 * strings and `kg-mcp-citations.test.ts` pins `docs/kg-mcp.md`'s claims one by one; neither
 * `docs/high-threat-resolutions.md` nor `docs/ingest-api-contract.md` carried any pin at all —
 * `grep -rn "high-threat-resolutions\|ingest-api-contract" packages/ test/ scripts/` returned
 * nothing. Both gain one here, and the second is a COVERAGE pin rather than a migration: S6 forbids
 * repairing that page's citations in this unit, so what is pinned is that its known population
 * cannot grow.
 *
 * WHY EQUALITY AND NOT MEMBERSHIP. The record began as a membership check, which was the right
 * shape while the migration was half-done and the wrong one the moment it finished: membership
 * tolerates an entry the page no longer carries for as long as the file lives, so the record
 * silently decays into a list of citations nobody checks. The set is asserted in BOTH directions —
 * an undeclared citation fails, and a declared entry the page dropped fails as a stale allowance.
 *
 * WHY AN ANCHOR CITATION MUST CARRY ITS DIRECTORY. `coordinator.ts#block-on-verdict` cannot be told
 * apart from a same-named file elsewhere in the tree, and the basename shorthand is what made three
 * earlier counts of this page come out low. An anchor citation is therefore required to spell the
 * full path, while the extractor still RECOGNISES the shorthand — so a shorthand fails loudly
 * instead of vanishing from the count.
 *
 * WHAT IT REFUSES TO DO. It does not resolve an anchor itself and does not fall back to an offset:
 * resolution is `anchor.ts`'s contract, and a second implementation here is how the two would come
 * to disagree about the same page.
 *
 * WHY FINDING NOTHING IS A FAILURE. "For each citation" holds vacuously over zero citations, so an
 * extractor that stopped understanding a page would read exactly like a page with nothing to check.
 * The count assertions are what make a broken extractor red.
 *
 * Unit tier: `node:fs` reads of files already in the repository. No child process, no git, no
 * network, no clock.
 */
import { describe, expect, it } from "vitest";
import type { AnchorPlacement } from "./anchor.js";
import { resolveAnchor } from "./anchor.js";
import { readSource } from "./source-text.js";

/** The migrated page: every citation an anchor but one, and the one is a mechanism limit. */
const DOCUMENT = "docs/high-threat-resolutions.md";

/** The second page S4 names: uncovered before this unit, and not migrated, because S6 forbids it. */
const SECOND_DOCUMENT = "docs/ingest-api-contract.md";

/**
 * A `.ts` path as a page spells it: zero or more directory segments, then the file name.
 *
 * The `*` is load-bearing. Both spellings belong in ONE pattern so the shorthand is SEEN and can be
 * refused, rather than slipping past an extractor that only understands full paths — and a path
 * pattern that could only ever match a basename would block every full path behind the lookbehind,
 * which is how a pin comes to check almost nothing while reading green.
 */
const TS_PATH = String.raw`(?:[A-Za-z0-9_.-]+/)*[A-Za-z0-9_.-]+\.ts`;

/**
 * A directory-bearing `.ts` path: the only spelling a symbolic citation is allowed to use.
 *
 * Used as the refusal test, never as the match test — the point is to catch the shorthand, not to
 * be blind to it.
 */
const DIRECTORY_BEARING_TS_PATH = String.raw`^(?:[A-Za-z0-9_.-]+/)+[A-Za-z0-9_.-]+\.ts$`;

/** The one segment a citation must sit inside: a matched pair of backticks on a single line. */
const BACKTICK_SPAN = "`([^`]+)`";

/**
 * A symbolic citation: `path.ts#<id>`, in both path spellings, capturing the file and the id.
 *
 * The lookbehind keeps the pattern from matching the tail of a longer token, and the id grammar is
 * the one `anchor.ts` accepts, so a citation the pin reports is one a marker could actually carry.
 */
const ANCHOR_CITATION = String.raw`(?<![\w./-])(${TS_PATH})#([a-z0-9]+(?:-[a-z0-9]+)*)`;

/**
 * A line citation: `path.ts:NNN` or `path.ts:NNN-MMM`, in both path spellings, capturing the file.
 *
 * The shared {@link TS_PATH} is what makes one extractor see both forms in both spellings; the full
 * match text is the citation AS SPELLED, which is what the record is compared against.
 */
const LINE_CITATION = String.raw`(?<![\w./-])(${TS_PATH}):(\d+)(?:-(\d+))?`;

/** The one-line marker a reader should look for, quoted into every resolution failure. */
const MARKER_HINT = "// @cite-anchor:";

/** The character that tells a repository path from a bare basename. */
const DIRECTORY_SEPARATOR = "/";

/**
 * The placements a prose citation accepts: `inside` a body, `above` a bodyless one-liner, and
 * `module` for the file's leading comment block.
 *
 * `module` is the third placement because a module header is a comment owned by no declaration:
 * the page cites the gate's header paragraph that states the unreadable-declaration exemption, and
 * neither `inside` nor `above` can name that construct. A marker in the leading block dies with the
 * header it sits in, so it passes the deletion test the other two pass — it is a weaker-looking
 * placement by shape and the same one by evidence.
 */
const LEGAL_PLACEMENTS: readonly AnchorPlacement[] = ["inside", "above", "module"];

/**
 * The page's line citations, as the reviewable record of what the mechanism cannot replace.
 *
 * EMPTY, and the emptiness is the point: the page used to carry exactly one — `verdict-gate.ts:27-43`,
 * a module-header paragraph no marker could name — and the third placement (`module`, pinned in
 * `anchor.test.ts`) retired it. Not one citation in the migrated page is a line number any more, so
 * the record is empty rather than tolerated. This list MAY STILL NOT GROW SILENTLY: a new entry
 * needs a stated reason and Lead approval recorded in `odd/tasks/symbolic-citation-anchors.md`'s
 * Log, because every entry here is a citation nothing resolves.
 */
const ALLOWED_LINE_CITATIONS: readonly string[] = [];

/**
 * The line citations `docs/ingest-api-contract.md` carries today: the coverage this unit gives it.
 *
 * MEASURED at T6 as **343**, by this file's own extractor — not chosen, and it may only SHRINK. S6
 * forbids repairing these citations here: they are being re-broken by merges and get repaired once
 * the mechanism exists, so the pin cannot resolve them or count them down to zero. What it can do,
 * and does, is refuse an increase: this constant is the page's known citation debt, and one more
 * line citation than it is a regression rather than a plan.
 *
 * RAISED TO **344** at T10, and NOT as a repair: main's own rewrite of the page added one citation
 * while this branch was rebasing onto it, so 344 is main's population, not drift this branch caused
 * and not a repair of S6's 56. The cap stays SHRINK-ONLY from here.
 *
 * LOWERED TO **312** when the false-citation unit finished deleting the measurably false ones
 * (`odd/tasks/drop-false-citations.md`): 344 at base, 312 after, measured by this same extractor at
 * both ends. This number is a RATCHET, not a comfort margin — it tracks measured reality and may
 * only ever be LOWERED, so a false citation re-added to the page, or a silent renumber that adds
 * one, turns this red instead of slipping under a stale ceiling. It stays a CEILING
 * (`toBeLessThanOrEqual`) and never becomes `toBe(312)`: exact equality would red on any legitimate
 * future citation and turn a guard into a brittleness trap.
 */
const INGEST_API_CONTRACT_LINE_CITATIONS = 312;

/** One symbolic citation as a page spells it, with the page line that carries it. */
interface AnchorCitation {
  /** The document the citation was read from, repository-relative. */
  readonly document: string;
  /** The cited file, exactly as the page spells it — full path or bare basename. */
  readonly file: string;
  /** The cited anchor id. */
  readonly id: string;
  /** The 1-based document line carrying the citation. */
  readonly line: number;
}

/** One line citation as a page spells it, with the page line that carries it. */
interface LineCitation {
  /** The document the citation was read from, repository-relative. */
  readonly document: string;
  /** The citation exactly as the page spells it, so a message can be pasted into a search. */
  readonly text: string;
  /** The 1-based document line carrying the citation. */
  readonly line: number;
}

/** Every citation one page carries, in both forms. */
interface Citations {
  /** The document the citations were read from, repository-relative. */
  readonly document: string;
  /** The symbolic citations, in page order. */
  readonly anchors: readonly AnchorCitation[];
  /** The line citations, in page order. */
  readonly lines: readonly LineCitation[];
}

/** One matched pair of backticks, and the 1-based page line it sits on. */
interface Span {
  /** The text between the backticks. */
  readonly text: string;
  /** The 1-based page line the span sits on. */
  readonly line: number;
}

/**
 * Every backtick span in a page, each paired with its page line.
 *
 * A fresh global pattern per call, because a shared `lastIndex` is how one scan comes to change
 * the next one's.
 *
 * @param pageText - The page's whole text.
 * @returns One entry per backtick span, in page order.
 */
function spansIn(pageText: string): readonly Span[] {
  return pageText.split("\n").flatMap((line, index) =>
    [...line.matchAll(new RegExp(BACKTICK_SPAN, "g"))].map((match) => ({ text: match[1] ?? "", line: index + 1 })),
  );
}

/**
 * Every symbolic citation one page carries.
 *
 * Both path spellings are extracted, so a basename-only anchor reaches the rule that refuses it
 * instead of disappearing from the count.
 *
 * @param document - The page's repository-relative path, carried into every message.
 * @param pageText - The page's whole text.
 * @returns One entry per `path.ts#<id>` citation, in page order.
 */
function anchorCitationsIn(document: string, pageText: string): readonly AnchorCitation[] {
  return spansIn(pageText).flatMap((span) =>
    [...span.text.matchAll(new RegExp(ANCHOR_CITATION, "g"))].flatMap((match) => {
      const file = match[1] ?? "";
      const id = match[2] ?? "";
      return file === "" || id === "" ? [] : [{ document, file, id, line: span.line }];
    }),
  );
}

/**
 * Every line citation one page carries.
 *
 * @param document - The page's repository-relative path, carried into every message.
 * @param pageText - The page's whole text.
 * @returns One entry per `path.ts:NNN[-MMM]` citation, in page order.
 */
function lineCitationsIn(document: string, pageText: string): readonly LineCitation[] {
  return spansIn(pageText).flatMap((span) =>
    [...span.text.matchAll(new RegExp(LINE_CITATION, "g"))].map((match) => ({ document, text: match[0] ?? "", line: span.line })),
  );
}

/**
 * The one extractor both rules read from: a page in, both citation forms out.
 *
 * @param document - The page's repository-relative path; also the file read when no text is injected.
 * @param pageText - The page's text, injectable so a rule can be exercised on a fixture page.
 * @returns Both citation populations, in page order.
 */
function citationsIn(document: string, pageText: string = readSource(document)): Citations {
  return { document, anchors: anchorCitationsIn(document, pageText), lines: lineCitationsIn(document, pageText) };
}

/**
 * Why one symbolic citation is not a usable citation, or nothing when it is.
 *
 * Two faults are possible, and both name the anchor, the file and the page's own line: a shorthand
 * path, which no rule can attribute to a repository file, and a citation that does not resolve to
 * the construct its marker sits inside.
 *
 * @param citations - The page's citations.
 * @returns One message per fault, in page order.
 */
function anchorFaults(citations: Citations): readonly string[] {
  return citations.anchors.flatMap((citation) => {
    const where = `${citation.document}:${citation.line} cites the anchor ${citation.id} in ${citation.file}`;
    if (!new RegExp(DIRECTORY_BEARING_TS_PATH).test(citation.file)) {
      return [`${where}, which carries no directory — spell the full repository path, because a basename-only anchor names no single file`];
    }
    const resolution = resolveAnchor(citation.file, citation.id);
    if (resolution.kind !== "resolved") {
      return [`${where}, which does not resolve (${resolution.kind}) — check that ${citation.file} carries \`${MARKER_HINT} ${citation.id}\` inside the construct`];
    }
    if (!LEGAL_PLACEMENTS.includes(resolution.placement)) {
      return [`${where}, which resolves only by the placement "${resolution.placement}" — a prose citation needs the marker inside the construct's body`];
    }
    return [];
  });
}

/**
 * Every line citation the record does not declare: the direction that catches a new one.
 *
 * @param citations - The page's citations.
 * @param allowed - The page's declared line citations.
 * @returns One message per undeclared citation, naming the citation and the page's line.
 */
function undeclaredLineFaults(citations: Citations, allowed: readonly string[]): readonly string[] {
  return citations.lines
    .filter((citation) => !allowed.includes(citation.text))
    .map(
      (citation) =>
        `${citation.document}:${citation.line} cites ${citation.text}, which is not in the record — cite an anchored construct instead, or add the citation with a stated reason and Lead approval in the feature document's Log`,
    );
}

/**
 * Every declared line citation the page no longer carries: the direction that catches a stale one.
 *
 * This is the assertion membership could not make. An allowance left behind after its citation is
 * migrated is a pin that has stopped covering anything, and it hides the next citation that needs
 * the same attention.
 *
 * @param citations - The page's citations.
 * @param allowed - The page's declared line citations.
 * @returns One message per stale declaration.
 */
function staleAllowanceFaults(citations: Citations, allowed: readonly string[]): readonly string[] {
  const cited = citations.lines.map((citation) => citation.text);
  return allowed
    .filter((entry) => !cited.includes(entry))
    .map((entry) => `the record still declares ${entry}, which ${citations.document} no longer carries — drop the stale allowance, because a record that outlives its citations covers nothing`);
}

describe("every symbolic citation in the migrated page resolves to its construct", () => {
  it("fails, naming the anchor, the file and the page line, for a shorthand or an unresolved citation", () => {
    const problems = anchorFaults(citationsIn(DOCUMENT));
    expect(problems, problems.join("\n")).toEqual([]);
  });
});

describe("the migrated page's line citations are exactly the recorded remainder", () => {
  it("fails for an undeclared citation and for a declared entry the page no longer carries", () => {
    const citations = citationsIn(DOCUMENT);
    const undeclared = undeclaredLineFaults(citations, ALLOWED_LINE_CITATIONS);
    const stale = staleAllowanceFaults(citations, ALLOWED_LINE_CITATIONS);
    expect(undeclared, undeclared.join("\n")).toEqual([]);
    expect(stale, stale.join("\n")).toEqual([]);
  });
});

describe("the migrated page's extractor cannot pass by finding nothing", () => {
  it("counts at least one citation of either form and reports both populations", () => {
    const citations = citationsIn(DOCUMENT);
    const report = `${DOCUMENT}: ${citations.anchors.length} anchor citations, ${citations.lines.length} line citations, ${ALLOWED_LINE_CITATIONS.length} declared`;
    expect(citations.anchors.length + citations.lines.length, report).toBeGreaterThan(0);
  });
});

describe("the second page's anchor citations resolve, and that rule is exercised", () => {
  it("resolves every anchor citation the page carries, reporting the population it checked", () => {
    const citations = citationsIn(SECOND_DOCUMENT);
    const problems = anchorFaults(citations);
    const report = `${SECOND_DOCUMENT}: ${citations.anchors.length} anchor citations resolved through anchor.ts`;
    expect(problems, `${report}\n${problems.join("\n")}`).toEqual([]);
  });

  it("fails on a fixture page in both ways the rule rejects, and passes on a real citation", () => {
    const fixture = [
      `The chokepoint (\`packages/wiki/src/dimensions/coordinator.ts#block-on-verdict\`) refuses.`,
      `The shorthand (\`coordinator.ts#block-on-verdict\`) names no repository file.`,
      `The deleted construct (\`packages/wiki/src/dimensions/coordinator.ts#no-such-anchor\`) fails.`,
    ].join("\n");
    const problems = anchorFaults(citationsIn(SECOND_DOCUMENT, fixture));
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain(`${SECOND_DOCUMENT}:2 cites the anchor block-on-verdict in coordinator.ts`);
    expect(problems[0]).toContain("carries no directory");
    expect(problems[1]).toContain(`${SECOND_DOCUMENT}:3 cites the anchor no-such-anchor in packages/wiki/src/dimensions/coordinator.ts`);
    expect(problems[1]).toContain("does not resolve (no-anchor)");
  });
});

describe("the second page's line citations may only shrink", () => {
  it("stays at or under the measured population, so no new line citation is introduced", () => {
    const citations = citationsIn(SECOND_DOCUMENT);
    const report = `${SECOND_DOCUMENT}: ${citations.lines.length} line citations, cap ${INGEST_API_CONTRACT_LINE_CITATIONS}`;
    expect(citations.lines.length, report).toBeLessThanOrEqual(INGEST_API_CONTRACT_LINE_CITATIONS);
    expect(citations.lines.length, report).toBeGreaterThan(0);
  });
});
