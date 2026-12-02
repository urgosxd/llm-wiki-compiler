/**
 * @file packages/api/src/host/api-kg-engine-high.test.ts
 * @description The KG lint's ENGINE arm, end to end onto the JOB record: the contradiction engine
 * really executes over the stored graph, a `HIGH` comes out of it, and what the human reads on the
 * settled job is that judgement — uncapped, as a question with its own token.
 *
 * ## Why the engine is driven here and not through the spawned surface
 *
 * The engine's substitutable adapter is an IN-MEMORY client (`core/jev/doubles.ts`,
 * `scriptedJevClient`), and a spawned `dist/api.js` builds its own runtime from the environment
 * (`core/lint/contradiction-runtime.ts:57-67`, `createJevHttpClientFromEnv`). A JavaScript object
 * cannot cross a process boundary, so the double is reachable only in-process — which is why this
 * arm runs the REAL assessment over a REAL Postgres and hands its REAL report to the REAL job
 * pipeline, instead of being faked with a literal `threat: "HIGH"` value in a fixture.
 *
 * ## What makes it non-vacuous, in the order it matters
 *
 * 1. The double COUNTS. A `HIGH` can be constructed by any fixture; the counter is what says the
 *    engine was asked, and the anti-vacuity red recorded in this commit's handoff is the same case
 *    with the double answering nothing — the `HIGH` disappears and this file fails.
 * 2. The threat is the judgement's: `HIGH` is what the engine said, and `kg.semantic-contradiction`
 *    is the id the rule declares for it (`core/lint/semantic-contradiction.ts:85`).
 * 3. The uncapped side is `questions`, one entry per `HIGH` with its token; `reported` is the capped
 *    side and a `HIGH` never appears there (`jobs/lint-findings.ts`, `contradictionsStateOf`).
 *
 * ## What this file does NOT assert
 *
 * It does not tie a rule CLASS to the layer that produced it. The engine emits the three
 * `kg.semantic-*` ids and nothing else (`rule-catalog.ts:100-104`), and no site routes a judgement
 * into a deterministic id, so "semantic because the engine" would be an inference about
 * provenance that this record cannot carry — the assertion is the rule id and its tier.
 */
import { afterAll, describe, expect, it } from "vitest";

// FIRST: the job fixture registers the module doubles this pipeline needs. See its header.
import { dimensionNamed, jobOf, lintOf, releaseScratchRoots, runJobWith } from "../../../../test/fixtures/ingest-job-run.js";
import { createKgPostgresHarness } from "../../../../test/fixtures/kg-postgres.js";

import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";

import { classified, contradictionAnswer, enabledRuntime } from "../../../llmwiki-kg/ts/src/core/contradiction/contradiction-test-fixtures.js";
import type { JevScriptStep } from "../../../llmwiki-kg/ts/src/core/jev/doubles.js";
import { assessCommittedGraphChange } from "../../../llmwiki-kg/ts/src/core/lint/committed-graph-assessment.js";
import type { CommittedContradictionFinding, CommittedGraphAssessmentFindings } from "../../../llmwiki-kg/ts/src/core/lint/committed-graph-assessment.js";
import { KG_SEMANTIC_CONTRADICTION_RULE } from "../../../llmwiki-kg/ts/src/core/lint/semantic-contradiction.js";


/** This suite's own database, with a Stack already provisioned. */
const harness = await createKgPostgresHarness("kg-engine-high");

/** How long one engine-backed case may take: no socket is opened, so this is generous. */
const TEST_TIMEOUT_MS = 60_000;

/**
 * The CLOSED threat vocabulary, as the reader validates it.
 *
 * Their panel validates `threat` against a closed order and drops the whole dimension entry on an
 * unknown token — counts, box and questions all vanish with no visible error — so this set is the
 * pin that turns a future silent panel-wide disappearance into a red here.
 */
const THREATS: ReadonlySet<string | undefined> = new Set(["HIGH", "MEDIUM", "LOW"]);

