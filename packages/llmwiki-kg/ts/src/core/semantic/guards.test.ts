/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/guards.test.ts
 * @description The deterministic guards over the structured claim fields (S4–S7).
 *
 * WHY THIS FILE EXISTS. A JEV answer is one opinion, and S8 says the final decision
 * must not rest on a single JEV output. Some relations are not opinions at all: two
 * claims whose `modality:polarity` pair the opposition table lists contradict each
 * other by structure, and a differing environment means neither refutes the other
 * whatever a model answers. Every test asserts the WHOLE verdict object — kind,
 * classification and basis — because a verdict with the right classification for the
 * wrong reason is one a later policy would trust for the wrong thing.
 *
 * WHY S5 NEEDS SEVERAL TESTS. `possible` against `prohibited` is not a contradiction,
 * while optional use is compatible with not requiring: opposite outcomes. The
 * compatibility one is pinned both with a shared predicate and with S5's two literal
 * predicates, and the tension stays OPEN. Pinning every direction is what keeps a
 * later "not opposed, therefore compatible" refactor from passing unnoticed.
 */

import { describe, expect, it } from "vitest";

import {
  COMPATIBLE_MODALITY_POLARITY_PAIRS,
  evaluateSemanticGuards,
  OPPOSED_MODALITY_POLARITY_PAIRS,
} from "./guards.js";
import type { SemanticClaim } from "./types.js";

/**
 * A claim with every field filled, so each test overrides exactly the field its rule
 * is about and no test passes because of a default it did not name.
 *
 * @param overrides - The fields this test varies.
 * @returns A complete claim.
 */
function claim(overrides: Partial<SemanticClaim> = {}): SemanticClaim {
  return {
    id: "claim-a",
    subjectId: "auth-service",
    predicate: "requires",
    objectId: "redis",
    statement: "AuthService requires Redis in production",
    polarity: "positive",
    modality: "required",
    context: { domainId: "infrastructure", environment: "production" },
    provenance: { sourceId: "source-1" },
    ...overrides,
  };
}

describe("evaluateSemanticGuards: polarity (S4)", () => {
  it("decides a direct contradiction on opposite polarity with everything else equal", () => {
    const positive = claim();
    const negative = claim({
      id: "claim-b",
      statement: "AuthService does not require Redis in production",
      polarity: "negative",
    });

    const verdict = evaluateSemanticGuards({ claimA: positive, claimB: negative });

    expect(verdict).toEqual({
      kind: "decided",
      classification: "direct_contradiction",
      basis: "opposed_polarity",
    });
  });

  it("decides the same verdict when the caller names the claims in the other order", () => {
    const positive = claim();
    const negative = claim({ id: "claim-b", polarity: "negative", statement: "AuthService does not require Redis" });

    expect(evaluateSemanticGuards({ claimA: negative, claimB: positive })).toEqual(
      evaluateSemanticGuards({ claimA: positive, claimB: negative }),
    );
  });
});

