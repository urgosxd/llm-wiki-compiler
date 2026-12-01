/**
 * @file packages/api/src/host/ingest-kg-compile-corpus.test.ts
 * @description The acceptance test the human asked for, in the lane that can run without a
 * credential: TWO ingests of a corpus whose incompatibility lives in the ENTITY NAMES, through the
 * REAL pipeline — the compile phase writes the graph, the deterministic lint reads it, and the
 * contradiction ENGINE is asked about the pairs that lint's graph yields.
 *
 * > "el test que verifique que en el ingest de KG se haga la compilación, se lance el linter,
 * > después en el linter se lance el engine, y que se hagan 2 ingestas: una que no produzca HIGH y
 * > otra que sí" — the human, 2026-12-01
 *
 * ## Why the corpus lives in the names
 *
 * This path hands the model nothing but the two stored statements, rendered
 * `"<fromName>" <TYPE> "<toName>"` (`core/lint/semantic-contradiction.ts:125-129`). The prose never
 * reaches it, so a contradiction that only the surrounding paragraph carries is INVISIBLE here. The
 * corpus therefore makes the opposition explicit in the object names: one arm requires
 * `redis-obligatorio`, the other `redis-no-obligatorio`. Nothing about the document body can make
 * these compatible or incompatible, and nothing about the model's mood can either — which is what
 * makes the same corpus usable for the opt-in vendor lane beside this file.
 *
 * ## What each half of this file proves, and why it is two halves
 *
 * The compile's per-dimension state and its stage sequence are recorded by the COORDINATOR through
 * the real reporter (`dimensionCompileReporter`), so they are asserted on a REAL ingest against a
 * real Stack. The settled JOB record's `contradictions.questions` and `lint.steps.kg` are produced by
 * the job runner, whose fixture replaces the database and the compiler wholesale — so those are
 * asserted by carrying the REAL run's assessment report onto the REAL job pipeline, exactly as
 * `api-kg-engine-high.test.ts` does. Neither half is a fake of the other: the report is the engine's.
 *
 * ## The zero is EARNED, not vacuous
 *
 * Arm A is asked about its pair — one request reaches the scripted client — and answers `compatible`.
 * A case that asserted "no HIGH" without asserting the engine was consulted would pass on a run where
 * the engine never ran, or where retrieval found nothing. Both facts are asserted below.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

// FIRST: the job fixture registers the module doubles the record half needs. See its header.
import {
  dimensionNamed,
  expectReconciles,
  jobOf,
  lintOf,
  releaseScratchRoots,
  runJobWith,
} from "../../../../test/fixtures/ingest-job-run.js";
import { createKgPostgresHarness } from "../../../../test/fixtures/kg-postgres.js";

import { classified, enabledRuntime } from "../../../llmwiki-kg/ts/src/core/contradiction/contradiction-test-fixtures.js";
import type { JevScriptStep } from "../../../llmwiki-kg/ts/src/core/jev/doubles.js";
import {
  assessCommittedGraphChange,
  type CommittedGraphAssessmentFindings,
} from "../../../llmwiki-kg/ts/src/core/lint/committed-graph-assessment.js";
import { KG_SEMANTIC_CONTRADICTION_RULE } from "../../../llmwiki-kg/ts/src/core/lint/semantic-contradiction.js";

import { ingestDimensions, type IngestOutcome } from "../../../wiki/src/dimensions/coordinator.js";
import type { Dimension } from "../../../wiki/src/dimensions/types.js";
import { createKgDimension, kgDispatchedRuleEntries } from "../../../wiki/src/dimensions/kg/index.js";
import { createWikiStoreDimension } from "../../../wiki/src/dimensions/wiki/database.js";
import { dimensionCompileReporter } from "../../../wiki/src/services/ingest/jobs/dimension-compile.js";
import type { JobCompileDimension } from "../../../wiki/src/services/ingest/jobs/types.js";

/** This suite's own database. */
const harness = await createKgPostgresHarness("kg-compile-corpus");