/** The shape the two helpers read: the kg dimension's contradictions member. */
type State =
  | {
      questions?: readonly { findingId?: string; token?: string; threat?: string }[];
      reported?: readonly { threat?: string }[];
      omittedCount?: number;
      status?: string;
    }
  | undefined;

/** The rule the edge pass reports a judged contradiction under. */
const SEMANTIC_RULE = KG_SEMANTIC_CONTRADICTION_RULE;

afterAll(async () => {
  await harness.cleanup();
  await releaseScratchRoots();
});

/**
 * The runtime a deployment that configured the engine would build, over the scripted double.
 *
 * The client comes back BESIDE the runtime because its request log is the counter: a runtime alone
 * hides how many questions the engine was actually asked, and that count is assertion 1.
 *
 * @param steps - What the engine answers; one entry per request it is expected to make.
 * @returns The runtime the rule reads, and the double that recorded the questions.
 */
function scriptedRuntime(steps: readonly JevScriptStep[]) {
  const { runtime, client } = enabledRuntime(steps);
  return { runtime, client };
}

/**
 * Assess the seeded change through the real seam, insisting it completed.
 *
 * @param entityIds - The folded name→row-id map the change set carries.
 * @param runtime - The engine runtime, or absent to run with no engine configured at all.
 * @returns The report, narrowed to the evaluated arm.
 */
async function assessed(
  entityIds: Map<string, string>,
  runtime: Parameters<typeof assessCommittedGraphChange>[0]["runtime"],
  writtenRelationships = 2,
) {
  const report = await assessCommittedGraphChange({
    stackId: harness.stackId,
    change: { entityIds, writtenRelationships },
    databaseUrl: harness.url,
    runtime,
  });
  expect(report?.status, JSON.stringify(report)).toBe("evaluated");
  if (report?.status !== "evaluated") throw new Error("unreachable: asserted above");
  return report;
}

/**
 * Carry one real report onto the settled job record and read its kg contradictions member.
 *
 * @param report - The engine's own report.
 * @returns The record's `lint`, and that dimension's contradictions state.
 */
async function jobContradictionsOf(report: CommittedGraphAssessmentFindings) {
  const lint = lintOf(
    jobOf(
      await runJobWith(() => [
        dimensionNamed("wiki"),
        dimensionNamed("kg", { contradictions: { dimension: "kg", ...report } }),
      ]),
    ),
  );
  const state = lint.byDimension?.["kg"]?.contradictions;
  expect(state, JSON.stringify(lint.byDimension)).toBeDefined();
  return state;
}

/** One entity row, inserted with the columns the graph reader projects. */
async function insertEntity(name: string, type: string): Promise<string> {
  const id = randomUUID();
  await harness.db.execute(sql`
    insert into ontology_entities (id, stack_id, name, type, confidence, verified)
    values (${id}, ${harness.stackId}, ${name}, ${type}, 0.75, true)
  `);
  return id;
}

/** One ACCEPTED edge, so the pair the engine is asked about is a pair of live rows. */
async function insertEdge(from: string, to: string, type: string): Promise<void> {
  await harness.db.execute(sql`
    insert into ontology_relationships
      (id, stack_id, from_entity_id, to_entity_id, type, confidence, ontology_verdict)
    values (${randomUUID()}, ${harness.stackId}, ${from}, ${to}, ${type}, 0.75, 'accepted')
  `);
}

/**
 * Seed the smallest real graph that CAN contradict: two edges leaving one subject.
 *
 * Both edges assert what the same subject requires and name different objects, which is the pair the
 * edge pass retrieves. Nothing is inserted by the assessment, and nothing the engine reads is
 * synthesized: the neighbourhood it walks is these three rows.
 *
 * @param suffix - Disambiguates one case's rows from another's: entity names are unique per Stack.
 * @returns The folded name→row-id map the change set carries.
 */
