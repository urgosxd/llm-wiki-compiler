/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/flip-certificate.ts
 * @description The flip certificate's COMPARISON half: freeze DIFFERENT THINGS PER POLICY CLASS, and
 * report every conflict by class so a failure is diagnostic on sight.
 *
 * ## Why the freeze is per class and not per column
 *
 * A frozen fixture cannot freeze a clock. Two captures of the same commit differ in wall time, so a
 * byte-exact expectation for an `event-clock` column is impossible — the only two ways to pretend
 * otherwise are to fail on the twelve clock columns or to quietly exclude them, and excluding them is
 * the narrowing this feature has refused all day. So the certificate freezes what each class can
 * actually hold, and the class is READ FROM `column-policy.ts` (`PolicyColumn.label`), never restated:
 *
 * - `folded-state` — exact value equality against the frozen capture;
 * - `event-clock` — **the RULE, not the value**: each clock must equal the `occurredAt` of the fact
 *   that dates it, checked against the replayed log's own timestamps ({@link auditClocks});
 * - `writer-constant` and `trigger-owned` — exact, because both are deterministic under replay;
 * - `ceases-to-be-stored` — NULL, expected NULL.
 *
 * ## Why two captures are compared to each other FIRST
 *
 * Before any expectation is frozen, two captures of the producing commit are compared with this same
 * comparator. If they disagree, the expectations are not stable, the non-determinism is the finding,
 * and freezing them would encode it as truth. It is the replay-twice discipline applied to the
 * fixture rather than to the projection ({@link describeNonDeterminism}).
 *
 * ## What this comparator deliberately does not do
 *
 * It does not know which commit it is comparing. `producedBy` is read off the captures and printed,
 * and the sentence the fixture carries ({@link CERTIFICATE_PROVENANCE}) is the only claim about
 * authority: the frozen rows are what the pre-flip code WROTE, never what it should have written.
 */
import { CLOCK_COLUMNS, COLUMN_POLICY } from "./column-policy.js";
import type { ColumnLabel, PolicyColumn, PolicyTable } from "./column-policy.js";
import { describeCapture } from "./flip-capture.js";
import type { CapturedCell, CapturedRow, CapturedTable, FlipCapture } from "./flip-capture.js";
import { applyStatedFact } from "./projector.js";
import { initialKgState } from "./state.js";
import type { KgEdgeState, KgGraphState, KgNodeState } from "./state.js";

/** How many conflicts one report quotes. The counts are exact; this bounds the reading. */
const QUOTED_CONFLICTS = 5;

/** Which version of the fixture this comparator expects: a shape guard, not a migration. */
export const CERTIFICATE_VERSION = 1;

/** The closing part of the edge key, so a record and a captured key can be compared as strings. */
function edgeTupleOf(edge: KgEdgeState): string {
  return [
    edge.from,
    edge.to,
    edge.type,
    edge.polarity ?? "",
    edge.modality ?? "",
  ].join("|");
}

/** One disagreement, carrying the class it belongs to so a failure names its kind. */
export interface CellConflict {
  readonly table: PolicyTable;
  readonly column: string;
  readonly policyClass: ColumnLabel;
  readonly key: string;
  /** What the frozen capture (or the rule) says, as text. */
  readonly expected: CapturedCell;
  /** What the observed capture holds, as text. */
  readonly observed: CapturedCell;
}

/** A row one capture holds and the other does not: a difference of membership, not of a cell. */
export interface RowConflict {
  readonly table: PolicyTable;
  readonly key: string;
  readonly side: "expected-only" | "observed-only";
}

/** One policy class, as the report counts it. */
export interface ClassTally {
  readonly label: ColumnLabel;
  /** How many columns of every table carry this class, from the policy. */
  readonly columns: number;
  /** How many cells were checked, by value or by rule. */
  readonly cells: number;
  /** How many of `cells` were checked as a RULE (`event-clock`) rather than against a frozen value. */
  readonly byRule: number;
  readonly conflicts: number;
}

/** What one comparison observed, class by class. */
export interface CertificateReport {
  /** The commit the expectations came from. */
  readonly producedBy: string;
  /** The commit the observed rows came from. */
  readonly comparedTo: string;
  readonly classes: readonly ClassTally[];
  readonly conflicts: readonly CellConflict[];
  readonly rowConflicts: readonly RowConflict[];
  readonly total: number;
}