/** The CLOSED threat vocabulary the panel validates against. */
const THREATS: ReadonlySet<string> = new Set(["HIGH", "MEDIUM", "LOW"]);

/** The predicate both arms assert with: same type, same subject, two objects. */
const TYPE = "REQUIERE";

/** Classes the default catalog does NOT declare, so no node pass spends a second call. */
const SUBJECT_CLASS = "servicio";
const OBJECT_CLASS = "componente";

/**
 * The SECOND object's class, DIFFERENT from the first on purpose.
 *
 * The node pass groups entities by their stored CLASS, so two objects sharing one class are a
 * node-node candidate -- a second billed call this corpus does not need. Distinct classes are two
 * singleton groups, and neither is declared by the default catalog, so no node-ontology candidate is
 * built either: the ONLY pair left is the edge pair, which is the one this test is about.
 */
const SECOND_OBJECT_CLASS = "insumo";

/**
 * One arm: the names its graph carries, and what the engine answers about the pair they form.
 *
 * Arm B's objects are each other's NEGATION, which is the whole point: `redis-obligatorio` and
 * `redis-no-obligatorio` cannot both be required by the same service performing the same role.
 * Arm A's are two caches a service can plainly require at once.
 */
interface Arm {
  readonly label: string;
  readonly subject: string;
  readonly objects: readonly [string, string];
  readonly steps: readonly JevScriptStep[];
}

/** The engine asks once per candidate it forms, so the script carries one answer per pair. */
const compatibleSteps = (): JevScriptStep => classified("compatible", 0.9, "low");

/** The same, for the arm whose pair cannot hold. */
const contradictingSteps = (): JevScriptStep => classified("direct_contradiction", 0.9, "severe");

/** A compatible arm: two cache components the same service can require together. */
const COMPATIBLE_ARM: Arm = {
  label: "compatible",
  subject: "servicio-checkout",
  objects: ["caché-de-sesión", "caché-de-carrito"],
  steps: [compatibleSteps(), compatibleSteps(), compatibleSteps()],
};

/** The contradictory arm: an obligation and its own negation, asserted of one subject. */
const CONTRADICTORY_ARM: Arm = {
  label: "contradictory",
  subject: "servicio-pagos",
  objects: ["redis-obligatorio", "redis-no-obligatorio"],
  steps: [contradictingSteps(), contradictingSteps(), contradictingSteps()],
};

/** One arm's real ingest, as the assertions read it. */
interface ArmRun {
  readonly outcome: IngestOutcome;
  /** Every `compile.dimensions` map the real reporter published, oldest first. */
  readonly published: readonly Readonly<Partial<Record<string, JobCompileDimension>>>[];
  /** What the engine answered, and how many times it was asked. */
  readonly report: CommittedGraphAssessmentFindings;
  readonly requests: number;
}

afterAll(async () => {
  await harness.cleanup();
  await releaseScratchRoots();
});

/** One entity row, inserted with the columns the graph reader projects. */
async function insertEntity(stackId: string, name: string, type: string): Promise<string> {
  const id = randomUUID();
  await harness.db.execute(sql`
    insert into ontology_entities (id, stack_id, name, type, confidence, verified)
    values (${id}, ${stackId}, ${name}, ${type}, 0.75, true)
  `);
  return id;
}

/** One ACCEPTED edge, so the pair the engine is asked about is a pair of live rows. */
async function insertEdge(stackId: string, from: string, to: string): Promise<void> {
  await harness.db.execute(sql`
    insert into ontology_relationships
      (id, stack_id, from_entity_id, to_entity_id, type, confidence, ontology_verdict)
    values (${randomUUID()}, ${stackId}, ${from}, ${to}, ${TYPE}, 0.75, 'accepted')
  `);
}

/** One entity as extraction returns it. */
function entityOf(name: string, type: string, label: string) {
  return { name, type, description: `${name} (${label} arm)`, confidence: 0.9, sourceChunkIndices: [0] };
}

