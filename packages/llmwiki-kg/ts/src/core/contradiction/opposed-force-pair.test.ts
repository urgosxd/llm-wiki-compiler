/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/opposed-force-pair.test.ts
 * @description The pair a DENIAL makes with its affirmation has to be SEEN: same subject, same
 * predicate, same object, opposite force — admitted by retrieval, decided by the guard, and priced
 * only for the tier.
 *
 * ## The defect this closes, and the distinction it turns on
 *
 * `opposed_polarity` (`core/semantic/guards.ts`) decides `direct_contradiction` for exactly the
 * shape `candidatesWithin` used to skip: two edges naming the SAME object. So the guard's decisive
 * arm was unreachable on a real compile — and the two failures are not the same failure. A pair that
 * is JUDGED COMPATIBLE was considered and settled; a pair that never becomes a candidate was never
 * looked at, and no count anywhere said so. The assertion that tells them apart is
 * `selection.totalCandidates`, which is 0 before the selection admits the class:
 * `assessments: []` alone would also be what a compatible pair produces.
 *
 * ## Why admitting the class is precise rather than permissive
 *
 * The admission is not "two edges about one object". It is only the pair whose two stored forces the
 * guard's OWN opposition table lists — a DECLARATION on the row, not an inference from names,
 * spelling or similarity. Two identical assertions, a row that states no force, and a pair whose
 * modalities make the two compatible are all excluded, and the counter says so: the vendor is asked
 * once for the decidable pair and not at all for the others (the human's ruling is
 * "el vendor jev no es muy caro, quiero precisión", which buys precision, not volume).
 *
 * ## What it still does not do
 *
 * The vendor's position is unchanged: the call still precedes the guards (`assess.ts`), so the
 * decisive arm is paid for and then overrides the answer's classification. Reordering that is a
 * separate slice, and this file asserts only what this slice claims.
 */
import { describe, expect, it } from "vitest";

import { parseContradictionEngineConfig } from "./engine-config.js";
import { selectCandidatePairs } from "./candidates.js";
import {
  FIXTURE_MODEL,
  FIXTURE_STACK,
  changeFor,
  contradictionAnswer,
  fixtureEdge,
  usagePair,
} from "./contradiction-test-fixtures.js";
import { runContradictionEngine } from "./evaluate.js";
import type { RelationshipEdge } from "./types.js";
import { scriptedJevClient } from "../jev/doubles.js";

const SUBJECT = "ent-servicio-pagos";
const OBJECT = "ent-redis";

/** The engine as a caller switches it on, declaring nothing about any predicate. */
const ENABLED = parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1" });

/**
 * One stored row about the fixture object, with the force it states.
 *
 * @param id - The relationship row id.
 * @param polarity - The stored polarity, or `undefined` for a row that states no force.
 * @param modality - The stored modality, or `undefined` for a row that states no force.
 * @returns The edge retrieval would project.
 */
function rowAtObject(
  id: string,
  polarity?: "positive" | "negative",
  modality?: "asserted" | "possible" | "required" | "prohibited",
): RelationshipEdge {
  const edge = fixtureEdge(id, "REQUIERE", OBJECT, SUBJECT);
  return {
    ...edge,
    ...(polarity === undefined ? {} : { polarity }),
    ...(modality === undefined ? {} : { modality }),
  };
}

/** A scripted edge source over one fixed edge list, as the engine's port expects. */
function sourceOf(edges: readonly RelationshipEdge[]): { edgesFor: () => Promise<readonly RelationshipEdge[]> } {
  return { edgesFor: async () => edges };
}

/**
 * Runs the engine over one fixed edge list and reports what retrieval selected and what was billed.
 *
 * @param edges - The neighbourhood retrieval would read.
 * @returns The selection, the run result and the scripted client's request count.
 */
