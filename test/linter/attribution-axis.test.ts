/**
 * @file test/linter/attribution-axis.test.ts
 * @description The attribution sub-dimension (S13 of `odd/tasks/wiki-health-lint.md`,
 * T8): what the axes can speak for, what they cannot, and WHY the difference is not a
 * number.
 *
 * WHY THE REASON IS PINNED AND NOT MEASURED. `wiki.pages.attribution_gaps` is written only
 * when a compile FOUND an unattributed source (`page-renderer.ts:385`), is left absent for a
 * page that cited everything, and defaults to `'[]'::jsonb` on the column
 * (`schema.sql:104`). Those three facts make an empty array mean "fully attributed", "never
 * measured" and "hand-authored, so no compile ever looked" at the same time, and a
 * denominator built out of that ambiguity would be a FABRICATED one — worse than an honest
 * unknown, which is the whole point of S13. So this sub-dimension reports `no-verificado`,
 * and these cases pin the sentence that says so, verbatim, because a reason nobody pinned is
 * a reason the next contributor rewrites into "0 unattributed sources".
 *
 * THE STACK-BACKED CASE IS THE ONE THAT MATTERS. A file-backed run has no rows at all, so it
 * would report an unknown for the trivial reason. The Stack case seeds a page whose
 * `attribution_gaps` is NON-EMPTY and one whose array is empty, and asserts neither becomes a
 * count: the column records gaps, never the fact that attribution was measured.
 *
 * These cases read the health block through `lint()` — the same entry point the SDK facade
 * and the `lint_wiki` MCP tool call — and never reach into the linter's internals.
 */
import { usePerCaseFileMode, withFileMode } from "../fixtures/file-mode.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lint } from "../../packages/wiki/src/linter/index.js";
import type { LintSummary } from "../../packages/wiki/src/linter/types.js";
import { HEALTH_ATTRIBUTION_REASON } from "../../packages/wiki/src/linter/health.js";
import { measureAttribution } from "../../packages/wiki/src/linter/attribution-axis.js";
import { createPageWriteSink } from "../../packages/wiki/src/dimensions/wiki/page-write-sink.js";
import { createProbeStack } from "../dimensions/harness-lifecycle.js";
import type { ProbeStack } from "../dimensions/harness-lifecycle.js";
import { tempRootTracker } from "../temp-roots.js";

/**
 * The reason, character for character.
 *
 * Pinned here rather than only compared against the exported constant: a test that only
 * compares the two would pass whatever the constant said, including a rewrite that quietly
 * turned an unknown into a clean zero.
 */
const EXPECTED_REASON =
  "Primary-source coverage was measured; additional attribution was not. A page's primary " +
  "source is relational (wiki.pages.source_identity), so the axes can speak for it; every " +
  "further source a page draws on is stored in wiki.pages.attribution_gaps and stays " +
  "unverified, because nothing records that attribution was ever computed: that column is " +
  "written only when a compile FOUND an unattributed source, a page that cites all of them " +
  "is left with no marker at all, and the column defaults to an empty array. An empty array " +
  "therefore cannot be told apart from a page nobody measured, so there is no honest " +
  "population to count over.";

const tracker = tempRootTracker();
afterEach(() => tracker.cleanup());

// This file asserts BOTH modes: a no-database root and a Stack whose rows carry gaps, so it
// declares the mode per case instead of for the whole file.
usePerCaseFileMode();

/** The health block, or a failure saying the report never carried one. */
function attributionOf(summary: LintSummary): NonNullable<LintSummary["health"]>["attribution"] {
  if (summary.health === undefined) throw new Error("lint() returned no health block");
  return summary.health.attribution;
}

/**
 * Assert the sub-dimension states an unknown, in the pinned words, with no figure at all.
 *
 * @param summary - What `lint()` returned.
 * @param where - A phrase naming the run, for the failure message.
 */
