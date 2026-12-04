/**
 * @file scripts/block-capture-backfill.ts
 * @description Measure the fenced blocks of the documents ingest never captured.
 *
 * ## The state this exists for
 *
 * Capture is decided in one function, `saveSourceDocument`
 * (`packages/wiki/src/dimensions/wiki/source-documents-store.ts`), and always on the SAME
 * transaction that writes the source row. A document ingested before capture existed holds
 * `fenced_blocks_captured_at = NULL` and zero block rows -- and the read surfaces report it
 * honestly as NOT VERIFIED. Honest, and useless for history: a block retrieval over a pre-existing
 * document returns nothing, and a NULL marker cannot be told apart from "the body held no fence".
 *
 * The NULL marker is the whole condition, and re-ingest clears it too: `saveSourceDocument` also
 * captures on the identical-bytes path, through the `reportUnchanged` it delegates that path to,
 * so a source whose bytes never change is measured the moment it is ingested again. This script is
 * for the rows that already exist and no ingest has reached yet. Both are the SAME measurement,
 * handed to the existing `captureSourceBlocks`, which owns extraction, occurrence assignment, and
 * the marker stamp -- and both leave a STAMPED marker alone, because zero block rows under a stamp
 * is a MEASURED zero rather than an unread body.
 *
 * ## Deterministic and provider-free, by construction
 *
 * Nothing here calls a model: there is no prompt, no embedding, no vendor client, and no
 * credential is read. The declaration is checkable by reading the imports -- `captureSourceBlocks`
 * and its pure planner do the work, and the only database this file opens is the one the operator
 * names. It also imports nothing from the KG package, which is what makes the run possible on a
 * machine where the graph's provider is unreachable or absent.
 *
 * ## One transaction per source, and the lock is the second half of the predicate
 *
 * The selection is a snapshot: between reading it and reaching a source, a save-path ingest may
 * have captured that same source. So each source gets its own transaction, and INSIDE it the row
 * is taken `FOR UPDATE` and its marker re-read. The re-check is what makes the run safe to repeat
 * and safe to run beside a live ingest: a source whose marker arrived in the meantime is counted
 * as already-present and left alone, and `captureSourceBlocks` takes the same row lock again
 * (a no-op inside this transaction) before it computes any occurrence.
 *
 * A failure is contained the same way: the source's own transaction rolls back, so its marker
 * stays NULL -- which is exactly "still UNVERIFIED" in the report -- no partial block set is
 * committed, and the run continues. The figures are printed either way and the exit code says so.
 *
 * ## Never the text
 *
 * `wiki.source_documents.content` is written by ingest and by nothing here. This module SELECTs
 * that column, strips the frontmatter IN MEMORY with the save path's own helper, and writes only
 * block rows and the marker. The bytes are therefore unchanged by construction, and the suite
 * asserts it rather than trusting this paragraph.
 *
 * ## The two-way figures, and why the last line is the machine's
 *
 * A store that quietly shrinks cannot be trusted, so the run reports six figures -- considered,
 * captured, written, still UNVERIFIED, skipped as already-present, removals recorded -- and the
 * LAST line is `key=value` tokens a parser can read without guessing. `still UNVERIFIED` is the
 * one that decides the exit code: a zero that cannot be told from "never ran" is the defect this
 * whole feature was opened to fix.
 *
 * ## Why the DSN and the redaction come from the existing script seam
 *
 * `resolveDatabaseUrl` and `redactSecrets` are imported from `scripts/link-candidates-db.ts`
 * rather than restated. A second resolver with the same name is the defect `odd/tasks/
 * advisory-lock-dsn.md` records -- it once had the OPPOSITE precedence to the product's and could
 * open a session on a database the product never consults -- and a second redactor is one more
 * place a driver error's connection string can escape through.
 *
 * ## Invocation
 *
 *     pnpm exec tsx scripts/block-capture-backfill.ts
 *
 * Direct and offline. `AKS_DATABASE_URL` / `DATABASE_URL` name the database (the test resolver's
 * default answers when neither does), no flag is added, and nothing is registered as a CLI
 * command: this product has no CLI surface to extend.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import type { DatabaseHandle } from "@repo/foundation";
import { bindStack } from "../packages/wiki/src/utils/embeddings-tenant.js";
import { captureSourceBlocks } from "../packages/wiki/src/utils/fenced-blocks-store.js";
import { parseFrontmatterStatus } from "../packages/wiki/src/utils/markdown.js";
import { redactSecrets, resolveDatabaseUrl } from "./link-candidates-db.js";

/** Seconds to wait for a connection before failing, matching `createDimensionsDatabase`. */
const DB_CONNECT_TIMEOUT_SECONDS = 10;

