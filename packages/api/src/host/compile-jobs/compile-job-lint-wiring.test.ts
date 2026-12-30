/**
 * @file packages/api/src/host/compile-jobs/compile-job-lint-wiring.test.ts
 * @description T6/S4/S5: the compile job lint carries both dimensions (KG + wiki) through the
 * shared cap, and the server wiring composes one compile lock with the real prose adapter.
 */
import { expect, it } from "vitest";
import type { DatabaseHandle } from "@repo/foundation";
import { createIngestJobMirrorQueue } from "@repo/wiki/job-durable-registry";
import { defaultCompileLock, type CompileLock } from "../../../../llmwiki-kg/ts/src/core/compile-lock.js";
import type { CompileJob } from "../../../../wiki/src/services/compile-jobs/types.js";
import { queuedCompileSteps } from "../../../../wiki/src/services/compile-jobs/types.js";
import { createCompileJobRunner } from "./compile-job-runner.js";
import type { CompileJobStepContext } from "./compile-job-seams.js";
import { createLintCorpusStep } from "./compile-job-wiki-steps.js";
import { mapKgLintPayload } from "./compile-job-kg-lint.js";
import { compileJobRouteDepsFor, compileJobRunnerDepsFor } from "./compile-job-wiring.js";
import { okSteps } from "./compile-job-routes-harness.js";

/** A literal running job snapshot for the pure orchestrator runs. */
function literalJob(): CompileJob {
  const at = "2024-06-01T00:00:00.000Z";
  return {
    id: "cmp_lint_wiring",
    status: "running",
    mode: "changed",
    createdAt: at,
    updatedAt: at,
    steps: queuedCompileSteps(),
    lint: { verdict: "proceed", byDimension: {}, findingsByDimension: {} },
    dimensions: [],
  };
}

/** One synthetic raw KG finding in the lint_kg payload shape. */
function kgFinding(index: number, threat?: string): Record<string, unknown> {
  return {
    id: `kgf:${index}`,
    rule: `kg.rule-${index}`,
    severity: "error",
    class: "type",
    subject: `subject-${index}`,
    message: `message-${index}`,
    ...(threat === undefined ? {} : { threat }),
  };
}

/** A step context with no database; the overridden steps never read it. */
function pureContext(): CompileJobStepContext {
  return {
    root: "/tmp/compile-job-lint-wiring",
    stackId: "00000000-0000-4000-8000-000000000000",
    jobId: "cmp_lint_wiring",
    mode: "changed",
    env: {},
    now: () => new Date("2024-06-01T00:00:00.000Z"),
    publish: () => undefined,
  };
}

it("maps raw lint_kg findings into the wiki finding shape and verdict", () => {
  const mapped = mapKgLintPayload([kgFinding(0, "HIGH"), kgFinding(1), { rule: 42 }]);
  expect(mapped.findings).toEqual([
    { rule: "kg.rule-0", severity: "error", file: "type:subject-0", message: "message-0", threat: "HIGH" },
    { rule: "kg.rule-1", severity: "error", file: "type:subject-1", message: "message-1" },
  ]);
  expect(mapped.lint.verdict).toBe("review");
  expect(mapped.lint.byDimension.kg).toMatchObject({ findingCount: 2, blocked: true });
  const page = mapped.lint.findingsByDimension.kg;
  expect(page?.findings).toHaveLength(2);
  expect((page?.findings.length ?? 0) + (page?.omittedCount ?? 0)).toBe(2);
});

