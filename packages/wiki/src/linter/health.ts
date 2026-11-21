/**
 * @file src/linter/health.ts
 * @description The report substrate the wiki health axes ride on: a per-axis
 * measurement that carries the POPULATION it was measured against, and a third
 * state for "could not be measured at all" (`odd/tasks/wiki-health-lint.md` S5).
 *
 * AND ONE AXIS CAN CARRY TWO FACTS. A1 measures both directions of the compile —
 * pages named by a compile that record no source, and compiled sources that produced
 * no page — and those are two counts over two different denominators. Blending them
 * into one pair of digits would be precisely the omission this report exists to
 * remove, so an axis with several directions reports several entries, each stating its
 * own direction, count, population and label.
 *
 * WHY A COUNT ALONE IS A LIE. "0 broken wikilinks" out of 3 pages is a
 * different fact from 0 out of 3000, and a report that shows only the numerator
 * cannot tell them apart. Every axis therefore reports `count` beside
 * `population`, and names the items it found rather than only how many.
 *
 * AND A POPULATION WITH NO LABEL IS THE SAME LIE. "0 of 300" over every concept page
 * is a different fact from "0 of 300" over the concept pages that name a source: same
 * digits, different denominator, and a reader cannot tell which one they were handed.
 * So a measurement also carries `populationLabel`, one sentence naming exactly what was
 * counted, and the substrate refuses a population nobody described.
 *
 * WHY `no-verificado` EXISTS. A Stack with no recorded sources has UNKNOWN
 * coverage, not perfect coverage. The failure mode this repository keeps finding
 * is a green that proves nothing, so an axis that could not be measured reports
 * `no-verificado` with a reason — never a zero. A zero is a MEASUREMENT and must
 * only ever be produced by a measurement.
 *
 * THIS FILE MEASURES NOTHING. It defines the shape, the axis order, and the
 * honest defaults; the checks themselves are registered by the tasks that build
 * them (`odd/tasks/wiki-health-lint.md` T2-T8). Until an axis has a measurement,
 * it reports `no-verificado` here rather than defaulting to a clean number.
 *
 * AND THE SUBSTRATE ENFORCES THAT HONESTY ITSELF. A guarantee that holds only
 * because `lint()` happens to pass no measurements today is a convention, not a
 * guarantee: the first axis to ride on this file could hand it "0 of 0" and get
 * `measured` back. So {@link buildHealthReportV1} refuses any measurement that
 * cannot support its own count — or whose population nobody labelled — and reports
 * the axis `no-verificado` with the exact invariant that failed: never clamped to a
 * number, never thrown. The count, population and label are dropped with it,
 * because a demoted axis that still displays a figure is the same lie in a smaller
 * font.
 *
 * REPORT ONLY. Nothing in this module reads a page to correct it; the report is
 * a view over rows and files that are never written (S2).
 *
 * SCOPE IS CONCEPT PAGES, AND THE REPORT SAYS SO. The health axes measure
 * concept pages, and `concepts` is the wiki's only page category
 * (`odd/tasks/wiki-concepts-only.md`, S2) — so the `errors`/`warnings`/`info`
 * totals a caller already gets, from the existing 15 rules whose scope is
 * `generic` (`packages/wiki/src/linter/rules-shared.ts` builds `generic` from
 * `wiki/concepts`), describe the same pages. {@link HEALTH_SCOPE_STATEMENT}
 * states that in words: silence about which population a number describes is
 * what made a reader believe a running dimension did not exist (S10), and a
 * statement naming a category the wiki no longer holds is the same silence in
 * the other direction.
 */

import { measureAttribution, type HealthAttributionV1 } from "./attribution-axis.js";

/** The eight health axes, in the order the report lists them. */
export type HealthAxisIdV1 =
  | "A1-coverage" | "A2-freshness" | "A3-fake-source"
  | "A4-broken-wikilink" | "A5-link-graph"
  | "A6-orphan-concept" | "A7-missing-link" | "A8-duplicate-title";

