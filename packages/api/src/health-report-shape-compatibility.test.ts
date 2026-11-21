/**
 * @file packages/api/src/health-report-shape-compatibility.test.ts
 * @description The tripwire that keeps the graph health report and the wiki health
 * report speaking ONE shape: the day the wiki linter's per-axis record stops fitting
 * the shared record in `@repo/foundation`, this file stops compiling instead of the
 * two reports drifting apart quietly.
 *
 * WHY A TEST AND NOT A SHARED DECLARATION (S8). `odd/tasks/kg-graph-health.md` D1
 * ruled option C: T2 declares the shared shape in `@repo/foundation` and adopts it in
 * the graph dimension, and the wiki's shipped response contract stays untouched in
 * this unit. The risk that ruling creates is exactly this file's subject — two
 * declarations of one structure, free to disagree. So the agreement is not promised
 * in prose, it is ASSERTED, in the two directions that can actually break:
 *
 * 1. COMPILE TIME. `HealthAxisReportV1` must stay assignable to `HealthAxisRecord`.
 *    Rename `population`, drop `items`, or narrow `state` to a value the shared union
 *    does not carry, and {@link WIKI_AXIS_FITS_THE_SHARED_AXIS} becomes `false`, which
 *    is not assignable to its `true` annotation. There is no cast and no `@ts-ignore`
 *    anywhere in this file: a cast here would be a green light wired to nothing. The
 *    helper that answers that question is TUPLE-WRAPPED on purpose, because the obvious
 *    `A extends B ? true : false` distributes over a union and lets a union drifted by one
 *    member compile — {@link WIKI_STATE_DRIFTED_BY_ONE_MEMBER_DOES_NOT_FIT} is the pin that
 *    proves it no longer does; see the `Extends` docstring for the measurement.
 * 2. RUNTIME. A real report, built by the wiki linter's own builder, must carry the
 *    shared field names on every axis and state only values from the shared tuple.
 *    The builder is `buildHealthReportV1` (`packages/wiki/src/linter/health.ts:579`);
 *    it is pure, takes no database and calls no model, so this pin needs no fixture.
 *
 * ONE DELIBERATE DIVERGENCE, PINNED. The shared union has THREE states and the wiki
 * union has TWO: the wiki has no `measured-empty`, and adding it would change the
 * shipped wiki contract. That is the whole reason this pin exists rather than a single
 * import, so the subset relation is asserted explicitly instead of being left to a
 * reader's inference.
 *
 * WHY THE WIKI MODULE IS REACHED BY RELATIVE PATH. `@repo/wiki`'s `exports` map
 * publishes no linter subpath, and this unit may not modify `packages/wiki` at all, so
 * there is no specifier to write that resolves. The join is legal here and only here:
 * `packages/api` is the sanctioned joiner (eslint.config.mjs turns
 * `no-restricted-imports` off for that zone), and `api → wiki` is the permitted
 * direction. The alternative — a copy of the wiki types in this file — would compare
 * the shared shape with itself, which is the decoration this file exists to refuse.
 */
import { describe, expect, it } from "vitest";
import {
  HEALTH_MEASUREMENT_STATES,
  type HealthAxisRecord,
  type HealthMeasurementState,
} from "@repo/foundation/health-report";
import {
  buildHealthReportV1,
  type HealthAxisReportV1,
  type HealthMeasurementStateV1,
} from "../../wiki/src/linter/health.js";

/**
 * True when `A` is assignable to `B`. The entire compile-time pin is this one line.
 *
 * WHY THE TUPLE WRAP IS REQUIRED, AND WHY IT IS NOT A STYLE CHOICE. `A extends B ? true : false`
 * is a DISTRIBUTIVE conditional: given a union `A` it evaluates once per member and unions the
 * results. A union drifted by exactly ONE member therefore yields `true | false`, which widens to
 * `boolean` — and `true` IS assignable to `boolean`, so a pin written
 * `const PIN: Extends<Drifted, Shared> = true` compiles over the very drift it exists to catch.
 * Wrapping both sides in a one-element tuple (`[A] extends [B]`) makes the conditional evaluate
 * ONCE over the whole union, so a partially drifted union resolves to `false` and the pin stops
 * compiling. A pin that cannot fail is a green light wired to nothing.
 */
type Extends<A, B> = [A] extends [B] ? true : false;

/**
 * True when `A` is NOT assignable to `B`, asked of {@link Extends} and required to answer literally
 * `false`.
 *
 * The indirection is what makes a NEGATIVE pin bite. Writing the drift pin as
 * `const PIN: Extends<Drifted, Shared> = false` would compile under either helper, because over a
 * partially drifted union a distributing `Extends` is `boolean`, and `false` is assignable to
 * `boolean`. Requiring {@link Extends} to resolve to EXACTLY `false` closes that: under a
 * distributing helper the result is `boolean`, `boolean extends false` is false, this resolves to
 * `false`, and the `= true` annotation below stops compiling.
 */
