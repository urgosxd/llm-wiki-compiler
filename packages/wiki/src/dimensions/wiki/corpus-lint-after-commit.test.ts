/**
 * @file src/dimensions/wiki/corpus-lint-after-commit.test.ts
 * @description S1, S2 and S3 of `odd/tasks/wiki-corpus-lint-after-compile.md`: the corpus lint
 * invoked from the wiki dimension's `afterCommit`, and the two failure legs it must survive.
 *
 * ## Why the SHIPPED dimension, and not a double
 *
 * The claim under test is that removing the call at `store-dimension.ts` and/or the composition that
 * supplies it takes the finding OFF the page. A doubled dimension answering with a report it was
 * handed would make every case here pass with that call deleted, so each case builds
 * `createWikiStoreDimension` and lets the real `afterCommit` invoke the real runner the ingest
 * service composed. What the case controls is only the LINT itself (a promise, or a mock of the
 * linter module), never the seam that is being measured.
 *
 * ## Why the database handle is the fixture's stub
 *
 * This suite is about the post-commit phase, not about storage. The stub opens a transaction and
 * answers every statement with no rows, which is enough for the dimension to prepare, commit and
 * report: the row-level rules live in `test/dimensions/wiki-store-dimension.test.ts`, which skips
 * loudly without a provisioned schema rather than passing vacuously.
 *
 * ## Why the page is read off the JOB
 *
 * A `corpusLint` outcome on the ingest result is not the wire: the page a client renders is built
 * later, by `lintStateFor`. Both failure legs are therefore asserted on the settled job — it exists,
 * its ingest succeeded, and its wiki page states why it could not be measured.
 */
import {
  dimensionNamed,
  expectReconciles,
  jobOf,
  lintOf,
  releaseScratchRoots,
  requiredPage,
  runJobWith,
  STACK_ID,
  stub,
} from "../../../../../test/fixtures/ingest-job-run.js";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { Dimension } from "../types.js";
import type { DimensionFindingsPage, IngestJob } from "../../services/ingest/jobs/types.js";
import type { DatabaseHandle } from "@repo/foundation";
import { CORPUS_LINT_BUDGET_ENV } from "./corpus-lint.js";
import { createWikiStoreDimension } from "./store-dimension.js";

/** The one rule id an unparseable claim citation earns, from both the document and the corpus. */
const MALFORMED_RULE = "malformed-claim-citation";

/** Prose that clears the ingest floor and carries one citation the grammar cannot parse. */
const MARKED = "# Note\n\nProse long enough to clear the ingest floor. ^[source.md:abc]\n";

/** The corpus page this suite seeds, relative to the scratch root the run uses. */
const CORPUS_PAGE = path.join("wiki", "concepts", "marked.md");

/** The scratch root the last {@link dimensions} builder was given, so a case can read the tree. */
let scratchRoot = "";

/** A root this suite created for itself, removed in teardown so no state outlives the case. */
let ownRoot = "";

/** The rule ids the wiki page lists. */
function rulesOf(page: DimensionFindingsPage): readonly string[] {
  return page.findings.map((finding) => finding.rule);
}

/** What a runner that VOIDS its "must not reject" contract rejects with. */
const RUNNER_REJECTION = "the corpus runner broke its contract";

/**
 * The SHIPPED wiki dimension, but handed a runner that REJECTS instead of reporting.
 *
 * `CorpusLintRunner` must not reject and the shipped runner cannot, so this drives the OTHER side of
 * the same seam: the runner is PLUGGABLE, and the dimension's own guard -- not the caller's good
 * behaviour -- is what stops a rejection from failing an ingest whose rows already committed. Only
 * the hook can be driven from a test, and it is driven through the real `afterCommit`, so the code
 * under test is the code that ships.
 *
 * @param dimension - The shipped wiki dimension.
 * @param rejection - What the runner rejects with, passed through untouched. It is REQUIRED with no
 *   default on purpose: a defaulted parameter answers to an explicit `undefined` too, which is
 *   exactly the value-less rejection one case here has to drive, so a default would silently turn
 *   that case into the ordinary one.
 * @returns The same dimension, whose post-commit phase sees a rejecting runner.
 */
function withRejectingRunner(dimension: Dimension, rejection: unknown): Dimension {
  return {
    ...dimension,
    commit: async (prepared, scope) => {
      const committed = await dimension.commit(prepared, scope);
      const afterCommit = committed.afterCommit;
      if (afterCommit === undefined) throw new Error("the wiki dimension reported no afterCommit");
      return {
        ...committed,
        afterCommit: (commitScope) =>
          afterCommit(commitScope, { lintCorpus: () => Promise.reject(rejection) }),
      };
    },
  };
}

