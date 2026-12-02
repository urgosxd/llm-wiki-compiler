/**
 * @file packages/api/src/host/ingest-job-kg-polarity.test.ts
 * @description The job-level acceptance the polarity work never had: a SETTLED job record carries a
 * contradiction that only the two stored FORCES can explain.
 *
 * ## Why this is the test that decides whether the slice means anything
 *
 * The polarity proofs today sit at the guard (`guards-exclusivity.regression.test.ts`) and at the
 * selector (`opposed-force-pair.test.ts`). Neither reaches the place an operator and the panel
 * actually read: the job record. A graph row can state `required:negative`, retrieval can admit the
 * pair, the guard can decide it, and STILL nothing appear under
 * `lint.byDimension.kg.contradictions.questions` — and every proof above would stay green while that
 * was true, because none of them reads a job.
 *
 * So this suite drives the REAL pipeline end to end in the default tier: a Pack-like fixture whose
 * `prepare` returns the two relationships (only `prepare` is replaced -- the graph write, the
 * deterministic lint over it, the retrieval, the candidate selection, the guard and the store are
 * production's own), a scripted engine that answers a severe band, and the settled record read back.
 * No vendor, no credential, no billed call.
 *
 * ## Why the extraction is shipped through `prepare` and not seeded as rows
 *
 * The seeded lane (`packages/llmwiki-kg/ts/src/core/lint/engine-graph-live.e2e.ts`) writes its edges
 * with SQL, so it proves the engine and not the path from an extraction to a row. The question here is
 * whether a force that arrived as an EXTRACTION can reach the record at all, so the two relationships
 * come out of `prepare` exactly where a real extraction puts them, and the compile writes them as rows
 * through the production upsert.
 *
 * ## The two arms, and the zero that has to be EARNED
 *
 * Arm A states an opposition — `required:positive` and `required:negative` over one object — and the
 * record must carry exactly one question, at the tier the model declared, with the `res_` token the
 * store minted. Arm B is the SAME fixture with IDENTICAL force on both rows, and it must carry NO
 * question. A zero is not evidence by itself: "never considered" and "considered and judged
 * compatible" both produce an empty list, and only the selector's own candidate count and the engine's
 * request count tell them apart. Both are asserted on arm B, so its zero is earned by not being
 * considered rather than borrowed from a judgement nobody made.
 */
import { sql } from "drizzle-orm";
import { readFile } from "node:fs/promises";
import { afterAll, describe, expect, it } from "vitest";

// FIRST: the job fixture registers the module doubles the record half needs, and the two pipeline
// entry points it imports lazily. Its header says why nothing may be imported ahead of it.
import {
  dimensionNamed,
  expectReconciles,
  jobOf,
  lintOf,
  releaseScratchRoots,
  runJobWith,
} from "../../../../test/fixtures/ingest-job-run.js";
import { createKgPostgresHarness, declareOntologyOn } from "../../../../test/fixtures/kg-postgres.js";
import type { KgPostgresHarness } from "../../../../test/fixtures/kg-postgres.js";
import { compilePrepared } from "../../../../test/fixtures/kg-compile-document.js";
import { normaliseSettledRecord, SETTLED_RECORD_MEMBERS } from "../../../../test/fixtures/settled-record/normalise-settled-record.js";

import { selectCandidatePairs } from "../../../llmwiki-kg/ts/src/core/contradiction/candidates.js";
import { graphChangeFromCompile } from "../../../llmwiki-kg/ts/src/core/contradiction/changeset.js";
import type { CompileChangeInput } from "../../../llmwiki-kg/ts/src/core/contradiction/changeset.js";
import { classified, enabledRuntime } from "../../../llmwiki-kg/ts/src/core/contradiction/contradiction-test-fixtures.js";
import { toRelationshipEdges } from "../../../llmwiki-kg/ts/src/core/contradiction/neighbourhood.js";
import type { NeighbourhoodRow } from "../../../llmwiki-kg/ts/src/core/contradiction/neighbourhood.js";
import type { RelationshipEdge } from "../../../llmwiki-kg/ts/src/core/contradiction/types.js";
import type { JevScriptStep } from "../../../llmwiki-kg/ts/src/core/jev/doubles.js";
import {
  assessCommittedGraphChange,
  type CommittedGraphAssessmentFindings,
} from "../../../llmwiki-kg/ts/src/core/lint/committed-graph-assessment.js";
import { KG_SEMANTIC_CONTRADICTION_RULE } from "../../../llmwiki-kg/ts/src/core/lint/semantic-contradiction.js";
import { createKgDimension } from "../../../wiki/src/dimensions/kg/index.js";
import type { Dimension, PreparedWrite } from "../../../wiki/src/dimensions/types.js";
import type {
  IngestJob,
  JobContradictionQuestion,
  JobLintState,
} from "../../../wiki/src/services/ingest/jobs/types.js";

