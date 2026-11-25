/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-gate-combinations.test.ts
 * @description A1, A2 and A3: the contradiction engine needs TWO doors — the switch
 * (`LLMWIKI_CONTRADICTION_ENGINE`, the INTENT to bill) and a credential
 * (`TYPESAFE_API_KEY`, the ABILITY to call) — and each door is proven to be an
 * INDEPENDENT gate rather than one gate wearing two names.
 *
 * ## Why one file holds all three combinations
 *
 * A closed door is only evidence if the same harness demonstrably opens. So the three
 * cases share one change set, one counting edge source and one transport recorder, and
 * the closed-door cases mean something because A3 — same harness, both doors open —
 * records a System One call and reports the `HIGH` finding. A suite that only showed
 * silence would be satisfied by an engine that never runs.
 *
 * ## Why the recorder is a `fetchImpl` and not a scripted client
 *
 * `contradictionRuntime(env, fetchImpl)` is the PRODUCTION env door: it is the function
 * that asks the environment both questions and only then builds the real client. Passing
 * the transport override keeps the real HTTP adapter in the loop — the request is
 * composed, validated and parsed by production code — while making a socket impossible.
 * A scripted `JevDecisionClient` would replace the adapter too, and then "zero calls"
 * would be a claim about the double instead of about the gate.
 */
import { describe, expect, it } from "vitest";

import {
  changeFor,
  contradictionAnswer,
  fanOutEdges,
  fixedEdgeSource,
} from "../contradiction/contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "../contradiction/engine-config.js";
import { scriptedJevClient } from "../jev/doubles.js";
import type { JevFetch } from "../jev/client.js";
import { JEV_SYSTEM_ONE_PATH } from "../jev/types.js";
import { contradictionRuntime, type ContradictionRuntime } from "./contradiction-runtime.js";
import { KG_SEMANTIC_CONTRADICTION_RULE, detectSemanticContradictions } from "./semantic-contradiction.js";

/** The compile's change set: Ada was touched, so her two outgoing edges are the neighbourhood. */
const CHANGE = changeFor(["ent-ada"]);

/** A credential-shaped value that is not a credential; no case spends it. */
const CREDENTIAL = "test-key-not-a-credential";

/** The switch, alone: the intent to bill, with nothing to bill with. */
const SWITCH_ONLY = { LLMWIKI_CONTRADICTION_ENGINE: "1" } as const;

/**
 * A transport that records every URL and answers the most severe contradiction.
 *
 * The record IS the assertion: a run whose gate stayed shut never reaches this function.
 *
 * @returns The URL list and the transport override to hand the runtime builder.
 */
function systemOneRecorder(): { readonly urls: string[]; readonly fetchImpl: JevFetch } {
  const urls: string[] = [];
  const fetchImpl: JevFetch = (url) => {
    urls.push(url);
    return Promise.resolve(
      new Response(JSON.stringify(contradictionAnswer()), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  };
  return { urls, fetchImpl };
}

describe("A1 — a credential WITHOUT the switch buys no call and reports no rule", () => {
  it("builds no runtime, reads no neighbourhood, records no System One URL", async () => {
    const { urls, fetchImpl } = systemOneRecorder();
    const source = fixedEdgeSource(fanOutEdges(2));
    const findings = await detectSemanticContradictions(CHANGE, { source });
    const runtime = contradictionRuntime({ TYPESAFE_API_KEY: CREDENTIAL }, fetchImpl);

    // The credential answers "can we call"; the absent switch answers "do we intend to bill".
    expect(runtime).toBeUndefined();
    expect(findings.map((finding) => finding.rule)).not.toContain(KG_SEMANTIC_CONTRADICTION_RULE);
    expect(findings).toEqual([]);
    expect(source.calls).toBe(0);
    expect(urls).toEqual([]);
  });
});

describe("A2 — the switch WITHOUT a credential buys no call and never throws", () => {
  it("answers undefined instead of reaching the factory that would throw", async () => {
    const { urls, fetchImpl } = systemOneRecorder();
    const source = fixedEdgeSource(fanOutEdges(2));
    // `createJevHttpClientFromEnv` throws `JevConfigError` on a missing key, so this call
    // resolving at all is the property: the unconfigured path never asks it.
    const runtime = contradictionRuntime(SWITCH_ONLY, fetchImpl);
    const findings = await detectSemanticContradictions(CHANGE, { source });

    expect(runtime).toBeUndefined();
    expect(findings.map((finding) => finding.rule)).not.toContain(KG_SEMANTIC_CONTRADICTION_RULE);
    expect(findings).toEqual([]);
    expect(source.calls).toBe(0);
    expect(urls).toEqual([]);
  });
});

describe("A3 — the switch AND a credential: the assessment runs and the HIGH finding appears", () => {
  it("bills one System One call and reports the contradiction as a HIGH finding", async () => {
    // The positive control for both closed-door cases above: identical harness, both doors open.
    const { urls, fetchImpl } = systemOneRecorder();
    const source = fixedEdgeSource(fanOutEdges(2));
    const runtime = contradictionRuntime({ ...SWITCH_ONLY, TYPESAFE_API_KEY: CREDENTIAL }, fetchImpl);
    if (runtime === undefined) throw new Error("both doors were open, so a runtime must exist");

    const findings = await detectSemanticContradictions(CHANGE, { source, runtime });
    const [finding] = findings;

    expect(urls).toHaveLength(1);
    expect(urls[0]?.endsWith(JEV_SYSTEM_ONE_PATH)).toBe(true);
    expect(findings).toHaveLength(1);
    expect(finding?.rule).toBe(KG_SEMANTIC_CONTRADICTION_RULE);
    expect(finding?.threat).toBe("HIGH");
    expect(finding?.tier).toBe("provider-judgement");
  });
});

describe("A1b — a runtime whose own switch is off answers [] before opening the port", () => {
  it("reads no neighbourhood and records no System One URL", async () => {
    // The rule's OWN guard (`semantic-contradiction.ts:157`): a runtime can reach it with the
    // switch off — the env door answers `undefined` first — so the branch is a second barrier,
    // not a duplicate. Handing a ready contradiction answer proves the barrier, not dead wiring.
    const { urls, fetchImpl } = systemOneRecorder();
    const source = fixedEdgeSource(fanOutEdges(2));
    const configured = contradictionRuntime({ TYPESAFE_API_KEY: CREDENTIAL }, fetchImpl);
    const runtime: ContradictionRuntime = {
      client: scriptedJevClient([contradictionAnswer()]),
      model: "jev-test",
      config: parseContradictionEngineConfig({}),
    };

    expect(configured).toBeUndefined();
    expect(runtime.config.enabled).toBe(false);
    const findings = await detectSemanticContradictions(CHANGE, { source, runtime });

    expect(findings).toEqual([]);
    expect(source.calls).toBe(0);
    expect(urls).toEqual([]);
  });
});
