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
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DimensionsPort, Threat } from "@repo/foundation";
import { createJobRegistry } from "../../packages/wiki/src/services/ingest/jobs/registry.js";
import { runIngestJob } from "../../packages/wiki/src/services/ingest/jobs/run.js";
import type { IngestJob } from "../../packages/wiki/src/services/ingest/jobs/types.js";
import { withStatusReason } from "../../packages/wiki/src/services/ingest/jobs/status.js";
import { describeDimensionMessage } from "../../packages/wiki/src/dimensions/report.js";
import type { DimensionOutcome } from "../../packages/wiki/src/dimensions/outcome.js";
import type { Dimension, DimensionInput, DimensionName } from "../../packages/wiki/src/dimensions/types.js";
import type { LintResult } from "../../packages/wiki/src/linter/types.js";

/** The stand-ins the module mocks read, created before them because `vi.mock` is hoisted. */
const stub = vi.hoisted(() => {
  const counted = { transactions: 0 };
  return {
    counted,
    db: {
      transaction: async (body: (tx: { execute: () => Promise<unknown[]> }) => Promise<unknown>) => {
        counted.transactions += 1;
        return body({ execute: async () => [] });
      },
    },
  };
});

vi.mock("../../packages/wiki/src/dimensions/activation.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, createDimensionsDatabase: () => ({ db: stub.db, close: async () => {} }) };
});

vi.mock("../../packages/wiki/src/compiler/index.js", () => ({
  compileAndReport: async () => ({ busy: false }),
}));

vi.mock("../../packages/wiki/src/utils/activity-log.js", () => ({ appendLog: async () => {} }));

/**
 * The mutation lock, replaced by a passthrough.
 *
 * A CONFIGURED database makes the real lock take an advisory lock over the database it
 * names, which would connect to a host that does not exist. Lock contention has its own
 * suite; these cases are about what the report says once a run holds the project.
 */
vi.mock("../../packages/wiki/src/utils/mutation-lock.js", () => ({
  tryWithOrdinaryMutationLock: async (_root: string, run: () => Promise<unknown>) => ({
    busy: false,
    value: await run(),
  }),
}));

/**
 * The pending-resolution store, replaced by a fixed token.
 *
 * A refused ingest is HELD by the service before it throws -- the coordinator awaits the hook and
 * only then discards -- so the store really is on the lint case's path. Its own shape rules
 * (non-empty keys, a serializable artifact) are pinned by its own suite; here it must only answer
 * with a token, because the subject is the job record the throw produces.
 */
vi.mock("../../packages/wiki/src/services/resolution/pending-store.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, createPendingResolution: async () => ({ token: "pt_fixture_token" }) };
});

/** A Stack the job names, so the authority settles without asking a database. */
const STACK_ID = "11111111-1111-1111-1111-111111111111";

/** Where the fake wiki dimension says its projection landed. */
const ARTIFACT_PATH = "/tmp/ingest-job-dimensions/note.md";

/**
 * One dimension double that records what it was given and reports a commit.
 *
 * `commitError` is how a case makes this dimension the one that throws: the coordinator
 * rethrows it and wraps the run in `IngestDimensionFailure`, which is the path case 4 is
 * about.
 *
 * `commits` is the recorder a case reads to say WHICH dimensions actually wrote. It is
 * optional because most cases read the report instead; the lint cases need the write itself,
 * since the question there is whether a run that must not be refused still committed.
 *
 * `findings` is what this dimension's own run reports over the state its commit wrote, and it is
 * how a case states PROVENANCE: a finding a dimension reports is stamped with that dimension's
 * name by the coordinator, so the `kg` double is the only way a case drives a `kg`-origin finding
 * through this harness. Nothing here can be inferred from a rule name - `fixture-high-threat`
 * carried by the `wiki` double and by the `kg` double are two different origins (S1).
 */
