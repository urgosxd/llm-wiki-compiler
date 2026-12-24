/**
 * @file packages/llmwiki-kg/ts/src/mcp/contradiction-verdicts.test.ts
 * @description S3 clause three, the READER: `list_contradiction_verdicts` serves what the engine
 * PAID for, including the evaluations that became no finding.
 *
 * ## Why a sibling reader and never `list_contradictions`
 *
 * A finding and an evaluation are different things: one is a conclusion the store kept, the other
 * is an answer that was billed whether or not it concluded anything. Folding them into one payload
 * would make a client read a withheld candidate as a finding, which is exactly the confusion the
 * counters `withheld` and `suppressed` could not resolve.
 *
 * ## Why the compile is DRIVEN, and nothing is inserted by hand
 *
 * The rows under test are the ones the product wrote: a real ingest, a real compile and the real
 * engine door. A hand-inserted row would prove the reader can read what the test wrote.
 *
 * ## Why a connected client instead of a direct `callTool`
 *
 * A tool missing from `tools/list` would still answer a direct call, so the client asks the way an
 * agent asks: one call proves the registry entry, the dispatch arm and the payload together.
 */
import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

// FIRST import, and it must stay first: the provider layer reads `process.env` once.
import "../core/extraction-provider-env.js";

import request from "supertest";

import {
  citaPairNoNodeCandidates,
  contradictionAnswer,
} from "../core/contradiction/contradiction-test-fixtures.js";
import {
  disableEngine,
  enableEngineTransport,
} from "../core/contradiction/contradiction-transport-fixtures.js";
import type { SystemOneAnswer } from "../core/contradiction/contradiction-transport-fixtures.js";
import {
  installFetchStub,
  setToolResponse,
  uninstallFetchStub,
} from "../core/extraction-harness.js";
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

useDomainPrefix("contradiction-verdict-reader");

/** The prose of the document every case ingests; the rows come from the answer, not from this. */
const BODY = "El manual cita la política de retención y también la política de borrado.";

/** The tool under test, spelled once so a rename cannot leave a case asking a dead name. */
const TOOL = "list_contradiction_verdicts";

/** A confidence the reporting gate withholds, so the row under test became no finding. */
const WITHHELD_CONFIDENCE = 0.4;

/**
 * Every key one served verdict carries. A LIST, not a set: a column dropped on the way out is a
 * fact nobody can reach, which is the defect this reader exists to close.
 *
 * The four anchor keys follow `kind` because the kind is what decides whether a claim exists at all:
 * `claimAnchor` names which of the three states the row is in (`claim-pair`, `not-a-claim`,
 * `unrecorded`), so the two different NULL anchors on `claimAId` / `claimBId` never collapse into
 * one reading.
 */
const VERDICT_KEYS = [
  "stackId",
  "candidateKey",
  "kind",
  "claimAnchor",
  "claimAId",
  "claimBId",
  "claimA",
  "claimB",
  "rule",
  "classification",
  "severityBand",
  "confidence",
  "sufficiency",
  "explanation",
  "becameFinding",
  "findingId",
  "runs",
  "firstSeenAt",
  "lastSeenAt",
];

/**
 * Every key one served CLAIM carries, sorted, and the one place the claim's shape is pinned.
 *
 * `evidence` is the documents that stated the claim (`{ resolution, documents }`), so the shape is
 * four keys about the assertion and one about its support.
 */
const CLAIM_KEYS = ["evidence", "modality", "polarity", "resolution", "statement"];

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

/**
 * Ingest and compile one document with the engine on, so the table holds the compile's own rows.
 *
 * @param confidence - What the vendor answers, so a case can choose a reported or a withheld one.
 * @returns The Stack the rows landed on, and the document the compile attributed them to.
 */
async function compiledStack(confidence = 0.9): Promise<{ stackId: string; documentId: string }> {
  const app = buildApp();
  const extraction = citaPairNoNodeCandidates();
  const stackId = await createStack();
  const documentId = await createDocument(stackId, BODY);
  setToolResponse([extraction]);
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  enableEngineTransport(systemOne(confidence));
  setToolResponse([extraction]);
  // The compile REFUSES a grave judgement (`409 compile_withheld_by_contradiction`) and stores
  // every row of it, so the rows below exist either way; what this helper needs is the rows. The
  // Stack declares no ontology, so the compile names `open` to keep the fixture's free-form types.
  const compiled = await request(app).post(compileUrl(stackId, documentId, OPEN_QUERY));
  expect([200, 409]).toContain(compiled.status);
  return { stackId, documentId };
}

/**
 * The evidence one claim of a compiled fixture is expected to serve.
 *
 * The compile attributes both edges of the fixture to the ONE document it ingested, so both claims
 * cite it. Every field is derived from the harness's own registration rule rather than written as a
 * literal, so the expectation cannot drift from what the route writes.
 *
 * @param compiled - The Stack and the document `compiledStack` created.
 * @returns The exact value the served `evidence` key must equal.
 */
function evidenceOfCompiledDocument(compiled: {
  readonly stackId: string;
  readonly documentId: string;
}): Record<string, unknown> {
  return {
    resolution: "stated",
    documents: [
      {
        documentId: compiled.documentId,
        filename: "fixture.txt",
        storagePath: `uploads/${compiled.stackId}/${compiled.documentId}.txt`,
        sizeBytes: Buffer.byteLength(BODY, "utf8"),
        contentType: null,
      },
    ],
  };
}

