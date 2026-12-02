/**
 * @file test/services/ingest-job-lint-by-dimension.test.ts
 * @description A settled job's lint record must carry EACH dimension's own contribution, and the
 * parts must add up to the aggregate reported beside them.
 *
 * ## What this pins
 *
 * The aggregate (`verdict`, `findingCount`, `findingsByThreat`, `blocked`) says how much lint found
 * and whether it refused the run; it cannot say WHICH dimension found it. So the record gains
 * `byDimension`, and the first case here shows a run whose findings come from both producers — the
 * classifier (wiki-origin, `CLASSIFIER_DIMENSION`) and a dimension's own commit report (`kg`) —
 * split by the stamp the fold put on each finding.
 *
 * The second thing pinned is an INVARIANT rather than a shape: `Σ byDimension[*] + unstampedCount`
 * equals the aggregate, per threat bucket too. It is asserted through a test-local guard and then
 * deliberately BROKEN, because a sentence that is never falsified is not a guard: a bucket short of a
 * finding, a bucket holding one twice, and a finding assigned to a dimension that did not run must
 * each make the guard raise.
 *
 * The third is PRECEDENCE: a stamped finding is evidence that its dimension contributed, so it is
 * counted under that dimension even when the dimension's own report says it was skipped. A finding
 * dropped to keep a tidy zero is the exact lie this payload exists to prevent.
 *
 * ## What is deliberately NOT asserted
 *
 * A per-dimension verdict: none exists. `blocked` is `false` on a dimension the gate does not admit
 * at all (the wiki) and must never render as a pass, which is why the record also says WHY a
 * dimension contributed nothing: "did not run" and "ran and found nothing" must not share a spelling.
 *
 * ## The harness comes from one fixture
 *
 * `test/fixtures/ingest-job-run.ts` supplies the module doubles, the dimension doubles, the scratch
 * project root and the run itself, and it is imported FIRST so its doubles register before anything
 * else is evaluated. A copy of that harness per suite would be a second definition of how a job is
 * run — the defect these pins exist to catch, one layer up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ARTIFACT_PATH,
  dimensionNamed,
  fixtureFinding,
  jobOf,
  releaseScratchRoots,
  runJob,
} from "../fixtures/ingest-job-run.js";
import type { Threat } from "@repo/foundation";
import type {
  DimensionLintState,
  IngestJob,
  JobLintState,
} from "../../packages/wiki/src/services/ingest/jobs/types.js";
import type { DimensionName } from "../../packages/wiki/src/dimensions/types.js";
import { measurementOf } from "../../packages/wiki/src/services/ingest/jobs/corpus-report.js";

/** A measurement the dimension ran and did not complete — the arm a skip must OUTRANK (S5). */
const LOST_MEASUREMENT = { reason: "lint-failed" as const, detail: "the corpus reader exploded" };

/** The lint record a settled job carries, or a named failure instead of a vague one. */
function lintOf(job: IngestJob | undefined): JobLintState {
  expect(job?.lint, JSON.stringify(job)).toBeDefined();
  return job?.lint as JobLintState;
}

/** The buckets of a lint record, as a case reads them. */
function bucketsOf(state: JobLintState): readonly DimensionLintState[] {
  return Object.values(state.byDimension ?? {}).filter(
    (entry): entry is DimensionLintState => entry !== undefined,
  );
}

/**
 * The reconciliation invariant, asserted over one job's own lint record.
 *
 * TEST-LOCAL on purpose, and never in the producer (S3): an assertion living IN the producer would
 * turn a reporting inconsistency into a lost ingest, so the invariant is pinned here and the record
 * is always written. What this catches is the grouping disagreeing with the total it is reported
 * beside — a bucket short of a finding, a bucket holding one twice, a count with no level behind it,
 * or a dimension that did not run contributing one.
 *
 * The TOTAL is compared exactly in every mode. Per threat bucket it is exact too, EXCEPT when some
 * findings are unstamped: their own class is not on the wire (a per-threat unstamped count would be a
 * new field), so the buckets may then add up to less than the aggregate — never to more, which would
 * mean a bucket carries a finding nobody stamped with it. That limitation is stated, not worked
 * around.
 *
 * @param state - The record a job carries, or a deliberately corrupted copy of one.
 */