describe("evaluateSemanticGuards: modality (S5)", () => {
  it("decides `possible` against a negated `required` compatible, not a contradiction", () => {
    // S5 verbatim: "AuthService may use Redis" vs "AuthService does not require
    // Redis" is NOT a contradiction, and S5's own words are that "optional use is
    // compatible with not requiring" — so this pair is decided COMPATIBLE from the
    // compatibility table, not left open. This is the pair a naive similarity check
    // calls a contradiction because the two statements read alike.
    //
    // The statements stay quoted as the human wrote them: they are the text a reader
    // of the explanation sees. The guard reads the fields, and S5 encodes "does not
    // require R" as `required` with `polarity: negative` over the same predicate.
    const mayUse = claim({
      statement: "AuthService may use Redis",
      predicate: "requires",
      polarity: "positive",
      modality: "possible",
      context: { domainId: "infrastructure" },
    });
    const doesNotRequire = claim({
      id: "claim-b",
      statement: "AuthService does not require Redis",
      predicate: "requires",
      polarity: "negative",
      modality: "required",
      context: { domainId: "infrastructure" },
    });

    const verdict = evaluateSemanticGuards({ claimA: mayUse, claimB: doesNotRequire });

    expect(verdict).not.toEqual({
      kind: "decided",
      classification: "direct_contradiction",
      basis: "opposed_polarity",
    });
    expect(verdict).toEqual({ kind: "decided", classification: "compatible", basis: "compatible_modality" });
  });

  it("decides S5's two literal sentences compatible even though their predicates differ", () => {
    // S5's sentences field for field: "AuthService may use Redis" uses the predicate
    // `use`, "AuthService does not require Redis" uses `require`. Compatibility comes
    // from the modality pair, not from a shared predicate — otherwise S5's guarantee
    // rides on how the caller modelled the claim, the fragility S5 exists to rule out.
    const mayUse = claim({ predicate: "use", modality: "possible", context: { domainId: "infrastructure" } });
    const doesNotRequire = claim({
      id: "claim-b",
      predicate: "require",
      polarity: "negative",
      modality: "required",
      context: { domainId: "infrastructure" },
    });

    expect(evaluateSemanticGuards({ claimA: mayUse, claimB: doesNotRequire })).toEqual({
      kind: "decided",
      classification: "compatible",
      basis: "compatible_modality",
    });
  });

  it("keeps two object-less claims open, never deciding them compatible (S2, S5)", () => {
    // An ABSENT object is not a SHARED object: S2 makes `objectId` optional, and two
    // claims that name no object are not known to be about the same thing. Falling
    // through to the judgement is the conservative direction — `open` asks for review,
    // while a `compatible` granted on two absences suppresses a real conflict.
    // `exactOptionalPropertyTypes` refuses an explicit `undefined`, so the field is
    // omitted rather than set.
    const { objectId: _namedA, ...mayUse } = claim({ predicate: "use", modality: "possible" });
    const { objectId: _namedB, ...doesNotRequire } = claim({
      id: "claim-b", predicate: "require", polarity: "negative", modality: "required",
    });

    expect(evaluateSemanticGuards({ claimA: mayUse, claimB: doesNotRequire })).toEqual({ kind: "open", excluded: [], basis: "unsettled" });
  });

  it("stays open for S5's modality pair when the subjects differ", () => {
    // Not "this modality pair is compatible, full stop": compatibility is asserted
    // about one subject, object and context, so two subjects stay open.
    const mayUse = claim({ predicate: "use", modality: "possible", context: { domainId: "infrastructure" } });
    const otherSubject = claim({
      id: "claim-b",
      subjectId: "billing-service",
      predicate: "require",
      polarity: "negative",
      modality: "required",
      context: { domainId: "infrastructure" },
    });

    expect(evaluateSemanticGuards({ claimA: mayUse, claimB: otherSubject })).toEqual({
      kind: "open",
      excluded: [],
      basis: "unsettled",
    });
  });

  it("never decides a contradiction for `possible` against `prohibited`", () => {
    const mayUse = claim({
      statement: "AuthService may use Redis",
      predicate: "use",
      polarity: "positive",
      modality: "possible",
      context: { domainId: "infrastructure" },
    });
    const prohibited = claim({
      id: "claim-b",
      statement: "AuthService is prohibited from using Redis",
      predicate: "use",
      polarity: "positive",
      modality: "prohibited",
      context: { domainId: "infrastructure" },
    });

    const verdict = evaluateSemanticGuards({ claimA: mayUse, claimB: prohibited });

    // A permission against a prohibition is a genuine tension: not a contradiction
    // the fields can prove, and certainly not compatible. It stays open for JEV.
    expect(verdict).not.toEqual({
      kind: "decided",
      classification: "direct_contradiction",
      basis: "opposed_polarity",
    });
    expect(verdict).toEqual({ kind: "open", excluded: [], basis: "unsettled" });
  });

  it("declares no opposite for `possible` in the exported opposition table", () => {
    // Absence from the table must mean "no contradiction asserted", never
    // "contradiction", so a single `possible` entry would be a silent reversal.
    for (const [left, right] of OPPOSED_MODALITY_POLARITY_PAIRS) {
      expect(left.startsWith("possible:")).toBe(false);
      expect(right.startsWith("possible:")).toBe(false);
    }
  });

  it("declares no compatibility for a prohibition, so tension is never decided compatible", () => {
    // The failure this catches: reading "not opposed" as "therefore compatible".
    // `prohibited:positive` is opposed to nothing that would make it compatible, and
    // a permission against a prohibition has to stay open rather than be blessed.
    for (const [left, right] of COMPATIBLE_MODALITY_POLARITY_PAIRS) {
      expect(left.startsWith("prohibited:")).toBe(false);
      expect(right.startsWith("prohibited:")).toBe(false);
    }
  });
});

describe("evaluateSemanticGuards: opposed modality pairs (S4, S5)", () => {
  it("decides a contradiction for `required` against `prohibited` on the same polarity", () => {
    // "must use" against "must not use": the table lists this pair and its keys carry
    // polarity, so a second polarity test made the entry unreachable.
    const required = claim();
    const prohibited = claim({ id: "claim-b", modality: "prohibited" });

    expect(evaluateSemanticGuards({ claimA: required, claimB: prohibited })).toEqual({
      kind: "decided",
      classification: "direct_contradiction",
      basis: "opposed_polarity",
    });
  });

  it("decides a contradiction for `asserted` against `prohibited` on the same polarity", () => {
    // Held to be true and forbidden: the table's other same-polarity entry.
    const asserted = claim({ modality: "asserted" });
    const prohibited = claim({ id: "claim-b", modality: "prohibited" });

    expect(evaluateSemanticGuards({ claimA: asserted, claimB: prohibited })).toEqual({
      kind: "decided",
      classification: "direct_contradiction",
      basis: "opposed_polarity",
    });
  });

  it("keeps a permission against a prohibition open, so the rule never swallows it", () => {
    // Over-reach guard: same subject, object and context with differing polarity — a
    // compatibility rule widened to "not opposed" would decide this compatible.
    const mayUse = claim({ predicate: "use", modality: "possible", context: { domainId: "infrastructure" } });
    const prohibited = claim({
      id: "claim-b",
      predicate: "use",
      modality: "prohibited",
      context: { domainId: "infrastructure" },
    });

    expect(evaluateSemanticGuards({ claimA: mayUse, claimB: prohibited })).toEqual({
      kind: "open",
      excluded: [],
      basis: "unsettled",
    });
  });

  it("decides the same verdict whichever claim of a same-polarity opposition is named first", () => {
    // Every rule is symmetric, so a same-polarity entry has to be too.
    const required = claim({ modality: "required" });
    const prohibited = claim({ id: "claim-b", modality: "prohibited" });

    expect(evaluateSemanticGuards({ claimA: prohibited, claimB: required })).toEqual(
      evaluateSemanticGuards({ claimA: required, claimB: prohibited }),
    );
  });
});

