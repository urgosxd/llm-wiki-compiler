/**
 * @file test/lint-gate-invisibility.test.ts
 * @description The gate-invisibility pin for the maintenance checks
 * (`odd/tasks/wiki-maintenance-checks.md` S2 acceptance, S3, S4, S8; task T5b): over the
 * PUBLIC summary, C1 and C2 cannot fail anything, and duplication reaches the one
 * aggregation path that filters on severity through the EXISTING error rule — never through
 * a finding A8 produced, because A8 produces none.
 *
 * ## What the severity counts actually are, quoted from the code
 *
 * `packages/wiki/src/linter/index.ts:129-134` builds every headline total by filtering the
 * flat result list on the severity STRING:
 *
 * ```ts
 * function countBySeverity(results: LintResult[], severity: LintResult["severity"]): number {
 *   return results.filter((r) => r.severity === severity).length;
 * }
 * ```
 *
 * and `packages/wiki/src/linter/index.ts:144-151` calls it once per severity:
 *
 * ```ts
 *     errors: countBySeverity(results, "error"),
 *     warnings: countBySeverity(results, "warning"),
 *     info: countBySeverity(results, "info"),
 * ```
 *
 * So the ONLY route from a finding to `summary.errors` is its `severity` field, which is what
 * makes "an orphan is a maintenance observation, never an error" (S2, campaign ruling: "Esta
 * campaña ya decidió que huérfano NO es un defecto") a checkable property rather than a comment.
 *
 * ## What the aggregation path filters, quoted
 *
 * `packages/wiki/src/linter/cache.ts:143-145` is the one place a persisted artefact is built
 * from findings, and it filters on error-or-warning:
 *
 * ```ts
 * function aggregateRules(root: string, results: LintResult[]): LintRuleAggregate[] | undefined {
 *   const actionable = results
 *     .filter((r) => r.severity === "error" || r.severity === "warning")
 * ```
 *
 * ## Why the maintenance checks can never appear there, stated as the structural fact it is
 *
 * After the owner's ruling (L12) the three maintenance checks are MEASUREMENTS: `orphan-concept`
 * and `missing-link` are the two rules that remain, both at severity `info`, and A8 emits no
 * findings at all because it measures the findings `duplicate-concept` already produced. So no
 * finding from this feature reaches either filter — there is no third severity to lower and no
 * warning to explain.
 *
 * Duplication does reach the aggregation, and it did so BEFORE this unit existed: the shipped
 * `duplicate-concept` rule (`packages/wiki/src/linter/rules.ts:193-240`) reports a title
 * collision as an `error`, and `aggregateRules` keeps it. The last case measures exactly that,
 * through the public cache path, and pins that the error count is the shipped rule's and not this
 * feature's.
 *
 * AND THE SHIPPED RULE'S COMPARISON GOT WIDER, WHICH IS THE WHOLE POINT OF THE SECOND COMMIT.
 * It now compares through the feature's one shared normalizer, so `Shared Title` and
 * `Shared  Title` collide where they used to be distinct (L12, L13). Nothing about the ROUTE
 * changes: the finding is the rule's, its severity is still `error`, and A8 still only counts
 * it. What changes is that the condition fixture's collision is now reported at all, which is
 * why its numbers below are `errors: 2` and 2 of 4 rather than 0 and 0.
 *
 * ## Why there is no exit-status assertion anywhere in this file
 *
 * Because there is no lint exit-status site to assert against. The command that establishes
 * the absence is
 *
 *     grep -rn 'process.exit\|exitCode' --include=*.ts packages/wiki/src | grep -i lint
 *
 * and its output is EMPTY: no line of the wiki package sets a process exit code from a lint
 * finding. The two sites the wider grep does find — `packages/wiki/src/commands/query.ts:389`
 * and `packages/wiki/src/compiler/candidate-read.ts:140` — are the query command and the
 * candidate reader, and neither reads a lint result. `scripts/lint-ratchet.ts:395` sets
 * `process.exitCode = 1` for the ESLint ratchet gate, which counts lint-rule violations of
 * THIS repository's source, not wiki findings. So the assertions here are over the summary,
 * which is the only surface a finding can reach, and the per-rule aggregation above, which is
 * the only other consumer that filters on severity.
 */
