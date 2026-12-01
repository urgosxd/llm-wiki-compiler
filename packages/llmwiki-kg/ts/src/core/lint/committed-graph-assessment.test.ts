/**
 * @file packages/llmwiki-kg/ts/src/core/lint/committed-graph-assessment.test.ts
 * @description The post-commit assessment seam: it runs the engine over a real stored graph, keeps
 * its findings in `kg_contradiction_findings`, hands back the block a grave judgement opened, and
 * does all of it with NO transaction open while the vendor is being billed.
 *
 * ## What this suite measures that the compile route's suites do not
 *
 * The engine's judgement, the severity gate and the store all have suites of their own. What no
 * suite could measure before is this SEAM: a caller that is not the compile route, running the same
 * assessment after its own transaction committed. So the case uses the fixture's REAL database — the
 * rows must actually round-trip through `readContradictionFindings` — and wraps the fixture's runner
 * to answer one question the compile route answers structurally: *was anything open while the
 * vendor was called?*
 *
 * ## Why the transport is recorded rather than scripted
 *
 * A scripted client would hide the boundary under test. The recorder is a `fetch` the runtime owns,
 * so the assertion "no transaction was open when the request left" is taken at the moment the request
 * is made, not inferred afterwards.
 */
import { describe, expect, it } from "vitest";

import { readContradictionFindings } from "./contradiction-store.js";
import { contradictionAnswer } from "../contradiction/contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "../contradiction/engine-config.js";
import type { TransactionRunner } from "../../db.js";
import { withCollidingStack, COLLISION_TYPE } from "../../testing/contradiction-collision.js";
import { contradictionRuntime } from "./contradiction-runtime.js";
import type { ContradictionRuntime } from "./contradiction-runtime.js";
import { assessCommittedGraphChange } from "./committed-graph-assessment.js";
import type { CommittedGraphAssessmentReport } from "./committed-graph-assessment.js";

/** The relationship type the subject asserts twice, about two different objects. */
const TYPE = COLLISION_TYPE;

/**
 * A vendor message that must never reach the published reason.
 *
 * A second thing is being measured by its absence: the reason is a CLASS, and quoting the provider's
 * own words into a job record is the disclosure `measurement.detail` is bounded against.
 */
const CUES_NOT_TO_PUBLISH = "invalid api key: sk-live-not-a-real-credential";

/** The environment a deployment that switched the engine ON would carry, credential included. */
const CONFIGURED_ENV: Readonly<Record<string, string>> = {
  LLMWIKI_CONTRADICTION_ENGINE: "1",
  LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES: TYPE,
  TYPESAFE_API_KEY: "test-key-not-a-credential",
};

/**
 * A runner that counts the transactions it has OPEN, delegating every one to the fixture's own.
 *
 * The count is read from inside the recorded `fetch`: whatever it answers at that instant is the
 * shape of the billed call, observed rather than inferred.
 *
 * @param run - The fixture's runner.
 * @returns The wrapped runner, and an accessor for the open count.
 */
function probedRun(run: TransactionRunner): { run: TransactionRunner; open: () => number } {
  let open = 0;
  const wrapped: TransactionRunner = async (work) => {
    open += 1;
    try {
      return await run(work);
    } finally {
      open -= 1;
    }
  };
  return { run: wrapped, open: () => open };
}

/**
 * A provider that ACCEPTS the request and answers the fixture's judgement.
 *
 * The body is the fixture's own engine answer, so the seam is driven through its real transport path
 * and only the socket is scripted.
 *
 * @returns The response the scripted transport answers with.
 */
