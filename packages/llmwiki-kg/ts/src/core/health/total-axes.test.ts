/**
 * @file packages/llmwiki-kg/ts/src/core/health/total-axes.test.ts
 * @description S1, S4 and S6: every health axis that CANNOT refuse is declared as data, and
 * `measured-empty` — never an invented refusal — is pinned as the separator between "measured
 * nothing" and "measured and clean".
 *
 * ## What the declaration is for, and what it is not for
 *
 * Gap 1 of this unit asked why `A1a`, `A1b`, `A1c`, `A3` and `A4` can never report
 * `no-verificado`, and the question was REFUTED rather than answered with a refusal branch: the
 * report composes every axis with no `try`/`catch` and no per-axis guard (`report.ts:70-78`), so
 * an axis that could not be measured has no representation at all — the report is simply never
 * produced. What those axes CAN do is measure an empty population, and `measured-empty` already
 * says that (`@repo/foundation/health-report` derives it from `population === 0`). So the honest
 * artifact is a DECLARATION of the axes whose measurement is total, with the code that makes it
 * total, and a pin that the separator a reader actually needs is the one that exists.
 *
 * A refusal branch in any of those modules would be unreachable in production and reachable only
 * through a stubbed `tx`, which proves nothing about the axis. This suite therefore asserts the
 * absence of a refusal instead of simulating one.
 *
 * ## Why every case drives `measureStackHealth`
 *
 * The declaration is worthless if it names a record the report never serves, so nothing here
 * reads `total-axes.ts`'s own map in place of the report: each case asks the producer the HTTP
 * route and the MCP tool both call (`measureStackHealth`, `core/health/report.ts`) and looks the
 * declared ids up in the axes it returned. A declared id that stops being served fails as a dead
 * declaration, and an id that starts refusing fails as an uncovered refusal.
 *
 * ## Why the non-lint prefix, and not the whole report
 *
 * The report serves sixteen records: the seven this feature argues about (`A1a`, `A1b`, `A1c`,
 * `A2`, `A3`, `A4/entities`, `A4/relationships`) followed by the nine `lintKgStack` composes.
 * Two of those nine — `A5` and `A6` — are also unable to refuse, and their declaration belongs to
 * the rule→axis surfaces of T2/T3 rather than here (S1 names the five id constants above and no
 * others). So the "exactly" half of this pin is scoped the only way that stays true: the declared
 * set is compared with the served axes OUTSIDE the lint's tail, whose boundary is derived from the
 * lint's own record list rather than hardcoded. `A2` is the one non-lint axis that refuses, and it
 * is asserted to be exactly that, so a declaration that quietly grew to include it would fail.
 */
import type { HealthAxisRecord } from "@repo/foundation/health-report";
import { describe, expect, it } from "vitest";

import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { createDatabase } from "../../db.js";
import { withClient } from "../../testing/per-run-database.js";
import { lintKgStack } from "../lint/lint-stack.js";
import { createPopulatedStack } from "./health-harness.js";
import { measureStackHealth } from "./report.js";
import { STALENESS_AXIS } from "./staleness.js";
import { TOTAL_AXES, TOTAL_AXIS_IDS, type TotalAxisId } from "./total-axes.js";

/** The declared ids as plain strings, so a served axis can be asked about without a cast. */
const DECLARED_IDS: ReadonlySet<string> = new Set<string>(TOTAL_AXIS_IDS);

/** One Stack's served report, with the lint's own record list beside it. */
interface ServedReport {
  readonly axes: readonly HealthAxisRecord[];
  readonly lintAxes: readonly HealthAxisRecord[];
}

/**
 * Read the report the route serves, plus the lint's records, on one connection.
 *
 * The lint's list is read separately because the report's last nine records ARE that list: having
 * both lets a case derive the boundary between the two halves instead of hardcoding "seven".
 *
 * @param stackId - The Stack to measure.
 * @returns The report's axes and the lint's own nine records.
 */
async function servedReport(stackId: string): Promise<ServedReport> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const database = createDatabase(client);
    const report = await measureStackHealth(database, stackId);
    const lint = await lintKgStack(database, stackId);
    return { axes: report.axes, lintAxes: lint.axes };
  });
}

/**
 * A Stack with no rows at all: no entities, no relationships, and therefore no measurement to
 * report as clean.
 *
 * @param slug - Name of the Stack, visible in a failure message.
 * @returns The new Stack's id.
 */
async function emptyStack(slug: string): Promise<string> {
  return await withClient(freshDatabaseUrl(), (client) => newStack(client, slug));
}

/**
 * The served record for a declared id.
 *
 * @param axes - The report's axes.
 * @param id - Which declared record is wanted.
 * @returns The record, or `undefined` when the report does not serve it.
 */
function recordFor(
  axes: readonly HealthAxisRecord[],
  id: TotalAxisId,
): HealthAxisRecord | undefined {
  return axes.find((record) => record.axis === id);
}

