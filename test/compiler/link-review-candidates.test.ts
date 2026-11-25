/**
 * @file test/compiler/link-review-candidates.test.ts
 * @description `collectCandidates`, the wiki's REAL link-candidate generator
 * (`packages/wiki/src/compiler/link-review-candidates.ts:285`), called directly
 * instead of through the review stage that consumes it (`link-review.ts:257`).
 *
 * WHY CALL IT DIRECTLY. Every existing suite reaches this module only through
 * `reviewEarlierPages`, where a model stub and the write budget sit between the
 * retrieval rule and the assertion. The rule this module owns is narrower than that
 * stage: an earlier page is a candidate exactly when its own PROSE names one of the
 * article's names, and the candidate carries the earlier page it must link to and the
 * words verbatim. That is what this file asserts, on in-memory pages, with no file
 * written and no database read — the function's whole input is `articles`, `earlier`
 * and a tally.
 *
 * WHY THE NEGATIVE HALF IS IN THE SAME CASE. A retrieval rule that only ever offers
 * candidates is as useless as one that never does, so each offer sits beside a page
 * that names the same article in a form no link can anchor to: inside an existing
 * wikilink, and glued to a longer word.
 */
import { describe, expect, it } from "vitest";
import {
  collectCandidates,
  type CandidateTally,
  type EarlierPage,
  type LinkReviewArticle,
} from "../../packages/wiki/src/compiler/link-review-candidates.js";

/** A tally with nothing counted yet, as `link-review.ts` builds one per run. */
function tally(): CandidateTally {
  return { candidates: 0, truncated: { "article-cap": 0, "run-cap": 0, "modify-cap": 0 } };
}

/** An earlier page of the wiki, with the body a link would anchor to. */
function earlier(slug: string, title: string, body: string): EarlierPage {
  return { slug, title, content: `---\ntitle: ${title}\n---\n\n${body}\n`, body };
}

/** One article this run wrote, with the names it answers to. */
function article(slug: string, title: string, aliases: readonly string[] = []): LinkReviewArticle {
  return { slug, title, aliases };
}

describe("collectCandidates: the real generator, called directly", () => {
  it("offers the earlier page that names the article in prose, never the mention a link cannot anchor to", () => {
    const target = article("vector-database", "Vector Database");
    const pages = [
      // The one candidate: plain prose, the words the page writes.
      earlier("alpha", "Alpha", "A Vector Database stores vectors."),
      // Already a link: nothing to add, so it must not be offered.
      earlier("beta", "Beta", "Already a [[Vector Database]] link."),
      // Glued to a longer word: a link here would land mid-word.
      earlier("gamma", "Gamma", "Many Vector Databases exist."),
    ];
    const counts = tally();

    const candidates = collectCandidates([target], pages, counts);

    expect(
      candidates.map((candidate) => ({
        page: candidate.page.slug,
        article: candidate.article.slug,
        text: candidate.text,
      })),
    ).toEqual([{ page: "alpha", article: "vector-database", text: "Vector Database" }]);
    // One distinct earlier page, which is what "candidates" counts.
    expect(counts.candidates).toBe(1);
    // Nothing was dropped by a bound, so a truncated retrieval cannot hide behind a cap.
    expect(counts.truncated).toEqual({ "article-cap": 0, "run-cap": 0, "modify-cap": 0 });
  });

  it("offers a page that names the article by an alias, keeping the page's own spelling", () => {
    const target = article("vector-database", "Vector Database", ["Vector DB"]);
    const pages = [earlier("alpha", "Alpha", "We shipped a vector db last year.")];

    const candidates = collectCandidates([target], pages, tally());

    expect(candidates).toHaveLength(1);
    // The alias resolved the mention, and the text is VERBATIM: lowercase, as written.
    expect(candidates[0]?.text).toBe("vector db");
    expect(candidates[0]?.page.slug).toBe("alpha");
    expect(candidates[0]?.article.slug).toBe("vector-database");
  });
});
