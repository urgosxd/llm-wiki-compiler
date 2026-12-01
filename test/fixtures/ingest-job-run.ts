/**
 * @file test/fixtures/ingest-job-run.ts
 * @description The ONE harness two ingest-job suites run a real job with: the module doubles, the
 * dimension doubles, a scratch project root, and the settlement they produce.
 *
 * ## Why a fixture, and not a copy in each suite
 *
 * Two suites ask the same question of the same pipeline — "what does a settled job RECORD?" — so a
 * copy of the harness in each is a second definition of how a job is run. That is the very defect
 * the job-record pins exist to catch, one layer up: a harness that drifts silently proves whatever
 * its own copy happens to do. It lives here once and both suites import it.
 *
 * ## Why the doubles are registered HERE, when this module is imported
 *
 * `vi.mock` registers into the RUNNING test file's registry, so a suite that imports this module
 * before any other package import has every double installed before that suite's own imports are
 * evaluated. That is also why this file imports NOTHING else from the pipeline: a module it pulled
 * in eagerly would be evaluated — its own imports mocked or not — before the harness state existed.
 * The two pipeline entry points are therefore imported lazily, inside {@link runJob}.
 *
 * ## What each double replaces, and why nothing more
 *
 * A handle that opens a transaction and touches nothing, a compile that reports success, a journal
 * that records nothing and a passthrough mutation lock leave every fact under test observable while
 * keeping these suites in the unit tier. The lock passthrough is not cosmetic: a CONFIGURED database
 * makes the real lock take an advisory lock over the database it names, which would connect to a
 * host that does not exist. Lock contention has its own suite.
 */
import { expect, vi } from "vitest";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DimensionsPort, Threat } from "@repo/foundation";
import type { JobRegistry } from "../../packages/wiki/src/services/ingest/jobs/registry.js";
import type {
  DimensionFindingsPage,
  IngestJob,
  JobLintState,
} from "../../packages/wiki/src/services/ingest/jobs/types.js";
import type {
  AfterCommitContradictionOutcome,
  AfterCommitLintOutcome,
  Dimension,
  DimensionInput,
  DimensionName,
} from "../../packages/wiki/src/dimensions/types.js";
import type { LintResult } from "../../packages/wiki/src/linter/types.js";

/**
 * The stand-ins the module doubles read.
 *
 * `counted.transactions` is the non-vacuity fact the lint cases read: a run the runner refused would
 * show it at `0`, so a suite that asserts a write happened asserts against THIS counter.
 */
export const stub = {
  /**
   * `transactions` counts every `db.transaction` the run opened; `afterIngest` freezes that count at
   * the instant the compile half begins, which is the boundary a case needs when it means "the INGEST
   * opened one transaction" -- the wiki's corpus walk runs later and opens its own reads through the
   * same handle, so the running total is no longer the ingest's alone.
   */
  counted: { transactions: 0, afterIngest: 0 },
  db: {
    transaction: async (body: (tx: { execute: () => Promise<unknown[]> }) => Promise<unknown>) => {
      stub.counted.transactions += 1;
      return body({ execute: async () => [] });
    },
  },
};

vi.mock("../../packages/wiki/src/dimensions/activation.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, createDimensionsDatabase: () => ({ db: stub.db, close: async () => {} }) };
});

/**
 * The compile, replaced by one that ran and had nothing to do.
 *
 * It answers the FULL `CompileResult` shape, zeros included: a compile that ran and changed nothing
 * is a MEASUREMENT, and the job record publishes what it counted. A double answering only
 * `{ busy: false }` would leave every count on the record as a value nobody measured.
 */
vi.mock("../../packages/wiki/src/compiler/index.js", () => ({
  compileAndReport: async () => {
    stub.counted.afterIngest = stub.counted.transactions;
    return {
    compiled: 0,
    skipped: 0,
    deleted: 0,
      concepts: [],
      pages: [],
      errors: [],
    };
  },
}));

