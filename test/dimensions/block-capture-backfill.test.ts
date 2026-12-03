/**
 * @file test/dimensions/block-capture-backfill.test.ts
 * @description T2-T4 of `odd/tasks/block-capture-backfill.md` (S1-S7): the backfill's rules, read
 * back from the database instead of from the run's own answer.
 *
 * ## Why the historical row is inserted with raw SQL
 *
 * The suite is about documents ingested BEFORE capture existed. `saveSourceDocument` captures on
 * its own transaction, so it can no longer produce that state; the raw insert is the only way to
 * state it, and it is exactly the state every pre-capture row is in. S4 then needs the save path
 * TOO, which is why one case writes the same document both ways and compares the rows.
 *
 * ## Why every rule is asserted against the table
 *
 * The rules are about what a later reader finds -- a block row that now exists, a marker that can
 * be told apart from "nobody looked", a `content` column whose bytes did not move, a second run
 * that wrote nothing -- and a run that reported the right numbers while writing none of it would
 * pass a return-value check. So each case reads `wiki.fenced_blocks` and `wiki.source_documents`
 * through the raw-SQL fixture, and asserts the run's OWN figures separately where a rule names
 * them (S7, and the counts each case's run must produce). Every case scopes the run to the Stack
 * it provisioned, so a sibling suite's sources in this process's shared database can neither be
 * captured nor counted by it.
 *
 * ## Why the cases are named functions and the `it`s are one line each
 *
 * The house rule counts a `describe` callback as one function, and five inline cases exceed it.
 * Naming the case and registering it is also the honest shape here: the `describe` reads as the
 * list of rules, and each function is one rule with its own Stack.
 *
 * ## Why the suite lives here and not next to the script
 *
 * `scripts/*.test.ts` is where a script's own unit tests live, and this suite is not that: it
 * needs a real, migrated Postgres and the dimension fixtures, which is what `test/dimensions/`
 * is. Nothing here asserts an internal shape -- the public surface is `backfillBlockCapture`
 * and the figures it reports.
 */
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";
import { provisionStack, wikiReachable } from "../fixtures/stack-harness.js";
import type { KgPostgresHarness } from "../fixtures/kg-postgres.js";
import {
  FENCED_BLOCK,
  FENCED_BODY,
  FENCED_DOCUMENT,
  UNFENCED_DOCUMENT,
  blockRowCount,
  blockRows,
  captureMarker,
  seedUncapturedSource,
  storedContent,
} from "../fixtures/block-capture-backfill-harness.js";
import { backfillBlockCapture, exitCodeFor, renderBackfillReport } from "../../scripts/block-capture-backfill.js";
import type { BlockCaptureBackfillReport } from "../../scripts/block-capture-backfill.js";
import { hashBlockBytes } from "../../packages/wiki/src/utils/fenced-blocks.js";
import { bindStack } from "../../packages/wiki/src/utils/embeddings-tenant.js";
import { saveSourceDocument } from "../../packages/wiki/src/dimensions/wiki/source-documents-store.js";

/** Identities the cases seed, one per situation the rules name. */
const HISTORICAL = "https://backfill.test/historical";
const SAVED = "https://backfill.test/saved";
const BACKFILLED = "https://backfill.test/backfilled";
const UNFENCED = "https://backfill.test/unfenced";
const REPEATED = "https://backfill.test/repeated";
const CONCURRENT = "https://backfill.test/concurrent";

/** The one row {@link FENCED_DOCUMENT} must yield, stated against the body it came from. */
const EXPECTED_ROW = {
  content_hash: hashBlockBytes(FENCED_BLOCK),
  occurrence: 1,
  position: FENCED_BODY.indexOf(FENCED_BLOCK),
  block: FENCED_BLOCK,
  kind: "code" as const,
  lang: "js",
};

/**
 * The historical case (S1-S5): a source row written before capture existed.
 *
 * Asserts the state BEFORE the run as well, because the run's own success is unremarkable once
 * the "before" is not: zero block rows and a NULL marker are what prove the insert skipped the
 * save path entirely.
 */
