/**
 * @file packages/foundation/src/lint-threat.ts
 * @description The threat axis both linters classify on: three values, one STORED field beside
 * the severity, and the one table that fills it when a rule declares nothing.
 *
 * ## What the axis is, and why it is not `class`
 *
 * `severity` answers "how loud is this finding". It does not answer the different question the
 * ingest asks: "may this document finish, or does a human have to rule on it first". The axis
 * added here is that second answer — a threat class — and it carries exactly three values,
 * quoted from the AKS oracle rather than invented beside it:
 * `HIGH`, `MEDIUM`, `LOW` (`packages/llmwiki-kg/ts/oracle/aks-specification-v0.1.0/SCHEMA.json:393-400`).
 * A code vocabulary minted next to a specification that already names these three is how two
 * vocabularies start disagreeing.
 *
 * The field is named `threat` and never `class`. `KgFinding` already carries `class` meaning
 * entity-versus-relationship (`packages/llmwiki-kg/ts/src/core/lint/findings.ts`), beside its
 * provenance `tier`; a second `class` would shadow a live field in one of the two dimensions, and
 * a reader who has learned the first one would be wrong about the second.
 *
 * ## Why the value is STORED instead of derived
 *
 * The tempting design is a pure `severity -> threat` function, with no field at all. It fails on
 * one requirement: when this unit landed it had to carry a blocking class no shipped rule produced
 * yet, and an `error` derivation would have produced it immediately. So the value is stored on the
 * finding, an absent value means "the default for my severity", and {@link threatOf} is the ONE
 * place that default is filled; a second copy of the table in the wiki linter and a third in the KG
 * linter would be three tables free to disagree about one document. The census moved:
 * `kg.relationship-cycle` in `packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts` reports `MEDIUM`
 * since nothing assumes acyclicity; the contradiction engine is being wired as the sole `HIGH` producer.
 *
 * ## Why `error` defaults to `MEDIUM`, and why `HIGH` is reachable ONLY by declaration
 *
 * The mapping is `info -> LOW`, `warning -> MEDIUM`, `error -> MEDIUM`. The last one is the whole
 * ruling this module encodes, and it is measured rather than stylistic: deriving `HIGH` from
 * `error` would make every shipped wiki `error` rule blocking on the day this axis lands — broken
 * wikilink and duplicate concept (`packages/wiki/src/linter/rules.ts`), broken citation
 * (`packages/wiki/src/linter/rules-citations.ts`), and the event-store integrity rules
 * (`packages/wiki/src/linter/rules-events.ts`). A foundation that changes four shipped rules'
 * behaviour on arrival is not bases; it is a product decision smuggled into a shared layer, and a
 * blocking tier nobody asked for is discovered in production, not in review.
 *
 * So `HIGH` is stated by a rule, never inferred from a severity: a finding reaches the blocking
 * class only when a rule wrote `threat` explicitly. On the day this module lands nothing new
 * blocks, and the first production producer of `HIGH` is a deliberate, reviewable change rather
 * than a consequence of an existing severity.
 *
 * ## Why this file imports nothing
 *
 * `@repo/foundation` is the bottom of the topology: it may not import `@repo/wiki`, `@repo/kg` or
 * `@repo/api`, and it may not NAME a type from any of them. That is exactly why the axis lives
 * here as a structural contract — {@link ThreatBearing} — instead of as an edit to each
 * dimension's finding shape: both `LintResult` and `KgFinding` already have a `severity` field and
 * can opt in by adding one optional field, so one declaration serves two dimensions without either
 * naming the other, and without this package learning what a wiki result is.
 */

/**
 * How much a finding threatens an ingest, in the specification's own three values.
 *
 * `HIGH` blocks: the ingest does not complete and a human review decides. `MEDIUM` is the yellow
 * threat: it is still a finding, and the ingest completes. `LOW` is informational. The union is
 * declared here once and is the ONLY spelling either dimension uses.
 */
export type Threat = "HIGH" | "MEDIUM" | "LOW";

/**
 * How loudly a lint finding speaks, which is a different question from its threat class.
 *
 * Both dimensions already declare this union — the wiki inline in its finding shape, the KG as a
 * named type, held equal by a compatibility test in `@repo/api` — and this declaration is what
 * lets the default table below be stated without naming either of them.
 */
export type Severity = "info" | "warning" | "error";

/**
 * The default threat for a finding that declares none: `info -> LOW`, `warning -> MEDIUM`,
 * `error -> MEDIUM`.
 *
 * Read this as the counterpart of the ruling in the file header, not as a severity ranking.
 * `error` deliberately does NOT map to `HIGH`: the shipped `error` rules report real defects, and
 * reporting a defect is not the same decision as refusing an ingest until a human rules on it.
 *
 * Deliberately NOT published: {@link threatOf} is the one door to this axis, and a second export of
 * the table would be a second way to read a threat while skipping the stored override a rule
 * declares. It is exported no further than this module, which `scripts/fallow-ci.sh` holds to.
 *
 * @param severity - The finding's severity.
 * @returns The threat class that severity implies when nothing more specific was declared.
 */
function threatForSeverity(severity: Severity): Threat {
  // @cite-anchor: threat-for-severity
  switch (severity) {
    case "info":
      return "LOW";
    case "warning":
    case "error":
      return "MEDIUM";
  }
}

/**
 * Anything both lint findings already are: a severity, an optional declared threat, and — when the
 * shape states it on the finding — the provenance `tier` that decides whether a `HIGH` may refuse.
 *
 * Structural and readonly, so a finding shape opts in by adding `threat?: Threat` and this
 * package never has to name it. Both `LintResult` and `KgFinding` satisfy it as declared.
 *
 * ## Why `tier` is here, optional, and a plain `string`
 *
 * The verdict asks a second question once a judgement can reach it: not only "is this loud" but
 * "can the rows reproduce it". `lint-verdict.ts` reads this field to answer that, and it cannot
 * name either dimension's tier union — this package may not name a `@repo/wiki` or `@repo/kg`
 * type — so the contract is structural and the value is a string the verdict compares against one
 * literal.
 *
 * OPTIONAL, because the wiki declares its tier per RULE (`packages/wiki/src/linter/index.ts`'s
 * registry) rather than on each finding, so its `LintResult` carries none. An absent field is not
 * "unknown provenance" there; it is the shape of a dimension that answers the question elsewhere,
 * and `lint-verdict.ts` states what it does with it.
 */
export type ThreatBearing = {
  readonly severity: Severity;
  readonly threat?: Threat;
  /** Where the finding came from, on the shapes that state it per finding. */
  readonly tier?: string;
};

/**
 * The threat one finding carries, with the declared value winning and the default filling absence.
 *
 * This is the ONE place the default is filled: a consumer that reads `finding.threat` directly
 * reads `undefined` on every finding a shipped rule produces, which is not the same statement as
 * "no threat". `HIGH` therefore stays reachable only by an explicit declaration, and the default
 * table is consulted rather than duplicated per dimension.
 *
 * @param finding - A finding of either dimension, or any shape carrying a severity.
 * @returns The declared threat, or the default for the finding's severity.
 */
export const threatOf = <T extends ThreatBearing>(finding: T): Threat =>
  finding.threat ?? threatForSeverity(finding.severity);
