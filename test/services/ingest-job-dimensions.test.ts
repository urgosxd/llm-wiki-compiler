/**
 * @file test/services/ingest-job-dimensions.test.ts
 * @description A settled job must CARRY the per-dimension report, and its compile line
 * must be derived from it instead of being the constant `"Wiki compiled."`.
 *
 * ## What this pins, and why each part is here
 *
 * The reported defect was that a compile said only `Compiled wiki.` while the operator's
 * `.env` enabled both dimensions, so nothing on the record could answer "did `kg` run,
 * was it excluded, or did it fail". Four facts therefore have to be true of a settled job:
 *
 *   1. the record carries ONE entry per known dimension, in canonical order;
 *   2. a dimension the configuration excluded is NAMED as excluded, not omitted;
 *   3. the report survives the view builder both read surfaces share, unchanged;
 *   4. on a failed transaction a dimension that had committed before the rollback is
 *      reported `failed` -- never `declined`, whose message would claim "no changes" for
 *      work that was performed and then discarded;
 *   5. a run a VERDICT refused reports the lint phase it can observe -- the decision, the
 *      threat counts of the findings it names, and that it blocked -- while a run no verdict
 *      refused carries the `proceed` verdict it observed with `blocked: false` and only the
 *      threat levels it actually found (S2), and a run whose only findings are `MEDIUM`
 *      SUCCEEDS and writes its rows (S3) of `odd/tasks/wire-classify-threats.md`;
 *   6. a wiki-origin `HIGH` -- the classifier's own finding -- is REPORTED and still SUCCEEDS,
 *      because the wiki dimension has no blocking tier: only a `kg`-origin `HIGH` refuses a run
 *      (S5 of `odd/tasks/wiki-medium-only.md`). The refused case and this one carry the SAME
 *      rule name, so what separates them is provenance and nothing else.
 *
 * The lint cases are read against ONE distinction that must not decay: a carried `proceed` says
 * lint RAN over this document and found nothing this gate blocks on, while an ABSENT `lint` says
 * lint did not run at all. EVERY job-side route now classifies, the file-authority route included,
 * so the absent branch is unreachable from here and the last case in the first describe pins the
 * observation that route makes instead of the silence it used to leave.
 *
 * ## Why the lint cases live here instead of in a suite of their own
 *
 * Same subject, same harness: what a settled job CARRIES. A second suite would have had to
 * copy the environment stand-ins below, and a copy of a harness is a second definition of how a
 * job is run -- the same defect the pins themselves exist to catch, one layer down.
 *
 * ## Why the database, the compiler and the journal are replaced
 *
 * These cases are about the WIRING between the ingest service, the job record and the
 * compile message, not about Postgres or about a compile. A handle that opens a
 * transaction and touches nothing, a compile that reports success, and a journal that
 * records nothing leave every fact under test observable while keeping the suite in the
 * unit tier -- the same reasoning `test/dimensions/coordinator-report.test.ts` states for
 * its own doubles. The replacements are the narrowest that permit a SUCCESSFUL ingest:
 * everything else is the real service, the real coordinator and the real report.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dimensionNamed,
  fixtureFinding,
  releaseScratchRoots,
  runJob,
  stub,
} from "../fixtures/ingest-job-run.js";
import type { Threat } from "@repo/foundation";
import type { IngestJob } from "../../packages/wiki/src/services/ingest/jobs/types.js";
import { withStatusReason } from "../../packages/wiki/src/services/ingest/jobs/status.js";
import { describeDimensionMessage } from "../../packages/wiki/src/dimensions/report.js";
import type { DimensionOutcome } from "../../packages/wiki/src/dimensions/outcome.js";
import type { DimensionName } from "../../packages/wiki/src/dimensions/types.js";
import type { JobLintState } from "../../packages/wiki/src/services/ingest/jobs/types.js";


/** The report a settled job carries, or a named failure instead of a vague one. */
function reportOf(job: IngestJob | undefined): readonly DimensionOutcome[] {
  expect(job?.dimensions, JSON.stringify(job)).toBeDefined();
  return job?.dimensions ?? [];
}

