/**
 * @file packages/foundation/src/health-report.ts
 * @description The one health-report shape both dimensions name: a count BESIDE the
 * population it was measured against, the named items it found, and a third state for
 * an axis that could not be measured at all.
 *
 * ## Why this module exists, and why it is in the bottom layer
 *
 * `odd/tasks/kg-graph-health.md` (D1, option C) required the graph health report to
 * keep the conventions the wiki linter established in `feat/wiki-health-lint` — S3
 * population, S4 named items, S5 the third state, S6 scope in words — and forbade
 * reaching across `wiki ↔ kg` to borrow them (S12). A shape two dimensions must both
 * name belongs in `@repo/foundation`, the only package both may import and which
 * imports neither. So the conventions are declared ONCE here, adopted by the graph
 * dimension, and held to the wiki's live contract by a compatibility test in
 * `@repo/api` — the one package permitted to see both sides.
 *
 * This module deliberately declares no `verdict`, no severity, no `direction` and no
 * `deterministicErrors`. S7 is the reason: `deterministicErrors` was removed from the
 * wiki report because nothing read it, and a field nothing consumes is a claim nobody
 * checks. Every field below is read by a consumer in this unit or by the test that
 * pins it.
 *
 * ## Why a count alone would be a lie
 *
 * "0 broken relationships" out of 4 rows is a different fact from 0 out of 400,000,
 * and a report showing only the numerator cannot tell them apart. So an axis states
 * `count` beside `population`, and `populationLabel` names what that denominator
 * counted — the same digits over two different denominators are two different facts.
 *
 * ## Why the named items travel with the aggregate
 *
 * "7 rejected entities" is a number a reader cannot act on; seven entity ids are. So
 * an axis carries `items`, and a caller that reports a count names what it counted.
 *
 * ## Why `no-verificado` exists, and why it is not a zero
 *
 * Staleness for the graph dimension cannot be computed at all: nothing records which
 * document an extraction consumed. Reporting `0 stale` there would be a green that
 * proves nothing, because it reads exactly like a measurement that found nothing. The
 * third state is the honest alternative — a REFUSED measurement, carrying the reason
 * it was refused, and carrying no figure a reader could mistake for a result.
 *
 * ## Why `measured-empty` exists
 *
 * An empty database and an unmeasurable axis must not look alike. A measured axis over
 * a population of zero is a SUCCESSFUL measurement of nothing, which is `measured-empty`
 * — the third member of the union and the one the wiki union does not have. Without it,
 * `count: 0, population: 0` renders either as a clean zero (a lie) or as a refusal (also
 * a lie, in the other direction).
 *
 * ## Why the state is DERIVED instead of declared
 *
 * If `state` were an input, every caller would be trusted to get it right, and the one
 * caller that passed `measured` with `population: 0` would reinstate the defect this
 * file exists to prevent — silently, in production, with a green test suite. So the
 * state is not a field a caller fills: {@link measuredAxis} derives it from the
 * population, and {@link refusedAxis} is the only way to state a refusal. A field a
 * consumer is trusted to fill is a field that can lie, and this one cannot be filled.
 *
 * The same reasoning turns the invariants into THROWS rather than documentation. A
 * negative count, a count larger than its own denominator, and a refusal with no reason
 * are each refused by name, with the axis id in the message: nothing is clamped,
 * coerced or quietly repaired, because a repaired lie is still a lie and the caller
 * learns nothing.
 *
 * ## One field, two meanings, one state each
 *
 * `reason` answers "why" for BOTH states and the two questions are not the same one:
 *
 * - On a MEASURED axis it explains the FIGURE — why this number is what it is. A
 *   structurally zero count ("0 because no column records an owner") and a zero that
 *   means nothing found are the same digits and different facts, and only the reason
 *   separates them. It is OPTIONAL there: most measurements need no explanation, and a
 *   mandatory field nobody can fill honestly becomes a sentence invented to satisfy a
 *   type.
 * - On a REFUSED (`no-verificado`) axis it explains the ABSENCE — why this axis was not
 *   measured at all. It is REQUIRED there, because an unexplained unknown cannot be told
 *   apart from an axis nobody checked, and the refusal carries no figure a reader could
 *   mistake for a result.
 *
 * The field is shared deliberately: a single "why" travels with the record wherever the
 * record is persisted, and splitting it into two fields would let a consumer read one and
 * never the other. What keeps the two honest is the constructor — {@link measuredAxis}
 * refuses a supplied explanation that is blank or whitespace, and {@link refusedAxis}
 * refuses a missing one.
 */

