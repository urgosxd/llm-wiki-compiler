/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-contradiction-block.test.ts
 * @description S4/D1-D2: a compile that persists a GRAVE judgement refuses with the block tokens,
 * and the refusal may not lie about the write it just committed.
 *
 * ## Why the refusal is 409 and the rows are read back anyway
 *
 * The judgement happens after the write transaction has COMMITTED: holding a transaction open across
 * a billed call is the one shape this architecture refuses. So the refusal is not a rollback, and a
 * client that read it as "nothing was stored" would be wrong about the database. Every case here
 * therefore asserts the STATUS and the ROW: `409` with the token, and the finding it names still in
 * the table, still bound to an open block.
 *
 * ## Why the mild and the unconfigured cases are controls
 *
 * A refusal only means something beside the runs that must not refuse. A judgement the model itself
 * called tolerable is a `MEDIUM` and answers `200` with no block; an engine nobody configured bills
 * nothing, judges nothing and answers exactly what it answered before this unit existed.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// FIRST import, and it must stay first: the provider layer reads `process.env` once.
import "../../core/extraction-provider-env.js";

import { sql } from "drizzle-orm";
import type { Express } from "express";
import request from "supertest";

import {
  citaPairNoNodeCandidates,
  classified,
  FIXTURE_BODY,
} from "../../core/contradiction/contradiction-test-fixtures.js";
import {
  disableEngine,
  enableEngineTransport,
} from "../../core/contradiction/contradiction-transport-fixtures.js";
import {
  installFetchStub,
  setToolResponse,
  uninstallFetchStub,
} from "../../core/extraction-harness.js";
import { readContradictionFindings } from "../../core/lint/contradiction-store.js";
import { bindCallerStack } from "../../core/stack_resolver.js";
import { createTransactionRunner } from "../../db.js";
import { buildApp } from "./compile-verdict-refusal-fixtures.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  compileUrl,
  createDocument,
  createStack,
  database,
  deleteFixtureRows,
  ingestUrl,
  skipReason,
  useDomainPrefix,
} from "../ingest-harness.js";

useDomainPrefix("compile-block");

/** The refusal code this route answers a withheld compile with, pinned here and nowhere else. */
const WITHHELD_CODE = "compile_withheld_by_contradiction";

/** The Stack and document one case ingested, which is all a compile is addressed by. */
interface World {
  readonly stackId: string;
  readonly documentId: string;
}

/**
 * One block row, as the table holds it.
 *
 * An ALIAS and not an interface: `execute` constrains its row type to `Record<string, unknown>`,
 * and only aliases of object types get TypeScript's implicit index signature.
 */
type BlockRow = {
  readonly block_id: string;
  readonly finding_id: string;
  readonly status: string;
};

/** Ingests one document through the route, leaving the stored chunks a compile reads back. */
async function ingested(app: Express): Promise<World> {
  const stackId = await createStack();
  const documentId = await createDocument(stackId, FIXTURE_BODY);
  setToolResponse([citaPairNoNodeCandidates()]);
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  return { stackId, documentId };
}

/** Compiles the document with the engine open, and answers the response whatever its status. */
async function compile(app: Express, world: World) {
  setToolResponse([citaPairNoNodeCandidates()]);
  return await request(app).post(compileUrl(world.stackId, world.documentId, "?ontology_contract=open"));
}

/** One Stack's block rows, read under its own tenant. */
async function storedBlocks(stackId: string): Promise<readonly BlockRow[]> {
  return await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute<BlockRow>(sql`
      select block_id, finding_id, status from kg_contradiction_blocks
      where stack_id = ${stackId} order by block_id
    `),
  );
}

/** One Stack's persisted findings, as `rule:threat`, read through the store's own reader. */
async function storedFindingAxes(stackId: string): Promise<readonly string[]> {
  const run = createTransactionRunner(database());
  const rows = await run(async (tx) => {
    await bindCallerStack(tx, stackId, null);
    return readContradictionFindings(tx, stackId);
  });
  return rows.map((row) => `${row.rule}:${row.threat}`);
}

/** The same direct contradiction at a band the model calls tolerable, so it is a MEDIUM. */
function mildAnswer(): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(classified("direct_contradiction", 0.9, "moderate")), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

beforeEach(async () => {
  await deleteFixtureRows();
  installFetchStub();
});

afterEach(async () => {
  disableEngine();
  uninstallFetchStub();
  await deleteFixtureRows();
});

describe.skipIf(skipReason !== false)("a grave judgement is refused, and the write stays written", () => {
  it("answers 409 with the open block's token and leaves every row in the database", async () => {
    const app = buildApp();
    const world = await ingested(app);
    enableEngineTransport();
    const response = await compile(app, world);

    expect(response.status).toBe(409);
    expect(response.body["code"]).toBe(WITHHELD_CODE);
    const blocks = await storedBlocks(world.stackId);
    expect(blocks).toHaveLength(1);
    const [block] = blocks;
    expect(response.body["pending"]["tokens"]).toEqual([block?.block_id]);
    expect(block?.status).toBe("open");
    // The lie the refusal must not tell: the finding it withheld was WRITTEN, not rolled back.
    expect(await storedFindingAxes(world.stackId)).toEqual(["kg.semantic-contradiction:HIGH"]);
  });

  it("answers 200 and opens no block when every judgement is mild", async () => {
    const app = buildApp();
    const world = await ingested(app);
    enableEngineTransport(mildAnswer);
    const response = await compile(app, world);

    expect(response.status).toBe(200);
    expect(response.body["contradiction_findings"]).toBe(1);
    expect(await storedBlocks(world.stackId)).toEqual([]);
    expect(await storedFindingAxes(world.stackId)).toEqual(["kg.semantic-contradiction:MEDIUM"]);
  });

  it("answers an unconfigured engine exactly as before and opens nothing", async () => {
    const app = buildApp();
    const world = await ingested(app);
    const response = await compile(app, world);

    expect(response.status).toBe(200);
    expect(response.body["contradiction_assessment"]).toBe("not-assessed");
    expect(response.body["contradiction_reason"]).toBe("engine-unconfigured");
    expect(await storedBlocks(world.stackId)).toEqual([]);
    expect(await storedFindingAxes(world.stackId)).toEqual([]);
  });
});