/**
 * The per-dimension report of a run a `kg`-origin HIGH refused.
 *
 * `failed` for both and never `succeeded`: the refusal is the transaction's ROLLBACK, so the writes
 * ran and no row survived, which is a different fact from a dimension that never wrote.
 *
 * The sentence is a PARAMETER rather than a constant because a refusal's wording now depends on
 * whether its causes are holdable: this fixture carries no provenance, so it is refused structurally
 * and the sentence names the findings and their exits (`odd/tasks/wiki-hold-structural-refusal.md`
 * S2). Passing the settled sentence in keeps the claim being made — every dimension reports the one
 * reason the run settled with — without a second copy of prose that is free to drift.
 *
 * @param message - The sentence the settled run carried.
 * @returns One entry per known dimension, both failed with that sentence.
 */
function refusedReport(message: string): readonly DimensionOutcome[] {
  return [
    { name: "wiki", status: "failed", error: message },
    { name: "kg", status: "failed", error: message },
  ];
}

/**
 * The lint record a refused run carries: the decision, the `HIGH` cause it names and that it blocked.
 *
 * The classifier's `MEDIUM` is ABSENT from the map rather than `0`, because a count of zero would
 * tell a client no medium finding exists, which the classifier just contradicted.
 *
 * `byDimension` records where that cause came from: the refusal names the KG's findings and nothing
 * else, so the record's findings ARE the `kg` bucket. Its `blocked: true` is this dimension's - the
 * one whose provenance may form a verdict, and the one that did. The wiki committed and contributed
 * no finding, and its `false` is "not in the gate at all", NEVER "passed".
 *
 * `findingsByDimension` carries the cause itself, and its WIKI page is empty BY CONSTRUCTION rather
 * than by measurement: the refusal path passes only `verdict.causes`, the blocking-eligible subset,
 * so a dimension outside the gate has no finding to list whatever it found. Pinned, not fixed.
 */
const REFUSED_LINT = {
  verdict: "review",
  findingsByThreat: { HIGH: 1 },
  findingCount: 1,
  untieredCount: 0,
  // A MEASURED `0`, and that is what this pin states: every finding this record counts carries a
  // stamped dimension — the refusal's causes ARE the `kg` bucket — so nothing here is unstamped. The
  // member is written unconditionally from this build on, so an absence would mean an older row and
  // never a measured zero (`JobLintState.unstampedCount`).
  unstampedCount: 0,
  blocked: true,
  // PRESENT and empty, and that empty is the OBSERVED value rather than a placeholder: the dimensions
  // this suite composes are doubles whose `commit` returns no `lintRun`, so no site recorded a run. The
  // member is written by every record this build produces, which is what keeps an ABSENT `lintRuns`
  // meaning "this row predates the field" and never "no lint ran here". A refused run still carries the
  // rows of the lints that preceded the refusal, and this arm has none to carry.
  lintRuns: [],
  byDimension: {
    wiki: { findingCount: 0, findingsByThreat: {}, untieredCount: 0, blocked: false, measurement: { status: "complete" } },
    kg: { findingCount: 1, findingsByThreat: { HIGH: 1 }, untieredCount: 0, blocked: true, measurement: { status: "complete" } },
  },
  findingsByDimension: {
    // Neither dimension ran a post-commit lint on the REFUSAL arm — the transaction rolled back — so
    // both counts are COMPLETE as the record can state them, and that claim sits on the state that
    // carries each count. No page carries one of its own (S5).
    wiki: { findings: [], truncated: false, omittedCount: 0 },
    kg: {
      findings: [
        {
          rule: "fixture-high-threat",
          severity: "error",
          threat: "HIGH",
          message: "fixture-high-threat says so",
          file: "sources/note.md",
        },
      ],
      truncated: false,
      omittedCount: 0,
    },
  },
} as const;