/** Seconds allowed for the pool to drain on close. */
const DB_CLOSE_TIMEOUT_SECONDS = 5;

/** Exit code of a run that finished with every source verified. */
const EXIT_VERIFIED = 0;

/** Exit code of a run that left a source UNVERIFIED or could not capture one. */
const EXIT_INCOMPLETE = 1;

/** What a run is asked for. */
export interface BackfillOptions {
  /** Handle to the database the run reads and writes; the tenant is bound per source. */
  db: DatabaseHandle;
  /**
   * Read only this Stack's sources.
   *
   * Absent by default, because the case the backfill exists for is "every document that predates
   * capture", across the database. A caller that owns one Stack -- a test, or an operator
   * repairing one tenant -- narrows it here instead of filtering the report afterwards.
   */
  stackId?: string;
}

/** One source the run could not capture, named so a reader can find it again. */
export interface BackfillFailure {
  stackId: string;
  sourceIdentity: string;
  /** Why it failed, already through the redactor. */
  reason: string;
}

/** The six figures a run reports, plus the sources it could not capture. */
export interface BlockCaptureBackfillReport {
  sourcesConsidered: number;
  sourcesCaptured: number;
  blocksWritten: number;
  sourcesUnverified: number;
  /** Block rows the store already held for the sources this run did not capture. */
  blocksSkippedAsAlreadyPresent: number;
  removalsRecorded: number;
  failures: readonly BackfillFailure[];
}

/** A source, keyed by the pair every block table hangs off. */
interface SourceRef {
  stackId: string;
  sourceIdentity: string;
}

/** What one source's own transaction decided. */
type SourceOutcome =
  | { kind: "captured"; blocksWritten: number; removalsRecorded: number }
  | { kind: "skipped"; blocksAlreadyPresent: number };

/** One candidate row, as the selection returns it. */
interface UncapturedSourceRow extends Record<string, unknown> {
  stack_id: string;
  source_identity: string;
}

/** The locked source row: the text to measure, and the marker to re-check. */
interface LockedSourceRow extends Record<string, unknown> {
  content: string;
  captured_at: string | null;
}

/** A `count(*)::int`, as the driver returns it. */
interface CountRow extends Record<string, unknown> {
  total: number;
}

/** A session on the operator's database, plus the one way to release it. */
interface DatabaseSession {
  db: DatabaseHandle;
  close(): Promise<void>;
}

/**
 * Capture every block of every source whose marker is still NULL.
 *
 * The failure containment and the two-phase check are described in the file header; what this
 * function decides is only the ORDER -- selection first, then one isolated transaction per source,
 * then a fresh count of what is still unverified, so the report describes the store as it is when
 * the run ends rather than what the run intended.
 *
 * @param options - The handle to use and the optional Stack to scope to.
 * @returns The run's figures, including the sources it could not capture.
 */
