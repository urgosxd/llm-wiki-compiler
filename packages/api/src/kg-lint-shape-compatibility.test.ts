/**
 * @file packages/api/src/kg-lint-shape-compatibility.test.ts
 * @description The tripwire that keeps the KG lint's finding shape and the wiki linter's
 * `LintResult` speaking ONE vocabulary: the day either side renames a severity, renames a
 * tier, or renames one of the four field names they share, this file stops compiling.
 *
 * THE TWO SHAPES, QUOTED FROM THEIR OWN DECLARATIONS (S2, S9a, S9b).
 *
 * `KgFinding` — `packages/llmwiki-kg/ts/src/core/lint/findings.ts`:
 *
 *     rule: string; severity: KgSeverity; tier: KgTier;
 *     class: KgFindingClass; subject: string; message: string
 *
 * all six REQUIRED and readonly.
 *
 * `LintResult` — `packages/wiki/src/linter/types.ts`:
 *
 *     rule: string; severity: "error" | "warning" | "info";
 *     file: string; message: string; line?: number; entityType?: string
 *
 * `file` required, `line` and `entityType` optional.
 *
 * STRICT MUTUAL ASSIGNABILITY IS IMPOSSIBLE, AND IS NOT FAKED WITH A CAST. `KgFinding` lacks
 * `file`, which `LintResult` requires, because a graph row has no file; it also lacks the
 * optional `line` and `entityType`, because a row has no page and no line. `LintResult` lacks
 * `tier`, `class` and `subject`, because the wiki has no provenance tier on a result (its tier
 * is a view over results, `packages/wiki/src/linter/tiers.ts`), no row class, and no subject
 * distinct from the file it names. So neither shape fits the other in either direction, and no
 * pin of the form "one record is both" exists here. Measured on this tree with `tsc`: both
 * directions fail to compile. What is left to pin is what the two shapes genuinely share — the
 * severity union, the tier union, and the four shared field names — plus the divergence, so
 * that changing either side has to be deliberate. The two whole-shape pins below assert the
 * NON-fit rather than hiding it: if a future change ever made them interchangeable, this file
 * fails to compile and the divergence lists in it have to be re-read.
 *
 * WHY `threat` IS ONE OF THE FOUR SHARED NAMES, AND WHY IT IS NOT A COINCIDENCE OF NAMING. Both
 * shapes carry the threat axis, and they carry it because it is ONE taxonomy declared once in the
 * bottom layer (`@repo/foundation`, `packages/foundation/src/lint-threat.ts`), stored on each
 * finding beside its severity and filled by one constructor. The two dimensions may not import
 * each other, so neither could lend the axis to the other: foundation declares the vocabulary and
 * each dimension names it there, which is what makes the same word mean the same thing in two
 * reports a reader compares. It is shared vocabulary on purpose, and this pin records that.
 *
 * THE TIER PIN IS THE ONLY KEEPER (S9a). The KG declares `KgTier` locally instead of importing
 * `LintTierV1`, because `kg -> wiki` is refused by the dimension boundary rule
 * (`eslint.config.mjs`, `KG_BOUNDARY`) and a type-level convenience is not an exemption. Two
 * local declarations of one union are free to disagree, so {@link KG_TIER_FITS_THE_WIKI_TIER}
 * and {@link WIKI_TIER_FITS_THE_KG_TIER} are the ONLY thing in the repository holding them
 * identical — one name per direction, so a rename on either side is a compile error and never a
 * silent second vocabulary.
 *
 * WHY THE `Extends` HELPER IS TUPLE-WRAPPED. `A extends B ? true : false` DISTRIBUTES over a
 * union `A`, so exactly one drifted member produces `true | false`, which widens to `boolean` —
 * and `true` is assignable to `boolean`, so the pin would still compile over the drift it exists
 * to catch. Measured on this tree: `KgTier | "speculative"` against `LintTierV1` compiles
 * through the distributing form and fails through the tuple form. A pin that cannot fail is a
 * green light wired to nothing.
 *
 * WHY BOTH MODULES ARE REACHED BY RELATIVE PATH. Neither `@repo/wiki` nor `@repo/kg` publishes a
 * specifier for these files: `@repo/wiki`'s `exports` map has no linter subpath, and
 * `@repo/kg`'s exports `./core/ontology` and its harnesses but not `./core/lint/findings`, and
 * this unit may modify neither package. So there is no specifier to write that resolves. The join
 * is legal here and only here: `packages/api` is the sanctioned joiner (`eslint.config.mjs` turns
 * `no-restricted-imports` off for that zone), and `api -> wiki` and `api -> kg` are the permitted
 * directions. The alternative — a copy of either shape in this file — would compare a shape with
 * itself, which is the decoration this file exists to refuse.
 */