/** The labels the report always prints, in declaration order, so a zero cannot hide by omission. */
const LABELS: readonly ColumnLabel[] = [
  "folded-state",
  "event-clock",
  "writer-constant",
  "trigger-owned",
  "ceases-to-be-stored",
];

/** The policy's own count of the columns one class declares. */
function declaredCount(label: ColumnLabel): number {
  return COLUMN_POLICY.reduce(
    (total, entry) => total + entry.columns.filter((column) => column.label === label).length,
    0,
  );
}

/** Every policy column of one table, with the table's key expression for the message. */
function columnsFor(table: PolicyTable): readonly PolicyColumn[] {
  return COLUMN_POLICY.find((entry) => entry.table === table)?.columns ?? [];
}

/** One captured table as an index, or a failure naming the table the capture omitted. */
function indexOf(capture: FlipCapture, table: PolicyTable): Map<string, CapturedRow> {
  const captured = capture.tables.find((candidate) => candidate.table === table);
  if (captured === undefined) {
    throw new Error(`the capture produced by ${capture.producedBy} omits the ${table} table`);
  }
  return new Map(captured.rows.map((row) => [row.key, row]));
}

/** Two instants, as the same instant? Renderings may differ (`+00` vs `Z`, precision), the instant not. */
function sameInstant(left: CapturedCell, right: CapturedCell): boolean {
  if (left === null || right === null) return left === right;
  const leftMs = Date.parse(left);
  const rightMs = Date.parse(right);
  return Number.isNaN(leftMs) || Number.isNaN(rightMs) ? left === right : leftMs === rightMs;
}

/** The fold of one capture's own log, from the log alone (`S29`'s instrument, at one Stack). */
export function foldCapture(capture: FlipCapture): KgGraphState {
  return capture.events.reduce(
    (state, event) =>
      applyStatedFact(state, {
        streamKey: event.streamKey,
        streamVersion: event.streamVersion,
        payload: event.payload,
        occurredAt: new Date(event.occurredAt),
      }),
    initialKgState(),
  );
}

/** The record one captured attribution row belongs to, from its subject's identity in the key. */
function subjectOf(
  state: KgGraphState,
  table: PolicyTable,
  key: string,
): KgNodeState | KgEdgeState | undefined {
  const [identity] = key.split("|");
  if (identity === undefined) return undefined;
  return table === "entity_source_documents"
    ? state.nodes.get(identity)
    : [...state.edges.values()].find((edge) => edgeTupleOf(edge) === identity);
}

/**
 * The clock the fold derives for one (row, column) pair, keyed by the policy's OWN `ClockFact`.
 *
 * The mapping from a `ClockFact` kind to the field that holds its instant is the whole of this
 * function: the policy says WHICH fact dates the column, `clock-projection.ts` records that fact's
 * instant on the record, and this reads it back. Nothing here restates which event dates what.
 *
 * @param state - The capture's own log, folded.
 * @param table - The policy table the row belongs to.
 * @param column - The clock column.
 * @param row - The captured row, whose key names the record.
 * @returns The instant the fold holds, or `null` while no fact dated the column.
 */
function foldedClock(
  state: KgGraphState,
  table: PolicyTable,
  column: string,
  row: CapturedRow,
): CapturedCell {
  const declared = CLOCK_COLUMNS.find(
    (candidate) => candidate.table === table && candidate.column === column,
  )?.clock;
  if (declared === undefined) return null;
  const subject = clockSubjectOf(state, table, row);
  if (subject === undefined) return null;
  switch (declared.kind) {
    case "birth":
      return subject.clocks?.bornAt ?? null;
    case "last-change":
      return subject.clocks?.changedAt ?? null;
    case "latest-mention":
      return subject.clocks?.mentionedAt ?? null;
    case "latest-classification":
      return subject.clocks?.classifiedAt ?? null;
    case "attribution": {
      const documentId = row.cells["document_id"] ?? null;
      return documentId === null ? null : subject.contributedAt?.get(documentId) ?? null;
    }
  }
}

