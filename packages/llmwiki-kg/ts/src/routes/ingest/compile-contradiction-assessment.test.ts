/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-contradiction-assessment.test.ts
 * @description Decision C: the semantic contradiction assessment runs AFTER the graph
 * transaction COMMITS, with NO transaction open across the billed call, and its findings are
 * persisted in the second transaction — so a contradiction no longer refuses an ingest.
 *
 * ## What each case is the evidence for
 *
 * - the transaction counter is the point of the whole refactor: the engine's `fetch` observes how
 *   many transactions the runner had open AT THAT MOMENT, and the answer must be zero. Without it
 *   "the vendor is called outside a transaction" would be a claim about the source order.
 * - a clean diff is `assessed` with zero findings and no row, which is a different fact from
 *   `not-assessed` and must not be reported as the same one.
 * - a contradiction is a `HIGH` finding, persisted once, with the `ev1:` evidence fingerprint.
 * - a failing vendor is `not-assessed` with its reason, the document is committed anyway, and NO
 *   row is written: a failed assessment must never present as zero findings.
 * - a repeated compile moves `runs` to 2 and leaves `first_seen_at` alone.
 *
 * ## Why the runtime is built from the environment with an injected transport
 *
 * `contradictionRuntime(env, fetchImpl)` is the production door: it asks the environment both
 * questions and builds the REAL HTTP adapter, which is what composes, sends and parses the request.
 * Only the socket is replaced, so "the call happened" and "the call happened outside a transaction"
 * are observations about production code rather than about a double.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env["EXTRACTION_PROVIDER"] = "gateway";
  process.env["EMBEDDING_PROVIDER"] = "gateway";
  process.env["GATEWAY_URL"] = "https://gateway.invalid/v1";
  process.env["GATEWAY_API_KEY"] = "test-key-not-a-credential";
  process.env["EMBEDDING_MODEL"] = "hf:nomic-ai/nomic-embed-text-v1.5";
  process.env["EMBEDDING_DIM"] = "768";
  process.env["EXTRACTION_MODEL"] = "hf:deepseek-ai/DeepSeek-V4.1-Flash-1017";
  delete process.env["TYPESAFE_API_KEY"];
});

import request from "supertest";
import express from "express";
import type { Express, NextFunction, Request, Response } from "express";
import { sql } from "drizzle-orm";

import { contradictionAnswer } from "../../core/contradiction/contradiction-test-fixtures.js";
import { loadStackCatalog } from "../../core/catalog/stack-catalog.js";
import {
  installFetchStub,
  jsonResponse,
  setToolResponse,
  uninstallFetchStub,
} from "../../core/extraction-harness.js";
import type { JevFetch } from "../../core/jev/client.js";
import { JEV_SYSTEM_ONE_PATH } from "../../core/jev/types.js";
import { bindCallerStack } from "../../core/stack_resolver.js";
import { contradictionRuntime } from "../../core/lint/contradiction-runtime.js";
import type { ContradictionRuntime } from "../../core/lint/contradiction-runtime.js";
import { readContradictionFindings } from "../../core/lint/contradiction-store.js";
import type { StoredContradictionFinding } from "../../core/lint/contradiction-store.js";
import { readStackFindings } from "../../core/lint/findings-on-transaction.js";
import { createRequireApiKey } from "../../auth.js";
import { parseConfig } from "../../config.js";
import { createRequestTransactionWrapper, createTransactionRunner } from "../../db.js";
import type { Database } from "../../db.js";
import { createIngestRouter } from "../ingest.js";
import type { IngestRouterDependencies } from "../ingest.js";
import { compileChunks } from "./compile-chunks.js";
import type { CompileChunk, CompiledChunks, TransactionRunner } from "./compile-chunks.js";
import { findDocument } from "./request.js";
import type { IngestParams } from "./request.js";
import {
  createDocument,
  createStack,
  database,
  deleteFixtureRows,
  ingestUrl,
  skipReason,
  useDomainPrefix,
} from "../ingest-harness.js";

useDomainPrefix("contradiction-assessment");

/** The prose of the document every case compiles. */
const BODY = "El runbook cita la política de retención y también la política de borrado.";

/** What the extraction model answers: two `cita` edges leaving the same subject — one candidate. */
const TWO_EDGES = {
  triplets: [
    {
      subject: { type: "document", name: "runbook" },
      relation: { type: "cita" },
      object: { type: "policy", name: "política de retención" },
    },
    {
      subject: { type: "document", name: "runbook" },
      relation: { type: "cita" },
      object: { type: "policy", name: "política de borrado" },
    },
  ],
  entities: [],
};

