/**
 * @file test/services/kg-engine-high-job.test.ts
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
import type { CommittedGraphAssessmentFindings } from "../../../llmwiki-kg/ts/src/core/lint/committed-graph-assessment.js";
import { KG_SEMANTIC_CONTRADICTION_RULE } from "../../../llmwiki-kg/ts/src/core/lint/semantic-contradiction.js";


/** This suite's own database, with a Stack already provisioned. */
const harness = await createKgPostgresHarness("kg-engine-high");

/** How long one engine-backed case may take: no socket is opened, so this is generous. */
const TEST_TIMEOUT_MS = 60_000;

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
) {
  const report = await assessCommittedGraphChange({
    stackId: harness.stackId,
    change: { entityIds, writtenRelationships: 2 },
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
 * The record's side of the rule, asserted in one place: uncapped question, nothing grave listed.
 *
 * @param state - The kg dimension's contradictions state from the settled record.
 * @param high - The engine's grave findings, so the pairing is checked against them and not a count.
 */
function expectAskedOnlyAboutGrave(
  state: { questions?: readonly { findingId?: string; token?: string; threat?: string }[]; reported?: readonly { threat?: string }[]; omittedCount?: number; status?: string } | undefined,
  high: readonly CommittedContradictionFinding[],
): void {
  expect(state?.status).toBe("evaluated");
  // The UNCAPPED side: one question per HIGH, carrying the finding id and the hold's own token. The
  // token is minted by the store (`contradiction-store.ts`), not derived from the finding, so the
  // assertion is its SHAPE beside the finding it blocks.
  expect(state?.questions).toHaveLength(high.length);
  expect(state?.questions?.[0]?.findingId).toBe(high[0]?.findingId);
  expect(state?.questions?.[0]?.token).toMatch(/^res_[0-9a-f]{32}$/);
  expect(state?.questions?.[0]?.threat).toBe("HIGH");
  // The capped side holds no HIGH: a grave judgement is asked about, never merely listed.
  expect(state?.reported).toEqual([]);
  expect(state?.omittedCount).toBe(0);
}

describe("the KG engine really runs, and its HIGH reaches the job record", () => {
  it("reports the engine's HIGH as an uncapped question on the settled job", async (ctx) => {
    if (!harness.reachable) {
      ctx.skip("no database reachable for this suite");
      return;
    }
    const entityIds = await seedContradictingPair("-high");
    // THREE steps, not one: the engine asks once per candidate it forms, and a script that runs out
    // is reported as an assessment failure rather than a quiet zero (`doubles.ts` refuses to repeat
    // the last answer). A2 below reads how many it actually consumed.
    const { runtime, client } = scriptedRuntime([contradictionAnswer(), contradictionAnswer(), contradictionAnswer()]);
    // ── A1 and A2: the engine EXECUTED, and the judgement it returned is grave. ─────────────────
    const report = await assessed(entityIds, runtime);
    // The counter is the whole non-vacuity fact: a HIGH this test could have written itself would
    // pass every assertion below without the engine ever being asked.
    expect(client.requests.length).toBeGreaterThanOrEqual(1);
    const high = report.findings.filter((finding) => finding.threat === "HIGH");
    expect(high.map((finding) => finding.rule), JSON.stringify(report.findings)).toEqual([SEMANTIC_RULE]);
    // ── A3 and A4: the record asks about it, uncapped, and lists nothing grave. ─────────────────
    expectAskedOnlyAboutGrave(await jobContradictionsOf(report), high);
    // The cap was NOT exercised: one question, one judgement. `questions` is uncapped by contract
    // (`jobs/lint-findings.ts`: one entry per HIGH, never truncated), and one HIGH states the pairing
    // without proving the bound.
  }, TEST_TIMEOUT_MS);

  /**
   * The CONSEQUENCE, both sides, at the site that decides it.
   *
   * `contradiction-store.ts:452` is `if (finding.threat === "HIGH")`: a grave judgement becomes an
   * open block whose token the record lists under `questions`, while anything else is only reported.
   * So the same engine, the same rows and the same code path run twice with ONE variable changed —
   * the vendor's band — and the record must move exactly where that branch says it moves. A case that
   * asserted only the HIGH side could pass on a record that asked about everything.
   *
   * `lint-verdict.ts:147` (`threatOf(finding) === "HIGH"`) is NOT a site this can be pinned at, and
   * that is a fact rather than a shortcut: the verdict is computed over `LintResult`s (the
   * deterministic fold), while a judged contradiction travels BESIDE the counts and never inside them
   * (`jobs/run.ts`, `contradictionsStateOf`), so no contradiction row reaches `lintVerdict`.
   * Asserting a verdict change here would invent behaviour this build does not have.
   */
  it("asks only about the grave judgement, never about the mild one", async (ctx) => {
    if (!harness.reachable) {
      ctx.skip("no database reachable for this suite");
      return;
    }
    const entityIds = await seedContradictingPair("-mild");
    const { runtime } = scriptedRuntime([classified("direct_contradiction", 0.9, "low")]);
    const state = await jobContradictionsOf(await assessed(entityIds, runtime));
    // The MILD judgement is REPORTED and asks nothing: this half is what proves the HIGH case above
    // read the store's branch rather than asking about whatever it found.
    expect(state?.questions).toEqual([]);
    expect(state?.reported.length).toBeGreaterThanOrEqual(1);
    expect(state?.reported.every((finding) => finding.threat !== "HIGH")).toBe(true);
  }, TEST_TIMEOUT_MS);
});
