/**
 * @file packages/llmwiki-kg/ts/src/mcp/contradiction-verdict-claims.test.ts
 * @description T2 of the contradiction-surfaces feature: a served verdict NAMES the claims it judged,
 * and the two different NULL anchors never collapse into one reading.
 *
 * ## The two NULLs, and why one field cannot carry both
 *
 * `claim_a_id` / `claim_b_id` are NULL for two incompatible reasons. A `node-ontology` verdict (or
 * a historical `node-node` row) compared an `ontology_entities` row (and, for the first kind, a
 * `class:<Name>` literal that is not a row at all), so it has no claim to name — a STATED FACT. An
 * `edge-pair` verdict written before the anchor existed has one, and it was never recorded — an
 * UNKNOWN. Rendering both as `claimAId: null` alone would report a judgement about a claim nobody
 * can find, so a discriminator (`claimAnchor`) names which of the three cases a row is in, and the
 * resolved claim content (`claimA` / `claimB`) says, per claim, whether the graph actually states it.
 *
 * ## Why the graph route supplies the expected ids
 *
 * "The anchor is the two relationship row ids" is only assertable against the ids themselves, and
 * the graph render payload is the surface that publishes them. The statement each claim serves is
 * DERIVED here from that payload's own edges and node labels, so the expectation is read off a
 * second public surface instead of being a literal that agrees with the producer by construction.
 *
 * ## Why two rows are written by hand
 *
 * A pre-T4c row (NULL anchor) and a dangling anchor cannot be produced by the shipped writer — the
 * first exists only as history and the second only after an edge was retired from under a recorded
 * judgement. They are SETUP, written the way an operator's database would already hold them; every
 * assertion still reads the public surface (the MCP tool and the HTTP route), never the table.
 */
import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

// FIRST import, and it must stay first: the provider layer reads `process.env` once.
import "../core/extraction-provider-env.js";

import { sql } from "drizzle-orm";
import express from "express";
import type { Express } from "express";
import request from "supertest";

import { createRequireApiKey } from "../auth.js";
import { parseConfig } from "../config.js";
import { createRequestTransactionWrapper, createTransactionRunner } from "../db.js";
import {
  citaPair,
  classified,
} from "../core/contradiction/contradiction-test-fixtures.js";
import type { FixtureExtraction } from "../core/contradiction/contradiction-test-fixtures.js";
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
import { createIngestRouter } from "../routes/ingest.js";
import { OPEN_QUERY } from "../routes/ingest/ingest-compile-helpers.js";
import { createStackGraphRouter } from "../routes/stack_graph.js";
import { createStacksRouter } from "../routes/stacks.js";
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

useDomainPrefix("contradiction-verdict-claims");

/** The prose of the document every case ingests; the rows come from the answer, not from this. */
const BODY = "El manual cita la política de retención y también la política de borrado.";

/** The tool under test, spelled once so a rename cannot leave a case asking a dead name. */
const TOOL = "list_contradiction_verdicts";

/** The route the same payload is served on. */
const route = (stackId: string): string => `/stacks/${stackId}/contradiction-verdicts`;

/** The graph render payload, which is where the relationship row ids are published. */
const graphRoute = (stackId: string): string => `/domain/kg/stacks/${stackId}/graph`;

/** One served claim object as this suite reads it: a claim is `stated` or `unknown`, never absent. */
type ServedClaim = Record<string, unknown>;

/** One served verdict as a client reads it. */
type ServedVerdict = Record<string, unknown>;

/** The app under test: the two write routes, the payload route and the graph render route. */
function appFor(): Express {
  const run = createTransactionRunner(database());
  const wrap = createRequestTransactionWrapper(database());
  const apiKey = createRequireApiKey(parseConfig({ AKS_API_KEY: "" }));
  const app = express();
  app.use(express.json({ strict: false }));
  app.use("/stacks", createStacksRouter({ wrap, apiKey }));
  app.use(createIngestRouter({ wrap, apiKey, run, decisions: () => undefined }));
  app.use(createStackGraphRouter({ wrap, apiKey }));
  return app;
}

