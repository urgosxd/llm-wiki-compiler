/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-contradiction-response.test.ts
 * @description What the HTTP compile reports about the semantic assessment, and the status a
 * tolerable judgement earns: `200` with the finding reported and stored, not the `409` it used to
 * earn when the contradiction was folded into the verdict.
 *
 * A GRAVE judgement is a different answer and it has its own suite: a `HIGH` provider judgement is
 * refused `409 compile_withheld_by_contradiction` with the block tokens, and every row of it is
 * still stored (`compile-contradiction-block.test.ts`). Everything here is the `200` half — the four
 * assessment fields, the three reasons, and the runs that must not refuse.
 *
 * ## Why the route and not the seam
 *
 * The DTO is the contract a client reads, and the status is the contract a client acts on. Both are
 * decided above the seam, so this file drives `POST .../compile` end to end: the engine is turned on
 * through the PRODUCTION environment door, the real HTTP adapter runs, and only `fetch` is replaced
 * (the System One URL is answered, everything else still goes to the extraction stub).
 *
 * ## The two controls
 *
 * A 200 on the contradicting case only means something beside the cases that already answered 200:
 * a clean graph, and a graph whose only finding is MEDIUM. Both keep the eight fields the compile
 * result has always carried, in the same order, which is what makes the four appended fields an
 * additive change rather than a rename.
 *
 * ## What is NOT here: the node rules' share of the count
 *
 * The compile projects the change set's entity ROWS into the engine too, so a touched entity of a
 * class the Stack declares is a billed `node-ontology` candidate and one more finding. Every case
 * here asserts an exact count and an exact URL list, so its fixture is written over classes the
 * catalog does NOT declare (`citaPairNoNodeCandidates`, `citaSingleNoNodeCandidates`): the counts
 * stay the edge pass's, which is what this file is about. A count that must INCLUDE a node finding
 * is pinned in `compile-contradiction-nodes.test.ts`.
 *
 * ## What is NOT here, and why: `budget-exhausted` through HTTP
 *
 * Two of the three reasons reach this file. `engine-unconfigured` and `assessment-failed` are decided
 * by the assessment's own outcome, so the production environment door produces both. The third is
 * NOT reachable through this seam, and it is left to the seam-level test in
 * `compile-contradiction-assessment.test.ts` ("a ceiling that admitted nothing …") rather than faked
 * here:
 *
 * - The outcome requires `maxPairs: 0`. Truncation removes candidates only when `maxPairs` is zero
 *   (`core/contradiction/candidates.ts`: `kept = min(total, maxPairs)`, so any positive ceiling keeps
 *   at least one), and `assessCommittedContradictions` reports `budget-exhausted` only for
 *   `dropped > 0 && kept === 0` (`core/lint/semantic-contradiction.ts:316-319`).
 * - The HTTP seam injects no runtime: `IngestRouterDependencies` has no contradiction field, and
 *   `compile.ts:563` calls `compileChunks` without `contradictions`, so the route resolves
 *   `contradictionRuntime()` from the environment (`compile-chunks.ts:378`).
 * - That door CANNOT express a zero ceiling: `readPositiveInt` (`core/contradiction/engine-config.ts`)
 *   falls back to `DEFAULT_MAX_CANDIDATE_PAIRS` on any value that is not a positive integer, `"0"`
 *   included.
 *
 * So producing it over HTTP needs a NEW production seam — a route-level runtime override or a config
 * door that admits a zero ceiling — which is a design change, not a test. Mocking the config door
 * here would assert on a wiring production cannot be in, and the DTO mapping it would exercise is
 * already covered end to end by the `assessment-failed` case below.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// FIRST import, and it must stay first: the provider layer reads `process.env` once, so this
// module's side effect has to run before anything below reaches it. Measured, not assumed.
import "../../core/extraction-provider-env.js";

import request from "supertest";
import type { Express } from "express";

