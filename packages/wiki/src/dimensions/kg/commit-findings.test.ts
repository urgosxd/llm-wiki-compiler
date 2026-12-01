/**
 * @file src/dimensions/kg/commit-findings.test.ts
 * @description T3 of `odd/tasks/cross-dimension-lint-order.md` (S1.1, S2): the graph dimension's
 * `commit` reports the findings its OWN lint read over the rows its compile just wrote, and it
 * repays that by naming no verdict.
 *
 * ## Why the handle is built by hand
 *
 * `prepare` is where the provider spend lives, and it writes nothing; `commit` is the half under
 * test. Feeding `commit` a handle directly keeps this suite free of a provider while still running
 * the REAL graph write and the REAL finding read against a real database — which is the only way to
 * show the point of the change: the read happens on the CALLER's transaction, so it sees the rows
 * the compile wrote in it, uncommitted.
 *
 * ## Why there is no `HIGH` case here
 *
 * `kg.relationship-cycle` in `packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts` DOES declare
 * `HIGH` today via `lintKgStack`; a finding reaches `HIGH` only when a rule writes `threat`, never
 * by `severity` inference. So this suite invents no rule (S4) and pins only what the dimension
 * REPORTS: the fold, refusal and rollback are measured in `dimensions/cross-dimension-lint-order.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { withStack } from "../../../../../test/fixtures/stack-harness.js";
import type { KgPostgresHarness } from "../../../../../test/fixtures/kg-postgres.js";
import { createKgDimension } from "./index.js";
import type { PreparedWrite } from "../types.js";

/** One chunk, shaped as `chunkAndEmbed` returns it. It is never written by this path. */
const CHUNK = {
  documentId: "label",
  stackId: "ignored-by-commit",
  chunkIndex: 0,
  content: "Ada Lovelace wrote the first program.",
  contentHash: "a".repeat(64),
  tokenCount: 8,
  embedding: [0.1, 0.2],
  chunkerStrategy: "sentence",
};

/** One entity with no relationship, which is what the orphan rule reports. */
const ORPHAN_ENTITY = {
  name: "Ada Lovelace",
  type: "Person",
  description: "Mathematician",
  confidence: 0.9,
  sourceChunkIndices: [0],
};

/**
 * A prepared write for the graph dimension.
 *
 * @param entities - Extracted entities the commit consolidates.
 * @param chunks - Chunks the handle carries; an empty list is the empty-write branch.
 * @returns The handle `commit` receives.
 */
function prepared(entities: readonly unknown[], chunks: readonly unknown[]): PreparedWrite {
  return {
    unchanged: false,
    handle: {
      documentId: "label",
      registration: { source: "https://example.test/kg-findings", body: "Ada body", title: "Ada" },
      chunks,
      entities,
      relationships: [],
      rejected: [],
      failedChunks: 0,
      mangledChunks: 0,
      schemaViolations: 0,
      reusedChunks: 0,
      extractedChunks: 0,
      extractedHashes: [],
    },
  };
}

/**
 * Run one COMPILE, and answer what its own lint reported over the rows it wrote.
 *
 * RE-BASED by `odd/tasks/kg-compile-phase.md` S3.b: the graph write and its lint left the ingest's
 * transaction and now live in the compile phase, which opens a transaction of its own. The property
 * both eras share is the one worth pinning -- the read happens on the SAME transaction as the write,
 * so it can see rows a second connection could not -- and an `kg.orphan-entity` finding is the proof:
 * it can only be derived by reading the row that transaction had just written.
 *
 * @param harness - The provisioned Stack.
 * @returns The compile's findings, and the entity count read afterwards from a SECOND connection.
 */
async function compileWithFindings(harness: KgPostgresHarness): Promise<{
  findings: readonly { rule: string; threat?: string }[] | undefined;
  entitiesStored: number;
}> {
  const dimension = createKgDimension({
    stackId: harness.stackId,
    stackName: "kg-commit-findings",
    databaseUrl: harness.url,
  });
  const write = await dimension.compile!(prepared([ORPHAN_ENTITY], [CHUNK]), {
    stage: () => undefined,
    now: () => new Date().toISOString(),
  });
  const rows = await harness.db.execute<{ n: number }>(sql`
    select count(*)::int as n from ontology_entities where stack_id = ${harness.stackId}
  `);
  const findings = write.findings as readonly { rule: string; threat?: string }[] | undefined;
  return { findings, entitiesStored: rows[0]?.n ?? 0 };
}

describe("the graph dimension reports what its own lint read on the compile's transaction", () => {
  it("reports the findings over the rows its compile just wrote", async () => {
    await withStack("kg-commit-findings", async (harness) => {
      const observed = await compileWithFindings(harness);
      // The row landed, read afterwards from a second connection...
      expect(observed.entitiesStored).toBe(1);
      // ...and the finding is the one only a same-transaction read could derive: an orphan is a row
      // with no edge, and a second snapshot would have seen no row at all.
      expect(observed.findings?.map((finding) => finding.rule)).toContain("kg.orphan-entity");
      // An orphan finding declares `LOW` (`rule-catalog.ts`): a gap in the graph, never the
      // blocking class, which no deterministic rule except `kg.relationship-required-missing`ever
      // reaches. So the dimension reports findings a reader can weigh, not a flat tierless list.
      expect(observed.findings?.every((finding) => finding.threat === "LOW")).toBe(true);
    });
  });

  it("reports no findings from the ingest's half, because its lint is the compile's", async () => {
    await withStack("kg-commit-findings-noscope", async (harness) => {
      const dimension = createKgDimension({
        stackId: harness.stackId,
        stackName: "kg-commit-findings-noscope",
        databaseUrl: harness.url,
      });
      const write = await dimension.commit(prepared([ORPHAN_ENTITY], [CHUNK]));
      // The commit writes nothing and lints nothing (S3.b): a report here would be a lint over a
      // graph that does not exist yet, and folding it into the ingest's verdict is the coupling the
      // compile phase removed.
      expect(write.findings).toBeUndefined();
    });
  });
});

describe("the graph dimension reports no findings for a run that wrote nothing", () => {
  it("reports none on a detect-only commit", async () => {
    const dimension = createKgDimension({
      stackId: "33333333-3333-4333-8333-333333333333",
      stackName: "dry-run",
      dryRun: true,
    });
    const write = await dimension.commit(prepared([ORPHAN_ENTITY], [CHUNK]), { tx: undefined });
    expect(write.findings).toBeUndefined();
  });

  it("reports none when the compile produced no chunks", async () => {
    const dimension = createKgDimension({
      stackId: "33333333-3333-4333-8333-333333333334",
      stackName: "empty",
    });
    const write = await dimension.commit(prepared([ORPHAN_ENTITY], []), { tx: undefined });
    expect(write.findings).toBeUndefined();
  });
});
