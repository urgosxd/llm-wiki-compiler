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

import { COLUMN_POLICY } from "./column-policy.js";
import type { PolicyColumn, PolicyTable } from "./column-policy.js";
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
 * @returns The table's rows, ordered by key so two captures are comparable byte for byte.
 */
async function captureTable(
  tx: DatabaseHandle,
  table: PolicyTable,
  stackId: string,
): Promise<CapturedTable> {
  const entry = COLUMN_POLICY.find((candidate) => candidate.table === table);
  if (entry === undefined) throw new Error(`the column policy declares no "${table}" table`);
  const alias = ROW_ALIAS[table];
  const keyOf = KEY_EXPRESSIONS[table];
  const columns = entry.columns.map((column) => cellExpression(column, alias));
  const stacks = sql`${sql.identifier(alias)}.stack_id`;
  const rows = await tx.execute<CaptureRow>(sql`
    select ${sql.raw(keyOf)} as key, ${sql.join(columns, sql`, `)}
    from ${sql.raw(KEY_SOURCES[table])}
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
 * @param tx - The caller's transaction.
 * @param stackId - The Stack to capture.
 * @returns One entry per committed event.
 */
async function captureEvents(tx: DatabaseHandle, stackId: string): Promise<readonly CapturedEvent[]> {
  const rows = await tx.execute<CaptureEvent>(sql`
    select seq::text as "seq",
           stream_key as "streamKey",
           stream_version as "streamVersion",
           to_char(occurred_at at time zone 'UTC', ${sql.raw(ISO_UTC)}) as "occurredAt",
           stack_id as "stackId",
           payload
    from graph_events
    where stack_id = ${stackId}
    order by seq
  `);
  return rows;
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
 * @returns The capture, ready to serialize.
 */
export async function captureStack(
  tx: DatabaseHandle,
  stackId: string,
  producedBy: string,
  producer?: ProducerIdentity,
): Promise<FlipCapture> {
  const events = await captureEvents(tx, stackId);
  const tables: CapturedTable[] = [];
  for (const entry of COLUMN_POLICY) tables.push(await captureTable(tx, entry.table, stackId));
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
 * @returns Two captures, taken seconds apart at most.
 */
export async function captureStackTwice(
  tx: DatabaseHandle,
  stackId: string,
  producedBy: string,
  producer?: ProducerIdentity,
): Promise<readonly [FlipCapture, FlipCapture]> {
  const first = await captureStack(tx, stackId, producedBy, producer);
  const second = await captureStack(tx, stackId, producedBy, producer);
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