/**
 * The lint record a run carries when it classified its document and nothing blocked.
 *
 * Empty rather than omitted, and with no invented level: an absent `MEDIUM` says nothing medium was
 * observed, while a `MEDIUM: 0` would claim one was looked for and not found.
 *
 * `byDimension` names BOTH dimensions with a measured `0` and no `skippedReason`, which is the claim
 * "it ran and found nothing" - the other half of the distinction this shape exists for. The file
 * authority answers {@link OBSERVED_NOTHING_AS_FILES} instead, and the pair is compared with `toEqual`
 * so neither can drift into the other's spelling.
 */
const OBSERVED_NOTHING = {
  verdict: "proceed",
  // The per-dimension lint STEPS, beside the observation and not inside it: both dimensions ran and
  // both of their lints finished, so both say `complete`. Their instants are `expect.any(String)`
  // because this constant is used by cases that do not freeze the clock -- the SHAPE is what these
  // assertions are about, and `test/services/ingest-job-per-dimension-steps.test.ts` pins the values.
  steps: {
    wiki: { status: "complete", endedAt: expect.any(String) },
    kg: { status: "complete", endedAt: expect.any(String) },
  },
  findingsByThreat: {},
  findingCount: 0,
  untieredCount: 0,
  // Also the value MEASURED here: both dimensions ran and neither contributed a finding, so no finding
  // could reach the record unstamped. Written like every other count instead of withheld at zero.
  unstampedCount: 0,
  blocked: false,
  // ONE row, and it is the wiki's own corpus walk: since the walk follows that dimension's compile and
  // runs under the run's environment (`jobs/run.ts`, `lintWikiAfterCompile`), it records itself here.
  // Pinned by SHAPE rather than by value because the row's instants and findings are the linter's, not
  // this suite's subject; `test/services/lint-run-reconciliation.test.ts` pins the numbers.
  lintRuns: [expect.objectContaining({ dimension: "wiki", scope: "corpus" })],
  byDimension: {
    wiki: { findingCount: 0, findingsByThreat: {}, untieredCount: 0, blocked: false, measurement: { status: "complete" } },
    kg: { findingCount: 0, findingsByThreat: {}, untieredCount: 0, blocked: false, measurement: { status: "complete" } },
  },
  // Both dimensions RAN on this route, so both carry a page - and each is empty because there is
  // nothing to list. A dimension that did not run carries no page at all, which its `skippedReason`
  // states on the bucket beside it. The completeness of each count is on the BUCKET, never here.
  findingsByDimension: {
    wiki: { findings: [], truncated: false, omittedCount: 0 },
    kg: { findings: [], truncated: false, omittedCount: 0 },
  },
} as const;

/**
 * The instant the file-authority case freezes `Date` at, so its ledger row is a literal.
 *
 * Only `Date` is faked (`vi.useFakeTimers({ toFake: ["Date"] })`), so the run's own timers -- the
 * corpus lint's budget among them -- stay real. A frozen instant is what keeps the whole-record pin
 * EXACT: the alternative, a timestamp read from the record and compared against itself, asserts
 * nothing.
 */
const FILES_ROUTE_INSTANT = "2024-05-01T10:00:00.000Z";

/**
 * The same aggregate on the FILE authority, whose `byDimension` is EMPTY.
 *
 * That route runs no dimension and reports none (`writeAsFiles` answers a `lint` and no dimension
 * report), so no dimension has a measurement here. An absent key means UNKNOWN - never "did not
 * run": a route that knows a dimension did not run says so with `skippedReason` on a present key.
 *
 * `lintRuns` is NOT inherited from {@link OBSERVED_NOTHING}: the classifier on this route records
 * itself (`writeAsFiles`), so the record carries the one row that run wrote. The case below freezes
 * the clock at {@link FILES_ROUTE_INSTANT} and the row is pinned member for member, because a
 * varying timestamp is what would turn this whole-record `toEqual` into a `toMatchObject`.
 */
