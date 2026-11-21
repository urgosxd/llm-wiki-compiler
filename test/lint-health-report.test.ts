/**
 * @file test/lint-health-report.test.ts
 * @description The health report substrate (S5, S6, S10, S11, S13 of
 * `odd/tasks/wiki-health-lint.md`): per-axis counts WITH their population, and a
 * third state for "could not be measured", reachable through the ordinary lint
 * surface.
 *
 * WHY THIS SUITE EXISTS. A health axis that reports `0` because it measured
 * nothing is the failure mode this repository keeps finding: a green that proves
 * nothing. The substrate is what makes that impossible, so it is pinned BEFORE
 * any axis rides on it — every axis states whether it was measured, an unmeasured
 * axis carries a reason, and a run with no recorded sources says so instead of
 * reporting perfect coverage.
 *
 * These cases drive `lint` — the same entry point the SDK facade and the
 * `lint_wiki` MCP tool call — and read the JSON a caller receives. No case reaches
 * into the linter's internals.
 */
import "./fixtures/file-mode.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { lint } from "../packages/wiki/src/linter/index.js";
import type { LintSummary } from "../packages/wiki/src/linter/types.js";
import {
  HEALTH_AXIS_IDS,
  HEALTH_ATTRIBUTION_REASON,
  HEALTH_NO_RECORDED_SOURCES_REASON,
  HEALTH_SCOPE_STATEMENT,
  type HealthAxisIdV1,
  type HealthReportV1,
} from "../packages/wiki/src/linter/health.js";
import { tempRootTracker } from "./temp-roots.js";

const tracker = tempRootTracker();
afterEach(() => tracker.cleanup());

/** A file-backed wiki: a root with one concept page and no database configured. */
async function fileBackedWiki(): Promise<string> {
  const root = await tracker.create("lint-health-");
  await mkdir(path.join(root, "wiki", "concepts"), { recursive: true });
  await writeFile(
    path.join(root, "wiki", "concepts", "alpha.md"),
    "---\ntitle: Alpha\nsummary: A page.\n---\n\nAlpha explains things well enough to pass the empty-page check.\n",
    "utf8",
  );
  return root;
}

/** The health block, or a failure that says the report never carried one. */
function healthOf(summary: LintSummary): HealthReportV1 {
  if (summary.health === undefined) throw new Error("lint() returned no health block");
  return summary.health;
}

/**
 * The ids of a report's entries with adjacent repeats collapsed to one.
 *
 * The report is a flat list of one entry per axis DIRECTION, so A1 may appear twice —
 * but only adjacently and only in its own position. Collapsing adjacent repeats is what
 * turns "an axis repeated" into "the axes in order", without giving up the order: a set
 * comparison would accept A1 appearing after A2, which the contract forbids.
 *
 * @param ids - The axis id of every entry, in report order.
 * @returns The ids with each run of adjacent repeats reduced to its first entry.
 */
function collapseAdjacent(ids: readonly HealthAxisIdV1[]): HealthAxisIdV1[] {
  return ids.filter((id, index) => index === 0 || id !== ids[index - 1]);
}

describe("the health block is part of the ordinary lint report", () => {
  it("lists all eight axes, in the documented A1..A8 order", async () => {
    const health = healthOf(await lint(await fileBackedWiki()));
    const ids = health.axes.map((axis) => axis.axis);

    // Coverage FIRST, and every axis present exactly once once its adjacent repeats are
    // collapsed: A1 may report one entry per direction, A2..A8 report one each.
    expect(ids[0]).toBe("A1-coverage");
    expect(collapseAdjacent(ids)).toEqual([...HEALTH_AXIS_IDS]);
  });

  it("states an explicit state on every axis, and a reason whenever nothing was measured", async () => {
    const health = healthOf(await lint(await fileBackedWiki()));

    for (const axis of health.axes) {
      expect(["measured", "no-verificado"]).toContain(axis.state);
      if (axis.state !== "no-verificado") continue;
      // The point of the substrate: an unmeasured axis is never a bare zero.
      expect(axis.reason?.trim()).not.toBe("");
      expect(axis.count).toBe(0);
      expect(axis.population).toBe(0);
      expect(axis.items).toEqual([]);
    }
    // Not vacuous: this run measured nothing at all, so at least one axis is unknown.
    expect(health.axes.some((axis) => axis.state === "no-verificado")).toBe(true);
  });

  it("never reports a measurement with an empty population", async () => {
    const health = healthOf(await lint(await fileBackedWiki()));

    // A measured count over nothing is the arithmetic form of a green that proves
    // nothing: "0 of 0" must be `no-verificado`, not a clean verdict.
    const empty = health.axes.filter(
      (axis) => axis.state === "measured" && axis.population === 0,
    );
    expect(empty).toEqual([]);
  });
});

describe("the report says which population each number describes", () => {
  it("carries the scope statement verbatim, naming the one population it measures", async () => {
    const health = healthOf(await lint(await fileBackedWiki()));

    expect(health.scope.statement).toBe(HEALTH_SCOPE_STATEMENT);
    // The axes measure concept pages, which is every page of this wiki: no second
    // population exists for the statement to name, and none is named.
    expect(health.scope.statement).toMatch(/concept pages/);
    expect(health.scope.statement).not.toMatch(/query pages/);
    expect(health.scope).toEqual({
      axes: "concept-pages",
      existingRules: "generic",
      excludedCategories: [],
      statement: HEALTH_SCOPE_STATEMENT,
    });
  });

  it("reports attribution as unverified, stating that the axes measure primary sources", async () => {
    const health = healthOf(await lint(await fileBackedWiki()));

    expect(health.attribution).toEqual({
      state: "no-verificado",
      reason: HEALTH_ATTRIBUTION_REASON,
    });
    expect(health.attribution.reason).toMatch(/[Pp]rimary-source/);
  });
});

/** A1, A2 and A3 join pages against recorded source rows; file-backed has none. */
const SOURCE_BACKED: readonly HealthAxisIdV1[] = ["A1-coverage", "A2-freshness", "A3-fake-source"];

describe("a run with no recorded sources reports unknown, not perfect", () => {
  it("states the no-recorded-sources reason on the source-backed axes", async () => {
    const health = healthOf(await lint(await fileBackedWiki()));

    for (const axis of health.axes.filter((entry) => SOURCE_BACKED.includes(entry.axis))) {
      expect(axis.state).toBe("no-verificado");
      expect(axis.reason).toBe(HEALTH_NO_RECORDED_SOURCES_REASON);
      expect(axis.count).toBe(0);
    }
  });
});