/**
 * The dimensions one run resolves, seeded from the scratch root it was given.
 *
 * The source the fixture writes is replaced with a marked document, because the negative control
 * needs a finding the TRANSACTION produced: without one, a page missing every finding cannot be told
 * from a page whose lint never ran.
 *
 * @param env - Environment the dimension forwards to the corpus lint, which reads its budget there.
 * @param seedCorpus - Whether to put a compiled page in `wiki/concepts` for the walk to find.
 * @param wrapWiki - How to adapt the shipped wiki dimension, for a case that must break the
 *   runner's own contract. Omitted by every case that measures the dimension as it ships.
 * @returns The builder `runJobWith` calls with the run's root.
 */
function dimensions(
  env: NodeJS.ProcessEnv,
  seedCorpus: boolean,
  wrapWiki?: (dimension: Dimension) => Dimension,
): (root: string) => Promise<readonly Dimension[]> {
  return async (root) => {
    scratchRoot = root;
    await writeFile(path.join(root, "note.md"), MARKED, "utf8");
    if (seedCorpus) {
      await mkdir(path.join(root, "wiki", "concepts"), { recursive: true });
      await writeFile(path.join(root, CORPUS_PAGE), MARKED, "utf8");
    }
    const wiki = createWikiStoreDimension({
      stackId: STACK_ID,
      // The fixture's stub: a transaction whose statements answer no rows. See the file header.
      db: stub.db as unknown as DatabaseHandle,
      root,
      env,
    });
    return [wrapWiki === undefined ? wiki : wrapWiki(wiki), dimensionNamed("kg")];
  };
}

/**
 * The ingest still landed behind a lint that did not complete.
 *
 * The assertion every failure leg owes: the job SETTLED, its transaction ran, and the projection
 * that follows the commit wrote the source markdown. Together those are the observable that the
 * committed rows were not rolled back, without reaching into a store this suite does not own.
 *
 * @param job - A settled job.
 */
async function expectIngestLanded(job: IngestJob | undefined): Promise<void> {
  expect(job?.ingest.status).toBe("succeeded");
  expect(job?.ingest.attempts.length).toBeGreaterThan(0);
  expect(await readdir(path.join(scratchRoot, "sources"))).not.toEqual([]);
}

/**
 * One settled job whose corpus lint throws, with the marked source committed by the transaction.
 *
 * @returns The settled job.
 */
async function throwingJob(): Promise<IngestJob | undefined> {
  vi.doMock("../../linter/index.js", () => ({
    lint: () => Promise.reject(new Error("the corpus reader exploded")),
  }));
  return jobOf(await runJobWith(dimensions({}, false)));
}

afterEach(async () => {
  vi.doUnmock("../../linter/index.js");
  await releaseScratchRoots();
  if (ownRoot !== "") await rm(ownRoot, { recursive: true, force: true });
  ownRoot = "";
});

describe("the corpus lint runs after the commit (S1)", () => {
  it("puts a real corpus finding on the wiki page with a complete measurement", async () => {
    const job = jobOf(await runJobWith(dimensions({}, true)));
    const lint = lintOf(job);
    const page = requiredPage(lint, "wiki");
    // The completeness claim is on the STATE that carries the count, never on the page (S5).
    expect(lint.byDimension?.wiki?.measurement).toStrictEqual({ status: "complete" });
    // The corpus page this suite seeded is what the walk judged: the rule reached the page through
    // the real linter, so its presence is the evidence that `afterCommit` invoked it at all.
    const corpus = page.findings.filter((finding) => finding.rule === MALFORMED_RULE);
    // The walk reports the ABSOLUTE page path it read, so the tail is what identifies it. The
    // message carries the whole page, so a failure shows the finding is MISSING from it.
    const files = corpus.map((finding) => finding.file ?? "");
    expect(files.filter((file) => file.endsWith(CORPUS_PAGE)), JSON.stringify(page.findings)).not.toEqual([]);
    // The reconciliation the page owes its own bucket, on the measured arm.
    expectReconciles(lint, "wiki");
    // The wiki lane still cannot refuse a run: `BLOCKING_DIMENSIONS` is `["kg"]` and was not touched.
    expect(lint.byDimension?.wiki?.blocked).toBe(false);
  }, 60_000);

  it("reports NOT MEASURED when the route composed no runner at all", async () => {
    ownRoot = await mkdtemp(path.join(tmpdir(), "corpus-lint-no-runner-"));
    const dimension = createWikiStoreDimension({
      stackId: STACK_ID,
      db: stub.db as unknown as DatabaseHandle,
      root: ownRoot,
      env: {},
    });
    const committed = await dimension.commit(await dimension.prepare({
      source: "src://no-runner",
      title: "No Runner",
      document: MARKED,
      body: MARKED,
    }));
    const effect = await committed.afterCommit?.({ tx: undefined }, {});
    // ABSENT is not tolerated: a route that composed no lint still measured nothing, and a client
    // told nothing would read that as a clean corpus.
    expect(effect?.lint).toStrictEqual({
      dimension: "wiki",
      notMeasured: {
        reason: "lint-failed",
        detail: "no corpus lint runner was composed for this run",
      },
    });
  }, 30_000);
});