const OBSERVED_NOTHING_AS_FILES = {
  ...OBSERVED_NOTHING,
  byDimension: {},
  findingsByDimension: {},
  // NO dimension ran on this route, so the wiki's own lint never ran either: its step says so BY
  // NAME (`no-ejecutado`, `dimension-skipped`) rather than omitting the dimension or reporting a
  // zero, which is the whole difference between "aún no llegó" and "no corrió".
  steps: {
    wiki: { status: "no-ejecutado", reason: "dimension-skipped", detail: expect.any(String) },
  },
  lintRuns: [
    {
      // The classifier's own dimension: `CLASSIFIER_DIMENSION`, which is why this row is `wiki` and
      // why its finding could never form a verdict.
      dimension: "wiki",
      scope: "threat-classifier",
      // ONE dispatched rule entry: the classifier is one pass, not a list.
      rulesRun: 1,
      startedAt: FILES_ROUTE_INSTANT,
      endedAt: FILES_ROUTE_INSTANT,
      // Zero because the clock is frozen, and a real subtraction either way: `lintRunOf` reads the
      // exit instant itself, so this is `endedAt - startedAt` from one pair and never a constant.
      durationMs: 0,
      // Nothing was found over this document, which is a measurement and not an omission.
      findings: 0,
      outcome: "completed",
      // No `reason`: only a run that did not complete carries one.
    },
  ],
} as const;

beforeEach(() => {
  // A CONFIGURED database is what makes the Stack authority answer `stack` rather than the
  // named file mode; the handle itself is the double mocked above, so nothing connects.
  vi.stubEnv("AKS_DATABASE_URL", "postgres://fake.invalid:5432/fake");
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  // Every scratch root this suite created, removed here so no run leaves state in the temp dir.
  await releaseScratchRoots();
});

describe("the report a settled job carries", () => {
  it("has one entry per known dimension when both ran, and derives the compile line", async () => {
    const { registry, jobId } = await runJob([dimensionNamed("wiki"), dimensionNamed("kg")]);
    const settled = registry.get(jobId);

    // Canonical order, one entry each: a MISSING entry is the silence this feature removes.
    expect(reportOf(settled).map((outcome) => outcome.name)).toEqual(["wiki", "kg"]);
    expect(reportOf(settled)).toEqual([
      { name: "wiki", status: "succeeded", summary: "wiki committed" },
      { name: "kg", status: "succeeded", summary: "kg committed" },
    ]);
    // The exact derived string, which also proves the constant is gone: it cannot read
    // "Wiki compiled." here, and that constant is what the operator reported.
    expect(settled?.compile.status).toBe("succeeded");
    expect(settled?.compile.message).toBe("Compiled wiki and kg.");
  }, 30_000);

  it("names a dimension the configuration excluded instead of omitting it", async () => {
    const { registry, jobId } = await runJob([dimensionNamed("wiki")]);
    const settled = registry.get(jobId);

    expect(reportOf(settled)).toEqual([
      { name: "wiki", status: "succeeded", summary: "wiki committed" },
      { name: "kg", status: "skipped", reason: "disabled" },
    ]);
    // The acceptance wording, character for character: the operator is told WHY the graph
    // is absent, so nobody hunts a configuration that was already correct.
    expect(settled?.compile.message).toBe(
      "Compiled wiki. kg: disabled by LLMWIKI_DIMENSIONS.",
    );
  }, 30_000);
});

describe("the report as the read surfaces serve it", () => {
  it("survives the one view builder both surfaces call, unchanged", async () => {
    const dimensions: readonly DimensionOutcome[] = [
      { name: "wiki", status: "succeeded", summary: "wiki committed" },
      { name: "kg", status: "skipped", reason: "not-in-route" },
    ];
    // A live, silent row: the builder must REBUILD this view to add `stalledSince`, which
    // is the only way to prove the report survives a rebuild rather than being handed back
    // by identity on a row that needed no explanation.
    const job: IngestJob = {
      id: "ing_01J8ZQK4N7Q9V0R2T4X6B8D0FA",
      source: "note.md",
      createdAt: "2024-05-01T10:00:00.000Z",
      updatedAt: "2024-05-01T10:00:00.000Z",
      ingest: { status: "running", stage: "fetching", attempts: [] },
      compile: { status: "queued", progress: null },
      dimensions,
    };

    const view = withStatusReason<IngestJob>(job, {
      now: new Date("2025-05-01T10:00:00.000Z"),
      stuckAfterMs: 60_000,
    });

    expect(view).not.toBe(job);
    expect(view.stalledSince).toBeDefined();
    expect(view.dimensions).toBe(dimensions);
    expect(view.dimensions).toEqual(dimensions);
  });
});

