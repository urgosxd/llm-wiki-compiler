/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/flip-certificate.test.ts
 * @description The flip certificate, as the suite window runs it: the frozen fixture is READ, the
 * double capture is compared FIRST, and only then is the projection measured against the freeze.
 *
 * ## What fails here on purpose, and why that is the right shape
 *
 * The frozen capture has not been taken (`S34`/`L56`: it is the first thing owed to the suite window),
 * so the first case throws instead of skipping. A skip would report the certificate as green while
 * asserting nothing, which is the failure mode the database gate in this package exists to refuse.
 *
 * ## Why the double capture comes before the flip comparison
 *
 * Two captures of one estate, taken in the same transaction, must agree. If they do not, the
 * expectations are not stable, the non-determinism is the finding, and freezing them would encode it as
 * truth — so that case runs first and its report says exactly that.
 */
import { readFileSync } from "node:fs";

import { sql } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";

import {
  captureStack,
  captureStackTwice,
  CERTIFICATE_PROVENANCE,
  FROZEN_CERTIFICATE_PATH,
} from "./flip-capture.js";
import type { FlipCapture } from "./flip-capture.js";
import { compareCaptures, describeReport, readCertificate } from "./flip-certificate.js";
import type { CertificateReport } from "./flip-certificate.js";
import { projectIntoScratchSchema } from "./live-projection.js";
import { createLiveShapeTables, scratchSchemaName } from "./projection-materialization.js";
import { assertStampsAreDeclared, describeStability, stabilityOf } from "./flip-stability.js";
import { inTransaction, shadowFixtureContext } from "./shadow-emission-harness.js";
import { writeAllWritersCorpus } from "./writer-corpus-harness.js";

/** This process's database, its observer and the skip gate every database-backed suite shares. */
const context = await shadowFixtureContext("The flip certificate suite needs a Postgres database.");
const { driver, skipped } = context;

afterAll(async () => {
  await context.dropFixtures();
  // The pinned estate is created directly, so the driver's fixture book does not own it.
  if (!skipped) {
    await inTransaction(context.url, (tx) =>
      tx.execute(sql`delete from stacks where id = ${PINNED_STACK}`),
    ).catch(() => undefined);
  }
});

/**
 * The Stack id the certificate was frozen on. The estate must be the SAME estate, or the keys are not
 * the same keys: the attribution tables are keyed by the subject identity plus `document.source_hash`,
 * which is derived from `kg-shadow/<stackId>/<label>.md`. A random Stack id therefore makes both
 * attribution tables compare ZERO cells — and the comparator refuses that as an empty population
 * rather than reporting `total=0`, which is exactly how this case was caught.
 */
const PINNED_STACK = "00000000-0000-4000-8000-00000000f11f";

/**
 * The five-writer corpus on the PINNED Stack, so every key and every `source_hash` is run-invariant.
 *
 * @returns The pinned Stack id.
 */
async function pinnedCorpus(): Promise<string> {
  const pinned = {
    ...context.driver,
    newStack: async (): Promise<string> => {
      await inTransaction(context.url, (tx) =>
        tx.execute(
          sql`insert into stacks (id, name, domain) values (${PINNED_STACK}, 'kg-flip-pinned', 'kg-flip-pinned')`,
        ),
      );
      return PINNED_STACK;
    },
  };
  // A previous case in this process may have left the estate behind; the corpus writes into it.
  await inTransaction(context.url, (tx) => tx.execute(sql`delete from stacks where id = ${PINNED_STACK}`));
  const { stackId } = await writeAllWritersCorpus(context.url, pinned);
  return stackId;
}

/** The frozen fixture, or `undefined` when the capture has not been taken yet. */
function frozenText(): string | undefined {
  try {
    return readFileSync(new URL("./fixtures/flip-certificate.json", import.meta.url), "utf8");
  } catch {
    return undefined;
  }
}