describe("evaluateSemanticGuards: context and time (S6)", () => {
  it("outranks opposite polarity when the environment differs (S6a)", () => {
    // S6a is the test that proves opposite polarity cannot outrank context: the pair
    // below IS the S4 contradiction until the environments separate.
    const production = claim();
    const staging = claim({
      id: "claim-b",
      statement: "AuthService does not require Redis in staging",
      polarity: "negative",
      context: { domainId: "infrastructure", environment: "staging" },
    });

    const verdict = evaluateSemanticGuards({ claimA: production, claimB: staging });

    expect(verdict).toEqual({
      kind: "decided",
      classification: "context_mismatch",
      basis: "context_divergence",
    });
    expect(verdict).not.toEqual({
      kind: "decided",
      classification: "direct_contradiction",
      basis: "opposed_polarity",
    });
  });

  it("decides a temporal change, not a contradiction, when only the validity window differs (S6b)", () => {
    const earlier = claim({
      context: { domainId: "infrastructure", environment: "production", validFrom: "2024-01-01" },
    });
    const later = claim({
      id: "claim-b",
      statement: "AuthService does not require Redis in production",
      polarity: "negative",
      context: { domainId: "infrastructure", environment: "production", validFrom: "2024-06-01" },
    });

    const verdict = evaluateSemanticGuards({ claimA: earlier, claimB: later });

    expect(verdict).toEqual({
      kind: "decided",
      classification: "temporal_change",
      basis: "temporal_divergence",
    });
    expect(verdict).not.toEqual({
      kind: "decided",
      classification: "direct_contradiction",
      basis: "opposed_polarity",
    });
  });

  it("decides a context mismatch when the domain or the version differs (S6c)", () => {
    const negative = claim({
      id: "claim-b",
      statement: "AuthService does not require Redis in production",
      polarity: "negative",
    });

    expect(
      evaluateSemanticGuards({
        claimA: claim(),
        claimB: claim({ ...negative, context: { domainId: "security", environment: "production" } }),
      }),
    ).toEqual({ kind: "decided", classification: "context_mismatch", basis: "context_divergence" });

    expect(
      evaluateSemanticGuards({
        claimA: claim({ context: { domainId: "infrastructure", environment: "production", version: "v1" } }),
        claimB: claim({
          ...negative,
          context: { domainId: "infrastructure", environment: "production", version: "v2" },
        }),
      }),
    ).toEqual({ kind: "decided", classification: "context_mismatch", basis: "context_divergence" });
  });
});

describe("evaluateSemanticGuards: two different objects (S7)", () => {
  const postgres = claim({
    statement: "AuthService uses PostgreSQL",
    predicate: "uses",
    objectId: "postgresql",
    modality: "asserted",
  });
  const redis = claim({
    id: "claim-b",
    statement: "AuthService uses Redis",
    predicate: "uses",
    objectId: "redis",
    modality: "asserted",
  });

  it("decides compatibility for two objects under one subject and predicate", () => {
    // The human's example: `uses PostgreSQL` / `uses Redis` is compatible.
    expect(evaluateSemanticGuards({ claimA: postgres, claimB: redis })).toEqual({
      kind: "decided",
      classification: "compatible",
      basis: "distinct_object",
    });
  });

  it("opens the pair and excludes the compatible readings when a source asserts exclusivity", () => {
    // Guards never invent exclusivity: only the caller's retrieved source can assert
    // it, and when it does the pair is not compatibility by structure any more.
    expect(evaluateSemanticGuards({ claimA: postgres, claimB: redis, exclusivePredicates: ["uses"] })).toEqual({
      kind: "open",
      excluded: ["compatible", "equivalent"],
      basis: "exclusive_predicate",
    });
  });
});

describe("evaluateSemanticGuards: nothing decided out of nothing", () => {
  it("opens a pair of identical claims instead of deciding a contradiction", () => {
    const first = claim();
    const second = claim({ id: "claim-b" });

    expect(evaluateSemanticGuards({ claimA: first, claimB: second })).toEqual({
      kind: "open",
      excluded: [],
      basis: "unsettled",
    });
  });
});
