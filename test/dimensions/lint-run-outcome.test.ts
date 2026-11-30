/**
 * @file test/dimensions/lint-run-outcome.test.ts
 * @description S6 of `odd/tasks/lint-run-ledger.md`: a ledger row's `outcome` is one of three
 * values, `reason` is non-empty on the two that did not complete, and it is ABSENT -- not
 * `undefined`-valued -- on the one that did.
 *
 * ## Why the seam is driven directly, and not through a job
 *
 * The row under test is the one `lintCorpusAfterCommit` writes about its own run, and the outcomes
 * this suite has to produce are the ones the SHIPPED site maps: a lint that outlives its budget, a
 * lint that throws, and a lint that finishes. Driving the site means the mapping, the clock pair and
 * the `rulesRun` derivation are all the production ones; the job-level proof that the row travels to
 * the record lives in `test/services/ingest-job-lint-runs.test.ts`.
 *
 * ## The anti-vacuity these cases were written against
 *
 * Both failure legs were RED before the mapping existed: with `outcomeOf`'s arms neutralised, a run
 * that outlived its budget and a run that threw both recorded `completed`, and the assertions below
 * are what failed. See `odd/tasks/lint-run-ledger.md` L6 for the quoted output.
 *
 * ## Why the linter module is replaced with the REAL one spread in
 *
 * The run's `rulesRun` is `DISPATCHED_RULE_ENTRY_COUNT`, read from the same registry the linter
 * dispatches from. A factory that answered a number would let this suite assert its own stub, so the
 * real module is imported and only `lint` is replaced.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { CORPUS_LINT_BUDGET_ENV, lintCorpusAfterCommit } from "../../packages/wiki/src/dimensions/wiki/corpus-lint.js";
import type { LintRun } from "../../packages/wiki/src/services/ingest/jobs/types.js";
import { DISPATCHED_RULE_ENTRY_COUNT } from "../../packages/wiki/src/linter/index.js";

/** Scratch roots this suite created, removed in teardown so no state outlives a case. */
const roots: string[] = [];

/** One empty project root, which a corpus walk reads without finding a page. */
async function scratchRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "lint-run-outcome-"));
  roots.push(root);
  return root;
}

/**
 * Replace the corpus walk the site calls, keeping every other export of the shipped module.
 *
 * @param lint - What the walk should do: resolve, reject, or never settle.
 */
async function withCorpusLint(lint: () => Promise<unknown>): Promise<void> {
  vi.doMock("../../packages/wiki/src/linter/index.js", async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, lint };
  });
}

/** The row the site wrote, or a named failure instead of a vague one. */
function runOf(outcome: Awaited<ReturnType<typeof lintCorpusAfterCommit>>): LintRun {
  const run = outcome.lintRun;
  expect(run, JSON.stringify(outcome)).toBeDefined();
  return run as LintRun;
}

afterEach(async () => {
  vi.doUnmock("../../packages/wiki/src/linter/index.js");
  vi.useRealTimers();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("a run that outlives its budget is skipped-budget, and says so (S6)", () => {
  it("records skipped-budget with a reason naming the budget it exceeded", async () => {
    // ONE MILLISECOND: the walk never settles, so the budget is the only thing that can end this run.
    await withCorpusLint(() => new Promise<never>(() => undefined));
    const root = await scratchRoot();
    const outcome = await lintCorpusAfterCommit(root, { [CORPUS_LINT_BUDGET_ENV]: "1" });
    const run = runOf(outcome);

    expect(run.outcome).toBe("skipped-budget");
    // The reason is the existing bounded `detail` carried across unchanged, so the two spellings of
    // one cause cannot drift: it names the budget, which is what an operator has to raise.
    expect(run.reason ?? "").not.toBe("");
    expect(run.reason ?? "").toContain("budget");
    expect(run.reason ?? "").toContain("1 ms");
    // An abandoned run measured nothing, and says that with a zero rather than with a guess.
    expect(run.findings).toBe(0);
    // The clock pair is real: the run did start, and the duration is a number a consumer reads
    // instead of subtracting two date strings.
    expect(Date.parse(run.startedAt)).toBeLessThanOrEqual(Date.parse(run.endedAt));
    expect(Number.isFinite(run.durationMs)).toBe(true);
    expect(run.durationMs).toBeGreaterThanOrEqual(0);
    // The row still counts what the run DISPATCHED before it was abandoned: the entries are chosen
    // when the lint starts, so a budget skip never means "no rules".
    expect(run.rulesRun).toBe(DISPATCHED_RULE_ENTRY_COUNT);
  }, 30_000);
});

describe("a run that throws is failed, and says why (S6)", () => {
  it("records failed with the bounded message as its reason", async () => {
    await withCorpusLint(() => Promise.reject(new Error("the corpus reader exploded")));
    const root = await scratchRoot();
    const run = runOf(await lintCorpusAfterCommit(root, {}));

    expect(run.outcome).toBe("failed");
    expect(run.reason ?? "").not.toBe("");
    // The thrown message itself, not a generic sentence: a failure that cannot say what broke is the
    // same silence this ledger exists to remove.
    expect(run.reason ?? "").toContain("the corpus reader exploded");
    expect(run.findings).toBe(0);
    expect(run.rulesRun).toBe(DISPATCHED_RULE_ENTRY_COUNT);
  }, 30_000);
});

describe("a run that finished is completed and carries NO reason (S6)", () => {
  it("omits the reason key entirely rather than writing it as undefined", async () => {
    // The REAL walk over an empty corpus: it finishes, finds nothing, and that is a measurement.
    const root = await scratchRoot();
    const run = runOf(await lintCorpusAfterCommit(root, {}));

    expect(run.outcome).toBe("completed");
    // KEY PRESENCE, not a value test: `reason: undefined` would serialize away and read as absent,
    // while a consumer that branches on `"reason" in run` would disagree with one that reads the
    // value. The key must not be there at all.
    expect(Object.keys(run)).toEqual([
      "dimension",
      "scope",
      "rulesRun",
      "startedAt",
      "endedAt",
      "durationMs",
      "findings",
      "outcome",
    ]);
    // The two facts a client reads instead: which lint, and what it cost in time.
    expect(run).toEqual({
      dimension: "wiki",
      scope: "corpus",
      rulesRun: DISPATCHED_RULE_ENTRY_COUNT,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      durationMs: run.durationMs,
      findings: 0,
      outcome: "completed",
    });
  }, 30_000);
});
