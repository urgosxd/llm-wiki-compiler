/**
 * @file test/services/ingest-job-corpus-lint.test.ts
 * @description S4 and S6 of `odd/tasks/wiki-corpus-lint-after-compile.md`: what a POST-COMMIT corpus
 * report does to the record — where its findings land, when the cap drops them, and what a page says
 * when its lint could not be completed.
 *
 * ## Why the corpus report is declared, and not walked
 *
 * A real corpus walk is asserted in the suite that owns the seam
 * (`packages/wiki/src/dimensions/wiki/corpus-lint-after-commit.test.ts`), where the point is that
 * `afterCommit` invokes it. The point HERE is the record's assembly: the stamp, the de-duplication,
 * the ordering, the cap and the measurement status. All of those read a report, so a case states the
 * report — the double carries it verbatim, and 250 findings of a fabricated rule cost nothing while
 * proving the cap exactly.
 *
 * ## Why the invariant is asserted here and never in the producer
 *
 * `findings.length + omittedCount === byDimension[d].findingCount` is a READER's reconciliation: a
 * producer that threw on it would turn a wrong panel into a lost ingest. So it is an assertion in
 * this file, with the truncation pair tied to it, and it is asserted on the not-measured arm too —
 * the equation is arithmetic over the findings that were stamped, so it holds there as well, and it
 * holds as a FLOOR rather than as a completeness claim (see `DimensionFindingsPage.measurement`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dimensionNamed,
  expectReconciles,
  fixtureFinding,
  jobOf,
  lintOf,
  releaseScratchRoots,
  requiredPage,
  runJob,
} from "../fixtures/ingest-job-run.js";
import type { DimensionDoubleOptions } from "../fixtures/ingest-job-run.js";
import type {
  DimensionFindingsPage,
  JobLintState,
} from "../../packages/wiki/src/services/ingest/jobs/types.js";
import type { LintResult } from "../../packages/wiki/src/linter/types.js";

/**
 * `count` fabricated corpus findings, one rule each, zero-padded so code-unit order is numeric.
 *
 * @param count - How many findings the corpus report carries.
 * @returns The findings a case hands to the double as its post-commit report.
 */
function corpusFindings(count: number): readonly LintResult[] {
  return Array.from({ length: count }, (_unused, index) => ({
    rule: `wiki.corpus-${String(index).padStart(3, "0")}`,
    severity: "error" as const,
    file: "wiki/concepts/page.md",
    line: index + 1,
    message: `corpus finding ${index}`,
  }));
}

/** The report a double posts AFTER its commit, with the findings a case declares. */
function report(findings: readonly LintResult[]) {
  return { dimension: "wiki" as const, findings };
}

/** The report a case posts when the corpus lint outlived its budget. */
const TIMEOUT = {
  dimension: "wiki" as const,
  notMeasured: { reason: "lint-timeout" as const, detail: "the corpus lint exceeded its 5000 ms budget" },
};

/** The report a case posts when the corpus lint threw. */
const FAILED = {
  dimension: "wiki" as const,
  notMeasured: { reason: "lint-failed" as const, detail: "the corpus reader exploded" },
};

/**
 * One settled job's lint record, over a `wiki` double that reports exactly what the case declares.
 *
 * The `kg` lane is always composed beside it, because a record with one dimension would not show
 * that a corpus report is stamped with the dimension that produced it rather than with the run.
 *
 * @param wiki - What the wiki double reports from its commit and its post-commit phase.
 * @returns The lint record the job carries.
 */
async function stateOf(wiki: DimensionDoubleOptions): Promise<JobLintState> {
  return lintOf(jobOf(await runJob([dimensionNamed("wiki", wiki), dimensionNamed("kg")])));
}

beforeEach(() => {
  vi.stubEnv("AKS_DATABASE_URL", "postgres://fake.invalid:5432/fake");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await releaseScratchRoots();
});

describe("a post-commit report lands on the wiki page (S4)", () => {
  it("counts it in the bucket and lists it on the page, and the page reconciles", async () => {
    const lint = await stateOf({
      findings: [fixtureFinding("wiki.document-rule")],
      afterCommitLint: report(corpusFindings(2)),
    });
    const page = requiredPage(lint, "wiki");
    // The bucket counts BOTH producers, and the page lists both: the corpus report is not a second
    // record beside the committed one, it is added to the same dimension's report.
    expect(lint.byDimension?.wiki?.findingCount).toBe(3);
    expect(page.findings.map((finding) => finding.rule)).toEqual([
      "wiki.corpus-000",
      "wiki.corpus-001",
      "wiki.document-rule",
    ]);
    expect(page.measurement).toStrictEqual({ status: "complete" });
    expectReconciles(lint, "wiki");
    // The wiki lane is not gated: `BLOCKING_DIMENSIONS` is `["kg"]`, and a corpus finding does not
    // change that. The input is non-vacuous — two corpus findings were reported and both are listed.
    expect(lint.byDimension?.wiki?.blocked).toBe(false);
  }, 30_000);

  it("caps 250 corpus findings at 200 and declares the 50 it dropped", async () => {
    const lint = await stateOf({ afterCommitLint: report(corpusFindings(250)) });
    const page = requiredPage(lint, "wiki");
    expect([page.findings.length, page.omittedCount, page.truncated]).toEqual([200, 50, true]);
    // "Showing 200 of 250", with the authoritative count taken from the bucket and not recomputed.
    expect(lint.byDimension?.wiki?.findingCount).toBe(250);
    expectReconciles(lint, "wiki");
  }, 60_000);
});