/** One accepted assertion of the arm's predicate. */
function edgeOf(from: string, to: string) {
  return {
    fromEntityName: from, toEntityName: to, type: TYPE, predicate: TYPE,
    description: `${from} requires ${to}`, confidence: 0.9, sourceChunkIndices: [0],
  };
}

/** The one chunk the compile consumes: it never becomes a row, only the label extraction ran on. */
function chunkOf(label: string) {
  return {
    documentId: "label", stackId: "ignored-by-the-write", chunkIndex: 0, content: label,
    contentHash: label.padEnd(64, "0").slice(0, 64), tokenCount: 4, embedding: [0.1, 0.2],
    chunkerStrategy: "sentence",
  };
}

/**
 * The handle the compile consumes: one document, one subject, its two objects, two edges.
 *
 * Built by hand for the reason every dimension suite does it: `prepare` is where the provider spend
 * lives, and this corpus is about the graph the compile writes and the engine that judges it.
 *
 * @param arm - Which corpus this handle belongs to.
 * @param source - Source identity the document is registered under.
 * @returns The prepared write the compile phase consumes.
 */
function preparedOf(arm: Arm, source: string) {
  const [first, second] = arm.objects;
  return {
    unchanged: false,
    handle: {
      documentId: "label",
      registration: { source, body: `the ${arm.label} arm`, title: arm.label },
      chunks: [chunkOf(arm.label)],
      entities: [
        entityOf(arm.subject, SUBJECT_CLASS, arm.label),
        entityOf(first, OBJECT_CLASS, arm.label),
        entityOf(second, SECOND_OBJECT_CLASS, arm.label),
      ],
      relationships: [edgeOf(arm.subject, first), edgeOf(arm.subject, second)],
      rejected: [], failedChunks: 0, mangledChunks: 0, schemaViolations: 0,
      reusedChunks: 0, extractedChunks: 0, extractedHashes: [],
    },
  };
}

/**
 * The shipped KG dimension with only its socket and its provider stage replaced.
 *
 * The assessor is PRODUCTION's body (`assessCommittedGraphChange`) with a scripted runtime, so
 * retrieval, candidate pairs and the store are the real ones; `prepare` is a fixture because that is
 * where the provider spend lives.
 *
 * @param arm - Which corpus this dimension compiles.
 * @param runtime - The engine runtime carrying the scripted client.
 * @param keep - Receives the engine's own report when it evaluates.
 * @returns The dimension the coordinator runs.
 */
function kgFor(arm: Arm, runtime: ReturnType<typeof enabledRuntime>["runtime"], keep: (report: CommittedGraphAssessmentFindings) => void): Dimension {
  const shipped = createKgDimension({
    stackId: harness.stackId,
    stackName: `corpus-${arm.label}`,
    databaseUrl: harness.url,
    assessAfterCommit: (request) => async () => {
      const assessed = await assessCommittedGraphChange({
        stackId: request.stackId,
        ...(request.documentId === undefined ? {} : { documentId: request.documentId }),
        change: request.change,
        databaseUrl: harness.url,
        runtime,
      });
      if (assessed === undefined || assessed.status !== "evaluated") {
        throw new Error(`the assessment did not evaluate: ${JSON.stringify(assessed)}`);
      }
      keep(assessed);
      return { contradictions: { dimension: "kg", ...assessed } };
    },
  });
  return { ...shipped, prepare: async () => preparedOf(arm, `https://example.test/${arm.label}`) };
}

/**
 * Drive ONE arm through the real coordinator: real compile, real lint, real assessment, scripted socket.
 *
 * @param arm - Which corpus this run ingests.
 * @returns The outcome, every compile map the reporter published, and the engine's report.
 */
