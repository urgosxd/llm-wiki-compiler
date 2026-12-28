/**
 * @file src/dimensions/wiki/prose-candidates-verifier.test.ts
 * @description Independent T6 verifier probes for the wiki side of the prose-contradiction port
 * (S2, Q6): the exact cited span and marker-stripped claim, the citation-support hash parity, an
 * unresolved citation yielding no candidate, the excluded-block repeat line and the change-set gate.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { buildProseCandidates, type ProseCandidateCorpus } from "./prose-candidates.js";

const NOTES = {
  filename: "notes.md",
  sourceIdentity: "https://prose.test/notes",
  content: "Title\nRetry limit is five\nRetries stop there\nend",
  contentHash: "hash-1",
};

function corpus(
  body: string,
  changeSet: ProseCandidateCorpus["changeSet"] = { scope: "all" },
): ProseCandidateCorpus {
  return {
    pages: [{ slug: "policy", body, sourceIdentity: "https://prose.test/policy" }],
    documents: [NOTES],
    changeSet,
  };
}

/** P1: the exact cited span, the stripped claim text and the citation-support hash. */
function exactSpanCase(): void {
  it("P1 recovers the exact cited span and strips markers from the claim", () => {
    const found = buildProseCandidates(
      corpus("The retry limit is three ^[notes.md:2-3].\n\nSecond prose paragraph."),
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      pageSlug: "policy",
      pageLine: 1,
      claimText: "The retry limit is three .",
      citedFile: "notes.md",
      citation: "notes.md:2-3",
      lineStart: 2,
      lineEnd: 3,
      spanText: "Retry limit is five\nRetries stop there",
      citedSourceIdentity: "https://prose.test/notes",
      contentHash: "hash-1",
    });
    const expectedHash = createHash("sha256")
      .update("The retry limit is three ." + "Retry limit is five\nRetries stop there")
      .digest("hex")
      .slice(0, 16);
    expect(found[0]?.claimHash).toBe(expectedHash);
  });
}

/** P2: unknown file, out-of-range span, bare marker and invalid ranges yield no candidate. */
function unresolvedCitationCase(): void {
  it("P2 unresolved citations yield no candidate (Q6)", () => {
    for (const body of [
      "Claim ^[missing.md:1-2].",
      "Claim ^[notes.md:2-99].",
      "Claim ^[notes.md].",
      "Claim ^[notes.md:3-2].",
      "Claim ^[notes.md:0-1].",
    ])
      expect(buildProseCandidates(corpus(body))).toHaveLength(0);
  });
}

/** P3: a claim repeated inside a fenced block never supplies the reported line. */
function excludedBlockRepeatCase(): void {
  it("P3 a repeat inside an excluded block never supplies the reported line", () => {
    const body = "```\nClaim text ^[notes.md:2-3].\n```\n\nClaim text ^[notes.md:2-3].\n";
    const found = buildProseCandidates(corpus(body));
    expect(found).toHaveLength(1);
    expect(found[0]?.pageLine).toBe(5);
  });
}

/** P4: the change-set gate narrows pages and `all` returns every page. */
function changeSetGateCase(): void {
  it("P4 the change-set gate narrows pages and `all` returns every page", () => {
    const c = corpus("Claim ^[notes.md:2-3].");
    expect(
      buildProseCandidates({ ...c, changeSet: { scope: "changed", pageSlugs: ["other"] } }),
    ).toHaveLength(0);
    expect(
      buildProseCandidates({ ...c, changeSet: { scope: "changed", pageSlugs: ["policy"] } }),
    ).toHaveLength(1);
  });
}

describe("verifier probes — S2 detector and citation anchoring", () => {
  exactSpanCase();
  unresolvedCitationCase();
  excludedBlockRepeatCase();
  changeSetGateCase();
});
