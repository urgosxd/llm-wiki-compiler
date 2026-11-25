/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-lint-after-graph.test.ts
 * @description S1.2, S2, S3 and S5: the gate judges the graph the COMPILE produced, inside the
 * transaction that wrote it, and a `review` verdict rolls that write back.
 *
 * ## Why this file exists beside `compile-verdict-refusal.test.ts`, and what it can prove that one cannot
 *
 * That suite's fixture answers one fixed finding list whatever transaction it is handed. That is
 * the right seam for a gate whose input is the STORED graph, and it is blind to the question here:
 * whether the gate read the rows the compile just wrote. Its reader never looks, so a gate reading
 * an empty pre-compile graph and a gate reading the compiled one answer it identically.
 *
 * The reader below reads THROUGH the transaction it receives — it lints the rows visible on that
 * handle and records how many it saw. That is the whole instrument: before the ordering changed,
 * the gate opened its own transaction and could not see the compile's uncommitted rows at all, so
 * the document was admitted; now the read runs on the transaction the candidate write used, the
 * rows are visible, the finding they create exists, and the document is refused.
 *
 * ## How a blocking verdict is reachable without inventing a rule
 *
 * The reader does not lean on a shipped rule declaring `threat: "HIGH"` (`kg.relationship-cycle`),
 * and inventing a rule of its own is forbidden: it reaches that tier by running the REAL detectors
 * (`readStackFindings` is `lintKgStack`'s own findings) and upgrades the threat of what they
 * report, keeping every field the detectors computed — including the stamped `kgf:` id the
 * refusal names. Nothing is added to production code and no rule is re-implemented: the finding
 * the refusal names is one a real rule produced over rows the real compile wrote.
 *
 * ## What S5 makes visible here, and what it cannot
 *
 * A refusal now happens AFTER a model call, so a refused document has already paid the extraction
 * spend. The cases below report that number instead of hiding it. The termination proof — the same
 * content yielding the same `kgf:` id on the re-run — depends now on the compile being reproducible,
 * and the recording double answers a constant, so what is measured here is stability under a
 * DETERMINISTIC provider. Reproducibility against a stochastic one is not measurable in this
 * environment and is not claimed.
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
import type { Express } from "express";
import { sql } from "drizzle-orm";

import type { KgIdentifiedFinding } from "../../core/lint/findings.js";
import { lintKgStack } from "../../core/lint/lint-stack.js";
import { createRequireApiKey } from "../../auth.js";
import { parseConfig } from "../../config.js";
import { createRequestTransactionWrapper, createTransactionRunner } from "../../db.js";
import { createIngestRouter } from "../ingest.js";
import type { IngestRouterDependencies } from "../ingest.js";
import {
  embeddingCalls,
  installFetchStub,
  setToolResponse,
  toolCalls,
  uninstallFetchStub,
} from "../../core/extraction-harness.js";
import {
  compileUrl,
  createDocument,
  createStack,
  database,
  deleteFixtureRows,
  ingestUrl,
  skipReason,
  stackFingerprint,
  useDomainPrefix,
} from "../ingest-harness.js";
import { readStackFindings, verdictRefusalDetail } from "./verdict-gate.js";
import type { FindingReader } from "./verdict-gate.js";
import { withFixtureTenant } from "../fixture-tenant.js";

useDomainPrefix("lint-order");

/** The prose of a document that yields one relationship and one extra entity. */
const BODY = "El runbook deja sin efecto la política anterior. El coordinador revisa el runbook.";

/** What the extraction model answers for {@link BODY}. */
const ANSWER = {
  triplets: [
    {
      subject: { type: "document", name: "runbook" },
      relation: { type: "deja sin efecto" },
      object: { type: "policy", name: "política anterior" },
    },
  ],
  entities: [{ type: "role", name: "coordinador" }],
};

/** A valid declaration naming nothing the compile writes, so the graph carries real findings. */
const DECLARED_ONTOLOGY = {
  entityTypes: ["SYSTEM"],
  relationshipTypes: ["OWNS"],
  relationships: [{ type: "OWNS", domains: ["SYSTEM"], ranges: ["SYSTEM"] }],
};

/** One finding that blocks whatever graph it is reported over, for the preserve case. */
const BLOCKING_FINDING: KgIdentifiedFinding = {
  rule: "kg.contradiction",
  severity: "error",
  tier: "deterministic",
  class: "relationship",
  subject: "runbook|deja sin efecto|política anterior",
  message: "Two stored documents assert predicates that contradict each other on this pair.",
  engine: "deterministic",
  assumption: "closed-world",
  threat: "HIGH",
  id: "kgf:0123456789abcdef",
};

/**
 * The one rule whose findings can only exist once a compile has written entity rows.
 *
 * Every other rule this graph triggers fires on the DECLARATION (a type the graph does not use),
 * which is present before the compile runs. Escalating those would make the fixture refuse over a
 * pre-existing state and prove nothing about ordering, so the escalation is aimed here: before the
 * compile there is no entity row to be an orphan, and after it there is.
 */
const COMPILE_CREATED_RULE = "kg.orphan-entity";

/** What the gate saw on the transaction it was handed, recorded for the assertions below. */
interface GateSight {
  /** How many entity rows were visible on that transaction: 0 means it read the pre-compile graph. */
  entitiesOnGateTransaction: number;
  /** The ids of the findings the compile's own rows created, as the real report stamped them. */
  ids: readonly string[];
}

/**
 * A reader that lints the rows visible on the CALLER's transaction and escalates their threat.
 *
 * The escalation is the fixture's; `kg.relationship-cycle` (`core/lint/graph-cycles.ts`) declares
 * `HIGH` via `lintKgStack`, and only an explicit `threat` write reaches it — never a `severity`
 * inference. Everything else is the real lint over the compiled rows, so the finding the refusal
 * names — its rule, its subject, its message and its `kgf:` id — is what that rule produced.
 *
 * @param seen - Mutated with what this read observed; the assertions read it back.
 * @returns The injected reader.
 */
function escalatingFindings(seen: GateSight): FindingReader {
  return async (tx, stackId) => {
    const findings = await readStackFindings(tx, stackId);
    const counted = await tx.execute<{ count: number }>(
      sql`select count(*)::int as count from ontology_entities where stack_id = ${stackId}`,
    );
    seen.entitiesOnGateTransaction = counted[0]?.count ?? 0;
    const created = findings.filter((finding) => finding.rule === COMPILE_CREATED_RULE);
    seen.ids = created.map((finding) => finding.id);
    return created.map((finding) => ({ ...finding, threat: "HIGH" as const }));
  };
}

/**
 * A reader that answers one fixed list, whatever transaction it is handed.
 *
 * The same seam `compile-verdict-refusal.test.ts` uses, kept here for the PRESERVE case: a
 * document that was already blocked before its compile still refuses with today's payload.
 *
 * @param findings - The findings every compile in the case is handed.
 * @returns The injected reader.
 */
function findingsReturning(findings: readonly KgIdentifiedFinding[]): FindingReader {
  return () => Promise.resolve(findings);
}

/**
 * Builds an app with the production transaction shape and no classifier.
 *
 * @param findings - The findings reader to inject, or absent for the production one.
 * @returns The app under test.
 */
function buildApp(findings?: FindingReader): Express {
  const deps: IngestRouterDependencies = {
    wrap: createRequestTransactionWrapper(database()),
    apiKey: createRequireApiKey(parseConfig({ AKS_API_KEY: "" })),
    run: createTransactionRunner(database()),
    decisions: () => undefined,
    ...(findings === undefined ? {} : { findings }),
  };
  const app = express();
  app.use(express.json({ strict: false }));
  app.use(createIngestRouter(deps));
  app.use((_req, res) => {
    res.status(404).json({ detail: "Not Found" });
  });
  return app;
}

/**
 * Ingests one document, then empties the recording double.
 *
 * Emptied AFTER the ingest so the counters read the COMPILE's spend as an absolute rather than as
 * a total the ingest phase contributed to.
 *
 * @param app - The app whose ingest route stores the chunks.
 * @param text - The document's prose.
 * @returns The Stack and document the compiled request must name.
 */
async function ingested(
  app: Express,
  text: string,
): Promise<{ stackId: string; documentId: string }> {
  const stackId = await createStack();
  const documentId = await createDocument(stackId, text);
  setToolResponse([ANSWER]);
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  uninstallFetchStub();
  installFetchStub();
  return { stackId, documentId };
}

/**
 * Stores a declaration on one Stack, the way the index writes that column.
 *
 * @param stackId - The Stack to declare an ontology for.
 */
async function declareOntology(stackId: string): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(
      sql`update stacks set ontology = ${JSON.stringify(DECLARED_ONTOLOGY)}::jsonb where id = ${stackId}`,
    ),
  );
}

