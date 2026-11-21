/**
 * @file packages/foundation/src/health-report.test.ts
 * @description The shared health-report shape must not be able to state a lie: an
 * empty population is `measured-empty` and never a clean zero, a refusal says why
 * or does not exist, and a count outside its own denominator is refused instead of
 * reported.
 *
 * WHY THIS FILE EXISTS. `odd/tasks/kg-graph-health.md` decided (D1) that the graph
 * health report keeps the wiki linter's REPORT CONVENTIONS — a count beside its
 * population, named items, a third state for a refused measurement, a scope
 * statement in words — without extending the wiki's shipped response contract from
 * a KG unit. The conventions are worth nothing as a comment: the defect they exist
 * to prevent is an axis that measured nothing rendering as `0 of 0 measured`, and
 * that defect is only prevented if the SHAPE refuses to be built that way. So the
 * state is DERIVED by a constructor here, and the invariants below are the ones
 * that make the derivation trustworthy.
 *
 * Each test names one rule from the unit's spec (S3 population, S4 named items, S5
 * the third state, S2 the enforced invariants) and asserts every observable effect
 * of it: the state, the figures carried, and — for a refusal — the exact reason and
 * the absence of a label a reader could misread.
 */
import { describe, expect, it } from "vitest";
import {
  HEALTH_MEASUREMENT_STATES,
  measuredAxis,
  refusedAxis,
  type HealthAxisRecord,
  type HealthNamedItem,
} from "./health-report.js";

/** One named item, shaped the way both dimensions name one. */
const ITEM: HealthNamedItem = { id: "entity:42", detail: "type outside the ontology" };

/** The refusal sentence a staleness axis would carry, pinned verbatim by one case. */
const STALENESS_REASON =
  "nothing records which document an extraction consumed, so staleness is not a computable comparison.";

/**
 * The EXPLANATION sentence a measured axis carries: why its number is what it is.
 *
 * Deliberately a different sentence from {@link STALENESS_REASON}, because the two
 * fields mean two different things: a measured axis explains its FIGURE, a refused axis
 * explains its ABSENCE, and a shape that let one sentence serve both would be the blur
 * the third state exists to prevent.
 */
const STRUCTURAL_ZERO_REASON =
  "0 is structural: ontology_relationships has no document column, so no relationship row can ever be attributed to a document directly.";

/**
 * `measuredAxis` with its `reason` widened to optional-and-untyped, for the blank case.
 *
 * `reason` is optional on the input type, so a typed caller can supply `""` — the runtime
 * check is what refuses it, and this alias is how the case states that reach without a
 * cast hidden inside the test body.
 */
const measuredWithWidenedReason = measuredAxis as (input: {
  axis: string;
  count: number;
  population: number;
  populationLabel?: string;
  reason?: string;
  items: readonly HealthNamedItem[];
}) => HealthAxisRecord;

/**
 * `refusedAxis` with its `reason` widened back to optional.
 *
 * A JavaScript caller, a JSON payload or a line of persisted state reaches the
 * constructor with no `reason` at all, and the type is the only thing that stops it —
 * so the runtime check is what actually guarantees the refusal. This alias is how the
 * cases below state that reach without pretending a typed caller can do it.
 */
const refusedWithoutTypeSafety = refusedAxis as (input: {
  axis: string;
  reason?: string;
}) => HealthAxisRecord;

describe("a measured axis derives its own state", () => {
  it("reports an empty population as measured-empty, neither a clean measured nor a refusal", () => {
    const axis = measuredAxis({
      axis: "A1-attributable",
      count: 0,
      population: 0,
      populationLabel: "relationship rows",
      items: [],
    });

    expect(axis.state).toBe("measured-empty");
    expect(axis.state).not.toBe("measured");
    expect(axis.state).not.toBe("no-verificado");
    expect(axis.count).toBe(0);
    expect(axis.population).toBe(0);
  });

  it("reports a measured axis that found nothing as measured", () => {
    const axis = measuredAxis({
      axis: "A3-endpoint-integrity",
      count: 0,
      population: 42,
      populationLabel: "relationship rows",
      items: [],
    });

    expect(axis.state).toBe("measured");
    expect(axis.count).toBe(0);
    expect(axis.population).toBe(42);
  });
});

describe("a measured axis carries its figures through unchanged", () => {
  it("keeps the count, the population and the label the caller measured", () => {
    const axis = measuredAxis({
      axis: "A4-class-composition",
      count: 7,
      population: 300,
      populationLabel: "ontology entities",
      items: [{ id: "ontology_verdict:rejected", detail: "rejected entities" }],
    });

    expect(axis.state).toBe("measured");
    expect(axis.count).toBe(7);
    expect(axis.population).toBe(300);
    expect(axis.populationLabel).toBe("ontology entities");
  });
});

