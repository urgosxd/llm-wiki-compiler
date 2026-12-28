/**
 * @file packages/api/src/host/compile-jobs/compile-job-prose-step.test.ts
 * @description T5/S3: the compile-job prose adapter — explicit `engineOff` skip with reason, scope
 * `"all"` for a recompile-all job, the new counters (pages/claims, created vs updated, cap drops,
 * errors), its own injectable deadline, and the unchanged contradiction table as the findings store.
 *
 * No vendor is called: every active runtime wraps a `ScriptedJevClient`, and every engine-off case
 * asserts the stubbed transport was never reached.
 */
import { afterEach, expect, it, vi } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";
import type {
  ProseCandidate,
  ProseCandidatesPort,
  ProseCandidatesRequest,
} from "@repo/foundation/prose-candidates-port";
import { proseCandidateClaimHash } from "@repo/foundation/prose-candidates-port";

import { parseContradictionEngineConfig } from "../../../../llmwiki-kg/ts/src/core/contradiction/engine-config.js";
import { choiceAnswer, ScriptedJevClient, vendorResponse } from "../../../../llmwiki-kg/ts/src/core/jev/doubles.js";
import type { JevDecisionResponse } from "../../../../llmwiki-kg/ts/src/core/jev/types.js";
import type { ContradictionRuntime } from "../../../../llmwiki-kg/ts/src/core/lint/contradiction-runtime.js";
import { PROSE_JUDGEMENT_QUESTION_ID } from "../../../../llmwiki-kg/ts/src/core/semantic/prose-assess.js";
import { withKgAxisFixture } from "../../../../llmwiki-kg/ts/src/testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../../../../llmwiki-kg/ts/src/testing/kg-axis-suite.js";
import type { CompileJobStepContext } from "./compile-job-seams.js";
import { createProseStep } from "./compile-job-prose-step.js";

/** The cited source identity this suite's port reports. */
const CITED = "compile-prose-step/notes.md";

/** Project root handed to the step; the prose adapter never reads it. */
const ROOT = "/tmp/compile-job-prose-step-root";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** One prose claim candidate on a page. */
function candidate(claimText: string, pageSlug: string): ProseCandidate {
  const spanText = "linea uno\nlinea dos";
  return {
    pageSlug,
    pageLine: 4,
    pageSourceIdentity: null,
    claimText,
    claimHash: proseCandidateClaimHash(claimText, spanText),
    citedFile: "notes.md",
    citation: "notes.md:1-2",
    lineStart: 1,
    lineEnd: 2,
    spanText,
    citedSourceIdentity: CITED,
    contentHash: "h1",
  };
}

/** One scripted contradicted judgement above the prose reporting floor. */
function contradicted(): JevDecisionResponse {
  const probabilities = { CONTRADICTED: 0.9, SUPPORTED: 0.05, INSUFFICIENT_EVIDENCE: 0.05 };
  const choice = choiceAnswer("CONTRADICTED", probabilities, 0.9);
  return vendorResponse({ [PROSE_JUDGEMENT_QUESTION_ID]: choice });
}

/** A scripted runtime with an optional pair ceiling. */
function runtimeFor(client: ScriptedJevClient, maxPairs?: number): ContradictionRuntime {
  const config = parseContradictionEngineConfig({
    LLMWIKI_CONTRADICTION_ENGINE: "1",
    ...(maxPairs === undefined ? {} : { LLMWIKI_CONTRADICTION_MAX_PAIRS: String(maxPairs) }),
  });
  return { client, model: "jev-test", config };
}

/** A port answering `entries` and recording every request it receives. */
function recordingPort(
  entries: readonly ProseCandidate[],
  seen: ProseCandidatesRequest[],
): ProseCandidatesPort {
  return {
    read: (request) => {
      seen.push(request);
      return Promise.resolve(entries);
    },
  };
}

/** The step context for one fixture Stack and environment. */
function stepContext(fixture: KgAxisFixture, env: NodeJS.ProcessEnv): CompileJobStepContext {
  return {
    root: ROOT,
    stackId: fixture.stackId,
    jobId: "cmp_test_job",
    env,
    db: fixture.db,
    now: () => new Date("2024-06-01T00:00:00.000Z"),
    publish: () => undefined,
  };
}

/** The stored run counts of the fixture Stack's prose findings. */
async function findingRuns(fixture: KgAxisFixture): Promise<readonly number[]> {
  const rows = await fixture.client<{ runs: number }[]>`
    select runs from kg_contradiction_findings
     where stack_id = ${fixture.stackId}
     order by finding_id`;
  return rows.map((row) => row.runs);
}

/** One port recording every candidate request for a simulated engine-off case. */
function engineOffStep(seen: ProseCandidatesRequest[]) {
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  const step = createProseStep({ port: recordingPort([candidate("La regla.", "policy")], seen) });
  return { fetchSpy, step };
}

/** A context with a database handle that refuses to open a transaction. */
function unopenedContext(env: NodeJS.ProcessEnv): CompileJobStepContext {
  const db = {
    transaction: () => Promise.reject(new Error("timeout case must not open a transaction")),
  } as unknown as DatabaseHandle;
  return {
    root: ROOT,
    stackId: "00000000-0000-4000-8000-000000000000",
    jobId: "cmp_timeout_job",
    env,
    db,
    now: () => new Date("2024-06-01T00:00:00.000Z"),
    publish: () => undefined,
  };
}

