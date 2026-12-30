/**
 * @file packages/api/src/host/compile-jobs/compile-job-step-mode.test.ts
 * @description T4/S4/S6: the wiki and kg compile-job steps carry the job's mode to their
 * underlying compile calls — wiki compile options and the in-process compile-kg request query.
 */
import { describe, expect, it } from "vitest";
import type { DatabaseHandle } from "@repo/foundation";
import type { CompileMode, CompileResult } from "@repo/wiki/utils-types";
import { createCompileKgHandler } from "../../../../llmwiki-kg/ts/src/routes/ingest/compile-kg.js";
import { createKgStep, type KgStepDeps } from "./compile-job-kg-steps.js";
import type { CompileJobStepContext } from "./compile-job-seams.js";
import { createWikiStep } from "./compile-job-wiki-steps.js";

/** One Stack id for the pure step runs; no database is reached. */
const STACK_ID = "00000000-0000-4000-8000-000000000000";

/** Fixed clock for the step contexts. */
const AT = new Date("2024-06-01T00:00:00.000Z");

/** A step context carrying `mode`, plus an optional database handle. */
function contextOf(mode: CompileMode, db?: DatabaseHandle): CompileJobStepContext {
  return {
    root: "/tmp/compile-job-step-mode",
    stackId: STACK_ID,
    jobId: "cmp_step_mode",
    mode,
    env: {},
    ...(db === undefined ? {} : { db }),
    now: () => AT,
    publish: () => undefined,
  };
}

/** An empty successful compile result the wiki step double answers with. */
const COMPILE_RESULT: CompileResult = {
  compiled: 0,
  skipped: 0,
  deleted: 0,
  concepts: [],
  pages: [],
  errors: [],
  mode: "changed",
};

/** A minimal successful `compile-kg` body with zero documents. */
function kgOkBody(): Record<string, unknown> {
  return {
    stackId: STACK_ID,
    documents: [],
    totals: {
      documents: 0,
      compiled: 0,
      skipped: 0,
      failed: 0,
      findingsCreated: 0,
      durationMs: 0,
      reusedChunks: 0,
      extractedChunks: 0,
      skippedDocuments: 0,
    },
  };
}

/** A compile-kg handler factory that records the query of every request it serves. */
function recordingKgFactory(
  seen: Record<string, unknown>[],
): NonNullable<KgStepDeps["compileKg"]> {
  return () => {
    const handler = (
      req: { query?: Readonly<Record<string, unknown>> },
      res: { status: (_code: number) => unknown; json: (_body: unknown) => unknown },
    ) => {
      seen.push({ ...(req.query ?? {}) });
      res.status(200);
      res.json(kgOkBody());
      return res;
    };
    return handler as unknown as ReturnType<typeof createCompileKgHandler>;
  };
}

describe("wiki step mode forwarding", () => {
  it("forwards the job's mode to compileAndReport beside env and the observer", async () => {
    const seen: { mode?: CompileMode; env?: NodeJS.ProcessEnv; observer?: boolean } = {};
    const step = createWikiStep({
      compileWiki: async (_root, options = {}) => {
        seen.mode = options.mode;
        seen.env = options.env;
        seen.observer = options.jobObserver !== undefined;
        return COMPILE_RESULT;
      },
    });

    for (const mode of ["changed", "all"] as const) {
      seen.mode = undefined;
      await step(contextOf(mode));
      expect(seen.mode).toBe(mode);
      expect(seen.env).toEqual({});
      expect(seen.observer).toBe(true);
    }
  });
});

describe("kg step mode forwarding", () => {
  it("passes the job's mode as the query mode of the in-process compile-kg request", async () => {
    const seen: Record<string, unknown>[] = [];
    const step = createKgStep({
      db: {} as unknown as DatabaseHandle,
      compileKg: recordingKgFactory(seen),
    });

    for (const mode of ["changed", "all"] as const) {
      seen.length = 0;
      const outcome = await step(contextOf(mode));
      expect(outcome.status).toBe("ok");
      expect(seen).toEqual([{ mode }]);
    }
  });
});