import { describe, expect, it } from "vitest";
import type { KgFinding, KgSeverity, KgTier } from "../../llmwiki-kg/ts/src/core/lint/findings.js";
import { tieredReport, type LintTierV1 } from "../../wiki/src/linter/tiers.js";
import type { LintResult } from "../../wiki/src/linter/types.js";

/** True when `A` is assignable to `B`, evaluated as ONE type: a union `A` is never split. */
type Extends<A, B> = [A] extends [B] ? true : false;

/** True when `A` and `B` accept exactly the same members, in both directions. */
type SetEquals<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/** True when `K` is one of `T`'s field names. One name per pin: a union would distribute. */
type IsKey<K extends string, T> = K extends keyof T ? true : false;

/**
 * Pinned: the two severity unions are the same three values.
 *
 * One pin per direction, because either direction can drift alone: a severity added on the KG
 * side is a value no wiki consumer can read, and one added on the wiki side is a severity the KG
 * can never report.
 */
const KG_SEVERITY_FITS_THE_WIKI_SEVERITY: Extends<KgSeverity, LintResult["severity"]> = true;
const WIKI_SEVERITY_FITS_THE_KG_SEVERITY: Extends<LintResult["severity"], KgSeverity> = true;

/**
 * Pinned (S9a): the two tier unions are the same three values. The only keeper of that equality,
 * since the boundary rule forbids the import that would make it structural.
 */
const KG_TIER_FITS_THE_WIKI_TIER: Extends<KgTier, LintTierV1> = true;
const WIKI_TIER_FITS_THE_KG_TIER: Extends<LintTierV1, KgTier> = true;

/**
 * Every member each union declares, written out and held to BOTH unions at once.
 *
 * The `satisfies` is the rename half of the pin: a member renamed on either side stops this list
 * from type-checking. It is not the exhaustiveness half — a list that omits a member still
 * satisfies an array of that union — so the four `Extends` pins above cover an addition on
 * either side, and the runtime assertions below cover the list's own content.
 */
const KG_SEVERITY_MEMBERS = ["error", "warning", "info"] as const satisfies
  readonly KgSeverity[] & readonly LintResult["severity"][];
const KG_TIER_MEMBERS = ["deterministic", "provider-judgement", "derived-view"] as const satisfies
  readonly KgTier[] & readonly LintTierV1[];

/**
 * The field names both shapes carry — the shared core a reader of either report already knows.
 *
 * `threat` is here because ONE taxonomy is declared once in `@repo/foundation` and stored on both
 * shapes; the three before it are the vocabulary the KG inherited from the wiki from the start.
 */
const SHARED_FIELDS = ["rule", "severity", "message", "threat"] as const satisfies
  readonly (keyof KgFinding & keyof LintResult)[];

/** Pinned: those four are the WHOLE overlap — no other field name is shared, and none is lost. */
const SHARED_FIELD_SETS_ARE_EXACTLY_THESE: SetEquals<
  keyof KgFinding & keyof LintResult,
  (typeof SHARED_FIELDS)[number]
> = true;

/** The fields the wiki carries and the KG cannot: a graph row has no file, line or page. */
const WIKI_ONLY_FIELDS = ["file", "line", "entityType"] as const satisfies
  readonly (keyof LintResult)[];

/** The fields the KG carries and the wiki has no data for: provenance, row class, identity. */
const KG_ONLY_FIELDS = ["tier", "class", "subject", "engine", "assumption"] as const satisfies readonly (keyof KgFinding)[];

/** Pinned: each divergence is one-sided. One name per pin, so a partial overlap cannot hide. */
const FILE_IS_NOT_A_KG_FIELD: IsKey<"file", KgFinding> = false;
const LINE_IS_NOT_A_KG_FIELD: IsKey<"line", KgFinding> = false;
const ENTITY_TYPE_IS_NOT_A_KG_FIELD: IsKey<"entityType", KgFinding> = false;
const TIER_IS_NOT_A_WIKI_FIELD: IsKey<"tier", LintResult> = false;
const CLASS_IS_NOT_A_WIKI_FIELD: IsKey<"class", LintResult> = false;
const SUBJECT_IS_NOT_A_WIKI_FIELD: IsKey<"subject", LintResult> = false;