async function historicalCase(): Promise<void> {
  const { harness, release } = await provisionStack("block-backfill");
  try {
    await seedUncapturedSource(harness, HISTORICAL, FENCED_DOCUMENT);
    expect(await blockRows(harness, HISTORICAL)).toEqual([]);
    expect(await captureMarker(harness, HISTORICAL)).toBeNull();

    const report = await backfillBlockCapture({ db: harness.db, stackId: harness.stackId });

    expect(await blockRows(harness, HISTORICAL)).toEqual([EXPECTED_ROW]);
    expect(await captureMarker(harness, HISTORICAL)).not.toBeNull();
    expect(await storedContent(harness, HISTORICAL)).toBe(FENCED_DOCUMENT);
    expect(report).toMatchObject({
      sourcesConsidered: 1,
      sourcesCaptured: 1,
      blocksWritten: 1,
      sourcesUnverified: 0,
      blocksSkippedAsAlreadyPresent: 0,
      removalsRecorded: 0,
      failures: [],
    });
  } finally {
    await release();
  }
}

/**
 * S4: the same document reaches the database two ways and yields the same rows.
 *
 * Every column that is not an identity or a timestamp is compared, which includes `occurrence`,
 * `position` and `content_hash` -- the three the strip and the occurrence rule decide.
 */
async function identicalRowsCase(): Promise<void> {
  const { harness, release } = await provisionStack("block-backfill");
  try {
    await saveSourceDocument(harness.db, harness.stackId, {
      title: "Saved",
      document: FENCED_DOCUMENT,
      source: SAVED,
    });
    await seedUncapturedSource(harness, BACKFILLED, FENCED_DOCUMENT);

    await backfillBlockCapture({ db: harness.db, stackId: harness.stackId });

    const saved = await blockRows(harness, SAVED);
    expect(saved).toEqual([EXPECTED_ROW]);
    expect(await blockRows(harness, BACKFILLED)).toEqual(saved);
  } finally {
    await release();
  }
}

/** S6: a body with no fence ends MEASURED -- zero rows and a marker, never a NULL marker. */
async function measuredZeroCase(): Promise<void> {
  const { harness, release } = await provisionStack("block-backfill");
  try {
    await seedUncapturedSource(harness, UNFENCED, UNFENCED_DOCUMENT);
    expect(await captureMarker(harness, UNFENCED)).toBeNull();

    const report = await backfillBlockCapture({ db: harness.db, stackId: harness.stackId });

    expect(await blockRowCount(harness, UNFENCED)).toBe(0);
    expect(await captureMarker(harness, UNFENCED)).not.toBeNull();
    expect(report).toMatchObject({
      sourcesConsidered: 1,
      sourcesCaptured: 1,
      blocksWritten: 0,
      sourcesUnverified: 0,
    });
  } finally {
    await release();
  }
}

/** S7: a second run over the same database captures nothing and writes no rows. */
async function idempotentCase(): Promise<void> {
  const { harness, release } = await provisionStack("block-backfill");
  try {
    await seedUncapturedSource(harness, REPEATED, FENCED_DOCUMENT);
    await backfillBlockCapture({ db: harness.db, stackId: harness.stackId });
    const afterFirst = await blockRows(harness, REPEATED);

    const second = await backfillBlockCapture({ db: harness.db, stackId: harness.stackId });

    expect(await blockRows(harness, REPEATED)).toEqual(afterFirst);
    expect(second).toMatchObject({
      sourcesConsidered: 0,
      sourcesCaptured: 0,
      blocksWritten: 0,
      sourcesUnverified: 0,
      blocksSkippedAsAlreadyPresent: 0,
      removalsRecorded: 0,
      failures: [],
    });
  } finally {
    await release();
  }
}

/** How long a case waits for both runs to queue behind the row lock it holds. */
const LOCK_QUEUE_TIMEOUT_MS = 5_000;

/** Interval between two looks at the server's lock waits. */
const LOCK_QUEUE_POLL_MS = 20;

/** A promise one scope resolves and another awaits, so a signal can cross a transaction. */
interface Gate {
  readonly opened: Promise<void>;
  open(): void;
}

/**
 * A gate nobody has opened yet.
 *
 * @returns The gate, with the resolver it exposes as `open`.
 */