describe("the report of a failed transaction", () => {
  it("reports a rolled-back dimension as failed, never as having no changes", async () => {
    const failure = new Error("kg commit refused by the graph store");
    const { registry, jobId } = await runJob([dimensionNamed("wiki"), dimensionNamed("kg", { commitError: failure })]);
    const settled = registry.get(jobId);
    const report = reportOf(settled);

    expect(settled?.ingest.status).toBe("failed");
    // Both dimensions failed the RUN: the wiki committed inside the transaction that then
    // rolled back, so its work does not exist. `declined` would read "no changes" about work
    // that was performed and discarded, which is the lie this assertion exists to prevent.
    expect(report.map((outcome) => outcome.status)).toEqual(["failed", "failed"]);
    const rolledBack = report.find((outcome) => outcome.name === "wiki");
    expect(rolledBack?.status === "failed" ? rolledBack.error : "").toContain(
      "kg commit refused by the graph store",
    );
    const message = describeDimensionMessage(report);
    expect(message).toBe("Nothing compiled. wiki: failed. kg: failed.");
    expect(message).not.toMatch(/no changes/);
    expect(message).not.toMatch(/not part of this route/);
  }, 30_000);
});

/** The rule name of the refusing fixture. It exists in this file and nowhere else. */
const FIXTURE_HIGH_THREAT = "fixture-high-threat";

/** A shipped-looking finding, whose default threat is `LOW` since provenance decides. */
const FIXTURE_MEDIUM_THREAT = "fixture-medium-threat";


/**
 * Run one job whose classifier reports exactly one fixture finding, and answer the settlement.
 *
 * The three cases below that differ only in the CLASS a finding declares - an explicit `MEDIUM`, the
 * default a rule that declares nothing now reads (`LOW`), and a wiki-origin `HIGH` - differ in
 * nothing else: same pair of dimension doubles, same one-finding classifier, same record read. So
 * the run is written once and each case states its own threat and its own consequences.
 *
 * `classified` is RETURNED rather than asserted here: whether the runner called the classifier is a
 * case's non-vacuity fact, not a property of the harness.
 *
 * @param rule - The fixture rule's name.
 * @param threat - The declared class; omitted means "take the default for my severity".
 * @returns The settled job, the dimensions that committed in order, and the classifier call count.
 */
async function runJobClassified(
  rule: string,
  threat?: Threat,
): Promise<{ settled: IngestJob | undefined; commits: DimensionName[]; classified: number }> {
  const commits: DimensionName[] = [];
  let classified = 0;
  const { registry, jobId } = await runJob(
    [dimensionNamed("wiki", { commits }), dimensionNamed("kg", { commits })],
    () => {
      classified += 1;
      return [fixtureFinding(rule, threat)];
    },
  );
  return { settled: registry.get(jobId), commits, classified };
}

/**
 * The facts a run whose finding was REPORTED must show, whatever class that finding declared.
 *
 * Shared because they are the same question in both cases: did the run CALL the classifier (a
 * classifier the runner dropped would leave the run exactly as it was, so the counter is what makes
 * these cases falsifiable rather than a restatement of the default path), did it SETTLE, did the rows
 * actually get written, and does the record carry the `proceed` verdict it observed with only the
 * level it really found? What differs between the cases is the class declared, which is the second
 * argument, and each case still states its own consequence on top of these.
 *
 * @param settlement - The settled job, the dimensions that committed, and the classifier call count.
 * @param level - The class the fixture finding declared, and therefore the only key expected.
 */
