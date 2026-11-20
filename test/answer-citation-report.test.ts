/**
 * Answer classification witnesses pin viewer precedence and normalized occurrence
 * order. Pending proposals never override retained pages or contribute aliases.
 *
 * The fixture carries TWO retained entries in the removed `queries` category on purpose.
 * A persisted answer manifest and the publication projection can still mint that identity
 * (`answer-types.ts:9-26`), so it is a record a real report holds — and R11 of
 * `odd/tasks/wiki-concepts-only.md` requires it to resolve to nothing.
 */
import { describe, expect, it } from "vitest";
import { classifyAnswerCitations } from "../packages/wiki/src/citations/answer-report.js";
import type { AnswerCitationIndex, RetainedCitationTarget } from "../packages/wiki/src/citations/answer-types.js";
import { resolveBareSlug } from "../packages/wiki/src/viewer/collect.js";

const retained: RetainedCitationTarget[] = [
  { id: "queries/alpha", pageDirectory: "queries", slug: "alpha" },
  { id: "concepts/alpha", pageDirectory: "concepts", slug: "alpha", aliases: ["Query Exact", "Alias Only"] },
  { id: "queries/query-exact", pageDirectory: "queries", slug: "query-exact", aliases: ["Alias Only", "Query Alias"] },
  { id: "concepts/second", pageDirectory: "concepts", slug: "second", aliases: ["Alias Only"] },
];

describe("classifyAnswerCitations — retained resolution precedence", () => {
  it("prefers retained resolution over pending and deduplicates targets", () => {
    const index: AnswerCitationIndex = { retained, pending: [{ target: "alpha", candidateId: "pending-alpha" }] };
    expect(classifyAnswerCitations("[[Alpha]] [[Alpha|label]]", index)).toEqual({
      version: 1, citations: [{ target: "alpha", status: "resolved", pageId: "concepts/alpha" }],
    });
  });

  it.each([
    ["alpha", "concepts/alpha"], ["alias-only", "concepts/alpha"],
  ])("preserves production precedence for %s", (target, pageId) => {
    expect(resolveBareSlug(target, retained)).toBe(pageId);
    expect(classifyAnswerCitations(`[[${target}]]`, { retained, pending: [] }).citations).toEqual([
      { target, status: "resolved", pageId },
    ]);
  });

  // R11: the two `queries` entries above name no page in this Stack, so every leg that
  // could reach one — qualified, bare exact, or declared alias — is `broken` and stays in
  // the count. The grounding decision is the production resolver
  // (`viewer/collect.ts:98`, `:110`, `:115`), not a filter inside the classifier.
  it.each([
    ["query-alias", "queries/query-exact"],
    ["queries/alpha", "queries/alpha"],
  ])("never resolves %s through the removed category", (target, phantomId) => {
    expect(retained.some((entry) => entry.id === phantomId)).toBe(true);
    expect(classifyAnswerCitations(`[[${target}]]`, { retained, pending: [] }).citations).toEqual([
      { target, status: "broken" },
    ]);
  });
});

describe("classifyAnswerCitations — occurrence order and empty reports", () => {
  it("keeps first occurrence order with sorted unique exact pending IDs", () => {
    const pending = [
      { target: "beta", candidateId: "z" }, { target: "beta", candidateId: "a" },
      { target: "beta", candidateId: "z" }, { target: "other", candidateId: "other" },
    ];
    expect(classifyAnswerCitations("[[Missing]] [[Beta]] [[Alpha]] [[beta]]", { retained, pending })).toEqual({
      version: 1, citations: [
        { target: "missing", status: "broken" },
        { target: "beta", status: "pending", candidateIds: ["a", "z"] },
        { target: "alpha", status: "resolved", pageId: "concepts/alpha" },
      ],
    });
  });

  it.each(["", "No citations", "`[[alpha]]` [See [[beta]]](https://example.com)"])("returns an empty report for %s", (body) => {
    expect(classifyAnswerCitations(body, { retained, pending: [] })).toEqual({ version: 1, citations: [] });
  });
});
