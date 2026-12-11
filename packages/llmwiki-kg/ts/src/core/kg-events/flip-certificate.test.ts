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
});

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

    // The freeze decision, which is what this case is for: a disagreement outside the wall-clock class is
    // real non-determinism, and the certificate must not be frozen from it. This corpus is captured
    // post-flip, where every instant is written once from its dating fact, so nothing is exempted here.
    expect(verdict.freezable).toBe(true);
    expect(verdict.nonDeterminism).toEqual([]);
    expect(verdict.meaningChanges).toEqual([]);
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
    const { stackId } = await writeAllWritersCorpus(context.url, driver);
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
