/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-verdict-refusal.test.ts
 * @description S1 and S2: a compile whose Stack's lint verdict is `review` is refused, and the
 * refusal is proved against the database rather than against the exception it raised.
 *
 * WHY THIS FILE EXISTS. `core/lint/lint-stack.ts:86-114` records that the verdict was
 * computed and not enforced, because the compile seam committed the candidate rows
 * (`prepareIngest`) before anything could judge them — so a refusal at `finishCompile`
 * would have left committed rows behind while telling the caller nothing had landed. That
 * block now records the order that moved instead, and that is why the enforcement is proved
 * HERE, at the level a caller can observe:
 *
 * 1. the refusal is the status and the `detail` envelope this router already uses;
 * 2. the `detail` names the finding that refused it, by id, by rule and by message, so the
 *    caller learns what to fix instead of being told "no";
 * 3. `stackFingerprint` comes back byte-identical: no entity, no relationship, no chunk
 *    mutation, no evidence row, no ledger entry and no audit change;
 * 4. the spend is MEASURED rather than assumed: a refusal now happens after the compile's own
 *    extraction, so it has paid one chat request per chunk, and no embedding call — the half a
 *    fingerprint alone cannot show. (It used to assert zero of both, which was true only while
 *    the gate read the stored graph ahead of the provider stage; the gate now judges what the
 *    compile produced, and the number moved with the order.);
 * 5. the counters a LATER compile reports are the counters of a first run, so nothing the
 *    refused run might have written is in the Stack for them to count.
 *
 * ## How a `review` verdict is reachable at all
 *
 * No shipped KG rule declares a `HIGH` threat (`lint-stack.ts:103-107`), so the blocking tier
 * is only reachable from a fixture. The route's `findings` dependency is that seam: the
 * production default is `lintKgStack`'s own findings, and the fixture below replaces the
 * READ, never the enforcement — the accepted-filter and the verdict refold run below the port
 * for every run. The last cases run with NO seam at all, which is what keeps the production
 * read and the ordinary success path inside this proof.
 *
 * ## What this fixture cannot see, and where that is proved instead
 *
 * This reader answers the same list whatever transaction it is handed, so it proves the refusal
 * PAYLOAD and the ROLLBACK but not that the gate read the rows the compile wrote.
 * `compile-lint-after-graph.test.ts` is that proof: its reader lints the caller's transaction, so a
 * gate on a snapshot of its own could not see the finding that refuses there.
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
import { IngestBlockedByVerdict, refuseUnlessClear } from "./verdict-gate.js";
import type { FindingReader, StackVerdict, VerdictOutcome } from "./verdict-gate.js";
import { withFixtureTenant } from "../fixture-tenant.js";

useDomainPrefix("verdict");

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

/**
 * The finding that blocks the ingest, in the shape a rule answers plus the id the report
 * stamps. A `HIGH` threat and nothing else is what makes it a cause: the verdict's own
 * classifier reads the threat, not the severity.
 */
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

/** The findings that refuse: one blocking cause, and nothing else. */
const REVIEW_FINDINGS: readonly KgIdentifiedFinding[] = [BLOCKING_FINDING];

/** The findings of a Stack with nothing wrong in it. */
const PROCEED_FINDINGS: readonly KgIdentifiedFinding[] = [];

/** The third decision, which no fold over findings produces: a human already ruled. */
const DISMISS_VERDICT: StackVerdict = { decision: "dismiss", causes: [] };

/**
 * The ontology the MEDIUM-tier case declares: valid, and naming nothing this graph holds.
 *
 * That mismatch is the point. Every stored type is then UNDECLARED, which is A8's `warning`
 * direction — a real rule, on real rows, at the tier that must never block.
 */