it("skips explicitly with a reason when LLMWIKI_CONTRADICTION_ENGINE is not 1", async () => {
  await withKgAxisFixture("compile-prose-off-switch", async (fixture) => {
    const seen: ProseCandidatesRequest[] = [];
    const { fetchSpy, step } = engineOffStep(seen);
    const outcome = await step(stepContext(fixture, {}));

    expect(outcome.status).toBe("skipped");
    expect(outcome.reasons?.[0]).toContain("LLMWIKI_CONTRADICTION_ENGINE");
    expect(outcome.summary).toContain('scope "all"');
    expect(outcome.counts).toMatchObject({ findingsCreated: 0, findingsUpdated: 0, errors: 0 });
    expect(seen).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

it("skips explicitly with a reason when TYPESAFE_API_KEY is blank", async () => {
  await withKgAxisFixture("compile-prose-off-key", async (fixture) => {
    const seen: ProseCandidatesRequest[] = [];
    const { fetchSpy, step } = engineOffStep(seen);
    const env = { LLMWIKI_CONTRADICTION_ENGINE: "1", TYPESAFE_API_KEY: "   " };
    const outcome = await step(stepContext(fixture, env));

    expect(outcome.status).toBe("skipped");
    expect(outcome.reasons?.[0]).toContain("TYPESAFE_API_KEY is empty");
    expect(seen).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

it("runs scope all and records counts without duplicating the findings DTO", async () => {
  await withKgAxisFixture("compile-prose-all", async (fixture) => {
    const seen: ProseCandidatesRequest[] = [];
    const scripted = new ScriptedJevClient([contradicted()]);
    const step = createProseStep({
      runtime: runtimeFor(scripted),
      port: recordingPort([candidate("La regla se cumple.", "policy")], seen),
    });

    const outcome = await step(stepContext(fixture, {}));

    expect(outcome.status).toBe("warning");
    expect(outcome.summary).toContain('scope "all"');
    expect(outcome.summary).toContain("GET /stacks/:id/contradictions");
    expect(outcome.summary).toContain("cost bound <= 1 JEV call");
    expect(outcome.dimensions).toBeUndefined();
    expect(outcome.lint).toBeUndefined();
    expect(outcome.counts).toMatchObject({
      pagesEvaluated: 1,
      claimsEvaluated: 1,
      pairsJudged: 1,
      pairsDroppedByCap: 0,
      findingsCreated: 1,
      findingsUpdated: 0,
      maxPairs: 200,
      billablePairCeiling: 1,
      errors: 0,
    });
    expect(seen).toEqual([{ stackId: fixture.stackId, changeSet: { scope: "all" } }]);
    expect(await findingRuns(fixture)).toEqual([1]);
  });
});

it("re-uses the stored finding on a second run and counts it updated", async () => {
  await withKgAxisFixture("compile-prose-updated", async (fixture) => {
    const entries = [candidate("La regla se cumple.", "policy")];
    const port = recordingPort(entries, []);
    await createProseStep({
      runtime: runtimeFor(new ScriptedJevClient([contradicted()])),
      port,
    })(stepContext(fixture, {}));

    const secondClient = new ScriptedJevClient([]);
    const second = await createProseStep({
      runtime: runtimeFor(secondClient),
      port,
    })(stepContext(fixture, {}));

    expect(secondClient.requests).toHaveLength(0);
    expect(second.counts).toMatchObject({
      pairsJudged: 0,
      findingsCreated: 0,
      findingsUpdated: 1,
      errors: 0,
    });
    expect(await findingRuns(fixture)).toEqual([2]);
  });
});

it("enforces the pair cap and records the cost bound", async () => {
  await withKgAxisFixture("compile-prose-cap", async (fixture) => {
    const entries = [candidate("Primera regla.", "policy"), candidate("Segunda regla.", "other")];
    const scripted = new ScriptedJevClient([contradicted()]);
    const step = createProseStep({
      runtime: runtimeFor(scripted, 1),
      port: recordingPort(entries, []),
    });

    const outcome = await step(stepContext(fixture, {}));

    expect(scripted.requests).toHaveLength(1);
    expect(outcome.counts).toMatchObject({
      pairsDeduped: 2,
      pairsJudged: 1,
      pairsDroppedByCap: 1,
      droppedDecidable: 0,
      droppedUndecidable: 1,
      maxPairs: 1,
      billablePairCeiling: 1,
    });
    expect(outcome.summary).toContain("LLMWIKI_CONTRADICTION_MAX_PAIRS=1");
    expect(outcome.summary).toContain("cost bound <= 1 JEV call");
  });
});

it("reports a pass failure in reasons and counts instead of swallowing it", async () => {
  await withKgAxisFixture("compile-prose-error", async (fixture) => {
    const scripted = new ScriptedJevClient([new Error("provider refused")]);
    const step = createProseStep({
      runtime: runtimeFor(scripted),
      port: recordingPort([candidate("La regla.", "policy")], []),
    });

    const outcome = await step(stepContext(fixture, {}));

    expect(outcome.status).toBe("failed");
    expect(outcome.counts).toMatchObject({ errors: 1 });
    expect(outcome.reasons?.[0]).toContain("provider refused");
    expect(await findingRuns(fixture)).toEqual([]);
  });
});

it("fails the step with an explicit reason when its own deadline expires", async () => {
  const hanging: ProseCandidatesPort = { read: () => new Promise(() => undefined) };
  const step = createProseStep({
    runtime: runtimeFor(new ScriptedJevClient([])),
    port: hanging,
    timeoutMs: 10,
  });

  const expired = await step(unopenedContext({}));

  expect(expired).toMatchObject({ status: "failed", counts: { errors: 1 } });
  expect(expired.reasons?.[0]).toContain("deadline exceeded");
  expect(expired.reasons?.[0]).toContain("10ms");
});
