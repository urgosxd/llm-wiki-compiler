/**
 * @file src/dimensions/wiki/prose-candidates.test.ts
 * @description The wiki side of the prose-contradiction port: every cited prose claim becomes a
 * candidate carrying the EXACT cited span, and a citation that does not resolve becomes nothing.
 *
 * WHY THE RAW-CONTENT LINES ARE THE POINT. `wiki.source_documents` stores no offsets, so a claim
 * citation addresses lines 1-based over the raw `content` column — frontmatter included. A reader
 * that sliced a frontmatter-stripped body would quote the wrong lines and still look plausible,
 * so the first case cites lines 5-6 of a document whose first three lines are frontmatter and
 * pins the exact fragment.
 *
 * WHY HEADINGS, LISTS AND CODE BLOCKS ARE CASED HERE. The claim is the prose paragraph carrying
 * the citation, the same slice the citation-support eval uses. A citation marker inside a heading
 * or a fenced block is not a prose claim and must not spend a judgement later.
 *
 * WHY THE DATABASE CASES EXIST. The pure builder never queries, so the row read has its own
 * cases: the cited document must be resolved from live `wiki.source_documents` rows only (a
 * retracted row is a broken citation, not a contradiction), and the change-set gate must reach
 * the reader.
 *
 * WHY EACH CASE IS ITS OWN FUNCTION. The house limit counts nested functions against the outer
 * one, so a `describe` callback holding several `it`s would be flagged for their combined length;
 * one case per function keeps every callback and case under the limit.
 */
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { proseCandidateClaimHash } from "@repo/foundation/prose-candidates-port";
import type { ProseCandidatesPort } from "@repo/foundation/prose-candidates-port";
import type { KgPostgresHarness } from "../../../../../test/fixtures/kg-postgres.js";
import { withStack } from "../../../../../test/fixtures/stack-harness.js";
import { upsertStoredPage } from "./page-store.js";
import { buildProseCandidates, readProseCandidates } from "./prose-candidates.js";
import type { ProseCandidateCorpus, ProseCandidateDocument } from "./prose-candidates.js";
import {
  hashSourceContent,
  markSourceRetracted,
  saveSourceDocument,
  stableSourceContent,
} from "./source-documents-store.js";

/** A document with frontmatter, so the cited lines must be counted over the raw content column. */
const DOC = "---\ntitle: Notes\n---\n\nalpha\nbeta\ngamma\n";

/** Raw lines 5-6 of {@link DOC}: the fragment every fixture citation quotes. */
const SPAN = "alpha\nbeta";

/** The identity {@link DOC} is ingested under. */
const NOTES_IDENTITY = "https://prose.test/notes";

/**
 * One source document as the reader indexes it, addressed by the filename a page cites.
 *
 * @param overrides - Fields this case changes.
 * @returns The document fixture.
 */
function document(overrides: Partial<ProseCandidateDocument> = {}): ProseCandidateDocument {
  return {
    filename: "notes.md",
    sourceIdentity: NOTES_IDENTITY,
    content: DOC,
    contentHash: "hash-notes",
    ...overrides,
  };
}

/**
 * One page row as the pure builder reads it.
 *
 * @param slug - Page slug.
 * @param body - Frontmatter-stripped page body.
 * @returns The page fixture.
 */
function page(slug: string, body: string): ProseCandidateCorpus["pages"][number] {
  return { slug, body, sourceIdentity: `https://prose.test/${slug}` };
}

/**
 * One corpus around a single page and the notes document.
 *
 * @param body - Page body.
 * @param changeSet - Gate the pass states.
 * @returns The corpus fixture.
 */
function corpus(
  body: string,
  changeSet: ProseCandidateCorpus["changeSet"],
): ProseCandidateCorpus {
  return { pages: [page("policy", body)], documents: [document()], changeSet };
}

/**
 * Ingest the notes document through the shipped writer.
 *
 * @param harness - The provisioned Stack.
 */
async function ingest(harness: KgPostgresHarness): Promise<void> {
  await saveSourceDocument(harness.db, harness.stackId, {
    title: "Notes",
    document: DOC,
    source: NOTES_IDENTITY,
  });
}

/**
 * Store one concept page and stamp its source identity, the column the row writer leaves null.
 *
 * @param harness - The provisioned Stack.
 * @param slug - Page slug.
 * @param body - Frontmatter-stripped page body.
 */
