/**
 * @file packages/api/src/host/ingest-ontology-contract.test.ts
 * @description `ontology_contract` on `POST /api/ingest`, proved where the contract is CONSUMED:
 * the graph rows the request leaves behind, on BOTH the async and the sync path (S1-S4).
 *
 * ## Why the rows are the assertion
 *
 * A contract that travels as a name and changes nothing is the defect this feature removes. The
 * 202 and the snapshot are asserted too — the visible truth S3 requires — but the difference
 * between `strict`, `open` and today's behaviour lives in `ontology_entities` and
 * `ontology_relationships`: `strict` removes the rows the default ontology refuses, `open`
 * admits an out-of-catalog entity type with the wording the model proposed, and an absent
 * parameter stores exactly the rows today stores.
 *
 * ## Why the numbers are literals
 *
 * The triplets below are the model answer the stubbed provider returns, and the counts are the
 * classifier's arithmetic over them (the same arithmetic `kg-ontology-contract-parity.test.ts`
 * pins for the KG route): one admitted triplet, one unknown verb and one unknown entity type.
 * Deriving them from a run would make the assertion agree with whatever the code did.
 *
 * ## Why the async and the sync path are both driven
 *
 * They reach the dimensions through different callers — `runIngestJob` reads the job record,
 * `runSyncIngest` passes the contract straight in — so a hop that dropped it on one of them
 * would be invisible from the other.
 */
// FIRST: the vendored provider config parses `process.env` once, at import time.
import "../../../../test/dimensions/kg-runtime-provider-env.js";

import { writeFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isSettled } from "@repo/wiki/job-registry";
import { readIngestJob } from "@repo/wiki/job-store";
import type { IngestJob } from "@repo/wiki/job-types";
import {
  installFetchStub,
  setToolResponse,
  uninstallFetchStub,
} from "../../../llmwiki-kg/ts/src/core/extraction-harness.js";
import {
  conceptResponse,
  stubOwnerClosureProvider,
} from "../../../../test/fixtures/owner-closure-provider.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import {
  cleanupRetractionHosts,
  startRetractionHost,
  withDatabase,
  type HostWorld,
  type WireAnswer,
} from "./retraction-harness.js";
import {
  ONTOLOGY_CONTRACT_BODY as BODY,
  ONTOLOGY_CONTRACT_TRIPLETS as TRIPLETS,
} from "./ontology-contract-fixture.js";

vi.hoisted(() => {
  // The dimension switch defaults to `wiki` alone, so a run that did not name the graph
  // dimension would write no graph rows and there would be nothing to assert. The wiki
  // dimension rides along because it is the one that reports a write path; the graph rows
  // are still the kg dimension's.
  process.env["LLMWIKI_DIMENSIONS"] = "wiki,kg";
  delete process.env["TYPESAFE_API_KEY"];
});

/** The REAL `fetch`, taken before any provider double replaces the global. */
const WIRE_FETCH = globalThis.fetch;

/** The one content type the mutation endpoints accept. */
const JSON_HEADERS = { "content-type": "application/json" } as const;

/** KG's exact 422 body for a value outside the admitted enum. */
const LITERAL_ERROR = {
  detail: [
    {
      type: "literal_error",
      loc: ["query", "ontology_contract"],
      msg: "Input should be 'open', 'strict' or 'persist'",
      input: "bogus",
      ctx: { expected: "'open', 'strict' or 'persist'" },
    },
  ],
};

/** How many rows one table holds per class. */
interface ClassCounts {
  readonly accepted: number;
  readonly rejected: number;
}

/** What one Stack's graph holds, reduced to the facts a contract decides. */
interface GraphView {
  readonly entities: ClassCounts;
  readonly relationships: ClassCounts;
  /** The entity types of the ACCEPTED rows, so `open` is visible as an admitted stranger. */
  readonly types: readonly string[];
}

/** Today's behaviour: absent is persist-equivalent, so the refused rows are KEPT and classed. */
const TODAY: GraphView = {
  entities: { accepted: 5, rejected: 1 },
  relationships: { accepted: 1, rejected: 2 },
  types: ["COMPANY", "PERSON"],
};

/** `strict`: the rows the default ontology refuses never reach the tables. */
const STRICT: GraphView = {
  entities: { accepted: 5, rejected: 0 },
  relationships: { accepted: 1, rejected: 0 },
  types: ["COMPANY", "PERSON"],
};

/** `open`: no imposed ontology, so the out-of-catalog type is admitted as the model named it. */
const OPEN: GraphView = {
  entities: { accepted: 6, rejected: 0 },
  relationships: { accepted: 3, rejected: 0 },
  types: ["ALIEN_CONSTRUCT", "COMPANY", "PERSON"],
};