/** One `cita` edge: a diff with no colliding pair, so the engine has nothing to ask about. */
const ONE_EDGE = { triplets: [TWO_EDGES.triplets[0]], entities: [] };

/** What one compile produced, or the error the seam raised. */
type CompileOutcome = CompiledChunks<{ readonly done: true }> | Error;

/** A credential-shaped value that is not a credential; nothing here spends it. */
const CREDENTIAL = "test-key-not-a-credential";

/** The document every case compiles, and the Stack it belongs to. */
interface Seeded {
  readonly stackId: string;
  readonly documentId: string;
}

/** Builds an app with the production transaction shape and no classifier. */
function buildApp(): Express {
  const deps: IngestRouterDependencies = {
    wrap: createRequestTransactionWrapper(database()),
    apiKey: createRequireApiKey(parseConfig({ AKS_API_KEY: "" })),
    run: createTransactionRunner(database()),
    decisions: () => undefined,
  };
  const app = express();
  app.use(express.json({ strict: false }));
  app.use(createIngestRouter(deps));
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ name: error.name, message: error.message });
  });
  return app;
}

/** One document's stored chunks, exactly as the compile route reads them back. */
async function storedChunks(
  tx: Database,
  stackId: string,
  documentId: string,
): Promise<readonly CompileChunk[]> {
  await bindCallerStack(tx, stackId, null);
  const rows = await tx.execute<{
    document_id: string;
    stack_id: string;
    chunk_index: number;
    content: string;
  }>(sql`
    select document_id, stack_id, chunk_index, content
    from document_chunks
    where document_id = ${documentId} and stack_id = ${stackId}
    order by chunk_index
  `);
  return rows.map((row) => ({
    documentId: row.document_id,
    stackId: row.stack_id,
    chunkIndex: row.chunk_index,
    content: row.content,
  }));
}

/** Ingests one document, leaving one Stack and one stored chunk set for the compiles below. */
async function seed(): Promise<Seeded> {
  const stackId = await createStack();
  const documentId = await createDocument(stackId, BODY);
  setToolResponse([TWO_EDGES]);
  await request(buildApp()).post(ingestUrl(stackId, documentId)).expect(200);
  uninstallFetchStub();
  installFetchStub();
  return { stackId, documentId };
}

/** The validated request for one seeded document. */
function paramsOf(seeded: Seeded): IngestParams {
  return {
    ok: true,
    stackId: seeded.stackId,
    docId: seeded.documentId,
    synthesizeDescriptions: false,
    ontologyContract: "open",
  };
}

/** Anything the seam answered, as the value the assertions read. */
function asCompiled(outcome: CompileOutcome): CompiledChunks<{ readonly done: true }> {
  if (outcome instanceof Error) throw outcome;
  return outcome;
}

/** What one compile is given besides the seeded document. */
interface CompileOptions {
  readonly runtime?: ContradictionRuntime;
  readonly run?: TransactionRunner;
  readonly answer?: unknown;
}

/** Compiles the seeded document through the seam, with the given engine and runner. */
async function compileOnce(
  seeded: Seeded,
  options: CompileOptions = {},
): Promise<CompileOutcome> {
  const runner = options.run ?? createTransactionRunner(database());
  const answer = options.answer ?? TWO_EDGES;
  const read = await runner(async (tx) => {
    const document = await findDocument(tx, seeded.stackId, seeded.documentId);
    if (document === undefined) throw new Error(`fixture document ${seeded.documentId} vanished`);
    return {
      document,
      chunks: await storedChunks(tx, seeded.stackId, seeded.documentId),
      catalog: await loadStackCatalog(tx, seeded.stackId),
    };
  });
  setToolResponse([answer]);
  return compileChunks({
    chunks: read.chunks,
    input: { document: read.document, catalog: read.catalog, truncated: false },
    params: paramsOf(seeded),
    run: runner,
    readFindings: readStackFindings,
    ...(options.runtime === undefined ? {} : { contradictions: options.runtime }),
    commitWith: () => Promise.resolve({ done: true } as const),
  }).catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
}

/** The engine's runtime as an enabled deployment builds it: both doors open, transport injected. */
function engineRuntime(fetchImpl: JevFetch): ContradictionRuntime {
  const runtime = contradictionRuntime(
    { LLMWIKI_CONTRADICTION_ENGINE: "1", TYPESAFE_API_KEY: CREDENTIAL },
    fetchImpl,
  );
  if (runtime === undefined) throw new Error("both engine doors are open in this fixture");
  return runtime;
}