function assertReconciles(state: JobLintState): void {
  expect(state.byDimension, "byDimension must be present").toBeDefined();
  const buckets = bucketsOf(state);
  const contributed = buckets.reduce((total, entry) => total + entry.findingCount, 0);
  expect(contributed + (state.unstampedCount ?? 0)).toBe(state.findingCount);

  const levels = new Set<Threat>([
    ...(Object.keys(state.findingsByThreat) as Threat[]),
    ...buckets.flatMap((entry) => Object.keys(entry.findingsByThreat) as Threat[]),
  ]);
  for (const level of levels) {
    const summed = buckets.reduce((total, entry) => total + (entry.findingsByThreat[level] ?? 0), 0);
    const aggregate = state.findingsByThreat[level] ?? 0;
    // When `unstampedCount` becomes reachable, the per-threat leg stops being verifiable. The remedy is a per-threat unstamped breakdown, deliberately not built because the job surface cannot produce unstamped findings today.
    // The reconciliation is asserted in the tests and enforced in the client, never in the producer: a producer that throws on a reporting inconsistency turns a wrong panel into a lost ingest.
    if ((state.unstampedCount ?? 0) === 0) expect(summed, `threat ${level}`).toBe(aggregate);
    else expect(summed, `threat ${level}`).toBeLessThanOrEqual(aggregate);
  }

  for (const entry of buckets) {
    // A dimension that did not run produced nothing: a count beside a `skippedReason` is a finding
    // assigned to a dimension that never saw it.
    if (entry.skippedReason === undefined) continue;
    expect(entry.findingCount, `${entry.skippedReason} contributes nothing`).toBe(0);
    expect(entry.findingsByThreat).toEqual({});
    expect(entry.blocked).toBe(false);
  }
}

/** The bucket replacement the corrupted-payload cases use. */
function withKgBucket(state: JobLintState, kg: DimensionLintState): JobLintState {
  return { ...state, byDimension: { ...state.byDimension, kg } };
}

beforeEach(() => {
  // A CONFIGURED database is what makes the Stack authority answer `stack` rather than the file
  // mode; the handle itself is the fixture's double, so nothing connects.
  vi.stubEnv("AKS_DATABASE_URL", "postgres://fake.invalid:5432/fake");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await releaseScratchRoots();
});

/** The two-dimension run the guard cases are bound to: one finding from each producer. */
async function bothProducersReported(): Promise<JobLintState> {
  const settlement = await runJob(
    [
      dimensionNamed("wiki"),
      dimensionNamed("kg", { findings: [fixtureFinding("fixture-kg-threat", "LOW")] }),
    ],
    () => [fixtureFinding("fixture-classifier-threat", "MEDIUM")],
  );
  return lintOf(jobOf(settlement));
}

/**
 * A three-finding record with ONE finding taken out of its bucket into `unstampedCount`.
 *
 * The classifier reports a MEDIUM and a LOW, the `kg` double its own LOW, and the classifier's LOW is
 * the one a rebuilt object would leave unstamped. One level then reconciles exactly and one is SHORT
 * of its buckets, which is the shape the relaxed path tolerates and the strict path refuses.
 */
async function threeFindingsOneUnstamped(): Promise<JobLintState> {
  const lint = lintOf(
    jobOf(
      await runJob(
        [
          dimensionNamed("wiki"),
          dimensionNamed("kg", { findings: [fixtureFinding("fixture-kg-threat", "LOW")] }),
        ],
        () => [
          fixtureFinding("fixture-classifier-threat", "MEDIUM"),
          fixtureFinding("fixture-unstamped-threat", "LOW"),
        ],
      ),
    ),
  );
  return {
    ...lint,
    unstampedCount: 1,
    byDimension: {
      ...lint.byDimension,
      wiki: { findingCount: 1, findingsByThreat: { MEDIUM: 1 }, untieredCount: 0, blocked: false },
    },
  };
}

