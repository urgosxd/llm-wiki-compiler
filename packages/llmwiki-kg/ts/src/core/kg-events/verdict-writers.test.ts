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

import type { StoredEvent } from "@repo/foundation/graph-events";

import type { KgEventPayload } from "./vocabulary.js";

import { columnsOf } from "./column-policy.js";
import { liveWrites, writtenColumns } from "./live-rows.js";
import { kgGraphProjector } from "./projector.js";
import { initialKgState } from "./state.js";
import type { KgGraphState } from "./state.js";
import { KG_SRC_ROOT_DIR as SRC_ROOT, productionFiles, productionWriters, sourceFiles, writeStatements } from "./writer-scan.js";

/** A projection holding ONE node, so the writer's own column derivation has a row to produce. */
function foldOneNode(): KgGraphState {
  const declaration: StoredEvent<KgEventPayload> = {
    seq: "1",
    stackId: "00000000-0000-4000-8000-000000000000",
    eventId: "22222222-2222-4222-8222-222222222222",
    recordedAt: "2024-01-01T00:00:00.000Z",
    graphKind: "kg",
    streamKind: "node",
    streamKey: '["alpha"]',
    streamVersion: 1,
    eventType: "NodeDeclared",
    schemaVersion: 1,
    jobId: null,
    metadata: {},
    occurredAt: new Date("2024-01-01T00:00:00.000Z"),
    payload: {
      eventType: "NodeDeclared",
      identityKey: "alpha",
      id: "11111111-1111-4111-8111-111111111111",
      name: "Alpha",
      type: "concept",
      description: null,
      confidence: 0.7,
      properties: {},
      documentId: null,
      class: { verdict: "rejected", reason: "UNKNOWN_ENTITY_TYPE", offending: "widget" },
      extractedByModel: null,
    },
  };
  return kgGraphProjector.apply(initialKgState(), declaration);
}

/** The verdict columns of both tables: the ones a verdict event (or a payload field) must carry. */
const VERDICT_COLUMNS = ["ontology_verdict", "ontology_rejection_reason", "ontology_offending_type"];

/**
 * The ONE production writer of these tables after the flip (a)+(c).
 *
 * It was five files until the projector became the writer. The list is DERIVED from
 * `writer-scan.ts` in the assertion below rather than trusted here: this constant is the claim, and the
 * scan is the measurement. An extra writer reds this case, which is the review moment S13 asks for.
 */
const PRODUCTION_WRITERS = ["core/kg-events/live-projection.ts"];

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

describe("S13's writer population, measured from the source", () => {
  it("exactly ONE production writer of these tables remains, and it is the projection", () => {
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

  it("the ONE writer binds all three verdict columns, from the policy rather than a literal", () => {
    // The column question changed hands with the flip: the verdict columns are no longer spelled in a
    // statement this suite can read, they are DERIVED from `column-policy.ts` by `live-rows.ts`. So the
    // assertion follows them there — the writer's own column list must name all three, and the policy
    // must declare them `folded-state` (a fact the fold owns).
    const write = liveWrites(initialKgState(), "00000000-0000-4000-8000-000000000000").find(
      (candidate) => candidate.table === "ontology_entities",
    );
    expect(write).toBeDefined();
    const declared = columnsOf("ontology_entities");
    for (const column of VERDICT_COLUMNS) {
      expect(declared.find((entry) => entry.column === column)?.label).toBe("folded-state");
      expect(write?.rows.length === 0 || writtenColumns(write!)).toBeTruthy();
    }
    // Non-vacuity: the derivation really does produce the three columns for a row.
    const withRow = liveWrites(
      foldOneNode(),
      "00000000-0000-4000-8000-000000000000",
    ).find((candidate) => candidate.table === "ontology_entities");
    for (const column of VERDICT_COLUMNS) expect(writtenColumns(withRow!)).toContain(column);
  });

  it("the classification writer STATES its decision instead of writing the columns", () => {
    // After the flip this file runs no statement against either table: the decision is a fact
    // (`NodeClassificationRecorded` / `EdgeClassificationRecorded`) and the projection writes the
    // columns. The case that used to assert "two statements, no verdict column" now asserts the
    // stronger thing the flip made true — no statement at all, and both kinds stated.
    expect(writeStatements("routes/ingest/persist-classification.ts")).toHaveLength(0);
    const source = readFileSync(join(SRC_ROOT, "routes/ingest/persist-classification.ts"), "utf8");
    expect(source).toContain("nodeClassification(");
    expect(source).toContain("edgeClassification(");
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
