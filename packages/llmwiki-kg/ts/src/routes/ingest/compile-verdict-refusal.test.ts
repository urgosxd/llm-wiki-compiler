/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-verdict-refusal.test.ts
 * @description S3 and S4: a compile whose Stack's lint verdict is `review` is refused, the finding
 * that refuses it is one the REAL detectors derived over REAL stored rows at the REAL tier, and the
 * only thing separating "refused" from "admitted" over those rows is that tier.
 *
 * WHY THIS FILE EXISTS. `core/lint/lint-stack.ts` records that the verdict was once computed and not
 * enforced, because the compile seam committed the candidate rows (`prepareIngest`) before anything
 * could judge them — so a refusal at `finishCompile` would have left committed rows behind while
 * telling the caller nothing had landed. That block now records the order that moved instead, and
 * that is why the enforcement is proved HERE, at the level a caller can observe:
 *
 * 1. the refusal is the status and the `detail` envelope this router already uses;
 * 2. the `detail` names the finding that refused it, by id, by rule, by tier and by message, so the
 *    caller learns what to fix instead of being told "no";
 * 3. `stackFingerprint` comes back byte-identical: no entity, no relationship, no chunk mutation, no
 *    evidence row, no ledger entry and no audit change;
 * 4. the spend is MEASURED rather than assumed: a refusal happens after the compile's own
 *    extraction, so it has paid one chat request per chunk and no embedding call — the half a
 *    fingerprint alone cannot show.
 *
 * ## Why nothing here is a fabricated finding any more (S3)
 *
 * This suite used to inject a reader that answered one hand-written `KgIdentifiedFinding[]` with
 * `threat: "HIGH"` typed into the literal, because no shipped KG rule emitted the blocking tier and
 * a fixture was the only way to reach it. An assertion raised that way had never passed over real
 * data: it pinned the refusal PAYLOAD while saying nothing about whether a detector could ever
 * produce a blocking cause. `kg.relationship-cycle` is the first production `HIGH`, so the fixture
 * is gone: every blocking finding below is what `detectGraphCycles` derives from rows the compile
 * wrote, at the tier the rule declares, stamped by the one derivation the package has.
 *
 * The world is built in the one order that makes that possible, and the order is the fixture:
 *
 * 1. a document whose extraction answer stores `a→b→c→a` of one relationship type is ingested and
 *    compiled with NO declaration stored, so the rows commit — with the axiom in place the compile
 *    in step 1 would be refused and there would be no committed cycle to judge;
 * 2. the declaration that calls that type acyclic is then written, the way the index writes the
 *    column;
 * 3. a SECOND document is ingested and compiled with NO injected reader, so the production read
 *    lints the whole Stack on the candidate write's transaction, the real detector closes the cycle
 *    over the committed rows, and `HIGH` turns the verdict into `review` → `409`.
 *
 * ## What the chain asserts, and why the id is recomputed rather than trusted
 *
 * The `kgf:` id in the refusal sentence is the resolution token a human submits to `accept_finding`,
 * so a token nobody can reproduce is a dead end. The case therefore re-lints the COMMITTED Stack
 * with the same detector and requires the id it derives to be the id the refusal named — the
 * recomputability claim, measured instead of assumed. The acceptance that follows goes through the
 * real surface (`acceptFinding` in `mcp/accept-finding.ts`) on the fixture database, and the durable
 * row it writes is read back from `kg_finding_acceptances` and from the store's own reader.
 *
 * ## What S4 adds: the tier as the ONLY variable
 *
 * One declaration, one set of edges, one detector, one `kgf:` id — and two adjacent cases that
 * differ in nothing but the tier the finding declares: `HIGH` refuses the second compile, `MEDIUM`
 * admits it and its rows land. The `MEDIUM` half is not a second graph; its reader runs the real
 * detectors and rewrites that one field on the finding they returned (which is why the id, rule,
 * subject and message are still the rule's own), so a compensating change anywhere in the detector
 * would move both halves together and the pair would stop proving anything.
 *
 * ## What this file cannot see, and where that is proved instead
 *
 * The refusal and the admission here are read at the HTTP boundary, which is the level a caller
 * observes; `compile-lint-after-graph.test.ts` proves the complementary fact that the gate reads the
 * rows the compile just wrote, on the write's own transaction. Reproducibility of an id under a
 * STOCHASTIC provider is not measurable here — the recording double answers a constant extraction —
 * and is not claimed.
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

import { lintVerdict, threatOf } from "@repo/foundation";

import { loadAcceptedFindingIds } from "../../core/lint/finding-acceptances.js";
import { stampFindingIds } from "../../core/lint/finding-id.js";
import type { KgIdentifiedFinding } from "../../core/lint/findings.js";
import { cycleFinding } from "../../core/lint/graph-cycles.js";
import { lintKgStack } from "../../core/lint/lint-stack.js";
import { KG_RELATIONSHIP_CYCLE_RULE } from "../../core/rdf/rules.js";
import { createRequireApiKey } from "../../auth.js";
import { parseConfig } from "../../config.js";
import { createRequestTransactionWrapper, createTransactionRunner } from "../../db.js";
import { createIngestRouter } from "../ingest.js";
import type { IngestRouterDependencies } from "../ingest.js";
import { acceptFinding } from "../../mcp/accept-finding.js";
import { lintKg } from "../../mcp/lint-kg.js";
import { payloadOf } from "../../mcp-harness.js";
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
import type { StackFingerprint } from "../ingest-harness.js";
import { IngestBlockedByVerdict, readStackFindings, refuseUnlessClear } from "./verdict-gate.js";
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
 * The prose of the document whose extraction answer stores the three edges of one cycle.
 *
 * The prose is what the ingest phase chunks and embeds; the rows come from {@link CYCLE_ANSWER},
 * because the recording double answers the model on this suite's behalf. It is short on purpose: one
 * chunk, one chat request, and therefore one answer that carries all three edges.
 */
const CYCLE_BODY =
  "El servicio a depende del servicio b. El servicio b depende del servicio c. " +
  "El servicio c depende del servicio a.";

/** The verb the model read. The compile folds it to {@link CYCLE_TYPE} with its own normalisation. */
const CYCLE_VERB = "depende de";

/** The relationship type whose acyclicity the declaration asserts, as the compile stores it. */
const CYCLE_TYPE = "DEPENDE_DE";

/**
 * `a→b→c→a`, as the model states it: three edges of one type, closing on themselves.
 *
 * A `ref` node is not a self-reference, so none of the three is pruned as malformed, and the three
 * endpoints are distinct names, so the entity pass stores three rows rather than one.
 */
const CYCLE_ANSWER = {
  triplets: [
    {
      subject: { type: "service", name: "servicio a" },
      relation: { type: CYCLE_VERB },
      object: { type: "service", name: "servicio b" },
    },
    {
      subject: { type: "service", name: "servicio b" },
      relation: { type: CYCLE_VERB },
      object: { type: "service", name: "servicio c" },
    },
    {
      subject: { type: "service", name: "servicio c" },
      relation: { type: CYCLE_VERB },
      object: { type: "service", name: "servicio a" },
    },
  ],
  entities: [],
};

/**
 * The declaration that makes A10 measurable: it names the type the edges carry, and calls it acyclic.
 *
 * A type declared acyclic has to be a declared relationship type as well (`validateOntology` refuses
 * the declaration otherwise), and the entity type is named because the three service rows carry it —
 * so this declaration leaves the cycle as the Stack's only finding, which is what makes the S4 pair
 * differ in one variable rather than in a list of them.
 */
const CYCLE_ONTOLOGY = {
  entityTypes: ["SERVICE"],
  relationshipTypes: [CYCLE_TYPE],
  acyclicRelationshipTypes: [CYCLE_TYPE],
};

/** The third decision, which no fold over findings produces: a human already ruled. */
const DISMISS_VERDICT: StackVerdict = { decision: "dismiss", causes: [] };

/** The Stack a decision-level finding is stamped for; any canonical id reads the same. */
const DECISION_STACK_ID = "20efd96a-f6e1-4994-8812-65113f8db4db";

/** The document the decision-level refusal names. */
const DECISION_DOCUMENT_ID = "3f2b1c47-8d55-4a3e-9a10-2c6d4e7f8b90";

/** Three entity ids, in the order the edges close the cycle. */
const DECISION_CYCLE = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
] as const;

