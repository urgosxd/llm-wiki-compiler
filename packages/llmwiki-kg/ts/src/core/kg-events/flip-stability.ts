/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/flip-stability.ts
 * @description The double-capture STABILITY TEST, with a classified exception instead of a total.
 *
 * ## Why a total is the wrong shape, and the amendment that replaced it
 *
 * The first rule was "freeze only if the two captures agree, `total=0`". It would have made the
 * certificate unfreezable by construction: the pre-flip writer stamped several columns with wall clock
 * (`now()`, or a `default now()`), so two pre-flip captures DIFFER on those columns and the comparison
 * can never be zero — the very finding the certificate exists to capture would block it.
 *
 * The corrected rule, as ruled: a disagreement on a column whose PRE-FLIP WRITER IS WALL-CLOCK STAMPED is
 * EXPECTED, and is itself the evidence that the column's value was never reproducible — which is exactly
 * why the flip re-dates it. It is recorded as a MEANING-CHANGE finding, per column, with both values, and
 * the freeze proceeds. A disagreement on ANY OTHER column is real non-determinism: do not freeze, report,
 * investigate. **No column is exempted silently**: {@link PRE_FLIP_WALL_CLOCK_COLUMNS} is the whole
 * exemption set, each entry names the write that stamped it, and {@link StabilityVerdict.exemptColumns}
 * reports every one of them with its class.
 *
 * ## The asymmetry that makes this coherent
 *
 * After the flip the projection writes such an instant ONCE and only while it is NULL
 * (`live-projection.ts`: `… where detached_at is null`), so the post-flip side is stable BY
 * CONSTRUCTION; the pre-flip side re-stamped `now()` on every write, so it differs. That is why the same
 * column is exempt on one side of the certificate and compared by value on the other.
 */
import { CLOCK_COLUMNS } from "./column-policy.js";
import type { ColumnLabel, PolicyTable } from "./column-policy.js";
import { auditClocks, compareCaptures } from "./flip-certificate.js";
import type { CellConflict } from "./flip-certificate.js";
import type { CapturedCell, FlipCapture } from "./flip-capture.js";

/** One column whose pre-flip value was wall time, and the write that stamped it. */
export interface WallClockStamp {
  readonly table: PolicyTable;
  readonly column: string;
  readonly stampedBy: string;
}

/** The two `folded-state` instants the pre-flip closure overwrote on every attempt. */
const DETACHED_AT: readonly WallClockStamp[] = [
  {
    table: "entity_source_documents",
    column: "detached_at",
    stampedBy: "`set detached_at = now()`, attribution-detach.ts at bc5920ff (closeNodeAttributions)",
  },
  {
    table: "relationship_source_documents",
    column: "detached_at",
    stampedBy: "`set detached_at = now()`, attribution-detach.ts at bc5920ff (closeEdgeAttributions)",
  },
];

/**
 * Every column the pre-flip write path stamped with wall clock, with the evidence per cause.
 *
 * Read off `git show bc5920ff:`, not assumed: the twelve `event-clock` columns come from a
 * `default now()` on the column plus, for the change clocks, an explicit `now()` in the UPDATE
 * (`document-consolidation.ts:264-265` for `last_seen_at`/`updated_at`,
 * `persist-classification.ts:221-222` and `:277-278` for `jev_classified_at`/`classification_updated_at`).
 * The two `detached_at` columns are the entries above. Nothing else the policy declares was wall stamped:
 * every other value came from the assertion, so a disagreement there is real non-determinism.
 */
export const PRE_FLIP_WALL_CLOCK_COLUMNS: readonly WallClockStamp[] = [
  ...CLOCK_COLUMNS.map((column) => ({
    table: column.table,
    column: column.column,
    stampedBy: "`default now()` on the column, and an explicit `now()` for the change clocks (bc5920ff)",
  })),
  ...DETACHED_AT,
];

/** One exempted column that DID differ, with both captures' values at a bounded sample of keys. */
export interface MeaningChange {
  readonly table: PolicyTable;
  readonly column: string;
  readonly policyClass: ColumnLabel;
  /** How many keys differed, exactly; `sample` is bounded. */
  readonly keys: number;
  readonly sample: readonly { readonly key: string; readonly first: CapturedCell; readonly second: CapturedCell }[];
}

/** One exempted column, whether or not it differed, so no exclusion is silent. */
export interface ExemptColumn {
  readonly table: PolicyTable;
  readonly column: string;
  readonly policyClass: ColumnLabel;
  readonly stampedBy: string;
  readonly differed: boolean;
}

/** Whether two captures of one estate may be frozen, and why. */
export interface StabilityVerdict {
  /** TRUE only when nothing outside the wall-clock class disagreed. */
  readonly freezable: boolean;
  /** Every exempted column, with its class and the write that stamped it. */
  readonly exemptColumns: readonly ExemptColumn[];
  /** The expected disagreements: a meaning change per column, with both values. */
  readonly meaningChanges: readonly MeaningChange[];
  /** The unexpected ones: real non-determinism, each quoted with its class. */
  readonly nonDeterminism: readonly CellConflict[];
  /** Rows one capture holds and the other does not: never exempt, always real. */
  readonly rowConflicts: readonly { readonly table: PolicyTable; readonly key: string; readonly side: string }[];
}

/** How many differing keys one meaning change quotes. The count is exact. */
const SAMPLE_KEYS = 3;

/** Is this column one the pre-flip writer stamped with wall clock? */
export function isWallClockStamped(table: PolicyTable, column: string): boolean {
  return PRE_FLIP_WALL_CLOCK_COLUMNS.some(
    (stamp) => stamp.table === table && stamp.column === column,
  );
}