vi.mock("../../packages/wiki/src/utils/activity-log.js", () => ({ appendLog: async () => {} }));

/** The mutation lock, replaced by a passthrough: no suite here is about contention. */
vi.mock("../../packages/wiki/src/utils/mutation-lock.js", () => ({
  tryWithOrdinaryMutationLock: async (_root: string, run: () => Promise<unknown>) => ({
    busy: false,
    value: await run(),
  }),
}));

/**
 * The pending-resolution store, replaced by a fixed token.
 *
 * A refused ingest is HELD by the service before it throws — the coordinator awaits the hook and only
 * then discards — so the store is on a refusal's path. Its own shape rules (non-empty keys, a
 * serializable artifact) are pinned by its own suite; here it must only answer with a token.
 */
vi.mock("../../packages/wiki/src/services/resolution/pending-store.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, createPendingResolution: async () => ({ token: "pt_fixture_token" }) };
});

/** A Stack the job names, so the authority settles without asking a database. */
export const STACK_ID = "11111111-1111-1111-1111-111111111111";

/** Where a fake dimension says its projection landed. */
export const ARTIFACT_PATH = "/tmp/ingest-job-dimensions/note.md";

/**
 * What one dimension double is told to do, all of it optional.
 *
 * `commitError` is how a case makes this dimension the one that throws: the coordinator rethrows and
 * wraps the run in `IngestDimensionFailure`. `commits` is the recorder a case reads to say WHICH
 * dimensions actually wrote. `findings` is what this dimension's own run reports over the state its
 * commit wrote, and it is how a case states PROVENANCE: a finding a dimension reports is stamped with
 * that dimension's own name, so the `kg` double is the only way to drive a `kg`-origin finding
 * through this harness — and the `wiki` double and the `kg` double carrying the SAME rule name are
 * still two different origins. `artifactPath` is where its projection landed: the wiki supplies one
 * by default, because the row authority fails a run in which NO dimension reported a write path, so a
 * case that runs the wiki-excluding route has to give the dimension it does run one.
 */
export interface DimensionDoubleOptions {
  readonly commitError?: Error;
  readonly commits?: DimensionName[];
  readonly findings?: readonly LintResult[];
  readonly artifactPath?: string;
  /**
   * The post-commit corpus lint this double reports, verbatim, from its `afterCommit`.
   *
   * A case that needs a corpus report on the wire without paying for a real corpus walk declares it
   * here. It is the REPORT and not a runner: what a real dimension composes, invokes and stamps is
   * measured by the suite that drives `createWikiStoreDimension`; this double only carries the
   * outcome that layer would have produced, so the record's assembly can be judged on its own.
   */
  readonly afterCommitLint?: AfterCommitLintOutcome;
  /**
   * The post-commit semantic assessment this double reports, verbatim, from its `afterCommit`.
   *
   * Declared as the REPORT rather than injected as an engine for the reason
   * {@link DimensionDoubleOptions.afterCommitLint} is: what a real dimension composes, judges and
   * persists is measured by the suites that drive the shipped dimension, and this double carries the
   * outcome that layer would have produced so the RECORD's assembly can be judged on its own.
   */
  readonly contradictions?: AfterCommitContradictionOutcome;
}

/**
 * One dimension double that reports a commit over nothing.
 *
 * @param name - The dimension it stands in for.
 * @param options - What this double should report, throw, or record.
 * @returns The port member the job resolves.
 */
export function dimensionNamed(
  name: DimensionName,
  options: DimensionDoubleOptions = {},
): Dimension {
  const { commitError, commits, findings, artifactPath, afterCommitLint, contradictions } = options;
  const artifact = artifactPath ?? (name === "wiki" ? ARTIFACT_PATH : undefined);
  // `afterCommit` exists when this double has anything to report from it. A `kg` double with neither
  // an artifact nor a corpus report keeps the shape it had before this fixture grew the second
  // member, which is what keeps the existing record pins honest about what a dimension returns.
  const afterCommit =
    artifact === undefined && afterCommitLint === undefined && contradictions === undefined
      ? {}
      : {
          afterCommit: async () => ({
            ...(artifact === undefined ? {} : { artifactPath: artifact }),
            writeStatus: "created" as const,
            ...(afterCommitLint === undefined ? {} : { lint: afterCommitLint }),
            ...(contradictions === undefined ? {} : { contradictions }),
          }),
        };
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
        ...afterCommit,
      };
    },
    discard: async () => {},
    forget: async () => {},
  };
}