async function runOver(edges: readonly RelationshipEdge[]): Promise<{
  readonly candidates: number;
  readonly totalCandidates: number;
  readonly assessments: Awaited<ReturnType<typeof runContradictionEngine>>["assessments"];
  readonly assessedFindings: number;
  readonly vendorCalls: number;
}> {
  const change = changeFor([SUBJECT], edges.length);
  const selection = selectCandidatePairs(edges, change);
  const client = scriptedJevClient([contradictionAnswer(0.9)]);
  const result = await runContradictionEngine(
    { change, source: sourceOf(edges) },
    { config: ENABLED, client, model: FIXTURE_MODEL },
  );
  return {
    candidates: selection.candidates.length,
    totalCandidates: selection.totalCandidates,
    assessments: result.assessments,
    assessedFindings: result.severity.assessedFindings,
    vendorCalls: client.requests.length,
  };
}

describe("a denial and its affirmation about one object", () => {
  it("is admitted, decided by the guard, and priced only for its tier", async () => {
    const run = await runOver([rowAtObject("r-required", "positive", "required"), rowAtObject("r-not-required", "negative", "required")]);
    // The pair SURVIVED SELECTION. Without this the rest would pass on a pair that was merely
    // judged compatible, which is a different fact and the one that hid the defect.
    expect({ candidates: run.candidates, total: run.totalCandidates }).toEqual({ candidates: 1, total: 1 });
    expect(run.assessments).toHaveLength(1);
    const assessment = run.assessments[0]!.assessment;
    // Decided by the STRUCTURAL rule, and the assessment says which: `buildExplanation` names the
    // basis, so a decided verdict is distinguishable from a model that happened to answer the same.
    expect(assessment.classification).toBe("direct_contradiction");
    expect(assessment.explanation).toContain("opposed_polarity");
    // The tier is the vendor's band, and that is what the one request bought.
    expect(assessment.severityBand).toBe("severe");
    expect(run.vendorCalls).toBe(1);
    expect(run.assessedFindings).toBe(1);
  });

  it("is absent before the class is admitted, and nothing is billed for what is not seen", async () => {
    // The same two rows, read as the PREVIOUS selector read them: the pair never exists, so no
    // assessment, no finding and no request. A compatible VERDICT would have produced a request.
    const edges = [rowAtObject("r-a", "positive", "required")];
    const run = await runOver(edges);
    expect(run.totalCandidates).toBe(0);
    expect(run.assessments).toEqual([]);
    expect(run.vendorCalls).toBe(0);
  });
});

describe("what the admission deliberately excludes", () => {
  it("says nothing about two rows that state the SAME force on one object", async () => {
    const run = await runOver([
      rowAtObject("r-a", "positive", "required"),
      rowAtObject("r-b", "positive", "required"),
    ]);
    expect(run.totalCandidates).toBe(0);
    expect(run.vendorCalls).toBe(0);
  });

  it("says nothing when a row states no force, because absence is not a polarity", async () => {
    const both = await runOver([rowAtObject("r-a"), rowAtObject("r-b")]);
    expect(both.totalCandidates).toBe(0);
    expect(both.vendorCalls).toBe(0);
    // And not even against a row that DOES state one: `null` must not compare as a value.
    const mixed = await runOver([rowAtObject("r-a", "positive", "required"), rowAtObject("r-b")]);
    expect(mixed.totalCandidates).toBe(0);
    expect(mixed.vendorCalls).toBe(0);
  });

  it("says nothing when the two forces are compatible rather than opposed", async () => {
    // S5's own sentence: "may use" against "does not require" is compatible, and the guard's
    // compatibility table already says so. Admitting it would pay to be told what the table knows.
    const run = await runOver([
      rowAtObject("r-may", "positive", "possible"),
      rowAtObject("r-not-required", "negative", "required"),
    ]);
    expect(run.totalCandidates).toBe(0);
    expect(run.vendorCalls).toBe(0);
  });
});

describe("the class the change must leave alone", () => {
  it("still admits the same-subject, different-object collision", async () => {
    const edges = usagePair();
    // `fixtureEdge`'s default subject is the shared fixture's own, so the change set names THAT.
    const selection = selectCandidatePairs(edges, changeFor(["ent-ada"]));
    expect(selection.candidates).toHaveLength(1);
    expect(selection.candidates[0]?.key).toBe(`${FIXTURE_STACK}|ent-ada|uses|obj-postgres|obj-redis`);
  });
});