describe("a throwing lint cannot fail the job (S2)", () => {
  it("settles the ingest and states lint-failed with the thrown message", async () => {
    const job = await throwingJob();
    await expectIngestLanded(job);
    expect(lintOf(job).byDimension?.wiki?.measurement).toStrictEqual({
      status: "not-measured",
      reason: "lint-failed",
      detail: "the corpus reader exploded",
    });
  }, 30_000);

  it("keeps the finding the transaction committed, so the count is a FLOOR", async () => {
    const job = await throwingJob();
    await expectIngestLanded(job);
    const lint = lintOf(job);
    const page = requiredPage(lint, "wiki");
    // NOT MEASURED CANNOT BE READ AS COMPLETE: the STATE that carries the count says so, AND the
    // page still carries the document-scoped finding the transaction produced. So a shorter list
    // here is an unsearched corpus, never an absence of findings.
    expect(lint.byDimension?.wiki?.measurement?.status).toBe("not-measured");
    expect(rulesOf(page)).toContain(MALFORMED_RULE);
    expectReconciles(lint, "wiki");
  }, 30_000);

  it("survives a runner that REJECTS, stating lint-failed instead of failing the run", async () => {
    const job = jobOf(
      await runJobWith(
        dimensions({}, false, (wiki) => withRejectingRunner(wiki, new Error(RUNNER_REJECTION))),
      ),
    );
    await expectIngestLanded(job);
    // The rows committed BEFORE the rejection: the transaction ran, and the finding it produced is
    // still on the page, so a not-measured page is a FLOOR and never an empty measurement.
    expect(stub.counted.transactions).toBeGreaterThan(0);
    const lint = lintOf(job);
    const page = requiredPage(lint, "wiki");
    expect(lint.byDimension?.wiki?.measurement).toStrictEqual({
      status: "not-measured",
      reason: "lint-failed",
      detail: RUNNER_REJECTION,
    });
    expect(rulesOf(page)).toContain(MALFORMED_RULE);
    expectReconciles(lint, "wiki");
  }, 30_000);
});

describe("a value-less rejection is a failure, never a measurement (S2, S5)", () => {
  it("states the human sentence, never the word undefined, for a rejection with no value", async () => {
    const job = jobOf(
      await runJobWith(dimensions({}, false, (wiki) => withRejectingRunner(wiki, undefined))),
    );
    // A rejection carrying NOTHING is still a failure, and it settles the same way: the rows landed
    // and the page states a reason, because the absence of a message is not the absence of a fault.
    await expectIngestLanded(job);
    const measurement = lintOf(job).byDimension?.wiki?.measurement;
    expect(measurement).toStrictEqual({
      status: "not-measured",
      reason: "lint-failed",
      detail: "the corpus lint rejected with no value",
    });
    // Named again as the two values it must NOT be: `String(undefined)` is exactly what a guard that
    // formatted the rejection itself would have put here, and an empty string is the same lie.
    const detail = measurement?.status === "not-measured" ? measurement.detail : "";
    expect(detail).not.toBe("undefined");
    expect(detail).not.toBe("");
  }, 30_000);
});

describe("the budget abandons work the caller would otherwise wait for (S3)", () => {
  it("settles the ingest and states lint-timeout at the budget it was given", async () => {
    vi.doMock("../../linter/index.js", () => ({ lint: () => new Promise<never>(() => undefined) }));
    const env = { [CORPUS_LINT_BUDGET_ENV]: "20" };
    const job = jobOf(await runJobWith(dimensions(env, false)));
    // Nothing was rolled back behind the abandoned lint, and the page the run measured still exists.
    await expectIngestLanded(job);
    expect(lintOf(job).byDimension?.wiki?.measurement).toStrictEqual({
      status: "not-measured",
      reason: "lint-timeout",
      detail: "the corpus lint exceeded its 20 ms budget",
    });
  }, 10_000);
});