describe("the lint record splits by the dimension that produced it (S3.1)", () => {
  it("carries one bucket per dimension, and the buckets add up to the aggregate", async () => {
    const lint = await bothProducersReported();

    // The aggregate is untouched: two findings, one level each, nothing refused (S4).
    expect(lint.verdict).toBe("proceed");
    expect(lint.findingCount).toBe(2);
    expect(lint.findingsByThreat).toEqual({ MEDIUM: 1, LOW: 1 });
    expect(lint.blocked).toBe(false);

    // The split, by the stamp the fold put on each finding: the classifier's report is wiki-origin
    // and the `kg` double's own report is `kg`-origin, so neither bucket can be read off a rule name.
    expect(lint.byDimension).toEqual({
      wiki: {
        findingCount: 1,
        findingsByThreat: { MEDIUM: 1 },
        untieredCount: 0,
        blocked: false,
        measurement: { status: "complete" },
      },
      kg: {
        findingCount: 1,
        findingsByThreat: { LOW: 1 },
        untieredCount: 0,
        blocked: false,
        // Every state this build writes states the completeness of its own counts, and these two are
        // complete: nothing ran after the commit that could add to them.
        measurement: { status: "complete" },
      },
    });
    // Nothing was unstamped on this path, and the key is PRESENT holding `0`: the count is measured
    // over this run's own findings, so a zero is a measurement and not a claim nobody made. Only a
    // row written before the member existed lacks the key, and that absence means UNKNOWN — never a
    // measured zero. The guard's `?? 0` stays meaningful for exactly those old rows.
    expect(lint).toHaveProperty("unstampedCount", 0);
    assertReconciles(lint);
  }, 30_000);
});

describe("a bucket states whether its dimension ran at all", () => {
  it("distinguishes ran-and-found-nothing from did-not-run in the same record", async () => {
    // `kg` is excluded by the switch, so it did not run; `wiki` ran over the document and its own
    // report was empty. The two entries answer different questions and must not read alike.
    vi.stubEnv("LLMWIKI_DIMENSIONS", "wiki");
    const lint = lintOf(jobOf(await runJob([dimensionNamed("wiki")])));

    expect(lint.byDimension?.kg).toEqual({
      findingCount: 0, findingsByThreat: {}, untieredCount: 0, blocked: false,
      // `disabled` and NEVER `not-in-route`: the route is the constant `INGEST_DIMENSIONS`.
      skippedReason: "disabled",
      // `not-run`, and the reason above is the ONE place it is spelled (S5). This pin previously
      // recorded `{ status: "complete" }` here, AS OBSERVED — which was observation of a claim that is
      // now judged FALSE: a dimension that ran nothing measured nothing, and `complete` is reserved
      // for a run that happened.
      measurement: { status: "not-run" },
    });
    expect(lint.byDimension?.wiki).toEqual({
      findingCount: 0, findingsByThreat: {}, untieredCount: 0, blocked: false, measurement: { status: "complete" },
    });
    // The distinction stated through KEY PRESENCE, which is what a renderer branches on.
    expect("skippedReason" in (lint.byDimension?.kg ?? {})).toBe(true);
    expect("skippedReason" in (lint.byDimension?.wiki ?? {})).toBe(false);
    assertReconciles(lint);
  }, 30_000);

  it("reconciles a record whose findings include one with no stamped dimension", async () => {
    // Derived from the real producer: the classifier's finding is moved OUT of its bucket into
    // `unstampedCount`, the shape a suppression hook answering with rebuilt objects produces. The sum
    // must still hold, so the guard's `?? 0` cannot be vacuous.
    const lint = await bothProducersReported();
    const withUnstamped: JobLintState = {
      ...lint,
      unstampedCount: 1,
      byDimension: {
        ...lint.byDimension,
        wiki: { findingCount: 0, findingsByThreat: {}, untieredCount: 0, blocked: false },
      },
    };

    // Two findings still counted in all: `kg`'s in its bucket, the classifier's in the unstamped count.
    expect(withUnstamped.findingCount).toBe(2);
    expect(withUnstamped.unstampedCount).toBe(1);
    assertReconciles(withUnstamped);
  }, 30_000);

  it("carries an EMPTY byDimension on the route that runs no dimension", async () => {
    // The FILE authority classifies a document and reports NO dimension (`writeAsFiles` answers a
    // `lint` and no report), so no dimension has a measurement: every key is absent. That means
    // UNKNOWN — never `did not run`, which this record spells with `skippedReason` on a PRESENT key.
    const lint = lintOf(jobOf(await runJob([dimensionNamed("wiki")], undefined, "file")));

    expect(lint.byDimension).toEqual({});
    expect(Object.keys(lint.byDimension ?? {})).toEqual([]);
    expect(lint).toHaveProperty("unstampedCount", 0);
    assertReconciles(lint);
  }, 30_000);
});

