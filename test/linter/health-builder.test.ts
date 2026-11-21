/**
 * @file test/linter/health-builder.test.ts
 * @description The health substrate refuses a measurement that proves nothing
 * (S5 of `odd/tasks/wiki-health-lint.md`).
 *
 * WHY THIS SUITE EXISTS. `no-verificado` is only worth anything if the object that
 * formats the report ENFORCES it. A guarantee that holds only because `lint()`
 * happens to pass no measurements today is a convention, not a guarantee: the first
 * axis to ride on this substrate (T2-T8) could hand it "0 of 0", "9 of 2" or "3
 * findings, none named" and receive `state: "measured"` back. So the builder itself
 * must refuse a measurement that cannot support its own count — and it must do so
 * WITHOUT throwing and WITHOUT clamping, because a clamped number renders as a
 * factual verdict.
 *
 * THE OTHER HALF OF A GUARD IS THAT IT MUST NOT REJECT EVERYTHING. A substrate that
 * demotes every measurement hides real findings behind `no-verificado`, so the
 * honest case is pinned here too.
 *
 * AND A POPULATION MUST SAY WHAT IT COUNTED. A number with no population lies by
 * omission; a population with no label lies the same way in the other direction —
 * "0 of 300" over concept pages and "0 of 300" over concept pages AND query pages
 * are different facts wearing the same digits. The label is therefore enforced here
 * for the same reason the population is: an axis could otherwise register a clean
 * measurement over a population nobody named.
 *
 * These cases drive `buildHealthReportV1` directly: it is the one place every axis
 * has to pass through, and it is pure, so the invariant is checked without a Stack.
 */
import { describe, expect, it } from "vitest";
import {
  buildHealthReportV1,
  type HealthAxisEntryV1,
  type HealthAxisIdV1,
  type HealthAxisMeasurementV1,
  type HealthAxisReportV1,
} from "../../packages/wiki/src/linter/health.js";

/**
 * What A1 counts, as the checks themselves state it.
 *
 * Pinned as a constant so the ``measured`` cases below carry a real label rather
 * than the string "a label", which would pass while telling a reader nothing.
 */
const A1_POPULATION_LABEL =
  "concept pages: pages whose path is under the concepts directory (query pages are excluded by design)";

/**
 * A measurement exactly as a plain-JavaScript caller could hand one over.
 *
 * The label is required on the TYPE, but a type is not a runtime guard: a caller
 * from JavaScript, a JSON payload or an `as` cast reaches the builder with the field
 * missing. The builder has to refuse it anyway, so the case is written the way it
 * actually arrives.
 *
 * @param measurement - A measurement with whatever fields the caller supplied.
 * @returns The same value, typed as the builder's input.
 */
function asSupplied(measurement: Record<string, unknown>): HealthAxisMeasurementV1 {
  return measurement as unknown as HealthAxisMeasurementV1;
}

/**
 * The whole axis list in documented order, as the report must emit it for a run that
 * registered two A1 directions: A1 adjacent and first, then A2..A8 one entry each.
 *
 * A module constant rather than an inline array so the pin stays one assertion a reader can
 * check against `HEALTH_AXIS_IDS` without the case growing past the function length ratchet.
 */
const REPORT_AXIS_ORDER: readonly HealthAxisIdV1[] = [
  "A1-coverage", "A1-coverage", "A2-freshness", "A3-fake-source", "A4-broken-wikilink", "A5-link-graph",
  "A6-orphan-concept", "A7-missing-link", "A8-duplicate-title",
];

/** The A1 report the builder produces for one supplied measurement. */
function a1(measurement: HealthAxisMeasurementV1): HealthAxisReportV1 {
  const report = buildHealthReportV1({
    hasRecordedSources: true,
    measured: { "A1-coverage": measurement },
  });
  const axis = report.axes.find((entry) => entry.axis === "A1-coverage");
  if (axis === undefined) throw new Error("the builder dropped A1 from the report");
  return axis;
}

/**
 * Assert the builder refused a measurement, naming the invariant that failed.
 *
 * A demoted axis states NO numbers: carrying the count beside `no-verificado` would
 * be the same lie in a smaller font, so the zeros are part of the contract.
 */
function expectDemoted(measurement: HealthAxisMeasurementV1, reason: RegExp): void {
  const axis = a1(measurement);

  expect(axis.state).toBe("no-verificado");
  expect(axis.reason).toMatch(reason);
  expect(axis.count).toBe(0);
  expect(axis.population).toBe(0);
  expect(axis.items).toEqual([]);
  // A demoted axis carries no label either: a population nobody stands behind must
  // not keep the sentence that claimed to describe it.
  expect(axis.populationLabel).toBeUndefined();
}

