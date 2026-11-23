/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-verdict-escape.test.ts
 * @description S3 and S4: the refusal must terminate. A `HIGH` finding blocks an ingest, the
 * human records an acceptance for that finding id, and re-running the SAME document over the SAME
 * graph ingests it — because the gate consults `kg_finding_acceptances`, not because a fixture
 * said so.
 *
 * ## Why the findings are REAL and only their THREAT is annotated
 *
 * `deriveFindingId` (`core/lint/finding-id.ts:82-86`) hashes `[stackId, rule, class, subject,
 * message, occurrence]` and never severity, tier or threat. A hand-built id would therefore prove
 * nothing: it would be an id the store accepted because the test wrote it, and the acceptance
 * would match a finding the lint never produced. So the graph here is a real one with real
 * `kg.type-undeclared` findings, and the fixture changes ONE field — `threat` — on a finding the
 * lint already stamped. The id stays the id of the content.
 *
 * ## What this proves, and what it does not
 *
 * It proves the GATE↔STORE loop: the gate reads the Stack's acceptances, filters the findings it
 * was handed, refolds the verdict over what survives, and admits the run. It does NOT exercise
 * `accept_finding`'s own acceptance policy (`subject_ambiguous`, recorded as precondition P1 in
 * `odd/tasks/kg-ingest-enforcement.md`), because the acceptance here is written through the store
 * contract (`recordAcceptance`) rather than through that tool.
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

import { threatOf } from "@repo/foundation";

