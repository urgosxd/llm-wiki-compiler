/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-gate-barriers.test.ts
 * @description S4: the three barriers that stop the contradiction engine BEFORE it can spend, each
 * asserted at the layer that OWNS it.
 *
 * ## Why this file exists
 *
 * Every one of these barriers survives a second, independent guard further down the path, so the
 * suite stayed green while any single one was deleted: the engine's own arm still answered `[]`
 * when the environment door's switch check was gone, and the door still answered `undefined` when
 * the rule's arm was gone. A behaviour whose only remaining guard is somewhere else is a behaviour
 * with no test — the outcome is reproducible through an accident of defence in depth, not through
 * the code that claims to enforce it.
 *
 * ## Why the cases look like this
 *
 * There is no database, no compile and no engine run here: (a) and (b) are facts about one pure
 * door function, and (c) is a fact about the assessment's first statement. The compile-path suites
 * already own the end-to-end outcomes (`routes/ingest/compile-contradiction-assessment.test.ts`,
 * `-verdict.test.ts`, `-response.test.ts`); this file owns only the barriers themselves.
 *
 * The mutation evidence that each case measures the barrier it names is recorded in the commit that
 * added this file: each guard was removed in turn and the matching case was observed to fail. A
 * barrier test written after the fact can pass for the wrong reason, so that evidence is the point.
 */
import { describe, expect, it } from "vitest";

import { contradictionAnswer, FIXTURE_MODEL } from "../contradiction/contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "../contradiction/engine-config.js";
import type { JevFetch } from "../jev/client.js";
import { scriptedJevClient } from "../jev/doubles.js";
import type { TransactionRunner } from "../../db.js";
import { contradictionRuntime } from "./contradiction-runtime.js";
import type { ContradictionRuntime } from "./contradiction-runtime.js";
import { assessCommittedContradictions } from "./semantic-contradiction.js";

/** A credential-shaped value that is not a credential; no case spends it. */
const CREDENTIAL = "test-key-not-a-credential";

/** The switch, on: the intent to bill, which a credential alone never states. */
const SWITCH_ON = { LLMWIKI_CONTRADICTION_ENGINE: "1" } as const;

/** One change set, so the assessment has something to judge if a barrier ever let it through. */
const CHANGE = { stackId: "stack-1", touchedEntityIds: ["ent-1"], writtenRelationships: 1 };

/**
 * A transport that records being reached, so a constructed client is still no request.
 *
 * @returns The override, and a thunk reporting whether anything asked it for one.
 */
function forbiddenTransport(): { readonly fetchImpl: JevFetch; readonly reached: () => boolean } {
  let called = false;
  const fetchImpl: JevFetch = () => {
    called = true;
    return Promise.reject(new Error("no transport may exist on this path"));
  };
  return { fetchImpl, reached: () => called };
}

describe("(a) a credential WITHOUT the switch buys no runtime", () => {
  it("answers undefined, and the same harness answers a runtime once the switch is on", () => {
    // The positive control is inside the case on purpose: a door that answered `undefined` for
    // EVERY environment would satisfy the closed-door assertion alone and measure nothing.
    const closed = contradictionRuntime(
      { TYPESAFE_API_KEY: CREDENTIAL },
      forbiddenTransport().fetchImpl,
    );
    const open = contradictionRuntime(
      { ...SWITCH_ON, TYPESAFE_API_KEY: CREDENTIAL },
      forbiddenTransport().fetchImpl,
    );

    expect(closed).toBeUndefined();
    expect(open?.config.enabled).toBe(true);
  });
});

describe("(b) a BLANK credential is absent, before the factory that would throw", () => {
  it("answers undefined instead of reaching the factory, and opens no transport", () => {
    const { fetchImpl, reached } = forbiddenTransport();
    // `createJevHttpClientFromEnv` raises `JevConfigError` on a blank key, so this case resolving
    // at all is the property: the door trims and refuses before the factory is asked.
    const runtime = contradictionRuntime({ ...SWITCH_ON, TYPESAFE_API_KEY: "   " }, fetchImpl);

    expect(runtime).toBeUndefined();
    expect(reached()).toBe(false);
  });
});

describe("(c) the rule's own switch-off arm reports the reason and opens no transaction", () => {
  it("answers engine-unconfigured for a disabled runtime and never calls run", async () => {
    let runs = 0;
    const run: TransactionRunner = async () => {
      runs += 1;
      throw new Error("an assessment that cannot run must open no transaction");
    };
    // A runtime the environment door would never build: the arm this case measures is the rule's
    // SECOND barrier, so the runtime is handed over ready with its switch off.
    const disabled: ContradictionRuntime = {
      client: scriptedJevClient([contradictionAnswer()]),
      model: FIXTURE_MODEL,
      config: parseContradictionEngineConfig({}),
    };

    const assessment = await assessCommittedContradictions(CHANGE, { runtime: disabled, run });

    expect(assessment).toEqual({ kind: "not-assessed", reason: "engine-unconfigured" });
    expect(runs).toBe(0);
  });
});