/** The predicate both assertions use: same subject, same predicate, same object, opposed force. */
const TYPE = "REQUIERE";

/** The subject the two assertions are about. */
const SUBJECT = "checkout";

/** The ONE object both assertions name — the shape only the force can decide. */
const OBJECT = "redis";

/** Classes the DEFAULT catalog does not declare, so no node pass spends a second scripted answer. */
const SUBJECT_CLASS = "USE_CASE";
const OBJECT_CLASS = "COMPONENT";

/**
 * A declaration the graph SATISFIES, and carrying one is the point.
 *
 * Without a declaration the compile has nothing to judge, so a green record would also be what a
 * permissive Stack produces. With it, the one deterministic `HIGH` this graph could reach —
 * `kg.relationship-required-missing` (`core/rdf/rules.ts:209`) — is a rule the compile ACTUALLY ran
 * and found met: the use case carries two `REQUIERE` edges against a declared minimum of one. A
 * required-missing `HIGH` refuses the compile (S8.a), so a graph that missed it could never reach the
 * record this suite reads.
 */
const DECLARATION = {
  entityTypes: [SUBJECT_CLASS, OBJECT_CLASS],
  relationshipTypes: [TYPE],
  requirements: [{ entityType: SUBJECT_CLASS, relationshipType: TYPE, minCount: 1 }],
};

/** One force, as the extraction states it. */
type Force = { readonly polarity: "positive" | "negative"; readonly modality: "required" };

/** One arm: the two forces its extraction states, and what the scripted engine replays. */
interface Arm {
  readonly label: string;
  readonly forces: readonly [Force, Force];
  readonly steps: readonly JevScriptStep[];
}

/** The engine's `direct_contradiction` answer at the severe band: the tier is the MODEL's. */
const SEVERE = (): JevScriptStep => classified("direct_contradiction", 0.9, "severe");

/** Arm A: a denial against its affirmation about one object. */
const OPPOSED_ARM: Arm = {
  label: "opposed",
  forces: [
    { modality: "required", polarity: "positive" },
    { modality: "required", polarity: "negative" },
  ],
  // Three, because the double replays oldest first: one candidate must never exhaust the script for a
  // reason the assertions would then be unable to tell from "the engine answered badly".
  steps: [SEVERE(), SEVERE(), SEVERE()],
};

/** Arm B: the SAME fixture, the same object, the same force on both rows. */
const SAME_FORCE_ARM: Arm = {
  label: "same-force",
  forces: [
    { modality: "required", polarity: "positive" },
    { modality: "required", polarity: "positive" },
  ],
  steps: [SEVERE(), SEVERE(), SEVERE()],
};

/**
 * One arm under a label of its own, so its Stack cannot collide with a sibling run's.
 *
 * `stacks.domain` is unique, and {@link driveArm} derives that domain from the arm's label, so two
 * runs of the SAME arm under one label collide on the provisioning insert. The label is a Stack name
 * and a fixture title; whether it reaches the record is not assumed here — the fixture cases below
 * would fail if it did.
 *
 * @param arm - The arm whose forces and scripted answers are reused unchanged.
 * @param label - The unique label this run of that arm carries.
 * @returns The same arm under the given label.
 */
function labelled(arm: Arm, label: string): Arm {
  return { ...arm, label };
}

/** Every harness this suite provisioned, so each Stack is dropped after the run. */
const harnesses: KgPostgresHarness[] = [];

afterAll(async () => {
  for (const harness of harnesses.splice(0)) await harness.cleanup();
  await releaseScratchRoots();
});

/** One entity as extraction returns it. */
function entityOf(name: string, type: string) {
  return { name, type, description: name, confidence: 0.9, sourceChunkIndices: [0] };
}