/** The record a captured row's clocks belong to: the node, the edge, or the attribution's subject. */
function clockSubjectOf(
  state: KgGraphState,
  table: PolicyTable,
  row: CapturedRow,
): KgNodeState | KgEdgeState | undefined {
  if (table === "ontology_entities") return state.nodes.get(row.key);
  if (table === "ontology_relationships") {
    return [...state.edges.values()].find((candidate) => edgeTupleOf(candidate) === row.key);
  }
  return subjectOf(state, table, row.key);
}

/**
 * Audit one capture's `event-clock` cells against the RULE, using its own log's instants.
 *
 * This is the class the fixture cannot freeze as a value: each clock must equal the `occurredAt` of the
 * fact that dates it, so the expectation is computed by folding the capture's own events — the same
 * arms, over the same payloads and instants, that a rebuild uses.
 *
 * @param capture - The capture whose clocks are audited.
 * @returns One conflict per clock cell that does not match its dating fact.
 */
export function auditClocks(capture: FlipCapture): readonly CellConflict[] {
  const state = foldCapture(capture);
  const conflicts: CellConflict[] = [];
  for (const entry of COLUMN_POLICY) {
    const clocks = entry.columns.filter((column) => column.label === "event-clock");
    if (clocks.length === 0) continue;
    for (const table of capture.tables) {
      if (table.table !== entry.table) continue;
      for (const row of table.rows) {
        for (const column of clocks) {
          const observed = row.cells[column.column] ?? null;
          const expected = foldedClock(state, entry.table, column.column, row);
          if (sameInstant(expected, observed)) continue;
          conflicts.push({
            table: entry.table,
            column: column.column,
            policyClass: "event-clock",
            key: row.key,
            expected,
            observed,
          });
        }
      }
    }
  }
  return conflicts;
}

/** The cell comparison for one (row, column) pair, or `undefined` when the class is a rule. */
function valueConflict(
  table: PolicyTable,
  column: PolicyColumn,
  key: string,
  expected: CapturedRow,
  observed: CapturedRow,
): CellConflict | undefined {
  if (column.label === "event-clock") return undefined;
  const frozen = expected.cells[column.column] ?? null;
  const live = observed.cells[column.column] ?? null;
  // `ceases-to-be-stored` is the only class whose expectation is not the frozen value: the column is
  // written NULL by the writer and MUST rebuild as NULL, so a frozen non-NULL is itself the conflict.
  const wanted = column.label === "ceases-to-be-stored" ? null : frozen;
  if (wanted === live) return undefined;
  return { table, column: column.column, policyClass: column.label, key, expected: wanted, observed: live };
}

/** The rows one capture holds beyond the other's, in both directions. */
function rowConflictsOf(
  table: CapturedTable,
  expected: Map<string, CapturedRow>,
  observed: Map<string, CapturedRow>,
): readonly RowConflict[] {
  const missing = [...expected.keys()].filter((key) => !observed.has(key));
  const extra = [...observed.keys()].filter((key) => !expected.has(key));
  return [
    ...missing.map((key) => ({ table: table.table, key, side: "expected-only" as const })),
    ...extra.map((key) => ({ table: table.table, key, side: "observed-only" as const })),
  ];
}

/**
 * Compare an observed capture against a frozen one, class by class.
 *
 * @param expected - The frozen capture (or the first of a double capture).
 * @param observed - The capture measured against it.
 * @returns The report: one tally per policy class, every conflict quoting its class.
 */
