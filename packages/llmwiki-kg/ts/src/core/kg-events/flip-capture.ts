/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/flip-capture.ts
 * @description The flip certificate's CAPTURE half: what the pre-flip code wrote, frozen as data.
 *
 * ## What is frozen, and what the frozen file is NOT
 *
 * The certificate exists so that "the projection reproduces what the writer wrote" is a measurement
 * rather than a gesture. Its fixture records two artifacts of ONE Stack, captured from the code at
 * `bc5920ff` — the commit before the flip — in a scratch worktree on a scratch container:
 *
 * 1. `graph_events`, in `seq` order: the log those commands appended;
 * 2. the four graph tables, PER COLUMN, every column `column-policy.ts` declares and no list of its own.
 *
 * **These are what `bc5920ff` WROTE, not a spec.** When the projection is the only writer, every change
 * to a write rule has to update the certificate deliberately — the sentence is in the fixture
 * (`provenance`) and in the feature document, because that is what forces the deliberation.
 *
 * ## Why the cells are text, and why that is not a narrowing
 *
 * One wire format for every class, so the freeze is byte-stable: text columns as they are, numbers and
 * booleans as Postgres renders them, and an `event-clock` column through the ONE rendering both sides
 * can agree on (`to_char(… at time zone 'UTC', …)`). The class a column belongs to is READ FROM THE
 * POLICY, never restated here — {@link cellExpression} is the only place that asks, and it asks
 * `PolicyColumn.label`.
 *
 * ## Why the harness captures rather than asserts
 *
 * A capture is inert data; comparing it is `flip-certificate.ts`'s job. That split is what lets the
 * SAME capture serve the flip diff (`bc5920ff`'s rows vs the projection's) and the double-capture
 * discipline (two captures of one commit, compared to EACH OTHER first). A harness that asserted
 * would be unable to do the second.
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";

import { COLUMN_POLICY, POLICY_TABLES } from "./column-policy.js";
import type { ColumnLabel, PolicyColumn, PolicyTable } from "./column-policy.js";
import type { KgEventPayload } from "./vocabulary.js";

/**
 * The sentence every frozen file carries, in the fixture and in the record.
 *
 * It is not decoration: it is the only thing that stops a later change from reading the fixture as a
 * specification of what the writer SHOULD do.
 */
export const CERTIFICATE_PROVENANCE =
  "these are what bc5920ff wrote, not a spec; when the projection is the only writer, every change to a write rule must update the certificate deliberately";

/** Where a frozen certificate lands, relative to the package root. */
export const FROZEN_CERTIFICATE_PATH =
  "src/core/kg-events/fixtures/flip-certificate.json";

/** One cell as the wire keeps it: text, or `null` for a NULL column. */
export type CapturedCell = string | null;

/** One row: the domain key it is addressed by, and every policy column of its table. */
export interface CapturedRow {
  readonly key: string;
  readonly cells: Readonly<Record<string, CapturedCell>>;
}

/** One table's rows, with the key declared so a reader knows what `key` is built from. */
export interface CapturedTable {
  readonly table: PolicyTable;
  /** The identity expression the key is built from, quoted so the fixture explains itself. */
  readonly keyOf: string;
  readonly rows: readonly CapturedRow[];
}

/** One event as the capture keeps it: enough to fold, and nothing about the row it was stored in. */
export interface CapturedEvent {
  readonly seq: string;
  readonly streamKey: string;
  readonly streamVersion: number;
  readonly occurredAt: string;
  /**
   * The `graph_events.stack_id` column — the tenant binding the store wrote with the event.
   *
   * Captured because a capture that omitted it left the log's tenant binding unsaid, and every
   * cross-run difference then had to be explained by inference from the rows instead of read off the
   * artifact. It is the log's own column, not a payload field: no event payload states a Stack.
   */
  readonly stackId: string;
  readonly payload: KgEventPayload;
}

