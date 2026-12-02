/**
 * @file packages/llmwiki-kg/ts/src/core/lint/shape-high-tier.test.ts
 * @description The SHACL adapter's own findings, asserted by `[rule, threat]`: the deterministic HIGH's
 * MECHANISM and its declared TIER, read where the adapter produces them.
 *
 * ## Why this is a complement of `test/dimensions/kg-compile-phase.test.ts`, not a copy
 *
 * That suite's S8.a case declares `requirements` and asserts the CONSEQUENCE — the graph's compile
 * refuses, the source survives, the graph's rows do not — and it never reads a finding's `threat`. So it
 * cannot say which KIND refused: a refusal is a refusal, whatever produced it. This file asks the other
 * half of the question at the other end of the chain: `detectRelationshipConsistency` (the fourth of the
 * five `LINT_DETECTORS`, `lint-stack.ts:157`) turns a violated `requirements` entry into a finding whose
 * `[rule, threat]` pair is `["kg.relationship-required-missing", "HIGH"]`, and that pair is asserted
 * here BY NAME. Between the two files the chain is closed: this one proves the tier, that one proves the
 * gate that consumes it.
 *
 * ## The both-sides discipline
 *
 * A tier assertion over a graph that violates nothing proves nothing, so the second case declares the
 * SAME shapes with a bound its graph meets and expects `[]`. Without it, a detector that reported the
 * rule unconditionally would pass the first case alone.
 */
import { describe, expect, it } from "vitest";

import { freshDatabaseUrl } from "../../schema-open-classification-harness.js";
import { kgAxisStack } from "../../testing/kg-axis-suite.js";
import { withClient } from "../../testing/per-run-database.js";
import { detectRelationshipConsistency } from "./relationship-consistency.js";

/** The rule the adapter mints, and the tier its rule declares (`core/rdf/rules.ts:185`, `:209`). */
const RULE = "kg.relationship-required-missing";
const TIER = "HIGH";

/** One declaration, with the bound the case chooses: the same shapes, a different minimum. */
const declarationWith = (minCount: number, maxCount?: number): object => ({
  entityTypes: ["USE_CASE"],
  relationshipTypes: ["REQUIRES"],
  requirements: [
    { entityType: "USE_CASE", relationshipType: "REQUIRES", minCount, ...(maxCount === undefined ? {} : { maxCount }) },
  ],
});

/**
 * Seed one declared subject and its dependency edges, then run the adapter INSIDE the connection.
 *
 * The adapter has to run inside `withClient`: handing the fixture out of the callback would hand out a
 * closed client, and a closed client is exactly the `CONNECTION_ENDED` this helper was corrected from.
 *
 * @param minCount - The bound the Stack's declaration states.
 * @param edges - How many dependency edges the graph carries.
 * @returns The findings the adapter produced over that graph.
 */
async function findingsFor(
  minCount: number,
  edges: number,
  maxCount?: number,
): Promise<readonly { rule: string; threat?: string }[]> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const fixture = await kgAxisStack(client, `shape-high-tier-${String(minCount)}-${String(maxCount)}-${String(edges)}`);
    await fixture.document();
    await fixture.ontology(declarationWith(minCount, maxCount));
    const ids = await fixture.entities([
      { name: "sujeto-declarado", type: "USE_CASE" },
      { name: "dependencia-uno", type: "COMPONENT" },
      { name: "dependencia-dos", type: "COMPONENT" },
    ]);
    // A triple is `[type, from index, to index]` into the ids just stored, in that order.
    await fixture.relationships(ids, edges === 1 ? [["REQUIRES", 0, 1]] : [["REQUIRES", 0, 1], ["REQUIRES", 0, 2]]);
    return await detectRelationshipConsistency(fixture.db, fixture.stackId);
  });
}

describe("the SHACL adapter's finding carries the tier its rule declares", () => {
  it("a graph that MISSES a declared minimum yields the rule at HIGH, by name", async () => {
    const findings = await findingsFor(2, 1);
    expect(findings.map((finding) => [finding.rule, finding.threat])).toEqual([[RULE, TIER]]);
  });

  it("a graph that EXCEEDS a declared MAXIMUM yields its own rule, never the missing-minimum one", async () => {
    // min 1, max 1, and the graph asserts the relationship TWICE: the fact is an EXCESS, and the rule
    // that reports it must say so. Today both count kinds collapse into one id, which is the wrong
    // sentence for this fact.
    const findings = await findingsFor(1, 2, 1);
    expect(findings.map((finding) => [finding.rule, finding.threat])).toEqual([["kg.relationship-max-count-exceeded", "HIGH"]]);
  });

  it("a graph that MEETS a declared maximum yields nothing", async () => {
    const findings = await findingsFor(1, 1, 1);
    expect(findings).toEqual([]);
  });

  it("a graph that MEETS the same declaration yields nothing", async () => {
    const findings = await findingsFor(1, 2);
    expect(findings).toEqual([]);
  });
});