/**
 * Capture the corpus from a SCRATCH REPLAY of its `graph_events`, which is the post-`(c)` instrument.
 *
 * The four policy tables the capture reads live in a `kg_replay_` schema this function creates, drops
 * and never leaves behind, and the LIVE graph tables are not read at all: the projection is built from
 * the log by `projectIntoScratchSchema`, which is the SAME `projectStack` body the live write runs. So
 * the comparison is "does replaying `graph_events` reproduce the frozen estate", not "do the tables
 * agree with themselves" — the distinction L61's empty-population guard was written for.
 *
 * One live reference is unavoidable and is stated rather than hidden: `stack_documents` supplies the
 * `source_hash` an attribution key is built from. It is not one of the four projection tables and it is
 * outside S2's Alcance, so it is reference data for the KEY, never a compared side.
 *
 * @param stackId - The pinned Stack whose log is replayed.
 * @returns The capture, its tables read from the scratch schema the replay wrote.
 */
async function captureScratchReplay(stackId: string): Promise<FlipCapture> {
  return inTransaction(context.url, async (tx) => {
    const schema = scratchSchemaName();
    await tx.execute(sql.raw(`create schema ${schema}`));
    await createLiveShapeTables(tx, schema);
    const stamp = await projectIntoScratchSchema(tx, stackId, schema);
    // Non-vacuity: an empty projection would make every class agree with nothing.
    if (stamp.nodes === 0 || stamp.edges === 0) {
      throw new Error(
        `the scratch replay wrote ${String(stamp.nodes)} nodes and ${String(stamp.edges)} edges, so the ` +
          "certificate would be comparing an empty projection",
      );
    }
    const capture = await captureStack(tx, stackId, "working-tree", undefined, schema);
    await tx.execute(sql.raw(`drop schema ${schema} cascade`));
    return capture;
  });
}

/** Capture the CURRENT tree's rows for the corpus, which is the side the projection produced. */
async function captureCurrent(stackId: string): Promise<FlipCapture> {
  const producedBy = process.env["KG_FLIP_CAPTURE_PRODUCED_BY"] ?? "working-tree";
  const [first] = await inTransaction(context.url, (tx) =>
    captureStackTwice(tx, stackId, producedBy),
  );
  return first;
}

it.skipIf(skipped)(
  "the frozen certificate exists, and it records BOTH the commit and the provenance sentence (S34)",
  () => {
    const text = frozenText();
    // Deliberately a failure and not a skip: the capture is OWED, and an owed artifact must be visible.
    if (text === undefined) {
      throw new Error(
        `the flip certificate is missing: ${FROZEN_CERTIFICATE_PATH} does not exist. Run the capture ` +
          "harness in a scratch worktree at bc5920ff (scratch container, the five-writer corpus, twice) " +
          `and freeze the result at ${FROZEN_CERTIFICATE_PATH} — the capture is the first thing owed to ` +
          "the suite window, ahead of (c)",
      );
    }
    const frozen = readCertificate(text);
    // These are what `bc5920ff` WROTE, not a spec — and the fixture says so in its own body.
    expect(frozen.producedBy).toBe("bc5920ff");
    expect(frozen.provenance).toBe(CERTIFICATE_PROVENANCE);
    expect(frozen.tables).toHaveLength(4);
    expect(frozen.events.length).toBeGreaterThan(0);
  },
);