/**
 * The DURABLE identity of the code that produced a capture — and the whole of it.
 *
 * Four fields and nothing else, because the test the fixture must pass is: *if it changes between two
 * runs of the same commit, it is the run and not identity.* **No container name or id, no port, no pid,
 * no capture instant, no temp path.** A container name is already a run; the image reference is the
 * identity. Every field is READ at capture time from git, never recalled: the commit and its tree from
 * `git rev-parse`, and the schema's own blob sha from the object store at that commit.
 */
export interface ProducerIdentity {
  /** `git rev-parse bc5920ff^{commit}` — the code that wrote the rows. */
  readonly commit: string;
  /** `git rev-parse bc5920ff^{tree}` — the tree the commit states, so a rewritten history cannot pass. */
  readonly tree: string;
  /**
   * The schema the capture ran against, AS THAT COMMIT HELD IT: the path and the blob sha of the file
   * at `commit`. The sha is the file's OWN identity, so a schema edited between two captures of one
   * commit could not be mistaken for the same schema.
   */
  readonly schema: { readonly path: string; readonly blob: string };
  /** The Postgres image reference the database ran on (its identity, never the container's). */
  readonly image: string;
}

/**
 * The PURITY PROOF: the same estate, captured twice, is byte-identical.
 *
 * This is what separates READER DETERMINISM from WRITER VARIANCE, and without it every cross-run
 * difference is ambiguous: a value that differs between two runs could be a nondeterministic read or
 * a nondeterministic write, and nothing in the artifact says which. With it, every difference between
 * two runs is attributed to the WRITE, because the READ is proved to repeat exactly.
 *
 * **AND IT PROVES REPEATABILITY, NEVER CORRECTNESS** — the rule, credited to the Manager's correction.
 * The round that read the log in LEXICOGRAPHIC order (see {@link captureEvents}) produced two
 * byte-identical captures of a PERMUTED log: the flag was `true` and the artifact was wrong. Two reads
 * in the same wrong order agree perfectly. A purity proof says the instrument is stable and may never be
 * quoted as evidence that it is right; correctness needs the independent check — the ordering and
 * count assertion in {@link captureEvents} plus the non-empty population guard in the comparator.
 */
export interface PurityProof {
  /** `serializeCapture(first) === serializeCapture(second)` on one estate, in one transaction. */
  readonly sameEstateByteIdentical: boolean;
  /** The sentence that states what the flag buys, so the fixture cannot be read as a formality. */
  readonly note: string;
}

/** The sentence every purity proof carries. */
export const PURITY_NOTE =
  "the same estate captured twice in one transaction is byte-identical, so a difference between two captures is the WRITE's and never the READ's";

/**
 * A frozen certificate that was WITHDRAWN, recorded on the artifact so a later reader can see it existed.
 *
 * A fixture whose provenance includes a permuted read is not repaired in place: the artifact names the
 * sha that was withdrawn and the reason, because every clock audit derived from it is VOID.
 */
export interface Withdrawal {
  /** `sha256` of the withdrawn fixture text. */
  readonly sha256: string;
  /** Why it was withdrawn, in the terms that make its measurements void rather than merely old. */
  readonly reason: string;
}

/**
 * One column the frozen artifact DECLARES exempt, with the class it was frozen under and WHY.
 *
 * It is data frozen with the artifact on purpose: a reader must see the exemption in the same file as
 * the values it excuses, which is why a code list or a sibling file would not do. The declaration is
 * not an authority over the policy — the comparator requires `policyClass` to equal the class the
 * policy states TODAY, and a mismatch is a disagreement, so a stale artifact cannot outvote the code.
 */
export interface ExemptionDeclaration {
  readonly table: PolicyTable;
  readonly column: string;
  /** The class the column carried WHEN FROZEN; it must still match the policy to excuse anything. */
  readonly policyClass: ColumnLabel;
  /** The findings behind the exemption, derived from the stamp evidence rather than restated. */
  readonly findings: readonly string[];
  /** Why this column is exempt, as the sentence(s) the finding carries. Never empty. */
  readonly reason: string;
}