/** One probe Stack per case, installed in `process.env` and restored afterwards. */
useStackEnv("ingest-ontology-contract");

/** Release the provider double and every host/scratch root a case left behind. */
afterEach(async () => {
  uninstallFetchStub();
  await cleanupRetractionHosts();
});

/** A booted host plus the absolute path of the document it holds. */
type World = HostWorld & { readonly source: string };

/**
 * Boot a host over a scratch project holding one document.
 *
 * @returns The host world plus the absolute path that is both the file and its source identity.
 */
async function worldWithDoc(): Promise<World> {
  const world = await startRetractionHost("ontology-contract-", async (root) => {
    await writeFile(path.join(root, "doc.md"), BODY, "utf-8");
  });
  return { ...world, source: path.join(world.root, "doc.md") };
}

/** Point the extraction double at {@link TRIPLETS}, and the wiki compile at a fixed concept. */
function stubModel(): void {
  installFetchStub();
  setToolResponse([{ triplets: TRIPLETS }]);
  stubOwnerClosureProvider(() => conceptResponse("Doc"));
}

/** The ingest route for one world, with the contract query appended when one is given. */
function ingestRoute(world: HostWorld, query = ""): string {
  return `/api/ingest?stackId=${world.stackId}${query}`;
}

/**
 * POST one JSON body to one route on the listening host.
 *
 * @param world - The host to address.
 * @param route - Path plus query string.
 * @param body - The JSON body to send.
 * @returns The status and the parsed body.
 */
async function send(world: HostWorld, route: string, body: unknown): Promise<WireAnswer> {
  const res = await WIRE_FETCH(`${world.origin}${route}`, {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** Count one table's rows by class. */
function countsOf(rows: readonly { readonly verdict: string }[]): ClassCounts {
  return {
    accepted: rows.filter((row) => row.verdict === "accepted").length,
    rejected: rows.filter((row) => row.verdict === "rejected").length,
  };
}

/** Read one graph table for one Stack, tenant-bound the way every fixture here binds. */
async function rowsOf(
  stackId: string,
  table: "ontology_entities" | "ontology_relationships",
): Promise<readonly { readonly type: string; readonly verdict: string }[]> {
  return withDatabase((db) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
      return tx.execute<{ type: string; verdict: string }>(
        sql`select type, ontology_verdict as verdict from ${sql.raw(table)} where stack_id = ${stackId}`,
      );
    }),
  );
}

/** Both tables' rows for one Stack, reduced to what a contract decides. */
async function graphOf(stackId: string): Promise<GraphView> {
  const entities = await rowsOf(stackId, "ontology_entities");
  const relationships = await rowsOf(stackId, "ontology_relationships");
  const accepted = entities.filter((row) => row.verdict === "accepted");
  return {
    entities: countsOf(entities),
    relationships: countsOf(relationships),
    types: [...new Set(accepted.map((row) => row.type))].sort(),
  };
}

/** Wait, bounded, until the job a `202` named exists AND stops moving, then return its snapshot. */
async function settledJob(stackId: string, jobId: string): Promise<IngestJob | undefined> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const job = await withDatabase((db) => readIngestJob(db, stackId, jobId));
    if (job !== undefined && isSettled(job)) return job;
    if (Date.now() > deadline) return job;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** The row counts a refused request must leave untouched. */
async function storedCounts(stackId: string): Promise<{ documents: number; jobs: number }> {
  return withDatabase((db) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
      const rows = await tx.execute<{ documents: number; jobs: number }>(sql`
        select
          (select count(*)::int from stack_documents where stack_id = ${stackId}) as documents,
          (select count(*)::int from wiki.ingest_job where stack_id = ${stackId}) as jobs`);
      return { documents: rows[0]?.documents ?? 0, jobs: rows[0]?.jobs ?? 0 };
    }),
  );
}

/** One job as `GET /api/ingest/jobs/:jobId` answers it: the snapshot a client actually polls. */
async function wireJob(world: HostWorld, jobId: string): Promise<Record<string, unknown>> {
  const res = await WIRE_FETCH(`${world.origin}/api/ingest/jobs/${jobId}?stackId=${world.stackId}`);
  return (await res.json()) as Record<string, unknown>;
}

/** The jobs listing the host serves for one Stack, as the public read answers it. */
async function listedJobs(world: HostWorld): Promise<readonly unknown[]> {
  const res = await WIRE_FETCH(`${world.origin}/api/ingest/jobs?stackId=${world.stackId}`);
  const body = (await res.json()) as { jobs?: readonly unknown[] };
  return body.jobs ?? [];
}