function dimensionNamed(
  name: DimensionName,
  commitError?: Error,
  commits?: DimensionName[],
  findings?: readonly LintResult[],
): Dimension {
  return {
    name,
    prepare: async () => ({ unchanged: false, handle: {} }),
    commit: async () => {
      if (commitError !== undefined) throw commitError;
      commits?.push(name);
      return {
        idempotencyKey: `${name}:key`,
        summary: `${name} committed`,
        ...(findings === undefined ? {} : { findings }),
        ...(name === "wiki"
          ? { afterCommit: async () => ({ artifactPath: ARTIFACT_PATH, writeStatus: "created" as const }) }
          : {}),
      };
    },
    discard: async () => {},
    forget: async () => {},
  };
}

/** A port answering with exactly the dimensions a case composed. */
function portOf(dimensions: readonly Dimension[]): DimensionsPort<Dimension> {
  return { resolve: () => dimensions };
}

/** Scratch project roots this suite created, removed on teardown. */
const scratchRoots: string[] = [];

/** A scratch project root holding one readable source, so a real ingest can succeed. */
async function projectRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "job-dimensions-")));
  scratchRoots.push(root);
  await writeFile(
    path.join(root, "note.md"),
    "# Note\n\nA sentence long enough that the ingest does not report short content.\n",
    "utf8",
  );
  return root;
}

/**
 * Run one job to settlement against the dimensions a case composed.
 *
 * `compile: true` is deliberate: the derived compile message is only recorded on the
 * success settle, which is the branch the reported defect was about.
 *
 * `classifyThreats` is the coordinator's classifier seam, forwarded through the job. It is
 * OMITTED rather than passed as `undefined` when a case supplies none, because "no classifier"
 * is the default path and a case about it has to take the path a caller that says nothing takes.
 */
async function runJob(
  dimensions: readonly Dimension[],
  classifyThreats?: (input: DimensionInput) => readonly LintResult[],
  authority: "stack" | "file" = "stack",
): Promise<{
  registry: ReturnType<typeof createJobRegistry>;
  jobId: string;
}> {
  const root = await projectRoot();
  const registry = createJobRegistry();
  const job = registry.create(path.join(root, "note.md"), new Date());
  // Reset before every run so a case reads only ITS OWN transactions.
  stub.counted.transactions = 0;
  // The `file` authority is what a project with NO database configured gets: the source lands on
  // disk and nothing row-backed runs, while the document is still classified. A case asks for it by
  // naming no Stack, because the Stack is the authority's first precedence and naming one settles
  // the question before the environment is read.
  if (authority === "file") vi.stubEnv("AKS_DATABASE_URL", "");
  await runIngestJob({
    root,
    registry,
    job,
    compile: true,
    ...(authority === "file" ? {} : { stackId: STACK_ID }),
    dimensionsPort: portOf(dimensions),
    ...(classifyThreats === undefined ? {} : { classifyThreats }),
  });
  return { registry, jobId: job.id };
}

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
 */
const REFUSED_LINT = { verdict: "review", findingsByThreat: { HIGH: 1 }, findingCount: 1, blocked: true } as const;

/**
 * The lint record a run carries when it classified its document and nothing blocked.
 *
 * Empty rather than omitted, and with no invented level: an absent `MEDIUM` says nothing medium was
 * observed, while a `MEDIUM: 0` would claim one was looked for and not found. Both authorities report
 * this shape for a document that earns nothing, which is what makes them comparable.
 */
const OBSERVED_NOTHING = { verdict: "proceed", findingsByThreat: {}, findingCount: 0, blocked: false } as const;

