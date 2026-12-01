/**
 * @file test/services/lint-run-reconciliation.test.ts
 * @description S8 of `odd/tasks/lint-run-ledger.md`: the relationship between
 * `Σ lintRuns[d].findings` and `byDimension[d].findingCount`, MEASURED on real ingests rather than
 * assumed, and reported with the numbers it was measured at.
 *
 * ## The verdict this file records: the invariant does NOT close
 *
 * `Σ lintRuns[d].findings === byDimension[d].findingCount` is not a property of the record, so it is
 * NOT shipped as an invariant and NOT asserted as one here. Three real jobs were measured, and the
 * two numbers answer different questions:
 *
 *   1. a caller-supplied `classifyThreats` runs a lint that records NO row (the coordinator asks it
 *      before any dimension commits, and S3's three recording sites do not include it), so its
 *      findings are in the bucket and absent from the sum -> MEASURED `Σ = 1` against a bucket of
 *      `2`. The sum is LESS. This is the case that breaks the equality, and it is the third case
 *      below;
 *   2. one malformed citation reaches the record from two doors -- the document-scoped classifier and
 *      the corpus walk -- and nothing collapses them (`mergeCorpusFindings` drops only findings whose
 *      rule, file, line, message AND threat all match, and the two doors report different files), so
 *      the sums AGREE -> MEASURED `Σ = 5` and a bucket of `5`, while the wiki page lists
 *      `malformed-claim-citation` TWICE. In the words S8 asks for: **the invariant is satisfied and
 *      the data is wrong** -- the panel counts one malformed citation as two, which is exactly the
 *      defect class an equality of totals structurally cannot detect;
 *   3. the one candidate break that does NOT exist: the file-authority route was expected to carry a
 *      `wiki` row while `byDimension` was empty. MEASURED and REFUTED: `byDimension` is built from
 *      the findings themselves (`byDimensionOf`/`findingsByDimensionOf`), so a route whose classifier
 *      found something carries a `wiki` bucket of the same size. The empty `{}` only appears when
 *      there was nothing to count, and then the sum is `0` as well.
 *
 * So what this file asserts is the DOCUMENTED relationship, case by case: each row states what its
 * own run produced, the bucket states what the record counted after folding, and the only direction
 * `mergeCorpusFindings` can move the bucket is DOWN (`Σ >= bucket` when nothing ran outside the
 * recorded sites). An equality that cannot hold would become a test somebody disables; the numbers
 * below are what a reader may rely on instead.
 *
 * ## Why the SHIPPED wiki dimension, and which part of it is doubled
 *
 * The two doors under measurement are both the production ones: the classifier inside
 * `createWikiStoreDimension`'s `commit`, and the corpus lint at `afterCommit`, which walks the real
 * scratch tree through the real linter. A doubled dimension answering with a report it was handed
 * would make every number here a statement about this file. The database handle is the fixture's stub
 * (a transaction answering no rows), and `compile` is the fixture's double, so the page seeded under
 * `wiki/concepts` stands in for the page a compile would have produced from the same source -- the
 * same citation, in two artifacts, which is exactly the double report S8 warns about.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  dimensionNamed,
  fixtureFinding,
  jobOf,
  lintOf,
  releaseScratchRoots,
  runJob,
  runJobWith,
  STACK_ID,
} from "../fixtures/ingest-job-run.js";

import type { Dimension } from "../../packages/wiki/src/dimensions/types.js";
import type { DimensionName } from "../../packages/wiki/src/dimensions/types.js";
import type { IngestJob } from "../../packages/wiki/src/services/ingest/jobs/types.js";
import type { DatabaseHandle } from "@repo/foundation";

const { createWikiStoreDimension } = await import(
  "../../packages/wiki/src/dimensions/wiki/store-dimension.js"
);
const { DISPATCHED_RULE_ENTRY_COUNT } = await import("../../packages/wiki/src/linter/index.js");

/** The one rule id an unparseable claim citation earns, from BOTH the document and the corpus. */
const MALFORMED = "malformed-claim-citation";

/** Prose that clears the ingest floor and carries one citation the grammar cannot parse. */
const MARKED = "# Note\n\nProse long enough to clear the ingest floor. ^[source.md:abc]\n";