describe("a finding both producers report appears once (S4)", () => {
  it("collapses the corpus copy of a committed finding and keeps the committed one", async () => {
    const committed = fixtureFinding("malformed-claim-citation");
    // The same citation, judged twice: the classifier inside the transaction and the corpus walk
    // after it. The key is the whole content, so this is a duplicate and not a family.
    const lint = await stateOf({ findings: [committed], afterCommitLint: report([{ ...committed }]) });
    const page = requiredPage(lint, "wiki");
    expect(page.findings).toHaveLength(1);
    expect(lint.byDimension?.wiki?.findingCount).toBe(1);
    expect(page.findings[0]?.rule).toBe("malformed-claim-citation");
  }, 30_000);

  it("keeps two findings that differ in any keyed member, so a family is not collapsed", async () => {
    const committed = fixtureFinding("malformed-claim-citation");
    // One line apart: a different citation, so it is a second finding and not a copy.
    const lint = await stateOf({
      findings: [committed],
      afterCommitLint: report([{ ...committed, line: 42 }]),
    });
    const page = requiredPage(lint, "wiki");
    expect(page.findings).toHaveLength(2);
    expect(lint.byDimension?.wiki?.findingCount).toBe(2);
    expectReconciles(lint, "wiki");
  }, 30_000);
});

describe("a page that could not be measured says so, and keeps its floor (S5, S6)", () => {
  it("states the reason and still lists what the transaction committed", async () => {
    const lint = await stateOf({
      findings: [fixtureFinding("malformed-claim-citation")],
      afterCommitLint: TIMEOUT,
    });
    const page = requiredPage(lint, "wiki");
    // NOT MEASURED CANNOT BE READ AS COMPLETE: a status member that is required, plus the finding
    // the transaction produced. A reader that renders this as a clean page reads a floor as a total.
    expect(page.measurement).toStrictEqual({ status: "not-measured", ...TIMEOUT.notMeasured });
    expect(page.findings.map((finding) => finding.rule)).toEqual(["malformed-claim-citation"]);
    // The invariant still holds here: it is arithmetic over the findings that were stamped.
    expectReconciles(lint, "wiki");
    expect(lint.byDimension?.wiki?.blocked).toBe(false);
  }, 30_000);

  it("states the not-measured reason on a page whose dimension committed nothing", async () => {
    const lint = await stateOf({ afterCommitLint: FAILED });
    const page = requiredPage(lint, "wiki");
    // Present and empty, with a reason: never an empty page without one, and never a missing page
    // for a dimension that ran.
    expect(page.findings).toEqual([]);
    expect(page.measurement).toStrictEqual({ status: "not-measured", ...FAILED.notMeasured });
    expect("wiki" in (lint.findingsByDimension ?? {})).toBe(true);
    expectReconciles(lint, "wiki");
  }, 30_000);
});

describe("an absent measurement is UNKNOWN, never complete (S5)", () => {
  it("accepts the page a record predates the member with, and reads it as UNKNOWN", async () => {
    // A page literal written before `measurement` existed. It is LEGAL because the member is
    // optional -- `wiki.ingest_job.payload` is persisted and never deleted, so a record like this
    // exists and is read forever -- and the only honest reading of that absence is UNKNOWN. A
    // client that answers `?? "complete"` here reports a measurement nobody made.
    const predating: DimensionFindingsPage = { findings: [], truncated: false, omittedCount: 0 };

    // The same reader over a page THIS build produced: the member is there, so it answers a status.
    const lint = await stateOf({
      findings: [fixtureFinding("wiki.document-rule")],
      afterCommitLint: report(corpusFindings(1)),
    });
    const produced = requiredPage(lint, "wiki");

    expect([predating.measurement?.status ?? "unknown", produced.measurement?.status]).toEqual([
      "unknown",
      "complete",
    ]);
    // Absence is a THIRD state, not the measured one: it is not `complete` and no field on the page
    // makes it read as a clean result.
    expect(predating.measurement?.status ?? "unknown").not.toBe("complete");
    // And the optionality is about the record's AGE alone: the producer never omits it.
    expect(produced).toHaveProperty("measurement", { status: "complete" });
  }, 30_000);
});
