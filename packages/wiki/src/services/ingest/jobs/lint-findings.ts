/**
 * @file src/services/ingest/jobs/lint-findings.ts
 * @description The pure reducers over a run's findings: how a set of findings becomes the counts a
 * record publishes and the pages it carries.
 *
 * ## Why these live here and not in `run.ts`
 *
 * Every function in this module is a pure function over findings — no registry, no clock, no
 * pipeline — and `run.ts` sits at the house rule's `max-lines` ceiling. Keeping the assembly of a
 * job record there and the arithmetic over its findings here is the split the ceiling forces and the
 * one the code wanted anyway: nothing in this file needs to know that a job exists, only that a
 * finding has a rule, a severity, a substrate and possibly a threat.
 *
 * ## An absent `threat` is a STATE, not a default
 *
 * A finding either CARRIES a threat because a producer declared one, or carries none. Nothing here
 * fills one in: the axis has no `severity -> threat` table any more (`lint-threat.ts` in
 * `@repo/foundation` states why), so a finding a deterministic rule produced is untiered, and
 * `untieredCount` is where it is accounted for. `findingsByThreat` counts ONLY the findings that
 * carry a threat, which is what makes `Σ findingsByThreat + untieredCount === findingCount` hold
 * per dimension and on the aggregate.
 */

import { threatOf, type Threat } from "@repo/foundation";
import type { DimensionName } from "../../../dimensions/types.js";
import type { AfterCommitContradictionOutcome } from "../../../dimensions/types.js";
import type { LintResult } from "../../../linter/types.js";
import type { ReportedFinding } from "./corpus-report.js";
import type {
  DimensionFindingsPage,
  DimensionLintState,
  JobContradictionFinding,
  JobContradictionQuestion,
  JobContradictionState,
  JobLintFinding,
} from "./types.js";

/**
 * One run's findings by threat class, with the untiered ones counted beside the map.
 *
 * The two halves travel TOGETHER because they are produced by ONE pass over ONE list, which is what
 * makes the reconciliation between them and `findingCount` structural rather than a promise two
 * independent reducers have to keep.
 */
export interface ThreatCounts {
  /** One count per level the findings DECLARED, and no key at all for a level absent. */
  readonly counts: Partial<Record<Threat, number>>;
  /** How many findings carried no threat at all. `0` is a measurement here; see the type docs. */
  readonly untieredCount: number;
}

/**
 * Count a run's findings by the threat class each one CARRIES, and count the ones carrying none.
 *
 * The ONE reducer both lint readers go through, and there is one because the alternative is two
 * copies that drift: a refusal counts the verdict's CAUSES and a pass counts the observation's
 * findings, and "what does a count here mean" must have a single answer.
 *
 * ## A finding with no threat contributes NO key
 *
 * It is counted in `untieredCount` instead. This is the whole change this reducer exists for: it
 * used to read `threatOf(finding)`, which answered the severity's default when nothing was declared,
 * so 889 untiered corpus findings were published as `{ LOW: 889 }` — a tier reported where there was
 * none. Nothing is filled in now: `threatOf` is the bare declared read, and the absent case has its
 * own count rather than a bucket somebody might read as a decision.
 *
 * ## The map carries ONLY the levels the findings declared
 *
 * A level nothing produced stays absent instead of being written as `0`: `MEDIUM: 0` is read by a
 * client as "no medium finding exists", and a level guaranteed zero is a field that is empty in
 * production. Zero findings answer `{}`, an empty object that is PRESENT — see
 * `JobLintState.findingsByThreat`.
 *
 * @param findings - The findings the record reports, in the run's own order.
 * @returns One count per level declared, no key for a level absent, and the untiered total.
 */
export function findingsByThreatOf(findings: readonly LintResult[]): ThreatCounts {
  const counts: Partial<Record<Threat, number>> = {};
  let untieredCount = 0;
  for (const finding of findings) {
    const level = threatOf(finding);
    if (level === undefined) {
      untieredCount += 1;
      continue;
    }
    counts[level] = (counts[level] ?? 0) + 1;
  }
  return { counts, untieredCount };
}