async function writePage(harness: KgPostgresHarness, slug: string, body: string): Promise<void> {
  await upsertStoredPage(harness.db, harness.stackId, {
    slug,
    pageDirectory: "concepts",
    title: slug,
    summary: "",
    tags: [],
    links: [],
    orphaned: false,
    archived: false,
    body,
  });
  await harness.db.execute(sql`
    update wiki.pages set source_identity = ${`https://prose.test/${slug}`}
    where stack_id = ${harness.stackId} and slug = ${slug}
  `);
}

/** One body mixing prose with a heading, a list item and a fenced block, all carrying markers. */
function mixedBody(): string {
  return [
    "Intro paragraph.",
    "",
    "# Heading^[notes.md:5-6]",
    "",
    "- list item^[notes.md:5-6]",
    "",
    "The rule holds^[notes.md:5-6].",
    "",
    "```",
    "code^[notes.md:5-6]",
    "```",
  ].join("\n");
}

/** The exact cited span is resolved over raw content and only the prose paragraph becomes a claim. */
function exactSpanCase(): void {
  it("resolves the exact cited span and slices the prose paragraph carrying the citation", () => {
    expect(buildProseCandidates(corpus(mixedBody(), { scope: "all" }))).toEqual([
      {
        pageSlug: "policy",
        pageLine: 7,
        pageSourceIdentity: "https://prose.test/policy",
        claimText: "The rule holds.",
        claimHash: proseCandidateClaimHash("The rule holds.", SPAN),
        citedFile: "notes.md",
        citation: "notes.md:5-6",
        lineStart: 5,
        lineEnd: 6,
        spanText: SPAN,
        citedSourceIdentity: NOTES_IDENTITY,
        contentHash: "hash-notes",
      },
    ]);
  });
}

/** `#L` ranges and comma lists resolve through the wiki citation grammar, not a second copy of it. */
function grammarFormsCase(): void {
  it("resolves hash-suffix ranges and comma lists through the shared citation grammar", () => {
    const body = "Line anchor^[notes.md#L5-L6].\n\nComma list^[notes.md:5, 7].";
    const candidates = buildProseCandidates(corpus(body, { scope: "all" }));

    expect(
      candidates.map((c) => [c.pageLine, c.citation, c.lineStart, c.lineEnd, c.spanText]),
    ).toEqual([
      [1, "notes.md#L5-L6", 5, 6, SPAN],
      [3, "notes.md:5, 7", 5, 5, "alpha"],
      [3, "notes.md:5, 7", 7, 7, "gamma"],
    ]);
    expect(candidates.map((c) => c.claimText)).toEqual([
      "Line anchor.",
      "Comma list.",
      "Comma list.",
    ]);
  });
}

/** An unknown file, an out-of-range span, a bare marker and an invalid range all yield nothing. */
function unresolvedCitationCase(): void {
  it("yields no candidate for a citation that does not resolve", () => {
    const unresolved = [
      "Unknown file^[missing.md:1-2].",
      "Out of range^[notes.md:1-99].",
      "Paragraph form^[notes.md].",
      "Line zero^[notes.md:0-2].",
    ];
    for (const body of unresolved) {
      expect(buildProseCandidates(corpus(body, { scope: "all" }))).toEqual([]);
    }
  });
}

/** The change-set gate narrows the pages, and the output keeps page and paragraph order. */
function changeSetGateCase(): void {
  it("gates pages by the change set and preserves page and paragraph order", () => {
    const policy = "First claim^[notes.md:5-6].\n\nSecond claim^[notes.md:7-7].";
    const other = "Other claim^[notes.md:5-6].";
    const inner = (changeSet: ProseCandidateCorpus["changeSet"]): ProseCandidateCorpus => ({
      pages: [page("policy", policy), page("other", other)],
      documents: [document()],
      changeSet,
    });

    expect(
      buildProseCandidates(inner({ scope: "all" })).map((c) => `${c.pageSlug}:${c.pageLine}`),
    ).toEqual(["policy:1", "policy:3", "other:1"]);
    expect(
      buildProseCandidates(inner({ scope: "changed", pageSlugs: ["other"] })).map((c) => c.pageSlug),
    ).toEqual(["other"]);
    expect(buildProseCandidates(inner({ scope: "changed", pageSlugs: [] }))).toEqual([]);
  });
}

/** A malformed marker is still stripped from the claim, so the hash matches citation-support. */
function malformedMarkerSliceCase(): void {
  it("strips every citation marker, malformed included, like the citation-support slice", () => {
    const body = "Claim^[notes.md:5-6] and ^[notes.md:7-5].";
    const candidates = buildProseCandidates(corpus(body, { scope: "all" }));

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.claimText).toBe("Claim and .");
    expect(candidates[0]?.claimHash).toBe(proseCandidateClaimHash("Claim and .", SPAN));
  });
}

