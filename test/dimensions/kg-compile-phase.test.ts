/**
 * @file test/dimensions/kg-compile-phase.test.ts
 * @description `odd/tasks/kg-compile-phase.md` S3.b, S5 class 3, S6 and S4: the KG's graph write is
 * its own COMPILE phase, in its own transaction, and its refusal is the compile's -- never the
 * stored source's.
 *
 * ## What these cases are the first proof of
 *
 * Three facts that were unrepresentable until the write moved:
 *
 *   1. the ingest lands and the graph write is a LATER transaction, so the two can disagree;
 *   2. a refused compile leaves the source STORED and no graph row at all -- impossible while both
 *      writes shared one transaction, where the refusal rolled the source back with it;
 *   3. the compile's stage sequence reaches `classification`, which the published `KgCompileStage`
 *      union has admitted since it existed and which no site on this path ever wrote.
 *
 * ## Why the harness is the holds' harness
 *
 * Only `prepare` is replaced, because that is where the provider spend lives. The shipped `compile`
 * runs the real graph write and the real whole-Stack lint, so the finding is the one
 * `kg.relationship-required-missing` derives from stored rows rather than a fixture of its shape.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { withStack } from "../fixtures/stack-harness.js";
import type { KgPostgresHarness } from "../fixtures/kg-postgres.js";
import { ingestDimensions } from "../../packages/wiki/src/dimensions/coordinator.js";
import type { DimensionCompileObserver } from "../../packages/wiki/src/dimensions/compile-observation.js";
import { createWikiStoreDimension } from "../../packages/wiki/src/dimensions/wiki/database.js";
import type { DimensionName } from "../../packages/wiki/src/dimensions/types.js";
import { COMPILE_INPUT, graphDimensionFor } from "../fixtures/kg-compile-document.js";

/** The rule an unmet declaration reaches, by the id production declares. */
const RULE = "kg.relationship-required-missing";

/** A declaration the fixture graph SATISFIES: a use case with nothing required of it. */
const SATISFIED = {
  entityTypes: ["USE_CASE"],
  relationshipTypes: ["REQUIRES"],
};

/** The same declaration with a requirement the fixture graph does not meet. */
const VIOLATED = {
  entityTypes: ["USE_CASE"],
  relationshipTypes: ["REQUIRES"],
  requirements: [{ entityType: "USE_CASE", relationshipType: "REQUIRES", minCount: 1 }],
};

/** Store a declaration on the Stack, the way the index writes that column. */
async function declare(harness: KgPostgresHarness, ontology: object): Promise<void> {
  await harness.db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.stack_id', ${harness.stackId}, true)`);
    await tx.execute(
      sql`update stacks set ontology = ${JSON.stringify(ontology)}::jsonb
          where id = ${harness.stackId}`,
    );
  });
}

/** How many rows one table holds for this Stack, read after the run. */
async function countOf(
  harness: KgPostgresHarness,
  table: "ontology_entities" | "stack_documents" | "wiki.source_documents",
): Promise<number> {
  const rows = await harness.db.execute<{ n: number }>(
    sql`select count(*)::int as n from ${sql.raw(table)} where stack_id = ${harness.stackId}`,
  );
  return (rows[0] as { n?: number } | undefined)?.n ?? -1;
}

/** What one compile's observer recorded, in order. */
interface Recorded {
  readonly stages: ReadonlyArray<{ dimension: DimensionName; stage: string | undefined }>;
  readonly settles: ReadonlyArray<{ dimension: DimensionName; status: string }>;
}

/**
 * An observer that records what the per-dimension compile reporter published.
 *
 * @param recorded - The recorder, filled as the run reports.
 * @returns The observer bundle member the run takes.
 */
function observerInto(recorded: {
  stages: Array<{ dimension: DimensionName; stage: string | undefined }>;
  settles: Array<{ dimension: DimensionName; status: string }>;
}): DimensionCompileObserver {
  return {
    started: (dimension, stage) => recorded.stages.push({ dimension, stage }),
    stage: (dimension, stage) => recorded.stages.push({ dimension, stage }),
    settled: (dimension, status) => recorded.settles.push({ dimension, status }),
  };
}

/**
 * How many OTHER backends have a transaction open on this database right now.
 *
 * The technique the KG's own assessment suite uses, applied where this adapter's connection can be
 * seen: that suite counts the transactions its injected runner has open at the instant the billed
 * call leaves, and this adapter owns its connection outright, so the same question is asked of the
 * server -- `xact_start is not null` on a backend that is not this one is exactly "a transaction is
 * open somewhere else".
 *
 * @param harness - The provisioned Stack's database handle.
 * @returns The count, or `-1` when the read answered nothing.
 */
async function openTransactionsOn(harness: KgPostgresHarness): Promise<number> {
  const rows = await harness.db.execute<{ n: number }>(sql`
    select count(*)::int as n
      from pg_stat_activity
     where datname = current_database()
       and pid <> pg_backend_pid()
       and xact_start is not null
  `);
  return (rows[0] as { n?: number } | undefined)?.n ?? -1;
}

/**
 * Run one case against a scratch project root, removed whatever the body does.
 *
 * @param body - The case, given the root the wiki dimension writes under.
 * @returns Whatever the body produced.
 */