/** Words every `kgf:` id carries, so a refusal that named nothing is not mistaken for one that did. */
const FINDING_ID = /^kgf:[0-9a-f]{16}$/;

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
 * Empties the recording double, so the next call is answered by its own queued payload.
 */
function resetStub(): void {
  uninstallFetchStub();
  installFetchStub();
}

/**
 * Stores one document's chunks, then empties the recording double.
 *
 * Emptied AFTER the ingest so a later read of {@link toolCalls} is the COMPILE's spend as an
 * absolute rather than as a difference the ingest phase contributed to.
 *
 * @param app - The app whose ingest route stores the chunks.
 * @param stackId - The Stack the document belongs to.
 * @param documentId - The document to chunk.
 * @param answer - The answer the recording double will give the compile that follows.
 */
async function ingested(
  app: Express,
  stackId: string,
  documentId: string,
  answer: unknown,
): Promise<void> {
  setToolResponse([answer]);
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  resetStub();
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
 * Stores a declaration on one Stack, the way the index writes that column.
 *
 * `JSON.stringify(...)::jsonb` and not a bare object: a driver that double-encodes hands the column a
 * jsonb STRING, which violates the shape check rather than the syntax one.
 *
 * @param stackId - The Stack to declare an ontology for.
 * @param ontology - The declaration to store.
 */
async function declareOntology(stackId: string, ontology: unknown): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(
      sql`update stacks set ontology = ${JSON.stringify(ontology)}::jsonb where id = ${stackId}`,
    ),
  );
}