/**
 * The ids a lint of the COMMITTED graph reports, read on a bound transaction.
 *
 * @param stackId - The Stack to lint.
 * @returns Its findings' stamped ids, in the report's order.
 */
async function committedIds(stackId: string): Promise<readonly string[]> {
  return await withFixtureTenant(database(), { stackId }, async (tx) => {
    const lint = await lintKgStack(tx, stackId);
    return lint.findings.map((finding) => finding.id);
  });
}

/**
 * Words every `kgf:` id carries, so a refusal that named nothing is not mistaken for one that did.
 */
const FINDING_ID = /^kgf:[0-9a-f]{16}$/;

/** Everything a case about a refusal names, gathered once so each case states only its claim. */
interface BlockingWorld {
  readonly app: Express;
  readonly stackId: string;
  readonly documentId: string;
  /** The stored state before the compile: what a refusal must leave byte-identical. */
  readonly before: Awaited<ReturnType<typeof stackFingerprint>>;
  readonly seen: GateSight;
}

/**
 * A world whose compile is what creates the blocking finding.
 *
 * The graph is empty before the compile — `before.entities` is asserted where that matters — and
 * the declaration names nothing the compile writes, so the graph carries several real findings
 * once the candidate rows land. Only the compile-created one is escalated, so nothing in this world
 * blocks until the compile has run.
 *
 * @returns The app, the document, the state before the compile and the gate's own sight.
 */