/**
 * The S5 rule, read over EVERY state a record carries rather than off the one arm a reader expects.
 *
 * A skip reason and a measurement claim may not sit on one state: a dimension that ran nothing
 * measured nothing, so its status is `not-run` and the reason beside it is the one place it is spelled.
 *
 * @param state - The lint record a job carries.
 */
function expectSkippedStatesDoNotMeasure(state: JobLintState): void {
  const skipped = Object.entries(state.byDimension ?? {}).filter(
    ([, entry]) => entry?.skippedReason !== undefined,
  );
  // Non-vacuity: a record with no skipped state would pass the loop below by never entering it.
  expect(skipped.map(([name]) => name)).toEqual(["kg"]);
  for (const [name, entry] of skipped) {
    expect(entry?.measurement, name).not.toBeUndefined();
    expect(entry?.measurement?.status, name).not.toBe("complete");
    expect(entry?.measurement, name).toStrictEqual({ status: "not-run" });
  }
}

/**
 * The lint record of a run whose switch excludes `kg`, so one state carries a skip reason.
 *
 * @returns The record, whose `kg` bucket is `disabled` and whose `wiki` bucket ran.
 */
async function wikiOnlyLint(): Promise<JobLintState> {
  vi.stubEnv("LLMWIKI_DIMENSIONS", "wiki");
  return lintOf(jobOf(await runJob([dimensionNamed("wiki")])));
}

describe("a dimension that did not run does not claim it measured (S5)", () => {
  it("states `not-run`, never `complete`, beside the reason on the wire", async () => {
    // The arm this producer can emit today: `kg` excluded by the switch. The state is still written
    // for it — the stamp is unconditional — and BEFORE this case existed it carried
    // `{ status: "complete" }`: a dimension that ran nothing claiming a measurement, which is the
    // false claim a reader of `findingCount` renders as "measured, 0 findings".
    const lint = await wikiOnlyLint();
    expect(lint.byDimension?.kg?.skippedReason).toBe("disabled");

    expectSkippedStatesDoNotMeasure(lint);
    // The other side of the rule, so this case cannot pass by never reaching the skipped arm: the
    // dimension that DID run states a complete measurement.
    expect(lint.byDimension?.wiki?.measurement).toStrictEqual({ status: "complete" });
  }, 30_000);

  it("answers `not-run` for every skip arm the branch can be given", () => {
    // `disabled` is the only arm today's job reaches (`types.ts:581`: this route is the constant
    // `INGEST_DIMENSIONS`, so `not-in-route` never arrives, and `not-attempted`/`declined` reach a
    // REPORT on paths that write no lint record). The union is four members wide and ONE branch
    // decides all four, so every member is asserted here rather than only the reachable one.
    for (const skipped of ["disabled", "not-attempted", "declined", "not-in-route"] as const) {
      const measurement = measurementOf({ skipped, notMeasured: undefined });
      expect(measurement.status, skipped).not.toBe("complete");
      expect(measurement, skipped).toStrictEqual({ status: "not-run" });
    }
    // A skip OUTRANKS a not-measured report: a dimension that ran nothing measured nothing, whatever
    // else is true of it.
    expect(
      measurementOf({ skipped: "disabled", notMeasured: LOST_MEASUREMENT }),
    ).toStrictEqual({ status: "not-run" });
    // And `complete` is reachable only when BOTH are absent, which is a run that happened.
    expect(measurementOf({ skipped: undefined, notMeasured: undefined })).toStrictEqual({
      status: "complete",
    });
    // The not-measured arm keeps its reason and its REQUIRED detail, unchanged by the fourth state.
    expect(measurementOf({ skipped: undefined, notMeasured: LOST_MEASUREMENT })).toStrictEqual({
      status: "not-measured",
      ...LOST_MEASUREMENT,
    });
  }, 30_000);
});

