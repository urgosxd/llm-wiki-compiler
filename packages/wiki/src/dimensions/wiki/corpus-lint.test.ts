/**
 * @file src/dimensions/wiki/corpus-lint.test.ts
 * @description S2 and S3 of `odd/tasks/wiki-corpus-lint-after-compile.md`: the budget a post-commit
 * corpus lint runs under, and the four outcomes one call can have -- a completed lint, a throw, an
 * exhausted budget, and a lint that RESOLVES without a result.
 *
 * ## Why the linter is mocked for three of these and real for one
 *
 * The budget and the failure legs are about what happens when `lint()` does NOT settle, or settles
 * with nothing, and no corpus on disk can be made to throw on demand, hang forever, or answer
 * `undefined`. So those cases replace the linter module with a promise the case controls, and they
 * exercise the REAL `settleWithin`, the REAL `corpusLintBudgetMs` and the REAL `lintCorpusAfterCommit`
 * — the decision under test is not mocked, only the work it bounds.
 *
 * The measured leg is the opposite: it runs the real `lint()` over a real corpus, because the claim
 * "a completed lint answers its findings" is about the seam between this module and the linter, and
 * a fake `lint` would prove nothing about that seam. It is also what makes the mocked legs
 * non-vacuous: the same entry point is shown completing when it can.
 *
 * ## Why the corpus is a `wiki/concepts` page
 *
 * `collectAllPages` walks `path.join(root, "wiki/concepts")` for the generic scope, so a scratch
 * directory holding one page there IS a corpus, and the malformed-citation rule the ingest's own
 * classifier runs reaches it through the same registry a real run uses.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CORPUS_LINT_BUDGET_ENV,
  CORPUS_LINT_BUDGET_MS,
  corpusLintBudgetMs,
  lintCorpusAfterCommit,
} from "./corpus-lint.js";

/** The one rule id a page with an unparseable claim citation earns. */
const MALFORMED_RULE = "malformed-claim-citation";

/** A page long enough to be judged, carrying one citation the grammar cannot parse. */
const MARKED = "# Note\n\nProse long enough to be a page. ^[source.md:abc]\n";

/** Every scratch root this suite created, removed in teardown so nothing survives the case. */
const roots: string[] = [];

afterEach(async () => {
  vi.doUnmock("../../linter/index.js");
  vi.resetModules();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/**
 * A scratch project root holding one compiled page.
 *
 * @param body - The page's markdown.
 * @returns The root, recorded for teardown.
 */
async function corpusOf(body: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "corpus-lint-"));
  roots.push(root);
  await mkdir(path.join(root, "wiki", "concepts"), { recursive: true });
  await writeFile(path.join(root, "wiki", "concepts", "note.md"), body, "utf8");
  return root;
}

/**
 * Replace the linter with one the case controls.
 *
 * Registered per case with `vi.doMock` (not hoisted) so the measured leg above keeps running the
 * real linter in the same file: the mock applies to the dynamic `import()` inside the module under
 * test, which is why the seam can be faked without faking anything else.
 *
 * @param lint - What the linter module's `lint` becomes. Deliberately `unknown` rather than
 *   `LintSummary`: two cases exist to prove what a lint that answers NOTHING does.
 */
function mockLinter(lint: () => Promise<unknown>): void {
  vi.doMock("../../linter/index.js", () => ({ lint }));
}

describe("the budget resolver (S3)", () => {
  it("defaults to the named constant when the run names no override", () => {
    // The name and the number are this feature's contract with an operator, so both are pinned:
    // a renamed variable leaves an operator's setting silently ignored.
    expect(CORPUS_LINT_BUDGET_ENV).toBe("LLMWIKI_CORPUS_LINT_BUDGET_MS");
    expect(CORPUS_LINT_BUDGET_MS).toBe(5_000);
    expect(corpusLintBudgetMs({})).toBe(CORPUS_LINT_BUDGET_MS);
  });

  it("answers the override when the run sets one", () => {
    expect(corpusLintBudgetMs({ [CORPUS_LINT_BUDGET_ENV]: "250" })).toBe(250);
    // Floored, so a fractional millisecond cannot become a `setTimeout` delay of its own kind.
    expect(corpusLintBudgetMs({ [CORPUS_LINT_BUDGET_ENV]: "12.9" })).toBe(12);
  });

  it("never answers a budget below one millisecond", () => {
    // A budget floored to `0` abandons every lint before it starts, so a healthy corpus would be
    // reported as `lint-timeout`; the resolver promises a positive answer and clamps to one.
    expect(corpusLintBudgetMs({ [CORPUS_LINT_BUDGET_ENV]: "0.5" })).toBeGreaterThanOrEqual(1);
  });

  it("never answers a budget a 32-bit timer would overflow back to one millisecond", () => {
    // The other end of the same failure: `setTimeout` holds its delay in a 32-bit signed integer, so
    // a larger one OVERFLOWS and Node fires it after 1 ms -- abandoning every lint exactly as a zero
    // budget does. The cap is the largest delay such a timer accepts.
    expect(corpusLintBudgetMs({ [CORPUS_LINT_BUDGET_ENV]: "999999999999" })).toBe(2_147_483_647);
    expect(corpusLintBudgetMs({ [CORPUS_LINT_BUDGET_ENV]: "1e15" })).toBe(2_147_483_647);
  });

  it("falls back to the default on garbage and on non-positive input", () => {
    // Tolerated rather than validated: a budget is not worth failing an ingest over, so an operator
    // who mistyped one gets the default instead of a lost write.
    for (const raw of ["", "  ", "not-a-number", "0", "-1", "Infinity"]) {
      expect(corpusLintBudgetMs({ [CORPUS_LINT_BUDGET_ENV]: raw }), raw).toBe(
        CORPUS_LINT_BUDGET_MS,
      );
    }
  });
});

