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
 * one requirement: a producer that knows better than its severity does has to be able to say so.
 * So the value is stored on the finding, an absent value means "the default for my severity", and
 * {@link threatOf} is the ONE place that default is filled; a second copy of the table in the wiki
 * linter and a third in the KG linter would be three tables free to disagree about one document.
 *
 * ## Who must act: the default is `LOW`, and loudness implies no threat at all
 *
 * The mapping is `info -> LOW`, `warning -> LOW`, `error -> LOW`. One answer for three severities
 * is not an oversight — it is this axis's definition. The axis no longer answers "how loud is
 * this" (that is `severity`, and it still says `error` about a broken wikilink) but WHO must act
 * before a run may proceed, and a finding a rule decided from stored rows has already been
 * answered by the deterministic engine: nobody has to be consulted. `MEDIUM` and `HIGH` are left
 * to the producers that must ask a human — a semantic judgement (`MEDIUM` when the model called
 * the loss mild, `HIGH` when it called it grave and was confident about it,
 * `packages/llmwiki-kg/ts/src/core/lint/semantic-judgement.ts`) and any later rule that knows
 * better than its severity does.
 *
 * The user's model, verbatim, and the reason one table serves both dimensions: "deteriministico =
 * low , semantico leve = medium, semantico grave = high = bloquea".
 *
 * ## What this inverted, and what it kept
 *
 * The table used to answer `error -> MEDIUM`, and the reason is recorded rather than deleted: with
 * `HIGH` reachable from `error`, four shipped wiki `error` rules would have become blocking on the
 * day the axis landed — broken wikilink and duplicate concept (`packages/wiki/src/linter/rules.ts`),
 * broken citation (`packages/wiki/src/linter/rules-citations.ts`), and the event-store integrity
 * rules (`packages/wiki/src/linter/rules-events.ts`). A foundation that changes four shipped
 * rules' behaviour on arrival is a product decision smuggled into a shared layer.
 *
 * That consideration still holds, and holds harder: the default moved DOWN, so no shipped rule can
 * block by inheriting a severity. What survives intact is the other half of the old ruling — `HIGH`
 * is never inferred from a severity, at all. A finding reaches the blocking class only when
 * something WROTE `threat`, and the one producer that can write it today is a grave semantic
 * judgement. That is why {@link threatOf} resolves a declaration first and consults this table only
 * for what a producer left absent.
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
 * The default threat for a finding that declares none: `LOW`, at every one of the three severities.
 *
 * Read this as the counterpart of the ruling in the file header, not as a severity ranking — the
 * three arms below are grouped because they give ONE answer, and they are still written out as a
 * switch so a fourth severity is a compile error here rather than a value nobody decided.
 *
 * Nothing about this table can reach `HIGH`: the blocking class is a judgement about meaning, and a
 * rule that decided from stored rows is not making one.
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
    case "warning":
    case "error":
      return "LOW";
  }
}

/**
 * Anything both lint findings already are: a severity, an optional declared threat, and — when the
 * shape states it on the finding — the provenance `tier`.
 *
 * Structural and readonly, so a finding shape opts in by adding `threat?: Threat` and this
 * package never has to name it. Both `LintResult` and `KgFinding` satisfy it as declared.
 *
 * ## Why `tier` is here, optional, and a plain `string`
 *
 * It is part of what both finding shapes carry, and it is NOT part of the DECISION. One unit
 * divided a `HIGH` by provenance — only a `deterministic` finding could refuse, while a judgement
 * could also be loud — and the unified vocabulary removed that division: `blocks` is the threat
 * test alone, because `HIGH` can only mean "grave judgement, act before proceeding".
 * `packages/foundation/src/lint-verdict.ts` states the ruling and what it cost.
 *
 * The field stays declared so a consumer that REPORTS provenance has one structural place to read
 * it, and stays OPTIONAL and a plain string for the reason it was optional while the verdict did
 * read it: the wiki declares its tier per RULE (`packages/wiki/src/linter/index.ts`'s registry)
 * rather than on each finding, so its `LintResult` carries none, and this package may not name
 * either dimension's tier union.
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