/**
 * The ids, unique and sorted, so two sets can be compared without depending on order.
 *
 * @param axes - The records to name.
 * @returns Their axis ids.
 */
function axisIds(axes: readonly HealthAxisRecord[]): readonly string[] {
  return [...new Set(axes.map((record) => record.axis))].sort();
}

/**
 * The records that refused: `no-verificado` is the only state a measured axis cannot carry.
 *
 * @param axes - The records to filter.
 * @returns Their axis ids, sorted.
 */
function refusedIds(axes: readonly HealthAxisRecord[]): readonly string[] {
  return axisIds(axes.filter((record) => record.state === "no-verificado"));
}

describe("the total axes — a Stack with no rows measures nothing and says so", () => {
  it("serves every declared record as measured-empty, with a population of 0", async () => {
    const stackId = await emptyStack("total-axes-empty");

    const { axes } = await servedReport(stackId);

    for (const id of TOTAL_AXIS_IDS) {
      const record = recordFor(axes, id);
      expect(record, `${id} is declared total but the report does not serve it`).toBeDefined();
      // `measured-empty` is the separator this feature pins: a real measurement of nothing,
      // which is a different statement from a zero over a population that had rows.
      expect(record?.state, `${id} over an empty Stack`).toBe("measured-empty");
      expect(record?.population, `${id} over an empty Stack`).toBe(0);
    }
  });
});

describe("the total axes — a Stack with rows is measured, and never refused", () => {
  it("serves every declared record as measured, with a population of at least one", async () => {
    const stack = await createPopulatedStack("total-axes-populated");

    const { axes } = await servedReport(stack.stackId);

    for (const id of TOTAL_AXIS_IDS) {
      const record = recordFor(axes, id);
      expect(record, `${id} is declared total but the report does not serve it`).toBeDefined();
      expect(record?.state, `${id} over a populated Stack`).toBe("measured");
      expect(record?.population, `${id} over a populated Stack`).toBeGreaterThan(0);
    }
  });

  it("carries no refusal for any declared id, in either run", async () => {
    const empty = await emptyStack("total-axes-no-refusal-empty");
    const populated = await createPopulatedStack("total-axes-no-refusal-populated");

    const emptyRun = await servedReport(empty);
    const populatedRun = await servedReport(populated.stackId);

    const declaredRefusals = [...emptyRun.axes, ...populatedRun.axes].filter(
      (record) => DECLARED_IDS.has(record.axis) && record.state === "no-verificado",
    );
    expect(declaredRefusals).toEqual([]);
  });
});

describe("the total axes — the declaration is exactly the served axes that cannot refuse", () => {
  it("names no id the report does not serve, and drops no non-lint axis that never refused", async () => {
    const empty = await emptyStack("total-axes-set-empty");
    const populated = await createPopulatedStack("total-axes-set-populated");

    const emptyRun = await servedReport(empty);
    const { axes: populatedAxes } = await servedReport(populated.stackId);

    // The lint's records are the report's TAIL; deriving the boundary from the lint's own list
    // keeps this case honest if either half ever grows.
    const lintCount = emptyRun.lintAxes.length;
    expect(axisIds(emptyRun.axes.slice(-lintCount))).toEqual(axisIds(emptyRun.lintAxes));
    const emptyPrefix = emptyRun.axes.slice(0, emptyRun.axes.length - lintCount);
    const populatedPrefix = populatedAxes.slice(0, populatedAxes.length - lintCount);

    // A2 is the one non-lint axis that refuses, so it can never be declared total.
    expect(refusedIds(emptyPrefix)).toEqual([STALENESS_AXIS]);
    expect(refusedIds(populatedPrefix)).toEqual([STALENESS_AXIS]);

    const measuredPrefix = axisIds([
      ...emptyPrefix.filter((record) => record.state !== "no-verificado"),
      ...populatedPrefix.filter((record) => record.state !== "no-verificado"),
    ]);
    expect([...TOTAL_AXIS_IDS].sort()).toEqual(measuredPrefix);
  });
});

describe("the total axes — the declaration explains itself", () => {
  it("gives every declared record a non-blank reason citing the code that makes it total", async () => {
    for (const id of TOTAL_AXIS_IDS) {
      const { reason } = TOTAL_AXES[id];
      expect(reason.trim(), `${id} carries no reason`).not.toBe("");
      // A reason with no `path:line` citation is prose; the declaration exists to point a
      // reader at the statement that makes the measurement total.
      expect(reason, `${id} cites no path:line`).toMatch(/[\w./-]+\.(?:ts|sql):\d+/);
    }
  });

  it("declares six records over five axis id constants", async () => {
    // The feature document's T4 line says "five total axis records"; the count is five id
    // CONSTANTS and six RECORDS, because A4 serves one record per table. Pinned so the
    // correction cannot silently regress to the wrong number in either direction.
    expect(TOTAL_AXIS_IDS).toHaveLength(6);
    expect(new Set(TOTAL_AXIS_IDS).size).toBe(6);
  });
});