type DoesNotExtend<A, B> = Extends<A, B> extends false ? true : false;

/**
 * Pinned: the wiki linter's per-axis record still fits the shared axis record.
 *
 * Fails to compile when wiki renames `population`, drops `items`, or changes `state`
 * to a union the shared shape cannot state.
 */
const WIKI_AXIS_FITS_THE_SHARED_AXIS: Extends<HealthAxisReportV1, HealthAxisRecord> = true;

/** Pinned: every state the wiki union can state is one the shared union carries. */
const WIKI_STATE_FITS_THE_SHARED_STATE: Extends<HealthMeasurementStateV1, HealthMeasurementState> =
  true;

/**
 * Pinned: a wiki state union DRIFTED BY ONE MEMBER does not fit the shared state union.
 *
 * `HealthMeasurementStateV1 | "unmeasurable"` is the shape of the failure this file exists to
 * refuse — the wiki shipping a state the shared record cannot state — and the drifted member is
 * named here rather than borrowed, the way `KgTier | "speculative"` names the same hole in
 * `kg-lint-shape-compatibility.test.ts`. There is no cast and no `@ts-ignore`: the `true` compiles
 * ONLY because {@link DoesNotExtend} resolves to `true`, which happens ONLY because
 * {@link Extends} evaluated the drifted union as one type and answered `false`.
 */
const WIKI_STATE_DRIFTED_BY_ONE_MEMBER_DOES_NOT_FIT: DoesNotExtend<
  HealthMeasurementStateV1 | "unmeasurable",
  HealthMeasurementState
> = true;

/**
 * Every member the wiki state union declares, written out.
 *
 * `satisfies` is the second half of the subset assertion: a rename on either side stops
 * this list from type-checking, and the `Extends` pin above catches an ADDITION on the
 * wiki side that the shared union cannot state.
 */
const WIKI_STATE_MEMBERS = ["measured", "no-verificado"] as const satisfies readonly HealthMeasurementStateV1[];

/** The field names every axis record carries regardless of state (S3, S4, S5). */
const ALWAYS_PRESENT_FIELDS = ["axis", "state", "count", "population", "items"] as const;

/**
 * A real wiki health report, from the wiki linter's own builder.
 *
 * One axis is measured over a population of three and the rest are unregistered, so the
 * report carries BOTH states the wiki union can produce in one pass and the runtime
 * assertions cover each of them.
 *
 * @returns The report block the linter would attach to a lint summary.
 */
function wikiHealthReport() {
  return buildHealthReportV1({
    hasRecordedSources: true,
    measured: {
      "A4-broken-wikilink": {
        count: 0,
        population: 3,
        populationLabel: "concept pages",
        items: [],
      },
    },
  });
}

describe("the shared shape and the wiki shape are pinned to each other", () => {
  it("fits the wiki per-axis record and the wiki state union, as the compiler proves", () => {
    expect(WIKI_AXIS_FITS_THE_SHARED_AXIS).toBe(true);
    expect(WIKI_STATE_FITS_THE_SHARED_STATE).toBe(true);
  });

  it("refuses a wiki state union drifted by one member, as the compiler proves", () => {
    expect(WIKI_STATE_DRIFTED_BY_ONE_MEMBER_DOES_NOT_FIT).toBe(true);
  });

  it("carries three states in the shared union, of which the wiki union is a strict subset", () => {
    expect(HEALTH_MEASUREMENT_STATES).toEqual(["measured", "measured-empty", "no-verificado"]);
    expect(WIKI_STATE_MEMBERS).toHaveLength(2);
    for (const state of WIKI_STATE_MEMBERS) {
      expect(HEALTH_MEASUREMENT_STATES).toContain(state);
    }
    expect(new Set<string>(WIKI_STATE_MEMBERS).has("measured-empty")).toBe(false);
  });
});

describe("a real wiki report states the shared field names", () => {
  it("carries every always-present field on every axis", () => {
    const axes = wikiHealthReport().axes;

    expect(axes.length).toBeGreaterThan(0);
    for (const axis of axes) {
      for (const field of ALWAYS_PRESENT_FIELDS) {
        expect(Object.prototype.hasOwnProperty.call(axis, field)).toBe(true);
      }
    }
  });

  it("states only states the shared tuple declares, and states each one it can", () => {
    const states = wikiHealthReport().axes.map((axis) => axis.state);

    expect(states.length).toBeGreaterThan(0);
    for (const state of states) {
      expect(HEALTH_MEASUREMENT_STATES).toContain(state);
    }
    expect(new Set(states)).toEqual(new Set(["measured", "no-verificado"]));
  });
});
