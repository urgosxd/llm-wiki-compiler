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
 * ## Why the justification is REQUIRED BY THE TYPE, and what that leaves to check
 *
 * A finding is not a value this module can hold on its own: it exists only as the kind of a
 * {@link StampEvidence} entry, so a column carrying `defect_being_fixed` must cite the write that stamped it
 * and a column carrying `meaning_change` must cite the readers that observe its subject. `evidence` is a
 * NON-EMPTY TUPLE, so a label-less column is not representable either. That is the PageTopologyRewrite
 * precedent: when the wrong shape appeared, the field that made it representable was removed rather than a
 * check added for its absence. `assertStampsAreDeclared` therefore checks CLASSIFICATION only, by design —
 * there is no un-justified stamp left for it to catch.
 *
 * Two things the type cannot reach, named here so they are known residues rather than a belief in total
 * safety: it cannot enforce that a cited file and statement are TRUE (a well-shaped but false citation is
 * representable), and a duplicate evidence entry collapses to one finding, so the entry COUNT is not a
 * measure of anything. Neither is a shape the type left open — the consumers list was one and is now a
 * non-empty tuple like `evidence` itself, because closing a shape is not the same as verifying content.
 *
 * ## The asymmetry that makes this coherent
 *
 * After the flip the projection writes such an instant ONCE and only while it is NULL
 * (`live-projection.ts`: `… where detached_at is null`), so the post-flip side is stable BY
 * CONSTRUCTION; the pre-flip side re-stamped `now()` on every write, so it differs. That is why the same
 * column is exempt on one side of the certificate and compared by value on the other.
 *
 * ## The instance behind *a classified exemption can swallow a real non-determinism*
 *
 * It is not a hypothesis. The round that froze the first certificate read the captured log in
 * LEXICOGRAPHIC order (`order by seq` bound the text alias), so the same corpus produced two DIFFERENT
 * permutations, and the fold over each permutation dated some clocks and not others. Those `null`-vs-
 * instant disagreements landed in the `event-clock` class, whose sentence is *the stored value was
 * never the event's time*, and the verdict read `non_determinism=0`. **The classifier was consistent
 * and the writer was fine; the READ was wrong, and the exemption had no way to see it.** A class that
 * says "wall-time disagreements are expected" accepts "the two runs folded different logs" just as
 * readily, so an exempt column is classified, never verified, until the log diff and the ordering
 * assertion say the input was the same log.
 *
 * ## The PURITY PROOF, which is what makes any of this attributable
 *
 * The same estate captured twice, in one transaction, is byte-identical (`PurityProof` in
 * `flip-capture.ts`). That is not a footnote to the stability test, it is its premise: without it a
 * value that differs between two captures could be a nondeterministic READ or a nondeterministic
 * WRITE and nothing in the artifact would say which. With it, every difference is the write's —
 * **provided the read is also CORRECT, which purity does not establish**: the permuted-log round
 * produced two byte-identical captures of a wrong order and the flag was `true`.
 *
 * ## The instrument PROPERTY, stated as a property and not as a story about one column
 *
 * **The comparator works where the key is the domain identity, and skips silently where it is not.**
 * The earlier round demonstrated it inside one comparison: `retired_at` (same `meaning_change` class,
 * same wall-clock claim) WAS named with both values because its key is the entity/edge identity, while
 * `detached_at` was never looked at, because the attribution key embedded `document.source_hash`,
 * which carried the run's random Stack id, so no row joined. The prediction's failure was a property
 * of the instrument's KEY, not of its claim. The fix is not to read harder — it is to make the key
 * run-invariant (a pinned fixture Stack) and to make a silent skip IMPOSSIBLE
 * (`compareCaptures`' non-empty-population guard fails by name on a table or class that compared zero).
 *
 * ## The `detached_at` prediction's outcome, as recorded
 *
 * Wrong in its stated form, right in substance. Stated: *the class-wise report will name `detached_at`
 * as the first conflict.* Observed: it named `ontology_entities[acme].id` first, and never named
 * `detached_at` at all. Substance: the pre-flip writer DID stamp those instants with wall clock
 * (`2026-12-11 05:00:02.427143+00` vs `2026-12-11 05:00:02.888625+00` between two runs), so the meaning
 * change the prediction was about is real. The reason it went unnamed is the KEY.
 */
import { CLOCK_COLUMNS } from "./column-policy.js";
import type { ColumnLabel, PolicyTable } from "./column-policy.js";
import type { ExemptionDeclaration } from "./flip-capture.js";
import { auditClocks, auditStatedIds, compareCaptures } from "./flip-certificate.js";
import type { CellConflict } from "./flip-certificate.js";
import type { CapturedCell, FlipCapture } from "./flip-capture.js";

/**
 * Which FINDING a wall-clock disagreement is — two different sentences, never one bucket.
 *
 * - `defect_being_fixed`: the column always MEANT event time (`event-clock`); the pre-flip writer stamped
 *   wall time instead, so the stored value was never the event's time and the flip repairs it.
 * - `meaning_change`: the column is a fact's INSTANT and its meaning moves across the flip — wall time of
 *   write before, the dating fact's instant after.
 *
 * Same expected status, two findings. Collapsing them would put a bug fix and a semantic change in one
 * bucket and call the bucket a category.
 */
export type WallClockFinding = "defect_being_fixed" | "meaning_change";

/** The sentence each finding carries into the certificate. */
export const FINDING_SENTENCE: Readonly<Record<WallClockFinding, string>> = {
  defect_being_fixed: "the stored value was never the event's time",
  meaning_change:
    "the instant's meaning changes across the flip: wall time of write before, the dating fact's instant after",
};

/** The write that put a wall-clock value in the column: the evidence the defect label requires. */
export interface CitedWrite {
  /** The file, with the line the statement or default sits on. */
  readonly file: string;
  /** What it does there — the statement, the column default, or the UPDATE arm. */
  readonly statement: string;
}

/** The readers that observe the column's subject: the evidence the meaning label requires. */
export interface CitedConsumer {
  readonly file: string;
  /** How that reader uses the value, so the subject change is traceable to a use. */
  readonly reads: string;
}

/** The evidence ONE finding is built from. The label cannot be stated without it. */
export type StampEvidence =
  | { readonly kind: "defect_being_fixed"; readonly wroteBy: CitedWrite }
  /** A TUPLE, not a list: a subject change with no reader is not representable (see the header). */
  | { readonly kind: "meaning_change"; readonly consumers: readonly [CitedConsumer, ...CitedConsumer[]] };

/**
 * One column whose pre-flip value was wall time, and the EVIDENCE for every finding it carries.
 *
 * There is no `findings` field, and that is the guarantee: a finding exists only as the kind of an
 * evidence entry, so a two-label column can be written only by citing the writer (for
 * `defect_being_fixed`) AND the consumers (for `meaning_change`). A bare `["a", "b"]` is not a value this
 * interface can hold — the field that made it representable was removed rather than checked for.
 */
export interface WallClockStamp {
  readonly table: PolicyTable;
  readonly column: string;
  /**
   * One entry per finding, and at least one: a TUPLE, so a stamp with no evidence is not a value either.
   * The findings are DERIVED from these, never declared beside them.
   */
  readonly evidence: readonly [StampEvidence, ...StampEvidence[]];
}

/**
 * The four `folded-state` instants the pre-flip writer stamped with wall clock.
 *
 * The two `detached_at` columns were found by reading the closure; the two `retired_at` columns were found
 * by the BACKWARD grep the Manager asked for (`git grep … 'now()|current_timestamp|…' bc5920ff`), which is
 * exactly why that direction was worth running: a reading FORWARD from the policy's columns had missed
 * them, and they would have been the certificate's first unexplained conflict.
 *
 * Each carries `meaning_change` evidence — the READERS that observe the instant, which is what makes the
 * subject change traceable to a use rather than to a feeling. Their writer evidence is the same closure
 * write in every case and is stated in the entry's own `consumers` prose only where it matters.
 */
const FOLDED_STATE_INSTANTS: readonly WallClockStamp[] = [
  {
    table: "entity_source_documents",
    column: "detached_at",
    evidence: [
      {
        kind: "meaning_change",
        consumers: [
          { file: "src/routes/synthesize/description.ts:189", reads: "`and esd.detached_at is null` — a closed attribution does not ground a description" },
          { file: "src/core/health/attribution.ts:291", reads: "`from_source.detached_at is null` — a closed attribution does not cover an endpoint" },
          { file: "src/core/kg-events/genesis.ts:318", reads: "`detached_at is not null as detached` — states the DocumentDetached at genesis" },
        ],
      },
    ],
  },
  {
    table: "relationship_source_documents",
    column: "detached_at",
    evidence: [
      {
        kind: "meaning_change",
        consumers: [
          { file: "src/core/health/attribution.ts:296", reads: "`to_source.detached_at is null` — a closed attribution does not cover an endpoint" },
          { file: "src/core/kg-events/genesis.ts:318", reads: "states the DocumentDetached for an already closed row" },
          { file: "src/core/kg-events/shadow-surfaces.ts:172", reads: "`(rsd.detached_at is not null) as detached` — the boundary's boolean, per S22b" },
        ],
      },
    ],
  },
  {
    table: "ontology_entities",
    column: "retired_at",
    evidence: [
      {
        kind: "meaning_change",
        consumers: [
          { file: "src/core/retirement-filter.ts", reads: "`retirementClause()` — every list/serve predicate filters `retired_at is null`" },
          { file: "src/core/source-forget.ts", reads: "the retirement counts read the mark" },
        ],
      },
    ],
  },
  {
    table: "ontology_relationships",
    column: "retired_at",
    evidence: [
      {
        kind: "meaning_change",
        consumers: [
          { file: "src/core/retirement-filter.ts", reads: "`retirementClause(\"edge\")` — the edge half of the same predicate" },
          { file: "src/core/source-forget.ts", reads: "`countRelationshipsRetiredBy` reads the mark" },
        ],
      },
    ],
  },
];

/**
 * The evidence one `event-clock` column carries.
 *
 * Every clock was wall-stamped where its meaning was event time, so every one cites the writer with
 * `defect_being_fixed`. `last_seen_at` carries a SECOND evidence entry, because its subject moves too:
 * pre-flip it meant "last attempted", and under the projection a mention that agrees everywhere states no
 * fact, so it reports the time of the latest FACT. The two labels answer different questions — WHERE the
 * number came from versus WHAT the column counts — and neither entails the other, which is the test for
 * permitting a second label at all (a derivable label is a synonym, not a second label).
 *
 * @param column - The clock column's name.
 * @returns Its evidence, one entry per finding, in declaration order.
 */
function clockEvidence(column: string): readonly [StampEvidence, ...StampEvidence[]] {
  const wallClock: StampEvidence = {
    kind: "defect_being_fixed",
    wroteBy: {
      file: "packages/llmwiki-kg/db/schema.sql",
      statement:
        "`default now()` on the column, and an explicit `now()` in the UPDATE for the change clocks " +
        "(document-consolidation.ts:264-265, persist-classification.ts:221-222 / :277-278, schema.sql:461/464)",
    },
  };
  if (column !== "last_seen_at") return [wallClock];
  return [
    wallClock,
    {
      kind: "meaning_change",
      consumers: [
        { file: "src/core/health/staleness.ts", reads: "the staleness window's whole input" },
        { file: "src/core/health/report.ts", reads: "health accounting over the same column" },
        { file: "src/dto.ts:543", reads: "served as the entity's `last_seen_at`" },
      ],
    },
  ];
}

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
    evidence: clockEvidence(column.column),
  })),
  ...FOLDED_STATE_INSTANTS,
];