/** One relationship as extraction returns it, carrying the force this arm states. */
function assertionOf(force: Force) {
  return {
    fromEntityName: SUBJECT,
    toEntityName: OBJECT,
    type: TYPE,
    predicate: TYPE,
    description: `${SUBJECT} requires ${OBJECT}`,
    confidence: 0.9,
    sourceChunkIndices: [0],
    polarity: force.polarity,
    modality: force.modality,
  };
}

/**
 * The prepared write the compile consumes: one subject, one object, and the arm's two assertions.
 *
 * The document scaffold — the chunk, the registration, the zeroed counters — is the SHARED fixture's
 * (`test/fixtures/kg-compile-document.ts`), because a private copy of it is exactly the drift that
 * fixture exists to prevent. What this arm changes is the POPULATION: its own entities, and the two
 * relationships whose force is the whole subject of the suite. They are handed over through `prepare`
 * rather than seeded as rows, because the question is whether a force that arrived as an EXTRACTION
 * survives the write.
 *
 * @param arm - Which arm this handle belongs to.
 * @param source - Source identity the document is registered under.
 * @returns The prepared write the compile phase consumes.
 */
function preparedOf(arm: Arm, source: string): PreparedWrite {
  const scaffold = compilePrepared(source).handle as { readonly [key: string]: unknown };
  return {
    unchanged: false,
    handle: {
      ...scaffold,
      registration: { source, body: `the ${arm.label} arm`, title: arm.label },
      entities: [entityOf(SUBJECT, SUBJECT_CLASS), entityOf(OBJECT, OBJECT_CLASS)],
      relationships: arm.forces.map(assertionOf),
    },
  };
}

/** What the scripted engine was asked, counted by the double itself. */
interface ScriptedClient {
  readonly requests: readonly unknown[];
}

/** What one arm's settling run left behind. */
interface ArmRun {
  readonly job: IngestJob | undefined;
  /** What the engine answered, and how many times it was asked. */
  readonly report: CommittedGraphAssessmentFindings;
  readonly requests: number;
  /** The Stack this arm wrote into. */
  readonly stackId: string;
  /** The change set the assessment was handed, so retrieval is asked the same question it was. */
  readonly change: CompileChangeInput;
  /** The rows the compile wrote, projected exactly as retrieval projects them. */
  readonly edges: readonly RelationshipEdge[];
}

/**
 * The shipped KG dimension over the arm's Stack, with its provider stage and its model replaced.
 *
 * `prepare` is a fixture (that is where the vendor spend lives) and the assessor is PRODUCTION's body
 * over a scripted runtime: retrieval, candidate selection, the guard and the store are the real ones,
 * so the only thing replaced is the model that answers. The assessor is injected rather than left to
 * `committedAssessmentAfterCommit` because that default resolves its runtime from the environment,
 * which in this tier means a provider nobody configured and a call nobody budgeted.
 *
 * @param harness - The arm's database and Stack.
 * @param arm - The arm whose extraction this dimension ships.
 * @param keep - Receives the engine's own report and the change set it was handed.
 * @returns The dimension the job runner resolves, and the double that counts its requests.
 */
function kgFor(
  harness: KgPostgresHarness,
  arm: Arm,
  keep: (report: CommittedGraphAssessmentFindings, change: CompileChangeInput) => void,
): { readonly dimension: Dimension; readonly client: ScriptedClient } {
  const { runtime, client } = enabledRuntime(arm.steps);
  const shipped = createKgDimension({
    stackId: harness.stackId,
    stackName: `job-polarity-${arm.label}`,
    databaseUrl: harness.url,
    assessAfterCommit: (request) => async () => {
      const assessed = await assessCommittedGraphChange({ ...request, databaseUrl: harness.url, runtime });
      if (assessed?.status !== "evaluated") {
        throw new Error(`the assessment did not evaluate: ${JSON.stringify(assessed)}`);
      }
      keep(assessed, request.change);
      return { contradictions: { dimension: "kg", ...assessed } };
    },
  });
  return {
    dimension: { ...shipped, prepare: async (input) => preparedOf(arm, `${input.source}#${arm.label}`) },
    client,
  };
}

