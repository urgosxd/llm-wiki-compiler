/**
 * @file src/dimensions/ingest-failure.ts
 * @description The one structured line a rolled-back ingest leaves on stderr.
 *
 * Split out of the coordinator when that file reached its size ceiling, along a seam the concept
 * already had: this is the run's obituary, written after every transaction is gone, and it needs
 * nothing from the transaction machinery that produced the failure.
 */
import type { DimensionInput, DimensionName } from "./types.js";

/** The event name an operator greps for. */
const INGEST_FAILED_EVENT = "ingest_failed";

/** Attempts one transaction gets before the run is reported failed. */
const MAX_TX_ATTEMPTS = 2;

/**
 * Report a rolled-back ingest as ONE structured line on stderr.
 *
 * This replaces the `failed` outbox row, which was written after the rollback for
 * exactly this purpose and then read by nobody. The same facts go to stderr as one
 * JSON object per line so an operator can grep for the source that never appeared.
 *
 * Must not throw: the caller is already handling the real failure, and replacing it
 * with a logging error would hide the cause. A line that cannot be written costs
 * the diagnostic, not the error.
 *
 * @param input - Source identity the dimensions were given.
 * @param runs - Dimensions this ingest attempted, in commit order.
 * @param reason - The last attempt's error message.
 */
export function reportIngestFailure(
  input: DimensionInput,
  runs: readonly { readonly dimension: { readonly name: DimensionName } }[],
  reason: string,
): void {
  const line = JSON.stringify({
    event: INGEST_FAILED_EVENT,
    outcome: "failed",
    source: input.source,
    dimensions: runs.map((run) => run.dimension.name),
    attempts: MAX_TX_ATTEMPTS,
    error: reason,
  });
  try {
    process.stderr.write(`${line}\n`);
  } catch {
    // Intentionally swallowed; see the doc comment.
  }
}