import "./fixtures/file-mode.js";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import { lint } from "../packages/wiki/src/linter/index.js";
import { readLintCache, writeLintCache } from "../packages/wiki/src/linter/cache.js";
import type { LintResult, LintSummary } from "../packages/wiki/src/linter/types.js";
import {
  CONDITION_COUNTS,
  MAINTENANCE_RULE_IDS,
  MAINTENANCE_PAGES,
  writeMaintenanceWiki,
} from "./fixtures/maintenance-checks.js";
import { tempRootTracker } from "./temp-roots.js";

const tracker = tempRootTracker();
afterEach(() => tracker.cleanup());

/** Findings of the two maintenance RULES, by the ids they report. */
function maintenanceFindings(summary: LintSummary): LintResult[] {
  return summary.results.filter((result) =>
    (MAINTENANCE_RULE_IDS as readonly string[]).includes(result.rule));
}

/** Findings of one rule, by id. */
function findingsOf(summary: LintSummary, rule: string): LintResult[] {
  return summary.results.filter((result) => result.rule === rule);
}

/**
 * The condition fixture, written as files, linted through the public entry point.
 *
 * @returns The summary, and the root it was produced from (for the cache case).
 */
async function lintConditionFixture(): Promise<{ root: string; summary: LintSummary }> {
  const root = await tracker.create("lint-gate-");
  await writeMaintenanceWiki(root);
  return { root, summary: await lint(root) };
}

/**
 * Assert one axis was MEASURED at the count and population the fixture is built to produce.
 *
 * Three parts, in one place, because they belong to one claim: the digits are the fixture's
 * own, the count is a subset of its population (S5a — a count above its population is what
 * the substrate refuses, and the axis would render `no-verificado` exactly when it found
 * something; the exact numbers asserted here are what make that relation hold), and the items
 * name as many findings as the count claims.
 *
 * @param summary - What the run returned.
 * @param axis - Which axis to read.
 * @param expected - The count and population that axis must report.
 */
function expectAxisMeasured(
  summary: LintSummary,
  axis: string,
  expected: { readonly count: number; readonly population: number },
): void {
  const entry = (summary.health?.axes ?? []).find((candidate) => candidate.axis === axis);
  expect({ axis, state: entry?.state, count: entry?.count, population: entry?.population })
    .toEqual({ axis, state: "measured", ...expected });
  expect(entry?.items).toHaveLength(expected.count);
}

describe("the maintenance findings cannot fail anything", () => {
  it("counts every one of them in `info`, and leaves the run's errors to the shipped rule", async () => {
    const { summary } = await lintConditionFixture();
    const maintenance = maintenanceFindings(summary);

    // The fixture is LIVE, not inert: both remaining maintenance conditions fired. A
    // gate-invisibility assertion over a fixture that triggered nothing would state nothing.
    expect(maintenance.length).toBe(
      CONDITION_COUNTS.orphans.count + CONDITION_COUNTS.missingLinks.count,
    );
    for (const finding of maintenance) expect(finding.severity).toBe("info");
    // The one route to `errors` is the severity field (`index.ts:129-134`).
    expect(maintenance.filter((finding) => finding.severity === "error")).toEqual([]);
    expect(maintenance.filter((finding) => finding.severity === "warning")).toEqual([]);
    // The run's errors exist, and every one of them belongs to the SHIPPED rule: duplication is
    // reported by `duplicate-concept` (an error that predates this feature), never by an axis.
    expect(summary.errors).toBe(CONDITION_COUNTS.errors);
    expect(summary.errors).toBe(summary.results.filter((r) => r.severity === "error").length);
    for (const error of summary.results.filter((r) => r.severity === "error")) {
      expect(error.rule).toBe("duplicate-concept");
    }
    // The bucket IS the severity count, so this says both halves: the count is faithful to the
    // results, and it carries exactly these info findings.
    expect(summary.info).toBe(CONDITION_COUNTS.info);
    expect(summary.info).toBe(summary.results.filter((r) => r.severity === "info").length);
    expect(summary.warnings).toBe(CONDITION_COUNTS.warnings);
  });

  it("has no finding of its own for duplication — the rule that reports it is shipped, not new", async () => {
    const { summary } = await lintConditionFixture();

    // The rule this feature used to ship is gone, and this is read through the PUBLIC report:
    // a rule id that no longer exists cannot report a finding, and a feature whose duplication
    // half is a measurement must not appear in the results at all.
    expect(findingsOf(summary, "duplicate-title")).toEqual([]);
    // A8 MEASURES what the shipped rule reported on this corpus — one item per page it named,
    // over the four pages the axis examined — instead of comparing titles of its own.
    expectAxisMeasured(summary, "A8-duplicate-title", CONDITION_COUNTS.duplicateTitles);
    const a8 = (summary.health?.axes ?? []).find((entry) => entry.axis === "A8-duplicate-title");
    const reported = summary.results
      .filter((finding) => finding.rule === "duplicate-concept")
      .map((finding) => `${path.basename(path.dirname(finding.file))}/${path.basename(finding.file, ".md")}`)
      .sort();
    expect(a8?.items.map((item) => item.id).sort()).toEqual(reported);
    expect(reported).toEqual(["concepts/delta", "concepts/gamma"]);
  });
});

