/**
 * @file packages/wiki/src/services/ingest/authority-lint-tolerance.test.ts
 * @description S5 of `odd/tasks/kg-medium-tier-completeness.md`: the regression pin for the ` ?? [] `
 * tolerance shipped in `8a7ebe89`. A classifier that answers `undefined` must not throw on EITHER
 * authority, and the ingest must still be the clean pass it would have been.
 *
 * ## Why the cast IS the point
 *
 * `classifyThreats` is declared `(input: DimensionInput) => readonly LintResult[]`, so `undefined` is
 * not a value the type permits and a caller can only reach it by casting — which is what the
 * classifier below does, deliberately. The runtime tolerance exists BECAUSE the type cannot forbid it:
 * a JavaScript caller, a classifier typed loosely at its own boundary, or an `async` mistake arrives
 * with `undefined`, and the report used to die in `stampClassifierFindings`'s `findings.map`.
 *
 * ## The tolerance has TWO sites and both are pinned here
 *
 * The row authority reaches it through `classifyFindingsOf`
 * (`stampClassifierFindings(options.classifyThreats?.(input) ?? [])`), and the file authority through
 * `writeAsFiles` (`threatClassifierOf(runOptions)(input) ?? []`, `services/ingest/service.ts`), which
 * is the same answer spelled at the second authority so one document is not tolerated on one route
 * and fatal on the other.
 *
 * ## Why the assertions are the CLEAN PASS and not `not.toThrow()`
 *
 * "It did not throw" is also satisfied by a tolerance that swallowed the report and then stopped
 * writing. Each case therefore asserts what a clean pass observably produces — the observation byte
 * for byte, the artifact the run reports, the directory it landed in, and on the row authority the
 * one commit its dimension made — so a tolerance that swallowed more than the tolerance fails here.
 */
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DimensionName } from "../../dimensions/types.js";
import type { LintResult } from "../../linter/types.js";
import { ingestSourceWithDimensions, type IngestSourceOutcome } from "./service.js";
import { makeProject, okWikiDimension, portOf, removeScratch } from "./service.fixtures.js";

/** A real Stack id, so the row authority is settled by the caller and never by a database. */
const STACK_ID = "11111111-1111-4111-8111-111111111111";

/** Long enough to clear the ingest floor, and nothing the citation grammar objects to. */
const CLEAN = "A document long enough to clear the ingest floor. Prose. Nothing marked here.\n";

/** What a clean pass reports on BOTH authorities: no classifier findings, so nothing to judge. */
const CLEAN_LINT = '{"decision":"proceed","findings":[]}';

/** The slug the row authority's wiki double answers with, which is the artifact it reports. */
const SLUG = "tolerance-doc";

/** Every scratch directory this suite created, removed in teardown so no state survives. */
afterEach(removeScratch);

/**
 * A classifier that answers `undefined`, breaching its declared `readonly LintResult[]` contract.
 *
 * The double cast is the subject of this file rather than an accident: `undefined` cannot be written
 * under that signature, so the only way it ever arrives is a caller that lied to the compiler — and
 * the tolerance is what keeps such a caller from turning one document into a TypeError.
 *
 * @returns `undefined`, cast to the return type the port declares.
 */
const answersNothing = (): readonly LintResult[] => undefined as unknown as readonly LintResult[];

/**
 * Assert what BOTH authorities must report once the tolerance has folded `undefined` to nothing.
 *
 * One helper rather than two spellings: the requirement is that a caller's breach is tolerated the
 * same way on both routes, and a second copy of this comparison would be a second definition of what
 * "a clean pass" reports. What is specific to one authority — where the write landed, what committed
 * — stays in that authority's own case.
 *
 * @param outcome - What one authority answered for the clean document.
 */
function expectCleanPass(outcome: IngestSourceOutcome): void {
  // The observation a clean pass carries, byte for byte: `undefined` folded to `[]`, nothing else.
  expect(JSON.stringify(outcome.lint)).toBe(CLEAN_LINT);
  expect(outcome.lint?.decision).toBe("proceed");
  expect(outcome.lint?.findings).toEqual([]);
  // The write a clean pass makes, at the path the run reports, under the document's own name.
  expect(outcome.result.writeStatus).toBe("created");
  expect(outcome.result.filename).toBe(`${SLUG}.md`);
}

describe("a classifier that answers `undefined` is tolerated (S5)", () => {
  it("passes cleanly on the file authority, which classifies before it writes", async () => {
    const { root, source } = await makeProject(CLEAN, `${SLUG}.md`);

    // An ingest that rejected on an `undefined` report would fail HERE rather than below, which is
    // the tolerance's first half: the call resolves.
    const outcome = await ingestSourceWithDimensions(root, source, undefined, {}, {}, undefined, {
      classifyThreats: answersNothing,
    });

    expectCleanPass(outcome);
    // Exactly one artifact, at the path the run reported, holding the document that was ingested.
    expect(await readdir(path.join(root, "sources"))).toEqual([outcome.result.filename]);
    expect(await readFile(path.join(root, "sources", outcome.result.filename), "utf-8")).toContain(
      "Nothing marked here.",
    );
  }, 60_000);

  it("passes cleanly on the row authority, which classifies inside its transaction", async () => {
    const { root, source } = await makeProject(CLEAN, `${SLUG}.md`);
    const commits: DimensionName[] = [];

    // The same tolerance on the authority the coordinator owns: `undefined` folded to `[]` instead
    // of reaching `findings.map`, which is the TypeError this case exists to keep from returning.
    const outcome = await ingestSourceWithDimensions(
      root,
      source,
      undefined,
      process.env,
      { stackId: STACK_ID },
      portOf(okWikiDimension(root, SLUG, commits)),
      { classifyThreats: answersNothing },
    );

    expectCleanPass(outcome);
    // The commit a clean pass makes, exactly once, and the report that says so. The report is read
    // for the `wiki` entry only: which OTHER dimensions this machine's `LLMWIKI_DIMENSIONS` disables
    // is not this case's subject, and pinning that would fail on a differently configured host.
    expect(commits).toEqual(["wiki"]);
    expect(outcome.dimensions?.filter((dimension) => dimension.name === "wiki")).toEqual([
      { name: "wiki", status: "succeeded", summary: "wiki:created" },
    ]);
    // The double writes no file and the coordinator wrote none for it: nothing extra landed.
    expect(await readdir(path.join(root, "sources")).catch(() => [] as string[])).toEqual([]);
  }, 60_000);
});
