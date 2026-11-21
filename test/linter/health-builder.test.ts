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
