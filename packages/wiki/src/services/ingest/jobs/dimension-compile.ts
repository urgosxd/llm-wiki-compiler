/**
 * @file src/services/ingest/jobs/dimension-compile.ts
 * @description The reporter that accumulates each dimension's OWN compile for a job record, and
 * publishes the accumulated map on every change.
 *
 * ## Why the map, and not one entry per patch
 *
 * A record patch replaces the member it names, and the registry merges `compile.dimensions` BY KEY —
 * never by value — so the caller must hand over a complete picture of what this reporter knows. The
 * map is that picture: two writers (the coordinator for the KG's write, the job runner for the
 * compiler walk) each know their own dimensions, and the key merge is what lets them both be right
 * without either reading the other's entries.
 *
 * ## What it never writes
 *
 * No counts, no verdict, no findings: a compile entry says WHEN a dimension compiled, WHICH step it
 * reached and whether it settled. The lint phase has its own member for its own facts.
 */

import type { DimensionName } from "../../../dimensions/types.js";
import type { CompileResult } from "../../../utils/types.js";
import type { CompileCounts, DimensionCompileReporter, JobCompileDimension } from "./types.js";

/** Publish the whole accumulated map, in the shape the record's `compile.dimensions` member takes. */
export type PublishDimensions = (
  dimensions: Readonly<Partial<Record<DimensionName, JobCompileDimension>>>,
) => void;

/**
 * Build the per-dimension compile reporter for one job.
 *
 * @param publish - Receives the accumulated map after every change; the caller applies the record
 *   patch (and its own failure guard) because this module stores nothing and swallows nothing.
 * @returns The reporter the observer bundle carries.
 */
export function dimensionCompileReporter(publish: PublishDimensions): DimensionCompileReporter {
  const dimensions = new Map<DimensionName, JobCompileDimension>();

  const publishAll = (): void => publish(Object.fromEntries(dimensions));

  return {
    started(dimension, stage, at) {
      dimensions.set(dimension, {
        dimension,
        state: {
          status: "running",
          progress: null,
          startedAt: at,
          ...(stage === undefined ? {} : { stage }),
        },
      });
      publishAll();
    },
    stage(dimension, stage) {
      const current = dimensions.get(dimension);
      // A step for a compile that never began is not advanced: the entry describes a compile that
      // STARTED, and inventing one here would claim a `startedAt` nobody measured.
      if (current === undefined) return;
      dimensions.set(dimension, { dimension, state: { ...current.state, stage } });
      publishAll();
    },
    settled(dimension, status, at, counts) {
      const current = dimensions.get(dimension);
      dimensions.set(dimension, {
        dimension,
        state: {
          ...(current?.state ?? { status, progress: null }),
          status,
          endedAt: at,
        },
        // ABSENT, never zeroed: a dimension that did not compile has no counts, and a caller that
        // passed none (a `busy` half) is exactly that case.
        ...(counts === undefined ? {} : { counts }),
      });
      publishAll();
    },
  };
}

/**
 * The numbers a compile returned, as the record's own fields.
 *
 * Reduced from `CompileResult` and from nothing else: the three lists become their lengths here, so
 * the persisted record carries counts rather than arrays nobody asked for, and the compile line stays
 * prose. It lives beside the reporter because the reporter is the only writer of the member it fills.
 *
 * @param result - What `compileAndReport` returned on a run that compiled.
 * @returns The six counts that dimension's entry carries.
 */
export function countsOf(result: CompileResult): CompileCounts {
  return {
    compiled: result.compiled,
    skipped: result.skipped,
    deleted: result.deleted,
    concepts: result.concepts.length,
    pages: result.pages.length,
    errors: result.errors.length,
  };
}
