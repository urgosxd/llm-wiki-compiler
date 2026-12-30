/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-chunk-cache-assessment.test.ts
 * @description S5 semantic-assessment decision for incremental compiles: a document with zero
 * fresh extraction in `mode:"changed"` skips semantic assessment entirely (no billed request, no
 * stale-finding retirement; stored findings persist), while a run with a fresh chunk assesses as
 * before. Covers an unchanged document replay and an L1 miss whose chunks are all warm in L2.
 */
import "../../core/extraction-provider-env.js";

import { sql } from "drizzle-orm";
import type { Express } from "express";
import request from "supertest";
import { expect, it } from "vitest";

import {
  citaPairNoNodeCandidates,
  classified,
  FIXTURE_BODY,
} from "../../core/contradiction/contradiction-test-fixtures.js";
import { enableEngineTransport } from "../../core/contradiction/contradiction-transport-fixtures.js";
import { deleteLedgerOn, ledgerRowsOn } from "../../core/chunk-extraction-cache-test-fixtures.js";
import { setToolResponse, toolCalls } from "../../core/extraction-harness.js";
import {
  COMPILE_RESPONSE_KEYS,
  compileUrl,
  createStack,
  database,
  skipReason,
  useDomainPrefix,
} from "../ingest-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  compileKgUrl,
  declareStackOntology,
  ingestStored,
  resetStub,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";
import type { CompileKgBody } from "./compile-kg-fixtures.js";

useDomainPrefix("compile-chunk-cache-assessment");

/** The `it` every case here uses, skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

/** The fixture app, adopted from the shared compile-kg lifecycle. */
let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

/** A moderate contradiction judgement, so the run answers 200 and persists one finding. */
function moderateContradiction(): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(classified("direct_contradiction", 0.9, "moderate")), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

/** How many contradiction finding rows one Stack stores under its tenant binding. */
async function findingCount(stackId: string): Promise<number> {
  return await withFixtureTenant(database(), { stackId }, async (tx) => {
    const rows = await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from kg_contradiction_findings where stack_id = ${stackId}
    `);
    return rows[0]?.n ?? 0;
  });
}

/** One Stack holding the contradiction fixture body, with the engine transport enabled. */
async function assessedWorld(): Promise<{
  readonly stackId: string;
  readonly documentId: string;
  readonly urls: readonly string[];
}> {
  const stackId = await createStack();
  await declareStackOntology(stackId);
  const documentId = await ingestStored(app, stackId, FIXTURE_BODY, "assessed.txt");
  resetStub();
  const urls = enableEngineTransport(moderateContradiction);
  setToolResponse([citaPairNoNodeCandidates()]);
  return { stackId, documentId, urls };
}

test("zero fresh extraction skips assessment and keeps existing findings on both routes", async () => {
  const world = await assessedWorld();
  const first = await request(app).post(`${compileKgUrl(world.stackId)}?mode=changed`).expect(200);
  expect((first.body as CompileKgBody).documents[0]?.status).toBe("compiled");
  expect((first.body as CompileKgBody).documents[0]?.findingsCreated).toBe(1);
  expect(toolCalls()).toBe(1);
  expect(world.urls.length).toBe(1);
  expect(await findingCount(world.stackId)).toBe(1);
  expect(await withFixtureTenant(database(), { stackId: world.stackId }, (tx) =>
    ledgerRowsOn(tx, world.stackId),
  )).toHaveLength(1);

  const second = await request(app).post(`${compileKgUrl(world.stackId)}?mode=changed`).expect(200);

  expect((second.body as CompileKgBody).documents[0]?.status).toBe("skipped");
  expect((second.body as CompileKgBody).documents[0]?.reason).toBe("unchanged");
  expect(toolCalls()).toBe(1);
  expect(world.urls.length).toBe(1);
  expect(await findingCount(world.stackId)).toBe(1);

  await withFixtureTenant(database(), { stackId: world.stackId }, (tx) =>
    deleteLedgerOn(tx, world.stackId, world.documentId),
  );
  const third = await request(app)
    .post(compileUrl(world.stackId, world.documentId, "?mode=changed"))
    .expect(200);

  expect(Object.keys(third.body as Record<string, unknown>)).toEqual([...COMPILE_RESPONSE_KEYS]);
  expect((third.body as Record<string, unknown>)["contradiction_assessment"]).toBe("not-assessed");
  expect((third.body as Record<string, unknown>)["contradiction_findings"]).toBe(0);
  expect((third.body as Record<string, unknown>)["contradiction_reason"]).toBeNull();
  expect((third.body as Record<string, unknown>)["contradiction_detail"]).toBeNull();
  expect(toolCalls()).toBe(1);
  expect(world.urls.length).toBe(1);
  expect(await findingCount(world.stackId)).toBe(1);
});
