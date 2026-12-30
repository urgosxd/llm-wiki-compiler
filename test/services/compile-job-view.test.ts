/**
 * @file test/services/compile-job-view.test.ts
 * @description S4/S5: the compile-job wire view, its 202 acceptance payload, and the
 * capped lint pages it carries.
 *
 * Every case reads through the public projection (`compileJobViewOf`,
 * `compileJobAcceptedOf`, `compileJobLintOf`), never through storage: the view is the
 * wire contract the host routes publish, and the cap invariant is asserted on the page
 * the view carries beside the count it reconciles with.
 */
import { describe, expect, it } from "vitest";
import {
  COMPILE_JOB_KIND,
  COMPILE_JOB_SOURCE,
  compileJobAcceptedOf,
  compileJobViewOf,
} from "../../packages/wiki/src/services/compile-jobs/view.js";
import {
  compileDimensionLintOf,
  compileFindingsPageOf,
  compileJobLintOf,
} from "../../packages/wiki/src/services/compile-jobs/lint.js";
import { abandonedCompileReasonOf } from "../../packages/wiki/src/services/compile-jobs/status.js";
import {
  queuedCompileSteps,
  type CompileJob,
} from "../../packages/wiki/src/services/compile-jobs/types.js";
import { MAX_FINDINGS_PER_DIMENSION } from "../../packages/wiki/src/services/ingest/jobs/lint-findings.js";
import type { JobStatusOptions } from "../../packages/wiki/src/services/ingest/jobs/status.js";
import type { ReportedFinding } from "../../packages/wiki/src/services/ingest/jobs/corpus-report.js";
import type { DimensionName } from "../../packages/wiki/src/dimensions/types.js";

/** A well-formed Stack id, so nothing here can read as a malformed identifier. */
const STACK_ID = "0b6d1f2e-3c4a-4b5c-8d9e-0f1a2b3c4d5e";

/** The instant every fresh job in this suite was created. */
const AT = "2024-06-01T00:00:00.000Z";

/** Silence past the one-minute bound used below. */
const SILENT_SINCE = "2024-05-31T23:00:00.000Z";

/** Clock and bound, both fixed so nothing depends on the wall clock. */
const OPTIONS: JobStatusOptions = { now: new Date(AT), stuckAfterMs: 60_000 };

/**
 * A running compile job with its five queued steps.
 *
 * @param overrides - Fields this case wants to replace.
 * @returns The snapshot to project.
 */
function freshJob(overrides: Partial<CompileJob> = {}): CompileJob {
  return {
    id: "cmp_01J8ZQK4N7Q9V0R2T4X6B8D0FR",
    status: "running",
    mode: "changed",
    createdAt: AT,
    updatedAt: AT,
    steps: queuedCompileSteps(),
    lint: { verdict: "proceed", byDimension: {}, findingsByDimension: {} },
    dimensions: [],
    ...overrides,
  };
}

/**
 * `count` untiered findings stamped with the `kg` dimension.
 *
 * @param count - How many findings the dimension reports.
 * @returns The findings in the run's own order.
 */
function kgFindings(count: number): readonly ReportedFinding[] {
  return Array.from({ length: count }, (_unused, index) => ({
    rule: `kg.finding-${String(index).padStart(4, "0")}`,
    severity: "error" as const,
    file: "sources/note.md",
    message: `finding ${index}`,
    line: index + 1,
    dimension: "kg" as const,
  }));
}

/**
 * The lint snapshot one dimension's findings produce.
 *
 * @param findings - That dimension's findings.
 * @returns The lint snapshot ready to store and project.
 */
function lintOf(findings: readonly ReportedFinding[]): CompileJob["lint"] {
  const buckets = new Map<DimensionName, readonly ReportedFinding[]>([["kg", findings]]);
  return compileJobLintOf({
    verdict: "proceed",
    byDimension: { kg: compileDimensionLintOf(findings, true) },
    findingsByDimension: buckets,
  });
}