/**
 * Ask the reader, over the real MCP transport, what one Stack holds.
 *
 * @param stackId - The Stack the call names.
 * @returns The served rows, as a client reads them.
 */
async function rowsOverMcp(stackId: string): Promise<ReadonlyArray<Record<string, unknown>>> {
  const mcp = await connectMcpClient({ database: database() }, "contradiction-verdict-reader");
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

describe.skipIf(skipReason !== false)("the verdict reader serves every column a row holds", () => {
  it("serves every key one billed evaluation carries, in the store's own order", async () => {
    const { stackId } = await compiledStack();
    const rows = await rowsOverMcp(stackId);

    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0] ?? {})).toEqual(VERDICT_KEYS);
    expect(rows[0]?.["stackId"]).toBe(stackId);
    // The anchor is the two relationship rows this verdict judged, and it is RECORDED, not derived:
    // the two node passes carry NULLs and the same discriminator reads `not-a-claim`.
    expect(rows[0]?.["claimAnchor"]).toBe("claim-pair");
    expect(typeof rows[0]?.["claimAId"]).toBe("string");
    expect(typeof rows[0]?.["claimBId"]).toBe("string");
    expect(rows[0]?.["claimAId"]).not.toBe(rows[0]?.["claimBId"]);
  });

  it("serves both claims as the graph states them, with both force axes and no scalar of their own", async () => {
    const { stackId } = await compiledStack();
    const [verdict] = await rowsOverMcp(stackId);
    const claimA = verdict?.["claimA"] as Record<string, unknown>;
    const claimB = verdict?.["claimB"] as Record<string, unknown>;

    expect(Object.keys(claimA).sort()).toEqual(CLAIM_KEYS);
    expect(Object.keys(claimB).sort()).toEqual(CLAIM_KEYS);
    // Which edge retrieval STARTED from depends on the change set's own id order, so the pair is
    // pinned as the two statements it holds rather than as "a first".
    expect([String(claimA["statement"]), String(claimB["statement"])].sort()).toEqual([
      "runbook CITA política de borrado",
      "runbook CITA política de retención",
    ]);
    expect([claimA["polarity"], claimB["polarity"]]).toEqual(["positive", "positive"]);
    expect([claimA["modality"], claimB["modality"]]).toEqual(["asserted", "asserted"]);
  });

  it("serves an evaluation that became a finding with the id the store kept", async () => {
    const { stackId } = await compiledStack();
    const [verdict] = await rowsOverMcp(stackId);

    expect(verdict?.["kind"]).toBe("edge-pair");
    expect(verdict?.["rule"]).toBe("kg.semantic-contradiction");
    expect(verdict?.["becameFinding"]).toBe(true);
    expect(verdict?.["sufficiency"]).toBe(0.9);
    expect(String(verdict?.["findingId"])).toMatch(/^kgf:/);
  });
});

describe.skipIf(skipReason !== false)("the verdict reader serves the documents behind each claim", () => {
  it("serves the documents that stated each claim, with their real values", async () => {
    const compiled = await compiledStack();
    const [verdict] = await rowsOverMcp(compiled.stackId);
    const evidence = evidenceOfCompiledDocument(compiled);

    // One document stated both edges of the fixture, so both claims cite it — as a LIST, because the
    // attribution table's key is `(relationship_id, document_id)` and one claim may cite many.
    expect((verdict?.["claimA"] as Record<string, unknown>)["evidence"]).toEqual(evidence);
    expect((verdict?.["claimB"] as Record<string, unknown>)["evidence"]).toEqual(evidence);
  });
});

describe.skipIf(skipReason !== false)("the verdict reader's Stack boundary", () => {
  it("serves the judgement of a candidate that became no finding, which had no audit trail", async () => {
    const { stackId } = await compiledStack(WITHHELD_CONFIDENCE);
    const [verdict] = await rowsOverMcp(stackId);

    expect(verdict?.["becameFinding"]).toBe(false);
    expect(verdict?.["findingId"]).toBeNull();
    expect(verdict?.["classification"]).toBe("direct_contradiction");
    expect(verdict?.["severityBand"]).toBe("severe");
    expect(verdict?.["confidence"]).toBe(WITHHELD_CONFIDENCE);
  });

  it("never serves one Stack's evaluations to another", async () => {
    const { stackId: populated } = await compiledStack();
    const quiet = await createStack();

    expect((await rowsOverMcp(populated)).length).toBe(1);
    expect(await rowsOverMcp(quiet)).toEqual([]);
  });

  it("answers an empty list, and no error, for a Stack with no stored evaluation", async () => {
    const stackId = await createStack();

    expect(await rowsOverMcp(stackId)).toEqual([]);
  });

  it("refuses an id no Stack carries, instead of reporting a Stack that judged nothing", async () => {
    const mcp = await connectMcpClient({ database: database() }, "contradiction-verdict-absent");
    try {
      const answer = await mcp.client.callTool({ name: TOOL, arguments: { stackId: randomUUID() } });
      expect(answer.isError).toBe(true);
    } finally {
      await mcp.close();
    }
  });
});
