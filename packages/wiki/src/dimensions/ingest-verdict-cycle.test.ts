/**
 * @file src/dimensions/ingest-verdict-cycle.test.ts
 * @description S4 of `odd/tasks/kg-cycle-tier.md`: a `kg.relationship-cycle` finding no longer
 * refuses an ingest, so a document whose graph holds a cycle is no longer held for review — while a
 * DIFFERENT rule that declares `HIGH` still refuses it, so the gate did not simply go blind.
 *
 * ## Why this observes the coordinator and not the route's `409`
 *
 * The `409` is not produced by anything in this package: the host maps the refusal this file
 * catches — `IngestBlockedByThreat` — onto
 * `{ code: "ingest_blocked_by_threat" }` with status `409`
 * (`packages/api/src/host/api-resolutions.ts`). So the observable in this zone is the fold's
 * decision: the run COMPLETES, or it refuses with a named cause. A cycle-only run that completes
 * cannot produce a `409`, because nothing else on that path refuses.
 *
 * ## Why the cycle finding is a fixture here, and where its tier is actually pinned
 *
 * A module in the wiki zone may not declare a `wiki -> kg` import (`eslint.config.mjs`,
 * `WIKI_TO_KG`), so this file cannot ask `detectGraphCycles` for the real finding. The finding below
 * is therefore the SHAPE the shipped detector writes — same rule id, same severity, same class, same
 * tier — and the tier's ownership stays where the detector lives:
 * `packages/llmwiki-kg/ts/src/core/lint/graph-cycles.test.ts` asserts `MEDIUM` over stored rows, and
 * `graph-cycles-tier.test.ts` asserts that the tier alone is what the verdict reads. This file pins
 * the CONSEQUENCE: a `kg`-origin finding of this rule is committed rather than held, and a `HIGH`
 * of another rule is still held.
 *
 * ## Why the fixtures module is reused instead of a third copy of the doubles
 *
 * `./finding-provenance.fixtures.ts` already builds the recording handle, the two dimension doubles
 * and their input; `fallow:ci` counted the copies before that module existed. One fold, one harness.
 */
import { describe, expect, it } from "vitest";

import type { LintResult } from "../linter/types.js";
import { IngestBlockedByThreat, ingestDimensions } from "./coordinator.js";
import { STACK_ID, effectsOf, harness } from "./finding-provenance.fixtures.js";

/** The rule this unit demotes: the shipped id, so the case reads as the rule it is about. */
const CYCLE_RULE = "kg.relationship-cycle";

/** A rule this unit does NOT touch, used as the positive control that the gate still refuses. */
const UNCHANGED_HIGH_RULE = "fixture-unchanged-high-threat";

/**
 * The tier the shipped detector declares for a cycle, mirroring
 * `packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts`. The VALUE is owned by
 * `core/lint/graph-cycles.test.ts`, which reads it off the detector over stored rows; this file
 * owns the CONSEQUENCE, so the state it mirrors is the state that decides whether it passes.
 */
const SHIPPED_CYCLE_THREAT = "MEDIUM";

/**
 * One `kg.relationship-cycle` finding, in the shape the detector writes.
 *
 * @param threat - The tier to stamp, so the case can also show its own sensitivity to it.
 * @returns The finding a Stack holding a cycle of a declared acyclic type reports.
 */
function cycleFinding(threat: string): LintResult {
  return {
    rule: CYCLE_RULE,
    severity: "warning",
    class: "relationship",
    file: "kg:relationship/DEPENDS_ON",
    subject: "DEPENDS_ON:11111111-1111-4111-8111-111111111111,22222222-2222-4222-8222-222222222222",
    message:
      'declared acyclic relationship type "DEPENDS_ON" forms a cycle: ' +
      "11111111-1111-4111-8111-111111111111 -> 22222222-2222-4222-8222-222222222222 -> " +
      "11111111-1111-4111-8111-111111111111",
    engine: "deterministic",
    assumption: "closed-world",
    threat: threat as LintResult["threat"],
  } as LintResult;
}

/**
 * One finding of a rule this unit does not touch, declaring the blocking tier.
 *
 * @returns A `kg`-origin `HIGH` the coordinator must still hold the ingest for.
 */
function unchangedHighFinding(): LintResult {
  return {
    rule: UNCHANGED_HIGH_RULE,
    severity: "error",
    file: "kg:document/22222222-2222-4222-8222-222222222222",
    message: `${UNCHANGED_HIGH_RULE} reports something this unit did not change`,
    threat: "HIGH",
  };
}

describe("a cycle no longer refuses an ingest (S4)", () => {
  it("commits a run whose only blocking-dimension finding is a cycle", async () => {
    const fixture = harness({ kg: [cycleFinding(SHIPPED_CYCLE_THREAT)] });

    const outcome = await ingestDimensions(
      fixture.db,
      STACK_ID,
      fixture.input,
      fixture.dimensions,
    );

    // It COMPLETED: an `IngestBlockedByThreat` here would be the `409` this unit removes.
    expect(effectsOf(fixture.record, outcome)).toEqual({
      commits: ["wiki", "kg"],
      discards: [],
      transactions: 1,
      states: ["committed", "committed"],
    });
  });

  it("still refuses, with its cause named, when another rule declares HIGH", async () => {
    const fixture = harness({ kg: [unchangedHighFinding()] });

    const refusal: unknown = await ingestDimensions(
      fixture.db,
      STACK_ID,
      fixture.input,
      fixture.dimensions,
    ).catch((thrown: unknown) => thrown);

    if (!(refusal instanceof IngestBlockedByThreat)) {
      throw new Error(`ingest did not refuse with an IngestBlockedByThreat: ${String(refusal)}`);
    }
    // The refusal is TOKENLESS and says why: this fixture carries no provenance, so nothing is
    // stored for a token to name and the sentence names the structural exits instead
    // (`odd/tasks/wiki-hold-structural-refusal.md` S1, S2). The HELD wording is pinned by
    // `review-hold.test.ts` and `wiki-hold-path-proof.test.ts`, where the causes are judgements.
    expect(refusal.message).toContain(UNCHANGED_HIGH_RULE);
    expect(refusal.pending).toBeUndefined();
    expect(refusal.verdict.decision).toBe("review");
    expect(refusal.verdict.causes.map((cause) => cause.rule)).toEqual([UNCHANGED_HIGH_RULE]);
  });

  it("refuses the very same cycle finding when it carries HIGH, so the case reads the tier", async () => {
    const fixture = harness({ kg: [cycleFinding("HIGH")] });

    await expect(
      ingestDimensions(fixture.db, STACK_ID, fixture.input, fixture.dimensions),
    ).rejects.toBeInstanceOf(IngestBlockedByThreat);
  });
});