/** One column's label, read from the policy rather than restated. */
function labelOf(table: PolicyTable, column: string): ColumnLabel {
  const entry = CLOCK_COLUMNS.find((candidate) => candidate.table === table && candidate.column === column);
  if (entry !== undefined) return "event-clock";
  // The two `detached_at` columns are the only folded-state members of the exemption set, and S34f says
  // they stay `folded-state` — a mismatch here would mean the policy moved and this module must follow.
  if (column === "detached_at") return "folded-state";
  throw new Error(`the wall-clock set names "${table}.${column}", which the policy does not classify`);
}

/** One cell of one capture, as the wire keeps it. */
function cellOf(capture: FlipCapture, table: PolicyTable, column: string, key: string): CapturedCell {
  const captured = capture.tables.find((candidate) => candidate.table === table);
  const row = captured?.rows.find((candidate) => candidate.key === key);
  return row?.cells[column] ?? null;
}

/** Group the exempted conflicts per column, quoting both values at a bounded sample of keys. */
function meaningChangesOf(
  conflicts: readonly CellConflict[],
  first: FlipCapture,
  second: FlipCapture,
): readonly MeaningChange[] {
  const seen = new Map<string, CellConflict[]>();
  for (const conflict of conflicts) {
    const id = `${conflict.table}|${conflict.column}`;
    seen.set(id, [...(seen.get(id) ?? []), conflict]);
  }
  return [...seen.entries()].map(([id, group]) => {
    const head = group[0];
    if (head === undefined) throw new Error(`the exemption set lost "${id}"`);
    return {
      table: head.table,
      column: head.column,
      policyClass: labelOf(head.table, head.column),
      keys: group.length,
      sample: group.slice(0, SAMPLE_KEYS).map((conflict) => ({
        key: conflict.key,
        first: cellOf(first, conflict.table, conflict.column, conflict.key),
        second: cellOf(second, conflict.table, conflict.column, conflict.key),
      })),
    };
  });
}

/**
 * Compare two captures of ONE estate as a stability test: may they be frozen?
 *
 * Both directions are audited — the value classes against each other, and EACH capture's clocks against
 * its own log — because a pre-flip capture can disagree with its own log on the clock class (that is the
 * wall-clock stamp), and that disagreement has to be seen before it is exempted.
 *
 * @param first - One capture of the estate.
 * @param second - Another capture of the same estate, same commit.
 * @returns The verdict: freezable, the expected meaning changes, and any real non-determinism.
 */
export function stabilityOf(first: FlipCapture, second: FlipCapture): StabilityVerdict {
  const forward = compareCaptures(first, second);
  const conflicts: readonly CellConflict[] = [...forward.conflicts, ...auditClocks(first)];
  const nonDeterminism = conflicts.filter((conflict) => !isWallClockStamped(conflict.table, conflict.column));
  const meaningChanges = meaningChangesOf(
    conflicts.filter((conflict) => isWallClockStamped(conflict.table, conflict.column)),
    first,
    second,
  );
  const differing = new Set(
    conflicts
      .filter((conflict) => isWallClockStamped(conflict.table, conflict.column))
      .map((conflict) => `${conflict.table}|${conflict.column}`),
  );
  const exemptColumns = PRE_FLIP_WALL_CLOCK_COLUMNS.map((stamp) => ({
    table: stamp.table,
    column: stamp.column,
    policyClass: labelOf(stamp.table, stamp.column),
    stampedBy: stamp.stampedBy,
    differed: differing.has(`${stamp.table}|${stamp.column}`),
  }));
  return {
    freezable: nonDeterminism.length === 0 && forward.rowConflicts.length === 0,
    exemptColumns,
    meaningChanges,
    nonDeterminism,
    rowConflicts: forward.rowConflicts,
  };
}

/**
 * The verdict as the record it is: the decision, every exempted column, and both values per change.
 *
 * @param verdict - What {@link stabilityOf} observed.
 * @returns A readable, multi-line report.
 */
export function describeStability(verdict: StabilityVerdict): string {
  const head = `stability: freezable=${String(verdict.freezable)} exempt=${String(verdict.exemptColumns.length)} meaning_changes=${String(verdict.meaningChanges.length)} non_determinism=${String(verdict.nonDeterminism.length)}`;
  const exempt = verdict.exemptColumns.map(
    (column) =>
      `  exempt ${column.table}.${column.column} (${column.policyClass}) differed=${String(column.differed)} — ${column.stampedBy}`,
  );
  const changes = verdict.meaningChanges.map(
    (change) =>
      `  meaning change ${change.table}.${change.column} (${change.policyClass}) keys=${String(change.keys)} ` +
      change.sample
        .map((entry) => `[${entry.key}] first=${JSON.stringify(entry.first)} second=${JSON.stringify(entry.second)}`)
        .join(" "),
  );
  const real = verdict.nonDeterminism.map(
    (conflict) =>
      `  NON-DETERMINISM ${conflict.table}[${conflict.key}].${conflict.column} (${conflict.policyClass}): ` +
      `first=${JSON.stringify(conflict.expected)} second=${JSON.stringify(conflict.observed)}`,
  );
  const rows = verdict.rowConflicts.map((row) => `  NON-DETERMINISM ${row.table}[${row.key}]: ${row.side}`);
  return [head, ...exempt, ...changes, ...real, ...rows].join("\n");
}

/**
 * The stamp set, validated against the policy: every entry must name a column the policy classifies.
 *
 * Called by the stability case before it freezes anything, so a column that moved classes cannot stay in
 * this set by inertia — the module fails by name instead of exempting a column it no longer understands.
 *
 * @returns Nothing; throws when the set and the policy disagree.
 */
export function assertStampsAreDeclared(): void {
  for (const stamp of PRE_FLIP_WALL_CLOCK_COLUMNS) labelOf(stamp.table, stamp.column);
}