describe("the invariant is a guard, not a sentence (S3.2)", () => {
  it("goes RED when a bucket loses a finding or counts one twice", async () => {
    const lint = await bothProducersReported();
    // The uncorrupted payload passes, so a RED below is the corruption and not a broken guard.
    expect(() => assertReconciles(lint)).not.toThrow();

    // (a) a finding DROPPED from the `kg` bucket: the totals no longer meet.
    const dropped = withKgBucket(lint, { findingCount: 0, findingsByThreat: {}, untieredCount: 0, blocked: false });
    expect(() => assertReconciles(dropped)).toThrow();

    // (b) one finding DOUBLE-COUNTED into the same bucket.
    const doubled = withKgBucket(lint, {
      findingCount: 2,
      findingsByThreat: { LOW: 2 },
      untieredCount: 0,
      blocked: false,
    });
    expect(() => assertReconciles(doubled)).toThrow();
  }, 30_000);

  it("goes RED when a finding is assigned to a dimension that did not run", async () => {
    vi.stubEnv("LLMWIKI_DIMENSIONS", "wiki");
    const lint = lintOf(
      jobOf(
        await runJob([dimensionNamed("wiki")], () => [
          fixtureFinding("fixture-classifier-threat", "MEDIUM"),
        ]),
      ),
    );
    expect(lint.byDimension?.kg?.skippedReason).toBe("disabled");

    // The finding MOVED into the dimension that did not run: both sums still balance, which is
    // exactly why sums alone would miss it — and why the guard also reads the bucket's own claim.
    const moved = withKgBucket(
      {
        ...lint,
        byDimension: {
          ...lint.byDimension,
          wiki: { findingCount: 0, findingsByThreat: {}, untieredCount: 0, blocked: false },
        },
      },
      { findingCount: 1, findingsByThreat: { MEDIUM: 1 }, untieredCount: 0, blocked: false, skippedReason: "disabled" },
    );
    const summed = bucketsOf(moved).reduce((total, entry) => total + entry.findingCount, 0);
    expect(summed).toBe(moved.findingCount);
    expect(() => assertReconciles(moved)).toThrow();
  }, 30_000);
});

describe("the per-threat sum is EXACT when nothing is unstamped (S3.2)", () => {
  it("goes RED on a bucket claiming the wrong level, while the total still reconciles", async () => {
    const lint = await bothProducersReported();
    // The record this case starts from reconciles, so the RED below is the corruption and not a guard
    // that was already broken.
    expect(() => assertReconciles(lint)).not.toThrow();
    expect(lint).toHaveProperty("unstampedCount", 0);

    // Every bucket still holds the SAME NUMBER of findings and only the LEVEL one of them claims is
    // wrong — the `kg` finding recorded at the classifier's MEDIUM. Nothing moves between buckets, so
    // the total leg still reconciles on its own and the corruption is isolated to the per-threat leg,
    // which is the branch this case exists to pin.
    const wrongLevel = withKgBucket(lint, {
      findingCount: 1,
      findingsByThreat: { MEDIUM: 1 },
      untieredCount: 0,
      blocked: false,
    });
    const contributed = bucketsOf(wrongLevel).reduce((total, entry) => total + entry.findingCount, 0);
    expect(contributed + (wrongLevel.unstampedCount ?? 0)).toBe(wrongLevel.findingCount);

    // Nothing is unstamped, so no unstamped class can explain a gap: the sum is EXACT and the level no
    // bucket accounts for makes the guard raise.
    expect(() => assertReconciles(wrongLevel)).toThrow(/threat MEDIUM: expected 2 to be 1/);
  }, 30_000);
});

describe("the per-threat sum relaxes only while something is unstamped (S3.2)", () => {
  it("tolerates a shortfall and still goes RED on an over-count", async () => {
    const relaxed = await threeFindingsOneUnstamped();
    // The shortfall is MEASURED, not asserted into existence: the buckets account for one LOW against
    // an aggregate of two, and the missing class belongs to the unstamped finding, whose own level the
    // wire does not carry.
    const summedLow = bucketsOf(relaxed).reduce(
      (total, entry) => total + (entry.findingsByThreat.LOW ?? 0),
      0,
    );
    expect(relaxed.findingCount).toBe(3);
    expect(summedLow).toBeLessThan(relaxed.findingsByThreat.LOW ?? 0);
    expect(() => assertReconciles(relaxed)).not.toThrow();

    // The SAME tolerance, read from the side it does NOT cover: a bucket claiming a level the aggregate
    // never observed is an over-count, and no unstamped finding explains one.
    const overCount = withKgBucket(relaxed, {
      findingCount: 1,
      findingsByThreat: { LOW: 1, HIGH: 1 },
      untieredCount: 0,
      blocked: false,
    });
    expect(() => assertReconciles(overCount)).toThrow(
      /threat HIGH: expected 1 to be less than or equal to 0/,
    );
  }, 30_000);
});