import { citaPair } from "../../core/contradiction/contradiction-test-fixtures.js";
import {
  classified,
  citaPairNoNodeCandidates,
  citaSingleNoNodeCandidates,
  FIXTURE_BODY,
} from "../../core/contradiction/contradiction-test-fixtures.js";
import {
  disableEngine,
  enableEngineTransport,
} from "../../core/contradiction/contradiction-transport-fixtures.js";
import {
  installFetchStub,
  setToolResponse,
  uninstallFetchStub,
} from "../../core/extraction-harness.js";
import type { KgIdentifiedFinding } from "../../core/lint/findings.js";
import { createTransactionRunner } from "../../db.js";
import { CompileResult } from "./models.js";
import { bindCallerStack } from "../../core/stack_resolver.js";
import { readContradictionFindings } from "../../core/lint/contradiction-store.js";
import { buildApp } from "./compile-verdict-refusal-fixtures.js";
import {
  compileUrl,
  createDocument,
  createStack,
  database,
  deleteFixtureRows,
  ingestUrl,
  skipReason,
  useDomainPrefix,
} from "../ingest-harness.js";

useDomainPrefix("contradiction-response");

/** The eight fields the compile result carried before this unit, in their declared order. */
const PREFIX_KEYS = [
  "document_id",
  "chunks_read",
  "entities_extracted",
  "entities_in_stack",
  "relationships_extracted",
  "relationships_written",
  "relationships_in_stack",
  "descriptions_synthesized",
];

/**
 * A finding at the tier a deterministic rule reports.
 *
 * Built by hand rather than produced by a rule because the control is about the GATE's status, not
 * about which detector ran: a MEDIUM threat can never produce `review`, so a compile carrying one
 * must answer `200` exactly as it always did.
 */
const MEDIUM_FINDING: KgIdentifiedFinding = {
  id: "kgf:0000000000000000",
  rule: "kg.type-undeclared",
  severity: "warning",
  tier: "deterministic",
  class: "entity",
  subject: "coordinador",
  message: 'the graph holds an entity of type "role", which the Stack does not declare',
  engine: "deterministic",
  assumption: "closed-world",
};

/** The engine's default answer: a direct contradiction at the band that makes it grave. */
function severeSystemOne(): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(classified("direct_contradiction", 0.9, "severe")), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

/** The same contradiction at a band the model calls tolerable, so the run is not withheld. */
function mildSystemOne(): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(classified("direct_contradiction", 0.9, "moderate")), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

/** Ingests one document through the route, leaving the stored chunks a compile reads back. */
async function ingested(app: Express, answer: unknown): Promise<{ stackId: string; documentId: string }> {
  const stackId = await createStack();
  const documentId = await createDocument(stackId, FIXTURE_BODY);
  setToolResponse([answer]);
  await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  return { stackId, documentId };
}

/** The Stack and document one case ingested, which is all a compile is addressed by. */
interface World {
  readonly stackId: string;
  readonly documentId: string;
}

/** One compile through the route, with the body a case reads and the URLs the engine billed. */
interface Compiled {
  readonly body: Record<string, unknown>;
  readonly urls: readonly string[];
}

/**
 * Opens both engine doors, replays one extraction answer, and compiles the document.
 *
 * Every case below differs only in what the engine ANSWERS and what the body must say, so the
 * request they share lives here once.
 *
 * @param app - The app the case built.
 * @param world - The ingested document to compile.
 * @param answer - The extraction answer this compile replays.
 * @param engine - How one System One call answers; absent answers a contradiction.
 * @returns The response body and the System One URLs the run issued.
 */
async function compileRoute(
  app: Express,
  world: World,
  answer: unknown,
  engine?: () => Promise<Response>,
): Promise<Compiled> {
  const urls = enableEngineTransport(engine ?? severeSystemOne);
  setToolResponse([answer]);
  const response = await request(app)
    .post(compileUrl(world.stackId, world.documentId, "?ontology_contract=open"))
    .expect(200);
  return { body: response.body as Record<string, unknown>, urls };
}

/** The Stack's stored contradiction findings, read through the store's own reader. */
async function storedFindingRules(stackId: string): Promise<readonly string[]> {
  const run = createTransactionRunner(database());
  const rows = await run(async (tx) => {
    await bindCallerStack(tx, stackId, null);
    return readContradictionFindings(tx, stackId);
  });
  return rows.map((row) => `${row.rule}:${row.threat}`);
}