function gate(): Gate {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open: () => open() };
}

/**
 * Wait, without spinning.
 *
 * @param milliseconds - How long to wait.
 * @returns A promise that settles after the delay.
 */
function afterDelay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

/**
 * How many sessions on this database are blocked on a lock right now.
 *
 * The server's own view, not a timer: a run that is stuck behind the row lock shows up as
 * `wait_event_type = 'Lock'` while it waits, which is the only observable that says "this run has
 * selected the source and is now contending for it" rather than "this run has probably started".
 *
 * @param harness - The provisioned Stack, whose database the runs share.
 * @returns The number of waiting sessions.
 */
async function lockWaitCount(harness: KgPostgresHarness): Promise<number> {
  const rows = await harness.db.execute<{ waiting: number }>(sql`
    select count(*)::int as waiting from pg_stat_activity
    where datname = current_database() and wait_event_type = 'Lock'
  `);
  return rows[0]!.waiting;
}

/**
 * Wait until `expected` sessions are queued on a lock, or fail loudly.
 *
 * Recursive rather than a `while` loop so the wait reads as "check once, then check again later".
 * A timeout is a THROWN failure, never a quietly degraded run: a case that continued without both
 * runs queued would be asserting over an overlap that never happened.
 *
 * @param harness - The provisioned Stack.
 * @param expected - How many runs must be waiting.
 * @param budget - Milliseconds still allowed; decremented per attempt.
 */
async function waitForLockQueue(
  harness: KgPostgresHarness,
  expected: number,
  budget: number = LOCK_QUEUE_TIMEOUT_MS,
): Promise<void> {
  if ((await lockWaitCount(harness)) >= expected) return;
  if (budget <= 0) {
    throw new Error(
      `${expected} runs never queued behind the row lock within ${LOCK_QUEUE_TIMEOUT_MS}ms`,
    );
  }
  await afterDelay(LOCK_QUEUE_POLL_MS);
  await waitForLockQueue(harness, expected, budget - LOCK_QUEUE_POLL_MS);
}

/**
 * Hold the source's row lock until `released` opens, the way a live writer would.
 *
 * The tenant is bound first for the same reason the store binds it: `wiki.source_documents` is
 * under a tenant policy, and an unbound session would take no lock on a row it cannot see.
 *
 * @param harness - The provisioned Stack.
 * @param held - Opened once the row is held.
 * @param released - Awaited before the transaction commits, which is what frees the row.
 */
async function holdSourceRow(
  harness: KgPostgresHarness,
  held: Gate,
  released: Gate,
): Promise<void> {
  await harness.db.transaction(async (scope) => {
    const tx = scope as unknown as DatabaseHandle;
    await bindStack(tx, harness.stackId);
    await tx.execute(sql`
      select 1 from wiki.source_documents
      where stack_id = ${harness.stackId} and source_identity = ${CONCURRENT}
      for update
    `);
    held.open();
    await released.opened;
  });
}

/**
 * S3: two overlapping runs over ONE source capture it once.
 *
 * The row lock plus the in-transaction re-check are the rule, and two runs over the same source
 * are the only way to observe it. Both orders are legitimate -- either run may be the one that
 * takes the row first -- so every assertion below is on the pair, never on which run won.
 *
 * ## Why the overlap is arranged instead of raced
 *
 * Starting both runs in the same tick is not an overlap, it is a hope: the losing run's selection
 * can land after the winner commits, it then considers NO source, and the case asserts over one
 * run instead of two (observed: `[1, 0]`). So this case takes the row lock FIRST, starts both runs
 * against it, and only releases it once the server reports both of them blocked on a lock. At that
 * point each has certainly read the candidate -- selection happens before the lock, and neither
 * can have committed -- so "both considered it, exactly one captured it" is a fact.
 *
 * ## Why the ROWS alone cannot pin this rule
 *
 * They used to be the whole assertion, and they were not enough: the plan is idempotent, so a
 * second run that reaches the source WITHOUT the lock still finds the live row and plans no
 * write. One block row, one written block, no failure -- green with the lock deleted, measured.
 * The difference the lock makes is not in the table, it is in the DECISION: a run that re-captures
 * reports `sourcesCaptured: 1` a second time. So the figures are the evidence, and the rows stay
 * as the backstop that the decision was also correct.
 */