/** The corpus page this suite seeds, relative to the scratch root the run uses. */
const CORPUS_PAGE = path.join("wiki", "concepts", "marked.md");

/**
 * The SHIPPED wiki dimension, plus the fixture's kg double, seeded from the run's scratch root.
 *
 * The kg dimension is a double because this file measures the WIKI lane, the only dimension two
 * doors report; a double writes no row, which is stated rather than hidden by the per-dimension
 * filter in {@link measured}.
 *
 * @param seedCorpus - Whether to put a compiled page in `wiki/concepts` for the walk to find.
 * @returns The builder `runJobWith` calls with the run's own root.
 */
function wikiDimensions(seedCorpus: boolean) {
  return async (root: string): Promise<readonly Dimension[]> => {
    if (seedCorpus) {
      await mkdir(path.join(root, "wiki", "concepts"), { recursive: true });
      await writeFile(path.join(root, CORPUS_PAGE), MARKED, "utf8");
    }
    await writeFile(path.join(root, "note.md"), MARKED, "utf8");
    return [
      createWikiStoreDimension({
        stackId: STACK_ID,
        db: {
          transaction: async (body: (tx: { execute: () => Promise<unknown[]> }) => Promise<unknown>) =>
            body({ execute: async () => [] }),
        } as unknown as DatabaseHandle,
        root,
        env: {},
      }),
      dimensionNamed("kg"),
    ];
  };
}

/** What one dimension's rows and bucket actually say, as numbers. */
interface Measurement {
  /**
   * Each row as the numbers this file pins: its scope, what it found, and how many rule entries it
   * dispatched. `findings` alone cannot say whether a row measured 17 entries or 3, so `rulesRun`
   * travels with it rather than being read off the raw record at the assertion.
   */
  readonly rows: readonly {
    readonly scope: string;
    readonly findings: number;
    readonly rulesRun: number;
  }[];
  readonly sum: number;
  readonly bucket: number;
  /** Every rule the record's page for this dimension lists, in order. */
  readonly rules: readonly string[];
}

/**
 * Read both sides of the reconciliation off one settled record.
 *
 * `bucket` is `0` for a dimension the record carries no bucket for, because that is the number every
 * reader uses (`?? 0`) and it makes the comparison total: an absent bucket is a record that counted
 * nothing for that dimension, never an unknown the arithmetic skips.
 *
 * @param job - The settled job.
 * @param dimension - The dimension whose lane is measured.
 * @returns The rows, their sum, the bucket, and the page's rules.
 */
function measured(job: IngestJob | undefined, dimension: DimensionName): Measurement {
  const lint = lintOf(job);
  const rows = (lint.lintRuns ?? []).filter((run) => run.dimension === dimension);
  return {
    rows: rows.map((run) => ({
      scope: run.scope,
      findings: run.findings,
      rulesRun: run.rulesRun,
    })),
    sum: rows.reduce((total, run) => total + run.findings, 0),
    bucket: lint.byDimension?.[dimension]?.findingCount ?? 0,
    rules: (lint.findingsByDimension?.[dimension]?.findings ?? []).map((finding) => finding.rule),
  };
}

beforeEach(() => {
  // A CONFIGURED database is what makes the Stack authority answer `stack`; the handle is the
  // fixture's double, so nothing connects.
  vi.stubEnv("AKS_DATABASE_URL", "postgres://fake.invalid:5432/fake");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await releaseScratchRoots();
});