/**
 * The axis ids in documented order (A1…A8).
 *
 * ORDER IS THE CONTRACT: the report lists the axes in exactly this order, so a
 * consumer that reads `axes[0]` reads coverage and nothing else.
 *
 * AN AXIS MAY REPEAT, ADJACENTLY, WHEN IT HAS SEVERAL DIRECTIONS. The report is a
 * flat list of entries, not a map, so A1 appears once per direction it measured:
 * both of its entries are adjacent, in this position, in a fixed order — the
 * page-side direction (concept pages a compile named that record no source) FIRST,
 * then the source-side direction (compiled source documents that produced no concept
 * page). A2, A3, A4, A5, A6, A7 and A8 have one direction each, so each appears exactly once,
 * after A1's block. A consumer that wants "the axis" must therefore collect every
 * entry with that id; a consumer that reads `axes[0]` still reads A1's first
 * direction and nothing else.
 */
export const HEALTH_AXIS_IDS: readonly HealthAxisIdV1[] = [
  "A1-coverage",
  "A2-freshness",
  "A3-fake-source",
  "A4-broken-wikilink",
  "A5-link-graph",
  "A6-orphan-concept",
  "A7-missing-link",
  "A8-duplicate-title",
];

/**
 * Whether an axis was measured.
 *
 * `no-verificado` is a first-class outcome, not an error: it says the axis could
 * not be measured over its population, which is a different claim from "measured,
 * and nothing was wrong".
 */
export type HealthMeasurementStateV1 = "measured" | "no-verificado";

/** One named item an axis found — which page, which target, which source. */
export interface HealthItemV1 {
  readonly id: string;
  readonly detail: string;
}

/** One axis, as the report states it — one entry per DIRECTION of that axis. */
export interface HealthAxisReportV1 {
  readonly axis: HealthAxisIdV1;
  readonly state: HealthMeasurementStateV1;
  /**
   * Which half of the axis this entry reports, when the axis has several.
   *
   * A1 measures TWO things with two different denominators: concept pages a compile
   * NAMED whose `source_identity` is NULL, and compiled sources that produced no
   * concept page. One `count`/`population` pair cannot state both honestly, so the
   * axis reports one entry per direction, and this label says which one the entry's
   * digits describe. It is REQUIRED whenever the axis reports more than one entry —
   * see {@link directionReason} — because "1 of 4" means two different facts in the
   * two directions.
   *
   * Absent on an axis with a single direction, and absent on a `no-verificado`
   * entry: nothing measured there is no direction to name.
   */
  readonly direction?: string;
  /** Findings on this axis; `0` when `state` is `no-verificado`. */
  readonly count: number;
  /** How much the axis was measured against; `0` when `state` is `no-verificado`. */
  readonly population: number;
  /**
   * REQUIRED when `state` is `measured`: what `population` counted, in words.
   *
   * Absent on a `no-verificado` axis, because there is no population for it to
   * describe — and keeping the sentence beside a demoted count would be the same
   * lie in a smaller font.
   */
  readonly populationLabel?: string;
  /**
   * REQUIRED when `state` is `no-verificado`: why nothing was measured, which invariant a
   * supplied measurement failed, or which direction of the axis has no measurement and why
   * ({@link HealthAxisUnmeasurableV1}).
   */
  readonly reason?: string;
  /** The named findings, not only their number. */
  readonly items: readonly HealthItemV1[];
}

/** Which population each half of a lint report describes. */
export interface HealthScopeV1 {
  readonly axes: "concept-pages";
  readonly existingRules: "generic";
  /**
   * Page categories no axis counts, in machine-readable form.
   *
   * EMPTY, and that is a claim rather than a default: `concepts` is the wiki's only page
   * category, so there is no page an axis leaves out. The field stays present — and keeps
   * its `readonly string[]` shape — because a consumer reads it to check the statement
   * beside it, and removing it would turn "nothing is excluded" into "nobody said".
   */
  readonly excludedCategories: readonly string[];
  /** Which population the report describes; see {@link HEALTH_SCOPE_STATEMENT}. */
  readonly statement: string;
}

/**
 * How much of the primary source a page's compilation is attributable to, re-exported from
 * its own module.
 *
 * S13: only the primary source is relational (`wiki.pages.source_identity`); additional
 * sources live inside `wiki.pages.attribution_gaps` JSON and are relationally invisible. That
 * limit is stated rather than silently assumed, so the sub-dimension carries its own
 * `no-verificado` — and why it cannot be measured is recorded, with its evidence, in
 * `packages/wiki/src/linter/attribution-axis.ts`.
 */
export type { HealthAttributionV1 } from "./attribution-axis.js";