function expectUnverified(summary: LintSummary, where: string): void {
  const attribution = attributionOf(summary);
  // EXACTLY two keys: a state and a reason. A count, a population or a list of items here
  // would be the fabricated denominator S13 forbids.
  expect(Object.keys(attribution).sort()).toEqual(["reason", "state"]);
  expect(attribution.state).toBe("no-verificado");
  expect({ where, reason: attribution.reason }).toEqual({ where, reason: EXPECTED_REASON });
}

describe("the attribution sub-dimension states what it cannot verify", () => {
  it("pins the reason verbatim, and the exported constant is that same sentence", async () => {
    const root = await tracker.create("attribution-axis-");
    await mkdir(path.join(root, "wiki", "concepts"), { recursive: true });
    await writeFile(
      path.join(root, "wiki", "concepts", "alpha.md"),
      "---\ntitle: Alpha\nsummary: A page.\n---\n\nAlpha explains enough to clear the empty-page check.\n",
      "utf8",
    );

    expectUnverified(await withFileMode(async () => await lint(root)), "file-backed");
    // The report carries the constant, and the constant is the sentence above: one home, so a
    // second copy of the wording cannot drift away from the pinned one.
    expect(HEALTH_ATTRIBUTION_REASON).toBe(EXPECTED_REASON);
  });

  it("says primary-source coverage was measured while additional attribution was not", () => {
    // A reader must not mistake silence for a clean result.
    expect(HEALTH_ATTRIBUTION_REASON).toContain("Primary-source coverage was measured");
    expect(HEALTH_ATTRIBUTION_REASON).toContain("additional attribution was not");
    // And it names the MISSING SIGNAL, not only the disappointment: without it a reader
    // cannot tell what would have to exist for the axis to become measurable.
    expect(HEALTH_ATTRIBUTION_REASON).toContain("wiki.pages.attribution_gaps");
    expect(HEALTH_ATTRIBUTION_REASON).toContain("nothing records that attribution was ever computed");
    expect(HEALTH_ATTRIBUTION_REASON).toContain("cannot be told apart");
  });
});

/**
 * The function itself, not the report that carries it.
 *
 * The cases above assert the block the report exposes; this one pins the source of that block, so
 * the name of the test states the limit out loud: the function takes no arguments, reads nothing,
 * and therefore measures nothing. Wiring it to real data is option-B work and is deferred, which is
 * why the asserted value is a constant and not a comparison against a stored population.
 */
describe("measureAttribution measures nothing", () => {
  it("reports no-verificado unconditionally because it measures nothing", () => {
    // No input, so no repository, Stack or page can change the answer: the call is a constant
    // dressed as a measurement, and a figure here would be the fabricated denominator S13 forbids.
    expect(measureAttribution()).toEqual({
      state: "no-verificado",
      reason: HEALTH_ATTRIBUTION_REASON,
    });
  });
});

describe("a Stack that HAS attribution gaps still gets no count", () => {
  /** The Stack one case works against. */
  let stack: ProbeStack;

  beforeEach(async () => {
    stack = await createProbeStack("attribution-axis");
  });

  afterEach(async () => {
    await stack.harness.cleanup();
  });

  it("does not turn a stored gap, or a stored empty array, into a denominator", async () => {
    expect(stack.harness.reachable, "this case needs a reachable test database").toBe(true);
    const write = createPageWriteSink(stack.harness.db, stack.harness.stackId);
    // One page a compile marked as not fully attributed, one it left unmarked: the two
    // states the column cannot tell apart from "never measured".
    await write({
      directory: "concepts",
      slug: "gapped",
      body: "---\ntitle: Gapped\nsummary: A page.\nattributionGaps:\n  - source-a.md\n---\n\nA body.\n",
    });
    await write({
      directory: "concepts",
      slug: "clean",
      body: "---\ntitle: Clean\nsummary: A page.\n---\n\nA body.\n",
    });

    expectUnverified(await lint(await tracker.create("attribution-axis-"), stack.env()), "stack-backed");
  });
});