/**
 * The REAL lint of one Stack, read on a bound transaction.
 *
 * Read here rather than through the route on purpose: several cases have to prove that the graph
 * they compiled CARRIES findings, so that an ingest succeeding is evidence about a graph with
 * something to block on rather than about an empty one.
 *
 * @param stackId - The Stack to lint.
 * @returns The findings those stored rows produce, in the report's order.
 */
async function realFindings(stackId: string): Promise<readonly KgIdentifiedFinding[]> {
  const lint = await withFixtureTenant(database(), { stackId }, (tx) => lintKgStack(tx, stackId));
  return lint.findings;
}

/**
 * The one cycle finding the committed Stack's own detector derives.
 *
 * The case has to compare the id a refusal named against an id it derived ITSELF over the rows that
 * are still stored, which is the whole recomputability claim: a token read back out of the response
 * and compared with itself would prove nothing.
 *
 * @param stackId - The Stack to lint.
 * @returns The `kg.relationship-cycle` finding, which the fixture asserts exists before calling.
 */
async function committedCycle(stackId: string): Promise<KgIdentifiedFinding> {
  const cycle = (await realFindings(stackId)).find(
    (finding) => finding.rule === KG_RELATIONSHIP_CYCLE_RULE,
  );
  if (cycle === undefined) {
    throw new Error("the committed Stack reports no cycle, so there is no id to recompute");
  }
  return cycle;
}

/**
 * The finding id a refusal named, read out of its `detail` sentence.
 *
 * @param detail - The refusal's detail string.
 * @returns The first `kgf:` id it mentions, or the empty string when it names none.
 */
function namedFindingId(detail: string): string {
  return /kgf:[0-9a-f]{16}/.exec(detail)?.[0] ?? "";
}

/**
 * The acceptance rows one Stack holds, read straight from the durable store's table.
 *
 * Read with SQL rather than through the store because a case that asked the store whether the store
 * had written something would agree with itself; the store's own reader is asserted beside it.
 *
 * @param stackId - The Stack whose rows are read.
 * @returns The finding id and rule of every stored acceptance, ordered by finding id.
 */
async function storedAcceptances(
  stackId: string,
): Promise<readonly { readonly finding_id: string; readonly rule: string }[]> {
  return await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute<{ finding_id: string; rule: string }>(sql`
      select finding_id, rule
      from kg_finding_acceptances
      where stack_id = ${stackId}
      order by finding_id`),
  );
}

/** What `accept_finding` answers, as this file reads it. */
interface AcceptanceAnswer {
  readonly outcome: string;
  readonly findingId: string;
  readonly rule: string | null;
  readonly reason: string;
  readonly findingCount: number;
  readonly acceptedCount: number;
  readonly message: string;
}

