/**
 * @file test/services/ingest-job-untiered-findings.test.ts
 * @description What the record says about a finding that declares NO tier: no bucket key, a count
 * in `untieredCount`, and no route into the verdict.
 *
 * ## Why this suite exists at all
 *
 * Every assertion the record carried before the fabricated tier was removed used either an explicit
 * `threat` or an empty bucket, so nothing distinguished *no tier becomes `LOW`* from *no tier is
 * omitted* — which is exactly how the defect shipped. The cases here use a batch that declares BOTH
 * kinds at once, so the map has to answer for each: a delivery that resurrected
 * `finding.threat ?? threatForSeverity(finding.severity)` reads `{ LOW: 4, MEDIUM: 1 }` where these
 * cases require `{ LOW: 2, MEDIUM: 1 }`.
 *
 * ## The reconciliation is a READER's assertion
 *
 * `Σ findingsByThreat.values + untieredCount === findingCount` is asserted HERE, over records the
 * producer just built, and it is never a runtime guard: `wiki.ingest_job.payload` is never deleted,
 * and an old row carries no `untieredCount` at all, so a guard would fire on data that is correct
 * for its age and destroy an ingest it cannot repair. See `DimensionLintState.untieredCount`.
 *
 * ## The fence keeps its own case
 *
 * `blocks` is `threatOf(finding) === "HIGH"`, and an absent tier fails that comparison exactly as
 * the fabricated `LOW` did — so an untiered finding in the BLOCKING dimension must still settle a
 * `proceed` verdict and form no `HIGH` bucket. `BLOCKING_DIMENSIONS` and
 * `foundation/src/lint-verdict.ts` are untouched by this work, and the case below is what says so.
 *
 * The harness comes from `test/fixtures/ingest-job-run.ts`, the one definition of how a job runs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dimensionNamed,
  jobOf,
  lintOf,
  pageOf,
  releaseScratchRoots,
  runJob,
} from "../fixtures/ingest-job-run.js";
import type { Threat } from "@repo/foundation";
import type {
  DimensionFindingsPage,
  DimensionLintState,
  JobLintFinding,
  JobLintState,
} from "../../packages/wiki/src/services/ingest/jobs/types.js";
import type { DimensionName } from "../../packages/wiki/src/dimensions/types.js";
import type { LintResult } from "../../packages/wiki/src/linter/types.js";

/** One finding a case declares, so a case states a rule, a tier, a severity and a file in one place. */
function finding(rule: string, extra: Partial<LintResult> = {}): LintResult {
  return { rule, severity: "error", file: "sources/note.md", message: `${rule} says so`, ...extra };
}

/** The findings one page carries, keyed by rule, so a case names the entry it means. */
function entriesByRule(page: DimensionFindingsPage | undefined): ReadonlyMap<string, JobLintFinding> {
  return new Map((page?.findings ?? []).map((entry) => [entry.rule, entry]));
}

/** Σ of one threat map's values: the half of the reconciliation the map itself owns. */
function threatTotal(counts: Readonly<Partial<Record<Threat, number>>>): number {
  return Object.values(counts).reduce((total, count) => total + (count ?? 0), 0);
}

/**
 * The untiered reconciliation, per dimension and on the aggregate, over one whole record.
 *
 * TEST-LOCAL and never in the producer (S5): the invariant is a reader's check, and a producer that
 * threw on it would turn a wrong panel into a lost ingest. Both numbers come out of ONE pass over
 * the same list, so the equality is structural — a finding either declared a `threat` and is
 * counted under that level, or declared none and is counted in `untieredCount`.
 *
 * @param state - The record a job carries, or a deliberately corrupted copy of one.
 */
function assertThreatsReconcile(state: JobLintState): void {
  const dimensions = Object.entries(state.byDimension ?? {}) as [DimensionName, DimensionLintState][];
  for (const [name, entry] of dimensions) {
    const measured = `${name}: Σ ${threatTotal(entry.findingsByThreat)} + ${entry.untieredCount}`;
    expect(threatTotal(entry.findingsByThreat) + entry.untieredCount, measured).toBe(entry.findingCount);
  }
  const aggregate = `aggregate: Σ ${threatTotal(state.findingsByThreat)} + ${state.untieredCount}`;
  expect(threatTotal(state.findingsByThreat) + state.untieredCount, aggregate).toBe(state.findingCount);
}

/** The record a settled job carries for a `wiki` batch and a `kg` batch a case declares. */
async function mixedRecord(): Promise<JobLintState> {
  return lintOf(
    jobOf(
      await runJob([
        dimensionNamed("wiki", {
          findings: [
            finding("wiki.severity-only"),
            finding("wiki.low", { threat: "LOW" }),
            finding("wiki.medium", { threat: "MEDIUM" }),
          ],
        }),
        dimensionNamed("kg", {
          findings: [finding("kg.severity-only"), finding("kg.low", { threat: "LOW" })],
        }),
      ]),
    ),
  );
}