/** What one run of the harness produces. */
export interface FlipCapture {
  /** The commit whose CODE wrote these rows. `bc5920ff` for the frozen side. */
  readonly producedBy: string;
  /** {@link CERTIFICATE_PROVENANCE}, copied into the fixture so it travels with the data. */
  readonly provenance: string;
  /**
   * The durable identity of the producing commit, when the capture runner states it.
   *
   * Absent on an in-tree capture of the working tree: `"working-tree"` is not a commit and inventing a
   * tree sha for it would put a guess in the same field a frozen fact occupies. The fixture is written
   * by the runner, so the frozen side always carries it.
   */
  readonly producer?: ProducerIdentity;
  /** The purity proof for this capture's estate, when the runner measured it. */
  readonly purity?: PurityProof;
  /** Earlier frozen certificates this artifact REPLACES, with the reason each was withdrawn. */
  readonly withdrawn?: readonly Withdrawal[];
  /** The columns this artifact DECLARES exempt, with the class and the reason. Read, never inferred. */
  readonly exemptions?: readonly ExemptionDeclaration[];
  readonly stackId: string;
  readonly events: readonly CapturedEvent[];
  readonly tables: readonly CapturedTable[];
}

/**
 * The identity expression one table's rows are keyed by.
 *
 * KEYS ONLY — the COLUMNS come from the policy. The key has to be the domain identity rather than a
 * row id for a reason measured elsewhere: the pre-flip log states no id (`S26` postdates
 * `bc5920ff`), so an id-keyed freeze could not be joined onto anything a rebuild produces. B2's own
 * rule is the same one, one level up: the comparison is keyed on what the log can derive.
 */
const KEY_EXPRESSIONS: Readonly<Record<PolicyTable, string>> = {
  ontology_entities: "entity.identity_key",
  ontology_relationships:
    "source_entity.identity_key || '|' || target_entity.identity_key || '|' || edge.type || '|' || " +
    "coalesce(edge.polarity, '') || '|' || coalesce(edge.modality, '')",
  entity_source_documents: "subject.identity_key || '|' || document.source_hash",
  relationship_source_documents:
    "source_entity.identity_key || '|' || target_entity.identity_key || '|' || edge.type || '|' || " +
    "coalesce(edge.polarity, '') || '|' || coalesce(edge.modality, '') || '|' || document.source_hash",
};

/** The `from` clause one table's key expression needs, aliases included. */
const KEY_SOURCES: Readonly<Record<PolicyTable, string>> = {
  ontology_entities: "ontology_entities entity",
  ontology_relationships:
    "ontology_relationships edge " +
    "join ontology_entities source_entity on source_entity.id = edge.from_entity_id " +
    "join ontology_entities target_entity on target_entity.id = edge.to_entity_id",
  entity_source_documents:
    "entity_source_documents support " +
    "join ontology_entities subject on subject.id = support.entity_id " +
    "join stack_documents document on document.id = support.document_id",
  relationship_source_documents:
    "relationship_source_documents support " +
    "join ontology_relationships edge on edge.id = support.relationship_id " +
    "join ontology_entities source_entity on source_entity.id = edge.from_entity_id " +
    "join ontology_entities target_entity on target_entity.id = edge.to_entity_id " +
    "join stack_documents document on document.id = support.document_id",
};

/**
 * One table's key sources, with the four POLICY tables optionally prefixed by a schema.
 *
 * The prefix is what lets the certificate capture a SCRATCH replay instead of the live rows: the
 * projection's four tables are then read from the schema the replay wrote, while `stack_documents` —
 * reference data outside S2's Alcance and outside the projection — is still read where it lives. Only
 * the names `column-policy.ts` declares are rewritten, so this cannot qualify a table by accident, and
 * an unqualified capture (the default) is byte-for-byte the statement it always was.
 *
 * @param table - Which of the four policy tables.
 * @param schema - The schema to read the policy tables from, or `undefined` for the search path.
 * @returns The `from` clause.
 */
function keySourcesOf(table: PolicyTable, schema: string | undefined): string {
  const source = KEY_SOURCES[table];
  if (schema === undefined) return source;
  const qualified = POLICY_TABLES.reduce(
    (clause, name) => clause.replaceAll(`${name} `, `${schema}.${name} `),
    source,
  );
  return qualified;
}