/**
 * The judgement every case makes tolerable: `moderate` is BELOW the blocking band, so the finding is
 * kept without opening a quarantine block, and the rows the verdict judged stay visible to the
 * graph render route this suite reads the expected claim ids from.
 *
 * @returns The scripted vendor answer.
 */
function mildAnswer(): SystemOneAnswer {
  return () =>
    Promise.resolve(
      new Response(JSON.stringify(classified("direct_contradiction", 0.9, "moderate")), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
}

/** One Stack, one document, and the extraction answer that is ingested and then compiled. */
interface World {
  readonly app: Express;
  readonly stackId: string;
  readonly documentId: string;
  readonly extraction: FixtureExtraction;
}

/**
 * Ingest one document and compile it with the engine on, so the table holds the compile's own rows.
 *
 * @param extraction - The extraction answer, which decides which candidate KINDS exist.
 * @returns The world a case reads through the public surfaces.
 */
async function compiled(extraction: FixtureExtraction = citaPair()): Promise<World> {
  const app = appFor();
  const stackId = await createStack();
  const documentId = await createDocument(stackId, BODY);
  setToolResponse([extraction]);
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  enableEngineTransport(mildAnswer());
  setToolResponse([extraction]);
  // A grave judgement would refuse the compile with `409` and still store every row; this suite's
  // answer is tolerable, so `200` is the only status it accepts — a `409` here would mean the block
  // the graph route obeys had been opened, and the expected ids could not be read at all. The
  // Stack declares no ontology, so the compile names `open` to keep the fixture's free-form types.
  await request(app).post(compileUrl(stackId, documentId, OPEN_QUERY)).expect(200);
  return { app, stackId, documentId, extraction };
}

/**
 * Ask the reader, over the real MCP transport, what one Stack holds.
 *
 * @param stackId - The Stack the call names.
 * @returns The served rows, as a client reads them.
 */
async function rowsOf(stackId: string): Promise<readonly ServedVerdict[]> {
  const mcp = await connectMcpClient({ database: database() }, "contradiction-verdict-claims");
  try {
    const answer = await mcp.client.callTool({ name: TOOL, arguments: { stackId } });
    expect(answer.isError).toBeUndefined();
    return payloadOf(answer) as readonly ServedVerdict[];
  } finally {
    await mcp.close();
  }
}

/** One edge of the graph render payload. */
interface RenderedEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly type: string;
}

/** One node of the graph render payload. */
interface RenderedNode {
  readonly id: string;
  readonly label: string;
}

/** What the graph render payload publishes: the two rows and the two labels. */
interface RenderedGraph {
  readonly nodes: readonly RenderedNode[];
  readonly edges: readonly RenderedEdge[];
}

/**
 * Read the graph the compile wrote, through its own route.
 *
 * @param app - The composed app.
 * @param stackId - The Stack to render.
 * @returns Its nodes and edges, with the relationship row ids among the edges.
 */
async function graphOf(app: Express, stackId: string): Promise<RenderedGraph> {
  const response = await request(app).get(graphRoute(stackId));
  expect(response.status).toBe(200);
  return response.body as RenderedGraph;
}

/**
 * The statement one rendered relationship row states, in the form the claim projection produces.
 *
 * Derived from the RENDER payload rather than written as a literal, so the expectation is a
 * property of the graph the compile wrote: `<source label> <type> <target label>`.
 *
 * @param graph - The rendered graph.
 * @param edge - The edge to state.
 * @returns The sentence the claim serves.
 */
function statementOfEdge(graph: RenderedGraph, edge: RenderedEdge): string {
  const label = (id: string): string => graph.nodes.find((node) => node.id === id)?.label ?? id;
  return `${label(edge.source)} ${edge.type} ${label(edge.target)}`;
}

/**
 * Write one verdict row the shipped writer cannot produce, as an operator's database already holds it.
 *
 * Setup only: the assertions below read the MCP tool and the HTTP route, never this table.
 *
 * @param stackId - The Stack the row belongs to.
 * @param row - The columns this case needs; `claim_a_id` / `claim_b_id` left NULL unless named.
 */
async function writeVerdictRow(
  stackId: string,
  row: {
    readonly candidateKey: string;
    readonly kind: string;
    readonly claimAId?: string | null;
    readonly claimBId?: string | null;
  },
): Promise<void> {
  await database().transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
    await tx.execute(sql`
      insert into kg_contradiction_verdicts
        (stack_id, candidate_key, kind, rule, classification, severity_band, confidence,
         sufficiency, explanation, became_finding, claim_a_id, claim_b_id)
      values (${stackId}, ${row.candidateKey}, ${row.kind}, ${row.kind === "node-node" ? "kg.semantic-node-conflict" : row.kind === "node-ontology" ? "kg.semantic-type-mismatch" : "kg.semantic-contradiction"},
              'direct_contradiction', 'moderate', 0.9, 0.9, 'the two assertions cannot both hold',
              false, ${row.claimAId ?? null}, ${row.claimBId ?? null})
    `);
  });
}