export function compareCaptures(expected: FlipCapture, observed: FlipCapture): CertificateReport {
  const conflicts: CellConflict[] = [];
  const rowConflicts: RowConflict[] = [];
  const cells = new Map<ColumnLabel, number>();
  const byRule = new Map<ColumnLabel, number>();

  for (const table of expected.tables) {
    const frozenRows = indexOf(expected, table.table);
    const liveRows = indexOf(observed, table.table);
    rowConflicts.push(...rowConflictsOf(table, frozenRows, liveRows));
    for (const [key, frozenRow] of frozenRows) {
      const liveRow = liveRows.get(key);
      if (liveRow === undefined) continue;
      for (const column of columnsFor(table.table)) {
        if (column.label === "event-clock") {
          byRule.set(column.label, (byRule.get(column.label) ?? 0) + 1);
          continue;
        }
        cells.set(column.label, (cells.get(column.label) ?? 0) + 1);
        const conflict = valueConflict(table.table, column, key, frozenRow, liveRow);
        if (conflict !== undefined) conflicts.push(conflict);
      }
    }
  }

  const clockConflicts = auditClocks(observed);
  // The rule class is COUNTED as checked, not skipped: a clock cell that is audited by rule is a cell
  // the certificate did measure, and a report that dropped it would read as "not counted".
  cells.set("event-clock", (cells.get("event-clock") ?? 0) + clockConflicts.length);
  conflicts.push(...clockConflicts);

  const classes = LABELS.map((label) => ({
    label,
    columns: declaredCount(label),
    cells: cells.get(label) ?? 0,
    byRule: byRule.get(label) ?? 0,
    conflicts: conflicts.filter((conflict) => conflict.policyClass === label).length,
  }));
  return {
    producedBy: expected.producedBy,
    comparedTo: observed.producedBy,
    classes,
    conflicts,
    rowConflicts,
    total: conflicts.length + rowConflicts.length,
  };
}

/** One conflict as a line a reader can act on. */
function quoteConflict(conflict: CellConflict): string {
  const where = `${conflict.table}[${conflict.key}] ${conflict.column}`;
  return `${where} (${conflict.policyClass}): expected ${JSON.stringify(conflict.expected)}, observed ${JSON.stringify(conflict.observed)}`;
}

/**
 * The report as the evidence it is: the two commits, one line per policy class, then the conflicts.
 *
 * @param report - What {@link compareCaptures} observed.
 * @returns A readable, multi-line report.
 */
export function describeReport(report: CertificateReport): string {
  const header =
    `certificate: produced_by=${report.producedBy} compared_to=${report.comparedTo} ` +
    `total=${String(report.total)}`;
  const classes = report.classes.map(
    (tally) =>
      `  ${tally.label}: columns=${String(tally.columns)} cells=${String(tally.cells)} ` +
      `by_rule=${String(tally.byRule)} conflicts=${String(tally.conflicts)}`,
  );
  const rows = report.rowConflicts
    .slice(0, QUOTED_CONFLICTS)
    .map((row) => `  ${row.table}[${row.key}]: ${row.side}`);
  const quoted = report.conflicts.slice(0, QUOTED_CONFLICTS).map((conflict) => `  ${quoteConflict(conflict)}`);
  return [header, ...classes, ...rows, ...quoted].join("\n");
}

/**
 * Frame one comparison as a NON-DETERMINISM finding, which is what a double capture's disagreement is.
 *
 * @param first - The first capture.
 * @param second - The second capture of the SAME commit and the SAME estate.
 * @returns The finding, quoting both summaries and the report.
 */
export function describeNonDeterminism(first: FlipCapture, second: FlipCapture): string {
  const report = compareCaptures(first, second);
  return [
    `non-determinism of the producing commit ${first.producedBy}: two captures of one estate disagree, ` +
      "so the expectations are not stable and the fixture is NOT frozen",
    describeCapture(first),
    describeCapture(second),
    describeReport(report),
  ].join("\n");
}

/** A structural read of one frozen fixture: the shape is ours, and a wrong one must fail loudly. */
function asCapture(value: unknown): FlipCapture {
  if (typeof value !== "object" || value === null) throw new Error("the certificate fixture is not an object");
  const candidate = value as Partial<Record<keyof FlipCapture, unknown>>;
  if (typeof candidate.producedBy !== "string") throw new Error("the fixture names no produced_by");
  if (typeof candidate.provenance !== "string") throw new Error("the fixture carries no provenance sentence");
  if (!Array.isArray(candidate.events)) throw new Error("the fixture carries no events");
  if (!Array.isArray(candidate.tables) || candidate.tables.length !== COLUMN_POLICY.length) {
    throw new Error(`the fixture must carry all ${String(COLUMN_POLICY.length)} policy tables`);
  }
  return value as FlipCapture;
}

/**
 * Read a frozen certificate from its fixture text.
 *
 * @param text - The fixture's contents.
 * @returns The capture the fixture holds.
 * @throws {Error} When the fixture does not have the shape this comparator reads.
 */
export function readCertificate(text: string): FlipCapture {
  const parsed: unknown = JSON.parse(text);
  return asCapture(parsed);
}