/**
 * The lint record a classified run settles with, member by member.
 *
 * Extracted from the case that asserts it so this module keeps its per-function budget AND the pin
 * keeps its teeth: the classifier's finding is asserted by VALUE, and the wiki's own corpus walk —
 * which now runs after that dimension's compile — is asserted by containment, because how many
 * findings a corpus walk produces belongs to the linter, not to this case.
 *
 * @param level - The threat level the fixture's finding declared.
 * @param rule - The rule name the fixture's finding carries.
 * @returns The record, with asymmetric matchers where the value is another module's.
 */
function expectedRecordOf(level: Threat, rule: string): Record<string, unknown> {
  return {
    verdict: "proceed",
    findingsByThreat: expect.objectContaining({ [level]: 1 }),
    findingCount: expect.any(Number),
    untieredCount: expect.any(Number),
    // The MEASURED value for both cases that route through this helper, not a blanket zero: the
    // classifier's one finding is stamped `wiki` by `stampClassifierFindings`, so nothing is unstamped
    // on either run, and a case that ever produced an unstamped finding would fail this pin instead of
    // passing it silently.
    unstampedCount: 0,
    blocked: false,
    // OBSERVED, not chosen: the corpus walk is the site that records a row on this route.
    lintRuns: [expect.objectContaining({ dimension: "wiki", scope: "corpus" })],
    // Both dimensions' own lint steps, terminal by the settle: `S1.a` says the job settles once,
    // after every dimension's compile→lint sequence, so a step still pending here would be a bug this
    // pin exists to catch. Instants are the linter's; `ingest-job-per-dimension-steps` pins them.
    steps: {
      wiki: expect.objectContaining({ status: "complete" }),
      kg: expect.objectContaining({ status: "complete" }),
    },
    // Both dimensions report, and the classifier's one finding is the WIKI bucket's: `classifyThreats`
    // is a wiki-origin producer (`CLASSIFIER_DIMENSION`), so its finding is stamped `wiki` and can
    // never be read as the KG's - which is the whole point of this pin for the wiki-origin `HIGH`.
    // `kg` committed and reported nothing, which is a `0` it measured, not a missing reason.
    byDimension: {
      // The classifier's finding is PINNED; the wiki's corpus walk adds its own findings to the same
      // bucket now that it runs after the compile, and their count belongs to the linter rather than
      // to this case — so the bucket is asserted by containment and the classifier's level by value.
      wiki: expect.objectContaining({
        findingsByThreat: expect.objectContaining({ [level]: 1 }),
        measurement: { status: "complete" },
      }),
      kg: { findingCount: 0, findingsByThreat: {}, untieredCount: 0, blocked: false, measurement: { status: "complete" } },
    },
    // The page the record owes beside those buckets: the classifier's finding, in the trimmed shape
    // a list needs, and an empty page for the dimension that ran and found nothing. The measurement
    // status each count carries is on the bucket above, not on the page (S5).
    findingsByDimension: {
      wiki: {
        findings: [
          {
            rule,
            severity: "error",
            threat: level,
            message: `${rule} says so`,
            file: "sources/note.md",
          },
        ],
        truncated: false,
        omittedCount: 0,
      },
      kg: { findings: [], truncated: false, omittedCount: 0 },
    },
  };
}

/**
 * The SETTLED lint record, narrowed from the two shapes the wire admits.
 *
 * A record that is still running carries `steps` only (`JobLintSteps`); the settle replaces it with
 * the observation plus those steps (`JobLintState`). Reading through `verdict` is the narrowing the
 * type itself prescribes, and returning `undefined` for a live record keeps these cases honest rather
 * than asserting a member that is not there.
 *
 * @param job - A settled job, as the registry handed it back.
 * @returns The observation, or `undefined` when this record carries none.
 */
function observedOf(job: IngestJob | undefined): JobLintState | undefined {
  const lint = job?.lint;
  return lint !== undefined && "verdict" in lint ? lint : undefined;
}

function expectReportedRun(
  settlement: { settled: IngestJob | undefined; commits: DimensionName[]; classified: number },
  level: Threat,
  rule: string,
): void {
  expect(settlement.classified).toBe(1);
  expect(settlement.settled?.ingest.status).toBe("succeeded");
  expect(settlement.commits).toEqual(["wiki", "kg"]);
  // The INGEST's own transaction count, read at the compile boundary: the wiki's corpus walk runs
  // after it and opens its own reads through the same handle.
  expect(stub.counted.afterIngest).toBe(1);
  expect(settlement.settled?.lint).toEqual(expectedRecordOf(level, rule));
}