/**
 * Point one stored anchor at a relationship id no row carries.
 *
 * The shape a retired claim leaves behind once the anchor outlives it: the column keeps the id it
 * was written with and nothing in `ontology_relationships` answers it.
 *
 * @param stackId - The Stack the verdict belongs to.
 * @param candidateKey - The verdict to edit.
 * @param claimBId - The id to point the second anchor at.
 */
async function orphanSecondAnchor(
  stackId: string,
  candidateKey: string,
  claimBId: string,
): Promise<void> {
  await database().transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
    await tx.execute(sql`
      update kg_contradiction_verdicts set claim_b_id = ${claimBId}
      where stack_id = ${stackId} and candidate_key = ${candidateKey}
    `);
  });
}

/**
 * The evidence one claim of a compiled fixture is expected to serve.
 *
 * The compile ingests ONE document (`compiled()` registers it under the harness's default
 * `fixture.txt`), and `relationship_source_documents` records it as the source of BOTH edges of the
 * fixture, so both claims cite it. Every field is derived from the harness's own registration rule
 * rather than written as a literal, so the expectation cannot drift from what the route writes.
 *
 * @param stackId - The Stack the document belongs to.
 * @param documentId - The document the compile ingested.
 * @returns The exact value the served `evidence` key must equal.
 */