it.skipIf(skipped)(
  "two captures of one estate are STABLE, with the wall-clock class classified rather than totalled (S34g)",
  async () => {
    // A column the policy no longer classifies must fail by name instead of staying exempt by inertia.
    assertStampsAreDeclared();
    const { stackId } = await writeAllWritersCorpus(context.url, driver);
    const producedBy = process.env["KG_FLIP_CAPTURE_PRODUCED_BY"] ?? "working-tree";
    const [first, second] = await inTransaction(context.url, (tx) =>
      captureStackTwice(tx, stackId, producedBy),
    );
    const verdict = stabilityOf(first, second);
    console.log(describeStability(verdict));

    // CURRENT TRUTH, NOT ASPIRATION — the vintage, asserted as it is.
    //
    // The freeze decision, which is what this case is for: a disagreement outside the wall-clock class
    // is real non-determinism, and the certificate must not be frozen from it.
    expect(verdict.freezable).toBe(true);
    expect(verdict.nonDeterminism).toEqual([]);
    expect(verdict.rowConflicts).toEqual([]);
    //
    // The SIZE of `meaningChanges` is deliberately NOT pinned. This tree still writes the clocks with
    // `now()` (`(c)` has not started), so a stored clock disagrees with the instant its own log states
    // only when the two land in DIFFERENT milliseconds — which makes the count a coincidence of the
    // machine's clock rather than a property of the system (measured 12 on the captured estate, 1 on
    // this one: same code, same corpus). Pinning either number would pin the scheduler. What IS stable
    // is the shape, and it is what this asserts: every meaning change is one of the EXEMPT columns,
    // carrying its class, its findings and a non-zero key count.
    //
    // **(c) INVERTS THE PHENOMENON and must update this case in its own change (S35e):** once the
    // projection writes the dating fact's instant, `meaningChanges` becomes empty and the exemption
    // stops carrying the verdict at all — the assertion to add then is `toHaveLength(0)`.
    for (const change of verdict.meaningChanges) {
      expect(["event-clock", "folded-state"]).toContain(change.policyClass);
      expect(change.findings.length).toBeGreaterThan(0);
      expect(change.keys).toBeGreaterThan(0);
      expect(verdict.exemptColumns.map((column) => `${column.table}.${column.column}`)).toContain(
        `${change.table}.${change.column}`,
      );
    }
    // And no exclusion is silent: the exemption set is reported whole, with its class, its finding and
    // its stamp. The split is pinned because it is the reconciliation of the backward grep: twelve
    // `event-clock` columns carrying `defect_being_fixed` and four `folded-state` instants carrying
    // `meaning_change` (the two `detached_at` and the two `retired_at` the grep found).
    // Counted by membership: `last_seen_at` carries BOTH findings (its value was never the event's time,
    // and its subject moved from "last attempted" to "the latest fact"), so the two counts do not add up
    // to the sixteen.
    const byFinding = (finding: "defect_being_fixed" | "meaning_change"): number =>
      verdict.exemptColumns.filter((column) => column.findings.includes(finding)).length;
    expect(byFinding("defect_being_fixed")).toBe(12);
    expect(byFinding("meaning_change")).toBe(5);
    expect(verdict.exemptColumns).toHaveLength(16);

    // S35g — THE IDENTITY, as the one place the label set's shape is checkable as a number: the two
    // counts do not add to the exempt set, because one column carries BOTH findings. The `− both` term
    // is what encodes "counted by membership, not by bucket", so it is written out rather than left
    // implicit in the two pinned counts above: `12 + 5 − 1 = 16`.
    const both = verdict.exemptColumns.filter(
      (column) =>
        column.findings.includes("defect_being_fixed") &&
        column.findings.includes("meaning_change"),
    ).length;
    expect(both).toBe(1);
    expect(byFinding("defect_being_fixed") + byFinding("meaning_change") - both).toBe(
      verdict.exemptColumns.length,
    );
  },
);

/**
 * The frozen fixture's non-empty instant cells: the rows the pre-flip writer CLOSED.
 *
 * The count is what the exemption path has to be able to carry, so it is read from the artifact rather
 * than assumed: `retired_at` on both graph tables and `detached_at` on both attribution tables are the
 * four `folded-state` columns the artifact excuses, and only a row that is closed has a value in one.
 *
 * @param frozen - The frozen capture.
 * @returns How many of those cells hold a value.
 */
function closedInstantCells(frozen: FlipCapture): number {
  const instant = new Set(["retired_at", "detached_at"]);
  return frozen.tables.reduce(
    (total, table) =>
      total +
      table.rows.reduce(
        (rows, row) =>
          rows + [...instant].filter((column) => (row.cells[column] ?? null) !== null).length,
        0,
      ),
    0,
  );
}

/**
 * The per-class verdict of one certificate report, asserted class by class.
 *
 * Extracted because the two instruments (the scratch replay and the live comparison) ask exactly this
 * and a copy in each could drift from the surface it describes — and because the ruling's shape is one
 * line per class, so the assertion should read like one.
 *
 * @param report - What the comparator observed.
 */