async function concurrentCase(): Promise<void> {
  const { harness, release } = await provisionStack("block-backfill");
  try {
    await seedUncapturedSource(harness, CONCURRENT, FENCED_DOCUMENT);

    const held = gate();
    const released = gate();
    const holder = holdSourceRow(harness, held, released);
    await held.opened;

    const runs = Promise.all([
      backfillBlockCapture({ db: harness.db, stackId: harness.stackId }),
      backfillBlockCapture({ db: harness.db, stackId: harness.stackId }),
    ]);
    await waitForLockQueue(harness, 2);
    released.open();

    const reports = await runs;
    await holder;

    // Both runs reached the source: each read the candidate before the winner could commit.
    expect(reports.map((report) => report.sourcesConsidered)).toEqual([1, 1]);

    // The rule: exactly ONE run captured it. A run that re-captured reports `sourcesCaptured: 1`
    // a second time -- one capturer and one other, never two of either.
    const capturers = reports.filter((report) => report.sourcesCaptured === 1);
    const others = reports.filter((report) => report.sourcesCaptured === 0);
    expect(capturers).toHaveLength(1);
    expect(others).toHaveLength(1);

    // And the one that did not capture met the lock: the marker the winner committed, read again
    // inside its own transaction, is what turned it into "already present" instead of a capture.
    expect(others[0]!.blocksSkippedAsAlreadyPresent).toBe(1);

    // The backstop: the decision above left the table with exactly the rows one capture yields.
    expect(await blockRows(harness, CONCURRENT)).toEqual([EXPECTED_ROW]);
    expect(reports.map((report) => report.blocksWritten).reduce((sum, value) => sum + value, 0)).toBe(1);
    expect(reports.flatMap((report) => report.failures)).toEqual([]);
  } finally {
    await release();
  }
}

/**
 * S7's reporting half: the six figures, the exit code, and a last line a parser can read.
 *
 * No database: this is the shape of the report, and the figures below are the run's own values
 * carried through. The tokens are pinned EXACTLY, in the order the figures are stated, because a
 * machine reads this line and a reordering would be invisible to every other case in this file.
 */
function reportShapeCase(): void {
  const report: BlockCaptureBackfillReport = {
    sourcesConsidered: 3,
    sourcesCaptured: 2,
    blocksWritten: 2,
    sourcesUnverified: 1,
    blocksSkippedAsAlreadyPresent: 4,
    removalsRecorded: 1,
    failures: [],
  };

  const lines = renderBackfillReport(report);
  const lastLine = lines.at(-1) ?? "";
  expect(lastLine).toBe(
    "block-capture-backfill considered=3 captured=2 written=2 unverified=1 " +
      "skipped_already_present=4 removals=1",
  );
  expect(lastLine.split(" ").slice(1)).toHaveLength(6);
  expect(lines.slice(0, -1)).toContain("  sources still UNVERIFIED after the run: 1");
  expect(exitCodeFor(report)).toBe(1);
  expect(exitCodeFor({ ...report, sourcesUnverified: 0 })).toBe(0);
  const failure = { stackId: "s", sourceIdentity: "i", reason: "boom" };
  expect(exitCodeFor({ ...report, sourcesUnverified: 0, failures: [failure] })).toBe(1);
}

/** The block table must exist for these cases to mean anything; the probe is the suites' own. */
const harnessReachable = await wikiReachable("block-backfill");

describe.skipIf(!harnessReachable)("the fenced-block backfill", () => {
  it("captures the blocks of a source that predates capture (S1-S5)", historicalCase);
  it("produces the same rows the save path produces for the same document (S4)", identicalRowsCase);
  it("marks a source with no fences as a MEASURED zero, never NULL (S6)", measuredZeroCase);
  it("captures nothing on a second run and reports zero work (S7)", idempotentCase);
  it("never captures one source twice when two runs overlap (S3)", concurrentCase);
  it("reports six figures with a machine-parseable last line (S7)", reportShapeCase);
});