/** The alias each table's OWN columns are spelled with, so the key's joins cannot shadow them. */
const ROW_ALIAS: Readonly<Record<PolicyTable, string>> = {
  ontology_entities: "entity",
  ontology_relationships: "edge",
  entity_source_documents: "support",
  relationship_source_documents: "support",
};

/** The UTC rendering both sides of an `event-clock` comparison can agree on: ISO-8601, milliseconds. */
const ISO_UTC = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

/**
 * One column as the wire carries it, chosen BY THE POLICY CLASS and ALWAYS ALIASED.
 *
 * The alias is not decoration. A `to_char(…)` expression with no alias is named `to_char` by
 * Postgres, so `row[column.column]` reads back `undefined` and every `event-clock` cell silently
 * becomes `null` — measured, not guessed: `psql -c "select to_char(now() …)"` prints the header
 * `to_char`, and adding `as created_at` prints `created_at`. That defect made a whole class
 * unreadable while its count looked like a result. See {@link captureTable}'s guard, which turns a
 * column that did not come back into a named failure instead of a NULL.
 *
 * @param column - The policy's own entry for the column.
 * @param alias - The alias the table's columns are spelled with in this statement.
 * @returns The select expression: ISO-8601 for an `event-clock`, text for every other class.
 */
function cellExpression(column: PolicyColumn, alias: string): SQL {
  const spelled = sql`${sql.identifier(alias)}.${sql.identifier(column.column)}`;
  const named = sql.identifier(column.column);
  // The class is the policy's, read here and nowhere else: a clock is rendered so that a rule can be
  // checked against the log's own instants, and every other class is compared as the writer wrote it.
  return column.label === "event-clock"
    ? sql`to_char(${spelled} at time zone 'UTC', ${sql.raw(ISO_UTC)}) as ${named}`
    : sql`${spelled}::text as ${named}`;
}

/** One row as a key and its cells, in the policy's column order. */
type CaptureRow = Record<string, string | null> & { readonly key: string };

/**
 * Capture ONE table: its rows, addressed by the domain key, every policy column as text.
 *
 * @param tx - The caller's transaction.
 * @param table - Which of the four policy tables.
 * @param stackId - The Stack to capture; the tenant is bound by the caller.
 * @param schema - The schema the policy tables are read from, or `undefined` for the search path.
 * @returns The table's rows, ordered by key so two captures are comparable byte for byte.
 */
async function captureTable(
  tx: DatabaseHandle,
  table: PolicyTable,
  stackId: string,
  schema: string | undefined,
): Promise<CapturedTable> {
  const entry = COLUMN_POLICY.find((candidate) => candidate.table === table);
  if (entry === undefined) throw new Error(`the column policy declares no "${table}" table`);
  const alias = ROW_ALIAS[table];
  const keyOf = KEY_EXPRESSIONS[table];
  const columns = entry.columns.map((column) => cellExpression(column, alias));
  const stacks = sql`${sql.identifier(alias)}.stack_id`;
  const rows = await tx.execute<CaptureRow>(sql`
    select ${sql.raw(keyOf)} as key, ${sql.join(columns, sql`, `)}
    from ${sql.raw(keySourcesOf(table, schema))}
    where ${stacks} = ${stackId}
    order by 1
  `);
  return {
    table,
    keyOf,
    rows: rows.map((row) => {
      const cells: Record<string, CapturedCell> = {};
      for (const column of entry.columns) {
        // UNREADABLE IS A FAILURE, NEVER A NULL. A selected column that does not come back under its
        // own name — the unaliased `to_char` is the case that happened — would otherwise be frozen as
        // a NULL nobody could tell from a value, and a whole policy class would read as measured.
        if (!(column.column in row)) {
          throw new Error(
            `capture_unreadable: ${table}.${column.column} (${column.label}) was selected and did not ` +
              "come back under its own name, so the capture has no value for it and must not record NULL",
          );
        }
        cells[column.column] = row[column.column] ?? null;
      }
      return { key: row.key, cells };
    }),
  };
}