/** A stored job written BEFORE the contract existed: no `ontologyContract` key in the payload. */
async function seedLegacyJob(stackId: string): Promise<string> {
  const id = "ing_legacycontractrow0000000";
  const stamp = new Date().toISOString();
  const payload = {
    id,
    source: "missing-legacy.md",
    createdAt: stamp,
    updatedAt: stamp,
    ingest: { status: "failed", endedAt: stamp, attempts: [], error: "ENOENT" },
    compile: { status: "skipped", progress: null },
  };
  await withDatabase((db) =>
    db.execute(sql`
      insert into wiki.ingest_job
        (stack_id, job_id, source, ingest_status, compile_status, payload, created_at, updated_at)
      values (${stackId}, ${id}, ${"missing-legacy.md"}, 'failed', 'skipped',
              ${JSON.stringify(payload)}::jsonb, ${stamp}::timestamptz, ${stamp}::timestamptz)`),
  );
  return id;
}

/** Assert KG's 422 body, and that the refusal created no job and moved no stored row. */
async function expectRefusedWithoutRows(world: World, payload: unknown): Promise<void> {
  const before = await storedCounts(world.stackId);
  const answer = await send(world, ingestRoute(world, "&ontology_contract=bogus"), payload);

  expect(answer.status).toBe(422);
  expect(answer.body).toEqual(LITERAL_ERROR);
  expect(await storedCounts(world.stackId)).toEqual(before);
  expect(await listedJobs(world)).toEqual([]);
}

/**
 * Run one ASYNC ingest under `query` and assert every visible effect of the contract: the 202's
 * effective value, the stored snapshot's, and the graph rows the run left behind.
 *
 * @param world - The host and its document.
 * @param query - The query fragment naming the contract, `""` for an absent parameter.
 * @param contract - The EFFECTIVE value the 202 and the snapshot must publish.
 * @param rows - The graph rows this contract must leave in the tables.
 * @param extraBody - Extra body members a probe adds; they must NOT change the outcome, because the
 *   query is the only thing that settles the contract.
 */
async function expectAsyncContract(
  world: World, query: string, contract: string, rows: GraphView, extraBody: Record<string, unknown> = {},
): Promise<void> {
  const body = { source: world.source, compile: false, async: true, ...extraBody };
  const accepted = await send(world, ingestRoute(world, query), body);

  expect(accepted.status).toBe(202);
  expect(accepted.body["ontologyContract"]).toBe(contract);
  const jobId = String(accepted.body["jobId"]);
  expect((await settledJob(world.stackId, jobId))?.ontologyContract).toBe(contract);
  expect((await wireJob(world, jobId))["ontologyContract"]).toBe(contract);
  expect(await graphOf(world.stackId)).toEqual(rows);
}

/**
 * Run one SYNC ingest under `query` and assert the status and the graph rows it wrote.
 *
 * @param world - The host and its document.
 * @param query - The query fragment naming the contract.
 * @param rows - The graph rows this contract must leave in the tables.
 */
async function expectSyncContract(world: World, query: string, rows: GraphView): Promise<void> {
  const answer = await send(world, ingestRoute(world, query), { source: world.source, compile: false });

  expect(answer.status).toBe(200);
  expect(await graphOf(world.stackId)).toEqual(rows);
}

/**
 * POST the retry route for one job id in this world's Stack.
 *
 * @param world - The host to address.
 * @param jobId - The job to re-run.
 * @returns The status and the parsed body.
 */
function retryJob(world: World, jobId: string): Promise<WireAnswer> {
  return send(world, `/api/ingest/jobs/${jobId}/retry?stackId=${world.stackId}`, {});
}

/** Case (a), async: absent publishes the effective persist and stores exactly today's rows. */
async function absentAsyncKeepsToday(): Promise<void> {
  const world = await worldWithDoc();
  stubModel();
  await expectAsyncContract(world, "", "persist", TODAY);
}

/** Case (a), sync: the unnamed parameter stores today's persist-equivalent rows. */
async function absentSyncKeepsToday(): Promise<void> {
  const world = await worldWithDoc();
  stubModel();
  await expectSyncContract(world, "", TODAY);
}

/** Case (b), async: `strict` publishes the contract AND removes the refused rows. */
async function strictAsyncDropsRefused(): Promise<void> {
  const world = await worldWithDoc();
  stubModel();
  await expectAsyncContract(world, "&ontology_contract=strict", "strict", STRICT);
}