import { lintKgStack } from "../../core/lint/lint-stack.js";
import { recordAcceptance } from "../../core/lint/finding-acceptances.js";
import { createRequireApiKey } from "../../auth.js";
import { parseConfig } from "../../config.js";
import { createRequestTransactionWrapper, createTransactionRunner } from "../../db.js";
import { createIngestRouter } from "../ingest.js";
import type { IngestRouterDependencies } from "../ingest.js";
import {
  installFetchStub,
  setToolResponse,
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
import type { FindingReader } from "./verdict-gate.js";
import { withFixtureTenant } from "../fixture-tenant.js";

useDomainPrefix("escape");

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

/** A second document's prose, whose entities share no name with {@link BODY}'s. */
const SECOND_BODY = "El informe deja sin efecto la norma anterior. El auditor revisa el informe.";

/** What the extraction model answers for {@link SECOND_BODY}. */
const SECOND_ANSWER = {
  triplets: [
    {
      subject: { type: "document", name: "informe" },
      relation: { type: "deja sin efecto" },
      object: { type: "policy", name: "norma anterior" },
    },
  ],
  entities: [{ type: "role", name: "auditor" }],
};

/**
 * The ontology the fixture declares: valid, and naming nothing this graph holds.
 *
 * That mismatch is the point — every stored type is then UNDECLARED, which is A8's `warning`
 * direction. The findings are real rules over real rows; only their threat is annotated.
 */
const DECLARED_ONTOLOGY = {
  entityTypes: ["SYSTEM"],
  relationshipTypes: ["OWNS"],
  relationships: [{ type: "OWNS", domains: ["SYSTEM"], ranges: ["SYSTEM"] }],
};

/** The finding id the fixture promotes to `HIGH`, set once the graph has produced findings. */
interface Promotion {
  id: string | undefined;
}

/**
 * A reader that supplies the REAL findings of the Stack it is handed, with exactly one of them
 * annotated `HIGH`.
 *
 * The lint runs through `tx`, so the ids are the ones `stampFindingIds` derived from stored
 * content. The annotation is applied at read time, which is also why the setup compiles below are
 * unaffected: until {@link Promotion.id} is set, nothing is promoted.
 *
 * The acceptance filter and the refold are NOT here: they run below the port, on every run,
 * which is what makes this a proof about production code rather than about the fixture.
 *
 * @param promotion - Which finding, by real id, carries the `HIGH` threat.
 * @returns The injected reader.
 */
function promotingFindings(promotion: Promotion): FindingReader {
  return async (tx, stackId) => {
    const lint = await lintKgStack(tx, stackId);
    const target = promotion.id;
    if (target === undefined) return lint.findings;
    return lint.findings.map((finding) =>
      finding.id === target ? { ...finding, threat: "HIGH" as const } : finding,
    );
  };
}

/**
 * Builds an app with the production transaction shape and no classifier.
 *
 * @param readings - The findings reader to inject, or absent for the production one.
 * @returns The app under test.
 */
function buildApp(readings?: FindingReader): Express {
  const deps: IngestRouterDependencies = {
    wrap: createRequestTransactionWrapper(database()),
    apiKey: createRequireApiKey(parseConfig({ AKS_API_KEY: "" })),
    run: createTransactionRunner(database()),
    decisions: () => undefined,
    ...(readings === undefined ? {} : { findings: readings }),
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
 * Empties the recording double, so the next case reads its own spend.
 */
function resetStub(): void {
  uninstallFetchStub();
  installFetchStub();
}

/**
 * Ingests one document and empties the recording double afterwards.
 *
 * @param app - The app whose ingest route stores the chunks.
 * @param stackId - The Stack the document belongs to.
 * @param text - The document's prose.
 * @returns The document's id.
 */
async function ingested(app: Express, stackId: string, text: string): Promise<string> {
  const documentId = await createDocument(stackId, text);
  setToolResponse([ANSWER]);
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  resetStub();
  return documentId;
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
 * Compiles one document and empties the recording double afterwards.
 *
 * @param app - The app under test.
 * @param stackId - The Stack the document belongs to.
 * @param documentId - The document to compile.
 * @param answer - What the extraction model answers for it.
 * @returns The response, whatever its status.
 */
async function compiled(
  app: Express,
  stackId: string,
  documentId: string,
  answer: unknown,
): Promise<request.Response> {
  setToolResponse([answer]);
  const response = await request(app).post(compileUrl(stackId, documentId));
  resetStub();
  return response;
}

/**
 * Builds the graph every case starts from: real rows, real findings, and one promoted finding.
 *
 * The first document is ingested, a declaration naming nothing it stores is written, and the
 * document is compiled — which writes the rows the declaration disagrees with and leaves the
 * Stack carrying REAL `kg.type-undeclared` findings. The second document is ingested but not yet
 * compiled, so it is a document the gate can refuse.
 *
 * @param app - The app under test.
 * @returns The Stack, the uncompiled document, and the promotion to fill in.
 */
async function graphWithFindings(
  app: Express,
): Promise<{ stackId: string; documentId: string; promotion: Promotion }> {
  const stackId = await createStack();
  const seed = await ingested(app, stackId, BODY);
  await declareOntology(stackId);
  await compiled(app, stackId, seed, ANSWER);
  const lint = await withFixtureTenant(database(), { stackId }, (tx) => lintKgStack(tx, stackId));
  const blocking = lint.findings.filter((finding) => threatOf(finding) === "MEDIUM");
  expect(blocking.length).toBeGreaterThan(0);
  expect(lint.findings.filter((finding) => threatOf(finding) === "HIGH")).toEqual([]);
  const documentId = await ingested(app, stackId, SECOND_BODY);
  return { stackId, documentId, promotion: { id: blocking[0]?.id } };
}

/**
 * The finding id the refusal named, read out of the `detail` sentence.
 *
 * @param detail - The refusal's detail string.
 * @returns The first `kgf:` id it mentions.
 */
function namedFindingId(detail: string): string {
  return /kgf:[0-9a-f]{16}/.exec(detail)?.[0] ?? "";
}

beforeEach(async () => {
  await deleteFixtureRows();
  installFetchStub();
});

afterEach(async () => {
  uninstallFetchStub();
  await deleteFixtureRows();
});

/**
 * Refuses one compile and answers the finding id the refusal named.
 *
 * @param app - The app whose gate reads the promoted findings.
 * @param world - The Stack and the document about to be refused.
 * @returns The `kgf:` id out of the refusal's detail sentence.
 */
async function refusedId(
  app: Express,
  world: { stackId: string; documentId: string },
): Promise<string> {
  const refused = await compiled(app, world.stackId, world.documentId, SECOND_ANSWER);
  expect(refused.status).toBe(409);
  return namedFindingId(refused.body.detail);
}

/**
 * The loop S4 is about: refuse, record the acceptance the refusal named, re-compile.
 *
 * @param staging - The app whose gate reads the promoted findings.
 * @param world - The Stack, the document, and the finding id the fixture promotes.
 * @returns The fingerprint before the refusal, and what the re-compile answered.
 */
async function escapeLoop(
  staging: Express,
  world: { stackId: string; documentId: string; promotion: Promotion },
): Promise<{ before: Awaited<ReturnType<typeof stackFingerprint>>; admitted: request.Response }> {
  const before = await stackFingerprint(world.stackId);
  // 1. The refusal, naming the id the lint stamped over real content.
  expect(await refusedId(staging, world)).toBe(world.promotion.id);

  // 2. The human records the decision, through the store contract.
  const accepted = await recordAcceptance(database(), {
    stackId: world.stackId,
    findingId: world.promotion.id ?? "",
    rule: "kg.type-undeclared",
  });
  expect(accepted).toBe(1);

  // 3. The SAME document, over the SAME graph, compiled again.
  return {
    before,
    admitted: await compiled(staging, world.stackId, world.documentId, SECOND_ANSWER),
  };
}

describe.skipIf(skipReason !== false)("the escape terminates (S4)", () => {
  it("ingests the same document once the finding the refusal named is accepted", async () => {
    // The reader is built BEFORE the promotion id exists, and reads it at call time.
    const promotion: Promotion = { id: undefined };
    const staging = buildApp(promotingFindings(promotion));
    const world = await graphWithFindings(staging);
    promotion.id = world.promotion.id;

    const { before, admitted } = await escapeLoop(staging, world);

    // The same document over the same graph now ingests, and its rows land.
    expect(admitted.status).toBe(200);
    const after = await stackFingerprint(world.stackId);
    expect(after.entities).toBe(before.entities + admitted.body.entities_extracted);
    expect(after.relationships).toBeGreaterThan(before.relationships);
  });

  it("does not let another Stack's acceptance unblock this one", async () => {
    const promotion: Promotion = { id: undefined };
    const staging = buildApp(promotingFindings(promotion));
    const world = await graphWithFindings(staging);
    promotion.id = world.promotion.id;
    const elsewhere = await createStack();
    await recordAcceptance(database(), {
      stackId: elsewhere,
      findingId: promotion.id ?? "",
      rule: "kg.type-undeclared",
    });

    const response = await compiled(staging, world.stackId, world.documentId, SECOND_ANSWER);

    // The store is Stack-scoped: the same id, accepted by another Stack, decides nothing here.
    expect(response.status).toBe(409);
  });

  it("still refuses a HIGH nobody accepted", async () => {
    const promotion: Promotion = { id: undefined };
    const staging = buildApp(promotingFindings(promotion));
    const world = await graphWithFindings(staging);
    promotion.id = world.promotion.id;
    const before = await stackFingerprint(world.stackId);

    const response = await compiled(staging, world.stackId, world.documentId, SECOND_ANSWER);

    expect(response.status).toBe(409);
    expect(await stackFingerprint(world.stackId)).toEqual(before);
  });
});

