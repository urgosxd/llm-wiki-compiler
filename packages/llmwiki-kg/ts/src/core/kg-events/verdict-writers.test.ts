/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/verdict-writers.test.ts
 * @description S13's record, MEASURED instead of prose: which files in this package write the two
 * KG graph tables, which of them write the verdict columns, and which columns the classification
 * writer really rewrites.
 *
 * ## The defect this file exists to prevent
 *
 * `docs/kg-event-sourced-graph.md` said `routes/ingest/persist-classification.ts` writes "the
 * verdict columns, re-judging after the fact" and needed "an edge verdict event". Both halves were
 * wrong: its two statements set `classification_state`, `canonical_type`, `support_state`,
 * `compatibility`, `jev_*`, `catalog_version`, `classifier_version` and
 * `classification_updated_at`, and none of them names `ontology_verdict`,
 * `ontology_rejection_reason` or `ontology_offending_type`. A prose table read by a reviewer was
 * wrong about the presence of a column, so the claim now has an assertion behind it.
 *
 * ## One case changed hands: the coverage gap is CLOSED (T10, S20a/S20d)
 *
 * Case (e) below used to assert that `vocabulary.ts` declared no field for a classification column,
 * which was the second half of the corrected row: the columns this writer really rewrites were
 * carried by NO event at all. T10 closed that gap by minting `NodeClassificationRecorded` and
 * `EdgeClassificationRecorded`, so the case now pins the closure instead of the gap — the same alarm
 * firing in the other direction, which is what it was written for.
 *
 * ## What the population is, and why the harness files are excluded by name
 *
 * The scan walks `packages/llmwiki-kg/ts/src` and skips three kinds of file: `*.test.ts`, anything
 * under a `testing/` directory, and `*-harness.ts`. The last one is a measurement, not a
 * convenience: 21 harness files exist and six of them write these tables
 * ({@link WRITING_HARNESSES}, pinned below), and two mention `ontology_verdict` at all. They are
 * test support — no production route reaches them — so a claim about what PRODUCTION writes has to
 * exclude them, and excluding them by a suffix rule while pinning exactly which ones it caught is
 * how that exclusion stays visible instead of becoming a hole. A new harness that starts writing
 * these tables fails {@link it} below, which is the review moment.
 *
 * ## Why the scan itself is imported
 *
 * `writer-scan.ts` holds the walk and the write-statement pattern, because S20a's inventory
 * (`writer-inventory.test.ts`) asks the same population the same question. A second transcription
 * here would be a second definition of "what counts as a write", and the two would drift exactly
 * like two copies of a merge rule. Every assertion below is unchanged by that move.
 *
 * ## Why the assertions are about FILES and not about lines
 *
 * The blocking question is "who else would have to emit an event before the flip", and the answer
 * is a writer, not a statement. The statement-level cases below are the narrower ones, and they
 * exist because the wrong claim was about a column list: that is the granularity a reviewer needs
 * to check, so it is the granularity an assertion now covers.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { KG_SRC_ROOT_DIR as SRC_ROOT, productionFiles, productionWriters, sourceFiles, writeStatements } from "./writer-scan.js";

/** The verdict columns of both tables: the ones a verdict event (or a payload field) must carry. */
const VERDICT_COLUMNS = ["ontology_verdict", "ontology_rejection_reason", "ontology_offending_type"];

/** The five PRODUCTION writers of these tables on this branch, and the reason each one matters. */
const PRODUCTION_WRITERS = [
  "core/consolidation.ts",
  "core/document-consolidation.ts",
  "core/source-forget.ts",
  "routes/ingest/persist-classification.ts",
  "routes/synthesize/description.ts",
];

/** The `*-harness.ts` files the suffix rule excludes FROM THE WRITER SET, measured and pinned. */
const WRITING_HARNESSES = [
  "core/health/health-harness.ts",
  "routes/aks-harness.ts",
  "routes/classification-log/prune-harness.ts",
  "routes/pages-harness.ts",
  "routes/quarantine-harness.ts",
  "schema-open-classification-harness.ts",
];

/** The files under a pinned prefix, for the narrow scans below. */
function filesUnder(prefix: string): readonly string[] {
  return sourceFiles().filter((file) => file.startsWith(prefix));
}

/** The files whose write statements name a given column. */
function writersOf(column: string, population: readonly string[]): readonly string[] {
  return population.filter((file) => writeStatements(file).some((body) => body.includes(column)));
}

describe("S13's writer population, measured from the source", () => {
  it("the production writers of ontology_entities / ontology_relationships are exactly these five", () => {
    const scanned = productionFiles();
    // Non-vacuity: an empty or truncated walk cannot pass this, and the writer set cannot be empty
    // either — the corpus suites prove these files write before this case is reached.
    expect(scanned.length).toBeGreaterThan(300);
    expect(productionWriters().length).toBeGreaterThan(0);
    expect(productionWriters()).toEqual(PRODUCTION_WRITERS);
  });

  it("the harness files the suffix rule excludes are exactly these, so the exclusion is pinned", () => {
    const harnesses = sourceFiles().filter((file) => file.endsWith("-harness.ts"));
    const writing = harnesses.filter((file) => writeStatements(file).length > 0);
    expect(writing).toEqual(WRITING_HARNESSES);
  });

  it("no production file but core/document-consolidation.ts writes a verdict column", () => {
    for (const column of VERDICT_COLUMNS) {
      expect(writersOf(column, PRODUCTION_WRITERS)).toEqual(["core/document-consolidation.ts"]);
    }
  });

  it("the classification writer rewrites classification columns, not the verdict ones", () => {
    const statements = writeStatements("routes/ingest/persist-classification.ts");
    expect(statements).toHaveLength(2);
    for (const body of statements) {
      expect(body).toContain("classification_state");
      for (const column of VERDICT_COLUMNS) expect(body).not.toContain(column);
    }
  });

  it("the event vocabulary declares the classification columns, in the two kinds S20d minted", () => {
    // The OTHER half of the corrected row: the columns this writer really rewrites were carried by
    // no event at all when this case was written, and T10 minted the two kinds that carry them. A
    // reader who deletes either kind finds this case red instead of the record staying quietly wrong.
    const vocabulary = readFileSync(
      join(SRC_ROOT, "core/kg-events/vocabulary.ts"),
      "utf8",
    );
    expect(vocabulary).toContain("NodeClassificationRecorded");
    expect(vocabulary).toContain("EdgeClassificationRecorded");
    expect(vocabulary).toContain("compatibility");
    expect(filesUnder("core/kg-events/")).toContain("core/kg-events/vocabulary.ts");
  });
});
