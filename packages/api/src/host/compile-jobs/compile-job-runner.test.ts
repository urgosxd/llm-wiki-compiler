/**
 * @file packages/api/src/host/compile-jobs/compile-job-runner.test.ts
 * @description T4/S2: five-step compile-job orchestrator — order, records, failure propagation,
 * deadlines, observer seam, status mapping and durable wiring into `acceptAsyncCompile`.
 */
import { describe, expect, it, vi } from "vitest";
import { createClient, createDatabase } from "@repo/kg/db";
import type { CompileMode, CompileResult } from "@repo/wiki/utils-types";
import type { LintSummary } from "../../../../wiki/src/linter/types.js";
import { acceptAsyncCompile } from "./api-compile-jobs.js";
import {
  createCompileJobRunner,
  type CompileJobRunnerDeps,
  type CompileJobStep,
  type CompileJobStepOverrides,
  type CompileStepOutcome,
} from "./compile-job-runner.js";
import { compileReportOf } from "../compile-report.js";
import { createCompileJob, readCompileJob } from "../../../../wiki/src/services/compile-jobs/store.js";
import type {
  CompileJob,
  CompileStepName,
} from "../../../../wiki/src/services/compile-jobs/types.js";
import { recordingResponse } from "../../../../../test/fixtures/ingest-job-status-surface.js";
import type { KgPostgresHarness } from "../../../../../test/fixtures/kg-postgres.js";
import { stackHarnessRunner } from "../../../../../test/fixtures/stack-harness.js";

/** A run over throwaway Stacks labelled for this file. */
const withCompileStack = stackHarnessRunner("compile-job-runner");

/**
 * Refuse to continue without a database: an unreachable harness proves nothing.
 *
 * @param harness - The throwaway Stack this case owns.
 */
function requireDatabase(harness: KgPostgresHarness): void {
  expect(harness.reachable, "no database reached this worker: the run is void").toBe(true);
}

/** Creation instant fixed for every job this file creates. */
const AT = "2024-06-01T00:00:00.000Z";

/** Project root handed to the runner; the step seams never touch it. */
const ROOT = "/tmp/compile-job-runner-root";

/** The five ordered step names the contract fixes. */
const STEP_NAMES: readonly CompileStepName[] = ["wiki", "kg", "lintKg", "lintCorpus", "prose"];

/** The exact seven keys one step record carries. */
const STEP_KEYS = ["name", "status", "startedAt", "endedAt", "summary", "counts", "reasons"];

/** A clock that advances one second per read, so transition order is deterministic. */
function rollingClock(): () => Date {
  let tick = 0;
  const base = Date.parse(AT);
  return () => new Date(base + tick++ * 1000);
}

/** Build a partial override map, omitting the steps this case leaves default. */
function overridesOf(
  build: (name: CompileStepName) => CompileJobStep | undefined,
): CompileJobStepOverrides {
  const out: Partial<Record<CompileStepName, CompileJobStep>> = {};
  for (const name of STEP_NAMES) {
    const step = build(name);
    if (step !== undefined) out[name] = step;
  }
  return out;
}

/** A step seam that answers ok with a per-step summary and count. */
function okStep(name: CompileStepName): CompileJobStep {
  return async () => ({
    status: "ok",
    summary: `${name} done`,
    counts: { [`${name}Count`]: 1 },
  });
}

/** Every step overridden to ok, with optional per-name replacements. */
function okSteps(overrides: CompileJobStepOverrides = {}): CompileJobStepOverrides {
  return { ...overridesOf((name) => okStep(name)), ...overrides };
}

/** One orchestrator run's terminal snapshot plus every snapshot committed on the way. */
interface RunOutcome {
  readonly job: CompileJob;
  readonly commits: readonly CompileJob[];
}

/** Run the orchestrator over a fresh durable job, capturing every committed snapshot. */
async function runJob(
  harness: KgPostgresHarness,
  steps: CompileJobStepOverrides,
  deps: CompileJobRunnerDeps = {},
): Promise<RunOutcome> {
  const job = await createCompileJob(harness.db, harness.stackId, { now: new Date(AT) });
  const commits: CompileJob[] = [];
  const runner = createCompileJobRunner({ now: rollingClock(), ...deps, steps });
  await runner({
    root: ROOT,
    stackId: harness.stackId,
    mode: job.mode,
    job,
    commit: (next) => {
      commits.push(next);
    },
    flush: async () => [],
  });
  return { job: commits.at(-1) ?? job, commits };
}

