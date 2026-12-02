/**
 * @file test/vendor/force-observation.ts
 * @description The one line a billed vendor run prints about the FORCE its extraction stated, built
 * by a pure function so it can be tested without spending a single call.
 *
 * ## Why this exists, as measured
 *
 * `grep -icE 'polarity|modality|asserted|prohibited' /tmp/vendor-e2e-6.log` → `0`. The force exists on
 * the stored row and on `ExtractionResult.relationships` (`polarity`/`modality` are fields
 * `extractGraphFromChunks` fills), but NOTHING printed it, so "did the model declare a force" was
 * unanswerable from a run that had already been paid for — the third time this session paid for a
 * fact and kept none of it in the log (the counters after the assertions, then the refusal's cause,
 * now the force).
 *
 * ## What this module is NOT
 *
 * It asserts nothing and it pins nothing. It is the same kind of artefact the lane's other
 * observations are: a printed fact, written before any assertion, so a red run still leaves in the
 * log what the run actually produced. The tier a model answers is a model's opinion on the day, and
 * whether a model states a force at all is exactly as unstable — so this is REPORTED and never
 * expected.
 *
 * ## Why a separate module
 *
 * The lane file is a billed, database-backed suite; importing it to reach the builder would drag a
 * Postgres harness and the whole pipeline into a unit test. The builder is pure — a list of
 * relationships in, one string out — so it lives where a test in the default tier can reach it with
 * no provider, no container and no credential.
 */

/**
 * The part of one extracted relationship this observation reads.
 *
 * Both members are OPTIONAL and that absence is meaningful: `ExtractionResult.relationships` states a
 * force exactly when it states both halves, so a row carrying one and not the other is a row that
 * states nothing this line can report.
 */
export interface StatedForce {
  /** The modality half of the force, when the extraction declared one. */
  readonly modality?: string | undefined;
  /** The polarity half of the force, when the extraction declared one. */
  readonly polarity?: string | undefined;
}

/** What one extraction result's relationships say about force, as counts and pairs. */
export interface ForceObservation {
  /** How many relationships stated a complete force (`modality` AND `polarity`). */
  readonly declared: number;
  /** How many relationships the extraction returned, force-stating or not. */
  readonly total: number;
  /** Every distinct `modality:polarity` pair seen, in code-unit order. */
  readonly modes: readonly string[];
}

/**
 * Count the relationships that state a force and collect the distinct pairs they name.
 *
 * A pair is counted ONCE however many relationships name it: the question is "which forces did this
 * extraction use", not "how often". Order is code unit, never `localeCompare`, so two runs that saw
 * the same pairs print the same line on every host.
 *
 * @param relationships - The relationships one extraction result carries.
 * @returns The declared count, the total, and the distinct pairs in code-unit order.
 */
export function statedForceOf(relationships: readonly StatedForce[]): ForceObservation {
  const modes = new Set<string>();
  for (const relationship of relationships) {
    const { modality, polarity } = relationship;
    if (modality === undefined || polarity === undefined) continue;
    modes.add(`${modality}:${polarity}`);
  }
  return {
    declared: relationships.filter(
      (relationship) => relationship.modality !== undefined && relationship.polarity !== undefined,
    ).length,
    total: relationships.length,
    modes: [...modes].sort(),
  };
}

/**
 * The line the lane prints beside its counters: the rendered {@link statedForceOf}.
 *
 * `modes=none` is written rather than left empty, for the reason the lane writes `tiers none`: an
 * empty space in a log reads as a truncation, and a reader cannot tell "no force was declared" from
 * "the line was cut".
 *
 * @param relationships - The relationships one extraction result carries.
 * @returns The rendered line, without the lane's `[vendor-e2e] <arm> #<n>:` prefix.
 */
export function statedForceLine(relationships: readonly StatedForce[]): string {
  const { declared, total, modes } = statedForceOf(relationships);
  return `force declared=${String(declared)}/${String(total)} modes=${modes.join(",") || "none"}`;
}