describe("a stamped finding proves its dimension contributed (S2)", () => {
  it("counts a classifier finding under wiki even when the report says wiki did not run", async () => {
    // The verifier's reproducer: the switch enables only `kg`, so the report says `wiki` is
    // `disabled` — and the caller's classifier still reports one finding, which the fold stamps
    // `wiki` (`CLASSIFIER_DIMENSION`). The stamp is EVIDENCE that the dimension contributed, so it
    // must be counted THERE; a zero entry carrying a reason would drop it, and absorbing it into
    // `unstampedCount` would throw away the provenance this field exists to carry. The `kg` double
    // carries the write path, because the row authority fails a run no dimension reported one for.
    vi.stubEnv("LLMWIKI_DIMENSIONS", "kg");
    const lint = lintOf(
      jobOf(
        await runJob([dimensionNamed("kg", { artifactPath: ARTIFACT_PATH })], () => [
          fixtureFinding("fixture-classifier-threat", "MEDIUM"),
        ]),
      ),
    );

    expect(lint.findingCount).toBe(1);
    // The invariant FIRST: this is the assertion the dropped finding broke (Σ = 0 ≠ 1).
    assertReconciles(lint);
    expect(lint).toHaveProperty("unstampedCount", 0);
    expect(lint.byDimension?.wiki).toEqual({
      findingCount: 1,
      findingsByThreat: { MEDIUM: 1 },
      untieredCount: 0,
      blocked: false,
      // The count is this build's, so its completeness is stated beside it: no post-commit lint
      // completed a corpus for a dimension the switch excluded, and nothing else will add to this.
      measurement: { status: "complete" },
    });
    // The rule the fix rests on, stated for every bucket at once: a reason means "it did not run" and
    // therefore comes with zero counts, never beside a finding it would contradict.
    expect("skippedReason" in (lint.byDimension?.wiki ?? {})).toBe(false);
    for (const entry of bucketsOf(lint)) {
      if (entry.skippedReason !== undefined) expect(entry.findingCount).toBe(0);
    }
  }, 30_000);
});

describe("the aggregate keeps the meaning it already had (S4)", () => {
  it("still reports a refusal's causes in its verdict, counts and blocked", async () => {
    // The PRESERVE case for the code this change touches: `lintStateFor` gained two members, and the
    // four it already had must read as they did before — one `HIGH` cause, one counted finding, the
    // refusal stated, and no invented level beside it.
    const settled = jobOf(
      await runJob([
        dimensionNamed("wiki"),
        dimensionNamed("kg", { findings: [fixtureFinding("fixture-kg-threat", "HIGH")] }),
      ]),
    );
    const lint = lintOf(settled);

    expect(settled?.ingest.status).toBe("failed");
    expect(lint.verdict).toBe("review");
    expect(lint.blocked).toBe(true);
    expect(lint.findingCount).toBe(1);
    expect(lint.findingsByThreat).toEqual({ HIGH: 1 });
    // ADDITIVE, stated as the whole key set: nothing else arrived beside the added members, and each is
    // named here — `findingsByDimension` is the pages themselves, asserted in
    // `test/services/ingest-job-lint-findings.test.ts` and present on this refusal too, `lintRuns` is
    // the per-run ledger, EMPTY here because the dimensions this suite composes are doubles that write
    // no row, and `unstampedCount` is ALWAYS written (`0` here) because it is a count over this run's own
    // findings, never a member withheld when it measures zero. Naming the key in the set is the statement
    // that the field is additive: a member that starts arriving unannounced fails here.
    expect(Object.keys(lint).sort()).toEqual([
      "blocked",
      "byDimension",
      "findingCount",
      "findingsByDimension",
      "findingsByThreat",
      "lintRuns",
      "unstampedCount",
      "untieredCount",
      "verdict",
    ]);
  }, 30_000);
});
