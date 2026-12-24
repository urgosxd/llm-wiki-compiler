/**
 * @file packages/llmwiki-kg/ts/src/mcp/contradiction-verdict-evidence.test.ts
 * @description T3 of the contradiction-surfaces feature: a served verdict reaches the DOCUMENTS that
 * stated each of the claims it judged, and an attribution nobody recorded reads UNKNOWN.
 *
 * ## Why the documents are a COLLECTION and never one field
 *
 * `relationship_source_documents` is keyed `(relationship_id, document_id)` (`db/schema.sql`, GROUP
 * 17), so one claim row may cite MANY documents. A single-document field would silently answer one
 * source for a claim two sources stated, which is the same class of defect as a zero that answers a
 * question nobody asked.
 *
 * ## The hard rule, and why an empty list is a RED
 *
 * ``A ROW HERE IS EVIDENCE OF SUPPORT. ABSENCE IS UNKNOWN, NEVER "UNSUPPORTED".`` — the schema's own
 * words beside that table. Every edge written before the table existed has ZERO rows there, and so
 * does every row a path that holds no document wrote, so a surface serving `[]` for an unmeasured
 * claim reports a measurement it never took. The served evidence therefore carries a named
 * `resolution` beside the items, and `documents: null` — never `[]`, never `0`, never "none" — when
 * nothing measured it. A claim object is where this lives because the hop is EDGE level: the
 * documents belong to the claim, not to the verdict that compared it.
 *
 * ## Why the fixtures are driven through the real routes
 *
 * The attribution rows under test are the ones the product writes: a real ingest, a real compile and
 * the real engine door. The two shapes the product cannot produce — a claim whose attribution was
 * never written, and a document belonging to another Stack — are SETUP, written the way an
 * operator's database already holds them; every assertion still reads the public surfaces, the MCP
 * tool and its HTTP twin, never the table.
 */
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
  citaPairNoNodeCandidates,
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
import { createDocumentsRouter } from "../routes/documents.js";
import { createIngestRouter } from "../routes/ingest.js";
import { OPEN_QUERY } from "../routes/ingest/ingest-compile-helpers.js";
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

useDomainPrefix("contradiction-verdict-evidence");

/** The prose of the first document; the rows come from the answer, not from this. */
const BODY_ONE = "El manual cita la política de retención y también la política de borrado.";

/** The prose of the second document, which states the same two edges. */
const BODY_TWO = "La guía cita la política de retención y también la política de borrado.";

/** The tool under test, spelled once so a rename cannot leave a case asking a dead name. */
const TOOL = "list_contradiction_verdicts";

/** The route the same payload is served on. */
const route = (stackId: string): string => `/stacks/${stackId}/contradiction-verdicts`;

/** One served verdict as a client reads it. */
type ServedVerdict = Record<string, unknown>;

/** One served claim as this suite reads it. */
type ServedClaim = Record<string, unknown>;

/** One served claim document as this suite reads it. */
type ServedEvidence = { readonly resolution: string; readonly documents: readonly unknown[] | null };

/** The evidence of a claim nothing measured: a named state, and no items to mistake for a count. */
const UNKNOWN_EVIDENCE = { resolution: "unknown", documents: null };

/** One document this suite registered, with the fields the served evidence carries. */
interface StoredDoc {
  readonly id: string;
  readonly filename: string;
  readonly storagePath: string;
  readonly sizeBytes: number;
}

/** One Stack with its documents, and the app its routes live on. */
interface World {
  readonly app: Express;
  readonly stackId: string;
  readonly documents: readonly StoredDoc[];
}

/** The app under test: the write routes, the payload route and the document forget route. */
function appFor(): Express {
  const run = createTransactionRunner(database());
  const wrap = createRequestTransactionWrapper(database());
  const apiKey = createRequireApiKey(parseConfig({ AKS_API_KEY: "" }));
  const app = express();
  app.use(express.json({ strict: false }));
  app.use(createDocumentsRouter({ wrap, apiKey }));
  app.use("/stacks", createStacksRouter({ wrap, apiKey }));
  app.use(createIngestRouter({ wrap, apiKey, run, decisions: () => undefined }));
  return app;
}

/**
 * The judgement every case makes tolerable: `moderate` is BELOW the blocking band, so the rows the
 * verdict judged stay visible and no quarantine block is opened over them.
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

/**
 * Ingest and compile one document with the engine on, so the table holds the compile's own rows.
 *
 * @param app - The composed app.
 * @param stackId - The Stack the document belongs to.
 * @param documentId - The document to ingest and then compile.
 * @param extraction - The extraction answer, which decides which candidate KINDS exist.
 */