/** Pinned: neither shape fits the other. See the header — this is the honest statement of it. */
const KG_FINDING_FITS_THE_WIKI_RESULT: Extends<KgFinding, LintResult> = false;
const WIKI_RESULT_FITS_THE_KG_FINDING: Extends<LintResult, KgFinding> = false;

/** Pinned: `tier` is REQUIRED on the KG side, so a rule cannot omit its provenance. */
const TIER_IS_REQUIRED_ON_THE_KG_SIDE: Extends<Omit<KgFinding, "tier">, KgFinding> = false;

/**
 * Pinned: `threat` is a key of BOTH shapes, by that name, so an axis renamed on either side fails
 * here rather than in a report nobody compares.
 */
const THREAT_IS_A_KG_FIELD: IsKey<"threat", KgFinding> = true;
const THREAT_IS_A_WIKI_FIELD: IsKey<"threat", LintResult> = true;

/**
 * Pinned: `threat` is OPTIONAL on both sides — a shape that omits it still fits, which is what
 * keeps every shipped producer compiling and every frozen golden byte-identical. The `tier` pin
 * above is the deliberate opposite, so the two answer different questions and neither is assumed.
 */
const THREAT_IS_OPTIONAL_ON_THE_KG_SIDE: Extends<Omit<KgFinding, "threat">, KgFinding> = true;
const THREAT_IS_OPTIONAL_ON_THE_WIKI_SIDE: Extends<Omit<LintResult, "threat">, LintResult> = true;

/**
 * A literal KG finding, in the vocabulary S3 fixes for `A8`'s undeclared-type direction.
 *
 * Typed, not merely shaped: a rename on the KG side stops this from compiling, which is why the
 * field-name pins above can be matched against a real object at runtime below.
 *
 * `threat` is SET here, and the two literals together exercise the stored override: this one
 * declares the blocking class over a `warning` severity, and {@link WIKI_RESULT} declares the
 * yellow one over the same severity, so neither value is the literal's default. The field is set
 * for a second reason too — the runtime assertions compare `Object.keys` against
 * {@link SHARED_FIELDS}, so a name added to that constant without being set on the literals fails
 * at runtime rather than passing silently.
 */
const KG_FINDING: KgFinding = {
  rule: "kg.type-undeclared",
  severity: "warning",
  threat: "HIGH",
  tier: "deterministic",
  class: "entity",
  subject: "Widget",
  message: 'entity type "Widget" is not declared in the index ontology',
  engine: "deterministic",
  assumption: "closed-world",
};

/**
 * A literal wiki result, carrying every field the wiki shape has, optional ones included.
 *
 * Its `threat` is a DOWNWARD override of the `warning` default — foundation's table maps a warning
 * to the yellow class — which is the direction this axis must also be able to express: a rule that
 * judges its own finding less threatening than its severity implies.
 */
const WIKI_RESULT: LintResult = {
  rule: "A4-broken-wikilink",
  severity: "warning",
  threat: "LOW",
  file: "concepts/widget.md",
  message: 'wikilink target "Widget" does not resolve to a page',
  line: 12,
  entityType: "Concept",
};

/**
 * Pinned: `line` and `entityType` stay OPTIONAL, so a default-profile finding may omit both and
 * remain a `LintResult`. Making either required would break the frozen wiki parity goldens, and
 * this is the pin a reader of the divergence lists would need if that changed.
 */
const BARE_WIKI_RESULT: LintResult = {
  rule: "A4-broken-wikilink",
  severity: "warning",
  file: "concepts/widget.md",
  message: 'wikilink target "Widget" does not resolve to a page',
};

/** The field names two objects share, as they actually appear at runtime. */
function sharedKeys(a: object, b: object): string[] {
  return Object.keys(a)
    .filter((key) => Object.hasOwn(b, key))
    .sort();
}