describe("the report states each condition over its own population", () => {
  it("measures A6, A7 and A8 with a count that is a subset of its population", async () => {
    const { summary } = await lintConditionFixture();
    expectAxisMeasured(summary, "A6-orphan-concept", CONDITION_COUNTS.orphans);
    expectAxisMeasured(summary, "A7-missing-link", CONDITION_COUNTS.missingLinks);
    expectAxisMeasured(summary, "A8-duplicate-title", CONDITION_COUNTS.duplicateTitles);
  });
});

describe("duplication reaches the aggregation through the EXISTING error rule", () => {
  /**
   * The same collision spelled identically by both pages. `duplicate-concept`
   * (`rules.ts:193-240`, severity `error`) reports it, and it reported this shape long before the
   * normalizer widened. The gate this suite pins is not "duplication never aggregates" — it
   * aggregated before this feature existed — it is "duplication aggregates because that rule
   * reported it, not because an axis did".
   *
   * @returns A root whose two pages carry byte-identical titles.
   */
  async function verbatimCollision(): Promise<string> {
    const root = await tracker.create("lint-gate-verbatim-");
    await writeMaintenanceWiki(root);
    const concept = MAINTENANCE_PAGES.find((page) => page.slug === "delta");
    if (concept === undefined) throw new Error("the condition fixture no longer carries a `delta` page");
    // Written over the doubled space, so the two titles are byte-identical after the
    // pre-existing rule's `toLowerCase().trim()`.
    await writeFile(
      path.join(root, "wiki", "concepts", "delta.md"),
      concept.content.replace("title: Shared  Title", "title: Shared Title"),
      "utf8",
    );
    return root;
  }

  it("reports the error under `duplicate-concept`, aggregates it, and measures it on A8", async () => {
    const root = await verbatimCollision();
    const summary = await lint(root);

    const errors = summary.results.filter((result) => result.severity === "error");
    // EXACTLY the two pages the shipped rule collides, and every one of those errors is the
    // shipped rule's: not one maintenance finding contributed to `errors` even on the corpus
    // where an error does exist.
    expect(errors).toHaveLength(2);
    for (const error of errors) expect(error.rule).toBe("duplicate-concept");
    expect(summary.errors).toBe(errors.length);
    // And the maintenance findings stayed where they were: four orphans and one unlinked
    // mention, all `info`, plus the collision's own error.
    expect(maintenanceFindings(summary).every((finding) => finding.severity === "info")).toBe(true);

    // The aggregation, measured through the public cache path (`writeLintCache` ->
    // `readLintCache`), not asserted in a comment: `cache.ts:143-145` keeps error and warning
    // findings and drops info ones. So the shipped rule's error is the ONE maintenance-class
    // finding that becomes an aggregated row, and the two new rules' info findings become none.
    await writeLintCache(root, summary);
    const persisted = await readLintCache(root);
    const rows = (persisted?.rules ?? []).map((row) => row.rule);
    expect(rows).toContain("duplicate-concept");
    expect(rows).not.toContain("orphan-concept");
    expect(rows).not.toContain("missing-link");

    // A8 measures those two findings rather than re-detecting them: the count is the rule's
    // finding count, and the items name the pages the rule reported.
    const a8 = (summary.health?.axes ?? []).find((entry) => entry.axis === "A8-duplicate-title");
    expect({ state: a8?.state, count: a8?.count, population: a8?.population })
      .toEqual({ state: "measured", count: 2, population: CONDITION_COUNTS.duplicateTitles.population });
    expect(a8?.items.map((item) => item.id).sort())
      .toEqual(["concepts/delta", "concepts/gamma"]);
  });
});
