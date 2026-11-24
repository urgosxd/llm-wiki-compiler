/**
 * @file src/dimensions/finding-provenance.fixtures.ts
 * @description The scaffolding `classifier-only-report.test.ts` and
 * `provenance-survives-suppression.test.ts` both build their ingests from: the Stack id, the
 * recorder, the recording database handle, the dimension doubles and the input they share.
 *
 * ## Why this module exists
 *
 * The two pins spelled that scaffolding out field for field, and the pre-commit `fallow:ci` gate
 * named four clone groups between them (L14 of `odd/tasks/wiki-medium-only.md`). A copy that drifts
 * is worse than a copy that repeats: each pin keeps passing against its own private double while the
 * shape the other pin exercises stops existing.
 *
 * ## Why the findings are NOT here
 *
 * `cross-dimension-lint-order.test.ts` scans every module `packages/wiki/src` ships for a declared
 * `HIGH` tier, and it counts a file as shipped unless its name ends in `.test.ts`. A fixtures module
 * is a test dependency, not a module that can block, so the `HIGH` findings stay in the suites that
 * declare them and this module declares no threat at all. Moving them here would have made that pin
 * blind to a real one.
 *
 * Fixtures only. Nothing here asserts anything, and nothing here writes.
 */
import type { DatabaseHandle } from "@repo/foundation";

import type { IdentifiedLintResult } from "../linter/finding-id.js";
import type { LintResult } from "../linter/types.js";
import type { IngestOutcome } from "./coordinator.js";
import type { DimensionRunReport } from "./outcome.js";
import type { CommittedWrite, Dimension, DimensionInput, DimensionName } from "./types.js";

/** A real Stack id, so the fold stamps with what production stamps with. */
export const STACK_ID = "11111111-1111-4111-8111-111111111111";

/** A stamped finding plus the provenance the fold attached: what the pipeline actually sees. */
export type StampedFinding = IdentifiedLintResult & { readonly dimension?: DimensionName };

/** What a recording handle and the recording dimensions recorded. */
export interface Recorder {
  /** How many transactions were opened. */
  transactions: number;
  /** Dimensions whose `commit` ran, in call order. */
  readonly commits: DimensionName[];
  /** Dimensions whose `discard` ran, in call order. */
  readonly discards: DimensionName[];
}

/**
 * A `DatabaseHandle` that records instead of writing.
 *
 * The facts at stake are "did a commit run" and "was a transaction opened", and both are visible
 * without storage: a rollout that rolled back also leaves no rows, so a row count cannot tell "never
 * committed" from "committed and rolled back". `DatabaseHandle` is structural, so a recorder
 * satisfies it with no cast and no database.
 *
 * @param record - The counter to increment; a recorder is one, so the same object serves both.
 * @returns A handle `ingestDimensions` cannot tell from a real one.
 */
export function recordingDatabase(record: { transactions: number }): DatabaseHandle {
  const handle: DatabaseHandle = {
    execute: () => Promise.resolve([] as never),
    transaction: <T>(run: (tx: DatabaseHandle) => Promise<T>): Promise<T> => {
      record.transactions += 1;
      return run(handle);
    },
  };
  return handle;
}

/**
 * A dimension that records what it was asked to do and reports what its own run produced.
 *
 * The findings are echoed on `commit` exactly as a production dimension echoes its own linter's
 * report, and the member is OMITTED when the run produced none — that is the shape
 * {@link CommittedWrite.findings} declares optional, and the classifier-only pin depends on a
 * dimension that genuinely judged nothing rather than on an empty list that means the same thing.
 *
 * @param name - Which dimension this is.
 * @param record - The recorder to append to.
 * @param findings - What this dimension's own linter reported, in report order.
 * @returns A dimension satisfying the port, with no storage behind it.
 */
function recordingDimension(
  name: DimensionName,
  record: Recorder,
  findings: readonly LintResult[] = [],
): Dimension {
  const reported = findings.length === 0 ? {} : { findings };
  return {
    name,
    prepare: () => Promise.resolve({ unchanged: false, handle: { dimension: name } }),
    commit: (): Promise<CommittedWrite> => {
      record.commits.push(name);
      return Promise.resolve({ idempotencyKey: `${name}-key`, summary: `${name} committed`, ...reported });
    },
    discard: (): Promise<void> => {
      record.discards.push(name);
      return Promise.resolve();
    },
    forget: () => Promise.resolve(),
  };
}

/**
 * The input every case below ingests: one source, so only the report varies between cases.
 *
 * @returns A fresh input; a case that mutates it cannot reach another case.
 */
function ingestInput(): DimensionInput {
  return {
    source: "sources/fixture.md",
    title: "Fixture",
    document: "# Fixture\n",
    body: "Fixture\n",
  };
}

/** What an ingest's fixtures provide: the handle, the recorder, both doubles and their input. */
export interface IngestHarness {
  /** The recording handle to pass as the ingest's database. */
  readonly db: DatabaseHandle;
  /** What the handle and the dimensions recorded; read after the run, never during. */
  readonly record: Recorder;
  /** The two dimensions one ingest runs through, in the order the coordinator re-orders. */
  readonly dimensions: readonly Dimension[];
  /** The shared input. */
  readonly input: DimensionInput;
}

/**
 * One ingest's fixtures, fresh per case.
 *
 * @param reports - What each dimension's own run reportedly produced, by dimension name.
 * @returns The fixtures described by {@link IngestHarness}.
 */
export function harness(
  reports: Partial<Record<DimensionName, readonly LintResult[]>> = {},
): IngestHarness {
  const record: Recorder = { transactions: 0, commits: [], discards: [] };
  return {
    record,
    input: ingestInput(),
    db: recordingDatabase(record),
    dimensions: [
      recordingDimension("wiki", record, reports.wiki ?? []),
      recordingDimension("kg", record, reports.kg ?? []),
    ],
  };
}

/**
 * The observable effects of a run, as one value a case can assert on.
 *
 * Written as a summariser rather than as an assertion helper on purpose: the pin has to be able to
 * FAIL, so the `expect` stays in the case and this function stays a projection of what happened. One
 * `toEqual` over the whole record is also stricter than four separate matches — a new effect added
 * here is a mismatch in the cases that never asked for it.
 */
export interface IngestEffects {
  /** Dimensions that committed, in call order. */
  readonly commits: readonly DimensionName[];
  /** Dimensions that discarded, in call order. */
  readonly discards: readonly DimensionName[];
  /** How many transactions were opened, retries included. */
  readonly transactions: number;
  /** Per-dimension state, as the caller-facing report carries it. */
  readonly states: ReadonlyArray<DimensionRunReport["state"]>;
}

/**
 * Project a run's effects into the shape a case asserts on.
 *
 * @param record - What the handle and the doubles recorded.
 * @param outcome - The run, or a refusal's payload: both carry `dimensionRuns`.
 * @returns One comparable value: the commits, the discards, the transaction count and the states.
 */
export function effectsOf(
  record: Recorder,
  outcome: Pick<IngestOutcome, "dimensionRuns">,
): IngestEffects {
  return {
    commits: [...record.commits],
    discards: [...record.discards],
    transactions: record.transactions,
    states: outcome.dimensionRuns.map((run) => run.state),
  };
}
