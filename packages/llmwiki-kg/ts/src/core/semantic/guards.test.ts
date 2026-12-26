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
 * WHY S5 NEEDS SEVERAL DESCRIBES. `possible` against `prohibited` is not a
 * contradiction, while optional use is compatible with not requiring: opposite
 * outcomes. The compatibility one is pinned both with a shared predicate and with S5's
 * two literal predicates, and the tension stays OPEN. Pinning every direction is what
 * keeps a later "not opposed, therefore compatible" refactor from passing unnoticed.
 * Each describe below therefore holds ONE direction of that argument, and no describe
 * mixes the compatible reading with the tension one: a single block made the two
 * indistinguishable to a reader skimming for which case failed.
 *
 * The shared claim builder lives in `semantic-test-fixtures.ts`, so a change to the S2
 * vocabulary reaches every file at once instead of leaving three private copies that
 * disagree silently.
 */

import { describe, expect, it } from "vitest";

import {
  COMPATIBLE_MODALITY_POLARITY_PAIRS,
  evaluateSemanticGuards,
  OPPOSED_MODALITY_POLARITY_PAIRS,
} from "./guards.js";
import { semanticClaim } from "./semantic-test-fixtures.js";

/** One direction of the reversal the CU-01 probe measured: `activo PRECEDES firma`. */
const precedesForward = semanticClaim({
  id: "claim-a",
  subjectId: "activo",
  predicate: "PRECEDES",
  objectId: "firma",
  statement: "activo PRECEDES firma",
  modality: "asserted",
});

/** The other direction of the same unordered endpoint pair: `firma PRECEDES activo`. */
const precedesReverse = semanticClaim({
  id: "claim-b",
  subjectId: "firma",
  predicate: "PRECEDES",
  objectId: "activo",
  statement: "firma PRECEDES activo",
  modality: "asserted",
  provenance: { sourceId: "source-2" },
});

