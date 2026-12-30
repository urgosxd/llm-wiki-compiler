/**
 * @file packages/api/src/host/compile-jobs/compile-job-deadlines.test.ts
 * @description T8/S9-S12: per-step compile-job deadlines resolved from the run environment
 * (precedence `deps.deadlinesMs` > env > built-in defaults), with the prose step governed by
 * the runner's single timeout authority.
 *
 * Pure, in-memory orchestration: fake timers drive every deadline virtually, no database and
 * no wall-clock wait is involved, and assertions read the recorded step reasons.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";
import type { ProseCandidatesPort } from "@repo/foundation/prose-candidates-port";
import { parseContradictionEngineConfig } from "../../../../llmwiki-kg/ts/src/core/contradiction/engine-config.js";
import { ScriptedJevClient } from "../../../../llmwiki-kg/ts/src/core/jev/doubles.js";
import type { ContradictionRuntime } from "../../../../llmwiki-kg/ts/src/core/lint/contradiction-runtime.js";
import {
  queuedCompileSteps,
  type CompileJob,
  type CompileStepName,
} from "../../../../wiki/src/services/compile-jobs/types.js";
import {
  COMPILE_JOB_DEADLINE_ENV,
  DEFAULT_COMPILE_JOB_DEADLINES_MS,
  resolveCompileJobDeadlines,
} from "./compile-job-deadlines.js";
import { createProseStep } from "./compile-job-prose-step.js";
import {
  createCompileJobRunner,
  type CompileJobRunnerDeps,
  type CompileJobStep,
  type CompileJobStepOverrides,
} from "./compile-job-runner.js";

/** Creation instant fixed for every job this file runs. */
const AT = "2024-06-01T00:00:00.000Z";

/** Project root handed to the runner; the step seams never touch it. */
const ROOT = "/tmp/compile-job-deadlines-root";

/** One Stack id for the in-memory run; no database is reached. */
const STACK_ID = "00000000-0000-4000-8000-000000000000";

afterEach(() => {
  vi.useRealTimers();
});

/** A fresh durable job snapshot, in memory. */
function freshJob(): CompileJob {
  return {
    id: "cmp_deadline_test",
    status: "running",
    mode: "changed",
    createdAt: AT,
    updatedAt: AT,
    steps: queuedCompileSteps(),
    lint: { verdict: "proceed", byDimension: {}, findingsByDimension: {} },
    dimensions: [],
  };
}

/** A step seam that settles ok immediately. */
function okStep(name: CompileStepName): CompileJobStep {
  return () => Promise.resolve({ status: "ok", summary: `${name} ok` });
}

/** Every step overridden to ok, with optional per-name replacements. */
function okSteps(overrides: CompileJobStepOverrides = {}): CompileJobStepOverrides {
  return {
    wiki: okStep("wiki"),
    kg: okStep("kg"),
    lintKg: okStep("lintKg"),
    lintCorpus: okStep("lintCorpus"),
    prose: okStep("prose"),
    ...overrides,
  };
}

/** A step seam that never settles on its own. */
const hangingStep: CompileJobStep = () => new Promise(() => undefined);

/** One runner run's start promise plus every snapshot committed so far. */
interface StartedRun {
  readonly run: Promise<void>;
  readonly commits: readonly CompileJob[];
}

/** Start the orchestrator over an in-memory job, capturing every committed snapshot. */
function startRun(steps: CompileJobStepOverrides, deps: CompileJobRunnerDeps = {}): StartedRun {
  const commits: CompileJob[] = [];
  const runner = createCompileJobRunner({ now: () => new Date(AT), ...deps, steps });
  const run = runner({
    root: ROOT,
    stackId: STACK_ID,
    mode: freshJob().mode,
    job: freshJob(),
    commit: (next) => {
      commits.push(next);
    },
    flush: async () => [],
  });
  return { run, commits };
}

/** The latest committed snapshot, refusing an empty history. */
function latestOf(commits: readonly CompileJob[]): CompileJob {
  const last = commits.at(-1);
  if (last === undefined) throw new Error("the runner committed no snapshot");
  return last;
}

/** The runtime the prose step needs to reach its hanging candidate port. */
function proseRuntime(): ContradictionRuntime {
  const config = parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1" });
  return { client: new ScriptedJevClient([]), model: "jev-test", config };
}

/** A candidate port that never answers, keeping the prose step in flight. */
const hangingPort: ProseCandidatesPort = { read: () => new Promise(() => undefined) };

describe("compile-job deadline defaults", () => {
  it("pins the exact env names and built-in defaults per step", () => {
    expect(COMPILE_JOB_DEADLINE_ENV).toEqual({
      wiki: "LLMWIKI_COMPILE_JOB_WIKI_DEADLINE_MS",
      kg: "LLMWIKI_COMPILE_JOB_KG_DEADLINE_MS",
      lintKg: "LLMWIKI_COMPILE_JOB_LINT_KG_DEADLINE_MS",
      lintCorpus: "LLMWIKI_COMPILE_JOB_LINT_CORPUS_DEADLINE_MS",
      prose: "LLMWIKI_COMPILE_JOB_PROSE_DEADLINE_MS",
    });
    expect(DEFAULT_COMPILE_JOB_DEADLINES_MS).toEqual({
      wiki: 300_000,
      kg: 600_000,
      lintKg: 60_000,
      lintCorpus: 60_000,
      prose: 600_000,
    });
    expect(resolveCompileJobDeadlines({})).toEqual(DEFAULT_COMPILE_JOB_DEADLINES_MS);
  });

  it("reads each step deadline from its own env variable", () => {
    const resolved = resolveCompileJobDeadlines({
      LLMWIKI_COMPILE_JOB_WIKI_DEADLINE_MS: "301",
      LLMWIKI_COMPILE_JOB_KG_DEADLINE_MS: "302",
      LLMWIKI_COMPILE_JOB_LINT_KG_DEADLINE_MS: "303",
      LLMWIKI_COMPILE_JOB_LINT_CORPUS_DEADLINE_MS: "304",
      LLMWIKI_COMPILE_JOB_PROSE_DEADLINE_MS: "305",
    });
    expect(resolved).toEqual({ wiki: 301, kg: 302, lintKg: 303, lintCorpus: 304, prose: 305 });
  });
});

