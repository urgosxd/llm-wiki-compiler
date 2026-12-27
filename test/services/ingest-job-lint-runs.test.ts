/**
 * @file test/services/ingest-job-lint-runs.test.ts
 * @description S3, S4 and S5 of `odd/tasks/lint-run-ledger.md`: every lint an ingest performs records
 * its OWN row, with a real clock pair, the count of what it dispatched, and how it ended.
 *
 * ## What was unproven until this file
 *
 * Commit 1 landed the type, the three sites and the wiring, but no test asserted that a row is
 * actually WRITTEN: the extended pins in `ingest-job-dimensions.test.ts` compose dimension doubles,
 * whose `commit` returns no row, so they could only pin the presence of an empty array. That is
 * `Risk: item 6` of that commit's handoff, and this file closes it with the sites themselves.
 *
 * ## Two cases, because the two carriers cannot both be driven from here
 *
 *   1. a REAL ingest (`runJobWith`) whose wiki dimension is the SHIPPED `createWikiStoreDimension`, on
 *      the fixture's stub handle. It records TWO rows end to end -- the document-scoped classifier
 *      inside the write transaction and the corpus lint at `afterCommit`, which walks the real scratch
 *      tree through the real linter. Both travel the shipped carrier: `CommittedWrite.lintRun` ->
 *      `recordCommit` -> `judgeCompiledState` -> `IngestLintObservation.lintRuns` -> the job record;
 *   2. the SHIPPED `createKgDimension`, committing on a REAL transaction against this process's own
 *      Postgres, which records the third row at its own site.
 *
 * THE KG ROW IS ABSENT FROM THE FIRST CASE'S RECORD, and the reason is structural rather than a gap
 * in the ledger: that job's coordinator transaction is the fixture's STUB, so the kg dimension's lint
 * would read its findings from a handle that answers every statement with no rows -- a fabricated
 * clean bill. The only alternative inside a job is to replace `@repo/kg` wholesale, which the
 * dimension-boundary gate forbids a wiki-side file from naming at all. So the kg site is proven where
 * its own read is real, and the CARRIER it uses is the same `CommittedWrite.lintRun` -> `recordCommit`
 * path the classifier row travels end to end in case 1.
 *
 * ## No count of rows is asserted as a number
 *
 * What must hold is "one row per lint that ran", so each case lists the rows it expects -- one per
 * site, values read from the definitions that own them -- and compares by equality. A `3` here would
 * be exactly the magic number the ledger exists to make unnecessary.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";

// FIRST, because the fixture registers the module doubles this pipeline needs. See its header.
import {
  dimensionNamed,
  jobOf,
  lintOf,
  releaseScratchRoots,
  runJobWith,
  STACK_ID,
} from "../fixtures/ingest-job-run.js";
import { createKgPostgresHarness } from "../fixtures/kg-postgres.js";
import { compileWith } from "../fixtures/kg-compile-document.js";

import type { Dimension, DimensionInput } from "../../packages/wiki/src/dimensions/types.js";
import type {
  PreparedWrite,
} from "../../packages/wiki/src/dimensions/types.js";
import type { LintRun } from "../../packages/wiki/src/services/ingest/jobs/types.js";
import type { DatabaseHandle } from "@repo/foundation";

const { createWikiStoreDimension } = await import(
  "../../packages/wiki/src/dimensions/wiki/store-dimension.js"
);
const { createKgDimension, kgDispatchedRuleEntries } = await import(
  "../../packages/wiki/src/dimensions/kg/index.js"
);
const { DISPATCHED_RULE_ENTRY_COUNT } = await import("../../packages/wiki/src/linter/index.js");

/**
 * This process's own database, provisioned by the shared fixture.
 *
 * Guaranteed at module scope because `skipIf` reads it while the suite is being COLLECTED, and it
 * refuses to skip silently when nothing answers: a green case below therefore means the kg lint
 * really read a graph.
 */
const harness = await createKgPostgresHarness("lint-run-kg-row");

afterAll(async () => {
  await harness.cleanup();
});

/** Prose that clears the ingest floor and carries nothing the linter would report. */
const CLEAN = "# Note\n\nProse long enough to clear the ingest floor, with no citation in it.\n";