it("caps the KG and wiki pages at 1000 findings while keeping the counting invariant", async () => {
  const manyKg = Array.from({ length: 1005 }, (_, index) => kgFinding(index));
  const kgPage = mapKgLintPayload(manyKg).lint;
  expect(kgPage.findingsByDimension.kg).toMatchObject({ truncated: true, omittedCount: 5 });
  expect(kgPage.findingsByDimension.kg?.findings).toHaveLength(1000);
  expect(kgPage.byDimension.kg?.findingCount).toBe(1005);
  const wikiStep = createLintCorpusStep({
    lintCorpus: async () => ({
      errors: 1005,
      warnings: 0,
      info: 0,
      results: manyKg.map((_, index) => ({
        rule: `wiki.rule-${index}`,
        severity: "error" as const,
        file: `page-${index}.md`,
        message: `w-${index}`,
      })),
    }),
  });
  const outcome = await wikiStep(pureContext());
  const page = outcome.lint?.findingsByDimension.wiki;
  expect(page).toMatchObject({ truncated: true, omittedCount: 5 });
  expect(page?.findings).toHaveLength(1000);
  expect(outcome.lint?.byDimension.wiki?.findingCount).toBe(1005);
  expect((page?.findings.length ?? 0) + (page?.omittedCount ?? 0)).toBe(1005);
});

/** Run the orchestrator once with KG and wiki lint contributions and return its snapshot. */
async function runLintMerge(): Promise<CompileJob> {
  const kgLint = mapKgLintPayload([kgFinding(0, "HIGH")]).lint;
  const wikiStep = createLintCorpusStep({
    lintCorpus: async () => ({
      errors: 0,
      warnings: 1,
      info: 0,
      results: [{ rule: "wiki.rule", severity: "warning" as const, file: "a.md", message: "w" }],
    }),
  });
  const steps = okSteps({
    lintKg: async () => ({ status: "warning", summary: "kg", counts: {}, lint: kgLint }),
    lintCorpus: async (context) => wikiStep(context),
  });
  let last = literalJob();
  await createCompileJobRunner({ steps })({
    root: "/tmp/compile-job-lint-wiring",
    stackId: "00000000-0000-4000-8000-000000000000",
    job: last,
    mode: last.mode,
    commit: (next) => { last = next; },
    flush: async () => [],
  });
  return last;
}

/** One dimension's page reconciles against its state count. */
function expectPageReconciles(job: CompileJob, name: "kg" | "wiki"): void {
  const page = job.lint.findingsByDimension[name];
  expect(page?.findings).toHaveLength(1);
  expect((page?.findings.length ?? 0) + (page?.omittedCount ?? 0)).toBe(1);
  expect(job.lint.byDimension[name]?.findingCount).toBe(1);
}

it("merges the KG and wiki lint contributions in one job view verdict and pages", async () => {
  const last = await runLintMerge();
  expect(last.lint.verdict).toBe("review");
  expectPageReconciles(last, "kg");
  expectPageReconciles(last, "wiki");
});

it("wires the runner deps with the shared lock and the real prose adapter", async () => {
  const db = {} as unknown as DatabaseHandle;
  const lock: CompileLock = { tryAcquire: async () => undefined };
  const deps = compileJobRunnerDepsFor(db, lock);
  expect(deps.db).toBe(db);
  expect(deps.compileLock).toBe(lock);
  const outcome = await deps.steps.prose(pureContext());
  expect(outcome.status).toBe("skipped");
  expect(outcome.reasons?.[0]).toContain("contradiction engine is off");
});

it("builds host compile-job deps only when a database is configured", () => {
  const queue = createIngestJobMirrorQueue();
  expect(compileJobRouteDepsFor({ AKS_DATABASE_URL: "", DATABASE_URL: "" }, queue)).toBeUndefined();
  const onError = (): void => undefined;
  const configured = compileJobRouteDepsFor(
    { AKS_DATABASE_URL: "postgresql://user:pass@127.0.0.1:1/none" },
    queue,
    onError,
  );
  expect(configured?.queue).toBe(queue);
  expect(configured?.compileLock).toBe(defaultCompileLock);
  expect(configured?.onError).toBe(onError);
  expect(configured?.db).toBeDefined();
  expect(typeof configured?.runCompileJob).toBe("function");
});
