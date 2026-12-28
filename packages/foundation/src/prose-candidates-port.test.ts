/**
 * @file packages/foundation/src/prose-candidates-port.test.ts
 * @description The prose-candidates seam's two runtime guarantees: absence resolves to the named
 * no-op default instead of a refusal, and the pair fingerprint the wiki reader mints is the one
 * the KG side dedupes on.
 *
 * WHY THIS FILE EXISTS. The seam is mostly types, and the compiler checks those elsewhere. Two
 * facts no type can carry are the ones pinned here: a deployment with no wiki corpus must receive
 * an empty candidate list rather than a crash (the `noWikiCorpus` precedent, not the loud
 * `requireDimensionsPort` refusal), and `claimHash` must be derived from exactly
 * `claimText + spanText` in one place, because the KG side dedupes on the string the wiki side
 * minted and a second spelling would pay for the same pair twice.
 */
import { describe, expect, it } from "vitest";

import {
  noProseCandidates,
  proseCandidateClaimHash,
  resolveProseCandidatesPort,
} from "./prose-candidates-port.js";
import type { ProseCandidatesPort, ProseCandidatesRequest } from "./prose-candidates-port.js";

/**
 * One request carrying both required halves: the Stack and the change-set gate.
 *
 * @param changeSet - The gate the caller states.
 * @returns The request.
 */
function request(changeSet: ProseCandidatesRequest["changeSet"]): ProseCandidatesRequest {
  return { stackId: "3f2b1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d", changeSet };
}

describe("prose candidates absence default", () => {
  it("resolves to no candidates for the whole-corpus gate", async () => {
    expect(await resolveProseCandidatesPort(undefined).read(request({ scope: "all" }))).toEqual([]);
  });

  it("resolves to no candidates for a changed-page gate", async () => {
    const port = resolveProseCandidatesPort(undefined);
    expect(await port.read(request({ scope: "changed", pageSlugs: ["policy"] }))).toEqual([]);
  });

  it("is the named no-op default, not a refusal", () => {
    expect(resolveProseCandidatesPort(undefined)).toBe(noProseCandidates);
  });

  it("returns a supplied port unchanged", () => {
    const supplied: ProseCandidatesPort = { read: () => Promise.resolve([]) };
    expect(resolveProseCandidatesPort(supplied)).toBe(supplied);
  });
});

describe("proseCandidateClaimHash", () => {
  it("is the sixteen-hex sha256 of claimText + spanText, pinned", () => {
    expect(proseCandidateClaimHash("The rule holds.", "alpha\nbeta")).toBe("b023d6f70e6d62a4");
    expect(proseCandidateClaimHash("The rule holds.", "alpha\ngamma")).toBe("512a0675c613f12f");
  });

  it("is lowercase sixteen-hex and moves when either half moves", () => {
    const hash = proseCandidateClaimHash("The rule holds.", "alpha\nbeta");
    expect(hash).toMatch(/^[0-9a-f]{16}$/);
    expect(proseCandidateClaimHash("The rule holds!", "alpha\nbeta")).not.toBe(hash);
    expect(proseCandidateClaimHash("The rule holds.", "alpha\nbeta\n")).not.toBe(hash);
  });
});