async function blockingWorld(): Promise<BlockingWorld> {
  const seen: GateSight = { entitiesOnGateTransaction: 0, ids: [] };
  const app = buildApp(escalatingFindings(seen));
  const world = await ingested(app, BODY);
  await declareOntology(world.stackId);
  return {
    app,
    stackId: world.stackId,
    documentId: world.documentId,
    before: await stackFingerprint(world.stackId),
    seen,
  };
}

/**
 * The refusal sentence a given finding earns, built by the production builder.
 *
 * Spelled from the finding's own fields rather than from a literal so the assertion is about the
 * ENVELOPE and the projection being unchanged, not about a copy of the sentence that could drift.
 *
 * @param finding - The blocking finding the verdict named.
 * @param stackId - The Stack the refusal names.
 * @param documentId - The document the refusal names.
 * @returns The `detail` string the refusal must carry.
 */
function expectedDetail(
  finding: KgIdentifiedFinding,
  stackId: string,
  documentId: string,
): string {
  return verdictRefusalDetail(
    [
      {
        findingId: finding.id,
        rule: finding.rule,
        subject: finding.subject,
        message: finding.message,
        threat: "HIGH",
      },
    ],
    stackId,
    documentId,
  );
}

beforeEach(async () => {
  await deleteFixtureRows();
  installFetchStub();
});

afterEach(async () => {
  uninstallFetchStub();
  await deleteFixtureRows();
});

describe.skipIf(skipReason !== false)("the gate judges what the compile wrote (S1.2, S2)", () => {
  it("refuses a document whose compile is what creates the blocking finding", async () => {
    const world = await blockingWorld();
    // Nothing the gate could have judged exists before the compile runs: the graph is empty.
    expect(world.before.entities).toBe(0);
    setToolResponse([ANSWER]);

    const response = await request(world.app)
      .post(compileUrl(world.stackId, world.documentId))
      .expect(409);

    // The gate read the rows the candidate write produced, on the write's own transaction.
    expect(world.seen.entitiesOnGateTransaction).toBeGreaterThan(0);
    // And the finding it refused on is a real one, stamped by the real report over those rows.
    expect(world.seen.ids.length).toBeGreaterThan(0);
    for (const id of world.seen.ids) expect(id).toMatch(FINDING_ID);
    // The envelope is the router's, holding one `detail` string and no array.
    expect(Object.keys(response.body)).toEqual(["detail"]);
    expect(response.body.detail).toContain(world.seen.ids[0]);
    expect(response.body.detail).toMatch(/accept_finding/);
  });
});