/** Case (b), sync: `strict` removes the refused rows on the synchronous caller too. */
async function strictSyncDropsRefused(): Promise<void> {
  const world = await worldWithDoc();
  stubModel();
  await expectSyncContract(world, "&ontology_contract=strict", STRICT);
}

/** Case (c), async: `open` reaches the open extractor — the stranger type is admitted. */
async function openAsyncAdmitsStranger(): Promise<void> {
  const world = await worldWithDoc();
  stubModel();
  await expectAsyncContract(world, "&ontology_contract=open", "open", OPEN);
}

/** Case (c), sync: `open` admits the out-of-catalog type on the synchronous caller too. */
async function openSyncAdmitsStranger(): Promise<void> {
  const world = await worldWithDoc();
  stubModel();
  await expectSyncContract(world, "&ontology_contract=open", OPEN);
}

/** Case (d), async: an invalid value is refused before the job exists. */
async function invalidAsyncRefused(): Promise<void> {
  const world = await worldWithDoc();
  await expectRefusedWithoutRows(world, { source: world.source, compile: false, async: true });
}

/** Case (d), sync: an invalid value is refused before any row or source is written. */
async function invalidSyncRefused(): Promise<void> {
  const world = await worldWithDoc();
  await expectRefusedWithoutRows(world, { source: world.source, compile: false });
}

/** Case (e): a repeated parameter settles and publishes the LAST occurrence. */
async function repeatedParameterPublishesLast(): Promise<void> {
  const world = await worldWithDoc();
  stubModel();
  await expectAsyncContract(world, "&ontology_contract=open&ontology_contract=strict", "strict", STRICT);
}

/** Verifier probe: a body `ontologyContract` is never read — the query settles it. */
async function bodyContractIsIgnored(): Promise<void> {
  const world = await worldWithDoc();
  stubModel();
  await expectAsyncContract(world, "", "persist", TODAY, { ontologyContract: "open" });
}

/** Verifier probe: whitespace-padded and case-changed values are refused 422 too. */
async function paddedAndCasedValuesRefused(): Promise<void> {
  const world = await worldWithDoc();
  for (const q of ["&ontology_contract=OPEN", "&ontology_contract=open%20"]) {
    const before = await storedCounts(world.stackId);
    expect((await send(world, ingestRoute(world, q), { source: world.source, compile: false })).status).toBe(422);
    expect(await storedCounts(world.stackId)).toEqual(before);
  }
}

/** Retry re-applies the stored job's contract; a legacy row without one runs the default. */
async function retryReappliesStoredContract(): Promise<void> {
  const world = await worldWithDoc();
  const created = await send(world, ingestRoute(world, "&ontology_contract=strict"), {
    source: path.join(world.root, "gone.md"), compile: false, async: true,
  });
  const settled = await settledJob(world.stackId, String(created.body["jobId"]));
  expect(settled?.ontologyContract).toBe("strict");

  const retried = await retryJob(world, settled?.id ?? "");
  expect(retried.status).toBe(202);
  expect(retried.body["ontologyContract"]).toBe("strict");
  expect((await wireJob(world, String(retried.body["jobId"])))["ontologyContract"]).toBe("strict");

  const defaulted = await retryJob(world, await seedLegacyJob(world.stackId));
  expect(defaulted.status).toBe(202);
  expect(defaulted.body["ontologyContract"]).toBe("persist");
}

describe("ontology_contract on POST /api/ingest", () => {
  it("(a) async, absent: effective persist is published and today's rows are stored", absentAsyncKeepsToday, 60_000);
  it("(a) sync, absent: today's persist-equivalent rows are stored", absentSyncKeepsToday, 60_000);
  it("(b) async, strict: the drop filter removes the refused rows", strictAsyncDropsRefused, 60_000);
  it("(b) sync, strict: the drop filter removes the refused rows", strictSyncDropsRefused, 60_000);
  it("(c) async, open: the out-of-catalog type is admitted", openAsyncAdmitsStranger, 60_000);
  it("(c) sync, open: the out-of-catalog type is admitted", openSyncAdmitsStranger, 60_000);
  it("(d) async, invalid: KG's 422 and nothing is created", invalidAsyncRefused, 60_000);
  it("(d) sync, invalid: KG's 422 and nothing is written", invalidSyncRefused, 60_000);
  it("(e) a repeated parameter publishes the last occurrence", repeatedParameterPublishesLast, 60_000);
  it("retry re-applies the stored contract, legacy rows run the default", retryReappliesStoredContract, 60_000);
  it("ignores a body ontologyContract and keeps the query's effective persist", bodyContractIsIgnored, 60_000);
  it("refuses padded/uppercase values with KG's 422 and writes nothing", paddedAndCasedValuesRefused, 60_000);
});