function evidenceOfCompiledDocument(stackId: string, documentId: string): Record<string, unknown> {
  const document = {
    documentId, filename: "fixture.txt", storagePath: `uploads/${stackId}/${documentId}.txt`,
    sizeBytes: Buffer.byteLength(BODY, "utf8"), contentType: null,
  };
  return { resolution: "stated", documents: [document] };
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

describe.skipIf(skipReason !== false)("an edge-pair verdict names the two rows it judged", () => {
  it("serves claimAId and claimBId as the two relationship row ids, in the order they were judged", async () => {
    const { app, stackId } = await compiled();
    const graph = await graphOf(app, stackId);
    const [verdict] = await rowsOf(stackId);

    expect(graph.edges).toHaveLength(2);
    expect(verdict?.["kind"]).toBe("edge-pair");
    expect(verdict?.["claimAnchor"]).toBe("claim-pair");
    expect(verdict?.["claimAId"]).not.toBe(verdict?.["claimBId"]);
    expect([verdict?.["claimAId"], verdict?.["claimBId"]].sort()).toEqual(
      graph.edges.map((edge) => edge.id).sort(),
    );
  });
});

describe.skipIf(skipReason !== false)("an edge-pair verdict resolves each claim to what the row states", () => {
  it("resolves each anchored claim to the statement and the force the row states", async () => {
    const { app, stackId, documentId } = await compiled();
    const graph = await graphOf(app, stackId);
    const [verdict] = await rowsOf(stackId);
    const byId = new Map(graph.edges.map((edge) => [edge.id, statementOfEdge(graph, edge)]));

    for (const side of ["claimA", "claimB"] as const) {
      const claim = verdict?.[side] as ServedClaim;
      const id = verdict?.[`${side}Id`];
      expect(claim).toEqual({
        resolution: "stated",
        statement: byId.get(String(id)),
        polarity: "positive",
        modality: "asserted",
        evidence: evidenceOfCompiledDocument(stackId, documentId),
      });
    }
  });
});

describe.skipIf(skipReason !== false)("a resolved claim carries force as two axes and no scalar", () => {
  it("carries both force axes and the statement, and no scalar confidence of its own", async () => {
    const { stackId } = await compiled();
    const [verdict] = await rowsOf(stackId);
    const claimA = verdict?.["claimA"] as ServedClaim;
    const claimB = verdict?.["claimB"] as ServedClaim;

    expect(Object.keys(claimA).sort()).toEqual([
      "evidence", "modality", "polarity", "resolution", "statement",
    ]);
    // Which edge retrieval STARTED from depends on the change set's own id order, so the pair is
    // pinned as the two statements it holds rather than as "a first". The id-to-statement mapping
    // is asserted exactly in the case above, off the graph payload.
    expect([String(claimA["statement"]), String(claimB["statement"])].sort()).toEqual([
      "runbook CITA política de borrado",
      "runbook CITA política de retención",
    ]);
    expect([claimA["polarity"], claimB["polarity"]]).toEqual(["positive", "positive"]);
    expect([claimA["modality"], claimB["modality"]]).toEqual(["asserted", "asserted"]);
    // The verdict's own confidence is the model's, and it is the only confidence on the payload.
    expect(verdict?.["confidence"]).toBe(0.9);
    expect(Object.keys(verdict ?? {}).filter((key) => key.includes("confidence"))).toEqual([
      "confidence",
    ]);
  });
});

describe.skipIf(skipReason !== false)("a node verdict names no claim, and says so", () => {
  it("serves a historical node-node row with a NULL anchor and says it is not a claim", async () => {
    const stackId = await createStack();
    await writeVerdictRow(stackId, { candidateKey: "historical|node-node", kind: "node-node" });
    const verdict = (await rowsOf(stackId)).find((row) => row["kind"] === "node-node");

    expect(verdict).toBeDefined();
    expect(verdict?.["claimAnchor"]).toBe("not-a-claim");
    expect(verdict?.["claimAId"]).toBeNull();
    expect(verdict?.["claimBId"]).toBeNull();
    expect(verdict?.["claimA"]).toBeNull();
    expect(verdict?.["claimB"]).toBeNull();
    // A stated fact, never the "the anchor was never recorded" reading.
    expect(verdict?.["claimAnchor"]).not.toBe("unrecorded");
  });

  it("serves a node-ontology verdict as the same stated absence, never as an unknown claim", async () => {
    const { stackId } = await compiled();
    const verdict = (await rowsOf(stackId)).find((row) => row["kind"] === "node-ontology");

    expect(verdict).toBeDefined();
    expect(verdict?.["claimAnchor"]).toBe("not-a-claim");
    expect(verdict?.["claimAId"]).toBeNull();
    expect(verdict?.["claimBId"]).toBeNull();
    expect(verdict?.["claimA"]).toBeNull();
    expect(verdict?.["claimB"]).toBeNull();
    expect(verdict?.["claimAnchor"]).not.toBe("unrecorded");
  });
});

describe.skipIf(skipReason !== false)("an edge-pair verdict with no anchor is UNKNOWN, not a node kind", () => {
  it("serves a row written before the anchor existed as an unrecorded pair", async () => {
    const stackId = await createStack();
    await writeVerdictRow(stackId, { candidateKey: "legacy|pair", kind: "edge-pair" });
    const [verdict] = await rowsOf(stackId);

    expect(verdict?.["kind"]).toBe("edge-pair");
    expect(verdict?.["claimAnchor"]).toBe("unrecorded");
    expect(verdict?.["claimAId"]).toBeNull();
    expect(verdict?.["claimBId"]).toBeNull();
    expect(verdict?.["claimA"]).toBeNull();
    expect(verdict?.["claimB"]).toBeNull();
    // The other two readings of the same NULLs, neither of which this row is.
    expect(verdict?.["claimAnchor"]).not.toBe("not-a-claim");
    expect(verdict?.["claimAnchor"]).not.toBe("claim-pair");
  });
});

describe.skipIf(skipReason !== false)("an anchor nothing answers is UNKNOWN, never absent", () => {
  it("still serves the verdict and reports the missing claim as unknown", async () => {
    const { app, stackId, documentId } = await compiled();
    const graph = await graphOf(app, stackId);
    const [stored] = await rowsOf(stackId);
    const ghost = randomUUID();
    await orphanSecondAnchor(stackId, String(stored?.["candidateKey"]), ghost);
    const [verdict] = await rowsOf(stackId);
    const surviving = graph.edges.find((edge) => edge.id === verdict?.["claimAId"]);

    expect(verdict?.["claimAnchor"]).toBe("claim-pair");
    expect(verdict?.["claimAId"]).toBe(stored?.["claimAId"]);
    expect(verdict?.["claimBId"]).toBe(ghost);
    expect(surviving).toBeDefined();
    expect(verdict?.["claimA"]).toEqual({
      resolution: "stated",
      statement: statementOfEdge(graph, surviving as RenderedEdge),
      polarity: "positive",
      modality: "asserted",
      evidence: evidenceOfCompiledDocument(stackId, documentId),
    });
    // The retired claim's documents are NOT a partial answer inherited from its sibling: an anchor
    // that answers no row has no attribution to serve either, so it is unknown outright.
    expect(verdict?.["claimB"]).toEqual({
      resolution: "unknown",
      statement: null,
      polarity: null,
      modality: null,
      evidence: { resolution: "unknown", documents: null },
    });
  });
});

describe.skipIf(skipReason !== false)("the fill is idempotent", () => {
  it("leaves one row per candidate, the same anchors and every other stored column on a second judgement", async () => {
    const { app, stackId, documentId, extraction } = await compiled();
    const first = await rowsOf(stackId);
    setToolResponse([extraction]);
    await request(app).post(compileUrl(stackId, documentId, `${OPEN_QUERY}&mode=all`)).expect(200);
    const second = await rowsOf(stackId);

    // The same candidates are judged again, so the rows are re-written rather than added.
    expect(second).toHaveLength(first.length);
    const byKey = (rows: readonly ServedVerdict[]): Record<string, ServedVerdict> => {
      const kept: Record<string, ServedVerdict> = {};
      for (const row of rows) {
        const stable = { ...row };
        delete stable["runs"];
        delete stable["lastSeenAt"];
        kept[String(row["candidateKey"])] = stable;
      }
      return kept;
    };
    expect(byKey(second)).toEqual(byKey(first));
    // The one column a re-judgement is SUPPOSED to move, and the one that states how many saw it.
    expect(second.map((row) => row["runs"])).toEqual(first.map(() => 2));
    expect(second.map((row) => row["firstSeenAt"])).toEqual(first.map((row) => row["firstSeenAt"]));
    expect(second.map((row) => row["claimAId"])).toEqual(first.map((row) => row["claimAId"]));
    expect(second.map((row) => row["claimBId"])).toEqual(first.map((row) => row["claimBId"]));
  });
});

describe.skipIf(skipReason !== false)("the HTTP twin serves the same anchored pair, with its real values", () => {
  it("answers the tool's own anchors for the same Stack", async () => {
    const { app, stackId } = await compiled();
    const response = await request(app).get(route(stackId));
    const twin = await rowsOf(stackId);

    expect(response.status).toBe(200);
    expect(response.body).toEqual(twin);
    const [served] = response.body as readonly ServedVerdict[];
    expect(served?.["claimAnchor"]).toBe("claim-pair");
    expect(served?.["claimAId"]).toBe(twin[0]?.["claimAId"]);
    expect(served?.["claimBId"]).toBe(twin[0]?.["claimBId"]);
    expect(served?.["claimA"]).toEqual(twin[0]?.["claimA"]);
    expect((served?.["claimA"] as ServedClaim)["resolution"]).toBe("stated");
    expect((served?.["claimB"] as ServedClaim)["resolution"]).toBe("stated");
  });
});

describe.skipIf(skipReason !== false)("a pair with only one anchor names no claim", () => {
  it("classifies a half-filled pair as unrecorded and serves no claim for either side", async () => {
    const stackId = await createStack();
    const storedFirst = randomUUID();
    await writeVerdictRow(stackId, {
      candidateKey: "half|pair",
      kind: "edge-pair",
      claimAId: storedFirst,
    });
    const [verdict] = await rowsOf(stackId);

    expect(verdict?.["kind"]).toBe("edge-pair");
    expect(verdict?.["claimAnchor"]).toBe("unrecorded");
    // The stored value is still reported as it is — the read hides nothing it holds …
    expect(verdict?.["claimAId"]).toBe(storedFirst);
    expect(verdict?.["claimBId"]).toBeNull();
    // … and it still names NO claim, on either side: half a pair is not a pair.
    expect(verdict?.["claimA"]).toBeNull();
    expect(verdict?.["claimB"]).toBeNull();
  });
});

describe.skipIf(skipReason !== false)("a non-uuid anchor is an unknown claim, not a failure", () => {
  it("serves a non-uuid anchor as an unknown claim instead of throwing", async () => {
    const stackId = await createStack();
    // `class:<Name>` is what the `node-ontology` pass compares against, and it is not a uuid. The
    // read must compare it as TEXT and answer `unknown`; a cast on the stored value would throw here
    // and take the whole Stack's payload with it. Reaching the assertions at all is half this case.
    await writeVerdictRow(stackId, {
      candidateKey: "class|anchors",
      kind: "edge-pair",
      claimAId: "class:Person",
      claimBId: "class:Policy",
    });
    const [verdict] = await rowsOf(stackId);

    expect(verdict?.["claimAnchor"]).toBe("claim-pair");
    expect(verdict?.["claimAId"]).toBe("class:Person");
    expect(verdict?.["claimBId"]).toBe("class:Policy");
    expect(verdict?.["claimA"]).toEqual({
      resolution: "unknown",
      statement: null,
      polarity: null,
      modality: null,
      evidence: { resolution: "unknown", documents: null },
    });
    expect(verdict?.["claimB"]).toEqual({
      resolution: "unknown",
      statement: null,
      polarity: null,
      modality: null,
      evidence: { resolution: "unknown", documents: null },
    });
  });
});

describe.skipIf(skipReason !== false)("a node kind is never promoted to a claim by its ids", () => {
  it("keeps a node kind carrying two real ids classified as no claim at all", async () => {
    const stackId = await createStack();
    const storedFirst = randomUUID();
    const storedSecond = randomUUID();
    await writeVerdictRow(stackId, {
      candidateKey: "node|pair",
      kind: "node-node",
      claimAId: storedFirst,
      claimBId: storedSecond,
    });
    const [verdict] = await rowsOf(stackId);

    expect(verdict?.["kind"]).toBe("node-node");
    // The KIND decides the state. Two values that happen to look like claim ids cannot promote a
    // node pass into a claim pair, which is what a rule reading only for a non-null column would do.
    expect(verdict?.["claimAnchor"]).toBe("not-a-claim");
    expect(verdict?.["claimAId"]).toBe(storedFirst);
    expect(verdict?.["claimBId"]).toBe(storedSecond);
    expect(verdict?.["claimA"]).toBeNull();
    expect(verdict?.["claimB"]).toBeNull();
    expect(verdict?.["claimAnchor"]).not.toBe("claim-pair");
  });
});
