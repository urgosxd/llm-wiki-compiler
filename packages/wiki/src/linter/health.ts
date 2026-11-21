/**
 * @file src/linter/health.ts
 * @description The report substrate the wiki health axes ride on: a per-axis
 * measurement that carries the POPULATION it was measured against, and a third
 * state for "could not be measured at all" (`odd/tasks/wiki-health-lint.md` S5).
 *
 * WHY A COUNT ALONE IS A LIE. "0 broken wikilinks" out of 3 pages is a
 * different fact from 0 out of 3000, and a report that shows only the numerator
 * cannot tell them apart. Every axis therefore reports `count` beside
 * `population`, and names the items it found rather than only how many.
 *
 * AND A POPULATION WITH NO LABEL IS THE SAME LIE. "0 of 300" over concept pages is
 * a different fact from "0 of 300" over concept pages AND query pages: same digits,
 * different denominator, and a reader cannot tell which one they were handed. So a
 * measurement also carries `populationLabel`, one sentence naming exactly what was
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
 * concept pages; the `errors`/`warnings`/`info` totals a caller already gets come
 * from the existing 15 rules, whose scope is `generic` and therefore covers
 * query pages too (`packages/wiki/src/rules-shared.ts` builds `generic` from both
 * directories). Two numbers, two populations, so {@link HEALTH_SCOPE_STATEMENT}
 * names both in words — silence about which population a number describes is
 * what made a reader believe a running dimension did not exist (S10).
 */

/** The five health axes, in the order the report lists them. */
export type HealthAxisIdV1 =
  | "A1-coverage" | "A2-freshness" | "A3-fake-source"
  | "A4-broken-wikilink" | "A5-link-graph";

/**
 * The axis ids in documented order (A1…A5).
 *
 * ORDER IS THE CONTRACT: the report lists the axes in exactly this order, so a
 * consumer that reads `axes[0]` reads coverage and nothing else.
 */