const DECLARED_ONTOLOGY = {
  entityTypes: ["SYSTEM"],
  relationshipTypes: ["OWNS"],
  relationships: [{ type: "OWNS", domains: ["SYSTEM"], ranges: ["SYSTEM"] }],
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
 * A reader that answers one fixture finding list, whatever transaction it is handed.
 *
 * It does not touch `tx`, and that is the point: the seam replaces the READ so the fixture
 * needs no graph. The tenant binding, the transaction, the accepted-filter and the refold
 * still happen above it, on the real runner, so the wiring under test is the production one.
 *
 * @param findings - The findings every compile in the suite is handed.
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
 * Emptied AFTER the ingest so {@link toolCalls} and {@link embeddingCalls} read the
 * COMPILE's spend as an absolute rather than as a difference the ingest phase contributed to.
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

beforeEach(async () => {
  await deleteFixtureRows();
  installFetchStub();
});

/**
 * Stores a declaration on one Stack, the way the index writes that column.
 *
 * `JSON.stringify(...)::jsonb` and not a bare object: a driver that double-encodes hands
 * the column a jsonb STRING, which violates the shape check rather than the syntax one.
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
 * The REAL lint of one Stack, read on a bound transaction.
 *
 * Read here rather than through the route on purpose: the case below has to prove that the
 * graph it compiled CARRIES findings, so that the ingest succeeding is evidence about a
 * graph with something to block on rather than about an empty one.
 *
 * @param stackId - The Stack to lint.
 * @returns The findings those stored rows produce.
 */
async function realFindings(stackId: string): Promise<readonly KgIdentifiedFinding[]> {
  const lint = await withFixtureTenant(database(), { stackId }, (tx) =>
    lintKgStack(tx, stackId),
  );
  return lint.findings;
}

afterEach(async () => {
  uninstallFetchStub();
  await deleteFixtureRows();
});

describe.skipIf(skipReason !== false)("a review verdict refuses and leaves the graph unwritten (S1)", () => {
  it("answers the router's own refusal envelope naming the finding, and writes nothing", async () => {
    const app = buildApp(findingsReturning(REVIEW_FINDINGS));
    const world = await ingested(app, BODY);
    const before = await stackFingerprint(world.stackId);
    // The world a refusal must leave alone is a real one: the ingest stored chunks.
    expect(before.chunks).toBeGreaterThan(0);
    expect(before.entities).toBe(0);

    const response = await request(app)
      .post(compileUrl(world.stackId, world.documentId))
      .expect(409);

    // The envelope every other refusal in this router uses: one `detail` string, no array.
    expect(Object.keys(response.body)).toEqual(["detail"]);
    // A refusal a caller cannot act on is the dead end the payload exists to prevent, so the
    // sentence names the finding by id, by rule and by message.
    expect(response.body.detail).toContain(BLOCKING_FINDING.id);
    expect(response.body.detail).toContain(BLOCKING_FINDING.rule);
    expect(response.body.detail).toContain(BLOCKING_FINDING.message);
    // A refusal has to say what to DO with the id it just gave: the two resolutions this
    // system has are the acceptance store and the graph edit behind it.
    expect(response.body.detail).toContain(BLOCKING_FINDING.subject);
    expect(response.body.detail).toContain("accept_finding");
    expect(response.body.detail).toMatch(/fix the graph/);

    // The whole stored state, content included: no entity, no relationship, no chunk
    // mutation, no evidence row, no ledger entry and no audit change.
    expect(await stackFingerprint(world.stackId)).toEqual(before);
    // The spend this refusal really carries, stated as a number: the extraction runs before the
    // gate can judge what it produced, so one chat request per chunk was paid and the graph write
    // was rolled back. It used to be zero of each, and that is the cost of the new order — measured
    // here rather than absorbed silently.
    expect(toolCalls()).toBe(before.chunks);
    expect(toolCalls()).toBeGreaterThan(0);
    // A compile embeds nothing, so the refusal still spends nothing on the embedding side.
    expect(embeddingCalls()).toBe(0);
  });
});

describe.skipIf(skipReason !== false)("the counters a later compile sees are untouched (S2)", () => {
  it("reports a first run's counters, then compiles the document once the verdict proceeds", async () => {
    const refusing = buildApp(findingsReturning(REVIEW_FINDINGS));
    const world = await ingested(refusing, BODY);
    const before = await stackFingerprint(world.stackId);

    await request(refusing).post(compileUrl(world.stackId, world.documentId)).expect(409);
    // Nothing the refused run could have written is available to be counted.
    expect(await stackFingerprint(world.stackId)).toEqual(before);

    // The SAME document, compiled by a run the verdict lets through.
    const admitting = buildApp(findingsReturning(PROCEED_FINDINGS));
    setToolResponse([ANSWER]);
    const admitted = await request(admitting)
      .post(compileUrl(world.stackId, world.documentId))
      .expect(200);

    // The counters a caller reads are the counters of a first compile: the Stack holds the
    // rows this run wrote and none of the rows the refused run never wrote.
    expect(admitted.body.entities_extracted).toBe(3);
    expect(admitted.body.entities_in_stack).toBe(admitted.body.entities_extracted);
    expect(admitted.body.relationships_written).toBe(1);
    expect(admitted.body.relationships_in_stack).toBe(admitted.body.relationships_written);
    const after = await stackFingerprint(world.stackId);
    expect(after.entities).toBe(admitted.body.entities_in_stack);
    expect(after.relationships).toBe(admitted.body.relationships_in_stack);
  });
});

describe.skipIf(skipReason !== false)("an ordinary compile still succeeds (S1)", () => {
  it("runs the production verdict read and compiles a document whose verdict proceeds", async () => {
    // NO injected reader: the default is `lintKgStack`'s own verdict, so this case is the
    // production wiring and the previous behaviour in one.
    const app = buildApp();
    const world = await ingested(app, BODY);
    setToolResponse([ANSWER]);

    const response = await request(app)
      .post(compileUrl(world.stackId, world.documentId))
      .expect(200);

    expect(response.body).toMatchObject({
      document_id: world.documentId,
      relationships_extracted: 1,
      relationships_written: 1,
    });
    expect(toolCalls()).toBeGreaterThan(0);
    const after = await stackFingerprint(world.stackId);
    expect(after.entities).toBe(response.body.entities_in_stack);
    expect(after.relationships).toBe(response.body.relationships_in_stack);
  });
});

describe.skipIf(skipReason !== false)("only a HIGH threat blocks: MEDIUM findings ingest (S1)", () => {
  it("writes every row of a document compiled over a graph carrying real MEDIUM findings", async () => {
    // NO injected reader: this case is the production path end to end, which is the path the
    // worst regression in this unit would break — no shipped KG rule emits `HIGH`, so a gate
    // that blocked `MEDIUM` would block every document in every deployment.
    const app = buildApp();
    const stackId = await createStack();
    const first = await createDocument(stackId, BODY);
    await request(app).post(ingestUrl(stackId, first)).expect(200);

    // A declaration naming nothing this graph stores, and then the compile that writes the
    // rows it disagrees with.
    await declareOntology(stackId);
    setToolResponse([ANSWER]);
    await request(app).post(compileUrl(stackId, first)).expect(200);

    // The graph now carries REAL findings from REAL rules — A8's `warning` direction over
    // stored types the declaration never names. None is `HIGH`, and at least one is `MEDIUM`,
    // so the case below cannot pass by having nothing to block on.
    const findings = await realFindings(stackId);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.map((finding) => threatOf(finding))).toContain("MEDIUM");
    expect(findings.filter((finding) => threatOf(finding) === "HIGH")).toEqual([]);

    // A second document, whose entity names share none with the first, compiled over THAT
    // graph: the gate lets it through and the rows land.
    const second = await createDocument(stackId, SECOND_BODY);
    await request(app).post(ingestUrl(stackId, second)).expect(200);
    const before = await stackFingerprint(stackId);
    setToolResponse([SECOND_ANSWER]);
    const admitted = await request(app).post(compileUrl(stackId, second)).expect(200);

    // The fingerprint moves in the SUCCESS direction, which is what makes this a proof that
    // `MEDIUM` did not block rather than a proof that nothing happened.
    const after = await stackFingerprint(stackId);
    expect(admitted.body.entities_extracted).toBe(3);
    expect(after.entities).toBe(before.entities + admitted.body.entities_extracted);
    expect(after.relationships).toBe(before.relationships + admitted.body.relationships_written);
    expect(after.evidence).toBeGreaterThan(before.evidence);
    expect(after.sourceDocuments).toBeGreaterThan(before.sourceDocuments);
    expect(after.digests.ontology_entities).not.toBe(before.digests.ontology_entities);
  });
});

