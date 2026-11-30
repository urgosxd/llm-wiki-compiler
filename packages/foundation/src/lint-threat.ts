/**
 * @file packages/foundation/src/lint-threat.ts
 * @description The threat axis both linters classify on: three values and one STORED field beside
 * the severity, with NO default — a finding that declares no tier carries none.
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
 * So the value is stored on the finding, and an absent value means **no tier was assigned** — it
 * never means "the default for my severity", because this axis has no default and needs none.
 *
 * ## Who must act: a tier is a DECLARATION, and loudness implies none
 *
 * The axis does not answer "how loud is this" (that is `severity`, and it still says `error` about
 * a broken wikilink) but WHO must act before a run may proceed. A finding a rule decided from
 * stored rows has already been answered by the deterministic engine: nobody has to be consulted,
 * and the honest record of that is a finding carrying NO tier at all. `MEDIUM` and `HIGH` are left
 * to the producers that must ask a human — a semantic judgement (`MEDIUM` when the model called
 * the loss mild, `HIGH` when it called it grave and was confident about it,
 * `packages/llmwiki-kg/ts/src/core/lint/semantic-judgement.ts`) and any later rule that knows
 * better than its severity does.
 *
 * ## What a `severity -> threat` table cost, and why it is gone
 *
 * This module used to fill an absent tier through `threatForSeverity`, a three-arm switch mapping
 * `info`, `warning` AND `error` to `LOW`. Three inputs and one output is not a mapping, and
 * publishing its answer as if a rule had declared it turned "no tier was assigned" into a tier —
 * for the observed 889 wiki corpus findings, `{ LOW: 889 }`, which does not report a tier; it
 * reports that there was none, dressed as one. The table and its only caller's `??` were removed
 * together: a helper whose sole purpose is a default nobody decided is dead code, and a `??` left
 * in a helper nobody looks at is how the default comes back.
 *
 * What survives is the ruling the table never had: no severity yields `HIGH`. A finding reaches the
 * blocking class only when something WROTE `threat`, and the producers that can write it are the
 * ones that ask a human.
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
 * That consideration still holds, and holds harder now that nothing is inferred at all: no shipped
 * rule can block by inheriting a severity, because no tier is inherited. What survives intact is
 * the other half of the old ruling — `HIGH` is never inferred from a severity. A finding reaches
 * the blocking class only when something WROTE `threat`, and the one producer that can write it
 * today is a grave semantic judgement. That is why {@link threatOf} reads a declaration and answers
 * nothing when there is none.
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
 * lets {@link ThreatBearing} state its contract without naming either of them.
 */
export type Severity = "info" | "warning" | "error";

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
 * The threat one finding carries: exactly what was DECLARED, and `undefined` when nothing was.
 *
 * The one documented seam for the key-presence rule this axis follows everywhere — an absent
 * `threat` means *no tier was assigned*, never `LOW` — and it is kept rather than inlined at the
 * four call sites that consume it, so that rule has one home instead of four copies.
 *
 * It fills nothing. There is no `severity -> threat` table behind it to fill from, and the one this
 * module used to carry was removed with its reasoning (see the file header). A consumer that treats
 * `undefined` as a tier reintroduces the fabricated `LOW` this function exists to stop, so the
 * return type says so: `Threat | undefined`, and a caller must handle the absent case itself.
 *
 * `HIGH` stays reachable only by an explicit declaration, and `blocks`
 * (`packages/foundation/src/lint-verdict.ts`) is unaffected by the change: `undefined === "HIGH"`
 * is false, exactly as `"LOW" === "HIGH"` was, so an untiered finding is outside the verdict path
 * by construction rather than by a rule somebody has to remember.
 *
 * @param finding - A finding of either dimension, or any shape carrying an optional threat.
 * @returns The declared threat, or `undefined` when the finding declares none.
 */
export const threatOf = <T extends ThreatBearing>(finding: T): Threat | undefined => finding.threat;