/** One record's findings, grouped by the dimension stamped on each, plus the unstamped total. */
export interface DimensionBuckets {
  /** One bucket per stamped dimension, in first-seen order. */
  readonly buckets: ReadonlyMap<DimensionName, readonly ReportedFinding[]>;
  /** How many findings carried no stamped dimension. */
  readonly unstampedCount: number;
}

/**
 * Group a record's findings by the dimension each one carries, and count the ones carrying none.
 *
 * This only GROUPS, it never infers: the stamp is already on every finding the fold produced —
 * `recordCommit` stamps a dimension's own report with its `name`, `stampClassifierFindings` stamps
 * the classifier's with `CLASSIFIER_DIMENSION` — so a bucket here is the provenance the run itself
 * recorded. A finding with NO stamp is counted in `unstamped` and enters no bucket: redistributing it
 * would invent the provenance the gate needs, and dropping it would lose a finding the run reported.
 *
 * The unstamped branch is defensively tolerant rather than presently reachable. The refusal arm's
 * findings are `verdict.causes`, which `eligibleOf` (`dimensions/blocking-eligibility.ts`) already
 * filtered by a stamped dimension, so a cause is always stamped; the settle arm's report is the
 * coordinator's own stamped report. What would break that is a suppression hook answering with
 * objects it rebuilt from nothing: `reconcileWithReport` (`dimensions/provenance.ts`) keeps such a
 * survivor EXACTLY as the hook returned it, provenance included — no provenance — and it is still
 * reported. Losing it here would be silent, which is what this branch prevents.
 *
 * @param findings - The record's findings, in the run's own order, each stamped or not.
 * @returns One bucket per stamped dimension, in first-seen order, and the unstamped count.
 */
export function findingsByDimensionOf(findings: readonly ReportedFinding[]): DimensionBuckets {
  const buckets = new Map<DimensionName, ReportedFinding[]>();
  let unstampedCount = 0;
  for (const finding of findings) {
    const dimension = finding.dimension;
    if (dimension === undefined) {
      unstampedCount += 1;
      continue;
    }
    const bucket = buckets.get(dimension);
    if (bucket === undefined) buckets.set(dimension, [finding]);
    else bucket.push(finding);
  }
  return { buckets, unstampedCount };
}

/**
 * How many findings one dimension's page keeps before the rest are counted instead.
 *
 * 1000 rather than 50, and raised from 200: the real job that motivated this field carries 118
 * findings, and a bound the observed case cannot fit under would clip the panel the field exists
 * for. Raising the value moves the BOUND and nothing else — the ordering, the `truncated` flag and
 * the `omittedCount` arithmetic are the same operation they were at 200.
 *
 * Exported so the tests that prove truncation build their fixtures from this number instead of
 * spelling it: a case that pins the literal stops proving truncation the moment the value moves,
 * because it passes by never crossing the cap at all.
 *
 * Why a cap exists at all: `wiki.ingest_job.payload` has no size bound — no TTL, no row cap, no byte
 * cap (`job-store.ts`, `reaper.ts`) — so this cap is the ONLY bound on what a single job can add to
 * that table.
 */
export const MAX_FINDINGS_PER_DIMENSION = 1000;

/**
 * How threats rank when a page is ordered: `HIGH` first, `LOW` last.
 *
 * A tuple rather than a derived comparison, because the order is a decision about gravity and not
 * about spelling — code-unit order would put `HIGH` after `LOW`.
 */
const THREAT_ORDER: readonly Threat[] = ["HIGH", "MEDIUM", "LOW"];

/**
 * Where one finding's threat sorts: its rank, or one past the last rank when it declared none.
 *
 * The out-of-range answer is not decoration. An untiered finding has no gravity to rank, so it sorts
 * after every stated threat and lets the rule/file keys decide between two of them — the alternative,
 * sorting it as if it were `LOW`, would be the fabricated tier this record no longer carries.
 *
 * @param threat - The finding's declared threat, or `undefined`.
 * @returns Its index in {@link THREAT_ORDER}, or its length when it declared none.
 */