/** What `lint_kg` answers, narrowed to the two facts the drop is observed through. */
interface ServedReport {
  readonly findings: readonly { readonly id: string; readonly rule: string }[];
  readonly verdict: { readonly decision: string };
}

/** One cycle finding, and what the reader served for it. */
interface ServedCycle {
  /** The finding the REAL detector derived on the transaction the compile was judged on. */
  served: KgIdentifiedFinding | undefined;
}

/**
 * The world the drill cases are built on: one Stack whose committed graph holds a real cycle.
 *
 * Built in the only order that leaves a cycle to judge: the edges commit BEFORE the axiom exists, so
 * the compile that seeds the graph is admitted, and the declaration that makes those edges a defect
 * is written afterwards. The second document is ingested but not compiled, so it is a document the
 * gate can be asked about with the cycle already stored.
 */
interface CycleWorld {
  readonly stackId: string;
  /** The SECOND document: the one every case below either refuses or admits. */
  readonly documentId: string;
  /** What the seed compile answered, whose counters the stored rows are compared with. */
  readonly seeded: request.Response;
  /** The stored state before the second compile: what a refusal must leave byte-identical. */
  readonly before: StackFingerprint;
  /**
   * The Stack's chunk count after the SEED document was ingested, so the second document's own
   * chunk count is `before.chunks - chunksAfterSeed` rather than the Stack's total.
   */
  readonly chunksAfterSeed: number;
}

/**
 * Ingest and compile the seeding document, declare the type acyclic, then ingest the second one.
 *
 * @param app - The app under test; both compiles run through it, so the world is built by the same
 *   route the case then judges.
 * @returns The Stack, the uncompiled second document, the seed response and the frozen fingerprint.
 */
async function cycleWorld(app: Express): Promise<CycleWorld> {
  const stackId = await createStack();
  const seed = await createDocument(stackId, CYCLE_BODY);
  await ingested(app, stackId, seed, CYCLE_ANSWER);

  // No declaration is stored yet, so nothing can be refused here: the three edges commit as the
  // ordinary rows of a graph nobody has called acyclic.
  const seeded = await compiled(app, stackId, seed, CYCLE_ANSWER);
  expect(seeded.status).toBe(200);
  // The fixture's own claim: the rows the detector will close a cycle over are STORED.
  expect(seeded.body.relationships_written).toBe(3);
  expect(seeded.body.entities_in_stack).toBe(3);

  await declareOntology(stackId, CYCLE_ONTOLOGY);

  const chunksAfterSeed = (await stackFingerprint(stackId)).chunks;
  const documentId = await createDocument(stackId, SECOND_BODY);
  await ingested(app, stackId, documentId, SECOND_ANSWER);
  return {
    stackId,
    documentId,
    seeded,
    before: await stackFingerprint(stackId),
    chunksAfterSeed,
  };
}

/**
 * A reader that answers the REAL findings of the Stack, with the cycle finding's tier rewritten.
 *
 * The rewrite is the whole fixture, and it is why the S4 pair proves what it claims: the detectors
 * run unchanged over the same rows, so the finding's id, rule, class, subject and message are the
 * rule's own and only `threat` differs. The acceptance filter and the refold still run below the
 * port, on the caller's transaction, exactly as they do for the production read.
 *
 * @param served - Mutated with the finding the detector returned, so the case can compare it.
 * @returns The injected reader.
 */
function cycleDowngraded(served: ServedCycle): FindingReader {
  return async (tx, stackId) => {
    const findings = await readStackFindings(tx, stackId);
    const cycle = findings.find((finding) => finding.rule === KG_RELATIONSHIP_CYCLE_RULE);
    served.served = cycle;
    return findings.map((finding) =>
      finding.rule === KG_RELATIONSHIP_CYCLE_RULE
        ? { ...finding, threat: "MEDIUM" as const }
        : finding,
    );
  };
}

/**
 * The one cycle finding `kg.relationship-cycle` emits for a fixed path, stamped with its id.
 *
 * Used by the decision-level case below, which is about {@link refuseUnlessClear}'s three
 * non-blocking outcomes and needs a cause rather than a graph. It is the rule's own constructor and
 * the package's own derivation, so the cause it produces is one the shipped code produces.
 *
 * @param stackId - The Stack the finding is stamped for.
 * @returns The finding as the gate would receive it from `lintKgStack`.
 */
