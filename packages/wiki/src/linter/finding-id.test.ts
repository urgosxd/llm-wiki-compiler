/**
 * Behavioral pins for the wiki finding identity (S6): `wf:` plus sixteen hex characters of the
 * sha256 over a finding's own content. Every assertion here is about the STRING a caller receives
 * — its shape, and which other strings it is equal to — never about hashing internals.
 */
import { describe, expect, it } from "vitest";

import {
  LINT_FINDING_ID_HEX_LENGTH,
  LINT_FINDING_ID_PREFIX,
  deriveLintFindingId,
  stampLintFindingIds,
} from "./finding-id.js";
import type { LintResult } from "./types.js";

const STACK = "stack-a";

/** A finding whose content is fixed, so each case varies exactly the field it names. */
const baseFinding = (overrides: Partial<LintResult> = {}): LintResult => ({
  rule: "missing-link",
  severity: "warning",
  file: "concepts/a.md",
  message: "wikilink target does not resolve",
  line: 12,
  ...overrides,
});

/** The single id a one-finding report stamps. */
const onlyId = (finding: LintResult, stackId: string = STACK): string => {
  const stamped = stampLintFindingIds(stackId, [finding]);
  expect(stamped).toHaveLength(1);
  return stamped[0]!.id;
};

describe("a finding's id is stable across runs", () => {
  it("hands the same id to the same finding reported twice", () => {
    const first = onlyId(baseFinding());
    const second = onlyId(baseFinding());
    expect(second).toBe(first);
  });
});

describe("the id names the finding's content", () => {
  it("changes when the message changes", () => {
    const original = onlyId(baseFinding());
    const changed = onlyId(baseFinding({ message: "wikilink target resolves to a missing page" }));
    expect(changed).not.toBe(original);
  });

  it("changes when the report belongs to another stack", () => {
    const here = onlyId(baseFinding());
    const elsewhere = onlyId(baseFinding(), "stack-b");
    expect(elsewhere).not.toBe(here);
  });
});

describe("threat is deliberately outside the identity", () => {
  it("keeps the same id when an otherwise identical finding overrides its threat", () => {
    const plain = onlyId(baseFinding());
    const blocking = onlyId(baseFinding({ threat: "HIGH" }));
    expect(blocking).toBe(plain);
  });
});

describe("two content-identical findings get two ids", () => {
  it("distinguishes them by occurrence and keeps the first id on a repeated report", () => {
    const report = () => stampLintFindingIds(STACK, [baseFinding(), baseFinding()]);
    const [first, second] = report();
    expect(first!.id).not.toBe(second!.id);
    expect(first!.rule).toBe("missing-link");
    expect(report()[0]!.id).toBe(first!.id);
  });
});

describe("the id is recognisable out of context", () => {
  it("is the wf: prefix plus sixteen lowercase hex characters", () => {
    expect(onlyId(baseFinding())).toMatch(/^wf:[0-9a-f]{16}$/);
  });

  it("keeps the exported prefix and digest length the id is built from", () => {
    expect(LINT_FINDING_ID_PREFIX).toBe("wf:");
    expect(LINT_FINDING_ID_HEX_LENGTH).toBe(16);
    expect(onlyId(baseFinding())).toHaveLength(
      LINT_FINDING_ID_PREFIX.length + LINT_FINDING_ID_HEX_LENGTH,
    );
  });
});

describe("a reader can recompute an id from the report alone", () => {
  it("derives the id the stamp gave, and splits a duplicate pair by occurrence", () => {
    const finding = baseFinding();
    const [first, second] = stampLintFindingIds(STACK, [finding, finding]);
    expect(deriveLintFindingId(STACK, finding, 0)).toBe(first!.id);
    expect(deriveLintFindingId(STACK, finding, 1)).toBe(second!.id);
    expect(deriveLintFindingId(STACK, finding, 0)).not.toBe(second!.id);
  });
});

describe("a finding that names no contradiction keys on its own content (S1)", () => {
  it("keeps the exact key the base tree derived, byte for byte", () => {
    const finding: LintResult = {
      rule: "broken-link",
      severity: "error",
      file: "concepts/a.md",
      message: "broken link: b",
      line: 7,
    };

    // A golden, not a relational assertion: this is the value the wiki wrote into live
    // `acceptances.json` rows before the never-produced `contradiction` field was removed, so a
    // different byte here would silently re-report findings a human already justified.
    expect(deriveLintFindingId("stack-1", finding, 0)).toBe("wf:9324adcd4d389ae0");
  });
});
