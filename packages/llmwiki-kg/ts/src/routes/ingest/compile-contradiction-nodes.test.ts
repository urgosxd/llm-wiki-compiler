/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-contradiction-nodes.test.ts
 * @description S1, S3 and S4: the compile projects the entity rows of its own change set into the
 * contradiction engine, so the two NODE rules are reachable through `POST .../compile` and not only
 * by a suite that drives them directly.
 *
 * ## Why the ROUTE and not the seam
 *
 * The node projection is not a value the caller of `compileChunks` holds: the change set carries
 * entity row IDS, and a name and a class live in a row. Where that row is read is the whole subject
 * of this file, so the file drives the compile end to end — route in, DTO out, rows read back from
 * `kg_contradiction_findings` — and only `fetch` is replaced. The engine is turned on through the
 * production environment door, exactly as `compile-contradiction-response.test.ts` does it.
 *
 * ## Why these fixtures, and why nothing is inserted by hand
 *
 * `answer()` below is an EXTRACTION answer, not a graph: the route stores the rows the model would
 * have described, and the entities the node pass judges are the ones the ingest wrote and tx1
 * committed. Nothing is inserted by hand, and the neighbourhood the engine reads is the compile's
 * own output — the same sentence `compile-contradiction-verdict.test.ts` earns for the edge pass.
 *
 * ## What each case is the evidence for
 *
 * - one `policy` entity the compile writes is a `node-ontology` candidate, and the model's answer
 *   becomes exactly ONE stored `kg.semantic-type-mismatch` row naming that entity.
 * - the response's `contradiction_findings` equals the rows the table holds: a count that omitted
 *   the node finding would tell a client "one" about a graph that stored two.
 * - a diff whose nodes all carry classes the catalog does not declare produces no node candidate and
 *   bills exactly the one edge pair, so the edge pass is untouched by the projection.
 * - a node whose class the Stack's catalog does not declare produces no candidate and no call, and
 *   the declared node beside it still does: the skip is structural, and it is observed as the
 *   difference between one call and two.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// FIRST import, and it must stay first: the provider layer reads `process.env` once, so this
// module's side effect has to run before anything below reaches it. Measured, not assumed.
import "../../core/extraction-provider-env.js";

import request from "supertest";
import type { Express } from "express";