function stampedCycle(stackId: string): KgIdentifiedFinding {
  const [finding] = stampFindingIds(stackId, [cycleFinding(CYCLE_TYPE, [...DECISION_CYCLE])]);
  if (finding === undefined) throw new Error("the cycle constructor produced no finding to stamp");
  return finding;
}

beforeEach(async () => {
  await deleteFixtureRows();
  installFetchStub();
});

afterEach(async () => {
  uninstallFetchStub();
  await deleteFixtureRows();
});

describe.skipIf(skipReason !== false)("a review verdict refuses over rows the detectors derived (S3)", () => {
  it("names the real finding and the tier, and writes nothing", async () => {
    // NO injected reader: the production read lints the whole Stack on the candidate write's
    // transaction, so the cause is whatever a rule derives from the rows that are there.
    const app = buildApp();
    const world = await cycleWorld(app);
    // The world a refusal must leave alone is a real one: the seed compile's rows are stored.
    expect(world.before.entities).toBe(world.seeded.body.entities_in_stack);
    expect(world.before.relationships).toBe(world.seeded.body.relationships_written);
    expect(world.before.chunks).toBeGreaterThan(0);

    const response = await request(app)
      .post(compileUrl(world.stackId, world.documentId))
      .expect(409);

    // The envelope every other refusal in this router uses: one `detail` string, no array.
    expect(Object.keys(response.body)).toEqual(["detail"]);
    const detail = response.body.detail as string;

    // The sentence names the finding by id, by rule and by the tier that made it blocking: this is
    // the first red block in this repository that can say it is red, so it is asserted as one.
    const named = namedFindingId(detail);
    expect(named).toMatch(FINDING_ID);
    expect(detail).toContain(KG_RELATIONSHIP_CYCLE_RULE);
    expect(detail).toContain("HIGH threat");

    // The RECOMPUTABILITY claim, measured: the id the refusal named is the id the same detector
    // derives over the rows that are still stored.
    const recomputed = await committedCycle(world.stackId);
    expect(recomputed.id).toBe(named);
    expect(recomputed.threat).toBe("HIGH");
    // And the rest of the sentence is that finding's own words rather than the gate's opinion.
    expect(detail).toContain(recomputed.subject);
    expect(detail).toContain(recomputed.message);
    // The refusal still says what ends it: the two resolutions this system has.
    expect(detail).toContain("accept_finding");
    expect(detail).toMatch(/fix the graph/);

    // The whole stored state, content included: no entity, no relationship, no chunk mutation, no
    // evidence row, no ledger entry and no audit change.
    expect(await stackFingerprint(world.stackId)).toEqual(world.before);
    // The spend this refusal really carries, stated as a number: the extraction runs before the gate
    // can judge what it produced, so one chat request per chunk OF THIS DOCUMENT was paid and the
    // graph write was rolled back. A compile embeds nothing, so the refusal spends nothing on that
    // side.
    expect(toolCalls()).toBe(world.before.chunks - world.chunksAfterSeed);
    expect(toolCalls()).toBeGreaterThan(0);
    expect(embeddingCalls()).toBe(0);
  });
});