/** One event row as the capture keeps it. */
type CaptureEvent = {
  readonly seq: string;
  readonly streamKey: string;
  readonly streamVersion: number;
  readonly occurredAt: string;
  readonly stackId: string;
  readonly payload: KgEventPayload;
};

/**
 * Capture the Stack's log, in `seq` order.
 *
 * ## The ordering is the real column, and the projection is renamed so no alias can bind
 *
 * `ORDER BY` resolves a bare name against the SELECT list BEFORE the input columns, so
 * `seq::text as "seq" … order by seq` bound the OUTPUT ALIAS however the cast was written, and the log
 * came back sorted as TEXT: `"1", "10", "11", … "2", … "9"`. Two runs of one corpus were then
 * permuted DIFFERENTLY (the second estate's seqs began at 100), so the fold over each saw a different
 * permutation and dated clocks in one and returned `null` in the other for the same column and key.
 *
 * The fix is not a different cast — that leaves the same binding. The projection no longer exposes a
 * column named `seq` at all: the inner query orders by the table's own `seq` (no alias in scope to bind)
 * and the outer query orders by the numeric position, so `order by` cannot reach a text rendering.
 *
 * ## The ORDERED log is the fold's input, and both clauses of the assertion are load-bearing
 *
 * The invariant is NOT order-independence — `seq` ascending IS part of what a replay folds, and a fold
 * that ignored it would be wrong for a different reason. The invariant is: **the fold is deterministic
 * GIVEN `seq` order, and the capture feeds it that same order.** {@link assertCaptureCompleteness}
 * holds both halves of the check: monotonic ascending integers catch a permutation, and the row count
 * against `count(*)` catches a truncated read. Neither alone is enough.
 *
 * @param tx - The caller's transaction.
 * @param stackId - The Stack to capture.
 * @returns One entry per committed event, in ascending `seq`.
 */
async function captureEvents(tx: DatabaseHandle, stackId: string): Promise<readonly CapturedEvent[]> {
  const rows = await tx.execute<CaptureEvent>(sql`
    select ordered.seq_text as "seq",
           ordered.stream_key as "streamKey",
           ordered.stream_version as "streamVersion",
           to_char(ordered.occurred_at at time zone 'UTC', ${sql.raw(ISO_UTC)}) as "occurredAt",
           ordered.stack_id as "stackId",
           ordered.payload
    from (
      select seq as seq_order,
             seq::text as seq_text,
             stream_key,
             stream_version,
             occurred_at,
             stack_id,
             payload
      from graph_events
      where stack_id = ${stackId}
      order by seq
    ) ordered
    order by ordered.seq_order
  `);
  const totals = await tx.execute<{ total: number }>(sql`
    select count(*)::int as total from graph_events where stack_id = ${stackId}
  `);
  assertCaptureCompleteness(rows, totals[0]?.total ?? -1);
  return rows;
}

/**
 * The captured log is COMPLETE and IN ORDER — both clauses, because each misses the other's failure.
 *
 * Monotonicity alone accepts a truncated read; a count alone accepts a permutation. The expression that
 * produced the permutation was silently re-bound once, so the check names that cause when it fires.
 *
 * @param rows - The captured rows, as the query returned them.
 * @param total - `count(*)` for the same Stack, read independently.
 * @throws {Error} When a `seq` is not an integer, does not ascend strictly, or the read is short.
 */
function assertCaptureCompleteness(rows: readonly CaptureEvent[], total: number): void {
  let previous: number | undefined;
  for (const row of rows) {
    const current = Number(row.seq);
    if (!Number.isInteger(current)) {
      throw new Error(
        `capture_log_out_of_order: seq ${JSON.stringify(row.seq)} is not an integer, so the log is not ` +
          "being read in seq order",
      );
    }
    if (previous !== undefined && current <= previous) {
      throw new Error(
        `capture_log_out_of_order: seq ${String(current)} follows ${String(previous)} — the captured log is ` +
          "not in ascending integer order, which permutes every fold over it (a text-order binding of the " +
          "`seq` alias does exactly this)",
      );
    }
    previous = current;
  }
  if (rows.length !== total) {
    throw new Error(
      `capture_log_truncated: the capture holds ${String(rows.length)} events where count(*) states ` +
        `${String(total)}, so the log it folds is not the log the Stack holds`,
    );
  }
}