/**
 * Assess the SAME rows with one scripted answer, and answer the tiers it produced.
 *
 * The request counter is asserted here so every caller inherits the anti-vacuity fact: an empty result
 * means the engine JUDGED, never that it was never asked.
 *
 * @param entityIds - The graph, already seeded.
 * @param step - The single answer the double gives.
 * @returns The distinct threats the report carried, in report order.
 */
async function threatsFor(entityIds: Map<string, string>, step: JevScriptStep): Promise<readonly string[]> {
  const { runtime, client } = scriptedRuntime([step]);
  const report = await assessed(entityIds, runtime, 4);
  expect(client.requests.length, "the engine was never asked").toBeGreaterThanOrEqual(1);
  return [...new Set(report.findings.map((finding) => finding.threat))];
}

async function seedContradictingPair(suffix: string): Promise<Map<string, string>> {
  // Classes the default catalog does NOT declare, on purpose: a touched entity of a declared class
  // is a billed node-ontology candidate, and this case is about the EDGE rule reaching the record.
  // That is the same choice `contradiction-test-fixtures.ts` records for its own fixtures.
  const subject = `runbook${suffix}`;
  const first = `política de retención${suffix}`;
  const second = `política de borrado${suffix}`;
  const runbookId = await insertEntity(subject, "servicio");
  const firstId = await insertEntity(first, "norma");
  const secondId = await insertEntity(second, "aviso");
  await insertEdge(runbookId, firstId, "CITA");
  await insertEdge(runbookId, secondId, "CITA");
  return new Map([
    [subject, runbookId],
    [first, firstId],
    [second, secondId],
  ]);
}

/**
 * The UNCAPPED side: one question per judgement the engine made, at ITS OWN tier.
 *
 * @param state - The kg dimension's contradictions state from the settled record.
 * @param findings - The engine's own findings, so the pairing is checked against them.
 */
function expectEveryQuestion(state: State, findings: readonly CommittedContradictionFinding[]): void {
  expect(state?.status).toBe("evaluated");
  expect(state?.questions).toHaveLength(findings.length);
  expect(state?.questions?.map((question) => question.findingId).sort()).toEqual(
    findings.map((finding) => finding.findingId).sort(),
  );
  expect([...new Set(state?.questions?.map((question) => question.threat))].sort()).toEqual(["HIGH", "MEDIUM"]);
}

/**
 * The two properties of the pair of lists: a token only where a block exists, and the closed
 * vocabulary the reader validates against.
 *
 * A token is minted by the store for the grave judgements whose resolution flow exists, so a MEDIUM
 * question carries the judgement and no handle — an asymmetry this payload states rather than hides.
 * The CLOSED-UNION pin is here because their panel drops the WHOLE dimension entry on an unknown
 * token: counts, box and questions vanish with no visible error, so a future widening that invented
 * a tier would be a silent panel-wide disappearance. Here it is a red.
 *
 * @param state - The kg dimension's contradictions state from the settled record.
 */
function expectTokenAndVocab(state: State): void {
  const high = state?.questions?.filter((question) => question.threat === "HIGH") ?? [];
  expect(high[0]?.token).toMatch(/^res_[0-9a-f]{32}$/);
  expect(state?.questions?.filter((question) => question.threat === "MEDIUM").every((question) => question.token === undefined)).toBe(true);
  const emitted = [...(state?.questions ?? []).map((question) => question.threat), ...(state?.reported ?? []).map((finding) => finding.threat)];
  expect(emitted.every((threat) => THREATS.has(threat))).toBe(true);
  // The capped side keeps its definition: the NON-GRAVE judgements, capped, and never a HIGH.
  expect(state?.reported?.every((finding) => finding.threat !== "HIGH")).toBe(true);
  expect(state?.omittedCount).toBe(0);
}

/**
 * The script for the two-pair payload: ONE grave answer and four mild ones.
 *
 * Five steps: the engine asks once per candidate it forms, in an order that is its own, so the
 * assertions read the tiers as a SET rather than relying on which candidate came first.
 */