describe.skipIf(skipReason !== false)("the refusal terminates: the token it names is accepted (S3)", () => {
  it("records the acceptance durably and admits the same document on the same graph", async () => {
    const app = buildApp();
    const world = await cycleWorld(app);

    // 1. The refusal, naming the token a human submits.
    const refused = await request(app).post(compileUrl(world.stackId, world.documentId)).expect(409);
    const findingId = namedFindingId(refused.body.detail as string);
    expect(findingId).toMatch(FINDING_ID);
    expect(findingId).toBe((await committedCycle(world.stackId)).id);

    // 2. The human records the decision through the surface an agent calls — the real one, on the
    //    fixture database, not the store contract and not a fixture's opinion.
    const accepted = payloadOf(
      await acceptFinding({ stackId: world.stackId, findingId }, { database: database() }),
    ) as AcceptanceAnswer;
    expect(accepted.reason).toBe("accepted");
    expect(accepted.outcome).toBe("accepted");
    expect(accepted.findingId).toBe(findingId);
    expect(accepted.rule).toBe(KG_RELATIONSHIP_CYCLE_RULE);
    expect(accepted.acceptedCount).toBe(1);
    // The report it recomputed still held the finding: accepting never changes what a detector found.
    expect(accepted.findingCount).toBeGreaterThan(0);

    // 3. The durable row, from both sides: the store's own reader, and the table itself.
    expect([...(await loadAcceptedFindingIds(database(), world.stackId))]).toEqual([findingId]);
    expect(await storedAcceptances(world.stackId)).toEqual([
      { finding_id: findingId, rule: KG_RELATIONSHIP_CYCLE_RULE },
    ]);

    // 4. The SAME document, through the SAME app, over the SAME graph: it ingests now, and its rows
    //    land. This is the gate's own verdict showing the accepted finding is gone from its read —
    //    the production read is what folded `proceed` out of a Stack that still holds the cycle.
    const admitted = await compiled(app, world.stackId, world.documentId, SECOND_ANSWER);
    expect(admitted.status).toBe(200);
    const after = await stackFingerprint(world.stackId);
    expect(admitted.body.entities_extracted).toBeGreaterThan(0);
    expect(after.entities).toBe(world.before.entities + admitted.body.entities_extracted);
    expect(after.relationships).toBe(world.before.relationships + admitted.body.relationships_written);
    expect(after.evidence).toBeGreaterThan(world.before.evidence);
    expect(after.sourceDocuments).toBeGreaterThan(world.before.sourceDocuments);

    // 5. The drop observed through a REPORTING surface: `lint_kg` serves the Stack without the
    //    accepted finding and decides `proceed` over what is left, while the aggregate entry point
    //    still reports the finding — so the disappearance is the acceptance filter and not a
    //    detector that stopped finding a cycle.
    const served = payloadOf(await lintKg({ stackId: world.stackId }, { database: database() })) as ServedReport;
    expect(served.findings.map((finding) => finding.id)).not.toContain(findingId);
    expect(served.verdict.decision).toBe("proceed");
    expect((await realFindings(world.stackId)).map((finding) => finding.id)).toContain(findingId);
  });
});

describe.skipIf(skipReason !== false)("the tier is the only behaviour that changed (S4)", () => {
  it("refuses the second document while the detector's own tier is HIGH", async () => {
    const app = buildApp();
    const world = await cycleWorld(app);

    const response = await request(app)
      .post(compileUrl(world.stackId, world.documentId))
      .expect(409);

    // The whole tier differential stated in one place: the finding the detector derives is the one
    // the refusal named, and the only reason it refused is the tier it declares.
    const recomputed = await committedCycle(world.stackId);
    expect(recomputed.threat).toBe("HIGH");
    expect(namedFindingId(response.body.detail as string)).toBe(recomputed.id);
    // The shared fold over the findings the detector actually produced — not over a list this file
    // wrote — is the decision the gate acted on.
    expect(lintVerdict(await realFindings(world.stackId)).decision).toBe("review");
    expect(await stackFingerprint(world.stackId)).toEqual(world.before);
  });

  it("admits the same rows once only the tier says MEDIUM", async () => {
    // The SAME rows, the SAME detector, the SAME finding id: the one field this reader rewrites is
    // the tier, so this case and the one above differ in that field and in nothing else.
    const served: ServedCycle = { served: undefined };
    const app = buildApp(cycleDowngraded(served));
    const world = await cycleWorld(app);

    const admitted = await compiled(app, world.stackId, world.documentId, SECOND_ANSWER);

    // The rows landed, which is what makes this an admission rather than an early return.
    expect(admitted.status).toBe(200);
    const after = await stackFingerprint(world.stackId);
    expect(after.entities).toBe(world.before.entities + admitted.body.entities_extracted);
    expect(after.relationships).toBe(
      world.before.relationships + admitted.body.relationships_written,
    );

    // What the reader served really was the detector's finding, and the tier is the only field the
    // fixture moved: restored to the detector's own value, the served finding IS the recomputed one.
    const recomputed = await committedCycle(world.stackId);
    expect(served.served).toBeDefined();
    expect({ ...served.served, threat: recomputed.threat }).toEqual(recomputed);
    expect(threatOf(recomputed)).toBe("HIGH");
  });
});