describe("compile-job step order", () => {
  it("runs the five steps in contract order and records seven-field step records", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const order: CompileStepName[] = [];
      const steps = overridesOf((name) => async () => {
        order.push(name);
        return {
          status: "ok",
          summary: `${name} done`,
          counts: { [`${name}Count`]: 1 },
          reasons: [`${name} reason`],
        };
      });

      const { job, commits } = await runJob(harness, steps);

      expect(order).toEqual(["wiki", "kg", "lintKg", "lintCorpus", "prose"]);
      expect(job.status).toBe("done");
      expect(job.steps.map((step) => step.name)).toEqual(order);
      expect(job.steps.map((step) => step.status)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
      for (const step of job.steps) {
        expect(Object.keys(step)).toEqual(STEP_KEYS);
        expect(typeof step.startedAt).toBe("string");
        expect(typeof step.endedAt).toBe("string");
        expect(step.counts).toEqual({ [`${step.name}Count`]: 1 });
        expect(step.reasons).toEqual([`${step.name} reason`]);
      }
      const betweenSteps = commits.find(
        (snapshot) => snapshot.steps[0]?.status === "ok" && snapshot.steps[1]?.status === "queued",
      );
      expect(betweenSteps).toBeDefined();
    });
  }, 60_000);
});

describe("compile-job failure propagation", () => {
  it("records a failed step and marks later steps skipped with an explicit reason", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const called: CompileStepName[] = [];
      const steps = overridesOf((name) => async () => {
        called.push(name);
        if (name === "kg") {
          return { status: "failed", summary: "kg exploded", reasons: ["kg exploded"] };
        }
        return { status: "ok", summary: `${name} done` };
      });

      const { job } = await runJob(harness, steps);

      expect(called).toEqual(["wiki", "kg"]);
      expect(job.status).toBe("failed");
      expect(job.steps.map((step) => step.status)).toEqual([
        "ok",
        "failed",
        "skipped",
        "skipped",
        "skipped",
      ]);
      expect(job.steps[1]?.reasons).toEqual(["kg exploded"]);
      for (const step of job.steps.slice(2)) {
        expect(step.reasons.length).toBeGreaterThan(0);
        expect(step.reasons[0]).toContain("kg");
        expect(step.summary).toContain("kg");
      }
    });
  }, 60_000);
});

describe("compile-job step deadlines", () => {
  it("fails a timed-out step with an explicit reason and ignores its late settlement", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      let release = (_outcome: CompileStepOutcome): void => undefined;
      const hung = new Promise<CompileStepOutcome>((resolve) => {
        release = resolve;
      });
      const called: CompileStepName[] = [];
      const steps = overridesOf((name) => async () => {
        called.push(name);
        return name === "wiki" ? hung : { status: "ok", summary: `${name} done` };
      });

      const { job, commits } = await runJob(harness, steps, { deadlinesMs: { wiki: 20 } });

      expect(job.status).toBe("failed");
      expect(job.steps[0]?.status).toBe("failed");
      expect(job.steps[0]?.summary).toContain("timed out");
      expect(job.steps[0]?.reasons[0]).toContain("20ms");
      expect(job.steps.slice(1).map((step) => step.status)).toEqual([
        "skipped",
        "skipped",
        "skipped",
        "skipped",
      ]);
      expect(called).toEqual(["wiki"]);
      const before = commits.length;
      release({ status: "ok", summary: "late" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(commits.length).toBe(before);
    });
  }, 60_000);
});

describe("compile-job overall status", () => {
  it("finishes done when every step answers ok", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const { job } = await runJob(harness, okSteps());
      expect(job.status).toBe("done");
    });
  }, 60_000);

  it("finishes partial and records the unwired prose seam with a non-silent reason", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const steps = overridesOf((name) => (name === "prose" ? undefined : okStep(name)));
      const { job } = await runJob(harness, steps);
      expect(job.status).toBe("partial");
      expect(job.steps[4]?.status).toBe("skipped");
      expect(job.steps[4]?.summary).toMatch(/prose/i);
      expect(job.steps[4]?.reasons[0]).toMatch(/not wired/i);
    });
  }, 60_000);
});

/** The compiler entry point override type `createCompileJobRunner` accepts. */
type CompileWiki = NonNullable<CompileJobRunnerDeps["compileWiki"]>;

/** A compiler double that drives every observer channel the pipeline uses. */
function observingCompiler(
  seen: { env?: NodeJS.ProcessEnv; mode?: CompileMode },
  result: CompileResult,
): CompileWiki {
  return async (_root, options = {}) => {
    seen.env = options.env;
    seen.mode = options.mode;
    const compile = options.jobObserver?.compile;
    compile?.stage("extraction");
    compile?.progress({ completed: 1, total: 4 });
    compile?.detail({ chunks: 2 });
    options.jobObserver?.ingest.stage("fetching");
    compile?.stage("page_generation");
    compile?.progress(null);
    compile?.detail(null);
    return result;
  };
}

/** Assert the snapshots recorded the pipeline's stages, progress and cleared detail. */
function expectObserverProgress(commits: readonly CompileJob[]): void {
  const running = commits.filter((snapshot) => snapshot.steps[0]?.status === "running");
  expect(running.some((c) => c.steps[0]?.summary.includes("extraction"))).toBe(true);
  expect(
    running.some((c) => c.steps[0]?.counts["completed"] === 1 && c.steps[0]?.counts["total"] === 4),
  ).toBe(true);
  expect(running.some((c) => c.steps[0]?.counts["chunks"] === 2)).toBe(true);
  expect(running.some((c) => c.steps[0]?.summary.includes("fetching"))).toBe(false);
  expect(
    running.some(
      (c) =>
        c.steps[0]?.summary.includes("page_generation") &&
        Object.keys(c.steps[0]?.counts ?? {}).length === 0,
    ),
  ).toBe(true);
}