/**
 * The rows this Stack holds, projected the way retrieval projects them.
 *
 * One statement and the production projection (`toRelationshipEdges`, the function
 * `relationshipEdgesOnTransaction` itself calls), so "the selector saw no candidate" is a fact about the
 * stored graph and not about an edge list spelled in this test.
 *
 * @param harness - The arm's database and Stack.
 * @returns Every relationship row the compile wrote, in row-id order.
 */
async function storedEdges(harness: KgPostgresHarness): Promise<readonly RelationshipEdge[]> {
  const rows = (await harness.db.execute(sql`
    select relationship.id::text as id,
           relationship.from_entity_id::text as from_entity_id,
           relationship.to_entity_id::text as to_entity_id,
           relationship.type as type,
           relationship.polarity as polarity,
           relationship.modality as modality
    from ontology_relationships relationship
    where relationship.stack_id = ${harness.stackId}
    order by relationship.id
  `)) as unknown as readonly NeighbourhoodRow[];
  return toRelationshipEdges(rows, harness.stackId);
}

/**
 * Drive ONE arm through the real job runner and read what settled.
 *
 * @param arm - Which arm this run ingests.
 * @returns The settled record, the engine's report, its request count and the stored edges.
 */
async function driveArm(arm: Arm): Promise<ArmRun> {
  const harness = await createKgPostgresHarness(`job-polarity-${arm.label}`);
  harnesses.push(harness);
  expect(harness.reachable, "the per-test database was not provisioned; the graph has nowhere to land").toBe(true);
  await declareOntologyOn(harness, DECLARATION);
  let report: CommittedGraphAssessmentFindings | undefined;
  let change: CompileChangeInput | undefined;
  let built: ReturnType<typeof kgFor> | undefined;
  const settlement = await runJobWith(() => {
    built = kgFor(harness, arm, (assessed, handed) => {
      report = assessed;
      change = handed;
    });
    return [dimensionNamed("wiki"), built.dimension];
  });
  expect(report, "the assessment never ran, so the record carried nothing to read").toBeDefined();
  expect(change, "the assessment was never handed a change set").toBeDefined();
  return {
    job: jobOf(settlement),
    report: report as CommittedGraphAssessmentFindings,
    requests: built?.client.requests.length ?? -1,
    stackId: harness.stackId,
    change: change as CompileChangeInput,
    edges: await storedEdges(harness),
  };
}

/** The `kg` entry of the record's per-dimension lint states, or a named failure. */
function kgStateOf(job: IngestJob | undefined): NonNullable<JobLintState["byDimension"]>["kg"] {
  const kg = lintOf(job).byDimension?.["kg"];
  expect(kg, JSON.stringify(lintOf(job).byDimension)).toBeDefined();
  return kg;
}

/**
 * The two aggregate equalities the record owes its reader, on any arm.
 *
 * Stated here rather than imported because the per-dimension page reconciliation is already the
 * fixture's (`expectReconciles`), and these are the two totals AROUND it: every finding is in exactly
 * one threat bucket or in `untieredCount`, and in exactly one dimension bucket or in `unstampedCount`.
 * A contradiction is not a finding, so these must hold unchanged on both arms.
 *
 * @param lint - The record's lint state.
 */
function expectCountsReconcile(lint: JobLintState): void {
  const counted = Object.values(lint.findingsByThreat).reduce((total, n) => total + (n ?? 0), 0);
  expect(counted + lint.untieredCount).toBe(lint.findingCount);
  const bucketed = Object.values(lint.byDimension ?? {}).reduce(
    (total, state) => total + (state?.findingCount ?? 0),
    0,
  );
  expect(bucketed + (lint.unstampedCount ?? 0)).toBe(lint.findingCount);
}

/**
 * Assert one run SETTLED the way a green graph must, on both arms.
 *
 * Three separate facts, never one: the source landed (the ingest's transaction), the graph exists
 * (the compile's own transaction), and the deterministic lint over that graph completed. A record that
 * collapsed these could report a green run over a graph nobody wrote.
 *
 * @param job - The settled record.
 */
function expectSettledSuccess(job: IngestJob | undefined): void {
  // THE SOURCE LANDED, and the graph's compile is a SEPARATE fact beside it (S6).
  expect(job?.ingest.status, JSON.stringify(job?.ingest)).toBe("succeeded");
  expect(job?.compile?.dimensions?.["kg"]?.state.status).toBe("succeeded");
  expect(lintOf(job).steps?.["kg"]?.status).toBe("complete");
}

