/**
 * @file packages/llmwiki-kg/ts/src/mcp/contradictions.test.ts
 * @description S5: a persisted contradiction stops being write-only — the MCP half of the reader.
 *
 * ## Why the compile is DRIVEN, and nothing is inserted by hand
 *
 * The rows under test are the ones `persistContradictionFindings` wrote after a real compile
 * (`POST .../compile`, engine on, extraction answer scripted). A hand-inserted row would prove the
 * reader can read what the test wrote, not that a finding the PRODUCT produces is reachable — and
 * reachability is the whole defect this unit closes.
 *
 * ## Why a connected client instead of a direct `callTool`
 *
 * A tool missing from `tools/list` would still answer a direct call, so the client asks the way an
 * agent asks: one call proves the registry entry, the dispatch case and the payload together.
 *
 * ## What both shapes cost
 *
 * `collidingAnswer()` is the fixture that bills BOTH passes: two `cita` edges from one subject (the
 * edge pair) and one object whose class the catalog declares (the node-ontology pair). One compile
 * therefore persists one `relationship` row and one `entity` row, which is what makes the "both
 * shapes are served" case a statement about ONE reader rather than two.
 *
 * ## Why the JUDGEMENT is asserted through this reader (S3)
 *
 * `confidence`, `classification`, `severity_band` and `explanation` were the four facts the engine
 * paid for and threw away before the row existed, so pinning them on the served payload is the only
 * check that covers the whole way round: judged by `contradictionAnswer()` (band `severe`, confidence
 * 0.9), written by the store, read by `list_contradictions`. A unit test of any one leg would pass
 * while the value still died between them.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// FIRST import, and it must stay first: the provider layer reads `process.env` once, so this
// module's side effect has to run before anything below reaches it.
import "../core/extraction-provider-env.js";

import request from "supertest";
import type { Express } from "express";

import {
  disableEngine,
  enableEngineTransport,
} from "../core/contradiction/contradiction-transport-fixtures.js";
import type {
  FixtureExtraction,
  FixtureTriplet,
} from "../core/contradiction/contradiction-test-fixtures.js";
import {
  installFetchStub,
  setToolResponse,
  uninstallFetchStub,
} from "../core/extraction-harness.js";
import {
  KG_SEMANTIC_CONTRADICTION_RULE,
  KG_SEMANTIC_TYPE_MISMATCH_RULE,
} from "../core/lint/semantic-contradiction.js";
import { connectMcpClient, payloadOf } from "../mcp-harness.js";
import { buildApp } from "../routes/ingest/compile-verdict-refusal-fixtures.js";
import { OPEN_QUERY } from "../routes/ingest/ingest-compile-helpers.js";
import {
  compileUrl,
  createDocument,
  createStack,
  database,
  deleteFixtureRows,
  ingestUrl,
  skipReason,
  useDomainPrefix,
} from "../routes/ingest-harness.js";

useDomainPrefix("contradiction-reader-mcp");

/** The prose of the document every case ingests; the rows come from the answer, not from this. */
const BODY = "El manual cita la política de retención y también la política de borrado.";

/** The tool under test, spelled once so a rename cannot leave a case asking a dead name. */
const TOOL = "list_contradictions";

/**
 * Every key one served row carries, in the order the store's own read maps them.
 *
 * Pinned as a LIST rather than a set: the row is a client's whole view of a finding, and a column
 * dropped on the way out is a fact nobody can reach — the exact defect this unit closes.
 */
const ROW_KEYS = [
  "stackId",
  "findingId",
  "rule",
  "threat",
  "tier",
  "class",
  "subject",
  "message",
  // What the model answered about the pair (S3): the judgement used to stop before the row.
  "confidence",
  "classification",
  "severityBand",
  "explanation",
  "evidenceFingerprint",
  "status",
  // When a human's verdict was recorded; `null` while the row is still only `reported`.
  "resolvedAt",
  "runs",
  "firstSeenAt",
  "lastSeenAt",
  // The document provenance and the relationship sides (S5): additive keys after `lastSeenAt`.
  "documentId",
  "affectedRelationshipIds",
  "refutedRelationshipIds",
];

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