describe("the two unions are pinned equal, and the tier has no other keeper", () => {
  it("fits severity and tier in both directions, as the compiler proves", () => {
    expect(KG_SEVERITY_FITS_THE_WIKI_SEVERITY).toBe(true);
    expect(WIKI_SEVERITY_FITS_THE_KG_SEVERITY).toBe(true);
    expect(KG_TIER_FITS_THE_WIKI_TIER).toBe(true);
    expect(WIKI_TIER_FITS_THE_KG_TIER).toBe(true);
  });

  it("declares the three severities and the three tiers, once, on both sides", () => {
    expect(KG_SEVERITY_MEMBERS).toEqual(["error", "warning", "info"]);
    expect(KG_TIER_MEMBERS).toEqual(["deterministic", "provider-judgement", "derived-view"]);
  });

  it("splits a wiki report into one bucket per tier, so the unions stay the same size", () => {
    const buckets = Object.keys(tieredReport([]));

    expect(buckets).toHaveLength(KG_TIER_MEMBERS.length);
    expect(new Set(KG_TIER_MEMBERS).size).toBe(KG_TIER_MEMBERS.length);
  });
});

describe("the shared core is four field names and the divergence is one-sided", () => {
  it("carries exactly rule, severity, message and threat on both a KG finding and a wiki result", () => {
    expect(Object.keys(KG_FINDING).sort()).toEqual([...SHARED_FIELDS, ...KG_ONLY_FIELDS].sort());
    expect(Object.keys(WIKI_RESULT).sort()).toEqual([...SHARED_FIELDS, ...WIKI_ONLY_FIELDS].sort());
    expect(sharedKeys(KG_FINDING, WIKI_RESULT)).toEqual([...SHARED_FIELDS].sort());
  });

  it("names tier, class and subject on the KG side only", () => {
    for (const field of KG_ONLY_FIELDS) {
      expect(Object.hasOwn(KG_FINDING, field)).toBe(true);
      expect(Object.hasOwn(WIKI_RESULT, field)).toBe(false);
    }
  });

  it("names file, line and entityType on the wiki side only", () => {
    for (const field of WIKI_ONLY_FIELDS) {
      expect(Object.hasOwn(WIKI_RESULT, field)).toBe(true);
      expect(Object.hasOwn(KG_FINDING, field)).toBe(false);
    }
  });

  it("states one of the shared three severities on each side", () => {
    for (const severity of [KG_FINDING.severity, WIKI_RESULT.severity]) {
      expect(KG_SEVERITY_MEMBERS).toContain(severity);
    }
  });
});

describe("the two records are not interchangeable, and the divergence is stated", () => {
  it("fits neither shape into the other, so no mutual-assignability pin exists here", () => {
    expect(KG_FINDING_FITS_THE_WIKI_RESULT).toBe(false);
    expect(WIKI_RESULT_FITS_THE_KG_FINDING).toBe(false);
    expect(TIER_IS_REQUIRED_ON_THE_KG_SIDE).toBe(false);
  });

  it("keeps a bare wiki result a wiki result, and keeps its divergence to file alone", () => {
    expect(Object.keys(BARE_WIKI_RESULT).sort()).toEqual(["file", "message", "rule", "severity"]);
    expect(sharedKeys(BARE_WIKI_RESULT, KG_FINDING)).toEqual(["message", "rule", "severity"]);
  });

  it("keeps the threat axis optional on both shapes, as the compiler proves", () => {
    expect(THREAT_IS_A_KG_FIELD).toBe(true);
    expect(THREAT_IS_A_WIKI_FIELD).toBe(true);
    expect(THREAT_IS_OPTIONAL_ON_THE_KG_SIDE).toBe(true);
    expect(THREAT_IS_OPTIONAL_ON_THE_WIKI_SIDE).toBe(true);
    // The bare result omits it and is still a `LintResult`: absence reads as the default for its
    // severity through `threatOf`, never as "no threat".
    expect(Object.hasOwn(BARE_WIKI_RESULT, "threat")).toBe(false);
  });

  it("keeps every one-sided name one-sided, as the compiler proves", () => {
    expect(FILE_IS_NOT_A_KG_FIELD).toBe(false);
    expect(LINE_IS_NOT_A_KG_FIELD).toBe(false);
    expect(ENTITY_TYPE_IS_NOT_A_KG_FIELD).toBe(false);
    expect(TIER_IS_NOT_A_WIKI_FIELD).toBe(false);
    expect(CLASS_IS_NOT_A_WIKI_FIELD).toBe(false);
    expect(SUBJECT_IS_NOT_A_WIKI_FIELD).toBe(false);
  });
});