import { classified, citaPairNoNodeCandidates } from "../../core/contradiction/contradiction-test-fixtures.js";
import type {
  FixtureExtraction,
  FixtureTriplet,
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
import type { StoredContradictionFinding } from "../../core/lint/contradiction-store.js";
import { bindCallerStack } from "../../core/stack_resolver.js";
import { createTransactionRunner } from "../../db.js";
import { buildApp } from "./compile-verdict-refusal-fixtures.js";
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

useDomainPrefix("contradiction-nodes");

/** The prose of the document every case ingests; the rows come from the answer, not from this. */
const BODY = "El manual cita la política de retención y también la política de borrado.";

/** One Stack and one stored document, which is all a compile needs. */
interface World {
  readonly stackId: string;
  readonly documentId: string;
}

/** One triplet, with each endpoint's class spelled as the extraction model spells it. */
function triplet(
  subjectType: string,
  subjectName: string,
  relation: string,
  objectType: string,
  objectName: string,
): FixtureTriplet {
  return {
    subject: { type: subjectType, name: subjectName },
    relation: { type: relation },
    object: { type: objectType, name: objectName },
  };
}

/** An extraction answer over the given assertions; its entities are the triplets' endpoints. */
function answer(...triplets: readonly FixtureTriplet[]): FixtureExtraction {
  return { triplets, entities: [] };
}

/**
 * The answer whose diff holds BOTH kinds of candidate: two `cita` edges from one subject (the edge
 * pair the engine already judged) and one entity of a class the Stack's catalog declares (the
 * node-ontology pair).
 *
 * The retention policy's `policy` class IS declared, so it bills one `node-ontology` candidate; the
 * deletion policy's `norma` class is undeclared, and no `node-node` family exists any more
 * (`odd/tasks/node-pass-cull.md` S1), so it bills nothing. Every stored row below is attributable to
 * one pass.
 */
function collidingAnswer(): FixtureExtraction {
  return answer(
    triplet("servicio", "manual", "cita", "policy", "política de retención"),
    triplet("servicio", "manual", "cita", "norma", "política de borrado"),
  );
}

/** One `Policy` node the catalog declares, beside one node of a class it does not declare. */
function mixedClassesAnswer(): FixtureExtraction {
  return answer(triplet("policy", "política de retención", "cita", "servicio", "api antigua"));
}

/** Ingests one document through the route, leaving the stored chunks a compile reads back. */
async function ingested(app: Express, extraction: FixtureExtraction): Promise<World> {
  const stackId = await createStack();
  const documentId = await createDocument(stackId, BODY);
  setToolResponse([extraction]);
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  return { stackId, documentId };
}

/** The same direct contradiction at the band the model calls tolerable, so the run is not withheld. */
function mildAnswer(): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(classified("direct_contradiction", 0.9, "moderate")), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

/**
 * Compiles one document through the route with the engine on, and reads the URLs it billed.
 *
 * Both statuses are accepted: a GRAVE judgement answers `409 compile_withheld_by_contradiction` and
 * every row of it is still stored (`compile-contradiction-block.test.ts` pins that), while a
 * tolerable one answers `200`. The cases below are about which ROWS the pass wrote, so they read the
 * table either way and refuse anything that is neither answer.
 */
async function compiled(
  app: Express,
  world: World,
  extraction: FixtureExtraction,
  answer?: () => Promise<Response>,
): Promise<{ readonly status: number; readonly body: Record<string, unknown>; readonly urls: readonly string[] }> {
  const urls = answer === undefined ? enableEngineTransport() : enableEngineTransport(answer);
  setToolResponse([extraction]);
  const response = await request(app).post(compileUrl(world.stackId, world.documentId));
  expect([200, 409]).toContain(response.status);
  return { status: response.status, body: response.body as Record<string, unknown>, urls };
}

/** The Stack's stored contradiction findings, read through the store's own reader. */
async function storedFindings(stackId: string): Promise<readonly StoredContradictionFinding[]> {
  const run = createTransactionRunner(database());
  return run(async (tx) => {
    await bindCallerStack(tx, stackId, null);
    return readContradictionFindings(tx, stackId);
  });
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

describe.skipIf(skipReason !== false)("the compile judges the entity rows of its own change set", () => {
  it("persists exactly one type-mismatch row, naming the entity, at HIGH", async () => {
    const app = buildApp();
    const world = await ingested(app, collidingAnswer());
    await compiled(app, world, collidingAnswer());

    const rows = await storedFindings(world.stackId);
    const nodeRows = rows.filter((row) => row.rule === "kg.semantic-type-mismatch");
    expect(nodeRows).toHaveLength(1);
    expect(nodeRows[0]?.class).toBe("entity");
    expect(nodeRows[0]?.threat).toBe("HIGH");
    expect(nodeRows[0]?.subject).toBe("política de retención");
    // The edge pair of the same diff was judged too, and it is a different row.
    expect(rows.map((row) => row.rule).sort()).toEqual([
      "kg.semantic-contradiction",
      "kg.semantic-type-mismatch",
    ]);
  });

  it("reports a findings count that includes the node finding", async () => {
    const app = buildApp();
    const world = await ingested(app, collidingAnswer());
    // A tolerable band, so the count the CLIENT reads is still served: the count contract is what
    // this case is about, and a grave judgement refuses before a body carries one.
    const { body } = await compiled(app, world, collidingAnswer(), mildAnswer);

    const rows = await storedFindings(world.stackId);
    expect(body["contradiction_assessment"]).toBe("assessed");
    expect(rows).toHaveLength(2);
    // The number a client sees IS the number the table holds: an edge-only count would say 1.
    expect(body["contradiction_findings"]).toBe(rows.length);
    expect(body["contradiction_findings"]).toBe(2);
  });
});

describe.skipIf(skipReason !== false)("a node no pair can judge costs nothing", () => {
  it("bills no node call when the classes are undeclared, and keeps the edge finding", async () => {
    const app = buildApp();
    const world = await ingested(app, citaPairNoNodeCandidates());
    const { body, urls } = await compiled(app, world, citaPairNoNodeCandidates(), mildAnswer);

    // Exactly one candidate existed — the colliding edge pair — so the node pass spent nothing.
    expect(urls).toHaveLength(1);
    const rows = await storedFindings(world.stackId);
    expect(rows.map((row) => [row.rule, row.class])).toEqual([
      ["kg.semantic-contradiction", "relationship"],
    ]);
    expect(body["contradiction_findings"]).toBe(1);
  });

  it("skips a node whose class the catalog does not declare, at no cost", async () => {
    const app = buildApp();
    const world = await ingested(app, mixedClassesAnswer());
    const { urls } = await compiled(app, world, mixedClassesAnswer());

    // One call: the declared `policy` node against its class. A candidate for the undeclared
    // `servicio` node would have made this two.
    expect(urls).toHaveLength(1);
    const rows = await storedFindings(world.stackId);
    expect(rows.map((row) => row.rule)).toEqual(["kg.semantic-type-mismatch"]);
    expect(rows[0]?.subject).toBe("política de retención");
    expect(rows.some((row) => row.message.includes("api antigua"))).toBe(false);
  });
});
