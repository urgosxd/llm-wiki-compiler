/**
 * @file packages/llmwiki-kg/ts/src/core/lint/semantic-contradiction.test.ts
 * @description S1, S2 and S5: the lint rule over the contradiction engine — one contradiction the
 * engine reports becomes exactly ONE finding carrying an explicit `HIGH` threat and a stable id,
 * and an unconfigured engine makes the rule ABSENT at zero cost.
 *
 * ## Why the assertions are the finding's own fields, not "a list is non-empty"
 *
 * The threat is the whole point of this unit: `threatForSeverity` reads `LOW` at every severity, so
 * a finding that reached `HIGH` by severity inference would be indistinguishable in a report from
 * one that declared it. The cases therefore pin `threat`, `tier`, `engine`, `class` and `severity` one
 * by one, and the id equality across two runs is asserted rather than the id's presence — a
 * timestamp or a map-iteration order smuggled into the subject would keep the shape and lose the
 * identity.
 *
 * ## Why "costs nothing" is measured on the port and on the env door
 *
 * `fixedEdgeSource` counts its own reads, so "the engine did no work" is observable as a count of
 * zero instead of a claim about it, and the production runtime builder is asked with an
 * environment that carries no credential: a `TYPESAFE_API_KEY` that is blank must answer
 * `undefined` BEFORE `createJevHttpClientFromEnv` can throw, which is what the fetch recorder
 * proves — a URL reaching it would mean a client existed.
 */
import { describe, expect, it } from "vitest";

import {
  FIXTURE_MODEL as MODEL,
  changeFor,
  contradictionAnswer,
  fanOutEdges,
  fixedEdgeSource,
} from "../contradiction/contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "../contradiction/engine-config.js";
import { scriptedJevClient } from "../jev/doubles.js";
import { contradictionRuntime } from "./contradiction-runtime.js";
import type { ContradictionRuntime } from "./contradiction-runtime.js";
import { KG_SEMANTIC_CONTRADICTION_RULE, detectSemanticContradictions } from "./semantic-contradiction.js";

/** The compile's change set: Ada was touched, so her outgoing edges are the neighbourhood. */
const CHANGE = changeFor(["ent-ada"]);

/**
 * A runtime whose engine switch is on and whose client replays one contradictory answer.
 *
 * @param confidence - The vendor confidence the scripted answer carries.
 * @returns The runtime, and the double it holds.
 */
function contradicting(confidence = 0.9): {
  readonly runtime: ContradictionRuntime;
  readonly client: ReturnType<typeof scriptedJevClient>;
} {
  const client = scriptedJevClient([contradictionAnswer(confidence)]);
  return {
    runtime: { client, model: MODEL, config: parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1" }) },
    client,
  };
}

/**
 * One run of the rule over the same two colliding edges.
 *
 * @param runtime - The runtime to run under.
 * @returns The findings the rule composed.
 */
async function run(runtime: ContradictionRuntime | undefined) {
  const source = fixedEdgeSource(fanOutEdges(2));
  return await detectSemanticContradictions(CHANGE, {
    source,
    ...(runtime === undefined ? {} : { runtime }),
  });
}

describe("S1 — one reported contradiction is one finding, with an explicit HIGH threat", () => {
  it("emits exactly one finding whose threat, tier and class the rule declares itself", async () => {
    const findings = await run(contradicting().runtime);
    const [finding] = findings;

    expect(findings).toHaveLength(1);
    if (finding === undefined) throw new Error("the colliding pair produced no finding");
    expect(finding.rule).toBe(KG_SEMANTIC_CONTRADICTION_RULE);
    // S1: the blocking tier arrives as a WRITTEN threat, the way `kg.relationship-cycle` writes it.
    expect(finding.threat).toBe("HIGH");
    expect(finding.tier).toBe("provider-judgement");
    expect(finding.engine).toBe("semantic");
    expect(finding.class).toBe("relationship");
    expect(finding.severity).toBe("error");
    expect(finding.assumption).toBe("open-world");
  });
});

describe("S6 — two runs over the same input carry the same finding id", () => {
  it("derives the same kgf: id on the second run", async () => {
    const [first] = await run(contradicting().runtime);
    const [second] = await run(contradicting().runtime);

    expect(first?.id).toMatch(/^kgf:[0-9a-f]{16}$/);
    expect(second?.id).toBe(first?.id);
    expect(second?.subject).toBe(first?.subject);
  });
});

describe("S2 — an unconfigured engine makes the rule absent, at zero cost", () => {
  it("answers no findings, reads no neighbourhood and builds no client", async () => {
    const source = fixedEdgeSource(fanOutEdges(2));
    const runtime = contradictionRuntime({});
    const findings = await detectSemanticContradictions(CHANGE, { source });

    expect(runtime).toBeUndefined();
    expect(findings).toEqual([]);
    expect(source.calls).toBe(0);
  });

  it("never constructs a client from a blank credential, and the run still resolves", async () => {
    const urls: string[] = [];
    const runtime = contradictionRuntime({ TYPESAFE_API_KEY: "   " }, (url) => {
      urls.push(url);
      throw new Error("no transport may exist on this path");
    });

    expect(runtime).toBeUndefined();
    await expect(run(runtime)).resolves.toEqual([]);
    expect(urls).toEqual([]);
  });

  it("stays absent when a credential is configured but the engine switch is not on", async () => {
    const runtime = contradictionRuntime({ TYPESAFE_API_KEY: "test-key-not-a-credential" });
    const source = fixedEdgeSource(fanOutEdges(2));

    expect(runtime).toBeUndefined();
    expect(await detectSemanticContradictions(CHANGE, { source })).toEqual([]);
    expect(source.calls).toBe(0);
  });
});