/** A port answering with exactly the dimensions a case composed. */
export function portOf(dimensions: readonly Dimension[]): DimensionsPort<Dimension> {
  return { resolve: () => dimensions };
}

/** One finding, with the class a case declares and the rule name that names it. */
export function fixtureFinding(rule: string, threat?: Threat): LintResult {
  return {
    rule,
    severity: "error",
    file: "sources/note.md",
    message: `${rule} says so`,
    ...(threat === undefined ? {} : { threat }),
  };
}

/** Scratch project roots this worker created, removed on teardown. */
const scratchRoots: string[] = [];

/**
 * Remove every scratch root a suite's runs created.
 *
 * A suite calls this from `afterEach`, so state never outlives the case that made it and nothing is
 * left in the system temp directory.
 */
export async function releaseScratchRoots(): Promise<void> {
  for (const root of scratchRoots.splice(0)) await rm(root, { recursive: true, force: true });
}

/** A scratch project root holding one readable source, so a real ingest can succeed. */
async function projectRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "ingest-job-run-")));
  scratchRoots.push(root);
  await writeFile(
    path.join(root, "note.md"),
    "# Note\n\nA sentence long enough that the ingest does not report short content.\n",
    "utf8",
  );
  return root;
}

/**
 * What a run knows about ITSELF while it runs.
 *
 * Handed to the builder that composes a run's dimensions, so a dimension double can read the LIVE
 * record at the instant its own step runs. A settled record cannot answer that question: it shows
 * the value the run ended with, never whether that value was ever different. Existing builders take
 * one argument and are unaffected; the second parameter is additive.
 */
export interface JobRunContext {
  /** Store the job lives in, as the run itself holds it. */
  readonly registry: JobRegistry;
  /** Identity of the job this run is writing. */
  readonly jobId: string;
}

/** What one run settles into: the registry holding it, and its identity. */
export interface JobSettlement {
  readonly registry: JobRegistry;
  readonly jobId: string;
}

/**
 * Run one job to settlement against the dimensions a case composed.
 *
 * `compile: true` is deliberate: the derived compile message is only recorded on the success settle.
 * `classifyThreats` is the coordinator's classifier seam, forwarded through the job and OMITTED
 * rather than passed as `undefined` when a case supplies none, because "no classifier" is the default
 * path and a case about it must take the path a caller that says nothing takes.
 *
 * The `file` authority is what a project with NO database configured gets: the source lands on disk,
 * no dimension runs, and the document is still classified. A case asks for it by naming no Stack,
 * because the Stack is the authority's first precedence and naming one settles the environment
 * question before it is read.
 *
 * @param dimensions - The dimensions the port resolves, in the order the case composed them.
 * @param classifyThreats - The classifier seam, or omitted for the default path.
 * @param authority - `stack` for the row authority, `file` for the no-database one.
 * @returns The registry holding the job and the job's identity.
 */
export async function runJob(
  dimensions: readonly Dimension[],
  classifyThreats?: (input: DimensionInput) => readonly LintResult[],
  authority: "stack" | "file" = "stack",
): Promise<JobSettlement> {
  return runJobWith(() => dimensions, classifyThreats, authority);
}

