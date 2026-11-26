/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-contradiction-verdicts.test.ts
 * @description S3 clause three: what the engine PAID for is recorded, not merely counted, so a
 * candidate the severity gate rejected stops being the one thing nobody can inspect.
 *
 * ## The defect these cases pin
 *
 * `withheld` and `suppressed` are counters on the assessment outcome. They say HOW MANY candidates
 * were dropped and never WHICH pair, with what classification, band, confidence or explanation, or
 * whether it became a finding — so the billed answer was thrown away one frame after it arrived.
 * `kg_contradiction_verdicts` holds one row per BILLED evaluation, and these cases observe it
 * through the compile route and the store's own reader, because the row has to survive the response
 * that reported it.
 *
 * ## The distinction the third case exists for
 *
 * A candidate a heuristic removed BEFORE the request — an undeclared class here — never billed
 * anything, so no model ever judged it and it may not appear as an evaluation. "We paid and this is
 * what came back" and "we never asked" are different facts, and the verdict table holds only the
 * first.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// FIRST import, and it must stay first: the provider layer reads `process.env` once, so this
// module's side effect has to run before anything below reaches it. Measured, not assumed.
import "../../core/extraction-provider-env.js";

import request from "supertest";
import type { Express } from "express";

import { citaPair, citaPairNoNodeCandidates, classified, contradictionAnswer } from "../../core/contradiction/contradiction-test-fixtures.js";
import type {
  FixtureExtraction,
  FixtureTriplet,
} from "../../core/contradiction/contradiction-test-fixtures.js";
import {
  disableEngine,
  enableEngineTransport,
} from "../../core/contradiction/contradiction-transport-fixtures.js";
import type { SystemOneAnswer } from "../../core/contradiction/contradiction-transport-fixtures.js";
import {
  installFetchStub,
  setToolResponse,
  uninstallFetchStub,
} from "../../core/extraction-harness.js";
import { readContradictionFindings } from "../../core/lint/contradiction-store.js";
import { readContradictionVerdicts } from "../../core/lint/contradiction-verdict-store.js";
import type { StoredContradictionVerdict } from "../../core/lint/contradiction-verdict-store.js";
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

useDomainPrefix("contradiction-verdicts");

/** The prose of the document every case ingests; the rows come from the answer, not from this. */
const BODY = "El manual cita la política de retención y también la política de borrado.";

/**
 * A confidence the reporting gate WITHHOLDS: below `DEFAULT_REPORTED_CONFIDENCE_THRESHOLD` (0.7),
 * so the judgement is made, billed and rejected at once.
 */
const WITHHELD_CONFIDENCE = 0.4;

/** The class the fixture catalog does NOT declare, so its node forms no candidate at all. */
const UNDECLARED_NAME = "api antigua";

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

/** One declared-class entity beside one of a class the catalog does not declare. */
function mixedClasses(): FixtureExtraction {
  return { triplets: [triplet("policy", "política de retención", "cita", "servicio", UNDECLARED_NAME)], entities: [] };
}