/**
 * Assert the record carries EXACTLY ONE question for the opposed pair, at the declared tier.
 *
 * `questions` is where an operator reads a contradiction the engine kept, and making it non-empty is
 * what this whole slice is for: two rows stating `required:positive` and `required:negative` over ONE
 * object are only visible here if the force survived the write, the selector admitted the pair, and the
 * guard decided it.
 *
 * @param job - The settled record.
 */
function expectOneQuestion(job: IngestJob | undefined): void {
  const contradictions = kgStateOf(job)?.contradictions;
  expect(contradictions?.status).toBe("evaluated");
  const questions: readonly JobContradictionQuestion[] = contradictions?.questions ?? [];
  expect(questions).toHaveLength(1);
  // A HIGH is ASKED and never also listed: the frequent list belongs to the other tier.
  expect(contradictions?.reported).toEqual([]);
  expectQuestionAtDeclaredTier(questions[0]);
}

/**
 * Assert one question is the judgement this suite is about: its rule, its handle and the store's token.
 *
 * @param question - The one question the record carried, or `undefined` when it carried none.
 */
function expectQuestionAtDeclaredTier(question: JobContradictionQuestion | undefined): void {
  expect(question?.threat).toBe("HIGH");
  expect(question?.rule).toBe(KG_SEMANTIC_CONTRADICTION_RULE);
  expect(question?.findingId).toMatch(/^kgf:/);
  expect(question?.token).toMatch(/^res_/);
}

/**
 * Assert the two rows the question rests on, and that the engine was actually asked about them.
 *
 * The rows are the fact a write that dropped the force could not have produced: same subject, same
 * predicate, same object, opposed force. The candidate and request counts beside them are the fact
 * that the pair was CONSIDERED rather than merely stored.
 *
 * @param run - One settled arm run.
 */
function expectOpposedPairConsidered(run: ArmRun): void {
  // Sorted because the read is ordered by row id, which Postgres minted and nothing here may depend on.
  const forces = run.edges.map((edge) => `${String(edge.polarity)}/${String(edge.modality)}`).sort();
  expect(forces).toEqual(["negative/required", "positive/required"]);
  const selection = selectCandidatePairs(run.edges, graphChangeFromCompile(run.change, run.stackId));
  expect({ total: selection.totalCandidates, requests: run.requests }).toEqual({ total: 1, requests: 1 });
}

/**
 * The committed settled record: the opposed arm's full job, exported from the pipeline this suite drives.
 *
 * It is PRODUCED, never hand-built. The panel this fixture serves renders against the producer's shape,
 * and a shape its author typed by hand is exactly the drift the fixture exists to end.
 */
const FIXTURE = "settled-record.json";

/** The committed earned-zero record: the SAME pipeline with identical force on both rows. */
const EARNED_ZERO_FIXTURE = "settled-record-earned-zero.json";

/** Where the committed fixtures live, resolved from this file rather than from a working directory. */
const FIXTURE_ROOT = new URL("../../../../test/fixtures/settled-record/", import.meta.url);

/**
 * One committed fixture, parsed as the record the producer wrote.
 *
 * @param name - The fixture's file name.
 * @returns The parsed record.
 */
async function committedRecord(name: string): Promise<IngestJob> {
  return JSON.parse(await readFile(new URL(name, FIXTURE_ROOT), "utf8")) as IngestJob;
}

/**
 * Assert the committed fixture CARRIES the members a panel draws, so a truncated file fails too.
 *
 * The equality in the cases above would pass over two equally empty records, so this is the other
 * half: the HIGH question with its two handles and its judged sentence, `reported: []` beside it, and
 * the surrounding job members a panel reads. A fixture that lost them fails here instead of passing
 * by being empty on both sides.
 *
 * @param record - The committed settled record.
 */
