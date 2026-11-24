/**
 * @file packages/wiki/src/services/resolution/suppression.test.ts
 * @description T8 of `odd/tasks/lint-resolution-store.md` (S5, S10, with S2's recorded decision and
 * S7's stack scoping): an ACCEPTED contradiction is not reported again by a later compilation of
 * another source — while the evidence it covered is unchanged, and never in another Stack.
 *
 * ## Why the assertions are an ingest and the filesystem
 *
 * S5 is a statement about a FUTURE compilation, so the only honest way to observe it is to run one:
 * every case drives the shipping ingest service (`ingestSourceWithDimensions`) through its own
 * seams — a `DimensionsPort` over the REAL wiki dimension plus a `kg` double that reports the
 * contradiction a later rule will detect — and then reads either the refusal or the page that
 * landed. A unit test of the filter would prove the list arithmetic and nothing about the decision
 * it exists to serve.
 *
 * The `kg` double is not decoration: the human's rule is that the wiki dimension has no `HIGH` tier,
 * so its findings are `MEDIUM` or `LOW` and are REPORTED, never deciding. Only a `kg`-origin `HIGH`
 * can refuse an ingest (`BLOCKING_DIMENSIONS` in `dimensions/coordinator.ts`), which means every
 * case here that expects a block has to reach it through the dimension that owns the blocking tier.
 *
 * The two halves of the property are asserted together on purpose. "Suppressed" alone is satisfied
 * by an ingest that did nothing, so a case that expects a commit states the page file AND the commit
 * count; "re-reported" alone is satisfied by a run that failed for another reason, so a case that
 * expects a block states the typed refusal AND that no page, no commit and no silence followed.
 *
 * ## Why the acceptance is recorded through the store's own write path
 *
 * The decision these cases must react to is the one `justifyPendingResolution` records — a
 * `(stackId, resolutionKey, evidenceFingerprint)` tuple — and `recordAcceptance` is the exact call
 * that writes it (pinned as such by `resolution-actions.test.ts`). Recording it there keeps each
 * case focused on what a LATER compilation does with a decision that already exists, instead of
 * replaying the whole hold-and-justify story before the case it is about.
 */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";

import { IngestBlockedByThreat } from "../../dimensions/coordinator.js";
import type {
  CommittedWrite,
  Dimension,
  DimensionInput,
  PreparedWrite,
} from "../../dimensions/types.js";
import { createWikiStoreDimension } from "../../dimensions/wiki/database.js";
import { contradictionKey, evidenceFingerprint } from "../../linter/contradiction-key.js";
import { stampLintFindingIds } from "../../linter/finding-id.js";
import type { Contradiction, LintResult } from "../../linter/types.js";
import type { DimensionsPort } from "../../sdk/core-types.js";
import { ACCEPTANCES_FILE, PENDING_RESOLUTIONS_DIR } from "../../utils/constants.js";
import { ingestSourceWithDimensions } from "../ingest/service.js";
import { findAcceptance, recordAcceptance } from "./acceptance-store.js";
import { rejectPendingResolution } from "./resolution-actions.js";

/** The Stack every fixture writes to. */
const STACK_ID = "11111111-1111-4111-8111-111111111111";
/** A second Stack: the same contradiction key there is a DIFFERENT decision (S7). */
const OTHER_STACK_ID = "22222222-2222-4222-8222-222222222222";
/** The justification an acceptance must state, non-empty (S2). */
const MOTIVE = "the two claims describe different releases of the same product";
/** Bodies long enough to clear the ingest's minimum source length. */
const BODY_A = "Alpha states that the release gate is open, and it says so at length in this document.";
const BODY_B = "Beta states that the release gate is closed, and it says so at length in this document.";
/** The disagreement both sources re-detect. Its KEY is the sides sorted, its evidence is separate. */
const CONTRADICTION: Contradiction = {
  sides: [
    { identity: "assert:gate-is-open", evidence: ["sources/alpha.md:1"] },
    { identity: "assert:gate-is-closed", evidence: ["sources/beta.md:1"] },
  ],
};
/** A second, unrelated disagreement, so one document can carry two of them. */
const OTHER_CONTRADICTION: Contradiction = {
  sides: [
    { identity: "assert:owner-is-ana", evidence: ["sources/alpha.md:7"] },
    { identity: "assert:owner-is-bruno", evidence: ["sources/beta.md:7"] },
  ],
};
/**
 * The `ev1:` fingerprint of an EMPTY evidence set: what a decision about a finding with no
 * contradiction covers (S10 fingerprints a contradiction's evidence, and a `wf:` fallback has none).
 */