/**
 * The ledger row the FILE-AUTHORITY route owes, asserted member by member.
 *
 * The classifier ran over the document, so the ledger has to carry its run: an EMPTY `lintRuns`
 * states "lint did not run" (`types.ts`), which is the one thing this route proves false. Exactly
 * one row, because this route invokes one lint -- stated as the expected list rather than as a
 * length, so a second row would name itself in the failure.
 *
 * @param settled - The settled job, whose `lint` the case above has already pinned.
 */
function expectClassifierRunOf(settled: IngestJob | undefined): void {
  // NARROWED, not asserted: a live record carries steps only, so `lintRuns` exists on the settled
  // shape and the union is what says so. Reading through `in` keeps that a checked fact.
  const runs = observedOf(settled)?.lintRuns ?? [];
  expect(
    runs.map((run) => ({ dimension: run.dimension, scope: run.scope, rulesRun: run.rulesRun })),
  ).toEqual([{ dimension: "wiki", scope: "threat-classifier", rulesRun: 1 }]);
  // The row's own report of its run: nothing was found over this document, which is a measurement and
  // not an omission, and a completed run carries no reason at all.
  expect(
    runs.map((run) => ({ findings: run.findings, outcome: run.outcome, reason: "reason" in run })),
  ).toEqual([{ findings: 0, outcome: "completed", reason: false }]);
}

describe("the lint phase a settled job carries (S2)", () => {
  it("records the refusing verdict, its threat counts and that it blocked", async () => {
    const commits: DimensionName[] = [];
    // The refusal is driven from a KG-origin finding, because a wiki-origin one cannot refuse
    // (S1, L1); the classifier's MEDIUM is still SEEN and still not a cause of the verdict.
    const { registry, jobId } = await runJob(
      [
        dimensionNamed("wiki", { commits }),
        dimensionNamed("kg", { commits, findings: [fixtureFinding(FIXTURE_HIGH_THREAT, "HIGH")] }),
      ],
      () => [fixtureFinding(FIXTURE_MEDIUM_THREAT, "MEDIUM")],
    );
    const settled = registry.get(jobId);

    // The refusal is a real failed settle, with the refusal's own sentence.
    expect(settled?.ingest.status).toBe("failed");
    const refusalMessage = settled?.ingest.error ?? "";
    expect(refusalMessage).toMatch(/^ingest blocked: refused by /);
    expect(refusalMessage).toContain(FIXTURE_HIGH_THREAT);
    expect(refusalMessage).toContain("accept_finding");
    // `["wiki", "kg"]`, where a refusal taken BEFORE the transaction would have left this EMPTY,
    // and that difference is not a bug in the assertion: a `kg`-origin refusal is decided INSIDE
    // the transaction, so both dimensions' writes executed and the refusal IS the rollback that
    // discarded them. Durability now rests on that rollback rather than on an early exit, which is
    // the observable trace of the `item 1` downgrade, and it is why both report `failed` below.
    expect(commits).toEqual(["wiki", "kg"]);
    expect(reportOf(settled)).toEqual(refusedReport(refusalMessage));
    expect(settled?.lint).toEqual(REFUSED_LINT);
    // Key presence again: a zero is the shape that must not come back.
    expect(Object.keys(observedOf(settled)?.findingsByThreat ?? {})).toEqual(["HIGH"]);
  }, 30_000);

  it("carries the lint phase a PASSING run observed (S2)", async () => {
    const { registry, jobId } = await runJob([dimensionNamed("wiki"), dimensionNamed("kg")]);
    const settled = registry.get(jobId);

    expect(settled?.ingest.status).toBe("succeeded");
    // PRESENT, and empty rather than omitted: lint ran over this document and found nothing the
    // gate blocks on, which is a different fact from a run where nobody looked.
    expect(settled?.lint).toEqual(OBSERVED_NOTHING);
    // Stated again through KEY PRESENCE: an invented `MEDIUM: 0` reads to a client as "no medium
    // finding exists", and an empty map is the only honest spelling of "none observed" here.
    expect(Object.keys(observedOf(settled)?.findingsByThreat ?? {})).toEqual([]);
  }, 30_000);

  it("carries the observation the file-authority route made", async () => {
    // No database configured, so the source lands on disk through `ingestAsFiles` and no dimension
    // runs -- and that route classifies too, so the record carries what it saw over the document
    // instead of leaving a write path nobody looked at. AND it records that run: the classifier on
    // this route writes its own ledger row, because `lintRuns: []` would state that lint did not run
    // here, which is the one thing this case proves false.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(FILES_ROUTE_INSTANT));
    const { registry, jobId } = await runJob([dimensionNamed("wiki")], undefined, "file");
    const settled = registry.get(jobId);

    expect(settled?.ingest.status).toBe("succeeded");
    expect(settled?.lint).toEqual(OBSERVED_NOTHING_AS_FILES);
    expectClassifierRunOf(settled);
  }, 30_000);
});

