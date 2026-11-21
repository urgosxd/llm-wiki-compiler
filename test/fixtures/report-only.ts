/**
 * @file test/fixtures/report-only.ts
 * @description The report-only pin (S2 and S7 of `odd/tasks/wiki-health-lint.md`):
 * snapshot every file a lint run could rewrite AND every row it reads, run the run,
 * and assert both snapshots are still identical.
 *
 * WHY A SNAPSHOT AND NOT AN ALLOWLIST OF WRITES. An allowlist only refuses the
 * writes someone thought of; a `--fix` smuggled in under a new flag, a normalization
 * applied on read, or a page rewritten as a side effect of being checked all pass one
 * untouched. Comparing every path with its content hash and every row with its bytes
 * does not need to know what the write would look like.
 *
 * WHY THE FILE SET IS COMPARED, NOT ONLY THE BYTES. A check that DELETES a page or
 * INVENTS one changes no existing byte, so `changedPaths` names keys present on one
 * side only — the creation and the deletion are as red as a rewrite.
 *
 * WHY THE ROW HALF EXISTS. On a Stack a page IS a row: a "correction" there leaves
 * every file on disk byte-identical while the corpus behind `/wiki` changes. So the
 * three tables the linter reads are snapshotted too, with no redaction: the hash is
 * over the full `row_to_json` of every row, which is the whole stored truth.
 *
 * Nothing here writes, and nothing here corrects. The one write in this module's
 * lifetime is `run()` — the subject under test.
 */

import { createHash } from "node:crypto";
import { expect } from "vitest";
import type { DatabaseHandle } from "@repo/foundation";
import { changedPaths, fingerprintTree } from "./tree-fingerprint.js";

/** Every file under a root, by relative path, with the sha256 of its bytes. */
export { fingerprintTree as snapshotFiles } from "./tree-fingerprint.js";

/** One snapshot: an identifier per file or per table, and a content hash. */
export type WriteSnapshot = Map<string, string>;

/**
 * The rows a lint run READS, and therefore the rows a smuggled correction would
 * corrupt: the compiled pages, the recorded sources, and the compile state that says
 * which source produced which page.
 */
export const LINT_READS_TABLES = [
  "wiki.pages",
  "wiki.source_documents",
  "wiki.source_compile_state",
] as const;

/** SQL that reads one table whole. Read-only: one aggregate, no transaction. */
const TABLE_SNAPSHOT_SQL =
  `select count(*)::int as n,
          coalesce(string_agg(row_to_json(t)::text, ' | ' order by row_to_json(t)::text), '') as body
     from %TABLE% t where stack_id = '%STACK%'`;

/** The value {@link snapshotStoreRows} gives a table that holds no rows at all. */
const NO_ROWS_SNAPSHOT = `0 rows, sha256 ${createHash("sha256").update("").digest("hex")}`;

/**
 * One table's rows: how many there are, and the hash of every one of them.
 *
 * The count is part of the value so a snapshot of NOTHING can be told apart from a
 * snapshot that happens to hash the same — the caller rejects the former rather than
 * passing vacuously on it.
 *
 * @param db - Handle bound to the Stack's database.
 * @param table - A member of {@link LINT_READS_TABLES}; never caller-supplied SQL.
 * @param stackId - The Stack whose rows are the subject.
 * @returns The row count and the sha256 of the full-JSON aggregate.
 */
async function tableSnapshot(db: DatabaseHandle, table: string, stackId: string): Promise<string> {
  const statement = TABLE_SNAPSHOT_SQL.replace("%TABLE%", table).replace("%STACK%", stackId);
  const [row] = await db.execute<{ n: number; body: string }>(statement);
  const body = row?.body ?? "";
  return `${row?.n ?? 0} rows, sha256 ${createHash("sha256").update(body).digest("hex")}`;
}

/**
 * Snapshot every row of every table the linter reads for one Stack.
 *
 * @param db - Handle bound to the Stack's database.
 * @param stackId - The Stack whose rows are the subject.
 * @returns Table name → its row count and content hash.
 */
export async function snapshotStoreRows(db: DatabaseHandle, stackId: string): Promise<WriteSnapshot> {
  const entries = await Promise.all(LINT_READS_TABLES.map(async (table) =>
    [table, await tableSnapshot(db, table, stackId)] as const));
  return new Map(entries);
}

/**
 * Assert a second snapshot equals the first, naming every path or table that moved.
 *
 * @param what - What the snapshot is of, phrased for a failure message.
 * @param before - The snapshot taken before the run.
 * @param after - The snapshot taken after it.
 */
export function expectSameSnapshot(what: string, before: WriteSnapshot, after: WriteSnapshot): void {
  const differing = changedPaths(before, after);
  expect(differing, `${what} changed during the lint run: ${differing.join(", ")}`).toEqual([]);
}

/** Where a lint run reads from, and what the pin must leave byte-identical. */
export interface ReportOnlySubject {
  /** Project root whose every file must be unchanged afterwards. */
  readonly root: string;
  /** Rows the run reads, when the fixture is Stack-backed. */
  readonly stack?: { readonly db: DatabaseHandle; readonly stackId: string };
}

/**
 * Run `run` and assert it wrote NOTHING — not one file, not one stored row.
 *
 * The pin S2 lives or dies on: a future `--fix` fails here, and so does a deletion or
 * a page invented as a side effect of being checked.
 *
 * @param subject - The fixture the run reads, and the rows it may not touch.
 * @param run - The lint run under test, as a thunk so the snapshot brackets it.
 */
export async function expectLintWritesNothing(
  subject: ReportOnlySubject,
  run: () => Promise<unknown>,
): Promise<void> {
  const filesBefore = await fingerprintTree(subject.root);
  // An empty snapshot would pass regardless of what the run did.
  expect(filesBefore.size, "the fixture root holds no files, so the file half proves nothing")
    .toBeGreaterThan(0);
  const rowsBefore = await beforeRows(subject);
  await run();
  expectSameSnapshot("an on-disk file under the fixture root", filesBefore, await fingerprintTree(subject.root));
  if (subject.stack === undefined) return;
  expectSameSnapshot("a stored Stack row", rowsBefore,
    await snapshotStoreRows(subject.stack.db, subject.stack.stackId));
}

/**
 * The row snapshot, with every table required to hold something.
 *
 * @param subject - The fixture under test.
 * @returns Table name → row count and content hash; empty for a file-backed subject.
 */
async function beforeRows(subject: ReportOnlySubject): Promise<WriteSnapshot> {
  if (subject.stack === undefined) return new Map();
  const rows = await snapshotStoreRows(subject.stack.db, subject.stack.stackId);
  const empty = [...rows].filter(([, value]) => value === NO_ROWS_SNAPSHOT).map(([table]) => table);
  expect(empty, "these tables hold no rows, so their half of the pin would prove nothing").toEqual([]);
  return rows;
}