describe.skipIf(skipReason !== false)("an ordinary compile still succeeds (S1)", () => {
  it("runs the production verdict read and compiles a document whose verdict proceeds", async () => {
    // NO injected reader: the default is `lintKgStack`'s own verdict, so this case is the production
    // wiring and the previous behaviour in one.
    const app = buildApp();
    const stackId = await createStack();
    const documentId = await createDocument(stackId, BODY);
    await ingested(app, stackId, documentId, ANSWER);

    const response = await compiled(app, stackId, documentId, ANSWER);
    expect(response.status).toBe(200);

    expect(response.body).toMatchObject({
      document_id: documentId,
      relationships_extracted: 1,
      relationships_written: 1,
    });
    const after = await stackFingerprint(stackId);
    expect(after.entities).toBe(response.body.entities_in_stack);
    expect(after.relationships).toBe(response.body.relationships_in_stack);
  });
});

describe.skipIf(skipReason !== false)("only a HIGH threat blocks: MEDIUM findings ingest (S1)", () => {
  it("writes every row of a document compiled over a graph carrying real MEDIUM findings", async () => {
    // NO injected reader: this case is the production path end to end, which is the path the worst
    // regression in this area would break — if a gate blocked `MEDIUM` it would block every document
    // in every deployment whose graph carries any finding at all.
    const app = buildApp();
    const stackId = await createStack();
    const first = await createDocument(stackId, BODY);
    await ingested(app, stackId, first, ANSWER);

    // A declaration naming nothing this graph stores, and then the compile that writes the rows it
    // disagrees with.
    await declareOntology(stackId, DECLARED_ONTOLOGY);
    await compiled(app, stackId, first, ANSWER).then((seeded) => expect(seeded.status).toBe(200));

    // The graph now carries REAL findings from REAL rules — A8's `warning` direction over stored
    // types the declaration never names. None is `HIGH`, and at least one is `MEDIUM`, so the case
    // below cannot pass by having nothing to block on.
    const findings = await realFindings(stackId);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.map((finding) => threatOf(finding))).toContain("MEDIUM");
    expect(findings.filter((finding) => threatOf(finding) === "HIGH")).toEqual([]);

    // A second document, whose entity names share none with the first, compiled over THAT graph: the
    // gate lets it through and the rows land.
    const second = await createDocument(stackId, SECOND_BODY);
    await ingested(app, stackId, second, SECOND_ANSWER);
    const before = await stackFingerprint(stackId);
    const admitted = await compiled(app, stackId, second, SECOND_ANSWER);
    expect(admitted.status).toBe(200);

    // The fingerprint moves in the SUCCESS direction, which is what makes this a proof that `MEDIUM`
    // did not block rather than a proof that nothing happened.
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
    // `dismiss` is a human decision the refold over findings never produces and no findings list can
    // carry, so the guarantee is asserted where the decision is READ rather than through a port that
    // could not express it. `not-evaluated` is the third pass: a Stack whose stored declaration
    // cannot be read has no verdict, and an unevaluated run blocks nothing — while still being
    // reported as unevaluated rather than as a proceed.
    const evaluated = (verdict: StackVerdict): VerdictOutcome => ({ kind: "evaluated", verdict });
    const unreadable: VerdictOutcome = { kind: "not-evaluated", reason: "declaration unparseable" };
    const blocking = stampedCycle(DECISION_STACK_ID);
    const review: StackVerdict = { decision: "review", causes: [blocking] };
    expect(() => refuseUnlessClear(evaluated(DISMISS_VERDICT), DECISION_STACK_ID, DECISION_DOCUMENT_ID)).not.toThrow();
    expect(() =>
      refuseUnlessClear(
        evaluated({ decision: "proceed", causes: [] }),
        DECISION_STACK_ID,
        DECISION_DOCUMENT_ID,
      ),
    ).not.toThrow();
    expect(() => refuseUnlessClear(unreadable, DECISION_STACK_ID, DECISION_DOCUMENT_ID)).not.toThrow();
    // And the one decision that does stop a run still does, naming the cause it refused for.
    expect(() => refuseUnlessClear(evaluated(review), DECISION_STACK_ID, DECISION_DOCUMENT_ID)).toThrow(
      IngestBlockedByVerdict,
    );
  });
});