describe("a measurement must be able to prove its own count", () => {
  it("demotes a measurement whose population is empty", () => {
    // "0 of 0" is the arithmetic form of a green that proves nothing.
    expectDemoted(
      { count: 0, population: 0, items: [], populationLabel: A1_POPULATION_LABEL },
      /population/,
    );
  });

  it("demotes a count larger than the population it was measured against", () => {
    expectDemoted(
      {
        count: 9,
        population: 2,
        items: [{ id: "alpha.md", detail: "no source" }],
        populationLabel: A1_POPULATION_LABEL,
      },
      /exceeds/,
    );
  });

  it("demotes a positive count that names none of its findings", () => {
    // "3 stale pages" with no page named is a number a reader cannot act on.
    expectDemoted(
      { count: 3, population: 10, items: [], populationLabel: A1_POPULATION_LABEL },
      /named/,
    );
  });

  it("keeps a measurement that proves itself measured", () => {
    // The guard has to reject nothing here, or it would hide real findings.
    const items = [{ id: "alpha.md", detail: "no source" }];
    const measured = a1({ count: 2, population: 5, items, populationLabel: A1_POPULATION_LABEL });

    expect(measured.state).toBe("measured");
    expect(measured.reason).toBeUndefined();
    // Not clamped to the population, not rounded down, not thrown away.
    expect(measured.count).toBe(2);
    expect(measured.population).toBe(5);
    expect(measured.items).toEqual(items);
    // The clean boundary: nothing found is still a measurement when there was a
    // population to find it in.
    expect(a1({ count: 0, population: 5, items: [], populationLabel: A1_POPULATION_LABEL }).state)
      .toBe("measured");
  });
});

/**
 * A1's page-side direction, as the check that measures it states it.
 *
 * One axis can measure two different populations — A1 does, one per direction of the
 * compile — and a count without a direction is a number whose denominator a reader
 * cannot identify. The direction is therefore a second, shorter sentence beside the
 * label: the label names the population, the direction names which half of the axis
 * this entry is.
 */
const PAGE_SIDE = {
  direction: "concept pages a compile named whose source identity is NULL",
  populationLabel: "concept pages named by a source's compile state, of this Stack",
};

/** A1's source-side direction: compiled source documents that produced no concept page. */
const SOURCE_SIDE = {
  direction: "compiled source documents that produced no concept page",
  populationLabel: "compiled source documents of this Stack that have a compile-state row",
};

/** A valid page-side measurement of A1. */
const PAGE_MEASUREMENT: HealthAxisMeasurementV1 = {
  count: 1,
  population: 4,
  items: [{ id: "concepts/alpha", detail: "wiki/concepts/alpha.md" }],
  direction: PAGE_SIDE.direction,
  populationLabel: PAGE_SIDE.populationLabel,
};

/** A valid source-side measurement of A1. */
const SOURCE_MEASUREMENT: HealthAxisMeasurementV1 = {
  count: 2,
  population: 3,
  items: [
    { id: "https://example.test/beta", detail: "beta.md" },
    { id: "https://example.test/gamma", detail: "gamma.md" },
  ],
  direction: SOURCE_SIDE.direction,
  populationLabel: SOURCE_SIDE.populationLabel,
};

/**
 * The A1 entries the builder produces for a LIST of measurements — one per direction.
 *
 * A list, not a single measurement: an axis with several directions reports one entry
 * each, and that is the shape these cases exercise.
 *
 * @param measurements - What the check claims it measured, per direction.
 * @returns A1's report entries, in the order the builder emitted them.
 */
function a1Entries(measurements: readonly HealthAxisEntryV1[]): HealthAxisReportV1[] {
  const report = buildHealthReportV1({
    hasRecordedSources: true,
    measured: { "A1-coverage": measurements },
  });
  return report.axes.filter((entry) => entry.axis === "A1-coverage");
}

/**
 * The page-side measurement with its direction removed, as a JavaScript caller could
 * hand it over: the field is required for a multi-entry axis, but a type is not a guard.
 *
 * @returns A1's page-side measurement, unlabelled by direction.
 */