/** A transport that records each URL and answers the most severe contradiction. */
function answeringSystemOne(): { readonly urls: string[]; readonly fetchImpl: JevFetch } {
  const urls: string[] = [];
  const fetchImpl: JevFetch = (url) => {
    urls.push(url);
    return Promise.resolve(jsonResponse(contradictionAnswer()));
  };
  return { urls, fetchImpl };
}

/** A runner that records how many transactions are open, and how many it opened in total. */
function countingRunner(inner: TransactionRunner): {
  readonly run: TransactionRunner;
  readonly open: () => number;
  readonly runs: () => number;
} {
  let open = 0;
  let runs = 0;
  const run: TransactionRunner = async (work) => {
    open += 1;
    runs += 1;
    try {
      return await inner(work);
    } finally {
      open -= 1;
    }
  };
  return { run, open: () => open, runs: () => runs };
}

/** The Stack's stored contradiction findings, read through the store's own reader. */
async function storedFindings(
  stackId: string,
): Promise<readonly StoredContradictionFinding[]> {
  const run = createTransactionRunner(database());
  return run((tx) => readContradictionFindings(tx, stackId));
}

/** How many entity and relationship rows the Stack holds, read on a fresh connection. */
async function graphCounts(stackId: string): Promise<{ entities: number; relationships: number }> {
  const run = createTransactionRunner(database());
  return run(async (tx) => {
    await bindCallerStack(tx, stackId, null);
    const rows = await tx.execute<{ entities: number; relationships: number }>(sql`
      select (select count(*)::int from ontology_entities where stack_id = ${stackId}) as entities,
             (select count(*)::int from ontology_relationships where stack_id = ${stackId})
               as relationships
    `);
    const [row] = rows;
    return row ?? { entities: 0, relationships: 0 };
  });
}

beforeEach(async () => {
  await deleteFixtureRows();
  installFetchStub();
});

afterEach(async () => {
  uninstallFetchStub();
  await deleteFixtureRows();
});

describe.skipIf(skipReason !== false)("the billed call happens with no transaction open", () => {
  it("observes zero open transactions at the moment System One is asked", async () => {
    const seeded = await seed();
    const { urls, fetchImpl } = answeringSystemOne();
    const counting = countingRunner(createTransactionRunner(database()));
    const openAtCall: number[] = [];
    const observing: JevFetch = (url, init) => {
      openAtCall.push(counting.open());
      return fetchImpl(url, init);
    };

    const outcome = await compileOnce(seeded, { runtime: engineRuntime(observing), run: counting.run });

    expect(outcome).not.toBeInstanceOf(Error);
    expect(urls).toHaveLength(1);
    expect(urls[0]?.endsWith(JEV_SYSTEM_ONE_PATH)).toBe(true);
    // The assertion this whole refactor exists for.
    expect(openAtCall).toEqual([0]);
    expect(counting.open()).toBe(0);
    // Read stage, tx1 and tx2 — plus exactly ONE short read for the neighbourhood.
    expect(counting.runs()).toBe(4);
  });
});

describe.skipIf(skipReason !== false)("a diff with no colliding pair is assessed and clears", () => {
  it("reports a diff with no colliding pair as assessed, with no finding and no row", async () => {
    const seeded = await seed();
    const { urls, fetchImpl } = answeringSystemOne();

    const compiled = asCompiled(
      await compileOnce(seeded, { runtime: engineRuntime(fetchImpl), answer: ONE_EDGE }),
    );

    expect(compiled.contradictions).toEqual({
      kind: "assessed",
      findings: [],
      persisted: 0,
      truncated: 0,
    });
    // Retrieval found no pair, so nothing was billed: "clean" costs nothing.
    expect(urls).toEqual([]);
    expect(await storedFindings(seeded.stackId)).toEqual([]);
  });
});