/**
 * The answer whose diff holds BOTH kinds of candidate.
 *
 * The two `cita` edges leave one subject with one predicate, so the edge pass bills one pair. The
 * first object's `policy` class IS declared by the Stack's catalog, so the node pass bills one
 * `node-ontology` pair against its class; the second object's `norma` class is undeclared and the
 * `node-node` family no longer exists (`odd/tasks/node-pass-cull.md` S1), so it bills nothing.
 *
 * @returns The extraction answer, with both edges in a fixed order.
 */
function collidingAnswer(): FixtureExtraction {
  return {
    triplets: [
      triplet("servicio", "manual", "cita", "policy", "política de retención"),
      triplet("servicio", "manual", "cita", "norma", "política de borrado"),
    ],
    entities: [],
  };
}

/**
 * The one row a case is about, refusing loudly when the compile stored none.
 *
 * A helper rather than an optional-chained read at each assertion: the row is non-null by the time
 * a case reads it, so the twelve fields below are read without a branch apiece.
 *
 * @param rows - The served rows.
 * @param wanted - What the row has to be.
 * @returns The row.
 */
function requiredRow(
  rows: ReadonlyArray<Record<string, unknown>>,
  wanted: (row: Record<string, unknown>) => boolean,
): Record<string, unknown> {
  const found = rows.find(wanted);
  if (found === undefined) {
    throw new Error(`the compile persisted no row for this case (served ${String(rows.length)})`);
  }
  return found;
}

/**
 * Ingest and compile one document with the engine on, so the table holds the compile's own rows.
 *
 * @param extraction - The scripted extraction answer, used for both calls.
 * @returns The Stack the rows landed on and the document they came from.
 */
async function compiledStack(extraction: FixtureExtraction): Promise<CompiledStack> {
  const app = buildApp();
  const stackId = await createStack();
  const documentId = await createDocument(stackId, BODY);
  await submitFixture(app, ingestUrl(stackId, documentId), extraction);
  // The Stack declares no ontology, so the conditional default would be `strict` and drop the
  // fixture's free-form types; this suite reads contradictions over them, so it names `open`.
  await compileFixture(app, compileUrl(stackId, documentId, OPEN_QUERY), extraction);
  return { stackId, documentId };
}

/** One compiled fixture's Stack and the document the compile attributed the rows to. */
interface CompiledStack {
  readonly stackId: string;
  readonly documentId: string;
}

/** Submit the fixture document, expecting the ingest to accept it. */
async function submitFixture(
  app: Express,
  url: string,
  extraction: FixtureExtraction,
): Promise<void> {
  setToolResponse([extraction]);
  await request(app).post(url).expect(200);
}

/** Compile the fixture document with the engine on, accepting 200 or a contradiction withhold. */
async function compileFixture(
  app: Express,
  url: string,
  extraction: FixtureExtraction,
): Promise<void> {
  enableEngineTransport();
  setToolResponse([extraction]);
  const compiled = await request(app).post(url);
  // The compile REFUSES a grave judgement (`409 compile_withheld_by_contradiction`) and stores
  // every row of it, so the rows below exist either way; what this helper needs is the rows.
  expect([200, 409]).toContain(compiled.status);
}

/** One compiled fixture's served rows and the relationship-class row every case reads. */
async function servedEdgeOf(): Promise<{
  readonly stackId: string;
  readonly rows: ReadonlyArray<Record<string, unknown>>;
  readonly edge: Record<string, unknown>;
}> {
  const { stackId } = await compiledStack(collidingAnswer());
  const rows = await rowsOverMcp(stackId);
  const edge = requiredRow(rows, (row) => row["class"] === "relationship");
  return { stackId, rows, edge };
}

/**
 * Ask the reader, over the real MCP transport, what one Stack holds.
 *
 * @param stackId - The Stack the call names.
 * @returns The served rows, as a client reads them.
 */