function pageSideWithoutDirection(): HealthAxisMeasurementV1 {
  return asSupplied({
    count: PAGE_MEASUREMENT.count,
    population: PAGE_MEASUREMENT.population,
    items: PAGE_MEASUREMENT.items,
    populationLabel: PAGE_MEASUREMENT.populationLabel,
  });
}

describe("one axis may report several directions, each stating its own", () => {
  it("demotes an entry that states no direction while its axis reports more than one", () => {
    const [first, second] = a1Entries([pageSideWithoutDirection(), SOURCE_MEASUREMENT]);

    // A reader handed this entry alone could not tell which population its count
    // describes, which is exactly the omission the health report exists to remove.
    expect(first.state).toBe("no-verificado");
    expect(first.reason).toMatch(/direction/);
    expect(first.count).toBe(0);
    expect(first.population).toBe(0);
    expect(first.populationLabel).toBeUndefined();
    expect(first.direction).toBeUndefined();
    // And the valid direction beside it SURVIVES: one unreadable entry must not erase
    // the half of the axis that can state what it counted.
    expect(second.state).toBe("measured");
    expect(second.direction).toBe(SOURCE_SIDE.direction);
  });

  it("demotes a blank direction, because blank is the missing direction", () => {
    const [first] = a1Entries([
      asSupplied({ ...PAGE_MEASUREMENT, direction: "   " }),
      SOURCE_MEASUREMENT,
    ]);

    expect(first.state).toBe("no-verificado");
    expect(first.reason).toMatch(/direction/);
  });
});

describe("several directions stay adjacent, and a single-direction axis gains none", () => {
  it("keeps both directions when both are valid, adjacent and in the order supplied", () => {
    const report = buildHealthReportV1({
      hasRecordedSources: true,
      measured: { "A1-coverage": [PAGE_MEASUREMENT, SOURCE_MEASUREMENT] },
    });

    // A1's entries are ADJACENT and first, then A2..A8 in documented order.
    expect(report.axes.map((entry) => entry.axis)).toEqual([...REPORT_AXIS_ORDER]);
    const [pageSide, sourceSide] = report.axes;
    // Each entry states its own direction, count and denominator: two facts, two entries.
    expect([pageSide, sourceSide].map((entry) => ({
      state: entry.state,
      direction: entry.direction,
      count: entry.count,
      population: entry.population,
      label: entry.populationLabel,
    }))).toEqual([
      { state: "measured", direction: PAGE_SIDE.direction, count: 1, population: 4, label: PAGE_SIDE.populationLabel },
      { state: "measured", direction: SOURCE_SIDE.direction, count: 2, population: 3, label: SOURCE_SIDE.populationLabel },
    ]);
  });

  it("still reports exactly one entry for an axis with a single direction", () => {
    const report = buildHealthReportV1({
      hasRecordedSources: true,
      measured: {
        "A2-freshness": {
          count: 0,
          population: 2,
          items: [],
          populationLabel: "concept pages that record a source, of this Stack",
        },
      },
    });
    const a2 = report.axes.filter((entry) => entry.axis === "A2-freshness");

    expect(a2).toHaveLength(1);
    expect(a2[0]?.state).toBe("measured");
    // No direction to state, so none is invented for it.
    expect(a2[0]?.direction).toBeUndefined();
  });
});

describe("a population must say what it counted", () => {
  it("demotes a measurement that reports a population and no label", () => {
    // "0 of 300" over an unnamed population cannot be checked against anything.
    expectDemoted(asSupplied({ count: 0, population: 3, items: [] }), /what it counted/);
  });

  it("demotes a measurement whose label is blank", () => {
    // A whitespace-only label is the missing label with extra steps.
    expectDemoted(
      asSupplied({ count: 0, population: 3, items: [], populationLabel: "   " }),
      /what it counted/,
    );
  });

  it("keeps a labeled measurement measured, and reports the label verbatim", () => {
    const items = [{ id: "concepts/alpha", detail: "wiki/concepts/alpha.md" }];
    const measured = a1({ count: 1, population: 3, items, populationLabel: A1_POPULATION_LABEL });

    expect(measured.state).toBe("measured");
    expect(measured.count).toBe(1);
    expect(measured.population).toBe(3);
    // Verbatim: the builder formats what the check counted, it does not paraphrase it.
    expect(measured.populationLabel).toBe(A1_POPULATION_LABEL);
  });

  it("carries no label on an axis nothing measured", () => {
    const report = buildHealthReportV1({ hasRecordedSources: true });

    expect(report.axes.length).toBeGreaterThan(0);
    for (const axis of report.axes) {
      expect(axis.state).toBe("no-verificado");
      // No label, not an empty string: there is no population to describe.
      expect(axis.populationLabel).toBeUndefined();
    }
  });
});