/** Asserts the eight pre-existing fields are present, unchanged and in their declared order. */
function expectPrefixUnchanged(body: Record<string, unknown>): void {
  expect(Object.keys(body).slice(0, PREFIX_KEYS.length)).toEqual(PREFIX_KEYS);
}

/**
 * A body that satisfies `CompileResult`, so a case can vary exactly one key and change nothing else.
 *
 * The extraction flag and the four assessment keys are spelled out rather than omitted: the point of
 * several cases below is that they are REQUIRED, and a fixture that left them out could not show
 * that.
 *
 * @param overrides - The keys this case deliberately changes.
 * @returns The fifteen fields of one real compile response.
 */
function compileBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    document_id: "22222222-2222-4222-8222-222222222222",
    chunks_read: 1,
    entities_extracted: 2,
    entities_in_stack: 3,
    relationships_extracted: 4,
    relationships_written: 5,
    relationships_in_stack: 6,
    descriptions_synthesized: false,
    extraction_pending: false,
    contradiction_assessment: "assessed",
    contradiction_findings: 0,
    contradiction_reason: null,
    contradiction_detail: null,
    reused_chunks: 0,
    extracted_chunks: 1,
    ...overrides,
  };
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

describe("the four assessment fields are a closed contract, not free strings", () => {
  it("accepts each of the three reasons the seam can report, and refuses anything else", () => {
    for (const reason of ["engine-unconfigured", "assessment-failed", "budget-exhausted"]) {
      expect(CompileResult.safeParse(compileBody({ contradiction_reason: reason })).success).toBe(true);
    }
    // A value the seam cannot emit is refused by the validator itself, so it can never reach a
    // client: `contradiction_reason` used to be a bare `string`, which made "there is a reason I do
    // not know" look like a fourth outcome.
    expect(
      CompileResult.safeParse(compileBody({ contradiction_reason: "engine-exploded" })).success,
    ).toBe(false);
  });

  it("accepts the two assessment states and refuses a third, undefined one", () => {
    expect(
      CompileResult.safeParse(compileBody({ contradiction_assessment: "assessed" })).success,
    ).toBe(true);
    expect(
      CompileResult.safeParse(compileBody({ contradiction_assessment: "not-assessed" })).success,
    ).toBe(true);
    expect(
      CompileResult.safeParse(compileBody({ contradiction_assessment: "pending" })).success,
    ).toBe(false);
  });
});

describe("every assessment key is required: `null` says not applicable, never absent", () => {
  it("parses a not-assessed body, which is what a run with no judgement looks like", () => {
    expect(
      CompileResult.safeParse(
        compileBody({
          contradiction_assessment: "not-assessed",
          contradiction_reason: "assessment-failed",
          contradiction_detail: "vendor unreachable",
        }),
      ).success,
    ).toBe(true);
  });

  it("refuses a body that dropped any of the four keys instead of nulling it", () => {
    // A response that dropped the key would be telling the client "this server changed its shape",
    // not "this field does not apply".
    for (const key of [
      "contradiction_assessment",
      "contradiction_findings",
      "contradiction_reason",
      "contradiction_detail",
    ]) {
      const missing = compileBody();
      delete missing[key];
      expect(CompileResult.safeParse(missing).success, `${key} is required`).toBe(false);
    }
  });
});