describe.skipIf(skipReason !== false)("a refusal rolls the graph write back (S3)", () => {
  it("leaves document_chunks, the graph tables and entity_source_documents byte-identical", async () => {
    const world = await blockingWorld();
    expect(world.before.chunks).toBeGreaterThan(0);
    setToolResponse([ANSWER]);

    await request(world.app)
      .post(compileUrl(world.stackId, world.documentId))
      .expect(409);

    // The whole stored state, content included: the candidate rows this compile wrote are gone
    // with the transaction, and no chunk, evidence row or ledger entry moved.
    const after = await stackFingerprint(world.stackId);
    expect(after).toEqual(world.before);
    // Named on their own because these are the tables this route writes: a refusal that kept the
    // graph but dropped the contributions, or the reverse, fails on the line that says which.
    expect(after.entities).toBe(world.before.entities);
    expect(after.relationships).toBe(world.before.relationships);
    expect(after.sourceDocuments).toBe(world.before.sourceDocuments);
    expect(after.digests.ontology_entities).toBe(world.before.digests.ontology_entities);
  });
});

describe.skipIf(skipReason !== false)("PRESERVE: a clean document still writes its rows", () => {
  it("compiles over the production read and answers the counters of a first compile", async () => {
    // No injected reader: production read. `kg.relationship-cycle` (`core/lint/graph-cycles.ts`)
    // declares `HIGH` via `lintKgStack`; `threat` explicit, never `severity`; no cycle, rows land.
    const app = buildApp();
    const world = await ingested(app, BODY);
    const before = await stackFingerprint(world.stackId);
    setToolResponse([ANSWER]);

    const response = await request(app)
      .post(compileUrl(world.stackId, world.documentId))
      .expect(200);

    expect(response.body).toMatchObject({
      document_id: world.documentId,
      relationships_extracted: 1,
      relationships_written: 1,
    });
    const after = await stackFingerprint(world.stackId);
    expect(after.entities).toBe(response.body.entities_in_stack);
    expect(after.relationships).toBe(response.body.relationships_in_stack);
    expect(after.sourceDocuments).toBeGreaterThan(before.sourceDocuments);
  });
});

describe.skipIf(skipReason !== false)("PRESERVE: an already-blocked document refuses as before", () => {
  it("answers today's payload byte for byte and writes nothing", async () => {
    const app = buildApp(findingsReturning([BLOCKING_FINDING]));
    const world = await ingested(app, BODY);
    const before = await stackFingerprint(world.stackId);
    setToolResponse([ANSWER]);

    const response = await request(app)
      .post(compileUrl(world.stackId, world.documentId))
      .expect(409);

    const expected = expectedDetail(BLOCKING_FINDING, world.stackId, world.documentId);
    expect(response.body).toEqual({ detail: expected });
    expect(await stackFingerprint(world.stackId)).toEqual(before);
  });
});

describe.skipIf(skipReason !== false)("S5: the extraction a refusal has already paid", () => {
  it("costs one chat request per chunk and no embedding call", async () => {
    const world = await blockingWorld();
    setToolResponse([ANSWER]);

    await request(world.app)
      .post(compileUrl(world.stackId, world.documentId))
      .expect(409);

    // The spend a refusal now carries, as a number: the extraction ran before the gate could
    // judge it, one request per stored chunk.
    expect(toolCalls()).toBe(world.before.chunks);
    expect(embeddingCalls()).toBe(0);
  });
});

describe.skipIf(skipReason !== false)("S5: the ids a refusal names", () => {
  it("names the same ids when the same document is refused a second time", async () => {
    const world = await blockingWorld();
    setToolResponse([ANSWER]);
    const first = await request(world.app)
      .post(compileUrl(world.stackId, world.documentId))
      .expect(409);
    const firstIds = [...world.seen.ids];

    // The rollback wrote nothing and the recording double answers the same extraction, so the
    // re-run lints the same rows the first attempt did and names the same ids in the same payload.
    setToolResponse([ANSWER]);
    const second = await request(world.app)
      .post(compileUrl(world.stackId, world.documentId))
      .expect(409);

    expect([...world.seen.ids]).toEqual(firstIds);
    expect(second.body).toEqual(first.body);
    expect(world.seen.entitiesOnGateTransaction).toBeGreaterThan(0);
  });

  it("produces identical ids over one identical committed state", async () => {
    const app = buildApp();
    const world = await ingested(app, BODY);
    await declareOntology(world.stackId);
    setToolResponse([ANSWER]);
    await request(app).post(compileUrl(world.stackId, world.documentId)).expect(200);

    const first = await committedIds(world.stackId);
    const second = await committedIds(world.stackId);

    // The state did not move between the two lints, so neither did the ids: the occurrence counter
    // (`core/lint/finding-id.ts`) is a function of the report's own order over the same rows.
    expect(first.length).toBeGreaterThan(0);
    expect(second).toEqual(first);
  });
});
