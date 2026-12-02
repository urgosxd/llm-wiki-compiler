/**
 * @file test/services/ingest-job-finding-identity-fixture.test.ts
 * @description What a panel RECEIVES: the committed contradictions payload carries one identity per
 * finding, on both surfaces, and this suite asserts it from the artifact rather than from a run.
 *
 * ## Why this suite exists beside the live-record one
 *
 * `ingest-job-finding-identity.test.ts` proves the PRODUCER: a settled record carries the id on
 * `questions[]` and on `reported[]`, identically. This one proves the ARTIFACT a panel reads — the
 * frozen payload in `test/fixtures/`, loaded through its meta module, which validates every id on
 * load. A producer that agreed with itself while the committed sample said something else would pass
 * the first suite and fail this one.
 *
 * ## What it asserts, and what it deliberately does not
 *
 * Equality across the two surfaces by ID SETS — distinct ids, so this is a bijection and never a
 * merge — plus the two findings being genuinely distinct, plus every listed entry carrying the
 * member. No pairing by `rule`+`subject`+`message` anywhere: that heuristic is the defect.
 */
import { describe, expect, it } from "vitest";
import {
  CONTRADICTIONS_PAYLOAD,
  PROVENANCE,
} from "../fixtures/ingest-job-contradictions-payload.meta.js";

/** The placeholder a fabricated id would carry; no committed id may be this. */
const SENTINEL = "kgf:0000000000000000";

/** Two distinct judgements, so a fixture holding one twice cannot pass as coverage. */
const DISTINCT_FINDINGS = 2;

describe("the COMMITTED payload carries the identity on both surfaces", () => {
  it("names each finding with the same id on `questions[]` and `reported[]`", () => {
    const { questions, reported } = CONTRADICTIONS_PAYLOAD;
    const asked = questions.map((question) => question.findingId);
    const listed = reported.map((finding) => finding.findingId);

    expect(listed).toHaveLength(DISTINCT_FINDINGS);
    expect(asked).toHaveLength(DISTINCT_FINDINGS);
    // BIJECTION: the same id set on both surfaces, and two DIFFERENT ids within it.
    expect([...listed].sort()).toEqual([...asked].sort());
    expect(new Set(listed).size).toBe(DISTINCT_FINDINGS);
    // Real ids only: the minted shape, never the sentinel a fabricated entry would use.
    expect(listed.every((id) => /^kgf:[0-9a-f]{16}$/.test(String(id)) && id !== SENTINEL)).toBe(true);
    // The member is PRESENT on the listed entry, not merely declared optional.
    expect(Object.keys(reported[0] ?? {}).sort()).toEqual([
      "findingId",
      "message",
      "rule",
      "subject",
      "threat",
    ]);
  });

  it("declares `findingId` the only join key, and the sample content not real", () => {
    const id = PROVENANCE.find((entry) => entry.member.includes("findingId"));
    expect(id?.joinKeyUsableAcrossSurfaces).toBe(true);
    // A panel may pair the surfaces by id and must still not present the value as a live handle.
    expect(id?.panelMustTreatAsNotReal).toBe(true);
    // Nothing else may be a join key: content pairing is the heuristic this wire change removes.
    expect(PROVENANCE.filter((entry) => entry.joinKeyUsableAcrossSurfaces)).toHaveLength(1);
  });
});