function expectPerClassAgreement(report: CertificateReport): void {
  expect(report.total).toBe(0);
  for (const tally of report.classes) {
    expect({ label: tally.label, conflicts: tally.conflicts }).toEqual({
      label: tally.label,
      conflicts: 0,
    });
    // A class that compared NOTHING is a red rather than a zero, which `assertPopulated` already
    // refused — this is the same statement at the assertion level.
    expect(tally.cells).toBeGreaterThan(0);
  }
}

it.skipIf(skipped)(
  "the LOG replays into a scratch schema that reproduces the frozen estate, per policy class (S34, S35e)",
  async () => {
    const text = frozenText();
    if (text === undefined) {
      throw new Error(
        `the flip certificate is missing: ${FROZEN_CERTIFICATE_PATH} does not exist, so the per-class ` +
          "comparison has nothing to compare against and this case is OWED rather than green",
      );
    }
    const frozen = readCertificate(text);
    // The frozen artifact's estate, and the same documents: `assertPopulated` refuses a comparison
    // whose attribution tables never joined, which is what a random Stack id produces here.
    const stackId = await pinnedCorpus();
    const replayed = await captureScratchReplay(stackId);
    const replayReport = compareCaptures(frozen, replayed);
    console.log(describeReport(replayReport));
    // ENUMERATED, because a count is not a measurement: before the `subjectOf` pipe fix this same
    // `excused=6` was reported and the six cells were DIFFERENT (they were edge `contributed_at`
    // conflicts the artifact excused as unreadable clocks). Same number, different reason — so every
    // excused conflict is printed with its column, key, class and the reason it was excused under,
    // BEFORE the assertions, so a red run still prints what it excused.
    const excusedCells = replayReport.excused.map(
      (excused) =>
        `${excused.conflict.table}[${excused.conflict.key}] ${excused.conflict.column} ` +
        `(${excused.conflict.policyClass}): ${excused.reason}`,
    );
    console.log(`excused cells (${String(excusedCells.length)}):\n  ${excusedCells.join("\n  ")}`);

    // Per class, as the ruling asks: `folded-state` exact (modulo the excused instants), `event-clock`
    // per its own rule, `writer-constant` exact, and `ceases-to-be-stored` NULL — every class measured on
    // a NON-EMPTY population, which `assertPopulated` already refused otherwise. The fifth label the
    // ruling names, `trigger-owned`, has no members any more: its one column (`proposed_type`) is
    // `folded-state` under the projection (see `column-policy.ts`), and a declared class that compares
    // zero cells is refused rather than printed at zero.
    expectPerClassAgreement(replayReport);
    // The excused cells are the four `folded-state` instants the artifact declares, and nothing else:
    // the exemption path CARRIES this diff, which is the only thing that makes the green mean anything.
    expect(replayReport.excused.length).toBeGreaterThan(0);
    expect(replayReport.excused.length).toBeLessThanOrEqual(closedInstantCells(frozen));
    for (const excused of replayReport.excused) {
      expect(["retired_at", "detached_at"]).toContain(excused.conflict.column);
      expect(excused.conflict.policyClass).toBe("folded-state");
      expect(excused.reason.trim()).not.toBe("");
    }
    // Non-vacuity of the whole instrument: the replay is not the live table echoed back — a capture of
    // the scratch schema holds the estate the LOG states, and its clocks are the events' instants.
    expect(replayed.tables.map((table) => table.rows.length)).toEqual(
      frozen.tables.map((table) => table.rows.length),
    );

    // The LIVE comparison stays beside it, unchanged, so the two instruments cannot drift apart.
    const live = await captureCurrent(stackId);
    const observed = live;
    const report = compareCaptures(frozen, observed);
    console.log(describeReport(report));

    // Non-vacuity: the population is not empty, so an empty report is not an empty measurement. Zero
    // here is the claim: every class agrees with what the pre-flip writer wrote, the clocks agree with
    // the log's own instants, and the `ceases-to-be-stored` columns are NULL.
    expect(report.classes.reduce((total, tally) => total + tally.cells, 0)).toBeGreaterThan(0);
    expectPerClassAgreement(report);
  },
);