beforeEach(() => {
  vi.stubEnv("AKS_DATABASE_URL", "postgres://fake.invalid:5432/fake");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await releaseScratchRoots();
});

describe("a finding that declares no tier contributes NO bucket key (S6)", () => {
  it("counts only the DECLARED levels and puts the rest in untieredCount", async () => {
    const lint = await mixedRecord();
    // The whole map, stated with observed values: exactly two findings declared `LOW` and one declared
    // `MEDIUM`. A restored `?? threatForSeverity(...)` answers `LOW` for the two threat-less findings
    // too and this reads `{ LOW: 4, MEDIUM: 1 }`, which is what makes this case discriminating rather
    // than merely true. No `toMatchObject`: a partial match would pass on a map that also carried the
    // untiered ones.
    expect(lint.findingsByThreat).toEqual({ LOW: 2, MEDIUM: 1 });
    expect(Object.keys(lint.findingsByThreat).sort()).toEqual(["LOW", "MEDIUM"]);
    expect([lint.untieredCount, lint.findingCount]).toEqual([2, 5]);
    // The same two answers per dimension, on the same record.
    expect([lint.byDimension?.wiki?.findingsByThreat, lint.byDimension?.wiki?.untieredCount]).toEqual([
      { LOW: 1, MEDIUM: 1 },
      1,
    ]);
    expect([lint.byDimension?.kg?.findingsByThreat, lint.byDimension?.kg?.untieredCount]).toEqual([
      { LOW: 1 },
      1,
    ]);
    // The finding itself: the key is ABSENT on the one that declared nothing and PRESENT on the one
    // that declared a tier. `Object.hasOwn` rather than a truthiness read, so a `threat: undefined`
    // written into the key set cannot pass for absence.
    const kg = entriesByRule(pageOf(lint, "kg"));
    expect(Object.hasOwn(kg.get("kg.severity-only") ?? {}, "threat")).toBe(false);
    expect(Object.hasOwn(kg.get("kg.low") ?? {}, "threat")).toBe(true);
  }, 30_000);
});

describe("the record accounts for every finding it counts (S5)", () => {
  it("holds per dimension and on the aggregate, on a batch carrying both kinds", async () => {
    const lint = await mixedRecord();
    // Stated once per level as well, so a reconciliation that held by both numbers being wrong is not
    // what passes here.
    expect([
      threatTotal(lint.findingsByThreat),
      lint.untieredCount,
      lint.findingCount,
    ]).toEqual([3, 2, 5]);
    assertThreatsReconcile(lint);
  }, 30_000);

  it("goes RED when an untiered finding is accounted for NOWHERE", async () => {
    const lint = await mixedRecord();
    // The uncorrupted record passes, so the RED below is the corruption and not a broken assertion.
    expect(() => assertThreatsReconcile(lint)).not.toThrow();
    // The DEFECT this suite exists to catch, reproduced on a copy: the fabricated `LOW` was counted
    // in `findingsByThreat` and nowhere else, so an untiered finding dropped from the count leaves a
    // total the record cannot account for.
    const corrupted: JobLintState = { ...lint, untieredCount: lint.untieredCount - 1 };
    expect(() => assertThreatsReconcile(corrupted)).toThrow(/aggregate: Σ 3 \+ 1/);
  }, 30_000);
});

describe("an untiered finding is not blocking-eligible (S8)", () => {
  it("forms no HIGH bucket and no refusal from an ERROR finding in the BLOCKING dimension", async () => {
    const lint = lintOf(
      jobOf(
        await runJob([
          dimensionNamed("wiki"),
          // `kg` is the blocking-eligible dimension (`BLOCKING_DIMENSIONS`), so this is the case that
          // would refuse if a threat-less `error` acquired a tier the verdict path reads.
          dimensionNamed("kg", { findings: [finding("kg.severity-only", { severity: "error" })] }),
        ]),
      ),
    );
    // `blocks` is `threatOf(finding) === "HIGH"`, and `undefined === "HIGH"` is false exactly as the
    // fabricated `"LOW" === "HIGH"` was — the verdict outcome did not move with the removal.
    expect(lint.verdict).toBe("proceed");
    expect(lint.blocked).toBe(false);
    expect(Object.hasOwn(lint.findingsByThreat, "HIGH")).toBe(false);
    expect(lint.findingsByThreat).toEqual({});
    expect(lint.untieredCount).toBe(1);
    assertThreatsReconcile(lint);
  }, 30_000);
});