function expectHighQuestionFixture(record: IngestJob): void {
  expectSettledSuccess(record);
  const contradictions = lintOf(record).byDimension?.["kg"]?.contradictions;
  expect(contradictions?.status).toBe("evaluated");
  const question = (contradictions?.questions ?? [])[0];
  expect(question, JSON.stringify(contradictions)).toBeDefined();
  const asked = question as JobContradictionQuestion;
  expect(asked.threat).toBe("HIGH");
  expect(asked.findingId).toMatch(/^kgf:/);
  expect(asked.token).toMatch(/^res_/);
  expect(asked.rule).toBe(KG_SEMANTIC_CONTRADICTION_RULE);
  expect(asked.subject).toContain(TYPE);
  expect(asked.message).toContain(OBJECT);
  expect(contradictions?.reported).toEqual([]);
}

describe("a polarity contradiction, as the SETTLED job record carries it", () => {
  it("carries one question for the opposed pair, at the tier the model declared", async () => {
    const run = await driveArm(OPPOSED_ARM);

    // THE SOURCE LANDED, and the graph's compile is a SEPARATE fact beside it (S6).
    expectSettledSuccess(run.job);
    // THE QUESTION, on the member an operator and the panel actually read.
    expectOneQuestion(run.job);
    // THE ROWS AND THE REQUEST the question rests on.
    expectOpposedPairConsidered(run);
    // THE RECONCILIATION the record owes its reader, unchanged.
    expectCountsReconcile(lintOf(run.job));
    expectReconciles(lintOf(run.job), "kg");
  }, 120_000);

  it("carries NO question when both rows state the SAME force, and the zero is earned", async () => {
    const run = await driveArm(SAME_FORCE_ARM);
    const job = run.job;

    expectSettledSuccess(job);
    const lint = lintOf(job);

    // THE ZERO, and why it is not vacuous. Two different facts produce the same empty lists, and only
    // these counts tell them apart: a pair the selector NEVER ADMITTED is not judged at all, while a
    // pair judged compatible was considered and settled. The engine is asked once per candidate, so a
    // request count of ZERO beside a candidate count of ZERO says this graph was never considered —
    // the admission refused the pair — and not that a model blessed it.
    const contradictions = kgStateOf(job)?.contradictions;
    expect(contradictions?.status).toBe("evaluated");
    expect(contradictions?.questions ?? []).toEqual([]);
    expect(contradictions?.reported ?? []).toEqual([]);
    // THE SELECTOR'S OWN COUNT, over the rows the compile actually wrote and through the projection
    // retrieval uses: no candidate exists for the pair, so nothing was billable.
    const selection = selectCandidatePairs(run.edges, graphChangeFromCompile(run.change, run.stackId));
    expect({ candidates: selection.candidates.length, total: selection.totalCandidates }).toEqual({
      candidates: 0,
      total: 0,
    });
    expect(run.requests, "the engine was asked about a pair the selector never admitted").toBe(0);
    // AND THE GRAPH ITSELF SAYS WHY: two assertions that state the SAME force are ONE row, because the
    // force is part of a relationship's identity (`unique_edge_per_stack` names it). The pair this arm
    // was built to form therefore does not exist to be admitted — the zero is earned by not being
    // considered, at both steps, and never by a judgement nobody asked for.
    expect(run.edges).toHaveLength(1);

    expectCountsReconcile(lint);
    expectReconciles(lint, "kg");
  }, 120_000);
});

/**
 * The committed fixtures, guarded by REGENERATION rather than by a pinned copy of the prose.
 *
 * The cases above prove the pipeline puts the contradiction on the record. These prove the record a
 * panel renders from is the one this pipeline produces TODAY: each drives the same arm, normalises
 * both sides through ONE shared helper, and compares. A producer change that moves any member the
 * panel draws therefore fails here instead of drifting silently away from the fixture.
 */