describe("evaluateSemanticGuards: polarity (S4)", () => {
  it("decides a direct contradiction on opposite polarity with everything else equal", () => {
    const positive = semanticClaim();
    const negative = semanticClaim({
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
    const positive = semanticClaim();
    const negative = semanticClaim({ id: "claim-b", polarity: "negative", statement: "AuthService does not require Redis" });

    expect(evaluateSemanticGuards({ claimA: negative, claimB: positive })).toEqual(
      evaluateSemanticGuards({ claimA: positive, claimB: negative }),
    );
  });
});

describe("evaluateSemanticGuards: a permission against a negation is compatible (S5)", () => {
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
    const mayUse = semanticClaim({
      statement: "AuthService may use Redis",
      predicate: "requires",
      polarity: "positive",
      modality: "possible",
      context: { domainId: "infrastructure" },
    });
    const doesNotRequire = semanticClaim({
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
});

describe("evaluateSemanticGuards: S5 compatibility never rides on a shared predicate", () => {
  it("decides S5's two literal sentences compatible even though their predicates differ", () => {
    // S5's sentences field for field: "AuthService may use Redis" uses the predicate
    // `use`, "AuthService does not require Redis" uses `require`. Compatibility comes
    // from the modality pair, not from a shared predicate — otherwise S5's guarantee
    // rides on how the caller modelled the claim, the fragility S5 exists to rule out.
    const mayUse = semanticClaim({ predicate: "use", modality: "possible", context: { domainId: "infrastructure" } });
    const doesNotRequire = semanticClaim({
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
    const { objectId: _namedA, ...mayUse } = semanticClaim({ predicate: "use", modality: "possible" });
    const { objectId: _namedB, ...doesNotRequire } = semanticClaim({
      id: "claim-b", predicate: "require", polarity: "negative", modality: "required",
    });

    expect(evaluateSemanticGuards({ claimA: mayUse, claimB: doesNotRequire })).toEqual({ kind: "open", excluded: [], basis: "unsettled" });
  });
});

describe("evaluateSemanticGuards: S5 compatibility is asserted about one subject", () => {
  it("stays open for S5's modality pair when the subjects differ", () => {
    // Not "this modality pair is compatible, full stop": compatibility is asserted
    // about one subject, object and context, so two subjects stay open.
    const mayUse = semanticClaim({ predicate: "use", modality: "possible", context: { domainId: "infrastructure" } });
    const otherSubject = semanticClaim({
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
});

describe("evaluateSemanticGuards: a permission against a prohibition stays open (S5)", () => {
  it("never decides a contradiction for `possible` against `prohibited`", () => {
    const mayUse = semanticClaim({
      statement: "AuthService may use Redis",
      predicate: "use",
      polarity: "positive",
      modality: "possible",
      context: { domainId: "infrastructure" },
    });
    const prohibited = semanticClaim({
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
});

describe("evaluateSemanticGuards: the exported modality tables mean only what they list", () => {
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

describe("evaluateSemanticGuards: same-polarity oppositions (S4, S5)", () => {
  it("decides a contradiction for `required` against `prohibited` on the same polarity", () => {
    // "must use" against "must not use": the table lists this pair and its keys carry
    // polarity, so a second polarity test made the entry unreachable.
    const required = semanticClaim();
    const prohibited = semanticClaim({ id: "claim-b", modality: "prohibited" });

    expect(evaluateSemanticGuards({ claimA: required, claimB: prohibited })).toEqual({
      kind: "decided",
      classification: "direct_contradiction",
      basis: "opposed_polarity",
    });
  });

  it("decides a contradiction for `asserted` against `prohibited` on the same polarity", () => {
    // Held to be true and forbidden: the table's other same-polarity entry.
    const asserted = semanticClaim({ modality: "asserted" });
    const prohibited = semanticClaim({ id: "claim-b", modality: "prohibited" });

    expect(evaluateSemanticGuards({ claimA: asserted, claimB: prohibited })).toEqual({
      kind: "decided",
      classification: "direct_contradiction",
      basis: "opposed_polarity",
    });
  });
});

describe("evaluateSemanticGuards: over-reach and symmetry (S4, S5)", () => {
  it("keeps a permission against a prohibition open, so the rule never swallows it", () => {
    // Over-reach guard: same subject, object and context with differing polarity — a
    // compatibility rule widened to "not opposed" would decide this compatible.
    const mayUse = semanticClaim({ predicate: "use", modality: "possible", context: { domainId: "infrastructure" } });
    const prohibited = semanticClaim({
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
    const required = semanticClaim({ modality: "required" });
    const prohibited = semanticClaim({ id: "claim-b", modality: "prohibited" });

    expect(evaluateSemanticGuards({ claimA: prohibited, claimB: required })).toEqual(
      evaluateSemanticGuards({ claimA: required, claimB: prohibited }),
    );
  });
});

describe("evaluateSemanticGuards: the environment separates the pair (S6a)", () => {
  it("outranks opposite polarity when the environment differs", () => {
    // S6a is the test that proves opposite polarity cannot outrank context: the pair
    // below IS the S4 contradiction until the environments separate.
    const production = semanticClaim();
    const staging = semanticClaim({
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
});

describe("evaluateSemanticGuards: only the validity window differs (S6b)", () => {
  it("decides a temporal change, not a contradiction, when only the validity window differs", () => {
    const earlier = semanticClaim({
      context: { domainId: "infrastructure", environment: "production", validFrom: "2024-01-01" },
    });
    const later = semanticClaim({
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
});

describe("evaluateSemanticGuards: the domain and the version (S6c)", () => {
  it("decides a context mismatch when the domain or the version differs", () => {
    const negative = semanticClaim({
      id: "claim-b",
      statement: "AuthService does not require Redis in production",
      polarity: "negative",
    });

    expect(
      evaluateSemanticGuards({
        claimA: semanticClaim(),
        claimB: semanticClaim({ ...negative, context: { domainId: "security", environment: "production" } }),
      }),
    ).toEqual({ kind: "decided", classification: "context_mismatch", basis: "context_divergence" });

    expect(
      evaluateSemanticGuards({
        claimA: semanticClaim({ context: { domainId: "infrastructure", environment: "production", version: "v1" } }),
        claimB: semanticClaim({
          ...negative,
          context: { domainId: "infrastructure", environment: "production", version: "v2" },
        }),
      }),
    ).toEqual({ kind: "decided", classification: "context_mismatch", basis: "context_divergence" });
  });
});

describe("evaluateSemanticGuards: two different objects (S7)", () => {
  const postgres = semanticClaim({
    statement: "AuthService uses PostgreSQL",
    predicate: "uses",
    objectId: "postgresql",
    modality: "asserted",
  });
  const redis = semanticClaim({
    id: "claim-b",
    statement: "AuthService uses Redis",
    predicate: "uses",
    objectId: "redis",
    modality: "asserted",
  });

  it("opens the pair for the judgement when nobody declared the predicate (S15)", () => {
    // The human's example, `uses PostgreSQL` / `uses Redis`, is NOT decided by the
    // guards any more: an undeclared predicate is unknown cardinality, and the two
    // readings that would answer the question by fiat are excluded. The model judges.
    expect(evaluateSemanticGuards({ claimA: postgres, claimB: redis })).toEqual({
      kind: "open",
      excluded: ["compatible", "equivalent"],
      basis: "unsettled",
    });
  });

  it("decides compatibility from the declaration when the predicate is declared multi-valued (S15)", () => {
    expect(evaluateSemanticGuards({ claimA: postgres, claimB: redis, multiValuedPredicates: ["uses"] })).toEqual({
      kind: "decided",
      classification: "compatible",
      basis: "multi_valued_predicate",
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

describe("evaluateSemanticGuards: inverted ordering of a declared antisymmetric type (S2)", () => {
  it("decides inverted_ordering when the shared predicate is declared antisymmetric", () => {
    expect(
      evaluateSemanticGuards({ claimA: precedesForward, claimB: precedesReverse, antisymmetricPredicates: ["PRECEDES"] }),
    ).toEqual({ kind: "decided", classification: "inverted_ordering", basis: "inverted_ordering" });
  });

  it("decides the same verdict whichever claim the caller names first", () => {
    expect(
      evaluateSemanticGuards({ claimA: precedesReverse, claimB: precedesForward, antisymmetricPredicates: ["PRECEDES"] }),
    ).toEqual(
      evaluateSemanticGuards({ claimA: precedesForward, claimB: precedesReverse, antisymmetricPredicates: ["PRECEDES"] }),
    );
  });
});

describe("evaluateSemanticGuards: context and window outrank the ordering rule (S2, S6)", () => {
  it("decides context_mismatch for an inversion whose domains differ", () => {
    const otherDomain = semanticClaim({
      ...precedesReverse,
      context: { ...precedesReverse.context, domainId: "other-domain" },
    });

    expect(
      evaluateSemanticGuards({
        claimA: precedesForward,
        claimB: otherDomain,
        antisymmetricPredicates: ["PRECEDES"],
      }),
    ).toEqual({ kind: "decided", classification: "context_mismatch", basis: "context_divergence" });
  });

  it("decides temporal_change for an inversion whose windows differ", () => {
    const earlier = semanticClaim({
      ...precedesForward,
      context: { ...precedesForward.context, validFrom: "2024-01-01" },
    });
    const later = semanticClaim({
      ...precedesReverse,
      context: { ...precedesReverse.context, validFrom: "2025-01-01" },
    });

    expect(
      evaluateSemanticGuards({ claimA: earlier, claimB: later, antisymmetricPredicates: ["PRECEDES"] }),
    ).toEqual({ kind: "decided", classification: "temporal_change", basis: "temporal_divergence" });
  });
});

describe("evaluateSemanticGuards: a window on one side only still outranks the ordering rule (S2, S6)", () => {
  it("decides temporal_change when only one claim carries validFrom", () => {
    const dated = semanticClaim({
      ...precedesReverse,
      context: { ...precedesReverse.context, validFrom: "2025-01-01" },
    });

    expect(
      evaluateSemanticGuards({
        claimA: precedesForward,
        claimB: dated,
        antisymmetricPredicates: ["PRECEDES"],
      }),
    ).toEqual({ kind: "decided", classification: "temporal_change", basis: "temporal_divergence" });
  });
});

describe("evaluateSemanticGuards: what is not an inverted ordering (S2)", () => {
  it("leaves the reversal open when no declaration names the predicate", () => {
    expect(evaluateSemanticGuards({ claimA: precedesForward, claimB: precedesReverse })).toEqual({
      kind: "open",
      excluded: [],
      basis: "unsettled",
    });
    expect(
      evaluateSemanticGuards({ claimA: precedesForward, claimB: precedesReverse, antisymmetricPredicates: ["PART_OF"] }),
    ).toEqual({ kind: "open", excluded: [], basis: "unsettled" });
  });

  it("never reads a same-direction agreement or a self-loop as an inversion", () => {
    const duplicate = semanticClaim({ ...precedesForward, id: "claim-b", provenance: { sourceId: "source-2" } });
    const loop = semanticClaim({ ...precedesForward, objectId: "activo", statement: "activo PRECEDES activo" });

    expect(
      evaluateSemanticGuards({ claimA: precedesForward, claimB: duplicate, antisymmetricPredicates: ["PRECEDES"] }),
    ).toEqual({ kind: "open", excluded: [], basis: "unsettled" });
    expect(
      evaluateSemanticGuards({
        claimA: loop,
        claimB: semanticClaim({ ...loop, id: "claim-b", provenance: { sourceId: "source-2" } }),
        antisymmetricPredicates: ["PRECEDES"],
      }),
    ).toEqual({ kind: "open", excluded: [], basis: "unsettled" });
  });
});

describe("evaluateSemanticGuards: nothing decided out of nothing", () => {
  it("opens a pair of identical claims instead of deciding a contradiction", () => {
    const first = semanticClaim();
    const second = semanticClaim({ id: "claim-b" });

    expect(evaluateSemanticGuards({ claimA: first, claimB: second })).toEqual({
      kind: "open",
      excluded: [],
      basis: "unsettled",
    });
  });
});
