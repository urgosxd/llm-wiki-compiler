/**
 * @file packages/api/src/host/compile-jobs/compile-job-deadlines-probe.test.ts
 * @description Independent T8 regression probes (S9-S12): per-variable env parsing and
 * wiring, behavioral defaults per step, resolution-once/env identity, and busy fail-fast.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProseStep } from "./compile-job-prose-step.js";
import type { ProseCandidatesPort } from "@repo/foundation/prose-candidates-port";
import type { DatabaseHandle } from "@repo/foundation";
import { createCompileJobRunner, type CompileJobRunnerDeps, type CompileJobStep, type CompileJobStepOverrides } from "./compile-job-runner.js";
import { COMPILE_JOB_DEADLINE_ENV, DEFAULT_COMPILE_JOB_DEADLINES_MS, resolveCompileJobDeadlines } from "./compile-job-deadlines.js";
import { queuedCompileSteps, type CompileJob, type CompileStepName } from "../../../../wiki/src/services/compile-jobs/types.js";
import { parseContradictionEngineConfig } from "../../../../llmwiki-kg/ts/src/core/contradiction/engine-config.js";
import type { ContradictionRuntime } from "../../../../llmwiki-kg/ts/src/core/lint/contradiction-runtime.js";
import { ScriptedJevClient } from "../../../../llmwiki-kg/ts/src/core/jev/doubles.js";

const PROBE_INSTANT = "2024-06-01T00:00:00.000Z";
const PROBE_STACK = "00000000-0000-4000-8000-000000000000";
const STEP_ORDER: readonly CompileStepName[] = ["wiki", "kg", "lintKg", "lintCorpus", "prose"];

afterEach(() => vi.useRealTimers());

function probeSteps(overrides: CompileJobStepOverrides = {}): CompileJobStepOverrides {
  const base: Partial<Record<CompileStepName, CompileJobStep>> = {};
  for (const name of STEP_ORDER) {
    base[name] = () => Promise.resolve({ status: "ok", summary: `${name} ok` });
  }
  return { ...base, ...overrides };
}

const stall: CompileJobStep = () => new Promise(() => undefined);
const stalledPort: ProseCandidatesPort = { read: () => new Promise(() => undefined) };

function stalledProse(): CompileJobStep {
  const runtime: ContradictionRuntime = {
    client: new ScriptedJevClient([]),
    model: "jev-test",
    config: parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1" }),
  };
  return createProseStep({ runtime, port: stalledPort });
}

function stalledSteps(name: CompileStepName): CompileJobStepOverrides {
  const replacement = name === "prose" ? stalledProse() : stall;
  return probeSteps({ [name]: replacement });
}

function depsForStep(name: CompileStepName, env: NodeJS.ProcessEnv): CompileJobRunnerDeps {
  if (name !== "prose") return { env };
  return { env, db: {} as unknown as DatabaseHandle };
}

interface ProbeRun {
  readonly done: Promise<void>;
  readonly snapshots: readonly CompileJob[];
}

function startProbe(steps: CompileJobStepOverrides, deps: CompileJobRunnerDeps = {}): ProbeRun {
  const snapshots: CompileJob[] = [];
  const job: CompileJob = {
    id: "cmp_probe",
    status: "running",
    mode: "changed",
    createdAt: PROBE_INSTANT,
    updatedAt: PROBE_INSTANT,
    steps: queuedCompileSteps(),
    lint: { verdict: "proceed", byDimension: {}, findingsByDimension: {} },
    dimensions: [],
  };
  const runner = createCompileJobRunner({ now: () => new Date(PROBE_INSTANT), ...deps, steps });
  const done = runner({
    root: "/tmp/compile-job-deadlines-probe-root",
    stackId: PROBE_STACK,
    mode: job.mode,
    job,
    commit: (snapshot) => snapshots.push(snapshot),
    flush: () => Promise.resolve([]),
  });
  return { done, snapshots };
}

function lastSnapshot(snapshots: readonly CompileJob[]): CompileJob {
  const last = snapshots[snapshots.length - 1];
  if (last === undefined) throw new Error("probe expected at least one committed snapshot");
  return last;
}

describe("S9 env parsing per variable", () => {
  it("falls back to the exact default for every unusable value on all five variables", () => {
    const unusable = ["", " ", "\t\n ", "0", "-0", "-1", "20.5", "abc", "NaN", "Infinity", "-Infinity", "1_000", "20,5"];
    for (const name of STEP_ORDER) {
      for (const raw of unusable) {
        const resolved = resolveCompileJobDeadlines({ [COMPILE_JOB_DEADLINE_ENV[name]]: raw });
        expect(resolved, `${name} raw=${JSON.stringify(raw)}`).toEqual(DEFAULT_COMPILE_JOB_DEADLINES_MS);
      }
    }
  });

  it("trims one padded positive integer without disturbing the other steps", () => {
    for (const name of STEP_ORDER) {
      const resolved = resolveCompileJobDeadlines({ [COMPILE_JOB_DEADLINE_ENV[name]]: " 20 " });
      for (const other of STEP_ORDER) {
        expect(resolved[other], `${name}->${other}`).toBe(
          other === name ? 20 : DEFAULT_COMPILE_JOB_DEADLINES_MS[other],
        );
      }
    }
  });
});

describe("S9 env wired to each step", () => {
  for (const name of STEP_ORDER) {
    it(`expires ${name} at its env override and fail-fasts the later steps`, async () => {
      vi.useFakeTimers();
      const { done, snapshots } = startProbe(stalledSteps(name), depsForStep(name, { [COMPILE_JOB_DEADLINE_ENV[name]]: " 20 " }));
      await vi.advanceTimersByTimeAsync(25);
      const settled = lastSnapshot(snapshots);
      const index = STEP_ORDER.indexOf(name);
      for (const [i, step] of settled.steps.entries()) {
        if (i < index) expect(step.status).toBe("ok");
        if (i === index) {
          expect(step.status).toBe("failed");
          expect(step.reasons).toEqual([`deadline exceeded: step '${name}' did not finish within 20ms`]);
        }
        if (i > index) {
          expect(step.status).toBe("skipped");
          expect(step.reasons).toEqual([`previous step '${name}' failed`]);
        }
      }
      expect(settled.status).toBe("failed");
      await done;
    });
  }
});

describe("S9/S12 defaults per step", () => {
  for (const name of STEP_ORDER) {
    it(`keeps ${name} running at default-1ms and expires at default+1ms`, async () => {
      vi.useFakeTimers();
      const { done, snapshots } = startProbe(stalledSteps(name), depsForStep(name, {}));
      const index = STEP_ORDER.indexOf(name);
      await vi.advanceTimersByTimeAsync(DEFAULT_COMPILE_JOB_DEADLINES_MS[name] - 1);
      expect(lastSnapshot(snapshots).steps[index]?.status).toBe("running");
      await vi.advanceTimersByTimeAsync(2);
      expect(lastSnapshot(snapshots).steps[index]?.reasons).toEqual([
        `deadline exceeded: step '${name}' did not finish within ${DEFAULT_COMPILE_JOB_DEADLINES_MS[name]}ms`,
      ]);
      await done;
    });
  }
});

describe("S9/S11 resolved once, same env, no deadlineMs", () => {
  it("resolves before the run, passes the same env, and adds no deadlineMs to the context", async () => {
    vi.useFakeTimers();
    const env: NodeJS.ProcessEnv = { LLMWIKI_COMPILE_JOB_KG_DEADLINE_MS: "20" };
    let seenEnv: NodeJS.ProcessEnv | undefined;
    let hasDeadlineKey = true;
    const capture: CompileJobStep = (context) => {
      seenEnv = context.env;
      hasDeadlineKey = "deadlineMs" in (context as unknown as Record<string, unknown>);
      return Promise.resolve({ status: "ok", summary: "captured" });
    };
    const { done, snapshots } = startProbe(probeSteps({ wiki: capture, kg: stall }), { env });
    env["LLMWIKI_COMPILE_JOB_KG_DEADLINE_MS"] = "999999";
    await vi.advanceTimersByTimeAsync(25);
    expect(seenEnv).toBe(env);
    expect(hasDeadlineKey).toBe(false);
    expect(lastSnapshot(snapshots).steps[1]?.reasons).toEqual([
      "deadline exceeded: step 'kg' did not finish within 20ms",
    ]);
    await done;
  });
});

describe("S9 built env when deps.env is absent", () => {
  it("reads the deadline from the built environment", async () => {
    vi.useFakeTimers();
    const prev = process.env["LLMWIKI_COMPILE_JOB_WIKI_DEADLINE_MS"];
    process.env["LLMWIKI_COMPILE_JOB_WIKI_DEADLINE_MS"] = "20";
    try {
      const { done, snapshots } = startProbe(probeSteps({ wiki: stall }));
      await vi.advanceTimersByTimeAsync(25);
      expect(lastSnapshot(snapshots).steps[0]?.reasons).toEqual([
        "deadline exceeded: step 'wiki' did not finish within 20ms",
      ]);
      await done;
    } finally {
      if (prev === undefined) delete process.env["LLMWIKI_COMPILE_JOB_WIKI_DEADLINE_MS"];
      else process.env["LLMWIKI_COMPILE_JOB_WIKI_DEADLINE_MS"] = prev;
    }
  });
});

describe("S11 busy fail-fast", () => {
  it("marks later steps skipped on a busy outcome and settles the job failed", async () => {
    const busy: CompileJobStep = () => Promise.resolve({ status: "busy", summary: "busy: locked" });
    const { done, snapshots } = startProbe(probeSteps({ kg: busy }));
    await done;
    const settled = lastSnapshot(snapshots);
    expect(settled.steps[1]?.status).toBe("busy");
    expect(settled.steps.slice(2).map((step) => step.status)).toEqual(["skipped", "skipped", "skipped"]);
    expect(settled.steps[2]?.reasons).toEqual(["previous step 'kg' failed"]);
    expect(settled.status).toBe("failed");
  });
});