describe("CompileJobView keys (S4)", () => {
  it("projects the exact S4 keys and keeps steps in their seven-field shape", () => {
    const job = freshJob();
    const view = compileJobViewOf(job, STACK_ID, OPTIONS);

    expect(COMPILE_JOB_KIND).toBe("compile");
    expect(COMPILE_JOB_SOURCE).toBe("recompile");
    expect(view).toEqual({
      id: job.id,
      kind: "compile",
      stackId: STACK_ID,
      source: "recompile",
      status: "running",
      mode: "changed",
      createdAt: AT,
      updatedAt: AT,
      steps: job.steps,
      dimensions: [],
      lint: job.lint,
    });
    expect(view.steps.map((step) => step.name)).toEqual([
      "wiki",
      "kg",
      "lintKg",
      "lintCorpus",
      "prose",
    ]);
    expect(Object.keys(view.steps[0] ?? {}).sort()).toEqual([
      "counts",
      "endedAt",
      "name",
      "reasons",
      "startedAt",
      "status",
      "summary",
    ]);
  });
});

describe("CompileJobView derived status (S4)", () => {
  it("attaches derived statusReason and stalledSince for a silent running job", () => {
    const silent = freshJob({ updatedAt: SILENT_SINCE });
    const view = compileJobViewOf(silent, STACK_ID, OPTIONS);

    expect(view.stalledSince).toBe(SILENT_SINCE);
    expect(view.statusReason).toEqual({
      reason: `no progress since ${SILENT_SINCE}; the owning process may have stopped`,
      kind: "derived",
    });
    expect(silent.statusReason).toBeUndefined();
  });
});

describe("CompileJobView reaped status (S4)", () => {
  it("reads a reaped job's abandoned reason as derived, not observed", () => {
    const abandoned = abandonedCompileReasonOf({ updatedAt: SILENT_SINCE });
    const reaped = freshJob({
      status: "failed",
      updatedAt: AT,
      steps: [
        {
          name: "wiki",
          status: "failed",
          startedAt: SILENT_SINCE,
          endedAt: AT,
          summary: "",
          counts: {},
          reasons: [abandoned],
        },
      ],
    });

    const view = compileJobViewOf(reaped, STACK_ID, OPTIONS);

    expect(view.statusReason).toEqual({ reason: abandoned, kind: "derived" });
    expect(view.stalledSince).toBeUndefined();
  });
});

describe("compile acceptance payload (S4)", () => {
  it("derives the 202 payload from the view", () => {
    const view = compileJobViewOf(freshJob(), STACK_ID, OPTIONS);
    const accepted = compileJobAcceptedOf(view);

    expect(accepted).toEqual({
      jobId: view.id,
      kind: "compile",
      stackId: STACK_ID,
      status: "queued",
      mode: "changed",
      createdAt: AT,
      steps: view.steps,
    });
    expect(Object.keys(accepted).sort()).toEqual([
      "createdAt",
      "jobId",
      "kind",
      "mode",
      "stackId",
      "status",
      "steps",
    ]);
  });
});

describe("compile-job lint cap invariant (S5)", () => {
  it("keeps MAX_FINDINGS_PER_DIMENSION at 1000 and fills a page at the boundary", () => {
    expect(MAX_FINDINGS_PER_DIMENSION).toBe(1000);
    const batch = kgFindings(MAX_FINDINGS_PER_DIMENSION);
    const lint = lintOf(batch);
    const view = compileJobViewOf(freshJob({ lint }), STACK_ID, OPTIONS);
    const page = view.lint.findingsByDimension.kg;

    expect([page?.findings.length, page?.omittedCount, page?.truncated]).toEqual([
      1000,
      0,
      false,
    ]);
    expect((page?.findings.length ?? 0) + (page?.omittedCount ?? 0)).toBe(
      view.lint.byDimension.kg?.findingCount,
    );
  });

  it("keeps the invariant one finding past the cap and reports the omitted count", () => {
    const batch = kgFindings(MAX_FINDINGS_PER_DIMENSION + 1);
    const state = compileDimensionLintOf(batch, true);
    const page = compileFindingsPageOf(batch);

    expect([page.findings.length, page.omittedCount, page.truncated]).toEqual([1000, 1, true]);
    expect(page.findings.length + page.omittedCount).toBe(state.findingCount);
    expect(state.findingCount).toBe(MAX_FINDINGS_PER_DIMENSION + 1);
  });
});