describe("compile-job observer seam", () => {
  it("records wiki compile stages through compileOnlyObserver into the durable job", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const seen: { env?: NodeJS.ProcessEnv; mode?: CompileMode } = {};
      const result: CompileResult = {
        compiled: 2,
        skipped: 1,
        deleted: 0,
        concepts: ["c1"],
        pages: ["p1", "p2"],
        errors: [],
      };
      const steps = overridesOf((name) => (name === "wiki" ? undefined : okStep(name)));

      const { job, commits } = await runJob(harness, steps, {
        compileWiki: observingCompiler(seen, result),
      });

      expect(seen.env?.["AKS_STACK_ID"]).toBe(harness.stackId);
      expect(seen.mode).toBe("changed");
      expectObserverProgress(commits);
      expect(job.steps[0]).toMatchObject({
        status: "ok",
        counts: { compiled: 2, skipped: 1, deleted: 0, concepts: 1, pages: 2, errors: 0 },
      });
      expect(job.dimensions).toEqual(compileReportOf(result));
    });
  }, 60_000);
});

/** The corpus linter override type `createCompileJobRunner` accepts. */
type LintCorpus = NonNullable<CompileJobRunnerDeps["lintCorpus"]>;

/** A linter double answering one HIGH finding and capturing the env it was handed. */
function highFindingLinter(seen: { env?: NodeJS.ProcessEnv }): LintCorpus {
  return async (_root, env) => {
    seen.env = env;
    return {
      errors: 1,
      warnings: 0,
      info: 0,
      results: [
        { rule: "r", severity: "error", threat: "HIGH", file: "a.md", line: 1, message: "m" },
      ],
    } satisfies LintSummary;
  };
}

describe("compile-job default corpus lint step", () => {
  it("records the capped lint snapshot and warns on a review verdict", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const seen: { env?: NodeJS.ProcessEnv } = {};
      const steps = overridesOf((name) => (name === "lintCorpus" ? undefined : okStep(name)));
      const { job } = await runJob(harness, steps, { lintCorpus: highFindingLinter(seen) });

      expect(seen.env?.["AKS_STACK_ID"]).toBe(harness.stackId);
      expect(job.status).toBe("partial");
      expect(job.steps[3]?.status).toBe("warning");
      expect(job.lint.verdict).toBe("review");
      const page = job.lint.findingsByDimension.wiki;
      const state = job.lint.byDimension.wiki;
      expect(page?.findings.length).toBe(1);
      expect((page?.findings.length ?? 0) + (page?.omittedCount ?? 0)).toBe(state?.findingCount);
    });
  }, 60_000);
});

describe("compile-job default kg lint step", () => {
  it("runs the real lintKg tool inside a tenant-bound transaction", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const steps = overridesOf((name) => (name === "lintKg" ? undefined : okStep(name)));
      const { job } = await runJob(harness, steps, { db: harness.db });

      expect(job.steps[2]?.status).not.toBe("failed");
      expect(job.steps[2]?.counts["axes"]).toBeGreaterThan(0);
      expect(job.steps[2]?.reasons.length ?? 0).toBeLessThanOrEqual(1);
    });
  }, 60_000);
});

describe("compile-job acceptance wiring", () => {
  it("wires into acceptAsyncCompile and survives a fresh connection after the run", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const recorded = recordingResponse();
      const steps = okSteps();
      const lock = {
        tryAcquire: async () => ({ release: async () => undefined }),
      };
      const runner = createCompileJobRunner({ db: harness.db, steps });

      await acceptAsyncCompile(
        { root: ROOT, stackId: harness.stackId, res: recorded.res },
        { db: harness.db, compileLock: lock, runCompileJob: runner },
      );

      expect(recorded.statusCode()).toBe(202);
      const jobId = String((JSON.parse(recorded.body()) as Record<string, unknown>)["jobId"]);
      await vi.waitFor(
        async () => {
          const stored = await readCompileJob(harness.db, harness.stackId, jobId);
          expect(stored?.status).toBe("done");
        },
        { timeout: 15_000 },
      );
      const fresh = createClient(harness.url, 10);
      const stored = await readCompileJob(createDatabase(fresh), harness.stackId, jobId);
      await fresh.end({ timeout: 10 });
      expect(stored?.status).toBe("done");
      expect(stored?.steps.map((step) => step.status)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
      expect(stored?.steps.map((step) => step.summary)).toEqual(
        STEP_NAMES.map((name) => `${name} done`),
      );
      expect(stored?.steps.every((step) => step.startedAt !== null && step.endedAt !== null)).toBe(
        true,
      );
    });
  }, 60_000);
});
