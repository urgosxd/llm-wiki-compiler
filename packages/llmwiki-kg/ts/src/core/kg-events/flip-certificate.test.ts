/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/flip-certificate.test.ts
 * @description The flip certificate, as the suite window runs it: the frozen fixture is READ, the
 * double capture is compared FIRST, and only then is the projection measured against the freeze.
 *
 * ## What fails here on purpose, and why that is the right shape
 *
 * The frozen capture has not been taken (`S34`/`L52`: it is the first thing owed to the suite window),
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
  captureStackTwice,
  CERTIFICATE_PROVENANCE,
  FROZEN_CERTIFICATE_PATH,
} from "./flip-capture.js";
import type { FlipCapture } from "./flip-capture.js";
import { compareCaptures, describeReport, readCertificate } from "./flip-certificate.js";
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
  },
);

it.skipIf(skipped)(
  "the projection reproduces what bc5920ff wrote, per policy class (S34)",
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
    const observed = await captureCurrent(stackId);
    const report = compareCaptures(frozen, observed);
    console.log(describeReport(report));

    // Non-vacuity: the population is not empty, so an empty report is not an empty measurement.
    expect(report.classes.reduce((total, tally) => total + tally.cells, 0)).toBeGreaterThan(0);
    // Zero here is the claim: every class agrees with what the pre-flip writer wrote, the twelve
    // clocks agree with the log's own instants, and the three `ceases-to-be-stored` columns are NULL.
    expect(report.total).toBe(0);
    for (const tally of report.classes) {
      expect({ label: tally.label, conflicts: tally.conflicts }).toEqual({
        label: tally.label,
        conflicts: 0,
      });
    }
  },
);
