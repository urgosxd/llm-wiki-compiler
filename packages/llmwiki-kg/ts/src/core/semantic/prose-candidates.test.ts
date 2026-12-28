/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/prose-candidates.test.ts
 * @description The KG side of the prose-candidates port: pairs arrive at the semantic engine's
 * caller deduped by `claimHash`, cache keys carry the cited document's content hash and the model,
 * and the finding identity tuple is the one `deriveFindingId` folds into `kgf:<16hex>`.
 *
 * WHY THESE THREE FACTS ARE PINNED AND NOT LEFT TO TYPES. Dedupe is what keeps one vendor call per
 * pair instead of one per page occurrence; a cache key that missed any of its three parts would
 * serve one claim's verdict to another claim, another model, or another version of the source; and
 * the identity tuple is load-bearing for accept/resolve, because a reader holding only the finding
 * id must be able to recompute it. All three are deterministic string decisions, so they are
 * measured here without a database and without any client.
 */
import { describe, expect, it } from "vitest";

import type { ProseCandidate } from "@repo/foundation/prose-candidates-port";
import {
  PROSE_CONTRADICTION_CLASS,
  PROSE_CONTRADICTION_RULE,
  acceptProseCandidates,
  proseCandidateCacheKey,
  proseCandidatePairs,
  proseFindingIdentity,
  proseFindingSubject,
} from "./prose-candidates.js";

/**
 * One candidate as the wiki reader emits it.
 *
 * @param overrides - Fields this case changes.
 * @returns The candidate fixture.
 */
function candidate(overrides: Partial<ProseCandidate> = {}): ProseCandidate {
  return {
    pageSlug: "policy",
    pageLine: 7,
    pageSourceIdentity: "https://prose.test/policy",
    claimText: "The rule holds.",
    claimHash: "b023d6f70e6d62a4",
    citedFile: "notes.md",
    citation: "notes.md:5-6",
    lineStart: 5,
    lineEnd: 6,
    spanText: "alpha\nbeta",
    citedSourceIdentity: "https://prose.test/notes",
    contentHash: "hash-notes",
    ...overrides,
  };
}

describe("proseCandidatePairs", () => {
  it("dedupes by claimHash and keeps every page occurrence in input order", () => {
    const first = candidate();
    const twin = candidate({ pageSlug: "other", pageLine: 2 });
    const different = candidate({ claimHash: "512a0675c613f12f", lineStart: 7, lineEnd: 7 });

    expect(proseCandidatePairs([first, different, twin])).toEqual([
      { claimHash: "b023d6f70e6d62a4", candidate: first, occurrences: [first, twin] },
      { claimHash: "512a0675c613f12f", candidate: different, occurrences: [different] },
    ]);
  });

  it("answers an empty list for no candidates", () => {
    expect(proseCandidatePairs([])).toEqual([]);
  });
});

describe("proseCandidateCacheKey", () => {
  it("keys on claimHash, contentHash and model together", () => {
    const base = candidate();
    const key = proseCandidateCacheKey(base, "jev-latest");

    expect(key).toMatch(/^[0-9a-f]{16}$/);
    expect(proseCandidateCacheKey(base, "jev-latest")).toBe(key);
    expect(proseCandidateCacheKey(base, "jev-next")).not.toBe(key);
    expect(proseCandidateCacheKey(candidate({ contentHash: "hash-other" }), "jev-latest")).not.toBe(key);
    expect(
      proseCandidateCacheKey(candidate({ claimHash: "512a0675c613f12f" }), "jev-latest"),
    ).not.toBe(key);
  });

  it("pins the digest of the material tuple", () => {
    expect(proseCandidateCacheKey(candidate(), "jev-latest")).toBe("695e6ea391f8f41a");
  });
});

describe("proseFindingIdentity", () => {
  it("builds the prose identity tuple from the candidate", () => {
    expect(proseFindingIdentity(candidate())).toEqual({
      rule: "prose-contradiction",
      class: "prose",
      pageSlug: "policy",
      pageLine: 7,
      citedFile: "notes.md",
      lineStart: 5,
      lineEnd: 6,
      claimHash: "b023d6f70e6d62a4",
    });
    expect(PROSE_CONTRADICTION_RULE).toBe("prose-contradiction");
    expect(PROSE_CONTRADICTION_CLASS).toBe("prose");
  });

  it("serialises the subject as the canonical tuple and moves with the page line", () => {
    const identity = proseFindingIdentity(candidate());

    expect(proseFindingSubject(identity)).toBe('["policy",7,"notes.md",5,6,"b023d6f70e6d62a4"]');
    expect(proseFindingSubject(proseFindingIdentity(candidate({ pageLine: 8 })))).not.toBe(
      proseFindingSubject(identity),
    );
  });
});

describe("acceptProseCandidates", () => {
  it("hands the engine's caller the stack id and deduped pairs", () => {
    const first = candidate();
    const twin = candidate({ pageSlug: "other", pageLine: 2 });
    const acceptance = acceptProseCandidates("stack-1", [first, twin]);

    expect(acceptance.stackId).toBe("stack-1");
    expect(acceptance.pairs).toHaveLength(1);
    expect(acceptance.pairs[0]?.occurrences).toEqual([first, twin]);
  });
});