/** The engine's own answer, carrying the vendor confidence a case needs. */
function systemOne(confidence: number): SystemOneAnswer {
  return () =>
    Promise.resolve(
      new Response(JSON.stringify(contradictionAnswer(confidence)), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
}

/** Ingests one document through the route, leaving the stored chunks a compile reads back. */
async function ingested(app: Express, extraction: FixtureExtraction): Promise<World> {
  const stackId = await createStack();
  const documentId = await createDocument(stackId, BODY);
  setToolResponse([extraction]);
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  return { stackId, documentId };
}

/**
 * Compiles one document through the route with the engine on, and reads the URLs it billed.
 *
 * Both statuses are accepted, for the reason `compile-contradiction-nodes.test.ts` states: a GRAVE
 * judgement answers `409` with every row still stored, a tolerable one answers `200`, and these
 * cases are about which VERDICT rows the billed calls wrote.
 */
async function compiled(
  app: Express,
  world: World,
  extraction: FixtureExtraction,
  answer?: SystemOneAnswer,
): Promise<{ readonly status: number; readonly body: Record<string, unknown>; readonly urls: readonly string[] }> {
  const urls = answer === undefined ? enableEngineTransport() : enableEngineTransport(answer);
  setToolResponse([extraction]);
  const response = await request(app).post(compileUrl(world.stackId, world.documentId));
  expect([200, 409]).toContain(response.status);
  return { status: response.status, body: response.body as Record<string, unknown>, urls };
}

/** The same judgement at a band the model calls tolerable, so the run is not withheld. */
function mildAnswer(): SystemOneAnswer {
  return () =>
    Promise.resolve(
      new Response(JSON.stringify(classified("direct_contradiction", 0.9, "moderate")), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
}

/** The Stack's stored verdict rows, read through the store's own reader. */
async function storedVerdicts(stackId: string): Promise<readonly StoredContradictionVerdict[]> {
  const run = createTransactionRunner(database());
  return run((tx) => readContradictionVerdicts(tx, stackId));
}

/** The Stack's stored findings, read through the store's own reader. */
async function storedFindings(stackId: string): Promise<readonly { readonly findingId: string }[]> {
  const run = createTransactionRunner(database());
  return run((tx) => readContradictionFindings(tx, stackId));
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

describe.skipIf(skipReason !== false)("every billed evaluation is a row", () => {
  it("records a judged candidate that became a finding, with the id that was stored", async () => {
    const app = buildApp();
    const world = await ingested(app, citaPairNoNodeCandidates());
    const { urls } = await compiled(app, world, citaPairNoNodeCandidates());
    const [verdict] = await storedVerdicts(world.stackId);
    const [finding] = await storedFindings(world.stackId);

    expect(urls).toHaveLength(1);
    expect(verdict?.kind).toBe("edge-pair");
    expect(verdict?.rule).toBe("kg.semantic-contradiction");
    expect(verdict?.becameFinding).toBe(true);
    expect(verdict?.findingId).toBe(finding?.findingId);
    expect(verdict?.candidateKey).not.toBe("");
  });

  it("records a candidate the confidence gate withheld, with the judgement that survived", async () => {
    const app = buildApp();
    const world = await ingested(app, citaPairNoNodeCandidates());
    const { urls } = await compiled(
      app,
      world,
      citaPairNoNodeCandidates(),
      systemOne(WITHHELD_CONFIDENCE),
    );
    const verdicts = await storedVerdicts(world.stackId);
    const [verdict] = verdicts;

    expect(urls).toHaveLength(1);
    expect(await storedFindings(world.stackId)).toEqual([]);
    expect(verdicts).toHaveLength(1);
    expect(verdict?.becameFinding).toBe(false);
    expect(verdict?.findingId).toBeNull();
    expect(verdict?.classification).toBe("direct_contradiction");
    expect(verdict?.severityBand).toBe("severe");
    expect(verdict?.confidence).toBe(WITHHELD_CONFIDENCE);
  });
});

describe.skipIf(skipReason !== false)("a candidate that was never asked about is not an evaluation", () => {
  it("records nothing for a candidate a heuristic skipped before the spend", async () => {
    const app = buildApp();
    const world = await ingested(app, mixedClasses());
    const { urls } = await compiled(app, world, mixedClasses());
    const verdicts = await storedVerdicts(world.stackId);

    // One billed call, for the entity whose class the Stack declares; the undeclared one was
    // never asked about, so it is not an evaluation and holds no row.
    expect(urls).toHaveLength(1);
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0]?.kind).toBe("node-ontology");
    expect(verdicts.map((row) => row.candidateKey).join(" ")).not.toContain(UNDECLARED_NAME);
  });
});

describe.skipIf(skipReason !== false)("the rows follow the findings table's discipline", () => {
  it("keeps one row and counts the runs when the same candidate is judged again", async () => {
    const app = buildApp();
    const world = await ingested(app, citaPairNoNodeCandidates());
    await compiled(app, world, citaPairNoNodeCandidates());
    const [first] = await storedVerdicts(world.stackId);
    await compiled(app, world, citaPairNoNodeCandidates());
    const rows = await storedVerdicts(world.stackId);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.runs).toBe(2);
    expect(rows[0]?.firstSeenAt).toBe(first?.firstSeenAt);
    expect(rows[0]?.candidateKey).toBe(first?.candidateKey);
  });

  it("holds one row per billed call, so the counter and the table agree", async () => {
    const app = buildApp();
    const world = await ingested(app, citaPair());
    // The count on the WIRE is what this case compares with the table, so the judgement is made
    // tolerable; a grave one refuses before a body carries a count.
    const { body, urls } = await compiled(app, world, citaPair(), mildAnswer());
    const verdicts = await storedVerdicts(world.stackId);

    expect(urls.length).toBeGreaterThan(1);
    expect(verdicts).toHaveLength(urls.length);
    expect(verdicts.filter((row) => row.becameFinding)).toHaveLength(
      Number(body["contradiction_findings"]),
    );
  });
});