/** The whole health block a lint report carries. */
export interface HealthReportV1 {
  readonly scope: HealthScopeV1;
  readonly axes: readonly HealthAxisReportV1[];
  readonly attribution: HealthAttributionV1;
}

/**
 * The scope sentence, in one place so a test can pin it verbatim.
 *
 * It names the population it measures AND says there is no second one: the health axes
 * count concept pages, `concepts` is the wiki's only page category, and the severity
 * totals above them come from the existing generic-scope rules over those same pages.
 * {@link HealthScopeV1.excludedCategories} carries the same claim in machine-readable
 * form, and it is empty — a sentence that named a category the wiki no longer holds would
 * be the scope lie S10 records, told in the other direction.
 */
export const HEALTH_SCOPE_STATEMENT =
  "Health axes measure concept pages, which is every page of this wiki: concepts is its " +
  "only page category, so no page falls outside an axis. The errors, warnings and info " +
  "totals above come from the existing rules, which cover those same concept pages.";

/**
 * Why the source-backed axes report nothing on a run with no recorded sources.
 *
 * The file-backed path has no `Stack` at all, so there is no recorded source to
 * join a page against: coverage, freshness and fake-source are UNKNOWN there, not
 * perfect. This is the sentence that stops them rendering as `0`.
 */
export const HEALTH_NO_RECORDED_SOURCES_REASON =
  "The Stack has no recorded sources, so this axis was not measured; " +
  "an unknown coverage is not a clean one.";

/**
 * Why attribution reports an unknown, re-exported so the report's wording has ONE home.
 *
 * The sentence lives in `packages/wiki/src/linter/attribution-axis.ts` beside the evidence
 * that forces it: nothing records that a page's attribution was ever computed, so there is no
 * honest population to count over.
 */
export { HEALTH_ATTRIBUTION_REASON } from "./attribution-axis.js";

/**
 * Axes whose measurement joins pages against RECORDED SOURCE ROWS.
 *
 * A1 asks whether a page has a source and whether a source produced a page; A2
 * asks whether the page still matches the source's content; A3 asks whether the
 * page's source reference resolves. With no recorded sources all three are
 * unmeasurable, while A4 (a wikilink target in this Stack), A5 (a derived view
 * versus what it derives from) and the maintenance axes A6-A8 (connections, unlinked
 * mentions and shared titles, all read from the pages themselves) are page-level
 * questions that do not need them.
 */
const AXES_NEEDING_RECORDED_SOURCES: Readonly<Record<HealthAxisIdV1, boolean>> = {
  "A1-coverage": true,
  "A2-freshness": true,
  "A3-fake-source": true,
  "A4-broken-wikilink": false,
  "A5-link-graph": false,
  "A6-orphan-concept": false,
  "A7-missing-link": false,
  "A8-duplicate-title": false,
};

/**
 * Why an axis reports `no-verificado` when nothing registered a measurement for it.
 *
 * ONE REASON PER AXIS, and every axis now has a check, so this is the sentence a run
 * reaches when a check exists but could not run: an axis whose table entry was deleted by
 * the task that measured it, reached by a run that could not measure it. The axis still
 * states an unknown, and never a zero: a missing reason must not become a missing state.
 *
 * @param axis - The axis nothing measured.
 * @returns The reason, naming the axis.
 */
function unregisteredReason(axis: HealthAxisIdV1): string {
  return `${axis} was not measured: no check registered a measurement for this run.`;
}

/** One axis's actual measurement, as the check that measured it supplies it. */
export type HealthAxisMeasurementV1 = Pick<
  HealthAxisReportV1,
  "count" | "population" | "items" | "direction"
> & {
  /**
   * REQUIRED: one sentence naming exactly what `population` counted.
   *
   * Required on the MEASUREMENT rather than on the report, because the check is the
   * only thing that knows what it read: a shared default here would let every axis
   * inherit whichever sentence was written first, and a wrong label is worse than a
   * missing one — it is a denominator stated confidently and untruthfully.
   */
  readonly populationLabel: string;
};

/**
 * One axis's entries: a single one when the axis has one direction, or a list when it has
 * several (A1, A5), one entry per direction.
 *
 * A union rather than "always a list" so an axis with a single direction keeps
 * supplying the plain object it always has, and its call sites do not learn a shape
 * that buys them nothing.
 */