const TWO_TIERS = [
  contradictionAnswer(),
  classified("direct_contradiction", 0.9, "low"),
  classified("direct_contradiction", 0.9, "low"),
  classified("direct_contradiction", 0.9, "low"),
  classified("direct_contradiction", 0.9, "low"),
];

/**
 * Seed the two contradicting pairs this case's payload needs, in one change set.
 *
 * @returns The folded name→row-id map of BOTH pairs, for one assessment.
 */
async function seedTwoPairs(): Promise<Map<string, string>> {
  const entityIds = await seedContradictingPair("-high");
  for (const [name, id] of await seedContradictingPair("-high2")) entityIds.set(name, id);
  return entityIds;
}

describe("the KG engine really runs, and its HIGH reaches the job record", () => {
  it("reports the engine's HIGH as an uncapped question on the settled job", async (ctx) => {
    if (!harness.reachable) {
      ctx.skip("no database reachable for this suite");
      return;
    }
    // TWO pairs, one payload: "todo viaja al job", as data.
    const entityIds = await seedTwoPairs();
    const { runtime, client } = scriptedRuntime(TWO_TIERS);
    // ── A1 and A2: the engine EXECUTED, and the judgement it returned is grave. ─────────────────
    const report = await assessed(entityIds, runtime, 4);
    // The counter is the non-vacuity fact: a HIGH this test wrote itself would pass without an engine.
    expect(client.requests.length).toBeGreaterThanOrEqual(1);
    expect(report.findings.filter((finding) => finding.threat === "HIGH").map((finding) => finding.rule)).toEqual([SEMANTIC_RULE]);
    // The engine produced BOTH tiers over one graph; the payload below must carry both.
    expect([...new Set(report.findings.map((finding) => finding.threat))].sort()).toEqual(["HIGH", "MEDIUM"]);
    // ── A3 and A4: the record asks about it, uncapped, and lists nothing grave. ─────────────────
    const state = await jobContradictionsOf(report);
    expectEveryQuestion(state, report.findings);
    expectTokenAndVocab(state);
  }, TEST_TIMEOUT_MS);

  /**
   * The CONSEQUENCE, both sides, at the site that decides it — and the TIER the engine's own
   * heuristic produced.
   *
   * `contradiction-store.ts:452` is `if (finding.threat === "HIGH")`: a grave judgement becomes an
   * open block whose token the record lists under `questions`, while anything else is only reported.
   * So the same engine, the same rows and the same code path run twice with ONE variable changed —
   * the vendor's band — and the record must move exactly where that branch says it moves.
   *
   * ## Why MEDIUM exists at all, and where it is allowed to appear
   *
   * A semantic finding's tier is the JUDGEMENT's, never a rule default: `axesOf`
   * (`core/lint/semantic-contradiction.ts:212-224`) spreads `judgedThreat(judgement)`, and
   * `judgedThreat` (`core/lint/semantic-judgement.ts:123-133`) answers `HIGH` only for an `error`
   * band above the confidence floor and `MEDIUM` otherwise. `RULE_THREATS`
   * (`core/lint/rule-catalog.ts:165-176`) is typed over `DeterministicRuleId` alone and therefore
   * cannot answer for a semantic id — the two engines carry their tier in different places by design.
   *
   * `MEDIUM_IS_MCP_ONLY` (`packages/llmwiki-kg/ts/src/mcp/flow-surface.ts:197-213`) is quoted rather
   * than paraphrased by the surface register, and its sentence settles this file: "VISIBILITY moved:
   * a MEDIUM contradiction judged on an ingest is now carried by the ingest job's own record
   * (`byDimension.kg.contradictions`), so an operator watching a job sees it without an MCP session.
   * RESOLUTION did not move, and no HTTP route serves one." So MEDIUM is VISIBLE here on the capped
   * `reported` side and gets no `questions` entry, because a question IS a resolution handle and the
   * resolution flow is HIGH-only. **That sentence is WITHDRAWN and this case now pins the widening
   * it was retired for: "todo viaja al job" (human, 2026-12-01) means every judged contradiction is
   * asked about, at its own tier.**
   *
   * `lint-verdict.ts:147` (`threatOf(finding) === "HIGH"`) is not a site this can be pinned at: the
   * verdict is computed over `LintResult`s (the deterministic fold), while a judged contradiction
   * travels BESIDE the counts and never inside them (`jobs/run.ts`, `contradictionsStateOf`), so no
   * contradiction row reaches `lintVerdict`. Asserting a verdict change would invent behaviour.
   */
  it("asks about the engine's MEDIUM too, at the tier the heuristic gave it", async (ctx) => {
    if (!harness.reachable) {
      ctx.skip("no database reachable for this suite");
      return;
    }
    const entityIds = await seedContradictingPair("-medium");
    // The band is the whole difference: `low` is not an `error` band, so `judgedThreat` answers
    // MEDIUM for the same contiguous pair the HIGH case judged grave.
    const { runtime, client } = scriptedRuntime([classified("direct_contradiction", 0.9, "low")]);
    const report = await assessed(entityIds, runtime, 4);
    // The engine ran here too, so the tier below is a judgement and not a literal.
    expect(client.requests.length).toBeGreaterThanOrEqual(1);
    const state = await jobContradictionsOf(report);
    expect(state?.status).toBe("evaluated");
    // VISIBILITY: the judgement is on the record, at the tier the heuristic gave it.
    expect(state?.reported.map((finding) => finding.threat)).toEqual(["MEDIUM"]);
    expect(state?.reported.map((finding) => finding.rule)).toEqual([SEMANTIC_RULE]);
    // The MEDIUM is ASKED about — the widening this case was written as the RED for — and it is
    // asked about at the tier the engine declared, never at the one the payload would prefer.
    expect(state?.questions?.map((question) => question.threat), JSON.stringify(state)).toEqual(["MEDIUM"]);
    // It is on the capped side too: `reported` keeps the definition it had, so a MEDIUM is listed
    // (bounded) and asked about (unbounded) on purpose.
    expect(state?.reported?.map((finding) => finding.threat)).toEqual(["MEDIUM"]);
    expect(state?.omittedCount).toBe(0);
  }, TEST_TIMEOUT_MS);
});

  /**
   * THE BAND DECIDES, AND THE MUTATION MAKES THE HIGH VANISH — one graph, three answers.
   *
   * The cases above seed their OWN graph each, so neither can say the tier is a function of the engine's
   * ANSWER rather than of the rows. This one seeds once and assesses three times over the same rows,
   * changing nothing but the reply:
   *
   *   direct_contradiction + severe → HIGH
   *   direct_contradiction + low    → MEDIUM   (the band moved it, not the classification)
   *   compatible                    → NO finding
   *
   * The last line is the anti-fabrication pin: if a fixture could write this tier, the HIGH would
   * survive an answer saying the pair is compatible. It does not.
   */
describe("the band decides the tier — one graph, three answers", () => {
  it("the band decides the tier, and a compatible answer removes the HIGH: one graph, three answers", async (ctx) => {
    if (!harness.reachable) {
      ctx.skip("no database reachable for this suite");
      return;
    }
    // ONE graph for all three answers: the only variable is what the double replies.
    const entityIds = await seedContradictingPair("-band");
    expect(await threatsFor(entityIds, classified("direct_contradiction", 0.9, "severe"))).toEqual(["HIGH"]);
    expect(await threatsFor(entityIds, classified("direct_contradiction", 0.9, "low"))).toEqual(["MEDIUM"]);
    expect(await threatsFor(entityIds, classified("compatible", 0.9))).toEqual([]);
  }, TEST_TIMEOUT_MS);
});