describe.skipIf(skipReason !== false)("a contradiction is reported as a HIGH finding and persisted", () => {
it("reports the contradiction as a HIGH finding and persists it in the second transaction", async () => {
    const seeded = await seed();
    const { fetchImpl } = answeringSystemOne();

    const compiled = asCompiled(await compileOnce(seeded, { runtime: engineRuntime(fetchImpl) }));
    const contradiction = compiled.contradictions;
    if (contradiction.kind !== "assessed") throw new Error("the engine ran, so this is assessed");

    expect(contradiction.findings).toHaveLength(1);
    expect(contradiction.persisted).toBe(1);
    expect(contradiction.findings[0]?.threat).toBe("HIGH");
    // The document LANDED: a contradiction no longer refuses an ingest.
    expect(compiled.verdict).toMatchObject({
      kind: "evaluated",
      verdict: { decision: "proceed", causes: [] },
    });
    const rows = await storedFindings(seeded.stackId);
    expect(rows.map((row) => [row.rule, row.threat, row.tier, row.runs])).toEqual([
      ["kg.semantic-contradiction", "HIGH", "provider-judgement", 1],
    ]);
    expect(rows[0]?.findingId).toBe(contradiction.findings[0]?.id);
    expect(rows[0]?.evidenceFingerprint).toMatch(/^ev1:/);
  });
});

describe.skipIf(skipReason !== false)("a failing vendor is reported and fabricates nothing", () => {
it("reports a failing vendor as not-assessed, keeps the committed graph, writes no row", async () => {
    const seeded = await seed();
    let committedRelationshipsAtFailure = 0;
    const failing: JevFetch = async () => {
      // The failure happens AFTER the commit: a separate connection already sees the edges.
      committedRelationshipsAtFailure = (await graphCounts(seeded.stackId)).relationships;
      throw new Error("vendor unreachable");
    };

    const compiled = asCompiled(await compileOnce(seeded, { runtime: engineRuntime(failing) }));
    const contradiction = compiled.contradictions;
    if (contradiction.kind !== "not-assessed") throw new Error("the assessment failed");

    expect(contradiction.reason).toBe("assessment-failed");
    expect(contradiction.detail).toContain("vendor unreachable");
    expect(committedRelationshipsAtFailure).toBeGreaterThan(0);
    // Nothing is fabricated and nothing is stored for a failure.
    expect(await storedFindings(seeded.stackId)).toEqual([]);
  });
});

describe.skipIf(skipReason !== false)("an unconfigured engine is reported without work or spend", () => {
it("reports an unconfigured engine without a transaction or a request", async () => {
    const seeded = await seed();
    const { urls } = answeringSystemOne();
    const counting = countingRunner(createTransactionRunner(database()));

    const compiled = asCompiled(await compileOnce(seeded, { run: counting.run }));

    expect(compiled.contradictions).toEqual({
      kind: "not-assessed",
      reason: "engine-unconfigured",
    });
    expect(urls).toEqual([]);
    // Read stage, tx1 and tx2 — and NO transaction for an assessment nobody asked for.
    expect(counting.runs()).toBe(3);
    expect(await storedFindings(seeded.stackId)).toEqual([]);
  });
});

describe.skipIf(skipReason !== false)("a ceiling that admitted nothing is reported, never a clean graph", () => {
  it("reports a ceiling that admitted nothing as not-assessed, never as a clean graph", async () => {
    const seeded = await seed();
    const { urls, fetchImpl } = answeringSystemOne();
    const configured = engineRuntime(fetchImpl);
    const starved: ContradictionRuntime = {
      ...configured,
      config: { ...configured.config, maxPairs: 0 },
    };

    const compiled = asCompiled(await compileOnce(seeded, { runtime: starved }));
    const contradiction = compiled.contradictions;
    if (contradiction.kind !== "not-assessed") throw new Error("nothing was admitted");

    expect(contradiction.reason).toBe("budget-exhausted");
    expect(contradiction.detail).toContain("maxPairs 0");
    expect(urls).toEqual([]);
    expect(await storedFindings(seeded.stackId)).toEqual([]);
  });
});

describe.skipIf(skipReason !== false)("a repeated assessment stores one row and counts the runs", () => {
  it("keeps first_seen_at, moves runs to 2 and keeps one row for the same contradiction", async () => {
    const seeded = await seed();
    const { fetchImpl } = answeringSystemOne();
    const runtime = engineRuntime(fetchImpl);

    const first = asCompiled(await compileOnce(seeded, { runtime }));
    const [firstRow] = await storedFindings(seeded.stackId);
    const second = asCompiled(await compileOnce(seeded, { runtime }));
    const rows = await storedFindings(seeded.stackId);

    expect(first.contradictions.kind).toBe("assessed");
    expect(second.contradictions.kind).toBe("assessed");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.runs).toBe(2);
    expect(rows[0]?.firstSeenAt).toBe(firstRow?.firstSeenAt);
    expect(rows[0]?.findingId).toBe(firstRow?.findingId);
  });
});