/**
 * Capture one Stack: its log and the four graph tables, per column.
 *
 * `producedBy` is the commit whose code wrote these rows — the frozen side names `bc5920ff`, and a
 * post-flip capture names this branch's head. Nothing here decides whether the two agree; that is
 * `flip-certificate.ts`'s measurement, and keeping the two apart is what lets one capture serve both.
 *
 * @param tx - The caller's transaction, with the tenant already bound.
 * @param stackId - The Stack to capture.
 * @param producedBy - The commit whose code wrote the rows.
 * @param producer - The durable identity of that commit, when the runner can state it.
 * @param tablesFrom - The schema the four policy tables are read from; the default is the live rows.
 *   A scratch replay passes the schema it materialized into, so the comparison is against what the LOG
 *   rebuilt rather than against the tables the same transaction wrote.
 * @returns The capture, ready to serialize.
 */
export async function captureStack(
  tx: DatabaseHandle,
  stackId: string,
  producedBy: string,
  producer?: ProducerIdentity,
  tablesFrom?: string,
): Promise<FlipCapture> {
  const events = await captureEvents(tx, stackId);
  const tables: CapturedTable[] = [];
  for (const entry of COLUMN_POLICY) tables.push(await captureTable(tx, entry.table, stackId, tablesFrom));
  const capture: FlipCapture = {
    producedBy,
    provenance: CERTIFICATE_PROVENANCE,
    stackId,
    events,
    tables,
  };
  // Stated only when known, and BEFORE the Stack, so the fixture reads identity first and run last.
  return producer === undefined
    ? capture
    : { producedBy, provenance: CERTIFICATE_PROVENANCE, producer, stackId, events, tables };
}

/**
 * Capture the SAME Stack twice, in one transaction, for the double-capture discipline.
 *
 * Two captures of one estate must agree before either is frozen: if they do not, the expectations are
 * not stable, the non-determinism is itself the finding, and freezing them would encode it as truth.
 *
 * @param tx - The caller's transaction.
 * @param stackId - The Stack to capture.
 * @param producedBy - The commit whose code wrote the rows.
 * @param producer - The durable identity of that commit, when the runner can state it.
 * @param tablesFrom - The schema the policy tables are read from; see {@link captureStack}.
 * @returns Two captures, taken seconds apart at most.
 */
export async function captureStackTwice(
  tx: DatabaseHandle,
  stackId: string,
  producedBy: string,
  producer?: ProducerIdentity,
  tablesFrom?: string,
): Promise<readonly [FlipCapture, FlipCapture]> {
  const first = await captureStack(tx, stackId, producedBy, producer, tablesFrom);
  const second = await captureStack(tx, stackId, producedBy, producer, tablesFrom);
  return [first, second];
}

/**
 * One capture as the JSON a fixture holds, with the keys and cells in declaration order.
 *
 * Written by hand rather than through a canonicalizer because the shape is ours: `JSON.stringify` of a
 * value whose objects were built in declaration order is already stable, and the ordering of ROWS is
 * the capture's own (`order by 1`), so two captures of one estate differ only in what really differs.
 *
 * @param capture - The capture to serialize.
 * @returns The fixture text.
 */
export function serializeCapture(capture: FlipCapture): string {
  return JSON.stringify(capture, null, 2);
}

/** A short, printable summary of one capture: what a run reports before anything is compared. */
export function describeCapture(capture: FlipCapture): string {
  const counts = capture.tables.map((table) => `${table.table}=${String(table.rows.length)}`).join(" ");
  return `capture: produced_by=${capture.producedBy} events=${String(capture.events.length)} ${counts}`;
}
