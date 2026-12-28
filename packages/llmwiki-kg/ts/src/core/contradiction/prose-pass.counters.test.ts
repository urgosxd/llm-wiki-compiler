/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/prose-pass.counters.test.ts
 * @description T5 (S3): the prose pass counters — pages and claims evaluated, findings created vs
 * updated, pairs dropped by the pair cap by class, and the zero counters of an engine-off no-op —
 * while the legacy `runProseContradictionPass` summary keeps its exact served shape.
 *
 * No vendor is called: every runtime wraps a `ScriptedJevClient`.
 */
import { expect, it } from "vitest";

import type {
  ProseCandidate,
  ProseCandidatesChangeSet,
  ProseCandidatesPort,
  ProseCandidatesRequest,
} from "@repo/foundation/prose-candidates-port";
import { proseCandidateClaimHash } from "@repo/foundation/prose-candidates-port";

import { createTransactionRunner } from "../../db.js";
import { withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../../testing/kg-axis-suite.js";
import { choiceAnswer, ScriptedJevClient, vendorResponse } from "../jev/doubles.js";
import type { JevDecisionResponse } from "../jev/types.js";
import type { ContradictionRuntime } from "../lint/contradiction-runtime.js";
import { PROSE_JUDGEMENT_QUESTION_ID } from "../semantic/prose-assess.js";
import { parseContradictionEngineConfig } from "./engine-config.js";
import { runProseContradictionPass, runProseContradictionPassDetailed } from "./prose-pass.js";
import type { ProsePassOutcome } from "./prose-pass.js";

/** The cited source identity the port reports for every candidate in this suite. */
const CITED = "prose-counters/notes.md";

/** One prose candidate on a page, with an exact cited span. */
function candidate(claimText: string, pageSlug: string, pageLine: number): ProseCandidate {
  const spanText = "linea uno\nlinea dos";
  return {
    pageSlug,
    pageLine,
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

/** One scripted contradicted judgement above the reporting floor. */
function contradictedAnswer(): JevDecisionResponse {
  const probabilities = { CONTRADICTED: 0.9, SUPPORTED: 0.05, INSUFFICIENT_EVIDENCE: 0.05 };
  const chosen = choiceAnswer("CONTRADICTED", probabilities, 0.9);
  return vendorResponse({ [PROSE_JUDGEMENT_QUESTION_ID]: chosen });
}

/** An engine runtime over a scripted client, with an optional pair ceiling. */
function runtimeWith(client: ScriptedJevClient, maxPairs?: number): ContradictionRuntime {
  const config = parseContradictionEngineConfig({
    LLMWIKI_CONTRADICTION_ENGINE: "1",
    ...(maxPairs === undefined ? {} : { LLMWIKI_CONTRADICTION_MAX_PAIRS: String(maxPairs) }),
  });
  return { client, model: "jev-test", config };
}

/** A candidates port that always answers `entries` and records every request. */
function portOver(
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

/** The stored finding ids and run counts of the fixture Stack. */
async function storedRuns(
  fixture: KgAxisFixture,
): Promise<readonly { readonly finding_id: string; readonly runs: number }[]> {
  return await fixture.client<{ finding_id: string; runs: number }[]>`
    select finding_id, runs from kg_contradiction_findings
     where stack_id = ${fixture.stackId}
     order by finding_id`;
}

/** The legacy change set the backfill and recompile-all callers use. */
const ALL: ProseCandidatesChangeSet = { scope: "all" };

/** Run the detailed pass over the fixture with a recording port and an injected runtime. */
async function runDetailed(
  fixture: KgAxisFixture,
  entries: readonly ProseCandidate[],
  runtime: ContradictionRuntime,
): Promise<ProsePassOutcome> {
  const run = createTransactionRunner(fixture.db);
  const seen: ProseCandidatesRequest[] = [];
  const port = portOver(entries, seen);
  return await runProseContradictionPassDetailed(run, fixture.stackId, port, ALL, { runtime });
}

it("reports created then updated findings and keeps the legacy summary shape", async () => {
  await withKgAxisFixture("prose-counters-split", async (fixture) => {
    const entries = [candidate("La regla se cumple.", "policy", 7)];
    const run = createTransactionRunner(fixture.db);

    const legacy = await runProseContradictionPass(
      run,
      fixture.stackId,
      portOver(entries, []),
      ALL,
      { runtime: runtimeWith(new ScriptedJevClient([contradictedAnswer()])) },
    );
    expect(legacy).toEqual({
      stackId: fixture.stackId,
      candidatesRead: 1,
      pairsJudged: 1,
      findingsKept: 1,
      engineOff: false,
    });

    const second = await runDetailed(
      fixture,
      entries,
      runtimeWith(new ScriptedJevClient([])),
    );
    expect(second.counters).toMatchObject({
      pagesEvaluated: 1,
      claimsEvaluated: 1,
      pairsDeduped: 1,
      pairsDroppedByCap: 0,
      findingsCreated: 0,
      findingsUpdated: 1,
      errors: 0,
    });
    expect(second.summary.pairsJudged).toBe(0);
    expect(second.summary.findingsKept).toBe(1);
    expect(await storedRuns(fixture)).toHaveLength(1);
  });
});

it("counts cap-dropped pairs by class across two pages", async () => {
  await withKgAxisFixture("prose-counters-cap", async (fixture) => {
    const entries = [
      candidate("Primera regla.", "policy", 7),
      candidate("Segunda regla.", "other", 3),
    ];
    const client = new ScriptedJevClient([contradictedAnswer()]);
    const outcome = await runDetailed(fixture, entries, runtimeWith(client, 1));

    expect(client.requests).toHaveLength(1);
    expect(outcome.counters).toEqual({
      pagesEvaluated: 2,
      claimsEvaluated: 2,
      pairsDeduped: 2,
      pairsDroppedByCap: 1,
      droppedByClass: { decidable: 0, undecidable: 1 },
      findingsCreated: 1,
      findingsUpdated: 0,
      errors: 0,
    });
  });
});

it("counts unique pairs separately from repeated page claims", async () => {
  await withKgAxisFixture("prose-counters-dedupe", async (fixture) => {
    const entries = [
      candidate("La misma regla.", "policy", 7),
      candidate("La misma regla.", "mirror", 9),
    ];
    const client = new ScriptedJevClient([contradictedAnswer()]);
    const outcome = await runDetailed(fixture, entries, runtimeWith(client));

    expect(client.requests).toHaveLength(1);
    expect(outcome.counters).toMatchObject({
      pagesEvaluated: 2,
      claimsEvaluated: 2,
      pairsDeduped: 1,
      findingsCreated: 2,
    });
  });
});

it("answers zero counters when the engine is off", async () => {
  await withKgAxisFixture("prose-counters-off", async (fixture) => {
    const outcome = await runProseContradictionPassDetailed(
      createTransactionRunner(fixture.db),
      fixture.stackId,
      portOver([candidate("La regla se cumple.", "policy", 7)], []),
      ALL,
      { env: {} },
    );

    expect(outcome.summary.engineOff).toBe(true);
    expect(outcome.counters).toEqual({
      pagesEvaluated: 0,
      claimsEvaluated: 0,
      pairsDeduped: 0,
      pairsDroppedByCap: 0,
      droppedByClass: { decidable: 0, undecidable: 0 },
      findingsCreated: 0,
      findingsUpdated: 0,
      errors: 0,
    });
  });
});