export type HealthAxisMeasurementsV1 =
  | HealthAxisEntryV1
  | readonly HealthAxisEntryV1[];

/**
 * A direction this axis could NOT measure, stated with the reason why.
 *
 * WHY A DIRECTION NEEDS THIS AND NOT ONLY AN AXIS. `no-verificado` was expressible for a
 * whole axis — a run registers no measurement for it and the report says so — but not for
 * one DIRECTION of an axis whose other direction WAS measured. A5 is exactly that case: one
 * of its directions has a state an export document can reach, and the other has no state at
 * all that this repository's exporter can produce, so it is not clean but unreachable — and
 * a measured zero over it would be a green that proves nothing.
 *
 * The reason is VERBATIM in the report, and it is what carries the entry's meaning: the
 * entry is rendered through the same `no-verificado` path as an axis nothing measured, so
 * its `count` and `population` come back as `0` — figures the report's type requires and
 * that must not be read as a measurement — while `populationLabel` and `direction` stay
 * absent. The `state` beside this reason is what says the zeros are not a measurement;
 * leaving a figure there without that qualification would be the same lie in a smaller
 * font.
 */
export interface HealthAxisUnmeasurableV1 {
  /**
   * REQUIRED: why this direction has no measurement — the state it reports is unreachable,
   * or the run could not read what it would take to measure it.
   */
  readonly unmeasurableReason: string;
}

/** One entry an axis registers: a measurement, or "this direction has none, because …". */
export type HealthAxisEntryV1 = HealthAxisMeasurementV1 | HealthAxisUnmeasurableV1;

/** What one run knows when it builds its health block. */
export interface HealthRunV1 {
  /** True when the run resolved recorded source rows to measure against. */
  readonly hasRecordedSources: boolean;
  /**
   * The axes this run actually measured, by id.
   *
   * An axis that is ABSENT is reported `no-verificado`; it is never dropped from
   * the report and never rendered as a zero.
   */
  readonly measured?: Readonly<Partial<Record<HealthAxisIdV1, HealthAxisMeasurementsV1>>>;
}

/** The scope block every report carries, from the constants above. */
const SCOPE: HealthScopeV1 = {
  axes: "concept-pages",
  existingRules: "generic",
  excludedCategories: [],
  statement: HEALTH_SCOPE_STATEMENT,
};

/** An axis nothing measured, stated with the reason that says why. */
function unmeasured(axis: HealthAxisIdV1, reason: string): HealthAxisReportV1 {
  return { axis, state: "no-verificado", count: 0, population: 0, reason, items: [] };
}

/**
 * Why a supplied measurement cannot be reported as a measurement, or `undefined`
 * when it can.
 *
 * A measurement is only a measurement when `population > 0 && count <= population
 * && (count === 0 || items.length > 0) && populationLabel.trim() !== ""`. Each failed
 * invariant gets its OWN sentence, because "0 of 0", "9 of 2", "3 findings, none
 * named" and "a population nobody described" are four different defects and a shared
 * "invalid measurement" reason would leave a reader unable to tell which one the check
 * made.
 *
 * The invariants live in one function each, listed in {@link REFUSAL_CHECKS}, rather
 * than as one long chain of `if`s: the list IS the order they are checked in, and a
 * fifth invariant is a fifth entry instead of a fifth branch inside a function nobody
 * wants to re-read.
 *
 * @param axis - The axis whose check produced the measurement, named in the reason.
 * @param measurement - What the check claims it found, and over how much.
 * @returns The reason naming the broken invariant, or `undefined` when the
 *   measurement stands on its own.
 */
function refusalReason(
  axis: HealthAxisIdV1,
  measurement: HealthAxisMeasurementV1,
): string | undefined {
  for (const refusal of REFUSAL_CHECKS) {
    const reason = refusal(axis, measurement);
    if (reason !== undefined) return reason;
  }
  return undefined;
}

/** One invariant a measurement must satisfy, stated as why it failed when it did not. */
type RefusalCheck = (
  axis: HealthAxisIdV1,
  measurement: HealthAxisMeasurementV1,
) => string | undefined;

/**
 * Why "0 of 0" cannot be reported: a count over nothing proves nothing.
 *
 * @param axis - The axis being checked.
 * @param measurement - The supplied measurement.
 * @returns The reason, or `undefined` when the population stands.
 */
