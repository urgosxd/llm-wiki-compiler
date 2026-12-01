/**
 * @file src/services/ingest/jobs/dimension-lint.ts
 * @description The reporter that accumulates each dimension's own LINT STEP for a job record, and
 * publishes the accumulated map on every change.
 *
 * ## A step, never a finding
 *
 * What this module writes is the fact that a dimension's lint is pending, running, complete, or did
 * not run at all. It writes no count and no verdict, which is what makes a provisional zero
 * unrepresentable: a consumer that reads `lint.steps[k].status !== "complete"` has nothing to draw,
 * and a consumer that reads a count can only do it once the settle wrote the counts.
 *
 * ## The map travels whole, and that is the registry's rule
 *
 * A record patch replaces the member it names, so the caller is handed the complete picture after
 * every change. `IngestJob.lint` is that member; the settle replaces it once more with the full state
 * (`steps` included), which is the ONE settle `S1.a` requires.
 */

import type { DimensionName } from "../../../dimensions/types.js";
import type { DimensionLintReporter, JobLintSkipReason, JobLintStep } from "./types.js";

/** Every dimension's step, as a reader of the record sees it. */
export type LintSteps = Readonly<Partial<Record<DimensionName, JobLintStep>>>;

/**
 * Build the per-dimension lint reporter for one job.
 *
 * @param publish - Receives every dimension's step after every change; the caller applies the record
 *   patch (and its own failure guard) because this module stores nothing and swallows nothing.
 * @returns The reporter, and the reader the settle uses to attach the final steps to the result.
 */
export function dimensionLintReporter(publish: (steps: LintSteps) => void): {
  readonly reporter: DimensionLintReporter;
  readonly steps: () => LintSteps;
} {
  const steps = new Map<DimensionName, JobLintStep>();

  const publishAll = (): void => publish(Object.fromEntries(steps));

  return {
    steps: () => Object.fromEntries(steps),
    reporter: {
      triggered(dimension, at) {
        steps.set(dimension, { status: "pendiente", startedAt: at });
        publishAll();
      },
      running(dimension, at) {
        // The instant is the TRIGGER's, kept: a step that moves from pending to running was triggered
        // earlier, and re-reading the clock here would publish a start the lint never had.
        const startedAt = steps.get(dimension);
        steps.set(dimension, {
          status: "running",
          startedAt: startedAt?.status === "pendiente" ? startedAt.startedAt : at,
        });
        publishAll();
      },
      arrived(dimension, at) {
        steps.set(dimension, { status: "complete", endedAt: at });
        publishAll();
      },
      skipped(dimension, reason: JobLintSkipReason, _at, detail) {
        steps.set(dimension, {
          status: "no-ejecutado",
          reason,
          ...(detail === undefined ? {} : { detail }),
        });
        publishAll();
      },
    },
  };
}