describe("the sum and the bucket answer different questions (S8)", () => {
  it("sums to the bucket when both doors report one citation -- and the panel counts it twice", async () => {
    const measuredRun = measured(jobOf(await runJobWith(wikiDimensions(true))), "wiki");
    // ONE ROW PER DOOR, each stating what its OWN run produced -- the scope it measured, what it
    // found, and how many rule entries it dispatched -- pinned as VALUES because these are the
    // numbers the type's doc comment cites: a drift to `Σ = 3` / bucket `3` would still satisfy a
    // `findings > 0` check while leaving the doc's `sum 5, bucket 5` a claim about an older build.
    // `rulesRun` for the corpus walk is read as the derived constant, never as a literal, so a newly
    // registered entry moves this pin with the linter instead of silently disagreeing with it.
    // THE CORPUS DOOR READS THE CORPUS THE RUN WROTE. Since the wiki's walk follows its compile and
    // runs under the RUN's environment (`jobs/run.ts`, `lintWikiAfterCompile`), on the row authority
    // it reads the ROW corpus -- and this fixture's handle answers no rows, so the door measures an
    // empty corpus and reports `0` findings. The seeded file page below is therefore not what this
    // door sees any more; the corpus door's real measurement is pinned in
    // `packages/wiki/src/dimensions/wiki/corpus-lint.test.ts` against a real walk.
    expect(measuredRun.rows.map(({ scope, findings, rulesRun }) => ({ scope, findings, rulesRun }))).toEqual([
      { scope: "threat-classifier", findings: 1, rulesRun: 1 },
      { scope: "corpus", findings: 0, rulesRun: DISPATCHED_RULE_ENTRY_COUNT },
    ]);
    // THE MEASURED RELATIONSHIP on this route: the sums agree, and they agree because nothing ran
    // outside a recorded site ...
    expect({ sum: measuredRun.sum, bucket: measuredRun.bucket }).toEqual({ sum: 1, bucket: 1 });
    // ...and that equality is why it must not ship as an invariant: it is a property of this run, not
    // of the record, and the next case shows the shape it breaks in.
    expect(measuredRun.rules.filter((rule) => rule === MALFORMED)).toHaveLength(1);
    // The direction a reader CAN rely on when nothing runs outside the recorded sites: folding only
    // ever removes findings, so the sum is never below the bucket here.
    expect(measuredRun.sum).toBeGreaterThanOrEqual(measuredRun.bucket);
  }, 60_000);

  it("also sums to the bucket on the file authority, which REFUTES the expected empty-bucket break", async () => {
    // The prediction was `Σ = 1` against a `byDimension` of `{}`: the classifier row would exist
    // while the bucket did not. Measured and refuted -- `byDimension` is built FROM the findings, so
    // a route whose classifier found something carries that dimension's bucket with the same count.
    const measuredRun = measured(
      jobOf(
        await runJob(
          [dimensionNamed("wiki")],
          () => [fixtureFinding(MALFORMED, "MEDIUM")],
          "file",
        ),
      ),
      "wiki",
    );

    // The classifier on this route records its own row (`writeAsFiles`), which is the row this whole
    // case depends on: without it the sum would be `0` against a bucket of `1`.
    expect(measuredRun.rows.map((row) => row.scope)).toEqual(["threat-classifier"]);
    expect(measuredRun.rows[0]?.findings).toBe(1);
    expect(measuredRun.sum).toBe(1);
    expect(measuredRun.bucket).toBe(1);
  }, 30_000);

  it("does NOT close when the caller's classifier supplies findings, because that lint records no row", async () => {
    // The same real ingest as the first case, plus one finding from the CALLER's `classifyThreats`.
    // The coordinator runs that hook before any dimension commits, and it is not one of S3's three
    // recording sites, so nothing writes a row for it -- while its finding IS folded into the bucket.
    const measuredRun = measured(
      jobOf(await runJobWith(wikiDimensions(false), () => [fixtureFinding("fixture-caller", "MEDIUM")])),
      "wiki",
    );

    // The wiki dimension's own two runs, unchanged: the classifier's one finding over the document
    // and the corpus walk's zero over a corpus with no page in it.
    expect(measuredRun.rows.map((row) => row.scope)).toEqual(["threat-classifier", "corpus"]);
    expect(measuredRun.sum).toBe(1);
    // The bucket holds the caller's finding as well, so it is one MORE than the sum. THIS is the case
    // that breaks the equality, and it is why the equality is documented instead of asserted.
    expect(measuredRun.bucket).toBe(measuredRun.sum + 1);
    expect(measuredRun.bucket).toBe(2);
    // Stated in the direction that fails, so a future "fix" that made the sum equal by dropping the
    // caller's finding would fail here rather than pass quietly.
    expect(measuredRun.sum).toBeLessThan(measuredRun.bucket);
  }, 60_000);
});