export const HEALTH_AXIS_IDS: readonly HealthAxisIdV1[] = [
  "A1-coverage",
  "A2-freshness",
  "A3-fake-source",
  "A4-broken-wikilink",
  "A5-link-graph",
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

/** One axis, as the report states it. */
export interface HealthAxisReportV1 {
  readonly axis: HealthAxisIdV1;
  readonly state: HealthMeasurementStateV1;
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
   * REQUIRED when `state` is `no-verificado`: why nothing was measured, or which
   * invariant a supplied measurement failed.
   */
  readonly reason?: string;
  /** The named findings, not only their number. */
  readonly items: readonly HealthItemV1[];
}

/** Which population each half of a lint report describes. */
export interface HealthScopeV1 {
  readonly axes: "concept-pages";
  readonly existingRules: "generic";
  readonly excludedCategories: readonly ["queries"];
  /** Human sentence naming both populations; see {@link HEALTH_SCOPE_STATEMENT}. */
  readonly statement: string;
}

/**
 * How much of the primary source a page's compilation is attributable to.
 *
 * S13: only the primary source is relational (`wiki.pages.source_identity`);
 * additional sources live inside `wiki.pages.attribution_gaps` JSON and are
 * relationally invisible. That limit is stated rather than silently assumed, so
 * the sub-dimension carries its own `no-verificado` until T8 measures it.
 */
export interface HealthAttributionV1 {
  readonly state: HealthMeasurementStateV1;
  readonly reason: string;
}

/** The whole health block a lint report carries. */
export interface HealthReportV1 {
  readonly scope: HealthScopeV1;
  readonly axes: readonly HealthAxisReportV1[];
  readonly attribution: HealthAttributionV1;
}

/**
 * The scope sentence, in one place so a test can pin it verbatim.
 *
 * It names BOTH populations because they genuinely differ: the health axes count
 * concept pages only, while the severity totals above them come from the existing
 * generic-scope rules, which cover concept pages and query pages.
 */
export const HEALTH_SCOPE_STATEMENT =
  "Health axes measure concept pages only; query pages are not counted in any axis. " +
  "The errors, warnings and info totals above come from the existing rules, " +
  "which cover both concept pages and query pages.";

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
 * Why attribution reports nothing yet.
 *
 * The axes measure primary-source coverage; whether a page's other sources are
 * attributed is a separate sub-dimension (S13) that no check measures today.
 */
export const HEALTH_ATTRIBUTION_REASON =
  "Primary-source coverage is what the health axes measure; additional " +
  "attribution is unverified.";

/**
 * Axes whose measurement joins pages against RECORDED SOURCE ROWS.
 *
 * A1 asks whether a page has a source and whether a source produced a page; A2
 * asks whether the page still matches the source's content; A3 asks whether the
 * page's source reference resolves. With no recorded sources all three are
 * unmeasurable, while A4 (a wikilink target in this Stack) and A5 (a derived view
 * versus what it derives from) are page-level questions that do not need them.
 */
const AXES_NEEDING_RECORDED_SOURCES: Readonly<Record<HealthAxisIdV1, boolean>> = {
  "A1-coverage": true,
  "A2-freshness": true,
  "A3-fake-source": true,
  "A4-broken-wikilink": false,
  "A5-link-graph": false,
};

/**
 * Why an axis still reports `no-verificado` when nothing registered it.
 *
 * One entry per axis that HAS no check yet, deliberately: the reason names the axis it
 * belongs to, and a task that implements an axis DELETES ITS ENTRY rather than editing
 * a shared default, so the remaining unmeasured axes cannot be forgotten.
 *
 * A1's entry is gone because T2 registered a check for it
 * (`packages/wiki/src/linter/coverage.ts`). On a file-backed project A1 is still an
 * unknown, and says so through {@link HEALTH_NO_RECORDED_SOURCES_REASON} rather than
 * through this table.
 */
const UNMEASURED_AXIS_REASONS: Readonly<Partial<Record<HealthAxisIdV1, string>>> = {
  "A2-freshness": "A2 freshness is not measured yet: no page-versus-source comparison is registered.",
  "A3-fake-source": "A3 fake source is not measured yet: no reference-resolution check is registered.",
  "A4-broken-wikilink": "A4 broken wikilink is not reported as an axis yet: the existing rule " +
    "reports findings without a population.",
  "A5-link-graph": "A5 link-graph integrity is not measured yet: no derived-view agreement check " +
    "is registered.",
};

/**
 * What an axis says when nothing measured it AND no reason was recorded for it.
 *
 * Reachable only for an axis whose table entry was deleted by the task that measured it,
 * reached by a run that could not measure it. The axis still states an unknown, and
 * never a zero: a missing reason must not become a missing state.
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
  "count" | "population" | "items"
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
  readonly measured?: Readonly<Partial<Record<HealthAxisIdV1, HealthAxisMeasurementV1>>>;
}

/** The scope block every report carries, from the constants above. */
const SCOPE: HealthScopeV1 = {
  axes: "concept-pages",
  existingRules: "generic",
  excludedCategories: ["queries"],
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

/** One axis: a measurement when there is one, an honest unknown when there is not. */
function axisReport(axis: HealthAxisIdV1, run: HealthRunV1): HealthAxisReportV1 {
  if (AXES_NEEDING_RECORDED_SOURCES[axis] && !run.hasRecordedSources) {
    return unmeasured(axis, HEALTH_NO_RECORDED_SOURCES_REASON);
  }
  const measurement = run.measured?.[axis];
  if (measurement === undefined) {
    return unmeasured(axis, UNMEASURED_AXIS_REASONS[axis] ?? unregisteredReason(axis));
  }
  const refusal = refusalReason(axis, measurement);
  if (refusal !== undefined) return unmeasured(axis, refusal);
  return {
    axis,
    state: "measured",
    count: measurement.count,
    population: measurement.population,
    // Verbatim: the check counted it, so the check describes it.
    populationLabel: measurement.populationLabel,
    items: measurement.items,
  };
}

/**
 * Build the health block for one lint run.
 *
 * Always lists ALL five axes, in {@link HEALTH_AXIS_IDS} order. Nothing here reads
 * or writes a page: it formats what the checks measured, and states plainly what
 * they did not.
 *
 * @param run - Which inputs the run resolved, and what it measured.
 * @returns The health block, with an explicit state on every axis.
 */
export function buildHealthReportV1(run: HealthRunV1): HealthReportV1 {
  return {
    scope: SCOPE,
    axes: HEALTH_AXIS_IDS.map((axis) => axisReport(axis, run)),
    attribution: { state: "no-verificado", reason: HEALTH_ATTRIBUTION_REASON },
  };
}