export async function backfillBlockCapture(
  options: BackfillOptions,
): Promise<BlockCaptureBackfillReport> {
  const candidates = await listUncapturedSources(options.db, options.stackId);
  const totals = { sourcesCaptured: 0, blocksWritten: 0, blocksSkipped: 0, removalsRecorded: 0 };
  const failures: BackfillFailure[] = [];
  for (const source of candidates) {
    try {
      const outcome = await captureOneSource(options.db, source);
      if (outcome.kind === "captured") {
        totals.sourcesCaptured += 1;
        totals.blocksWritten += outcome.blocksWritten;
        totals.removalsRecorded += outcome.removalsRecorded;
      } else {
        totals.blocksSkipped += outcome.blocksAlreadyPresent;
      }
    } catch (error) {
      failures.push({ ...source, reason: redactSecrets(messageOf(error)) });
    }
  }
  return {
    sourcesConsidered: candidates.length,
    sourcesCaptured: totals.sourcesCaptured,
    blocksWritten: totals.blocksWritten,
    sourcesUnverified: await countUnverifiedSources(options.db, options.stackId),
    blocksSkippedAsAlreadyPresent: totals.blocksSkipped,
    removalsRecorded: totals.removalsRecorded,
    failures,
  };
}

/**
 * Read the sources this run must measure, in an order that does not depend on row order.
 *
 * `order by stack_id, source_identity` is part of the contract, not tidiness: two runs over the
 * same database must produce the same sequence, so a partial run is reproducible and a report can
 * be compared with the previous one line by line.
 *
 * @param db - Handle to read with.
 * @param stackId - Stack to narrow to, or undefined for every Stack.
 * @returns One entry per source whose blocks were never measured.
 */
async function listUncapturedSources(
  db: DatabaseHandle,
  stackId: string | undefined,
): Promise<SourceRef[]> {
  const rows = await db.execute<UncapturedSourceRow>(sql`
    select stack_id, source_identity from wiki.source_documents
    where fenced_blocks_captured_at is null and ${stackPredicate(stackId)}
    order by stack_id asc, source_identity asc
  `);
  return rows.map((row) => ({ stackId: row.stack_id, sourceIdentity: row.source_identity }));
}

/**
 * Count the sources still carrying a NULL marker -- the figure the exit code reads.
 *
 * Taken AFTER the loop and against the same scope as the selection, so a source a concurrent run
 * captured in the meantime is not reported as this run's unfinished work, and a source this run
 * failed on is.
 *
 * @param db - Handle to read with.
 * @param stackId - Stack to narrow to, or undefined for every Stack.
 * @returns How many sources are still unverified.
 */
async function countUnverifiedSources(
  db: DatabaseHandle,
  stackId: string | undefined,
): Promise<number> {
  const rows = await db.execute<CountRow>(sql`
    select count(*)::int as total from wiki.source_documents
    where fenced_blocks_captured_at is null and ${stackPredicate(stackId)}
  `);
  return rows[0]!.total;
}

/**
 * The optional Stack narrowing, as a predicate the queries can compose.
 *
 * `true` rather than an empty fragment so both statements keep one shape: the WHERE clause is the
 * same text whether the run is scoped or not, which is what keeps the scoped and unscoped counts
 * comparable instead of two slightly different queries.
 *
 * @param stackId - Stack to narrow to, or undefined.
 * @returns A SQL predicate.
 */
function stackPredicate(stackId: string | undefined) {
  return stackId === undefined ? sql`true` : sql`stack_id = ${stackId}`;
}

/**
 * Measure one source inside its own transaction, re-checking the marker under the row lock.
 *
 * ## Why the marker is re-read here rather than trusted from the selection
 *
 * The selection is a snapshot taken before any work; by the time this source is reached, a
 * save-path ingest (or a concurrent backfill) may have captured it. Reading the marker on the
 * locked row is what makes "considered" and "captured" the same fact seen twice, and it is what
 * keeps this run from re-planning occurrences over rows another writer just committed.
 *
 * ## Why the figures are deltas of row counts
 *
 * `captureSourceBlocks` returns nothing -- it is the save path's step, not a reporting one. Its
 * effect is the row set, so the counts around the call are the measurement: a source whose marker
 * was NULL has no live rows, so the delta is exactly the rows it inserted, and the removal delta
 * is exactly the occurrences it recorded.
 *
 * @param db - Pooled handle, used to open the transaction.
 * @param source - The source to measure.
 * @returns What was written, or how many blocks were already present.
 */