/**
 * The one chunk the host chunker produces for {@link CLEAN}, in the REAL `ChunkResult` shape
 * the kg dimension's `prepare` hands to `commit`.
 *
 * `commit` persists `handle.chunks` into `public.document_chunks`, so a hand-built fixture has to
 * carry the fields that writer binds, not a legacy `{ text, embedding, index }` shape: the SQL
 * template would render empty bindings and Postgres would reject the statement. The chunker lives
 * in the KG package, which the dimension-boundary gate forbids this root-side file from importing,
 * so the host chunker's output for `CLEAN` is stated here: `splitText` yields this single chunk
 * (its trailing newline dropped), `contentHash` is the UTF-8 SHA-256 hex of that text (computed,
 * not transcribed), `tokenCount` is the 18 `countTokens` returns for it, and `chunkerStrategy` is
 * the host chunker's own `"sentence"`.
 */
const CLEAN_CHUNK = CLEAN.trimEnd();
const CLEAN_CHUNK_TOKENS = 18;

/**
 * One host-shaped chunk for the document this suite builds.
 *
 * @returns A chunk whose every `document_chunks` column carries a real value.
 */
function hostChunk() {
  return {
    // A label, not the authoritative id: Postgres owns that and `commit` adopts it.
    documentId: "prepared-for-the-ledger-suite",
    stackId: STACK_ID,
    chunkIndex: 0,
    content: CLEAN_CHUNK,
    contentHash: createHash("sha256").update(CLEAN_CHUNK, "utf8").digest("hex"),
    tokenCount: CLEAN_CHUNK_TOKENS,
    embedding: [0.1],
    chunkerStrategy: "sentence",
  };
}

/**
 * The prepared write this suite hands the kg dimension, in the shape its own `prepare` builds.
 *
 * Extraction is the half this suite does not measure -- it costs two providers -- and it is not what
 * the ledger row reads: `commit` writes the graph, then lints what it wrote. One chunk keeps the run
 * off the "nothing to do" shortcut, which is the branch that reports no lint at all.
 *
 * @param input - The document being ingested.
 * @returns The prepared write, `unchanged: false` so the commit path runs.
 */
function preparedGraphWrite(input: DimensionInput): PreparedWrite {
  return {
    unchanged: false,
    handle: {
      // A label, not the authoritative id: Postgres owns that and `commit` adopts it.
      documentId: "prepared-for-the-ledger-suite",
      registration: { source: input.source, body: input.body, title: input.title },
      chunks: [hostChunk()],
      entities: [],
      relationships: [],
      rejected: [],
      failedChunks: 0,
      mangledChunks: 0,
      schemaViolations: 0,
      reusedChunks: 0,
      extractedChunks: 1,
      extractedHashes: [],
    },
  };
}

/** The dimensions one job resolves: the SHIPPED wiki dimension, and the fixture's kg double. */
function dimensions(): (root: string) => Promise<readonly Dimension[]> {
  return async (root) => {
    // The fixture's own source is prose too, but this suite states the document it measures.
    await writeFile(path.join(root, "note.md"), CLEAN, "utf8");
    const wiki = createWikiStoreDimension({
      stackId: STACK_ID,
      // The fixture's stub handle: a transaction whose statements answer no rows. The row-level
      // rules of this dimension live in `test/dimensions/wiki-store-dimension.test.ts`.
      db: {
        transaction: async (body: (tx: { execute: () => Promise<unknown[]> }) => Promise<unknown>) =>
          body({ execute: async () => [] }),
      } as unknown as DatabaseHandle,
      root,
      // No budget override: this lint is meant to finish, and the failure legs have their own suite.
      env: {},
    });
    return [wiki, dimensionNamed("kg")];
  };
}

/** One row's site: the three members the SITE states about its own run. */
function siteOf(run: { dimension: string; scope: string; rulesRun: number }) {
  return { dimension: run.dimension, scope: run.scope, rulesRun: run.rulesRun };
}

/**
 * Every fact a row owes about itself, whatever lint wrote it.
 *
 * @param run - One ledger row.
 * @param findings - What this row's run produced, as the row must report it.
 */