async function withRoot<T>(body: (root: string) => Promise<T>): Promise<T> {
  const root = await mkdtemp(path.join(tmpdir(), "kg-compile-phase-"));
  try {
    return await body(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * Drive one ingest of the fixture document through both dimensions.
 *
 * @param harness - The provisioned Stack.
 * @param root - Scratch project root the wiki dimension writes under.
 * @param recorded - Recorder the compile observation feeds.
 * @returns The outcome, which never throws: a refused compile is not a failed ingest (S6).
 */
async function run(
  harness: KgPostgresHarness,
  root: string,
  recorded: { stages: Array<{ dimension: DimensionName; stage: string | undefined }>; settles: Array<{ dimension: DimensionName; status: string }> },
  ontology: object,
) {
  await declare(harness, ontology);
  const wiki = createWikiStoreDimension({ db: harness.db, stackId: harness.stackId, root });
  return await ingestDimensions(
    harness.db,
    harness.stackId,
    COMPILE_INPUT,
    [wiki, graphDimensionFor(harness, "kg-compile-phase", () => async () => undefined)],
    { dimensionCompile: observerInto(recorded) },
  );
}

describe("S3.b — the graph write is the compile's, in its own transaction", () => {
  it("stores the source and reports a compile that produced the graph", async () => {
    await withStack("kg-compile-phase-stores", async (harness) => {
      await withRoot(async (root) => {
        const recorded: Recorded = { stages: [], settles: [] };
        const outcome = await run(harness, root, recorded as never, SATISFIED);
        // THE PHASE RAN AT ALL: before it existed there was no such report, because the ingest's
        // own commit was the graph write.
        expect(outcome.dimensionCompiles).toHaveLength(1);
        expect(outcome.dimensionCompiles?.[0]).toMatchObject({ name: "kg", state: "succeeded" });
        // Both facts, side by side: the ingest registered its document and the compile wrote the graph.
        expect(await countOf(harness, "stack_documents")).toBe(1);
        expect(await countOf(harness, "ontology_entities")).toBe(1);
        expect(recorded.settles).toEqual([{ dimension: "kg", status: "succeeded" }]);
      });
    });
  });
});

describe("S8.a option (ii) — a refused compile keeps the source and drops the graph", () => {
  it("leaves the source stored, the graph rolled back and the ingest committed", async () => {
    await withStack("kg-compile-phase-refuses", async (harness) => {
      await withRoot(async (root) => {
        const recorded: Recorded = { stages: [], settles: [] };
        const outcome = await run(harness, root, recorded as never, VIOLATED);
        // THE INGEST IS NOT REFUSED: the run returned instead of throwing `IngestBlockedByThreat`.
        const kg = outcome.dimensionRuns.find((entry) => entry.name === "kg");
        expect(kg?.state).toBe("committed");
        // THE COMPILE IS: one entry, failed, naming the rule the declaration's violation reaches.
        expect(outcome.dimensionCompiles).toEqual([{ name: "kg", state: "failed", error: expect.stringContaining(RULE) }]);
        // THE SURVIVAL ASSERTION -- what makes the pair honest rather than a relabelling: the INGEST's
        // row (the wiki's source document) is still here, and not one row of the GRAPH's is.
        //
        // `stack_documents` is the graph's registration row, written by `registerDocumentRow` inside
        // the compile transaction, so it leaves with the graph. Asserting that it survived would assert
        // the very coupling this feature removes; the stored SOURCE is `wiki.source_documents`.
        expect(await countOf(harness, "wiki.source_documents")).toBe(1);
        expect(await countOf(harness, "stack_documents")).toBe(0);
        expect(await countOf(harness, "ontology_entities")).toBe(0);
        // And the record says so through the reporter the job record reads.
        expect(recorded.settles).toEqual([{ dimension: "kg", status: "failed" }]);
      });
    });
  });
});

describe("S4 — the compile's stage vocabulary", () => {
  it("visits extraction, ontology and classification, in that order", async () => {
    await withStack("kg-compile-phase-stages", async (harness) => {
      await withRoot(async (root) => {
        const recorded: Recorded = { stages: [], settles: [] };
        await run(harness, root, recorded as never, SATISFIED);
        // `classification` is the member the union admitted and nobody wrote: this phase is its
        // first writer, which is a first USE and not a widened union.
        expect(recorded.stages).toEqual([
          { dimension: "kg", stage: "extraction" },
          { dimension: "kg", stage: "ontology" },
          { dimension: "kg", stage: "classification" },
        ]);
      });
    });
  });
});

describe("S7 — the billed assessment runs outside the compile's transaction", () => {
  it("sees no open transaction and the graph already committed when it runs", async () => {
    await withStack("kg-compile-phase-assessment", async (harness) => {
      await withRoot(async (root) => {
        // Sampled INSIDE the assessment, at the instant the billed call would leave.
        let scope: unknown = "the-assessment-never-ran";
        let rowsVisible = -1;
        let openTransactions = -1;
        const wiki = createWikiStoreDimension({ db: harness.db, stackId: harness.stackId, root });
        const kg = graphDimensionFor(harness, "kg-compile-phase", () => async (handed?: unknown) => {
          scope = handed;
          // Read over the FIXTURE's connection, not the compile's: uncommitted rows are invisible to
          // it, so a non-zero count is the proof that the compile had already committed.
          rowsVisible = await countOf(harness, "ontology_entities");
          openTransactions = await openTransactionsOn(harness);
          // NOT MEASURED: this case reads the caller's scope and the committed rows, never the
          // report, and `undefined` is the port's own answer for "nothing was measured".
          return undefined;
        });
        await declare(harness, SATISFIED);
        await ingestDimensions(harness.db, harness.stackId, COMPILE_INPUT, [wiki, kg], {});

        // THE PORT'S OWN GUARANTEE: the coordinator hands the assessment no transaction at all.
        expect(scope).toEqual({ tx: undefined });
        // AND THE SERVER'S: while it ran, no other backend held a transaction open.
        expect(openTransactions).toBe(0);
        // The graph was already committed and readable from ANOTHER connection. A refactor that moved
        // the assessment inside the transaction would fail all three: uncommitted rows are invisible.
        expect(rowsVisible).toBe(1);
      });
    });
  });
});