async function driveArm(arm: Arm): Promise<ArmRun> {
  const { runtime, client } = enabledRuntime(arm.steps);
  const root = await mkdtemp(path.join(tmpdir(), `kg-corpus-${arm.label}-`));
  let report: CommittedGraphAssessmentFindings | undefined;
  const published: Array<Readonly<Partial<Record<string, JobCompileDimension>>>> = [];
  try {
    const outcome = await ingestDimensions(
      harness.db,
      harness.stackId,
      {
        source: `https://example.test/${arm.label}`,
        title: arm.label,
        document: `# ${arm.label}\n\nthe ${arm.label} arm\n`,
        body: `the ${arm.label} arm`,
      },
      [createWikiStoreDimension({ db: harness.db, stackId: harness.stackId, root }), kgFor(arm, runtime, (kept) => { report = kept; })],
      { dimensionCompile: dimensionCompileReporter((map) => published.push(map)) },
    );
    if (report === undefined) throw new Error(`the engine was never asked: ${JSON.stringify(outcome.dimensionCompiles)}`);
    return { outcome, published, report, requests: client.requests.length };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * The step sequence the real reporter published, with repeats collapsed.
 *
 * The reporter re-publishes the whole map on every change, and the other dimension publishes beside
 * it, so the raw list repeats the current step. Collapsing CONSECUTIVE duplicates yields the
 * sequence the compile actually visited, which is the fact the contract names.
 *
 * @param run - One arm's run.
 * @returns The steps, in the order they were entered.
 */
function stagesOf(run: ArmRun): readonly (string | undefined)[] {
  return run.published
    .map((map) => map["kg"]?.state.stage)
    .filter((stage, index, all) => stage !== all[index - 1]);
}

/**
 * Carry a REAL report onto the REAL job pipeline and answer the settled record.
 *
 * The carrier is a dimension double because the job fixture replaces the database and the compiler
 * -- a real graph write cannot cross it. What it carries is not a fixture: it is the report the
 * engine produced over the rows the real compile wrote.
 *
 * @param report - The engine's own report for one arm.
 * @returns The settled job, and its lint record.
 */
async function recordOf(report: CommittedGraphAssessmentFindings) {
  const job = jobOf(
    await runJobWith(() => [
      dimensionNamed("wiki"),
      dimensionNamed("kg", { contradictions: { dimension: "kg", ...report } }),
    ]),
  );
  return { job, lint: lintOf(job) };
}

/**
 * Assertions 1 and 2: the compile ran through its three admitted steps, and its lint left a row.
 *
 * @param run - One arm's run.
 */
function expectPipelineRan(run: ArmRun): void {
  const last = run.published.at(-1)?.["kg"];
  expect(last?.state.status).toBe("succeeded");
  expect(typeof last?.state.startedAt).toBe("string");
  expect(typeof last?.state.endedAt).toBe("string");
  expect(Date.parse(last?.state.endedAt ?? "")).toBeGreaterThanOrEqual(Date.parse(last?.state.startedAt ?? ""));
  expect(stagesOf(run)).toEqual(["extraction", "ontology", "classification"]);
  const compile = run.outcome.dimensionCompiles?.[0];
  expect(compile?.state).toBe("succeeded");
  expect(compile?.lintRun?.outcome).toBe("completed");
  expect(compile?.lintRun?.rulesRun).toBe(kgDispatchedRuleEntries());
}

/**
 * Assertion 5, both ways it is owed: the aggregate reconciliation and each dimension's page.
 *
 * @param lint - The settled record's lint state.
 * @param dimensions - Which dimension pages to reconcile.
 */
function expectReconciled(lint: ReturnType<typeof lintOf>, dimensions: readonly string[]): void {
  const counted = Object.values(lint.findingsByThreat).reduce((total, n) => total + (n ?? 0), 0);
  expect(counted + lint.untieredCount).toBe(lint.findingCount);
  for (const dimension of dimensions) expectReconciles(lint, dimension as never);
}


/**
 * Assertion 8: the engine's HIGH reaches the settled record, with a token, and the ingest succeeded.
 *
 * @param report - The engine's own report for the contradictory arm.
 */
async function expectRecordCarriesHigh(report: CommittedGraphAssessmentFindings): Promise<void> {
  const { job, lint } = await recordOf(report);
  expect(job?.ingest.status).toBe("succeeded");
  expect(lint.steps?.["kg"]?.status).toBe("complete");
  const state = lint.byDimension?.["kg"]?.contradictions;
  expect(state?.status).toBe("evaluated");
  const high = state?.questions?.filter((question) => question.threat === "HIGH") ?? [];
  expect(high).toHaveLength(1);
  expect(high.every((question) => /^res_[0-9a-f]{32}$/.test(question.token ?? ""))).toBe(true);
  expectReconciled(lint, ["kg", "wiki"]);
}


/**
 * Assertions 4 and 6, over the contradictory arm's own report.
 *
 * `subject` is the pair's row-id candidate key, so the NAMES are read off the message, which is where
 * the two stored statements travel verbatim — and that is also what the no-bleed check reads.
 *
 * @param report - The engine's own report.
 */
function expectJudgedGrave(report: CommittedGraphAssessmentFindings): void {
  const threats = [...new Set(report.findings.map((finding) => finding.threat))];
  expect(threats.every((threat) => THREATS.has(threat))).toBe(true);
  expect(threats).toEqual(["HIGH"]);
  expect([...new Set(report.findings.map((finding) => finding.rule))]).toEqual([KG_SEMANTIC_CONTRADICTION_RULE]);
  expect(report.findings).toHaveLength(1);
  const sentence = report.findings[0]?.message ?? "";
  expect(sentence).toContain(CONTRADICTORY_ARM.objects[0]);
  expect(sentence).toContain(CONTRADICTORY_ARM.objects[1]);
  expect(sentence).not.toContain(COMPATIBLE_ARM.subject);
}

describe("the KG ingest compiles, lints, and asks the engine — two arms, one corpus", () => {
  it("arm B: the compile ran, the lint ran, the engine was asked, and the HIGH travels", async (ctx) => {
    if (!harness.reachable) {
      ctx.skip("no database reachable for this suite");
      return;
    }
    const run = await driveArm(CONTRADICTORY_ARM);
    expectPipelineRan(run);

    // ── 3. THE ENGINE WAS INVOKED, counted. MEASURED, not assumed: one pair, one question. A count
    //       of 0 with a "no findings" verdict is the vacuous pass this assertion exists to forbid.
    expect(run.requests).toBe(1);
    // ── 4 and 6. The tiers stay inside the closed union, the rule is the engine's, and the
    //             sentence quotes THIS arm's objects and never the other arm's subject.
    expectJudgedGrave(run.report);

    // ── 8 and 5. THE HIGH TRAVELS TO THE RECORD, with its token, and the record reconciles.
    await expectRecordCarriesHigh(run.report);
  }, 120_000);

  it("arm A: the same pipeline, and a zero the engine EARNED", async (ctx) => {
    if (!harness.reachable) {
      ctx.skip("no database reachable for this suite");
      return;
    }
    const run = await driveArm(COMPATIBLE_ARM);
    // 1 and 2: identical machinery, a different corpus -- the arm differs in the DATA, not the path.
    expectPipelineRan(run);
    // ── 7. THE ZERO IS EARNED. The pair WAS retrieved and the engine WAS asked -- once. A "no
    //       findings" assertion that skipped this line would pass on a run that never looked, which
    //       is the vacuity this arm exists to rule out. What makes the arm compatible is the ANSWER,
    //       never the silence of the retrieval.
    expect(run.requests).toBe(1);
    expect(run.report.status).toBe("evaluated");
    expect(run.report.findings).toEqual([]);
    expect(run.report.openBlocks).toEqual([]);
    // ── 6. And nothing about this arm reached the other arm's subject.
    expect(run.report.findings.some((finding) => finding.message.includes(CONTRADICTORY_ARM.subject))).toBe(false);
    // ── 8 and 5. Its record reconciles too, and its ingest succeeded.
    const { job, lint } = await recordOf(run.report);
    expect(job?.ingest.status).toBe("succeeded");
    expect(lint.steps?.["kg"]?.status).toBe("complete");
    expect(lint.byDimension?.["kg"]?.contradictions?.status).toBe("evaluated");
    expect(lint.byDimension?.["kg"]?.contradictions?.questions ?? []).toEqual([]);
    expectReconciled(lint, ["kg"]);
  }, 120_000);
});