async function ingestAndCompile(
  app: Express,
  stackId: string,
  documentId: string,
  extraction: FixtureExtraction,
): Promise<void> {
  setToolResponse([extraction]);
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  enableEngineTransport(mildAnswer());
  setToolResponse([extraction]);
  // The Stack declares no ontology, so the conditional default would be `strict` and drop the
  // fixture's free-form types; this suite reads claim evidence over them, so it names `open`.
  await request(app).post(compileUrl(stackId, documentId, OPEN_QUERY)).expect(200);
}

/**
 * One Stack holding the given documents, every one of them ingested and compiled in order.
 *
 * @param filenames - The documents to register, in the order they become sources.
 * @param extraction - The extraction answer; the edge-pair fixture by default, so one verdict exists.
 * @returns The world a case reads through the public surfaces.
 */
async function worldWith(
  filenames: readonly string[],
  extraction: FixtureExtraction = citaPairNoNodeCandidates(),
): Promise<World> {
  const app = appFor();
  const stackId = await createStack();
  const documents: StoredDoc[] = [];
  for (const [index, filename] of filenames.entries()) {
    const body = index === 0 ? BODY_ONE : BODY_TWO;
    const id = await createDocument(stackId, body, filename);
    documents.push({
      id,
      filename,
      storagePath: `uploads/${stackId}/${id}.txt`,
      sizeBytes: Buffer.byteLength(body, "utf8"),
    });
  }
  for (const document of documents) await ingestAndCompile(app, stackId, document.id, extraction);
  return { app, stackId, documents };
}

/**
 * Ask the reader, over the real MCP transport, what one Stack holds.
 *
 * @param stackId - The Stack the call names.
 * @returns The served rows, as a client reads them.
 */
async function rowsOf(stackId: string): Promise<readonly ServedVerdict[]> {
  const mcp = await connectMcpClient({ database: database() }, "contradiction-verdict-evidence");
  try {
    const answer = await mcp.client.callTool({ name: TOOL, arguments: { stackId } });
    expect(answer.isError).toBeUndefined();
    return payloadOf(answer) as readonly ServedVerdict[];
  } finally {
    await mcp.close();
  }
}

/**
 * The one `edge-pair` verdict a case wrote, which is the only kind that names claims at all.
 *
 * @param stackId - The Stack to read.
 * @returns The served verdict whose claims are the subject.
 */
async function pairOf(stackId: string): Promise<ServedVerdict> {
  const verdict = (await rowsOf(stackId)).find((row) => row["kind"] === "edge-pair");
  expect(verdict).toBeDefined();
  return verdict as ServedVerdict;
}

/**
 * The evidence one claim is expected to serve, derived from the document this suite registered.
 *
 * @param documents - The documents that stated the claim, in the order they became sources.
 * @returns The exact value the served `evidence` key must equal.
 */
function evidenceOf(documents: readonly StoredDoc[]): Record<string, unknown> {
  return {
    resolution: "stated",
    documents: documents.map((document) => ({
      documentId: document.id,
      filename: document.filename,
      storagePath: document.storagePath,
      sizeBytes: document.sizeBytes,
      contentType: null,
    })),
  };
}

/**
 * Forget one document through the route that closes its attribution, as an operator would.
 *
 * @param app - The composed app.
 * @param stackId - The Stack the document belongs to.
 * @param documentId - The document to forget.
 */
async function forgetDocument(app: Express, stackId: string, documentId: string): Promise<void> {
  await request(app).delete(`/stacks/${stackId}/documents/${documentId}`).expect(204);
}

/**
 * Delete every attribution row this Stack holds, leaving the shape every edge written before the
 * table existed has.
 *
 * Setup only: the assertions below read the MCP tool and the HTTP route, never this table.
 *
 * @param stackId - The Stack whose attribution is dropped.
 */
async function dropAttribution(stackId: string): Promise<void> {
  await database().transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
    await tx.execute(sql`delete from relationship_source_documents where stack_id = ${stackId}`);
  });
}

/**
 * Write one verdict row the shipped writer cannot produce, as an operator's database holds it.
 *
 * @param stackId - The Stack the row belongs to.
 * @param row - The anchor columns this case needs.
 */