/**
 * Assert an axis whose `UNMEASURED_AXIS_REASONS` entry was DELETED still states an unknown.
 *
 * The table is partial on purpose — each task deletes its own axis's entry — so the fallback
 * has to carry the state itself: an axis with no entry and no measurement must still say
 * UNKNOWN, never `measured`, and never a zero.
 *
 * @param axis - The axis whose reason entry a task removed.
 */
function expectUnregisteredReason(axis: HealthAxisIdV1): void {
  const report = buildHealthReportV1({ hasRecordedSources: true });
  const entries = report.axes.filter((entry) => entry.axis === axis);

  expect(entries).toHaveLength(1);
  expect(entries[0]?.state).toBe("no-verificado");
  expect(entries[0]?.reason).toMatch(/no check registered a measurement/);
  expect(entries[0]?.count).toBe(0);
  expect(entries[0]?.population).toBe(0);
}

describe("an axis whose reason entry was deleted still states an unknown", () => {
  it("falls back to the unregistered reason for A3, whose check is registered", () => {
    // `packages/wiki/src/linter/coverage.ts` measures A3, and this run handed the builder
    // no measurement for it.
    expectUnregisteredReason("A3-fake-source");
  });

  it("does the same for A2, whose entry a later task deleted as well", () => {
    // `packages/wiki/src/linter/freshness-axis.ts` registers A2's check.
    expectUnregisteredReason("A2-freshness");
  });

  it("does the same for A5, the last axis to have no table entry of its own", () => {
    // `packages/wiki/src/linter/export-axis.ts` registers A5's check, so the table holds no
    // sentence for it any more: a run that measures nothing says so through the fallback.
    expectUnregisteredReason("A5-link-graph");
  });
});

/**
 * A1's second direction, stated as one that has NO measurement.
 *
 * The shape exists because `no-verificado` was expressible for a whole axis but not for one
 * direction of an axis whose other direction was measured (A5 needs exactly that).
 */
const UNMEASURABLE_DIRECTION = {
  unmeasurableReason: "the state this direction reports is unreachable: no fixture can produce it.",
};

describe("a direction may state that it has no measurement, and why", () => {
  it("reports that direction as an unknown carrying the reason verbatim, and no figure", () => {
    const entries = a1Entries([PAGE_MEASUREMENT, UNMEASURABLE_DIRECTION]);
    const [measured, unavailable] = entries;

    // The declaration cannot pretend to be a measurement: it carries no count of its own.
    expect(unavailable?.state).toBe("no-verificado");
    expect(unavailable?.reason).toBe(UNMEASURABLE_DIRECTION.unmeasurableReason);
    expect(unavailable?.count).toBe(0);
    expect(unavailable?.population).toBe(0);
    expect(unavailable?.populationLabel).toBeUndefined();
    expect(unavailable?.items).toEqual([]);
    // And the direction beside it survives: half an axis being unreachable must not erase
    // the half that was measured.
    expect(measured?.state).toBe("measured");
    expect(measured?.direction).toBe(PAGE_SIDE.direction);
  });

  it("refuses a blank reason rather than reporting an unexplained unknown", () => {
    const entries = a1Entries([
      asSupplied({ unmeasurableReason: "   " }),
      SOURCE_MEASUREMENT,
    ]);

    // "This direction has no measurement", with no explanation, cannot be told apart from a
    // check nobody wrote — so it is refused, and it names the missing reason.
    expect(entries.map((entry) => entry.state)).toEqual(["no-verificado", "measured"]);
    expect(entries[0]?.reason).toMatch(/gives no reason/);
  });

  it("keeps a declaration that is the axis's only entry from becoming a zero", () => {
    const report = buildHealthReportV1({
      hasRecordedSources: true,
      measured: { "A5-link-graph": [UNMEASURABLE_DIRECTION] },
    });
    const [entry] = report.axes.filter((axis) => axis.axis === "A5-link-graph");

    expect(entry?.state).toBe("no-verificado");
    expect(entry?.reason).toBe(UNMEASURABLE_DIRECTION.unmeasurableReason);
    // No direction is invented for an entry that measured nothing (the report's own
    // contract, stated on `HealthAxisReportV1.direction`).
    expect(entry?.direction).toBeUndefined();
  });
});