describe("compile-job deadline env parsing", () => {
  it("falls back to the default on blank, zero, negative, fractional and non-numeric values", () => {
    const unusable = ["", "   ", "0", "-5", "abc", "20.5", "Infinity", "NaN"];
    for (const raw of unusable) {
      const resolved = resolveCompileJobDeadlines({ LLMWIKI_COMPILE_JOB_KG_DEADLINE_MS: raw });
      expect(resolved.kg, `raw=${JSON.stringify(raw)}`).toBe(600_000);
    }
    expect(resolveCompileJobDeadlines({ LLMWIKI_COMPILE_JOB_KG_DEADLINE_MS: " 20 " }).kg).toBe(20);
  });

  it("lets deps.deadlinesMs win over env without re-parsing its values", () => {
    const env = {
      LLMWIKI_COMPILE_JOB_WIKI_DEADLINE_MS: "111",
      LLMWIKI_COMPILE_JOB_KG_DEADLINE_MS: "nonsense",
      LLMWIKI_COMPILE_JOB_PROSE_DEADLINE_MS: "999",
    };
    expect(resolveCompileJobDeadlines(env, { kg: 20.5, prose: 7 })).toEqual({
      wiki: 111,
      kg: 20.5,
      lintKg: 60_000,
      lintCorpus: 60_000,
      prose: 7,
    });
  });
});

describe("compile-job env deadlines", () => {
  it("expires the kg step at LLMWIKI_COMPILE_JOB_KG_DEADLINE_MS", async () => {
    vi.useFakeTimers();
    const { run, commits } = startRun(okSteps({ kg: hangingStep }), {
      env: { LLMWIKI_COMPILE_JOB_KG_DEADLINE_MS: "20" },
    });

    await vi.advanceTimersByTimeAsync(25);

    const settled = latestOf(commits);
    expect(settled.steps[1]?.status).toBe("failed");
    expect(settled.steps[1]?.reasons).toEqual([
      "deadline exceeded: step 'kg' did not finish within 20ms",
    ]);
    expect(settled.steps.slice(2).map((step) => step.status)).toEqual([
      "skipped",
      "skipped",
      "skipped",
    ]);
    expect(settled.status).toBe("failed");
    await run;
  });

  it("defaults the kg deadline to 600000ms, past the old 180s bound", async () => {
    vi.useFakeTimers();
    const { run, commits } = startRun(okSteps({ kg: hangingStep }), { env: {} });

    await vi.advanceTimersByTimeAsync(180_001);
    expect(latestOf(commits).steps[1]?.status).toBe("running");

    await vi.advanceTimersByTimeAsync(420_000);
    const settled = latestOf(commits);
    expect(settled.steps[1]?.status).toBe("failed");
    expect(settled.steps[1]?.reasons).toEqual([
      "deadline exceeded: step 'kg' did not finish within 600000ms",
    ]);
    await run;
  });
});

describe("compile-job override and prose deadlines", () => {
  it("lets deps.deadlinesMs win over the configured env value", async () => {
    vi.useFakeTimers();
    const { run, commits } = startRun(okSteps({ kg: hangingStep }), {
      env: { LLMWIKI_COMPILE_JOB_KG_DEADLINE_MS: "20" },
      deadlinesMs: { kg: 35 },
    });

    await vi.advanceTimersByTimeAsync(30);
    expect(latestOf(commits).steps[1]?.status).toBe("running");

    await vi.advanceTimersByTimeAsync(10);
    const settled = latestOf(commits);
    expect(settled.steps[1]?.reasons).toEqual([
      "deadline exceeded: step 'kg' did not finish within 35ms",
    ]);
    await run;
  });

  it("keeps a hanging prose step running past 180000ms until the env deadline", async () => {
    vi.useFakeTimers();
    const prose = createProseStep({ runtime: proseRuntime(), port: hangingPort });
    const db = {} as unknown as DatabaseHandle;
    const { run, commits } = startRun(okSteps({ prose }), {
      db,
      env: { LLMWIKI_COMPILE_JOB_PROSE_DEADLINE_MS: "200000" },
    });

    await vi.advanceTimersByTimeAsync(180_001);
    expect(latestOf(commits).steps[4]?.status).toBe("running");

    await vi.advanceTimersByTimeAsync(20_000);
    const settled = latestOf(commits);
    expect(settled.steps[4]?.status).toBe("failed");
    expect(settled.steps[4]?.reasons).toEqual([
      "deadline exceeded: step 'prose' did not finish within 200000ms",
    ]);
    await run;
  });
});