const NO_EVIDENCE_FINGERPRINT = evidenceFingerprint({
  sides: [
    { identity: "", evidence: [] },
    { identity: "", evidence: [] },
  ],
});
/** Every scratch parent this suite created, removed in teardown. */
const parents: string[] = [];

afterEach(async () => {
  for (const dir of parents.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** One project root plus two source files OUTSIDE it, all under one scratch parent. */
async function makeProject(): Promise<{ root: string; alpha: string; beta: string }> {
  const parent = await mkdtemp(path.join(os.tmpdir(), "suppression-"));
  parents.push(parent);
  const root = path.join(parent, "project");
  await mkdir(root);
  const alpha = path.join(parent, "alpha.md");
  const beta = path.join(parent, "beta.md");
  await writeFile(alpha, BODY_A, "utf-8");
  await writeFile(beta, BODY_B, "utf-8");
  return { root, alpha, beta };
}

/** The sorted entries of one directory under the project, or none when it never existed. */
async function filesUnder(root: string, relative: string): Promise<readonly string[]> {
  const entries = await readdir(path.join(root, relative)).catch(() => [] as string[]);
  return [...entries].sort();
}

/** The page a commit projected under `sources/`. */
function sourceFiles(root: string): Promise<readonly string[]> {
  return filesUnder(root, "sources");
}

/** The pending records a project holds. */
function pendingFiles(root: string): Promise<readonly string[]> {
  return filesUnder(root, PENDING_RESOLUTIONS_DIR);
}

/** The acceptance document exactly as it is on disk, so a case can prove nothing rewrote it. */
async function acceptanceBytes(root: string): Promise<string | null> {
  return readFile(path.join(root, ACCEPTANCES_FILE), "utf-8").catch(() => null);
}

/**
 * A handle standing in for Postgres: it answers no rows, and its transaction runs in place.
 *
 * The wiki dimension underneath is the REAL one, so `commit` runs the shipping row logic and the
 * shipping `sources/<slug>.md` projection. Letting those statements reach a pooled client instead
 * would make a unit test write rows into a shared database, which is not what any case here is
 * about; the coordinator's own transaction is therefore dropped by the double below.
 */
const NO_ROWS_HANDLE: DatabaseHandle = {
  execute: async () => [] as never,
  transaction: async <T,>(run: (tx: DatabaseHandle) => Promise<T>): Promise<T> => run(NO_ROWS_HANDLE),
};

/** What one run's wiki dimension was asked to do. */
interface RunLog {
  /** How many times `commit` ran. A suppressed ingest commits exactly once. */
  commits: number;
  /** How many times `discard` ran. A refused ingest releases the handle instead of committing. */
  discards: number;
}

/** The real wiki dimension, recording the two calls that decide whether a page landed. */
function recordingDimension(root: string, stackId: string, log: RunLog): Dimension {
  const inner = createWikiStoreDimension({ db: NO_ROWS_HANDLE, stackId, root });
  return {
    name: inner.name,
    prepare: (input: DimensionInput): Promise<PreparedWrite> => inner.prepare(input),
    commit: (prepared: PreparedWrite): Promise<CommittedWrite> => {
      log.commits += 1;
      return inner.commit(prepared);
    },
    discard: async (): Promise<void> => {
      log.discards += 1;
    },
    forget: (source: string): Promise<void> => inner.forget(source),
  };
}

/** What one ingest settled to, plus what its dimension recorded. */
interface IngestRun {
  /** The rejection reason, or `null` when the ingest resolved. */
  readonly error: unknown;
  /** The wiki dimension's own record. */
  readonly log: RunLog;
}

/** Where one ingest writes, what the KG run reports, and whose Stack it writes to. */
interface IngestRequest {
  readonly root: string;
  readonly source: string;
  readonly findings: readonly LintResult[];
  readonly stackId?: string;
}

/**
 * A `kg` dimension that reports the findings a case is about, and writes nothing itself.
 *
 * The blocking tier lives here and nowhere else: a `kg`-origin `HIGH` is the only finding that may
 * form a verdict, so this double is what puts one in front of the fold. It prepares a handle all
 * the same, because a released handle is one of the facts a refused run must show.
 *
 * @param findings - What this run's own lint reports over the state its commit wrote.
 * @returns A dimension satisfying the port, with no storage behind it.
 */
function reportingDimension(findings: readonly LintResult[]): Dimension {
  return {
    name: "kg",
    prepare: async (): Promise<PreparedWrite> => ({ unchanged: true, handle: { dimension: "kg" } }),
    commit: async (): Promise<CommittedWrite> => ({
      idempotencyKey: "kg-fixture",
      summary: "kg committed",
      findings,
    }),
    discard: async (): Promise<void> => undefined,
    forget: async (): Promise<void> => undefined,
  };
}

/** Run one row-backed ingest through the service with the findings its KG dimension reports. */
async function runIngest(request: IngestRequest): Promise<IngestRun> {
  const stackId = request.stackId ?? STACK_ID;
  const log: RunLog = { commits: 0, discards: 0 };
  const port: DimensionsPort<Dimension> = {
    resolve: () => [recordingDimension(request.root, stackId, log), reportingDimension(request.findings)],
  };
  const error = await ingestSourceWithDimensions(
    request.root,
    request.source,
    undefined,
    process.env,
    { stackId },
    port,
  ).then(() => null, (thrown: unknown) => thrown);
  return { error, log };
}

/** One `HIGH`-threat contradiction finding, shaped like the report a rule will produce. */
function contradictionFinding(contradiction: Contradiction, overrides: Partial<LintResult> = {}): LintResult {
  return {
    rule: "contradicted-page",
    severity: "error",
    threat: "HIGH",
    file: "sources/beta.md",
    message: "two pages assert incompatible things about the release gate",
    contradiction,
    ...overrides,
  };
}

/** One `HIGH`-threat finding that names NO contradiction, so it resolves on its `wf:` id (S1). */
function plainFinding(): LintResult {
  return {
    rule: "empty-page",
    severity: "error",
    threat: "HIGH",
    file: "sources/plain.md",
    message: "the page says nothing",
  };
}

/** One decision, as the store records it: the key and the evidence fingerprint it covers (S10). */
interface Decision {
  readonly resolutionKey: string;
  readonly evidenceFingerprint: string;
}

/** The decision a justify records for one contradiction: its key and the evidence it covered. */
function decisionOf(contradiction: Contradiction): Decision {
  return {
    resolutionKey: contradictionKey(contradiction),
    evidenceFingerprint: evidenceFingerprint(contradiction),
  };
}

/** Record one decision exactly as a justify would, so a later compilation can read it. */
async function recordDecision(options: {
  readonly root: string;
  readonly decision: Decision;
  readonly stackId?: string;
}): Promise<void> {
  await recordAcceptance(options.root, {
    stackId: options.stackId ?? STACK_ID,
    resolutionKey: options.decision.resolutionKey,
    motive: MOTIVE,
    evidenceFingerprint: options.decision.evidenceFingerprint,
  });
}

/** The story every case here tells: a decision already exists, and one more source is ingested. */
async function ingestAfterDecision(options: {
  readonly root: string;
  readonly source: string;
  readonly findings?: readonly LintResult[];
  readonly accepted?: Contradiction;
  readonly ingestStackId?: string;
}): Promise<IngestRun> {
  await recordDecision({ root: options.root, decision: decisionOf(options.accepted ?? CONTRADICTION) });
  const findings = options.findings ?? [contradictionFinding(options.accepted ?? CONTRADICTION)];
  return runIngest({
    root: options.root,
    source: options.source,
    findings,
    ...(options.ingestStackId === undefined ? {} : { stackId: options.ingestStackId }),
  });
}

/** The refusal one run produced, asserted to be the typed blocked-ingest failure. */
function blockedOf(run: IngestRun): IngestBlockedByThreat {
  expect(
    run.error,
    `expected a block, the ingest settled with ${run.error === null ? "a commit" : String(run.error)}`,
  ).toBeInstanceOf(IngestBlockedByThreat);
  return run.error as IngestBlockedByThreat;
}

/** Assert a run committed exactly one page and never refused. */
async function expectCommitted(run: IngestRun, root: string, body: string): Promise<void> {
  expect(run.error).toBeNull();
  expect(run.log.commits).toBe(1);
  expect(run.log.discards).toBe(0);
  const files = await sourceFiles(root);
  expect(files).toHaveLength(1);
  expect(await readFile(path.join(root, "sources", files[0] ?? ""), "utf-8")).toContain(body);
}

/**
 * Assert a refused run left no page behind, and released the compile's handle.
 *
 * The shape of "wrote nothing" follows the provenance gate: a `kg` finding is only about state the
 * compile already wrote, so BOTH dimensions commit before the verdict is folded and the refusal IS
 * that transaction's rollback. A refused run therefore still records its commit (`commits` is 1),
 * and what it must not leave is a PROJECTION — `sources/<slug>.md` is written after the transaction
 * commits, so its absence is the evidence that this run never got that far.
 */
async function expectRolledBack(run: IngestRun, root: string): Promise<void> {
  expect(run.log.commits).toBe(1);
  expect(run.log.discards).toBe(1);
  expect(await sourceFiles(root)).toEqual([]);
}

/**
 * One ingest that MUST be refused, reduced to the token naming the block it left.
 *
 * A contradicted source with no decision behind it is the starting state of half the cases here,
 * and the assertions that make it a starting state (refused, nothing written) are the ones that
 * would otherwise be copied beside each of them.
 */
async function blockedToken(options: { readonly root: string; readonly source: string }): Promise<string> {
  const run = await runIngest({
    root: options.root,
    source: options.source,
    findings: [contradictionFinding(CONTRADICTION)],
  });
  const token = String(blockedOf(run).pending?.token);
  await expectRolledBack(run, options.root);
  return token;
}

describe("an accepted contradiction stays resolved for another source (S5)", () => {
  it("commits the second source instead of blocking, and rewrites no decision", async () => {
    const { root, alpha, beta } = await makeProject();
    const token = await blockedToken({ root, source: alpha });
    await recordDecision({ root, decision: decisionOf(CONTRADICTION) });
    const decisions = await acceptanceBytes(root);

    // A DIFFERENT source re-detects the same disagreement: this ingest must COMMIT, not block.
    const second = await runIngest({ root, source: beta, findings: [contradictionFinding(CONTRADICTION)] });

    await expectCommitted(second, root, BODY_B);
    // Suppression read the decisions and wrote none: no second hold, and the document is untouched.
    expect(await pendingFiles(root)).toEqual([`${token}.json`]);
    expect(await acceptanceBytes(root)).toBe(decisions);
  }, 30_000);

  it("blocks again once the evidence has grown, because the acceptance is stale (S10)", async () => {
    const { root, beta } = await makeProject();
    // Same two sides — so the SAME contradiction key — with one more identity behind them.
    const grown: Contradiction = {
      sides: [
        CONTRADICTION.sides[0],
        {
          identity: CONTRADICTION.sides[1].identity,
          evidence: [...CONTRADICTION.sides[1].evidence, "sources/late.md:9"],
        },
      ],
    };

    const run = await ingestAfterDecision({ root, source: beta, findings: [contradictionFinding(grown)] });

    const error = blockedOf(run);
    await expectRolledBack(run, root);
    // Asked again, about the grown disagreement: the human is not silently overridden.
    expect(error.pending?.resolutionKeys).toEqual([contradictionKey(CONTRADICTION)]);
    expect(await pendingFiles(root)).toHaveLength(1);
  }, 30_000);
});

describe("a decision is taken for one Stack and no other (S7)", () => {
  it("still blocks the same key in another Stack, because a decision is stack-scoped", async () => {
    const { root, beta } = await makeProject();

    const run = await ingestAfterDecision({ root, source: beta, ingestStackId: OTHER_STACK_ID });

    await expectRolledBack(run, root);
    expect(await findAcceptance(root, OTHER_STACK_ID, contradictionKey(CONTRADICTION))).toBeNull();
  }, 30_000);
});

describe("a rejection records nothing, so the finding re-reports (S3, S5)", () => {
  it("blocks the next ingest when the human refused the block", async () => {
    const { root, alpha, beta } = await makeProject();
    const token = await blockedToken({ root, source: alpha });

    const outcome = await rejectPendingResolution(root, { token, motive: MOTIVE });
    expect(outcome.resolutionKeys).toEqual([contradictionKey(CONTRADICTION)]);
    expect(await findAcceptance(root, STACK_ID, contradictionKey(CONTRADICTION))).toBeNull();

    const second = await runIngest({ root, source: beta, findings: [contradictionFinding(CONTRADICTION)] });

    blockedOf(second);
    await expectRolledBack(second, root);
  }, 30_000);
});

describe("a damaged acceptance document never silences a finding (S5)", () => {
  it("re-reports everything when the document cannot be read, never failing open", async () => {
    const { root, beta } = await makeProject();
    await mkdir(path.dirname(path.join(root, ACCEPTANCES_FILE)), { recursive: true });
    await writeFile(path.join(root, ACCEPTANCES_FILE), "{ not json", "utf-8");

    const run = await runIngest({ root, source: beta, findings: [contradictionFinding(CONTRADICTION)] });

    blockedOf(run);
    await expectRolledBack(run, root);
  }, 30_000);
});

describe("a finding with no contradiction is suppressible by its own key, and only there (S1, S5)", () => {
  it("commits in the Stack that accepted it, and blocks in one that did not", async () => {
    const { root, beta } = await makeProject();
    const fallbackKey = stampLintFindingIds(STACK_ID, [plainFinding()])[0]?.id ?? "";
    expect(fallbackKey).toMatch(/^wf:[0-9a-f]{16}$/);
    await recordDecision({
      root,
      decision: { resolutionKey: fallbackKey, evidenceFingerprint: NO_EVIDENCE_FINGERPRINT },
    });

    const acceptedHere = await runIngest({ root, source: beta, findings: [plainFinding()] });
    await expectCommitted(acceptedHere, root, BODY_B);

    const elsewhere = await runIngest({
      root,
      source: beta,
      findings: [plainFinding()],
      stackId: OTHER_STACK_ID,
    });
    blockedOf(elsewhere);
    expect(await findAcceptance(root, OTHER_STACK_ID, fallbackKey)).toBeNull();
  }, 30_000);
});

describe("suppressing one contradiction does not silence another (S5)", () => {
  it("blocks on the unaccepted disagreement and holds only that one", async () => {
    const { root, beta } = await makeProject();
    const findings = [
      contradictionFinding(CONTRADICTION, { file: "sources/alpha.md" }),
      contradictionFinding(OTHER_CONTRADICTION),
    ];

    const run = await ingestAfterDecision({ root, source: beta, findings });

    const error = blockedOf(run);
    await expectRolledBack(run, root);
    // Exactly the remaining decision, and one remediation entry: the suppressed finding is gone
    // from the question rather than answered by proxy.
    expect(error.pending?.resolutionKeys).toEqual([contradictionKey(OTHER_CONTRADICTION)]);
    expect(error.pending?.remediation).toHaveLength(1);
    expect(await pendingFiles(root)).toHaveLength(1);
  }, 30_000);
});