function emptyPopulationReason(
  axis: HealthAxisIdV1,
  { population }: HealthAxisMeasurementV1,
): string | undefined {
  if (Number.isInteger(population) && population > 0) return undefined;
  return `${axis} was not measured: its population is ${population}, and a count over nothing proves nothing.`;
}

/**
 * Why a count larger than its own population cannot be reported.
 *
 * @param axis - The axis being checked.
 * @param measurement - The supplied measurement.
 * @returns The reason, or `undefined` when the count fits its population.
 */
function overCountReason(
  axis: HealthAxisIdV1,
  { count, population }: HealthAxisMeasurementV1,
): string | undefined {
  if (Number.isInteger(count) && count >= 0 && count <= population) return undefined;
  return `${axis} was not measured: its count (${count}) exceeds the population it was measured against (${population}).`;
}

/**
 * Why a positive count that names none of its findings cannot be reported: "3 stale
 * pages" with no page named is a number a reader cannot act on.
 *
 * @param axis - The axis being checked.
 * @param measurement - The supplied measurement.
 * @returns The reason, or `undefined` when every finding is named.
 */
function unnamedFindingsReason(
  axis: HealthAxisIdV1,
  { count, items }: HealthAxisMeasurementV1,
): string | undefined {
  if (count === 0 || items.length > 0) return undefined;
  return `${axis} was not measured: it claims ${count} finding(s) but named none of them.`;
}

/**
 * Why a population nobody described cannot be reported.
 *
 * Checked at runtime, not only in the type: a JavaScript caller, a JSON payload or an
 * `as` cast reaches this function with the label missing entirely.
 *
 * @param axis - The axis being checked.
 * @param measurement - The supplied measurement.
 * @returns The reason, or `undefined` when the population is labelled.
 */
function unlabelledPopulationReason(
  axis: HealthAxisIdV1,
  { population, populationLabel }: HealthAxisMeasurementV1,
): string | undefined {
  if (typeof populationLabel === "string" && populationLabel.trim() !== "") return undefined;
  return `${axis} was not measured: it reports a population of ${population} without saying what it counted, and an unlabelled population is a number a reader cannot interpret.`;
}

/**
 * Why a measurement that states no direction cannot be reported on a MULTI-direction axis.
 *
 * Only enforced when the axis reports more than one entry: there the id alone no longer
 * identifies the population, so an entry without a direction is a count whose denominator
 * a reader cannot name. A single-direction axis needs no direction, and none is invented
 * for it.
 *
 * @param axis - The axis being checked.
 * @param measurement - The supplied measurement.
 * @param severalDirections - True when this axis reports more than one entry.
 * @returns The reason, or `undefined` when the entry can be told apart.
 */
function directionReason(
  axis: HealthAxisIdV1,
  { direction }: HealthAxisMeasurementV1,
  severalDirections: boolean,
): string | undefined {
  if (!severalDirections) return undefined;
  if (typeof direction === "string" && direction.trim() !== "") return undefined;
  return `${axis} was not measured: this axis reports several directions and one of its entries states none, so a reader cannot tell which population its count describes.`;
}

/**
 * Every invariant a reported measurement must satisfy, in the order they are checked.
 *
 * Even an unlabelled population is checked LAST, so a measurement that is both empty
 * and unlabelled is reported as the empty one: that is the grosser defect, and naming
 * it first is what keeps the reasons actionable.
 */
const REFUSAL_CHECKS: readonly RefusalCheck[] = [
  emptyPopulationReason,
  overCountReason,
  unnamedFindingsReason,
  unlabelledPopulationReason,
];

/**
 * The entries this run registered for one axis, as a list.
 *
 * @param supplied - One entry, a list of them, or nothing at all.
 * @returns The entries, empty when the axis registered none.
 */
function measurementsOf(
  supplied: HealthAxisMeasurementsV1 | undefined,
): readonly HealthAxisEntryV1[] {
  if (supplied === undefined) return [];
  return Array.isArray(supplied) ? supplied : [supplied as HealthAxisEntryV1];
}