const threatRankOf = (threat: Threat | undefined): number =>
  threat === undefined ? THREAT_ORDER.length : THREAT_ORDER.indexOf(threat);

/**
 * Compare two strings by CODE UNIT, so a page's order is a property of the data, never of a locale.
 *
 * @param left - First string.
 * @param right - Second string.
 * @returns A negative, zero or positive number, as a comparator requires.
 */
const compareText = (left: string, right: string): number =>
  left === right ? 0 : left < right ? -1 : 1;

/**
 * One finding as a job's page carries it: the trimmed shape, with every optional key PRESENT or ABSENT.
 *
 * ## Why the substrate is COPIED and never decomposed
 *
 * `file` is the whole substrate this record carries, and for a graph finding it arrives already packed
 * as `class:subject` by the port (`dimensions/kg/index.ts`, `portFindings`). This function neither
 * parses that string into `subject`/`class` nor invents one from a rule name or an id: a list records
 * what it was handed, and separating the two is the follow-up named in `JobLintFinding`'s doc comment,
 * not a transcription this layer may perform on the way through.
 *
 * `threat` is COPIED, and OMITTED when the finding declared none — the key is absent, never
 * `threat: undefined` and never a filled-in default. A page reading the raw field is right to: absence
 * means no tier was assigned, which is what the finding says.
 *
 * @param finding - One finding of the record's report.
 * @returns Its trimmed shape, with no key whose value is `undefined`.
 */
function jobLintFindingOf(finding: LintResult): JobLintFinding {
  const threat = threatOf(finding);
  return {
    rule: finding.rule,
    severity: finding.severity,
    ...(threat === undefined ? {} : { threat }),
    message: finding.message,
    ...(typeof finding.file === "string" ? { file: finding.file } : {}),
    ...(typeof finding.line === "number" ? { line: finding.line } : {}),
  };
}

/**
 * Order two findings for a page: threat descending, then rule, then file.
 *
 * Every comparison is code unit. An untiered finding sorts LAST (see {@link threatRankOf}) and a
 * finding carrying no `file` falls to the empty string rather than being treated as unsortable: the
 * two keys before it have already decided, and an empty key keeps the order deterministic instead of
 * leaving it to the input's own sequence.
 *
 * @param left - First finding.
 * @param right - Second finding.
 * @returns A negative, zero or positive number, as a comparator requires.
 */
function compareJobLintFindings(left: JobLintFinding, right: JobLintFinding): number {
  return (
    threatRankOf(left.threat) - threatRankOf(right.threat) ||
    compareText(left.rule, right.rule) ||
    compareText(left.file ?? "", right.file ?? "")
  );
}

/**
 * One dimension's page: its findings, ordered FIRST and capped second.
 *
 * Ordering and capping are ONE operation and must live together, because a client that sorts a
 * capped list is not showing the fifty most severe — it is showing the first fifty that arrived,
 * then sorted. The cap keeps the head of the ORDERED list, so what it drops is always the least
 * grave of what the dimension found, and `omittedCount` is the exact size of that loss.
 *
 * No assertion lives here and none may be added: a producer that throws on a reporting
 * inconsistency turns a wrong panel into a lost ingest. The reconciliation against
 * `byDimension[d].findingCount` is asserted in the tests and in any client that reads the page, and
 * the completeness of that count — hence of this page — is stated once, on
 * `DimensionLintState.measurement`, never here.
 *
 * Exported so the compile-job view reuses this exact ordering and cap rather than
 * growing a second copy of the reducers beside the ingest job (L2).
 *
 * @param findings - The findings this dimension is stamped on, in the run's own order.
 * @returns The page the job carries for that dimension.
 */