/** An excluded code block repeating the claim must never become the reported line. */
function excludedBlockRepeatCase(): void {
  it("reports the line of the kept prose paragraph, not a repeated excluded block", () => {
    const body = "```\nSame claim^[notes.md:5-6].\n```\n\nSame claim^[notes.md:5-6].";
    const candidates = buildProseCandidates(corpus(body, { scope: "all" }));

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.pageLine).toBe(5);
    expect(candidates[0]?.claimText).toBe("Same claim.");
  });
}

/** List items, blockquotes and headings are excluded blocks too, even when they repeat the claim. */
function excludedBlockVariantsCase(): void {
  it("skips list, blockquote and heading repeats when locating the kept paragraph", () => {
    const body = [
      "- Same claim^[notes.md:5-6].",
      "",
      "> Same claim^[notes.md:5-6].",
      "",
      "# Same claim^[notes.md:5-6].",
      "",
      "Same claim^[notes.md:5-6].",
    ].join("\n");
    const candidates = buildProseCandidates(corpus(body, { scope: "all" }));

    expect(candidates.map((c) => [c.pageLine, c.claimText])).toEqual([[7, "Same claim."]]);
  });
}

/** The row read resolves a live page against its live source document and falls back to none. */
function liveReadCase(): void {
  it("reads a live page and its live source document and resolves the cited span", async () => {
    await withStack("prose-read-live", async (harness) => {
      expect(harness.reachable, "no database reached this worker").toBe(true);
      await ingest(harness);
      await writePage(harness, "policy", "The rule holds^[notes.md:5-6].");

      const port: ProseCandidatesPort = {
        read: (request) => readProseCandidates(harness.db, request),
      };
      const candidates = await port.read({
        stackId: harness.stackId,
        changeSet: { scope: "all" },
      });

      expect(candidates).toEqual([
        {
          pageSlug: "policy",
          pageLine: 1,
          pageSourceIdentity: "https://prose.test/policy",
          claimText: "The rule holds.",
          claimHash: proseCandidateClaimHash("The rule holds.", SPAN),
          citedFile: "notes.md",
          citation: "notes.md:5-6",
          lineStart: 5,
          lineEnd: 6,
          spanText: SPAN,
          citedSourceIdentity: NOTES_IDENTITY,
          contentHash: hashSourceContent(stableSourceContent(DOC)),
        },
      ]);
    });
  });
}

/** A retracted source row is excluded by the store, so its citation resolves to nothing. */
function retractedSourceCase(): void {
  it("yields no candidate when the cited source document is retracted", async () => {
    await withStack("prose-read-retracted", async (harness) => {
      expect(harness.reachable, "no database reached this worker").toBe(true);
      await ingest(harness);
      await writePage(harness, "policy", "The rule holds^[notes.md:5-6].");
      await markSourceRetracted(harness.db, harness.stackId, NOTES_IDENTITY);

      const candidates = await readProseCandidates(harness.db, {
        stackId: harness.stackId,
        changeSet: { scope: "all" },
      });

      expect(candidates).toEqual([]);
    });
  });
}

/** The request's gate reaches the reader, not only the pure builder. */
function gatedReadCase(): void {
  it("gates the read to the change set's page slugs", async () => {
    await withStack("prose-read-gated", async (harness) => {
      expect(harness.reachable, "no database reached this worker").toBe(true);
      await ingest(harness);
      await writePage(harness, "alpha", "Alpha claim^[notes.md:5-6].");
      await writePage(harness, "beta", "Beta claim^[notes.md:5-6].");

      const candidates = await readProseCandidates(harness.db, {
        stackId: harness.stackId,
        changeSet: { scope: "changed", pageSlugs: ["beta"] },
      });

      expect(candidates.map((c) => c.pageSlug)).toEqual(["beta"]);
      expect(candidates.map((c) => c.claimText)).toEqual(["Beta claim."]);
    });
  });
}

describe("buildProseCandidates", () => {
  exactSpanCase();
  grammarFormsCase();
  unresolvedCitationCase();
  changeSetGateCase();
  malformedMarkerSliceCase();
  excludedBlockRepeatCase();
  excludedBlockVariantsCase();
});

describe("readProseCandidates", () => {
  liveReadCase();
  retractedSourceCase();
  gatedReadCase();
});