/**
 * The findings one stamp carries, DERIVED from its evidence.
 *
 * Derived rather than declared, so a label cannot exist without the entry that justifies it; deduplicated
 * so the same entry twice cannot report a label twice.
 *
 * @param stamp - The stamp.
 * @returns Its findings, in evidence order.
 */
export function findingsOf(stamp: WallClockStamp): readonly WallClockFinding[] {
  return [...new Set(stamp.evidence.map((entry) => entry.kind))];
}

/** One exempted column that DID differ, with both captures' values at a bounded sample of keys. */
export interface MeaningChange {
  readonly table: PolicyTable;
  readonly column: string;
  readonly policyClass: ColumnLabel;
  readonly findings: readonly WallClockFinding[];
  /** The evidence behind the findings, so the record carries the justification and not only the label. */
  readonly evidence: readonly StampEvidence[];
  /** The sentence EVERY finding carries, so the certificate states which kinds it is. */
  readonly sentences: readonly string[];
  /** How many keys differed, exactly; `sample` is bounded. */
  readonly keys: number;
  readonly sample: readonly { readonly key: string; readonly first: CapturedCell; readonly second: CapturedCell }[];
}

/** One exempted column, whether or not it differed, so no exclusion is silent. */
export interface ExemptColumn {
  readonly table: PolicyTable;
  readonly column: string;
  readonly policyClass: ColumnLabel;
  readonly findings: readonly WallClockFinding[];
  /** The evidence behind the findings; a column cannot reach this list without at least one entry. */
  readonly evidence: readonly StampEvidence[];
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

/** The stamp one exempted column belongs to, or a failure naming a column outside the set. */
function stampFor(table: PolicyTable, column: string): WallClockStamp {
  const stamp = PRE_FLIP_WALL_CLOCK_COLUMNS.find(
    (candidate) => candidate.table === table && candidate.column === column,
  );
  if (stamp === undefined) throw new Error(`"${table}.${column}" carries no wall-clock evidence`);
  return stamp;
}

/** One column's label, read from the policy rather than restated. */
function labelOf(table: PolicyTable, column: string): ColumnLabel {
  const entry = CLOCK_COLUMNS.find((candidate) => candidate.table === table && candidate.column === column);
  if (entry !== undefined) return "event-clock";
  // The two `detached_at` columns are the only folded-state members of the exemption set, and S34f says
  // they stay `folded-state` — a mismatch here would mean the policy moved and this module must follow.
  if (column === "detached_at" || column === "retired_at") return "folded-state";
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
    const stamp = stampFor(head.table, head.column);
    const findings = findingsOf(stamp);
    return {
      table: head.table,
      column: head.column,
      policyClass: labelOf(head.table, head.column),
      findings,
      evidence: stamp.evidence,
      sentences: findings.map((finding) => FINDING_SENTENCE[finding]),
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
  const conflicts: readonly CellConflict[] = [
    ...forward.conflicts,
    ...auditClocks(first),
    // The stated ids are audited on the capture's OWN log: a row that does not carry the id its log
    // declares is a real defect, never a run artefact, so it belongs in the verdict and not in a NOTE.
    ...auditStatedIds(first),
  ];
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
    findings: findingsOf(stamp),
    evidence: [...stamp.evidence],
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

/** One evidence entry as the line a reader can follow back to the writer or the consumer. */
function describeEvidence(entry: StampEvidence): string {
  return entry.kind === "defect_being_fixed"
    ? `wrote by ${entry.wroteBy.file} (${entry.wroteBy.statement})`
    : `read by ${entry.consumers.map((consumer) => `${consumer.file} (${consumer.reads})`).join(", ")}`;
}

/**
 * The verdict as the record it is: the decision, every exempted column, and both values per change.
 *
 * @param verdict - What {@link stabilityOf} observed.
 * @returns A readable, multi-line report.
 */
export function describeStability(verdict: StabilityVerdict): string {
  // Counted by MEMBERSHIP, not one label per column: `last_seen_at` is in both counts, and a report that
  // added the two counts up would double it.
  const countOf = (finding: WallClockFinding): number =>
    verdict.exemptColumns.filter((column) => column.findings.includes(finding)).length;
  const head =
    `stability: freezable=${String(verdict.freezable)} exempt=${String(verdict.exemptColumns.length)} ` +
    `defect_being_fixed=${String(countOf("defect_being_fixed"))} ` +
    `meaning_change=${String(countOf("meaning_change"))} ` +
    `disagreements=${String(verdict.meaningChanges.length)} non_determinism=${String(verdict.nonDeterminism.length)}`;
  const exempt = verdict.exemptColumns.map(
    (column) =>
      `  exempt[${column.findings.join("+")}] ${column.table}.${column.column} (${column.policyClass}) ` +
      `differed=${String(column.differed)} — ` +
      `${column.findings.map((finding) => FINDING_SENTENCE[finding]).join("; ")}; ` +
      `${column.evidence.map(describeEvidence).join("; ")}`,
  );
  const changes = verdict.meaningChanges.map(
    (change) =>
      `  ${change.findings.join("+")} ${change.table}.${change.column} (${change.policyClass}) keys=${String(change.keys)} ` +
      `sentence="${change.sentences.join(" / ")}" ` +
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
 * The exemption declaration the FREEZE writes into the artifact, derived and never hand-listed.
 *
 * One entry per exempt column: the CLASS is read from `column-policy.ts` (the single declaration), and
 * the findings and reason are derived from the stamp evidence, so a column cannot arrive in the frozen
 * artifact with a label nobody justified. The comparator reads this block back and refuses to excuse
 * anything whose declared class no longer matches the policy.
 *
 * @returns The declarations, in the exemption set's own order.
 */
export function exemptDeclarations(): readonly ExemptionDeclaration[] {
  return PRE_FLIP_WALL_CLOCK_COLUMNS.map((stamp) => {
    const findings = findingsOf(stamp);
    return {
      table: stamp.table,
      column: stamp.column,
      policyClass: labelOf(stamp.table, stamp.column),
      findings,
      reason: findings.map((finding) => FINDING_SENTENCE[finding]).join(" / "),
    };
  });
}

/**
 * The stamp set, validated against the policy: every entry must name a column the policy classifies.
 *
 * CLASSIFICATION ONLY, BY DESIGN: the type already refuses a stamp with no evidence for its labels, so
 * there is no un-justified stamp left to catch here — what remains checkable is whether a column still has
 * the class it was declared under. A column that moved classes cannot stay in this set by inertia; the
 * module fails by name instead of exempting a column it no longer understands.
 *
 * @returns Nothing; throws when the set and the policy disagree.
 */
export function assertStampsAreDeclared(): void {
  for (const stamp of PRE_FLIP_WALL_CLOCK_COLUMNS) labelOf(stamp.table, stamp.column);
}