describe.skipIf(skipReason !== false)("the decisions that are not review do not block (S1)", () => {
  it("lets a dismissed, proceeded or unevaluated Stack past the gate", () => {
    // `dismiss` is a human decision the refold over findings never produces and no findings
    // list can carry, so the guarantee is asserted where the decision is READ rather than
    // through a port that could not express it. `not-evaluated` is the third pass: a Stack whose
    // stored declaration cannot be read has no verdict, and an unevaluated run blocks nothing —
    // while still being reported as unevaluated rather than as a proceed.
    const evaluated = (verdict: StackVerdict): VerdictOutcome => ({ kind: "evaluated", verdict });
    const unreadable: VerdictOutcome = { kind: "not-evaluated", reason: "declaration unparseable" };
    const review: StackVerdict = { decision: "review", causes: [BLOCKING_FINDING] };
    expect(() => refuseUnlessClear(evaluated(DISMISS_VERDICT), "stack-id", "doc-id")).not.toThrow();
    expect(() =>
      refuseUnlessClear(evaluated({ decision: "proceed", causes: [] }), "stack-id", "doc-id"),
    ).not.toThrow();
    expect(() => refuseUnlessClear(unreadable, "stack-id", "doc-id")).not.toThrow();
    // And the one decision that does stop a run still does.
    expect(() => refuseUnlessClear(evaluated(review), "stack-id", "doc-id")).toThrow(
      IngestBlockedByVerdict,
    );
  });
});