/**
 * The reason an entry states for a direction that has no measurement, or `undefined` when
 * the entry is a measurement.
 *
 * Checked BEFORE the measurement invariants, because an unmeasurable entry carries no count
 * to check: sending it through them would report it as an empty population, which is a
 * different defect from the one its own reason names.
 *
 * A blank reason is refused rather than obeyed: "this direction has no measurement", with no
 * explanation, cannot be told apart from a check nobody wrote.
 *
 * @param axis - The axis the entry belongs to.
 * @param entry - One registered entry.
 * @returns The reason to report, or `undefined` when the entry is a measurement.
 */
function declaredUnmeasurableReason(
  axis: HealthAxisIdV1,
  entry: HealthAxisEntryV1,
): string | undefined {
  const declared = (entry as Partial<HealthAxisUnmeasurableV1>).unmeasurableReason;
  if (declared === undefined) return undefined;
  if (typeof declared === "string" && declared.trim() !== "") return declared;
  return `${axis} was not measured: one of its directions states that it has no measurement and gives no reason, and an unexplained unknown cannot be told apart from an unchecked axis.`;
}

/**
 * One entry for a measurement that stands on its own, direction and all.
 *
 * @param axis - The axis it belongs to.
 * @param measurement - What the check measured.
 * @returns The report entry, with the label and direction verbatim.
 */
function measuredEntry(
  axis: HealthAxisIdV1,
  measurement: HealthAxisMeasurementV1,
): HealthAxisReportV1 {
  const { count, population, populationLabel, direction, items } = measurement;
  const stated = typeof direction === "string" && direction.trim() !== "" ? direction : undefined;
  return {
    axis,
    state: "measured",
    count,
    population,
    // Verbatim: the check counted it, so the check describes it.
    populationLabel,
    ...(stated === undefined ? {} : { direction: stated }),
    items,
  };
}

/**
 * One entry of one axis: a measurement when the entry can stand on its own, an honest
 * unknown when it cannot.
 *
 * Each direction is judged SEPARATELY. A1's two directions read different tables and A5's
 * two read different halves of one document, so a run can measure one and not the other;
 * demoting the whole axis because half of it was unmeasurable would hide the half that was.
 *
 * @param axis - The axis this entry belongs to.
 * @param entry - One registered entry: a measurement, or a declared absence.
 * @param severalDirections - True when the axis reports more than one entry.
 * @returns The entry, measured or `no-verificado`, never dropped and never a bare zero.
 */
function entryReport(
  axis: HealthAxisIdV1,
  entry: HealthAxisEntryV1,
  severalDirections: boolean,
): HealthAxisReportV1 {
  const declared = declaredUnmeasurableReason(axis, entry);
  if (declared !== undefined) return unmeasured(axis, declared);
  const measurement = entry as HealthAxisMeasurementV1;
  const refusal = refusalReason(axis, measurement)
    ?? directionReason(axis, measurement, severalDirections);
  if (refusal !== undefined) return unmeasured(axis, refusal);
  return measuredEntry(axis, measurement);
}

/**
 * One axis: its measurement entries when it has them, an honest unknown when it does not.
 *
 * @param axis - The axis to report.
 * @param run - What this run resolved and measured.
 * @returns One entry per direction, in the order the check supplied them.
 */
function axisReports(axis: HealthAxisIdV1, run: HealthRunV1): readonly HealthAxisReportV1[] {
  if (AXES_NEEDING_RECORDED_SOURCES[axis] && !run.hasRecordedSources) {
    return [unmeasured(axis, HEALTH_NO_RECORDED_SOURCES_REASON)];
  }
  const supplied = measurementsOf(run.measured?.[axis]);
  if (supplied.length === 0) {
    return [unmeasured(axis, unregisteredReason(axis))];
  }
  const severalDirections = supplied.length > 1;
  return supplied.map((entry) => entryReport(axis, entry, severalDirections));
}

/**
 * Build the health block for one lint run.
 *
 * Always lists ALL eight axes, in {@link HEALTH_AXIS_IDS} order, with an axis repeated
 * ADJACENTLY once per direction it reports (A1 can report two; see that constant).
 * Nothing here reads or writes a page: it formats what the checks measured, and states
 * plainly what they did not.
 *
 * @param run - Which inputs the run resolved, and what it measured.
 * @returns The health block, with an explicit state on every entry.
 */
export function buildHealthReportV1(run: HealthRunV1): HealthReportV1 {
  return {
    scope: SCOPE,
    axes: HEALTH_AXIS_IDS.flatMap((axis) => axisReports(axis, run)),
    attribution: measureAttribution(),
  };
}
