/**
 * @file test/fixtures/silent-dimension-compile.ts
 * @description The per-dimension compile reporter a suite supplies when it composes an
 * `IngestJobObserver` for another purpose and measures none of these entries.
 *
 * It exists as ONE definition because the observer bundle is a literal a suite builds by hand: two
 * copies of the same three no-ops is the duplication the delivery gate refuses, and a no-op that
 * silently DRIFTED from the interface would be a suite that stops type-checking for the wrong reason.
 */
import type {
  DimensionCompileReporter,
  DimensionLintReporter,
} from "../../packages/wiki/src/services/ingest/jobs/types.js";

/** Accepts every per-dimension compile step and records none of them. */
export const silentDimensionCompile: DimensionCompileReporter = {
  started: () => undefined,
  stage: () => undefined,
  settled: () => undefined,
};

/** Accepts every per-dimension lint step and records none of them. */
export const silentDimensionLint: DimensionLintReporter = {
  triggered: () => undefined,
  running: () => undefined,
  arrived: () => undefined,
  skipped: () => undefined,
};