async function captureOneSource(db: DatabaseHandle, source: SourceRef): Promise<SourceOutcome> {
  return db.transaction(async (scope) => {
    const tx = scope as unknown as DatabaseHandle;
    await bindStack(tx, source.stackId);
    const locked = await lockSourceRow(tx, source);
    if (locked === null || locked.captured_at !== null) {
      return { kind: "skipped", blocksAlreadyPresent: await countRows(tx, source, "blocks") };
    }
    const blocksBefore = await countRows(tx, source, "blocks");
    const removalsBefore = await countRows(tx, source, "removals");
    const body = parseFrontmatterStatus(locked.content).body;
    await captureSourceBlocks(tx, source.stackId, source.sourceIdentity, body);
    return {
      kind: "captured",
      blocksWritten: (await countRows(tx, source, "blocks")) - blocksBefore,
      removalsRecorded: (await countRows(tx, source, "removals")) - removalsBefore,
    };
  });
}

/**
 * Take this source's row `FOR UPDATE` and read what the transaction needs from it.
 *
 * The lock is the store's own discipline (`fenced-blocks-store.ts`, `lockSourceRow`): the row that
 * identifies the source is the one thing two writers must agree on, so holding it for the rest of
 * the transaction serializes "read the marker, decide, capture" over exactly one row. `FOR UPDATE`
 * on this statement means the decision below cannot be made against a marker another transaction
 * is about to change.
 *
 * @param tx - Bound transaction handle.
 * @param source - The source to lock and read.
 * @returns The stored text and the marker, or null when the row is gone.
 */
async function lockSourceRow(
  tx: DatabaseHandle,
  source: SourceRef,
): Promise<{ content: string; captured_at: string | null } | null> {
  const rows = await tx.execute<LockedSourceRow>(sql`
    select content, fenced_blocks_captured_at::text as captured_at
    from wiki.source_documents
    where stack_id = ${source.stackId} and source_identity = ${source.sourceIdentity}
    for update
  `);
  const row = rows[0];
  return row === undefined ? null : { content: row.content, captured_at: row.captured_at };
}

/**
 * Count this source's block rows, or its recorded removals.
 *
 * Two tables, one function, because the statements differ by nothing else and the caller needs
 * before-and-after pairs of the same measurement. `table` is a closed vocabulary rather than a
 * string parameter so no caller can name a third table.
 *
 * @param tx - Bound transaction handle.
 * @param source - The source to count.
 * @param table - Which of the two block tables to count.
 * @returns The row count.
 */
async function countRows(
  tx: DatabaseHandle,
  source: SourceRef,
  table: "blocks" | "removals",
): Promise<number> {
  const rows =
    table === "blocks"
      ? await tx.execute<CountRow>(sql`
          select count(*)::int as total from wiki.fenced_blocks
          where stack_id = ${source.stackId} and source_identity = ${source.sourceIdentity}
        `)
      : await tx.execute<CountRow>(sql`
          select count(*)::int as total from wiki.removed_fenced_blocks
          where stack_id = ${source.stackId} and source_identity = ${source.sourceIdentity}
        `);
  return rows[0]!.total;
}

/**
 * The six figures as one machine-parseable line, which is the last thing a run prints.
 *
 * `key=value` tokens rather than prose or JSON: a parser must be able to read the figures without
 * guessing at punctuation, and a human must be able to read the same line without a tool. The keys
 * are stable and are not derived from anything that can drift, and their ORDER is the order the
 * figures are stated in.
 *
 * @param report - The run's figures.
 * @returns One line.
 */
function figuresLine(report: BlockCaptureBackfillReport): string {
  return [
    "block-capture-backfill",
    `considered=${report.sourcesConsidered}`,
    `captured=${report.sourcesCaptured}`,
    `written=${report.blocksWritten}`,
    `unverified=${report.sourcesUnverified}`,
    `skipped_already_present=${report.blocksSkippedAsAlreadyPresent}`,
    `removals=${report.removalsRecorded}`,
  ].join(" ");
}