export function findingsPageOf(findings: readonly ReportedFinding[]): DimensionFindingsPage {
  const ordered = findings.map(jobLintFindingOf).sort(compareJobLintFindings);
  const kept = ordered.slice(0, MAX_FINDINGS_PER_DIMENSION);
  const omittedCount = ordered.length - kept.length;
  return { findings: kept, truncated: omittedCount > 0, omittedCount };
}

/**
 * The findings pages a record carries, one per dimension that RAN.
 *
 * The report's own order is the iteration order, inherited from `byDimensionOf` so this record
 * invents no second order beside it. A dimension carrying `skippedReason` gets NO page at all: an
 * empty page beside a reason would be a present key claiming "nothing was found" where the truth is
 * that nothing looked. A dimension that RAN and found nothing keeps its page, and it is empty
 * because there is nothing to list.
 *
 * @param buckets - The findings grouped by the dimension stamped on them.
 * @param byDimension - The buckets this record already carries, whose presence rules the pages.
 * @returns One page per dimension that ran, and no key for one that did not.
 */
export function findingsPagesOf(
  buckets: ReadonlyMap<DimensionName, readonly ReportedFinding[]>,
  byDimension: Readonly<Partial<Record<DimensionName, DimensionLintState>>>,
): Partial<Record<DimensionName, DimensionFindingsPage>> {
  const pages: Partial<Record<DimensionName, DimensionFindingsPage>> = {};
  for (const [name, entry] of Object.entries(byDimension) as [DimensionName, DimensionLintState][]) {
    if (entry.skippedReason === undefined) pages[name] = findingsPageOf(buckets.get(name) ?? []);
  }
  return pages;
}

/**
 * Order two contradictions for the reported list: threat descending, then rule, then subject.
 *
 * The same shape the findings page uses, with `subject` where that one has `file`: a contradiction's
 * substrate IS its subject, and every comparison is code unit so the order is a property of the data
 * rather than of a locale.
 *
 * @param left - First contradiction.
 * @param right - Second contradiction.
 * @returns A negative, zero or positive number, as a comparator requires.
 */
function compareJobContradictions(
  left: JobContradictionFinding,
  right: JobContradictionFinding,
): number {
  return (
    threatRankOf(left.threat) - threatRankOf(right.threat) ||
    compareText(left.rule, right.rule) ||
    compareText(left.subject, right.subject)
  );
}

/**
 * One dimension's semantic contradictions, as the job records them.
 *
 * ## The asymmetry is the whole function, so it is stated once here
 *
 * Every `HIGH` becomes a QUESTION and the list is never capped; every non-grave judgement is REPORTED
 * and takes the same {@link MAX_FINDINGS_PER_DIMENSION} bound (and the same `omittedCount`) the
 * findings page takes — one constant, so the two lists can never drift apart. Capping the
 * questions would be a question never asked: a human answers the ones they were shown and a later
 * `HIGH` blocks forever with nobody told it exists. The engine answers `HIGH` or `MEDIUM`
 * (`semantic-judgement.ts`), so `reported` holds the `MEDIUM` judgements — and a `HIGH` never appears
 * twice across the two lists.
 *
 * ## The token is PAIRED, never inferred
 *
 * The store collects each open block's `res_` token as it writes the finding
 * (`persistContradictionFindings`), so pairing by `findingId` here is a lookup over what that write
 * already answered. A `HIGH` with no open block — a human already answered it — keeps its question
 * and omits the token: it is still stored, and it is still answerable by `findingId` through
 * `resolve_contradiction`.
 *
 * ## The id is COPIED onto BOTH lists, and that is why neither list needs a heuristic
 *
 * `findingId` is minted ONCE upstream (`stampFindingIds`, `packages/llmwiki-kg/ts/src/core/lint/`
 * `finding-id.ts`) and carried by the judgement the port hands over, so every entry this function
 * builds carries the SAME string whichever list it lands in. Deriving it again here — or leaving it
 * off the listed side — would leave a reader pairing the two surfaces by `rule`+`subject`+`message`,
 * which is a heuristic, and a heuristic merge hides one finding behind another.
 *
 * Nothing here is asserted or thrown: a producer that threw on a reporting inconsistency would turn a
 * wrong panel into a lost ingest, which is the rule every reducer in this module follows.
 *
 * ## A FAILED assessment answers both empty lists AND the reason, and the status is what says which
 *
 * The one distinction this reducer may never lose is the one `status` exists for: a graph judged and
 * clear and a graph nobody judged produce the SAME two empty lists, and a panel reading only those
 * would render the second as `sin contradicciones (verificado)`. So the failure arm keeps the lists
 * empty — nothing was judged, so nothing is listed — and travels with the `reason` the engine's own
 * cause class produced. `omittedCount` is `0` there for the same reason it is `0` on a clean run:
 * the cap dropped nothing, because there was nothing to drop.
 *
 * @param outcome - What the dimension's post-commit assessment reported.
 * @returns The status, the questions, the capped reported list, and how many the cap dropped.
 */