const acceptingAnswer = (): Response =>
  new Response(JSON.stringify(contradictionAnswer()), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

/**
 * A provider that REFUSES the credential.
 *
 * 401 is the one status the retry policy will not retry, so the refusal reaches the seam on the FIRST
 * call — the shape of a rotated or unentitled key. The body is vendor text on purpose, so a case can
 * prove the published reason does not carry it.
 *
 * @returns The response the scripted transport answers with.
 */
const refusingAnswer = (): Response =>
  new Response(JSON.stringify({ error: { message: CUES_NOT_TO_PUBLISH } }), {
    status: 401,
    headers: { "content-type": "application/json" },
  });

/**
 * Judge the fixture's colliding graph through the seam, with whatever transport a case declares.
 *
 * ONE harness for both answers, because the boundary it measures is the same in both: the billed call
 * must see zero transactions open, the adapter's real transport path must be the one that runs, and
 * the findings must land in the fixture's own table.
 *
 * @param slug - Names the fixture Stack.
 * @param respond - What the provider answers, called at the moment the request leaves.
 * @returns What the seam reported, what the table holds, and how many transactions were open when the
 *   request left.
 */
async function seamOnCollidingStack(slug: string, respond: () => Response) {
  return await withCollidingStack(slug, async (fixture, ids) => {
    const probe = probedRun((work) => fixture.db.transaction(work));
    let openDuringRequest = -1;
    const fetchImpl = async () => {
      // Sampled at the moment the request is made: the billed call must see ZERO transactions open.
      openDuringRequest = probe.open();
      return respond();
    };
    const report = await assessCommittedGraphChange({
      stackId: fixture.stackId,
      change: { entityIds: ids, writtenRelationships: 2 },
      runtime: contradictionRuntime(CONFIGURED_ENV, fetchImpl),
      databaseUrl: "postgres://never-dialled-by-this-case",
      // The fixture's runner, so the rows land in the fixture's database.
      run: probe.run,
    });
    const stored = await fixture.db.transaction((tx) => readContradictionFindings(tx, fixture.stackId));
    return { report, stored, openDuringRequest };
  });
}

/**
 * Assert the seam's report against the table it wrote to.
 *
 * The report is a union — a judgement, or the failure that replaced one — so a case says WHICH arm it
 * expects before reading it. A case that expected nothing fails here rather than reading `undefined`
 * as a clear graph.
 *
 * @param result - What {@link seamOnCollidingStack} answered.
 */
function expectReportMatchesStore(result: Awaited<ReturnType<typeof seamOnCollidingStack>>): void {
  expect(result.report, JSON.stringify(result.report)).toBeDefined();
  const report = result.report as CommittedGraphAssessmentReport;
  // The engine RAN, and the report says so: an empty findings list here would be a VERIFIED clear, and
  // the status is what makes that readable without guessing.
  expect(report.status).toBe("evaluated");
  if (report.status !== "evaluated") return;
  const findings = report.findings;
  // The engine judged the collision it was shown, at one of its two blocking classes.
  expect(findings.length).toBeGreaterThan(0);
  expect(findings.every((finding) => finding.threat === "HIGH" || finding.threat === "MEDIUM")).toBe(true);
  // ONE SOURCE OF TRUTH: every finding the report carries is a row `list_contradictions` reads.
  expect(result.stored.map((row) => row.findingId).sort()).toEqual(findings.map((finding) => finding.findingId).sort());
  // A grave judgement leaves a block, and the report names its token — the handle a resolver takes.
  const graves = findings.filter((finding) => finding.threat === "HIGH");
  expect(report.openBlocks.map((block) => block.findingId).sort()).toEqual(graves.map((finding) => finding.findingId).sort());
  expect(report.openBlocks.every((block) => block.token.startsWith("res_"))).toBe(true);
}

describe("the committed-graph assessment seam", () => {
  it("stores the findings it judged and answers the block a grave one opened", async () => {
    const result = await seamOnCollidingStack("committed-assessment-store", acceptingAnswer);

    expectReportMatchesStore(result);
    // The billed call happened, and it happened with nothing open.
    expect(result.openDuringRequest).toBe(0);
  });

  it("answers NOT MEASURED, and stores nothing, when no engine is configured", async () => {
    const report = await withCollidingStack("committed-assessment-unconfigured", async (fixture, ids) =>
      await assessCommittedGraphChange({
        stackId: fixture.stackId,
        change: { entityIds: ids, writtenRelationships: 2 },
        // The deployment configured nothing, which is the shipped default.
        runtime: contradictionRuntime({}),
        databaseUrl: "postgres://never-dialled-by-this-case",
        run: (work) => fixture.db.transaction(work),
      }),
    );

    // ABSENT, never `{ findings: [] }`: an engine nobody configured judged nothing.
    expect(report).toBeUndefined();
  });

  it("answers NOT MEASURED instead of rejecting when the graph cannot be reached", async () => {
    // A malformed connection string: the client factory throws before a socket exists, which is the
    // same class of failure as an unreachable host and the fastest one to state.
    const report = await assessCommittedGraphChange({
      stackId: "11111111-1111-1111-1111-111111111111",
      change: { entityIds: new Map([["ada", "11111111-1111-1111-1111-111111111111"]]), writtenRelationships: 1 },
      runtime: contradictionRuntime(CONFIGURED_ENV, async () => new Response("{}", { status: 200 })),
      databaseUrl: "not-a-connection-string",
    });

    // The caller's transaction already committed, so a reporting failure must not become a throw.
    expect(report).toBeUndefined();
  });
});

describe("what the seam answers when the engine could not run", () => {
  it("reports a FAILED assessment, naming the cause class, when the provider refuses the credential", async () => {
    const result = await seamOnCollidingStack("committed-assessment-credentials", refusingAnswer);

    expect(result.report, JSON.stringify(result.report)).toBeDefined();
    const report = result.report as CommittedGraphAssessmentReport;
    // THE ONE FACT THIS CASE EXISTS FOR: no judgement exists, and the report SAYS so instead of
    // answering the empty lists a clear graph answers.
    expect(report.status).toBe("failed");
    if (report.status !== "failed") return;
    // The class an operator acts on, and nothing else: no vendor text, no stack, one line.
    expect(report.reason.startsWith("credentials:")).toBe(true);
    expect(report.reason).not.toContain(CUES_NOT_TO_PUBLISH);
    expect(report.reason).not.toContain("\n");
    // Nothing was judged, so nothing was stored — and the billed call still saw NOTHING open.
    expect(result.stored).toEqual([]);
    expect(result.openDuringRequest).toBe(0);
  }, 30_000);

  it("reports a FAILED assessment, naming the timeout class, when the call outlives its budget", async () => {
    const configured = contradictionRuntime(CONFIGURED_ENV, async () => new Response("{}", { status: 200 }));
    expect(configured).toBeDefined();
    const timedOut: ContradictionRuntime = {
      ...(configured as ContradictionRuntime),
      // The abort type `AbortSignal.timeout` rejects with, thrown as-is: the class is read off the
      // error's TYPE, never off its message.
      client: {
        decide: async () => {
          throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        },
      },
    };

    const report = await withCollidingStack("committed-assessment-timeout", async (fixture, ids) =>
      await assessCommittedGraphChange({
        stackId: fixture.stackId,
        change: { entityIds: ids, writtenRelationships: 2 },
        runtime: timedOut,
        databaseUrl: "postgres://never-dialled-by-this-case",
        run: (work) => fixture.db.transaction(work),
      }),
    );

    expect(report?.status).toBe("failed");
    if (report?.status !== "failed") return;
    expect(report.reason.startsWith("timeout:")).toBe(true);
  }, 30_000);
});

describe("the seam takes the engine's own switch", () => {
  it("exposes the parse of its own config, so the switch above is the engine's and not a local one", () => {
    // No local switch is invented here: the runtime the seam takes is the engine's own answer.
    expect(parseContradictionEngineConfig(CONFIGURED_ENV).enabled).toBe(true);
    expect(parseContradictionEngineConfig({}).enabled).toBe(false);
  });
});