function expectMeasuredRun(run: LintRun, findings: number): void {
  // `completed` with no reason: a finished run has nothing to explain, and the KEY must be absent
  // rather than present-and-undefined.
  expect({ outcome: run.outcome, reason: "reason" in run }).toEqual({ outcome: "completed", reason: false });
  expect(run.findings).toBe(findings);
  // A REAL clock pair: two instants in order, and a duration that is their difference rather than a
  // constant a caller could have written without measuring anything.
  const started = Date.parse(run.startedAt);
  const ended = Date.parse(run.endedAt);
  expect(Number.isFinite(started), JSON.stringify(run)).toBe(true);
  expect(Number.isFinite(ended), JSON.stringify(run)).toBe(true);
  expect(ended, JSON.stringify(run)).toBeGreaterThanOrEqual(started);
  expect(run.durationMs, JSON.stringify(run)).toBe(ended - started);
  expect(run.durationMs, JSON.stringify(run)).toBeGreaterThanOrEqual(0);
}

beforeEach(() => {
  // A CONFIGURED database is what makes the Stack authority answer `stack` rather than the file
  // mode; the handle itself is the fixture's double, so nothing connects.
  vi.stubEnv("AKS_DATABASE_URL", "postgres://fake.invalid:5432/fake");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await releaseScratchRoots();
});

describe("an ingest's own record carries the rows its sites wrote (S3, S5)", () => {
  it("carries one row per lint that ran, each with its own count, clock pair and outcome", async () => {
    const job = jobOf(await runJobWith(dimensions()));
    const runs = lintOf(job).lintRuns ?? [];

    // ONE ROW PER LINT THAT RAN ON THIS ROUTE, in run order: the document-scoped classifier inside the
    // write transaction, then the wiki corpus lint after the commit. The kg dimension here is a double
    // and writes no row -- the reason is in the file header, and its own site is the case below.
    // Every `rulesRun` is READ from the definition that owns it: `1` is the classifier's single pass
    // (`service.ts` / `store-dimension.ts`) and `DISPATCHED_RULE_ENTRY_COUNT` is the sum of the three
    // rule registries the corpus linter dispatches.
    expect(runs.map(siteOf)).toEqual([
      { dimension: "wiki", scope: "threat-classifier", rulesRun: 1 },
      { dimension: "wiki", scope: "corpus", rulesRun: DISPATCHED_RULE_ENTRY_COUNT },
    ]);
    // This run's document was clean and its corpus was empty, so both rows are measurements of zero.
    expectMeasuredRun(runs[0] as LintRun, 0);
    expectMeasuredRun(runs[1] as LintRun, 0);
  }, 60_000);
});

describe("the kg Stack lint records itself where its read is real (S3, S4)", () => {
  it.skipIf(!harness.reachable)(
    "writes its own corpus row on the compile's transaction, beside the report it counts",
    async () => {
    const shipped = createKgDimension({
      stackId: harness.stackId,
      stackName: "Ledger Stack",
      // The compile opens its OWN connection, so the dimension needs the real one: joining a
      // caller's transaction is what made this case URL-free before S3.b.
      databaseUrl: harness.url,
      // Injected resolvers, as the kg suites supply them: this run reads no stored declaration and
      // remembers no chunk hashes, because extraction is not what this case measures.
      loadOntology: async () => undefined,
      readExtractedChunkHashes: async () => new Set<string>(),
      describeEmbeddingBackend: () => undefined,
      describeChatBackend: () => undefined,
    });
    const prepared = preparedGraphWrite({
      source: "src://ledger-kg-row",
      title: "Ledger KG Row",
      document: CLEAN,
      body: CLEAN,
    });

    // The phase's OWN shape since S3.b: the graph write, the read that judges it and the corpus row
    // that records the judgement share ONE transaction -- the compile's, which takes no scope from
    // any caller. `commit` now writes no row and reports no lint at all, so a case that reads a
    // `lintRun` must drive the phase that produces one.
    const compiled = await compileWith(shipped, prepared);

    const run = compiled.lintRun;
    expect(run, JSON.stringify(compiled)).toBeDefined();
    // The site states its own name, its own scope, and the count of detectors the lint DISPATCHED --
    // read from the same definition `@repo/kg` derives from the array it walks, never a literal here.
    expect(siteOf(run as LintRun)).toEqual({
      dimension: "kg",
      scope: "corpus",
      rulesRun: kgDispatchedRuleEntries(),
    });
    // The row counts what ITS OWN read returned, and the report beside it carries the same findings:
    // a row that disagreed with the report would be a second, wrong answer to one question.
    expectMeasuredRun(run as LintRun, compiled.findings?.length ?? 0);
  }, 60_000);
});