export function contradictionsStateOf(
  outcome: AfterCommitContradictionOutcome,
): JobContradictionState {
  if (outcome.status === "failed") {
    return {
      status: "failed",
      reason: outcome.reason,
      questions: [],
      reported: [],
      omittedCount: 0,
      omittedQuestions: 0,
    };
  }
  const { questions, reported, omittedQuestions } = splitJudgements(outcome);
  const ordered = reported.sort(compareJobContradictions);
  const kept = ordered.slice(0, MAX_FINDINGS_PER_DIMENSION);
  return {
    status: "evaluated",
    questions,
    omittedQuestions,
    reported: kept,
    omittedCount: ordered.length - kept.length,
  };
}

/**
 * The two lists one assessment's findings divide into, and how many the questions bound withheld.
 *
 * THE TIERS ARE BOUNDED DIFFERENTLY, and that asymmetry is the decision: "HIGH sin cap, MEDIUM con
 * cap — el grave es raro y siempre viaja; el frecuente es acotado y contado". A HIGH that missed the
 * list would block a run nobody is asked about, so every HIGH travels; the frequent tier is what the
 * cap is FOR, and each MEDIUM it withholds increments the count beside the list it bounds. A token is
 * present where the store minted an open block; resolution stays HIGH-only, so a MEDIUM question
 * carries the judgement and no handle.
 *
 * @param outcome - What the dimension's post-commit assessment reported.
 * @returns The questions, the non-grave list, and the MEDIUMs the bound withheld.
 */
function splitJudgements(
  outcome: Extract<AfterCommitContradictionOutcome, { status: "evaluated" }>,
): {
  questions: JobContradictionQuestion[];
  reported: JobContradictionFinding[];
  omittedQuestions: number;
} {
  const tokens = new Map((outcome.openBlocks ?? []).map((block) => [block.findingId, block.token]));
  const questions: JobContradictionQuestion[] = [];
  const reported: JobContradictionFinding[] = [];
  let omittedQuestions = 0;
  let askedFrequent = 0;
  for (const finding of outcome.findings ?? []) {
    const listed: JobContradictionFinding = {
      findingId: finding.findingId,
      rule: finding.rule,
      subject: finding.subject,
      message: finding.message,
      threat: finding.threat,
    };
    const frequent = finding.threat !== "HIGH";
    if (frequent && askedFrequent >= MAX_FINDINGS_PER_DIMENSION) {
      omittedQuestions += 1;
      reported.push(listed);
      continue;
    }
    const token = tokens.get(finding.findingId);
    questions.push({
      ...(token === undefined ? {} : { token }),
      ...listed,
      // The question's handle, RESTATED here because it is required on a question while the listed
      // shape declares it optional for pre-cutover rows. Same value, same source field.
      findingId: finding.findingId,
    });
    // The capped side keeps the definition it had: the NON-GRAVE judgements, ordered and capped. A
    // MEDIUM is therefore on both sides on purpose — listed (bounded) and asked about (bounded).
    if (frequent) {
      askedFrequent += 1;
      reported.push(listed);
    }
  }
  return { questions, reported, omittedQuestions };
}
