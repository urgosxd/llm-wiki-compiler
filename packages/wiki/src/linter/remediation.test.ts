/**
 * Behavioral pins for the per-finding remediation text (S9, T5). Every assertion is about the
 * pair of STRINGS a caller receives — that the two answer different questions, that neither
 * collapses back to the aggregate refusal sentence, and that the text names the finding it is
 * about rather than the report it came from.
 *
 * {@link INGEST_BLOCKED_BY_THREAT_MESSAGE} is imported rather than retyped: the whole point of the
 * negative assertions is that this module's text must never be that sentence, and a literal copy
 * here would stop being the same string the ingest actually throws.
 */
import { describe, expect, it } from "vitest";

import { INGEST_BLOCKED_BY_THREAT_MESSAGE } from "../dimensions/coordinator.js";
import { deriveLintFindingId, stampLintFindingIds } from "./finding-id.js";
import { remediationFor, remediationsFor, type FindingRemediation } from "./remediation.js";
import type { LintResult } from "./types.js";

const STACK = "stack-a";

/**
 * Every production rule id the linter emits, enumerated with
 * `grep -rn 'rule: "' packages/wiki/src/linter --include='*.ts'` plus the `*_RULE` constants those
 * sites name. Kept literal instead of discovered by scanning sources at run time: a new rule must
 * be able to ship on the DEFAULT text without reddening this suite (see the unknown-rule case),
 * while a table entry that regressed to the aggregate sentence must redden it.
 */
const PRODUCTION_RULE_IDS = [
  "broken-citation",
  "broken-wikilink",
  "contradicted-page",
  "duplicate-concept",
  "empty-page",
  "event-chain-broken",
  "event-store-corrupt",
  "event-store-full",
  "event-store-graph-dir",
  "event-store-private-dir",
  "event-store-symlink",
  "event-store-too-new",
  "event-store-torn",
  "excess-inferred-paragraphs",
  "journal-health",
  "low-confidence",
  "malformed-claim-citation",
  "missing-link",
  "missing-summary",
  "orphan-concept",
  "orphaned-page",
  "pending-embeddings",
  "pending-target",
  "quarantined-embeddings",
  "schema-cross-link-minimum",
  "stale-page",
] as const;

/** A finding of one rule, so each case varies exactly the field it names. */
const sampleFinding = (rule: string, overrides: Partial<LintResult> = {}): LintResult => ({
  rule,
  severity: "error",
  file: "wiki/concepts/alpha.md",
  message: `${rule} reported a defect`,
  line: 7,
  ...overrides,
});

/** The three properties S9 demands of any remediation text, asserted on one pair. */
const expectActionable = (remediation: FindingRemediation): void => {
  expect(remediation.whatIsWrong.length).toBeGreaterThan(0);
  expect(remediation.whatMustChange.length).toBeGreaterThan(0);
  expect(remediation.whatIsWrong).not.toBe(remediation.whatMustChange);
  expect(remediation.whatIsWrong).not.toContain(INGEST_BLOCKED_BY_THREAT_MESSAGE);
  expect(remediation.whatMustChange).not.toContain(INGEST_BLOCKED_BY_THREAT_MESSAGE);
};

describe("every shipped rule answers both questions", () => {
  it("gives each production rule two non-empty strings that differ", () => {
    for (const rule of PRODUCTION_RULE_IDS) {
      expectActionable(remediationFor("wf:0000000000000000", sampleFinding(rule)));
    }
  });

  it("keeps the finding id it was handed", () => {
    const remediation = remediationFor("wf:0123456789abcdef", sampleFinding("broken-wikilink"));
    expect(remediation.findingId).toBe("wf:0123456789abcdef");
  });
});

describe("a rule nobody has written yet still gets an answer", () => {
  it("falls back to actionable text instead of the aggregate refusal", () => {
    const remediation = remediationFor("wf:0000000000000001", sampleFinding("not-yet-written"));
    expectActionable(remediation);
    expect(remediation.whatMustChange).toContain("wiki/concepts/alpha.md");
  });
});

describe("one entry per finding, under the id the pending record stores", () => {
  it("matches the stamped ids of the report, in report order", () => {
    const findings = [
      sampleFinding("broken-wikilink", { line: 3 }),
      sampleFinding("missing-summary", { line: undefined }),
      sampleFinding("broken-wikilink", { line: 3 }),
    ];
    const remediations = remediationsFor(STACK, [...findings]);
    const stamped = stampLintFindingIds(STACK, findings);

    expect(remediations).toHaveLength(findings.length);
    expect(remediations.map((entry) => entry.findingId)).toEqual(stamped.map((entry) => entry.id));
  });

  it("gives two identical findings occurrence 0 and occurrence 1, as two entries", () => {
    const repeated = sampleFinding("broken-wikilink");
    const remediations = remediationsFor(STACK, [repeated, repeated]);

    expect(remediations).toHaveLength(2);
    expect(remediations[0]!.findingId).toBe(deriveLintFindingId(STACK, repeated, 0));
    expect(remediations[1]!.findingId).toBe(deriveLintFindingId(STACK, repeated, 1));
    expect(remediations[0]!.findingId).not.toBe(remediations[1]!.findingId);
  });
});

describe("the text is per finding, not per report", () => {
  it("names the file each finding is about while sharing the rule's guidance", () => {
    const alpha = remediationFor("wf:000000000000000a", sampleFinding("broken-wikilink"));
    const beta = remediationFor(
      "wf:000000000000000b",
      sampleFinding("broken-wikilink", { file: "wiki/concepts/beta.md", line: 42 }),
    );

    expect(alpha.whatIsWrong).toContain("wiki/concepts/alpha.md");
    expect(beta.whatIsWrong).toContain("wiki/concepts/beta.md");
    expect(alpha.whatIsWrong).toContain("wiki/concepts/alpha.md:7");
    expect(beta.whatIsWrong).toContain("wiki/concepts/beta.md:42");
    expect(alpha.whatIsWrong).not.toBe(beta.whatIsWrong);
    expect(alpha.whatMustChange).toBe(beta.whatMustChange);
  });
});