/**
 * Every state a health axis can be in, in the order the contract lists them.
 *
 * A runtime tuple rather than only a type, because a consumer that validates a
 * persisted or transported report — and a test that pins the union's members — needs
 * to enumerate the states without duplicating the list.
 */
export const HEALTH_MEASUREMENT_STATES = [
  "measured",
  "measured-empty",
  "no-verificado",
] as const;

/**
 * One axis's state.
 *
 * `measured` means the axis was measured over a non-empty population, whether or not
 * it found anything. `measured-empty` means it was measured over a population of zero:
 * a real measurement of nothing. `no-verificado` means it could not be measured at
 * all, and `reason` says why — it is never a zero wearing a different name.
 */
export type HealthMeasurementState = (typeof HEALTH_MEASUREMENT_STATES)[number];

/**
 * One named finding an axis reports — which entity, which relationship, which row.
 *
 * The aggregate goes in `count`; this is what a reader can act on. Both fields are
 * plain strings on purpose: this package may not name a wiki or a KG type, so the
 * identifier is whatever the measuring dimension calls the thing.
 */
export interface HealthNamedItem {
  readonly id: string;
  readonly detail: string;
}

/**
 * One axis, as a report states it.
 *
 * Field for field the shape the wiki linter already ships in
 * `HealthAxisReportV1` (`packages/wiki/src/linter/health.ts`), minus that report's
 * wiki-specific `direction`: the graph axes have one direction each, and S7 forbids a
 * field nothing consumes.
 */
export interface HealthAxisRecord {
  /** Which axis this is, named by the dimension that measured it. */
  readonly axis: string;
  /** Derived by the constructors below, never written by a caller. */
  readonly state: HealthMeasurementState;
  /** What the axis found; `0` when `state` is `no-verificado`. */
  readonly count: number;
  /** How much it was measured against; `0` when `state` is `no-verificado`. */
  readonly population: number;
  /** What `population` counted, in words, whenever there is a population to describe. */
  readonly populationLabel?: string;
  /**
   * Why, in two senses that the state tells apart. When `state` is `no-verificado` it is
   * the reason the axis was NOT measured, and it is always present. When the axis WAS
   * measured it is optional and explains the count itself — why this number is what it
   * is — which is what lets a structurally zero count say so.
   */
  readonly reason?: string;
  /** The named findings, never only their number. */
  readonly items: readonly HealthNamedItem[];
}

/**
 * A whole health report: what was in scope, in words, and one record per axis.
 *
 * `scope.statement` exists because a number whose population a reader cannot identify
 * is uninterpretable: the graph readers disagree about which graph they read (wide or
 * accepted-only), so the report must say which one it measured rather than leave a
 * reader to assume.
 */
export interface HealthReport {
  readonly scope: { readonly statement: string };
  readonly axes: readonly HealthAxisRecord[];
}

/**
 * What a measured axis is built from. No `state`: it is derived, not declared.
 */
export interface MeasuredAxisInput {
  /** Which axis this is. Named in every refusal message. */
  readonly axis: string;
  /** What the axis found, over `population`. */
  readonly count: number;
  /** How much it was measured against. `0` yields `measured-empty`. */
  readonly population: number;
  /** What `population` counted, in words, when the axis states a population. */
  readonly populationLabel?: string;
  /**
   * Why this figure is what it is, when the figure needs saying — a zero whose cause is
   * structural, for instance. Optional: a measurement that speaks for itself omits it,
   * and a blank one is refused rather than carried.
   */
  readonly reason?: string;
  /** The named findings this axis produced. */
  readonly items: readonly HealthNamedItem[];
}

/**
 * What a refused axis is built from.
 *
 * `reason` is required BECAUSE a refusal without one cannot be told apart from an axis
 * nobody checked. The type makes it required and {@link refusedAxis} enforces it, since
 * a JavaScript caller or a persisted payload reaches the same function with the field
 * simply absent.
 */
export interface RefusedAxisInput {
  /** Which axis this is. Named in every refusal message. */
  readonly axis: string;
  /** Why the axis could not be measured. Blank is refused. */
  readonly reason: string;
}

/**
 * Refuse a figure that is not a whole number of at least zero.
 *
 * `NaN` is included deliberately: `NaN > population` is false, so without this check a
 * `NaN` count would pass every other invariant and be reported as a measurement.
 *
 * @param name - Which figure is being checked, so the message is specific.
 * @param axis - The axis it belongs to, named in the message.
 * @param value - The figure the caller supplied.
 * @throws {Error} When `value` is fractional, `NaN`, infinite or negative.
 */