async function writeVerdictRow(
  stackId: string,
  row: {
    readonly candidateKey: string;
    readonly kind: string;
    readonly claimAId: string;
    readonly claimBId: string;
  },
): Promise<void> {
  await database().transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
    await tx.execute(sql`
      insert into kg_contradiction_verdicts
        (stack_id, candidate_key, kind, rule, classification, severity_band, confidence,
         sufficiency, explanation, became_finding, claim_a_id, claim_b_id)
      values (${stackId}, ${row.candidateKey}, ${row.kind}, 'kg.semantic-contradiction',
              'direct_contradiction', 'moderate', 0.9, 0.9, 'the two assertions cannot both hold',
              false, ${row.claimAId}, ${row.claimBId})
    `);
  });
}

/**
 * Attribute this Stack's claim to a document that belongs to ANOTHER Stack.
 *
 * The row a lost scope clause would admit: the support row claims this tenant, and the document row
 * it names belongs to a sibling. The foreign keys allow it — `stack_id` and `document_id` are
 * independent references — so only the read's own document scope keeps it out.
 *
 * @param stackId - The Stack whose claim is being attributed.
 * @param relationshipId - The claim the row would state.
 * @param documentId - The other Stack's document.
 */
async function attributeForeignDocument(
  stackId: string,
  relationshipId: string,
  documentId: string,
): Promise<void> {
  await database().transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
    await tx.execute(sql`
      insert into relationship_source_documents (relationship_id, document_id, stack_id)
      values (${relationshipId}, ${documentId}, ${stackId})
    `);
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

describe.skipIf(skipReason !== false)("a claim cites every document that stated it", () => {
  it("serves BOTH documents for each claim, with the fields a user can be shown", async () => {
    const { stackId, documents } = await worldWith(["manual-uno.md", "manual-dos.md"]);
    const verdict = await pairOf(stackId);
    const expected = evidenceOf(documents);

    // Two documents stated each of the two claims, and BOTH come back: the hop is the attribution
    // row, whose key is `(relationship_id, document_id)`.
    expect((verdict["claimA"] as ServedClaim)["evidence"]).toEqual(expected);
    expect((verdict["claimB"] as ServedClaim)["evidence"]).toEqual(expected);
  });
});

describe.skipIf(skipReason !== false)("a claim with no attribution row is UNKNOWN", () => {
  it("renders an unmeasured claim as a named unknown, never as an empty list or a zero", async () => {
    const { stackId } = await worldWith(["manual-uno.md"]);
    await dropAttribution(stackId);
    const verdict = await pairOf(stackId);
    const claimA = verdict["claimA"] as ServedClaim;
    const evidence = claimA["evidence"] as ServedEvidence;

    // The claim itself IS measured — the row is there and states something — so this is the exact
    // false green the rule exists to remove: a measured assertion whose SUPPORT was never recorded.
    expect(claimA["resolution"]).toBe("stated");
    expect(evidence).toEqual(UNKNOWN_EVIDENCE);
    expect(evidence.documents).not.toEqual([]);
    expect(evidence.documents).not.toBe(0);
    expect(evidence.resolution).not.toBe("stated");
    // And the same for the other side: half an answer is not an answer.
    expect((verdict["claimB"] as ServedClaim)["evidence"]).toEqual(UNKNOWN_EVIDENCE);
  });
});

describe.skipIf(skipReason !== false)("a CLOSED attribution is not evidence of support", () => {
  it("stops serving a document whose attribution a forget closed, and keeps the other one", async () => {
    const { app, stackId, documents } = await worldWith(["manual-uno.md", "manual-dos.md"]);
    const [first, second] = documents;
    await forgetDocument(app, stackId, String(first?.id));
    const verdict = await pairOf(stackId);

    // `detached_at` is the mark a document leaves behind when it stops being a source, and every
    // read that answers "who supports this" filters it: the closed row still exists, and it is not
    // evidence. The sibling document is untouched, so this is a subtraction and not a wipe.
    expect((verdict["claimA"] as ServedClaim)["evidence"]).toEqual(evidenceOf([second as StoredDoc]));
  });

  it("answers unknown when the only document a claim had was detached", async () => {
    const { app, stackId, documents } = await worldWith(["manual-uno.md"]);
    await forgetDocument(app, stackId, String(documents[0]?.id));
    const verdict = await pairOf(stackId);
    const claimA = verdict["claimA"] as ServedClaim;

    // The claim still resolves to its statement — the edge was retired by nobody — while its
    // evidence is unknown: zero OPEN rows is the same absence the hard rule speaks about.
    expect(claimA["resolution"]).toBe("stated");
    expect(claimA["evidence"]).toEqual(UNKNOWN_EVIDENCE);
  });
});

describe.skipIf(skipReason !== false)("one claim, two verdicts, one set of documents", () => {
  it("serves the same documents for a claim two different verdicts cite, once each", async () => {
    const { stackId, documents } = await worldWith(["manual-uno.md"]);
    const first = await pairOf(stackId);
    await writeVerdictRow(stackId, {
      candidateKey: "second|pair",
      kind: "edge-pair",
      claimAId: String(first["claimAId"]),
      claimBId: String(first["claimBId"]),
    });
    const rows = await rowsOf(stackId);
    const second = rows.find((row) => row["candidateKey"] === "second|pair");

    expect(rows).toHaveLength(2);
    expect(second?.["claimA"]).toEqual(first["claimA"]);
    expect(second?.["claimB"]).toEqual(first["claimB"]);
    // One document stated each claim, and it is served ONCE: a per-verdict accumulation would have
    // answered two here, which is the duplication this case rules out.
    expect(((first["claimA"] as ServedClaim)["evidence"] as ServedEvidence).documents).toEqual(
      evidenceOf(documents)["documents"],
    );
  });
});

describe.skipIf(skipReason !== false)("the evidence never crosses a Stack boundary", () => {
  it("never serves a document of another Stack for this Stack's claim", async () => {
    const mine = await worldWith(["manual-uno.md"]);
    const theirs = await worldWith(["ajeno.md"]);
    const verdict = await pairOf(mine.stackId);
    await attributeForeignDocument(
      mine.stackId,
      String(verdict["claimAId"]),
      String(theirs.documents[0]?.id),
    );
    const after = await pairOf(mine.stackId);

    // The row exists and the foreign keys allowed it; the read's own document scope is what keeps
    // another tenant's filename off this payload.
    expect((after["claimA"] as ServedClaim)["evidence"]).toEqual(evidenceOf(mine.documents));
  });
});

describe.skipIf(skipReason !== false)("the HTTP twin serves the same evidence", () => {
  it("answers exactly what the tool answers, documents included", async () => {
    const { app, stackId, documents } = await worldWith(["manual-uno.md", "manual-dos.md"]);
    const response = await request(app).get(route(stackId));
    const twin = await rowsOf(stackId);

    expect(response.status).toBe(200);
    expect(response.body).toEqual(twin);
    const [served] = response.body as readonly ServedVerdict[];
    expect((served?.["claimA"] as ServedClaim)["evidence"]).toEqual(evidenceOf(documents));
    expect((served?.["claimB"] as ServedClaim)["evidence"]).toEqual(evidenceOf(documents));
  });
});

describe.skipIf(skipReason !== false)("a node verdict gains no evidence, because it has no claim", () => {
  it("keeps a node-kind verdict's claims null and the verdict itself without an evidence key", async () => {
    const { stackId } = await worldWith(["manual-uno.md"], citaPair());
    const node = (await rowsOf(stackId)).find((row) => row["kind"] === "node-ontology");

    expect(node).toBeDefined();
    expect(node?.["claimAnchor"]).toBe("not-a-claim");
    expect(node?.["claimA"]).toBeNull();
    expect(node?.["claimB"]).toBeNull();
    // The additive key is on the CLAIM, so a verdict that names no claim cannot grow one.
    expect(Object.keys(node ?? {})).not.toContain("evidence");
  });
});

describe.skipIf(skipReason !== false)("the HTTP twin answers the unknown state itself", () => {
  it("serves the named unknown on the ROUTE, and not merely on both transports at once", async () => {
    const { app, stackId } = await worldWith(["manual-uno.md"]);
    await dropAttribution(stackId);

    const response = await request(app).get(route(stackId));

    expect(response.status).toBe(200);
    const [served] = response.body as readonly ServedVerdict[];
    const claimA = served?.["claimA"] as ServedClaim;
    const claimB = served?.["claimB"] as ServedClaim;
    // The EXACT value, and deliberately NOT an equality against the tool's own answer: comparing the
    // two transports against each other lets both be wrong together, so a `documents: []` default
    // would pass the twin case and ship. Only a literal pins the rule on BOTH surfaces.
    expect(claimA["evidence"]).toEqual(UNKNOWN_EVIDENCE);
    expect((claimA["evidence"] as ServedEvidence).documents).toBeNull();
    expect(claimB["evidence"]).toEqual(UNKNOWN_EVIDENCE);
    expect((claimB["evidence"] as ServedEvidence).documents).toBeNull();
  });
});