describe("a measured axis can say why its number is what it is", () => {
  it("carries the explanation it was given, beside its figures and its items", () => {
    const axis = measuredAxis({
      axis: "A1a-direct-attribution",
      count: 0,
      population: 12,
      populationLabel: "relationship rows",
      reason: STRUCTURAL_ZERO_REASON,
      items: [ITEM],
    });

    // Measured, not refused: the axis WAS measured, and the reason explains the figure
    // rather than excusing its absence.
    expect(axis.state).toBe("measured");
    expect(axis.reason).toBe(STRUCTURAL_ZERO_REASON);
    expect(axis.count).toBe(0);
    expect(axis.population).toBe(12);
    expect(axis.populationLabel).toBe("relationship rows");
    expect(axis.items).toEqual([ITEM]);
  });

  it("stays valid without one, and then states no reason at all", () => {
    const axis = measuredAxis({
      axis: "A3-endpoint-integrity",
      count: 0,
      population: 4,
      populationLabel: "relationship rows",
      items: [],
    });

    expect(axis.state).toBe("measured");
    expect(axis.count).toBe(0);
    expect(axis.population).toBe(4);
    // The absence is stated positively: an empty `reason: ""` would be a reason nobody
    // gave, and the record must not carry one.
    expect(Object.prototype.hasOwnProperty.call(axis, "reason")).toBe(false);
  });
});

describe("a measured axis refuses an explanation that says nothing", () => {
  it("refuses a blank explanation, naming the axis and the field", () => {
    expect(() =>
      measuredWithWidenedReason({
        axis: "A1a-direct-attribution",
        count: 0,
        population: 4,
        reason: "   ",
        items: [],
      }),
    ).toThrow(/A1a-direct-attribution/);

    expect(() =>
      measuredWithWidenedReason({
        axis: "A1a-direct-attribution",
        count: 0,
        population: 4,
        reason: "",
        items: [],
      }),
    ).toThrow(/reason/);
  });
});

describe("a refused axis is a refusal, never a zero", () => {
  it("reports no-verificado with its reason and no figure a reader could misread", () => {
    const axis = refusedAxis({ axis: "A2-staleness", reason: STALENESS_REASON });

    // The whole record, compared at once: a refusal is exactly these six fields, so
    // an added figure or an inherited label fails here rather than passing unread. It
    // also states the ABSENCE of `populationLabel` positively, because "no label" is
    // part of the contract and not an omission to be checked for separately.
    expect(axis).toEqual({
      axis: "A2-staleness",
      state: "no-verificado",
      count: 0,
      population: 0,
      reason: STALENESS_REASON,
      items: [],
    });
  });

  it("refuses a refusal that does not say why, naming the invariant and the axis", () => {
    expect(() => refusedAxis({ axis: "A2-staleness", reason: "   " })).toThrow(/A2-staleness/);
    expect(() => refusedAxis({ axis: "A2-staleness", reason: "   " })).toThrow(/reason/);
    expect(() => refusedWithoutTypeSafety({ axis: "A2-staleness" })).toThrow(/A2-staleness/);
    expect(() => refusedWithoutTypeSafety({ axis: "A2-staleness" })).toThrow(/reason/);
  });
});

describe("a count outside its own denominator is refused", () => {
  it("refuses a count that exceeds the population it was measured against", () => {
    expect(() =>
      measuredAxis({
        axis: "A4-class-composition",
        count: 9,
        population: 2,
        populationLabel: "ontology entities",
        items: [],
      }),
    ).toThrow(/A4-class-composition.*count \(9\).*population \(2\)/);
  });
});

describe("a figure below zero is refused", () => {
  it("refuses a negative count or a negative population", () => {
    expect(() =>
      measuredAxis({
        axis: "A4-class-composition",
        count: -1,
        population: 10,
        populationLabel: "ontology entities",
        items: [],
      }),
    ).toThrow(/A4-class-composition.*count.*-1/);

    expect(() =>
      measuredAxis({
        axis: "A4-class-composition",
        count: 0,
        population: -10,
        populationLabel: "ontology entities",
        items: [],
      }),
    ).toThrow(/A4-class-composition.*population.*-10/);
  });
});

describe("a fractional or undefined figure is refused", () => {
  it("refuses a count or population that is not a whole number", () => {
    expect(() =>
      measuredAxis({
        axis: "A4-class-composition",
        count: 1.5,
        population: 10,
        populationLabel: "ontology entities",
        items: [],
      }),
    ).toThrow(/whole number/);

    expect(() =>
      measuredAxis({
        axis: "A4-class-composition",
        count: 0,
        population: Number.NaN,
        populationLabel: "ontology entities",
        items: [],
      }),
    ).toThrow(/whole number/);
  });
});

describe("the named items travel with the aggregate", () => {
  it("carries every named item into the record unchanged", () => {
    const axis = measuredAxis({
      axis: "A4-class-composition",
      count: 2,
      population: 5,
      populationLabel: "ontology entities",
      items: [ITEM, { id: "entity:43", detail: "type outside the ontology" }],
    });

    expect(axis.items).toEqual([
      { id: "entity:42", detail: "type outside the ontology" },
      { id: "entity:43", detail: "type outside the ontology" },
    ]);
    expect(axis.items).toHaveLength(axis.count);
  });
});

describe("the state union is enumerable at runtime", () => {
  it("publishes exactly the three states, in contract order", () => {
    expect(HEALTH_MEASUREMENT_STATES).toEqual(["measured", "measured-empty", "no-verificado"]);
  });
});