function assertWholeNonNegative(name: "count" | "population", axis: string, value: number): void {
  if (Number.isInteger(value) && value >= 0) return;
  throw new Error(
    `health axis "${axis}": its ${name} is ${String(value)}, and a ${name} must be a whole number ` +
      `of at least 0 — a fractional or negative figure is not a measurement.`,
  );
}

/**
 * Refuse a count that does not fit inside the population it was measured against.
 *
 * It is the mirror image of an omission: a numerator larger than its own denominator
 * cannot be true, so a report that states one is wrong in a way no reader can detect
 * from the digits alone.
 *
 * @param axis - The axis the figures belong to, named in the message.
 * @param count - What the axis claims it found.
 * @param population - What it claims to have measured over.
 * @throws {Error} When `count` exceeds `population`. Never clamps.
 */
function assertCountFitsPopulation(axis: string, count: number, population: number): void {
  if (count <= population) return;
  throw new Error(
    `health axis "${axis}": its count (${String(count)}) exceeds its population (${String(population)}), ` +
      `and a count outside its own denominator is a lie.`,
  );
}

/**
 * Refuse a refusal that does not say why it was refused.
 *
 * @param axis - The axis being refused, named in the message.
 * @param reason - Why it could not be measured; blank and absent are both refused.
 * @throws {Error} When `reason` is absent or blank. Never invents one.
 */
function assertStatedReason(axis: string, reason: string): void {
  if (typeof reason === "string" && reason.trim() !== "") return;
  throw new Error(
    `health axis "${axis}": an axis that could not be measured must state its reason, and its ` +
      `reason is ${reason === undefined ? "absent" : "blank"} — an unexplained unknown cannot be ` +
      `told apart from an axis nobody checked.`,
  );
}

/**
 * Refuse an explanation that explains nothing.
 *
 * A measured axis does not need a reason, but a supplied one has to say something: `""`
 * and `"   "` reach a consumer as an explanation that is present and empty, which reads
 * as "there is a reason and it is nothing" rather than as "no reason was given". The
 * absent case is legal; the empty one is not, and the difference is the point.
 *
 * @param axis - The axis it belongs to, named in the message.
 * @param reason - The explanation the caller supplied, if any.
 * @throws {Error} When `reason` is present but blank.
 */
function assertSuppliedReasonIsNotBlank(axis: string, reason: string): void {
  if (reason.trim() !== "") return;
  throw new Error(
    `health axis "${axis}": its reason is blank, and an axis that carries a reason must say ` +
      `something — omit the reason instead of supplying an empty one.`,
  );
}

/**
 * Build the record for an axis that WAS measured, deriving its state from the population.
 *
 * `population === 0` yields `measured-empty`, never `measured`: a measurement of nothing
 * is a measurement, and stating it as a clean figure is the defect the third member of
 * the union exists to prevent.
 *
 * An optional `reason` travels with the record and explains the FIGURE — why this number
 * is what it is — which is a different statement from a refusal's reason and is why it is
 * optional here and required there.
 *
 * @param input - What the axis found, over how much, which items it named, and optionally
 *   why the figure is what it is.
 * @returns The record, with `state`, `count`, `population` and `items` carried through,
 *   plus `reason` when one was supplied.
 * @throws {Error} When a figure is not a whole number of at least zero, when `count`
 *   exceeds `population`, or when a supplied `reason` is blank. Nothing is clamped or
 *   coerced.
 */
export function measuredAxis(input: MeasuredAxisInput): HealthAxisRecord {
  const { axis, count, population, populationLabel, reason, items } = input;
  assertWholeNonNegative("count", axis, count);
  assertWholeNonNegative("population", axis, population);
  assertCountFitsPopulation(axis, count, population);
  if (reason !== undefined) assertSuppliedReasonIsNotBlank(axis, reason);
  return {
    axis,
    state: population === 0 ? "measured-empty" : "measured",
    count,
    population,
    ...(populationLabel === undefined ? {} : { populationLabel }),
    ...(reason === undefined ? {} : { reason }),
    // Copied, so the caller cannot change a report after the fact by holding its array.
    items: [...items],
  };
}

/**
 * Build the record for an axis that could NOT be measured — a refusal, never a zero.
 *
 * The figures are fixed at `0` and the item list is empty because nothing was read:
 * they are here only because the record's type requires them, and `state` is what stops
 * a reader mistaking them for a measurement.
 *
 * @param input - Which axis, and why it could not be measured.
 * @returns The record in `no-verificado`, carrying the reason verbatim.
 * @throws {Error} When `reason` is absent or blank.
 */
export function refusedAxis(input: RefusedAxisInput): HealthAxisRecord {
  const { axis, reason } = input;
  assertStatedReason(axis, reason);
  return { axis, state: "no-verificado", count: 0, population: 0, reason, items: [] };
}