async function rowsOverMcp(stackId: string): Promise<ReadonlyArray<Record<string, unknown>>> {
  const mcp = await connectMcpClient({ database: database() }, "contradiction-reader");
  try {
    const answer = await mcp.client.callTool({ name: TOOL, arguments: { stackId } });
    expect(answer.isError).toBeUndefined();
    return payloadOf(answer) as ReadonlyArray<Record<string, unknown>>;
  } finally {
    await mcp.close();
  }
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

describe.skipIf(skipReason !== false)("the contradiction reader over MCP", () => {
  it("serves every column a persisted finding holds, for one Stack", async () => {
    const { stackId, edge } = await servedEdgeOf();
    expect(Object.keys(edge)).toEqual(ROW_KEYS);
    expect(edge["stackId"]).toBe(stackId);
    expect(edge["rule"]).toBe(KG_SEMANTIC_CONTRADICTION_RULE);
    expect(edge["threat"]).toBe("HIGH");
    expect(edge["tier"]).toBe("provider-judgement");
    expect(edge["status"]).toBe("reported");
    expect(edge["runs"]).toBe(1);
    expect(edge["evidenceFingerprint"]).toMatch(/^ev1:/);
    expect(edge["firstSeenAt"]).toBe(edge["lastSeenAt"]);
    expect(String(edge["subject"])).not.toBe("");
    expect(String(edge["message"])).not.toBe("");
    expect(String(edge["firstSeenAt"])).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("serves the judgement the model answered, not a severity the rule wrote over it", async () => {
    const { edge } = await servedEdgeOf();

    // The scripted answer: `direct_contradiction`, band `severe`, confidence 0.9 — so the
    // judgement implies the same HIGH this rule used to write unconditionally. The point of the
    // case is that the values now TRAVEL: analysed once, stored, and served back verbatim.
    expect(edge["classification"]).toBe("direct_contradiction");
    expect(edge["severityBand"]).toBe("severe");
    expect(edge["confidence"]).toBe(0.9);
    expect(String(edge["explanation"])).toContain("severity band severe");
  });

  it("serves the node shape too: one entity row carrying its own rule", async () => {
    const { stackId } = await compiledStack(collidingAnswer());
    const nodes = (await rowsOverMcp(stackId)).filter((row) => row["class"] === "entity");
    expect(nodes).toHaveLength(1);
    const node = requiredRow(nodes, () => true);
    expect(node["rule"]).toBe(KG_SEMANTIC_TYPE_MISMATCH_RULE);
    expect(node["threat"]).toBe("HIGH");
    expect(String(node["subject"])).toContain("política de retención");
  });
});

describe.skipIf(skipReason !== false)("the additive DTO keys the reader derives", () => {
  it("serves documentId and the relationship-side lists of a finding", async () => {
    const { stackId, documentId } = await compiledStack(collidingAnswer());
    const rows = await rowsOverMcp(stackId);
    const edge = requiredRow(rows, (row) => row["class"] === "relationship");
    expect(edge["documentId"]).toBe(documentId);
    expect((edge["affectedRelationshipIds"] as string[]).length).toBe(2);
    expect(edge["refutedRelationshipIds"]).toEqual([]);
    const node = requiredRow(rows, (row) => row["class"] === "entity");
    expect(node["affectedRelationshipIds"]).toEqual([]);
    expect(node["refutedRelationshipIds"]).toEqual([]);
  });
});

describe.skipIf(skipReason !== false)("the contradiction reader's Stack boundary", () => {
  it("answers an empty list, and no error, for a Stack with no persisted contradiction", async () => {
    const stackId = await createStack();
    const mcp = await connectMcpClient({ database: database() }, "contradiction-reader-empty");
    try {
      const answer = await mcp.client.callTool({ name: TOOL, arguments: { stackId } });
      expect(answer.isError).toBeUndefined();
      expect(payloadOf(answer)).toEqual([]);
    } finally {
      await mcp.close();
    }
  });

  it("never serves one Stack's rows to another", async () => {
    const { stackId: populated } = await compiledStack(collidingAnswer());
    const quiet = await createStack();
    expect((await rowsOverMcp(populated)).length).toBeGreaterThan(0);
    expect(await rowsOverMcp(quiet)).toEqual([]);
  });
});
