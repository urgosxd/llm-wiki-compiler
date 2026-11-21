/**
 * @file test/lint-gate-invisibility.test.ts
 * @description The gate-invisibility pin for the three maintenance checks
 * (`odd/tasks/wiki-maintenance-checks.md` S2 acceptance, S3, S4, S8; task T5b): over the
 * PUBLIC summary, C1 and C2 cannot fail anything, and C3's warning reaches the one
 * aggregation path that filters on severity while contributing no error.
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
 * So the ONLY route from a finding to `summary.errors` is its `severity` field: an `info`
 * finding is counted in `info` and nowhere else, which is what makes "an orphan is a
 * maintenance observation, never an error" (S2, campaign ruling: "Esta campaña ya decidió
 * que huérfano NO es un defecto") a checkable property rather than a comment.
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
 * ## The asymmetry, stated instead of smoothed over
 *
 * C1 and C2 are `info`, so they pass straight through that filter and reach NO aggregated
 * row — the last two cases assert that rather than describing it. C3 is a `warning`, so it
 * DOES reach that path: a warning is a warning, and the persisted per-rule breakdown carries
 * a `duplicate-title` row. That asymmetry is the honest outcome of the severities this
 * feature declared, and it is exactly what S4 asked for ("A severity chosen to keep a test
 * green is a severity that means nothing"): C3 was not lowered to `info` to make this suite
 * tidier, and this suite asserts the `warning` instead of wishing it away.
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

/** Findings of the three maintenance rules, by the ids the rules report. */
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

describe("the three maintenance findings cannot fail anything", () => {
  it("counts every one of them below error, and the summary's error count is 0", async () => {
    const { summary } = await lintConditionFixture();
    const maintenance = maintenanceFindings(summary);

    // The fixture is LIVE, not inert: all three conditions fired. A gate-invisibility
    // assertion over a fixture that triggered nothing would state nothing.
    expect(maintenance.length).toBe(
      CONDITION_COUNTS.orphans.count + CONDITION_COUNTS.missingLinks.count
      + CONDITION_COUNTS.duplicateTitles.count,
    );
    // The one route to `errors` is the severity field (`index.ts:129-134`).
    expect(maintenance.filter((finding) => finding.severity === "error")).toEqual([]);
    expect(summary.errors).toBe(CONDITION_COUNTS.errors);
    expect(summary.errors).toBe(summary.results.filter((r) => r.severity === "error").length);
  });

  it("counts the C1 and C2 findings in the info bucket", async () => {
    const { summary } = await lintConditionFixture();
    const orphans = findingsOf(summary, "orphan-concept");
    const missingLinks = findingsOf(summary, "missing-link");

    expect(orphans).toHaveLength(CONDITION_COUNTS.orphans.count);
    expect(missingLinks).toHaveLength(CONDITION_COUNTS.missingLinks.count);
    for (const finding of [...orphans, ...missingLinks]) expect(finding.severity).toBe("info");

    // The bucket IS the severity count, so the two assertions below say both halves: the
    // count is faithful to the results, and it carries exactly these info findings.
    expect(summary.info).toBe(summary.results.filter((r) => r.severity === "info").length);
    expect(summary.info).toBe(CONDITION_COUNTS.info);
    // And none of them reached the warning headline either.
    expect(summary.warnings).toBe(
      summary.results.filter((r) => r.severity === "warning").length,
    );
  });

  it("keeps C3 a warning — it reaches the warning total and the aggregated rows", async () => {
    const { root, summary } = await lintConditionFixture();
    const duplicates = findingsOf(summary, "duplicate-title");

    expect(duplicates).toHaveLength(CONDITION_COUNTS.duplicateTitles.count);
    for (const finding of duplicates) expect(finding.severity).toBe("warning");
    expect(summary.warnings).toBe(CONDITION_COUNTS.warnings);

    // The asymmetry, measured through the public cache path (`writeLintCache` ->
    // `readLintCache`), not asserted in a comment: `cache.ts:143-145` keeps error and
    // warning findings and drops info ones. So C3's warning is the ONE maintenance finding
    // that becomes an aggregated row, and C1's and C2's info findings become none.
    await writeLintCache(root, summary);
    const persisted = await readLintCache(root);
    const rows = (persisted?.rules ?? []).map((row) => row.rule);

    expect(rows).toContain("duplicate-title");
    expect(rows).not.toContain("orphan-concept");
    expect(rows).not.toContain("missing-link");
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

describe("a verbatim title collision is an error from the SHIPPED rule, never from C3", () => {
  /**
   * The same collision spelled identically in both directories, which is the shape the
   * pre-existing `duplicate-concept` rule sees (`rules.ts:193-224`, `toLowerCase().trim()`,
   * severity `error`). C3's normalization collapses internal whitespace, so the condition
   * fixture's `Shared Title` / `Shared  Title` pair is the one shape only C3 reports.
   *
   * @returns A root whose two pages carry byte-identical titles.
   */
  async function verbatimCollision(): Promise<string> {
    const root = await tracker.create("lint-gate-verbatim-");
    await writeMaintenanceWiki(root);
    const query = MAINTENANCE_PAGES.find((page) => page.slug === "delta");
    if (query === undefined) throw new Error("the condition fixture no longer carries a `delta` page");
    // Written over the doubled space, so the two titles are byte-identical after the
    // pre-existing rule's `toLowerCase().trim()` as well as after C3's normalizer.
    await writeFile(
      path.join(root, "wiki", "queries", "delta.md"),
      query.content.replace("title: Shared  Title", "title: Shared Title"),
      "utf8",
    );
    return root;
  }

  it("reports the error under `duplicate-concept` and keeps `duplicate-title` a warning", async () => {
    const root = await verbatimCollision();
    const summary = await lint(root);

    const errors = summary.results.filter((result) => result.severity === "error");
    // EXACTLY the two pages the shipped rule collides, and every one of those errors is the
    // shipped rule's: not one of the three maintenance checks contributed to `errors` even on
    // the corpus where an error does exist.
    expect(errors).toHaveLength(CONDITION_COUNTS.duplicateTitles.count);
    for (const error of errors) expect(error.rule).toBe("duplicate-concept");
    // C3 did not become an error to match it: the severity it declared is the severity it
    // reports, on the same corpus where the shipped rule errors.
    const duplicates = findingsOf(summary, "duplicate-title");
    expect(duplicates.length).toBeGreaterThan(0);
    for (const finding of duplicates) expect(finding.severity).toBe("warning");
    expect(summary.errors).toBe(errors.length);
  });
});