beforeEach(() => {
  // A CONFIGURED database is what makes the Stack authority answer `stack` rather than the
  // named file mode; the handle itself is the double mocked above, so nothing connects.
  vi.stubEnv("AKS_DATABASE_URL", "postgres://fake.invalid:5432/fake");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  // Every scratch root this suite created, removed here so no run leaves state in the temp dir.
  for (const root of scratchRoots.splice(0)) await rm(root, { recursive: true, force: true });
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
    const { registry, jobId } = await runJob([dimensionNamed("wiki"), dimensionNamed("kg", failure)]);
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
 * One fixture finding, shaped like the wiki lint surface produces.
 *
 * @param rule - The fixture rule's name.
 * @param threat - The declared class; omitted means "take the default for my severity".
 * @returns The finding the classifier seam hands the coordinator.
 */
function fixtureFinding(rule: string, threat?: Threat): LintResult {
  return {
    rule,
    severity: "error",
    file: "sources/note.md",
    message: `${rule} says so`,
    ...(threat === undefined ? {} : { threat }),
  };
}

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
    [dimensionNamed("wiki", undefined, commits), dimensionNamed("kg", undefined, commits)],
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
function expectReportedRun(
  settlement: { settled: IngestJob | undefined; commits: DimensionName[]; classified: number },
  level: Threat,
): void {
  expect(settlement.classified).toBe(1);
  expect(settlement.settled?.ingest.status).toBe("succeeded");
  expect(settlement.commits).toEqual(["wiki", "kg"]);
  expect(stub.counted.transactions).toBe(1);
  expect(settlement.settled?.lint).toEqual({
    verdict: "proceed",
    findingsByThreat: { [level]: 1 },
    findingCount: 1,
    blocked: false,
  });
}

describe("the lint phase a settled job carries (S2)", () => {
  it("records the refusing verdict, its threat counts and that it blocked", async () => {
    const commits: DimensionName[] = [];
    // The refusal is driven from a KG-origin finding, because a wiki-origin one cannot refuse
    // (S1, L1); the classifier's MEDIUM is still SEEN and still not a cause of the verdict.
    const { registry, jobId } = await runJob(
      [
        dimensionNamed("wiki", undefined, commits),
        dimensionNamed("kg", undefined, commits, [fixtureFinding(FIXTURE_HIGH_THREAT, "HIGH")]),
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
    expect(Object.keys(settled?.lint?.findingsByThreat ?? {})).toEqual(["HIGH"]);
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
    expect(Object.keys(settled?.lint?.findingsByThreat ?? {})).toEqual([]);
  }, 30_000);

  it("carries the observation the file-authority route made", async () => {
    // No database configured, so the source lands on disk through `ingestAsFiles` and no dimension
    // runs -- and that route classifies too, so the record carries what it saw over the document
    // instead of leaving a write path nobody looked at.
    const { registry, jobId } = await runJob([dimensionNamed("wiki")], undefined, "file");
    const settled = registry.get(jobId);

    expect(settled?.ingest.status).toBe("succeeded");
    expect(settled?.lint).toEqual(OBSERVED_NOTHING);
  }, 30_000);
});

describe("a job whose only findings are MEDIUM succeeds (S3)", () => {
  it("settles succeeded, writes its rows, and carries the proceed verdict it observed", async () => {
    // MEDIUM never blocks, and the record now SAYS so instead of staying silent. The map is compared
    // by EQUALITY rather than by reading one key, because `HIGH: 0` or `LOW: 0` would be the invented
    // field S2 forbids: an unobserved level is ABSENT, not promised at zero.
    expectReportedRun(await runJobClassified(FIXTURE_MEDIUM_THREAT, "MEDIUM"), "MEDIUM");
  }, 30_000);

  it("takes the default threat for an error-severity finding, which is LOW", async () => {
    // No `threat` field at all: every shipped wiki rule looks like this, so a default that
    // blocked would refuse every ingest in production. Since
    // `odd/tasks/high-blocks-and-quarantine.md` S1 the default is `LOW` at every severity, because
    // the axis says who must act and a deterministic finding asks nobody.
    const { settled, commits } = await runJobClassified(FIXTURE_MEDIUM_THREAT);

    expect(settled?.ingest.status).toBe("succeeded");
    expect(commits).toEqual(["wiki", "kg"]);
    // The level the record carries is the level `threatOf` answered, not `LintResult.threat`, which
    // every shipped wiki rule leaves absent.
    expect(settled?.lint?.verdict).toBe("proceed");
    expect(settled?.lint?.blocked).toBe(false);
    expect(settled?.lint?.findingsByThreat).toEqual({ LOW: 1 });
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
    expectReportedRun(settlement, "HIGH");
    // And the non-blocking finding is NOT LOST: the record counts the `HIGH` it saw while carrying
    // the `proceed` it observed. Stated again on its own, because `blocked` is the field a client
    // branches on first.
    expect(settlement.settled?.lint?.blocked).toBe(false);
  }, 30_000);
});
