/**
 * @file packages/api/src/host/compile-kg-e2e.test.ts
 * @description S4 (REAL path, not vendored): two documents ingested through
 * `POST /api/ingest` whose extracted claims form a real contradiction, compiled through
 * `POST /stacks/:stackId/compile-kg` — both `compiled`, `totals.findingsCreated` at least one
 * PERSISTED finding from the real contradiction engine — and then one document through
 * `POST /stacks/:stackId/documents/:doc_id/compile` answering 200 with the default `changed`
 * mode's zero-extraction unchanged body (the compile-kg run warmed its L1 ledger and L2 cache).
 *
 * ## Why the finding is real and not a counter stub
 *
 * The compile resolves the production contradiction runtime from the environment; the suite opens
 * only the transport (`enableEngineTransport`), so the real adapter, the real candidate extraction
 * over the written graph and the real persistence run. The vendor answers `direct_contradiction`
 * at the moderate band, which persists a MEDIUM finding and leaves the compile a 200.
 *
 * ## Why the two documents are ingested under their own answer queues
 *
 * A compiling ingest of one document makes more than one chat call, so each ingest arms only its
 * own claim: the collision pair exists in the graph before `compile-kg` runs, and the compile's own
 * two extraction calls are queued in document order.
 */
import "../../../../test/dimensions/kg-runtime-provider-env.js";

// BEFORE the suite's other imports: it installs the environment they parse once, at load.
import {
  LEDGER_API_KEY,
  armExtraction,
  bootLedgerWorld,
  cleanupLedgerWorlds,
  createLedgerWire,
  declareWorldOntology,
  liveDocumentIds,
} from "./chunk-ledger-fixtures.js";
import { afterEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import {
  disableEngine,
  enableEngineTransport,
} from "../../../llmwiki-kg/ts/src/core/contradiction/contradiction-transport-fixtures.js";
import { classified } from "../../../llmwiki-kg/ts/src/core/contradiction/contradiction-test-fixtures.js";
import { withDatabase } from "./retraction-harness.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";

// One Stack per case, installed in `process.env` and restored afterwards.
useStackEnv("compile-kg-e2e");

/** This suite's listener, through the doors' shared request shapes. */
const wire = createLedgerWire();

afterEach(async () => {
  disableEngine();
  await cleanupLedgerWorlds();
});

/** First document's claim: the manual cites a retention policy. */
const RETENTION_ANSWER = {
  triplets: [
    {
      subject: { type: "servicio", name: "manual" },
      relation: { type: "cita" },
      object: { type: "norma", name: "política de retención" },
    },
  ],
  entities: [],
};

/** Second document's claim: the same subject and predicate name a DIFFERENT object. */
const DELETION_ANSWER = {
  triplets: [
    {
      subject: { type: "servicio", name: "manual" },
      relation: { type: "cita" },
      object: { type: "aviso", name: "política de borrado" },
    },
  ],
  entities: [],
};

/** The two files the world holds, in the order the case ingests them. */
const FILES = {
  "a.md": "El manual cita la política de retención.",
  "b.md": "El manual cita la política de borrado.",
};

/** The moderate band: the engine persists a MEDIUM finding and the compile answers 200. */
function moderateSystemOne(): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(classified("direct_contradiction", 0.9, "moderate")), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

/** One answer repeated, so a phase that makes several chat calls never runs out. */
function queue(answer: unknown, times: number): unknown[] {
  return Array.from({ length: times }, () => answer);
}

/** How many contradiction findings rows the Stack holds, read straight from the store. */
async function storedFindingCount(stackId: string): Promise<number> {
  return await withDatabase(async (db) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
      const rows = await tx.execute<{ n: number }>(sql`
        select count(*)::int as n from kg_contradiction_findings where stack_id = ${stackId}
      `);
      return rows[0]?.n ?? 0;
    }),
  );
}

/** The `documents` entries and `totals` of one compile-kg answer. */
function compiledBody(answer: { readonly body: Record<string, unknown> }): {
  documents: readonly Record<string, unknown>[];
  totals: Record<string, unknown>;
} {
  return {
    documents: answer.body["documents"] as readonly Record<string, unknown>[],
    totals: answer.body["totals"] as Record<string, unknown>,
  };
}

describe("compile-kg over two really ingested contradicting documents", () => {
  it("compiles both, persists a real finding, and the single compile answers 200", async () => {
    const world = await bootLedgerWorld("compile-kg-e2e-", FILES, RETENTION_ANSWER, 0);
    const [first = "", second = ""] = Object.values(world.paths);
    await armExtraction(queue(RETENTION_ANSWER, 8));
    expect((await wire.postIngest(world, { source: first })).status).toBe(200);
    await armExtraction(queue(DELETION_ANSWER, 8));
    expect((await wire.postIngest(world, { source: second })).status).toBe(200);
    await declareWorldOntology(world.stackId, "cita");
    await armExtraction([RETENTION_ANSWER, DELETION_ANSWER]);
    enableEngineTransport(moderateSystemOne);

    const answer = await wire.compileKg(world, LEDGER_API_KEY);

    expect(answer.status).toBe(200);
    const { documents, totals } = compiledBody(answer);
    expect(documents.map((entry) => entry["status"])).toEqual(["compiled", "compiled"]);
    expect(totals["findingsCreated"]).toBeGreaterThanOrEqual(1);
    // The counter is not the evidence: a row for this candidate pair really sits in the store.
    // The store keeps one row per candidate while each document's compile counts it when it
    // refreshes it, so the row count is a lower bound on `findingsCreated`, never a copy of it.
    expect(await storedFindingCount(world.stackId)).toBeGreaterThanOrEqual(1);
    disableEngine();
    const documentId = (await liveDocumentIds(world.stackId))[0] ?? "";
    const single = await wire.compileDocument(world, documentId, LEDGER_API_KEY);
    expect(single.status).toBe(200);
    expect(single.body).toMatchObject({
      extracted_chunks: 0,
      entities_extracted: 0,
      relationships_extracted: 0,
      relationships_written: 0,
      extraction_pending: false,
    });
    expect(single.body["reused_chunks"]).toBe(single.body["chunks_read"]);
    expect(single.body["chunks_read"]).toBeGreaterThanOrEqual(1);
  }, 300_000);
});