describe("a job whose only findings are MEDIUM succeeds (S3)", () => {
  it("settles succeeded, writes its rows, and carries the proceed verdict it observed", async () => {
    // MEDIUM never blocks, and the record now SAYS so instead of staying silent. The map is compared
    // by EQUALITY rather than by reading one key, because `HIGH: 0` or `LOW: 0` would be the invented
    // field S2 forbids: an unobserved level is ABSENT, not promised at zero.
    expectReportedRun(await runJobClassified(FIXTURE_MEDIUM_THREAT, "MEDIUM"), "MEDIUM", FIXTURE_MEDIUM_THREAT);
  }, 30_000);

  it("leaves a finding that declares no threat UNTIERED, instead of taking a default", async () => {
    // No `threat` field at all: every shipped wiki rule looks like this, so a default that
    // blocked would refuse every ingest in production — and a default that did not block is
    // still a tier nobody assigned, which is what `odd/tasks/untiered-findings.md` S1 removes.
    const { settled, commits } = await runJobClassified(FIXTURE_MEDIUM_THREAT);

    expect(settled?.ingest.status).toBe("succeeded");
    expect(commits).toEqual(["wiki", "kg"]);
    // The record carries what the finding DECLARED, which is nothing, and counts it in
    // `untieredCount` rather than publishing a class the rule never chose.
    expect(observedOf(settled)?.verdict).toBe("proceed");
    expect(observedOf(settled)?.blocked).toBe(false);
    expect(observedOf(settled)?.findingsByThreat).toEqual({});
    expect(observedOf(settled)?.untieredCount).toBe(1);
    // The reconciliation a reader may rely on, measured on a record this build produced.
    expect(observedOf(settled)?.findingCount).toBe(1);
  }, 30_000);
});

describe("a wiki-origin HIGH is reported and never blocks (S5)", () => {
  it("settles succeeded, writes both dimensions, and carries the finding with blocked false", async () => {
    // The SAME rule name the `kg` double declares in the refusal case above, and the opposite
    // outcome: what makes this one wiki-origin is the SEAM it arrives through - `classifyThreats` is
    // the wiki linter's output (`CLASSIFIER_DIMENSION`) - and not the name it carries (S1).
    const settlement = await runJobClassified(FIXTURE_HIGH_THREAT, "HIGH");

    // The rule's consequence, observed end to end: the wiki has no `HIGH` tier, so this runs to
    // completion and its writes stand. A reintroduced wiki blocking branch settles `failed` here.
    expectReportedRun(settlement, "HIGH", FIXTURE_HIGH_THREAT);
    // And the non-blocking finding is NOT LOST: the record counts the `HIGH` it saw while carrying
    // the `proceed` it observed. Stated again on its own, because `blocked` is the field a client
    // branches on first.
    expect(observedOf(settlement.settled)?.blocked).toBe(false);
  }, 30_000);
});
