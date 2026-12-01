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
import type { KgAxisFixture } from "../../testing/kg-axis-suite.js";
import { idOf, withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import { contradictionRuntime } from "./contradiction-runtime.js";
import { assessCommittedGraphChange } from "./committed-graph-assessment.js";

/** The relationship type the subject asserts twice, about two different objects. */
const TYPE = "MENTIONS";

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
 * Store the collision shape: one subject asserting one predicate of two different objects.
 *
 * @param slug - Names the fixture Stack.
 * @param body - The case, given the fixture and the entity ids it stored.
 * @returns Whatever `body` answers.
 */
async function withCollidingStack<T>(
  slug: string,
  body: (fixture: KgAxisFixture, ids: ReadonlyMap<string, string>) => Promise<T>,
): Promise<T> {
  return await withKgAxisFixture(slug, async (fixture) => {
    await fixture.ontology({ entityTypes: ["PERSON"], relationshipTypes: [TYPE] });
    const ids = await fixture.namedEntities([
      { name: "ada", type: "PERSON" },
      { name: "grace", type: "PERSON" },
      { name: "alan", type: "PERSON" },
    ]);
    await fixture.relationships([idOf(ids, "ada"), idOf(ids, "grace"), idOf(ids, "alan")], [
      [TYPE, 0, 1],
      [TYPE, 0, 2],
    ]);
    return await body(fixture, ids);
  });
}

/**
 * Judge the fixture's colliding graph through the seam and read the rows back.
 *
 * @param slug - Names the fixture Stack.
 * @returns What the seam reported, what the table holds, and how many transactions were open when the
 *   request left.
 */
async function assessedOnCollidingStack(slug: string) {
  return await withCollidingStack(slug, async (fixture, ids) => {
    const probe = probedRun((work) => fixture.db.transaction(work));
    let openDuringRequest = -1;
    const fetchImpl = async () => {
      // Sampled at the moment the request is made: the billed call must see ZERO transactions open.
      openDuringRequest = probe.open();
      return new Response(JSON.stringify(contradictionAnswer()), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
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
 * @param result - What {@link assessedOnCollidingStack} answered.
 */
function expectReportMatchesStore(result: Awaited<ReturnType<typeof assessedOnCollidingStack>>): void {
  expect(result.report).toBeDefined();
  const findings = result.report?.findings ?? [];
  // The engine judged the collision it was shown, at one of its two blocking classes.
  expect(findings.length).toBeGreaterThan(0);
  expect(findings.every((finding) => finding.threat === "HIGH" || finding.threat === "MEDIUM")).toBe(true);
  // ONE SOURCE OF TRUTH: every finding the report carries is a row `list_contradictions` reads.
  expect(result.stored.map((row) => row.findingId).sort()).toEqual(findings.map((finding) => finding.findingId).sort());
  // A grave judgement leaves a block, and the report names its token — the handle a resolver takes.
  const graves = findings.filter((finding) => finding.threat === "HIGH");
  expect(result.report?.openBlocks.map((block) => block.findingId).sort()).toEqual(graves.map((finding) => finding.findingId).sort());
  expect(result.report?.openBlocks.every((block) => block.token.startsWith("res_"))).toBe(true);
}

describe("the committed-graph assessment seam", () => {
  it("stores the findings it judged and answers the block a grave one opened", async () => {
    const result = await assessedOnCollidingStack("committed-assessment-store");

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

  it("exposes the parse of its own config, so the switch above is the engine's and not a local one", () => {
    // No local switch is invented here: the runtime the seam takes is the engine's own answer.
    expect(parseContradictionEngineConfig(CONFIGURED_ENV).enabled).toBe(true);
    expect(parseContradictionEngineConfig({}).enabled).toBe(false);
  });
});
