/**
 * @file packages/api/src/parity/openapi-ingest/report.ts
 * @description Turning many small checks into ONE aggregated failure, so a run reports the
 * whole list of offenders instead of the first one and a reader does not need five runs to
 * learn five things.
 *
 * WHY THIS IS A HELPER AND NOT AN `expect` INSIDE A LOOP. An assertion inside a loop stops at
 * the first offender, which is precisely the shape that lets a second drift hide behind the
 * first. Every pin in this directory therefore collects, then asserts once on the list, and
 * the message names the JSON pointer or the (method, path) pair of each offender.
 *
 * Unit tier: pure functions over values already in memory.
 */

/**
 * Run one check and report its failure as a message, or nothing when it holds.
 *
 * @param check - The check, which signals failure by throwing.
 * @returns A single-element list with the failure message, or an empty list.
 */
export function failureOf(check: () => void): readonly string[] {
  try {
    check();
    return [];
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
}