describe("a lint that completes (S1)", () => {
  it("answers the corpus findings of a real walk and declares no unmeasured reason", async () => {
    const root = await corpusOf(MARKED);
    const outcome = await lintCorpusAfterCommit(root, {});
    expect(outcome.dimension).toBe("wiki");
    expect(outcome.notMeasured).toBeUndefined();
    // Non-vacuity: the corpus on disk DOES earn this finding, so a leg that reports nothing is an
    // absence of the report rather than an absence of work.
    expect((outcome.findings ?? []).map((finding) => finding.rule)).toContain(MALFORMED_RULE);
  }, 60_000);
});

describe("a lint that throws (S2)", () => {
  it("settles with lint-failed and the thrown message, instead of rejecting", async () => {
    mockLinter(() => Promise.reject(new Error("the corpus reader exploded")));
    const root = await corpusOf(MARKED);
    // The await IS the assertion that nothing escapes: a rejection here would fail the case.
    const outcome = await lintCorpusAfterCommit(root, {});
    expect(outcome.notMeasured).toStrictEqual({
      reason: "lint-failed",
      detail: "the corpus reader exploded",
    });
    expect(outcome.findings).toBeUndefined();
  }, 30_000);

  it("treats a rejection with no value as a failure, never as a complete measurement", async () => {
    // Tagged on the PRESENCE of a rejection, never on the value it carried: `Promise.reject(undefined)`
    // is still a rejection, and reporting it as `complete` renders a NOT MEASURED page as measured with
    // no findings -- the one confusion S5 exists to forbid.
    mockLinter(() => Promise.reject(undefined));
    const root = await corpusOf(MARKED);
    const outcome = await lintCorpusAfterCommit(root, {});
    expect(outcome.notMeasured?.reason).toBe("lint-failed");
    expect(outcome.findings).toBeUndefined();
  }, 30_000);

  it("names the value-less rejection in words, never the string undefined", async () => {
    // A rejection that carried nothing has no message to bound, so the shared path states it in words:
    // the raw fallback would put `String(undefined)`, the literal word "undefined", on the wire.
    mockLinter(() => Promise.reject(undefined));
    const root = await corpusOf(MARKED);
    const outcome = await lintCorpusAfterCommit(root, {});
    expect(outcome.notMeasured).toStrictEqual({
      reason: "lint-failed",
      detail: "the corpus lint rejected with no value",
    });
  }, 30_000);
});

describe("a lint that resolves without a result (S2, S5)", () => {
  it("is a failure, never a complete measurement with zero findings", async () => {
    // The other way a lint can answer nothing: the promise RESOLVES, carrying no `results` array -- a
    // contract breach, not user input. Reading it as `findings: []` would stamp `complete` on a page
    // nothing measured, which is the same forbidden reading as a value-less rejection.
    mockLinter(() => Promise.resolve(undefined));
    const root = await corpusOf(MARKED);
    const outcome = await lintCorpusAfterCommit(root, {});
    expect(outcome.notMeasured).toStrictEqual({
      reason: "lint-failed",
      detail: "the corpus lint resolved without a result",
    });
    expect(outcome.findings).toBeUndefined();
  }, 30_000);
});

describe("a lint that never settles (S2, S3)", () => {
  it("abandons it at the budget and answers lint-timeout", async () => {
    mockLinter(() => new Promise<never>(() => undefined));
    const root = await corpusOf(MARKED);
    const started = Date.now();
    const outcome = await lintCorpusAfterCommit(root, { [CORPUS_LINT_BUDGET_ENV]: "20" });
    // The budget, not the lint, is what ended this call: the observed delay is bounded by the
    // budget it was given and NOT by the promise, which never settles.
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(outcome.notMeasured).toStrictEqual({
      reason: "lint-timeout",
      detail: "the corpus lint exceeded its 20 ms budget",
    });
    expect(outcome.findings).toBeUndefined();
  }, 5_000);
});