describe.skipIf(skipReason !== false)("a tolerable judgement answers 200 and is reported and stored", () => {
  it("compiles the document, reports one finding and persists it", async () => {
    const app = buildApp();
    const world = await ingested(app, citaPairNoNodeCandidates());
    // The SAME contradiction at the band the model calls tolerable: the finding is still a finding,
    // it is simply not a question a human owes an answer for, so the run is not withheld.
    const { body, urls } = await compileRoute(app, world, citaPairNoNodeCandidates(), mildSystemOne);

    expect(body["contradiction_assessment"]).toBe("assessed");
    expect(body["contradiction_findings"]).toBe(1);
    expect(body["contradiction_reason"]).toBeNull();
    expect(body["contradiction_detail"]).toBeNull();
    expect(body["chunks_read"]).toBeGreaterThan(0);
    expect(urls).toHaveLength(1);
    expect(await storedFindingRules(world.stackId)).toEqual(["kg.semantic-contradiction:MEDIUM"]);
  });

  it("reports an unconfigured engine as not-assessed, with the reason on the wire", async () => {
    const app = buildApp();
    const world = await ingested(app, citaPairNoNodeCandidates());

    setToolResponse([citaPairNoNodeCandidates()]);
    const response = await request(app).post(compileUrl(world.stackId, world.documentId, "?ontology_contract=open")).expect(200);

    expect(response.body.contradiction_assessment).toBe("not-assessed");
    expect(response.body.contradiction_findings).toBe(0);
    expect(response.body.contradiction_reason).toBe("engine-unconfigured");
    // Unconditional: the two fields that do not apply are `null`, never absent.
    expect(response.body.contradiction_detail).toBeNull();
    expect(await storedFindingRules(world.stackId)).toEqual([]);
  });
});

describe.skipIf(skipReason !== false)("a failing vendor is reported, never as a clean graph", () => {
  /**
   * The failure a vendor outage produces, over the same path a success takes.
   *
   * The decisive assertion is not that `0` findings were reported — an `assessed` and CLEAN graph
   * reports `0` too — but that the body says `not-assessed` / `assessment-failed`.
   */
  it("reports a failing vendor as assessment-failed, never as a clean graph", async () => {
    const app = buildApp();
    const world = await ingested(app, citaPair());
    const { body, urls } = await compileRoute(app, world, citaPair(), () =>
      Promise.reject(new Error("vendor unreachable")),
    );

    expect(body["contradiction_assessment"]).toBe("not-assessed");
    expect(body["contradiction_reason"]).toBe("assessment-failed");
    // Not the other, cheaper explanation: both doors were open, so the run really tried.
    expect(body["contradiction_reason"]).not.toBe("engine-unconfigured");
    expect(body["contradiction_findings"]).toBe(0);
    expect(body["contradiction_detail"]).toContain("vendor unreachable");
    // The vendor was actually asked, on the assessment's own path.
    expect(urls.length).toBeGreaterThanOrEqual(1);
    // And the document landed anyway: a vendor outage is not a failed compile of a stored document.
    expect(body["chunks_read"]).toBeGreaterThan(0);
    expect(body["relationships_written"]).toBe(2);
    // Nothing fabricated for a failure that produced no judgement.
    expect(await storedFindingRules(world.stackId)).toEqual([]);
  });
});

describe.skipIf(skipReason !== false)("the cases that answered 200 before still answer 200", () => {
  it("answers a clean graph with the same eight fields and an assessed, empty report", async () => {
    const app = buildApp();
    const world = await ingested(app, citaSingleNoNodeCandidates());
    const { body, urls } = await compileRoute(app, world, citaSingleNoNodeCandidates());

    expectPrefixUnchanged(body);
    expect(Object.keys(body)).toHaveLength(PREFIX_KEYS.length + 7);
    expect(body["contradiction_assessment"]).toBe("assessed");
    expect(body["contradiction_findings"]).toBe(0);
    expect(body["contradiction_reason"]).toBeNull();
    expect(body["relationships_written"]).toBe(1);
    // No colliding pair, so the engine retrieved and billed nothing.
    expect(urls).toEqual([]);
  });

  it("answers a MEDIUM-only graph with the same eight fields and no refusal", async () => {
    const app = buildApp(() => Promise.resolve([MEDIUM_FINDING]));
    const world = await ingested(app, citaSingleNoNodeCandidates());
    const { body, urls } = await compileRoute(app, world, citaSingleNoNodeCandidates());

    expectPrefixUnchanged(body);
    expect(body["contradiction_assessment"]).toBe("assessed");
    expect(urls).toEqual([]);
    expect(await storedFindingRules(world.stackId)).toEqual([]);
  });
});