/**
 * Run one job whose dimensions are built FROM the scratch root the run uses.
 *
 * A dimension that reads or writes the project tree (`createWikiStoreDimension`, whose post-commit
 * corpus lint walks it) cannot be built before that root exists, and a case that needs a corpus on
 * disk has to seed it before the run. Both are the same need, so the builder receives the root.
 *
 * @param build - What to resolve into the port, given the run's scratch root.
 * @param classifyThreats - The classifier seam, or omitted for the default path.
 * @param authority - `stack` for the row authority, `file` for the no-database one.
 * @returns The registry holding the job and the job's identity.
 */
export async function runJobWith(
  build: (
    root: string,
    context: JobRunContext,
  ) => readonly Dimension[] | Promise<readonly Dimension[]>,
  classifyThreats?: (input: DimensionInput) => readonly LintResult[],
  authority: "stack" | "file" = "stack",
): Promise<JobSettlement> {
  const { createJobRegistry } = await import(
    "../../packages/wiki/src/services/ingest/jobs/registry.js"
  );
  const { runIngestJob } = await import("../../packages/wiki/src/services/ingest/jobs/run.js");
  const root = await projectRoot();
  const registry = createJobRegistry();
  const job = registry.create(path.join(root, "note.md"), new Date());
  // Reset before every run so a case reads only ITS OWN transactions.
  stub.counted.transactions = 0;
  stub.counted.afterIngest = 0;
  if (authority === "file") vi.stubEnv("AKS_DATABASE_URL", "");
  await runIngestJob({
    root,
    registry,
    job,
    compile: true,
    ...(authority === "file" ? {} : { stackId: STACK_ID }),
    dimensionsPort: portOf(await build(root, { registry, jobId: job.id })),
    ...(classifyThreats === undefined ? {} : { classifyThreats }),
  });
  return { registry, jobId: job.id };
}

/** The lint record a settled job carries, or a named failure instead of a vague one. */
export function lintOf(job: IngestJob | undefined): JobLintState {
  expect(job?.lint, JSON.stringify(job)).toBeDefined();
  return job?.lint as JobLintState;
}

/** One dimension's page, or `undefined` when the record carried no key for it. */
export function pageOf(
  state: JobLintState,
  dimension: DimensionName,
): DimensionFindingsPage | undefined {
  return state.findingsByDimension?.[dimension];
}

/**
 * One dimension's page, as a value, for a case that asserts a page MUST be there.
 *
 * The distinction is the point: `pageOf` answering `undefined` is a fact about a record, and a case
 * that means "this dimension ran and its page exists" has to say so rather than arithmetic on
 * `undefined`. Absence fails here, with the record in the message.
 *
 * @param state - The lint record a job carries.
 * @param dimension - The dimension whose page the case requires.
 * @returns The page.
 */
export function requiredPage(state: JobLintState, dimension: DimensionName): DimensionFindingsPage {
  const page = state.findingsByDimension?.[dimension];
  expect(page, JSON.stringify(state.findingsByDimension)).toBeDefined();
  return page as DimensionFindingsPage;
}

/**
 * The reconciliation one dimension's page owes its own bucket's count.
 *
 * The invariant `findings.length + omittedCount === byDimension[d].findingCount` is a READER's check
 * and lives here for that reason: a producer that threw on a reporting inconsistency would turn a
 * wrong panel into a lost ingest. It is arithmetic over the findings that were stamped, so it holds
 * on a `not-measured` page too — where it is a floor and not a completeness claim.
 *
 * @param state - The lint record a job carries.
 * @param dimension - The dimension whose page is reconciled.
 */
export function expectReconciles(state: JobLintState, dimension: DimensionName): void {
  const page = requiredPage(state, dimension);
  const counted = state.byDimension?.[dimension]?.findingCount;
  expect(page.findings.length + page.omittedCount, JSON.stringify(page)).toBe(counted);
}

/**
 * The job a settlement holds, or `undefined` when the registry lost it.
 *
 * @param settlement - What {@link runJob} answered.
 * @returns The settled job, as the record carries it.
 */
export function jobOf(settlement: JobSettlement): IngestJob | undefined {
  return settlement.registry.get(settlement.jobId);
}