/**
 * Everything a run prints, in order: the human summary, then the machine's line LAST.
 *
 * The two halves are deliberately in one renderer. A reader gets the names and a parser gets the
 * `key=value` tokens, and keeping the tokens at the END of this value is what makes "the script's
 * last line" a property of one function instead of a fact about the order two `console.log` calls
 * happen to run in.
 *
 * @param report - The run's figures.
 * @returns The lines to print, figures line last.
 */
export function renderBackfillReport(report: BlockCaptureBackfillReport): string[] {
  return [
    "Fenced-block capture backfill",
    `  sources considered:                 ${report.sourcesConsidered}`,
    `  sources captured:                   ${report.sourcesCaptured}`,
    `  blocks written:                     ${report.blocksWritten}`,
    `  sources still UNVERIFIED after the run: ${report.sourcesUnverified}`,
    `  blocks skipped as already-present:  ${report.blocksSkippedAsAlreadyPresent}`,
    `  removals recorded:                  ${report.removalsRecorded}`,
    ...failureLines(report.failures),
    figuresLine(report),
  ];
}

/**
 * How one failure, or a clean run, is stated in the summary.
 *
 * @param failures - The sources this run could not capture.
 * @returns One line when there were none, one per failure otherwise.
 */
function failureLines(failures: readonly BackfillFailure[]): string[] {
  if (failures.length === 0) return ["  failures: none"];
  return [
    `  failures: ${failures.length}`,
    ...failures.map((entry) => `    ${entry.stackId}/${entry.sourceIdentity}: ${entry.reason}`),
  ];
}

/**
 * The exit code a report earns: 0 only when nothing is left unverified and nothing failed.
 *
 * Both conditions are checked. A failure already leaves its source unverified, so the second test
 * is redundant today and is kept anyway: it is the one that still holds if a future failure mode
 * leaves a marker set while losing the work, and an exit code is the wrong place to rely on an
 * invariant it does not state.
 *
 * @param report - The run's figures.
 * @returns `0` for a finished, fully verified run; `1` otherwise.
 */
export function exitCodeFor(report: BlockCaptureBackfillReport): number {
  return report.failures.length === 0 && report.sourcesUnverified === 0
    ? EXIT_VERIFIED
    : EXIT_INCOMPLETE;
}

/**
 * Open the pooled session the direct run uses, on the database the operator named.
 *
 * One connection (`max: 1`): every source is captured in its own transaction and the loop is
 * sequential, so a second connection could only be a second writer on a table this run is
 * serializing by row lock.
 *
 * @returns The handle and its closer.
 */
async function openDatabase(): Promise<DatabaseSession> {
  const client = postgres(resolveDatabaseUrl(), {
    max: 1,
    connect_timeout: DB_CONNECT_TIMEOUT_SECONDS,
  });
  return {
    db: drizzle(client) as unknown as DatabaseHandle,
    close: () => client.end({ timeout: DB_CLOSE_TIMEOUT_SECONDS }),
  };
}

/**
 * Run the backfill over every Stack, print the figures, and return the exit code.
 *
 * The figures line is printed even when sources failed, because "the run finished and this is what
 * is still unverified" is a different fact from "the run crashed" and only the first one is useful
 * to whoever has to run it again.
 *
 * @returns The process exit code.
 */
async function main(): Promise<number> {
  const session = await openDatabase();
  try {
    const report = await backfillBlockCapture({ db: session.db });
    for (const line of renderBackfillReport(report)) console.log(line);
    return exitCodeFor(report);
  } finally {
    await session.close();
  }
}

/**
 * Any thrown value as one line, without letting a connection string through.
 *
 * @param error - Whatever was caught.
 * @returns The message, or the value coerced to text.
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Only the command entry runs the backfill; importing this module for its core does not. */
const invokedDirectly =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error(redactSecrets(`block-capture-backfill failed: ${messageOf(error)}`));
      process.exitCode = EXIT_INCOMPLETE;
    });
}
