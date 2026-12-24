/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-verdict-refusal-fixtures.ts
 * @description The world the three split `compile-verdict-refusal-*` suites share: one Stack whose
 * committed graph holds a REAL cycle, built through the route, plus the app, compile and lint
 * helpers every case in those suites drives.
 *
 * WHY THIS MODULE EXISTS. `compile-verdict-refusal.test.ts` crossed the 400 effective-line cap for
 * code files once S3 and S4 were proved on real rows, and the three suites that now carry those
 * claims have to build the SAME world. A private copy per file would give each copy its own order,
 * and a drift between the copies would stay invisible: every copy would still pass against its own
 * graph. One builder, one order, and the order is the fixture.
 *
 * The order is also the only one in which a real cycle is possible:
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
 * Fixtures and drivers only. Nothing here asserts a claim about the code under test EXCEPT the
 * preconditions of the world itself ({@link cycleWorld}), which every case inherits and none may
 * skip: the seed compile is admitted and the rows the detector closes a cycle over are STORED.
 */

import request from "supertest";
import express from "express";
import type { Express, NextFunction, Request, Response } from "express";
import { sql } from "drizzle-orm";
import { expect } from "vitest";

import type { KgIdentifiedFinding } from "../../core/lint/findings.js";
import { KG_RELATIONSHIP_CYCLE_RULE } from "../../core/rdf/rules.js";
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
  createDocument,
  createStack,
  database,
  ingestUrl,
  stackFingerprint,
} from "../ingest-harness.js";
import { compileAndReset } from "./ingest-compile-helpers.js";
import type { StackFingerprint } from "../ingest-harness.js";
import { readStackFindings } from "./verdict-gate.js";
import type { FindingReader } from "./verdict-gate.js";
import { withFixtureTenant } from "../fixture-tenant.js";

/** A second document's prose, whose entities share no name with the first document's. */
export const SECOND_BODY =
  "El informe deja sin efecto la norma anterior. El auditor revisa el informe.";

/** What the extraction model answers for {@link SECOND_BODY}. */
export const SECOND_ANSWER = {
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
export const CYCLE_BODY =
  "El servicio a depende del servicio b. El servicio b depende del servicio c. " +
  "El servicio c depende del servicio a.";

/** The verb the model read. The compile folds it to {@link CYCLE_TYPE} with its own normalisation. */
const CYCLE_VERB = "depende de";

/** The relationship type whose acyclicity the declaration asserts, as the compile stores it. */
export const CYCLE_TYPE = "DEPENDE_DE";

/**
 * `a→b→c→a`, as the model states it: three edges of one type, closing on themselves.
 *
 * A `ref` node is not a self-reference, so none of the three is pruned as malformed, and the three
 * endpoints are distinct names, so the entity pass stores three rows rather than one.
 */
export const CYCLE_ANSWER = {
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
export const CYCLE_ONTOLOGY = {
  entityTypes: ["SERVICE"],
  relationshipTypes: [CYCLE_TYPE],
  acyclicRelationshipTypes: [CYCLE_TYPE],
};

/** Words every `kgf:` id carries, so a refusal that named nothing is not mistaken for one that did. */
export const FINDING_ID = /^kgf:[0-9a-f]{16}$/;

/**
 * Builds an app with the production transaction shape and no classifier.
 *
 * The app carries BOTH terminal handlers, in the order a request meets them: a 404 for a path no
 * router claimed, and a 500 that answers the raised error as JSON. Every split suite that builds the
 * production shape needs the same pair, and a copy per suite is what made the analyzer charge the
 * same twelve lines once per file — so the two-handler app has one home here.
 *
 * @param findings - The findings reader to inject, or absent for the production one.
 * @returns The app under test.
 */
export function buildApp(findings?: FindingReader): Express {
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
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ name: error.name, message: error.message });
  });
  return app;
}

/**
 * Empties the recording double, so the next call is answered by its own queued payload.
 */
export function resetStub(): void {
  uninstallFetchStub();
  installFetchStub();
}

/**
 * Stores one document's chunks, then empties the recording double.
 *
 * Emptied AFTER the ingest so a later read of `toolCalls` is the COMPILE's spend as an absolute
 * rather than as a difference the ingest phase contributed to.
 *
 * @param app - The app whose ingest route stores the chunks.
 * @param stackId - The Stack the document belongs to.
 * @param documentId - The document to chunk.
 * @param answer - The answer the recording double will give the compile that follows.
 */
export async function ingested(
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
 * The contract every compile in this world names, and why it is named.
 *
 * These Stacks declare NO ontology, so an absent `ontology_contract` now resolves to `strict`
 * and would drop the free-form fixture types this world is built from (`document`, `policy`,
 * `deja sin efecto`). The suites are about refusal and contradiction over those rows, not about
 * the conditional default, so they ask for the open contract explicitly.
 */
const OPEN_COMPILE_QUERY = "?ontology_contract=open";

/**
 * Compiles one document under the OPEN contract, then empties the recording double.
 *
 * @param app - The app under test.
 * @param stackId - The Stack the document belongs to.
 * @param documentId - The document to compile.
 * @param answer - What the extraction model answers for it.
 * @returns The response, whatever its status.
 */
export function compiled(
  app: Express,
  stackId: string,
  documentId: string,
  answer: unknown,
): Promise<request.Response> {
  return compileAndReset(app, stackId, documentId, answer, OPEN_COMPILE_QUERY);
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
export async function declareOntology(stackId: string, ontology: unknown): Promise<void> {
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
 * The read is the production one, {@link readStackFindings} — every finding the Stack's lint run
 * composes, ids already stamped, and filtered by NOTHING. It is deliberately the UNFILTERED read:
 * one case accepts a finding and then asserts this read STILL reports it, which is what separates
 * an acceptance filter from a detector that stopped finding a cycle. Reaching it through the gate
 * module's re-export rather than the lint module keeps this fixture inside the ingest-path
 * vocabulary confinement (`core/lint/lint-verdict.test.ts`), whose allowed list is exact and which
 * no non-test ingest-path file may widen.
 *
 * @param stackId - The Stack to lint.
 * @returns The findings those stored rows produce, in the report's order, each carrying its id.
 */
export async function realFindings(stackId: string): Promise<readonly KgIdentifiedFinding[]> {
  return withFixtureTenant(database(), { stackId }, (tx) => readStackFindings(tx, stackId));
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
export async function committedCycle(stackId: string): Promise<KgIdentifiedFinding> {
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
export function namedFindingId(detail: string): string {
  return /kgf:[0-9a-f]{16}/.exec(detail)?.[0] ?? "";
}

/**
 * The world every case in this family is built on: one Stack whose committed graph holds a real
 * cycle.
 *
 * Built in the only order that leaves a cycle to judge: the edges commit BEFORE the axiom exists,
 * so the compile that seeds the graph is admitted, and the declaration that makes those edges a
 * defect is written afterwards. The second document is ingested but not compiled, so it is a
 * document the gate can be asked about with the cycle already stored.
 */
export interface CycleWorld {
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
export async function cycleWorld(app: Express): Promise<CycleWorld> {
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
