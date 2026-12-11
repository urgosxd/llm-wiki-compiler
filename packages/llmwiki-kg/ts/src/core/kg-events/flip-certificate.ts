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
 * - `writer-constant` — exact, because it is deterministic under replay;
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

/** One conflict the artifact EXCUSES, with the reason it recorded for doing so. */
export interface ExcusedConflict {
  readonly conflict: CellConflict;
  readonly reason: string;
}

/** What one comparison observed, class by class. */
export interface CertificateReport {
  /** The commit the expectations came from. */
  readonly producedBy: string;
  /** The commit the observed rows came from. */
  readonly comparedTo: string;
  readonly classes: readonly ClassTally[];
  /** The real disagreements: everything the artifact did NOT excuse. */
  readonly conflicts: readonly CellConflict[];
  /** The conflicts the frozen artifact excuses, each with the reason it recorded. */
  readonly excused: readonly ExcusedConflict[];
  readonly rowConflicts: readonly RowConflict[];
  /** Disagreements plus row conflicts. An excused conflict is not a disagreement. */
  readonly total: number;
}

/** The labels the report always prints, in declaration order, so a zero cannot hide by omission. */
const LABELS: readonly ColumnLabel[] = [
  "folded-state",
  "event-clock",
  "writer-constant",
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

/**
 * The record one captured ATTRIBUTION row belongs to, from the subject part of its key.
 *
 * The key is `(subject, document_hash)`, so the subject is the key MINUS its last component — and WHAT
 * that subject is differs per surface (an identity key, or the five-component tuple). Splitting at the
 * FIRST pipe resolved the node case and never the edge case, so all six
 * `relationship_source_documents.contributed_at` cells were audited against a record that does not
 * exist, reported as conflicts and then EXCUSED as `event-clock` meaning changes. Found by the scratch
 * replay; fixed here so the class is measured rather than excused.
 *
 * @param state - The capture's own log, folded.
 * @param table - The attribution table the row belongs to.
 * @param key - The captured row's key.
 * @returns The subject record, or `undefined` when the key names none.
 */
function subjectOf(
  state: KgGraphState,
  table: PolicyTable,
  key: string,
): KgNodeState | KgEdgeState | undefined {
  const separator = key.lastIndexOf("|");
  if (separator <= 0) return undefined;
  const subject = key.slice(0, separator);
  return table === "entity_source_documents"
    ? state.nodes.get(subject)
    : [...state.edges.values()].find((edge) => edgeTupleOf(edge) === subject);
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

/**
 * The columns whose value is a ROW ID THE LOG STATES, so they are audited by RULE and never by value.
 *
 * `id` is a stated fact (`S26`: the command layer mints it and the birth event names it), and the mint
 * is `randomUUID()` (`declared-ids.ts`: `declaredRowId(): return randomUUID()`), with the write path
 * reusing an existing row's id rather than accepting one (`document-consolidation.ts:473` / `:871`).
 * So two runs of the same corpus mint DIFFERENT ids while each log states its own: comparing them by
 * value across runs would demand a reproducibility the mint never had, and excluding them would drop
 * the one column every foreign key points at. The rule is the only measurement that is both possible
 * and total — **the row must carry the id its OWN log declares**, which is exactly the fidelity the
 * projection has to reproduce. This is not an exemption: every id is checked.
 */
const STATED_ID_COLUMNS: ReadonlySet<string> = new Set([
  "id",
  "entity_id",
  "relationship_id",
  "from_entity_id",
  "to_entity_id",
  "document_id",
]);

/** The edge identity a captured key or an event states, in the key's own component order. */
function edgeIdentityOf(payload: { from?: unknown; to?: unknown; type?: unknown; polarity?: unknown; modality?: unknown }): string {
  const text = (value: unknown): string => (typeof value === "string" ? value : "");
  return [text(payload.from), text(payload.to), text(payload.type), text(payload.polarity), text(payload.modality)].join("|");
}

/**
 * The document ids the capture's OWN log states for each subject, keyed by the subject's identity.
 *
 * Read off the events rather than off a fold field, so the rule does not inherit a second definition of
 * "attributed": every event that names a `documentId` alongside a subject states that document for it.
 *
 * @param capture - The capture whose log is read.
 * @returns One entry per subject identity the log attributed documents to.
 */
function statedDocuments(capture: FlipCapture): Map<string, Set<string>> {
  const stated = new Map<string, Set<string>>();
  const add = (identity: string, documentId: string): void => {
    stated.set(identity, (stated.get(identity) ?? new Set<string>()).add(documentId));
  };
  for (const event of capture.events) {
    const payload = event.payload as unknown as Record<string, unknown>;
    const documentId = typeof payload["documentId"] === "string" ? payload["documentId"] : undefined;
    if (documentId === undefined) continue;
    const identityKey = typeof payload["identityKey"] === "string" ? payload["identityKey"] : undefined;
    // `DocumentAttached` / `DocumentDetached` state a `subject`; the node and edge events state the
    // subject structurally. Both forms are the log saying WHICH document contributed to WHOM.
    const subject = typeof payload["subject"] === "string" ? payload["subject"] : undefined;
    if (subject !== undefined) add(subject, documentId);
    if (identityKey !== undefined) add(identityKey, documentId);
    if (payload["from"] !== undefined) add(edgeIdentityOf(payload), documentId);
  }
  return stated;
}

/** The identity a captured attribution key belongs to: the longest stated identity that prefixes it. */
function subjectIdentityOf(stated: Map<string, Set<string>>, key: string): string | undefined {
  let match: string | undefined;
  for (const identity of stated.keys()) {
    if (key === identity || key.startsWith(`${identity}|`)) {
      if (match === undefined || identity.length > match.length) match = identity;
    }
  }
  return match;
}

/**
 * The row ids the capture's OWN log declares, per subject identity, read off the birth events.
 *
 * Read from the EVENTS rather than from the fold's state on purpose: the log is what the projection
 * has to reproduce, and a fold arm that dropped a birth id would otherwise make the rule compare a
 * row against a `null` the log never stated. The declaration is the fact; the fold is one reader of it.
 *
 * @param capture - The capture whose log is read.
 * @returns The declared id per node identity and per edge identity.
 */
function declaredIds(capture: FlipCapture): {
  readonly nodes: ReadonlyMap<string, string>;
  readonly edges: ReadonlyMap<string, string>;
} {
  const nodes = new Map<string, string>();
  const edges = new Map<string, string>();
  for (const event of capture.events) {
    const payload = event.payload as unknown as Record<string, unknown>;
    const id = typeof payload["id"] === "string" ? payload["id"] : undefined;
    if (id === undefined) continue;
    const identityKey = typeof payload["identityKey"] === "string" ? payload["identityKey"] : undefined;
    if (payload["eventType"] === "NodeDeclared" && identityKey !== undefined) nodes.set(identityKey, id);
    if (payload["eventType"] === "EdgeDeclared") edges.set(edgeIdentityOf(payload), id);
  }
  return { nodes, edges };
}

/**
 * Audit every STATED-ID cell against the id the capture's own log declares.
 *
 * Every id column is measured — none is excluded. The value cannot be compared ACROSS runs, because
 * `declaredRowId()` is `randomUUID()` and the write path accepts no caller id, so the comparison the
 * certificate can make is the one the flip owes: **the row carries exactly the id its own log states**.
 *
 * @param capture - The capture whose ids are audited.
 * @returns One conflict per id cell that is not what its own log states.
 */
export function auditStatedIds(capture: FlipCapture): readonly CellConflict[] {
  const declared = declaredIds(capture);
  const stated = statedDocuments(capture);
  const conflicts: CellConflict[] = [];
  const push = (table: PolicyTable, column: string, key: string, expected: CapturedCell, observed: CapturedCell): void => {
    if (expected === observed) return;
    conflicts.push({ table, column, policyClass: "folded-state", key, expected, observed });
  };
  for (const table of capture.tables) {
    for (const row of table.rows) {
      const edge = [...declared.edges.keys()].find((identity) => identity === row.key);
      if (table.table === "ontology_entities") {
        push(table.table, "id", row.key, declared.nodes.get(row.key) ?? null, row.cells["id"] ?? null);
        continue;
      }
      if (table.table === "ontology_relationships") {
        push(table.table, "id", row.key, declared.edges.get(row.key) ?? null, row.cells["id"] ?? null);
        const [from, to] = row.key.split("|");
        push(table.table, "from_entity_id", row.key, declared.nodes.get(from ?? "") ?? null, row.cells["from_entity_id"] ?? null);
        push(table.table, "to_entity_id", row.key, declared.nodes.get(to ?? "") ?? null, row.cells["to_entity_id"] ?? null);
        void edge;
        continue;
      }
      // Attribution: the subject's identity is named by the key, so the FK is the id the log declared
      // for that subject — and the document must be one the log attributes to it.
      const identity = subjectIdentityOf(stated, row.key);
      push(table.table, "entity_id", row.key, declared.nodes.get(identity ?? "") ?? null, row.cells["entity_id"] ?? null);
      push(table.table, "relationship_id", row.key, declared.edges.get(identity ?? "") ?? null, row.cells["relationship_id"] ?? null);
      const observedDocument = row.cells["document_id"] ?? null;
      const known = identity === undefined ? undefined : stated.get(identity);
      const isStated = known !== undefined && observedDocument !== null && known.has(observedDocument);
      push(table.table, "document_id", row.key, isStated ? observedDocument : null, observedDocument);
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
  // A stated id is a rule, not a value: `auditStatedIds` measures it against the capture's own log.
  if (STATED_ID_COLUMNS.has(column.column)) return undefined;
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
 * The reason the frozen artifact records for excusing this conflict, or `undefined` when it excuses none.
 *
 * The exemption is READ FROM THE ARTIFACT's own `exemptions` block — never from a list in this file —
 * and it FAILS CLOSED on three conditions, because an artifact must never outvote the policy:
 *
 * 1. the fixture declares `(table, column)` exempt;
 * 2. the class the declaration was frozen under still EQUALS the class `column-policy.ts` states today,
 *    and equals the class of this conflict (a moved class makes the declaration stale, not wrong);
 * 3. a reason is recorded, because an exemption nobody justified is a disagreement.
 *
 * Anything else returns `undefined` and the conflict stays a disagreement.
 *
 * @param expected - The frozen artifact, whose declarations are the only source of exemptions.
 * @param conflict - The conflict being considered.
 * @returns The recorded reason, or `undefined` when nothing excuses it.
 */
function excuseReason(expected: FlipCapture, conflict: CellConflict): string | undefined {
  const declared = (expected.exemptions ?? []).find(
    (entry) => entry.table === conflict.table && entry.column === conflict.column,
  );
  if (declared === undefined) return undefined;
  const today = columnsFor(conflict.table).find((column) => column.column === conflict.column)?.label;
  if (today === undefined || declared.policyClass !== today) return undefined;
  if (declared.policyClass !== conflict.policyClass) return undefined;
  const reason = declared.reason.trim();
  return reason === "" ? undefined : reason;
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
  const tableCells = new Map<PolicyTable, number>();

  for (const table of expected.tables) {
    const frozenRows = indexOf(expected, table.table);
    const liveRows = indexOf(observed, table.table);
    rowConflicts.push(...rowConflictsOf(table, frozenRows, liveRows));
    let compared = 0;
    for (const [key, frozenRow] of frozenRows) {
      const liveRow = liveRows.get(key);
      if (liveRow === undefined) continue;
      for (const column of columnsFor(table.table)) {
        if (column.label === "event-clock" || STATED_ID_COLUMNS.has(column.column)) {
          byRule.set(column.label, (byRule.get(column.label) ?? 0) + 1);
          compared += 1;
          continue;
        }
        cells.set(column.label, (cells.get(column.label) ?? 0) + 1);
        compared += 1;
        const conflict = valueConflict(table.table, column, key, frozenRow, liveRow);
        if (conflict !== undefined) conflicts.push(conflict);
      }
    }
    tableCells.set(table.table, compared);
  }

  const clockConflicts = auditClocks(observed);
  const idConflicts = auditStatedIds(observed);
  // The rule classes are COUNTED as checked, and counted by the POPULATION they audited — not by how
  // many of them disagreed. The earlier report counted the conflicts, which made a class look measured
  // precisely when it was unreadable.
  cells.set("event-clock", (cells.get("event-clock") ?? 0) + (byRule.get("event-clock") ?? 0));
  cells.set("folded-state", (cells.get("folded-state") ?? 0) + (byRule.get("folded-state") ?? 0));
  conflicts.push(...clockConflicts, ...idConflicts);

  // The artifact's own declaration decides, and only after the policy has been consulted: a column it
  // excuses with a class the policy no longer states is NOT excused. `conflicts` becomes the real
  // disagreements, so `total` can no longer be read as agreement the instrument did not measure.
  const excused: ExcusedConflict[] = [];
  const disagreements: CellConflict[] = [];
  for (const conflict of conflicts) {
    const reason = excuseReason(expected, conflict);
    if (reason === undefined) disagreements.push(conflict);
    else excused.push({ conflict, reason });
  }

  const classes = LABELS.map((label) => ({
    label,
    columns: declaredCount(label),
    cells: cells.get(label) ?? 0,
    byRule: byRule.get(label) ?? 0,
    conflicts: disagreements.filter((conflict) => conflict.policyClass === label).length,
  }));

  assertPopulated([...tableCells.entries()], classes);

  return {
    producedBy: expected.producedBy,
    comparedTo: observed.producedBy,
    classes,
    conflicts: disagreements,
    excused,
    rowConflicts,
    total: disagreements.length + rowConflicts.length,
  };
}

/**
 * RED ON AN EMPTY POPULATION — a zero is a failure, never a clean result.
 *
 * This is `fallow:ci` comparing zero files and calling it clean, in a new place: a table whose keys
 * never joined, or a class whose columns were never read, reports `conflicts=0` and reads as agreement
 * while asserting nothing. So the instrument refuses to describe a comparison that measured nothing,
 * and NAMES what contributed nothing — a table, or a declared class.
 *
 * @param tables - The cells compared per policy table.
 * @param classes - The per-class tallies, as the report will print them.
 * @throws {Error} When a table or a declared class compared zero cells.
 */
function assertPopulated(
  tables: readonly (readonly [PolicyTable, number])[],
  classes: readonly ClassTally[],
): void {
  const emptyTables = tables.filter(([, compared]) => compared === 0).map(([table]) => table);
  if (emptyTables.length > 0) {
    throw new Error(
      `empty population: ${emptyTables.join(", ")} compared ZERO cells, so this comparison measured ` +
        "nothing for that table — a zero here is a red, not a clean result (the key never joined, or the " +
        "capture is empty). Refusing to report agreement it did not measure",
    );
  }
  const emptyClasses = classes.filter((tally) => tally.cells === 0).map((tally) => tally.label);
  if (emptyClasses.length > 0) {
    throw new Error(
      `empty population: class ${emptyClasses.join(", ")} compared ZERO cells, so a declared class was ` +
        "never read — a zero here is a red, not a clean result. Refusing to report agreement it did not measure",
    );
  }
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
    `total=${String(report.total)} excused=${String(report.excused.length)}`;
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