describe("the committed settled-record fixtures, guarded by regeneration", () => {
  it("regenerates the committed settled fixture and equals it through the shared normaliser", async () => {
    const job = (await driveArm(labelled(OPPOSED_ARM, "fixture-settled"))).job;
    expect(job, "the run never settled a record").toBeDefined();
    const committed = await committedRecord(FIXTURE);
    const normalised = normaliseSettledRecord(job as IngestJob);

    expect(normalised).toEqual(normaliseSettledRecord(committed));
    // NOT VACUOUS: the normaliser is not the identity on a freshly produced record, so the equality
    // above is not two placeholders agreeing about nothing.
    expect(normalised.id).not.toBe((job as IngestJob).id);
    expectHighQuestionFixture(committed);
  }, 120_000);

  it("regenerates the earned-zero fixture, whose zero is the ASSESSED one", async () => {
    const job = (await driveArm(labelled(SAME_FORCE_ARM, "fixture-earned-zero"))).job;
    expect(job, "the run never settled a record").toBeDefined();
    const committed = await committedRecord(EARNED_ZERO_FIXTURE);

    expect(normaliseSettledRecord(job as IngestJob)).toEqual(normaliseSettledRecord(committed));
    expectSettledSuccess(committed);
    // EVALUATED AND EMPTY is the verified clear this arm exists for: never "nobody looked".
    const contradictions = lintOf(committed).byDimension?.["kg"]?.contradictions;
    expect(contradictions?.status).toBe("evaluated");
    expect(contradictions?.questions ?? []).toEqual([]);
    expect(contradictions?.reported ?? []).toEqual([]);
    expect(contradictions?.omittedCount).toBe(0);
  }, 120_000);

  it("normalises idempotently, so the two sides of the equality cannot silently diverge", async () => {
    const job = (await driveArm(labelled(OPPOSED_ARM, "fixture-idempotent"))).job;
    expect(job, "the run never settled a record").toBeDefined();
    const once = normaliseSettledRecord(job as IngestJob);

    expect(normaliseSettledRecord(once)).toEqual(once);
  }, 120_000);
});

/** True when `value` is a plain object, the only shape the diff below descends into. */
function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Every concrete path whose value differs between two records, in document order.
 *
 * Concrete means the index an array element sits at (`ingest.attempts[0].startedAt`) or the key a map
 * entry carries (`compile.dimensions.kg.state.startedAt`) — what a diff can actually observe. The
 * declared table writes those positions as `[]` and `*`, and {@link declaredPattern} is the bridge.
 *
 * @param before - The record as the producer wrote it.
 * @param after - The same record after normalisation.
 * @param path - The concrete path of the node being compared, empty at the root.
 * @returns The concrete paths that differ.
 */
function changedPaths(before: unknown, after: unknown, path = ""): readonly string[] {
  if (Array.isArray(before) && Array.isArray(after)) {
    return before.flatMap((item, index) => changedPaths(item, after[index], `${path}[${index}]`));
  }
  if (isObject(before) && isObject(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
    return keys.flatMap((key) => changedPaths(before[key], after[key], path === "" ? key : `${path}.${key}`));
  }
  return JSON.stringify(before) === JSON.stringify(after) ? [] : [path];
}

/**
 * The pattern one declared path matches, with `[]` standing for an index and `*` for a map key.
 *
 * @param path - A declared path, as `settled-record.meta.json` writes it.
 * @returns The expression a concrete path must match to be disclosed by it.
 */
function declaredPattern(path: string): RegExp {
  const segments = path.split(".").map((segment) => {
    if (segment === "*") return "[^.]+";
    return segment.endsWith("[]") ? `${segment.slice(0, -2)}\\[\\d+\\]` : segment;
  });
  return new RegExp(`^${segments.join("\\.")}$`);
}

/**
 * DISCLOSURE, on the one record that can answer it.
 *
 * The committed fixture is already normalised, so comparing it to itself changes nothing and proves
 * nothing. A freshly settled record is the only place where "what did the normaliser touch" is an
 * observable question — and a member it touches without the meta declaring it is the fixture teaching
 * a panel a false shape by omission: a value it must not draw as fact, drawn as fact.
 */
describe("disclosure, checked against a REAL record", () => {
  it("discloses every member the normaliser changes, and changes something", async () => {
    const job = (await driveArm(labelled(OPPOSED_ARM, "fixture-disclosure"))).job;
    expect(job, "the run never settled a record").toBeDefined();
    const changed = changedPaths(job as IngestJob, normaliseSettledRecord(job as IngestJob));
    // NON-VACUOUS: a real record differs from its normalisation in many members, so an empty diff is
    // the failure this guard exists to catch rather than a pass that proves nothing.
    expect(changed.length).toBeGreaterThan(0);
    const declared = SETTLED_RECORD_MEMBERS.map((member) => declaredPattern(member.path));
    const undisclosed = changed.filter((path) => !declared.some((pattern) => pattern.test(path)));
    expect(undisclosed, "normalised but not disclosed in settled-record.meta.json").toEqual([]);
  }, 120_000);
});
