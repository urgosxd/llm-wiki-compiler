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
 * These cases drive `buildHealthReportV1` directly: it is the one place every axis
 * has to pass through, and it is pure, so the invariant is checked without a Stack.
 */
import { describe, expect, it } from "vitest";
import {
  buildHealthReportV1,
  type HealthAxisMeasurementV1,
  type HealthAxisReportV1,
} from "../../packages/wiki/src/linter/health.js";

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
}

describe("a measurement must be able to prove its own count", () => {
  it("demotes a measurement whose population is empty", () => {
    // "0 of 0" is the arithmetic form of a green that proves nothing.
    expectDemoted({ count: 0, population: 0, items: [] }, /population/);
  });

  it("demotes a count larger than the population it was measured against", () => {
    expectDemoted(
      { count: 9, population: 2, items: [{ id: "alpha.md", detail: "no source" }] },
      /exceeds/,
    );
  });

  it("demotes a positive count that names none of its findings", () => {
    // "3 stale pages" with no page named is a number a reader cannot act on.
    expectDemoted({ count: 3, population: 10, items: [] }, /named/);
  });

  it("keeps a measurement that proves itself measured", () => {
    // The guard has to reject nothing here, or it would hide real findings.
    const items = [{ id: "alpha.md", detail: "no source" }];
    const measured = a1({ count: 2, population: 5, items });

    expect(measured.state).toBe("measured");
    expect(measured.reason).toBeUndefined();
    // Not clamped to the population, not rounded down, not thrown away.
    expect(measured.count).toBe(2);
    expect(measured.population).toBe(5);
    expect(measured.items).toEqual(items);
    // The clean boundary: nothing found is still a measurement when there was a
    // population to find it in.
    expect(a1({ count: 0, population: 5, items: [] }).state).toBe("measured");
  });
});
