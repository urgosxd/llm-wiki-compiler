/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-auto-retire-probes.test.ts
 * @description T4 verifier probes (S3): the auto-retirement sweep must resolve the SAME effective
 * ontology the assessment uses (default `PRECEDES` antisymmetric floor on an undeclared Stack), stay
 * cap-independent, skip ineligible affected-row shapes and skipped assessments, and close an open
 * HIGH block without appending a resolution event while leaving an answered block untouched.
 *
 * ## Why the undeclared reversal is the load-bearing case
 *
 * `resolveStackOntology(null)` gives the default ontology, whose `PRECEDES` axiom makes an
 * `A PRECEDES B` / `B PRECEDES A` pair a valid candidate producing a finding. A sweep that read the
 * raw column and treated a NULL declaration as "no axiom" retired that finding in the very persist
 * call that stored it. Every case drives the real assessment + `persistCompileDecisions` seam and
 * reads rows back through the public readers.
 */
import { expect, it } from "vitest";

import { resolutionEvents } from "../../routes/contradiction-block-fixtures.js";
import { withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import { defaultOntology } from "../default_ontology.js";
import {
  assessedOpposed,
  assessAndPersist,
  assessReversalTwice,
  blocksOf,
  changeOf,
  expectAllReported,
  expectAutoRetired,
  graphOf,
  mutateSide,
  only,
  persistAssessment,
  rejectEdges,
  resolveBlockForProbe,
  seedGraph,
  storedOf,
} from "../../testing/contradiction-auto-retire-fixtures.js";
import { persistContradictionFindings } from "./contradiction-store.js";
import type { ContradictionFindingInput } from "./contradiction-store.js";

it("keeps a PRECEDES reversal finding on an undeclared Stack under the default axiom", async () => {
  await withKgAxisFixture("probe-default-axiom", async (fixture) => {
    await assessReversalTwice(fixture, false, defaultOntology().antisymmetricRelationshipTypes);
  });
});

it("keeps a PRECEDES reversal finding on a Stack that declared the axiom", async () => {
  await withKgAxisFixture("probe-declared-axiom", async (fixture) => {
    await assessReversalTwice(fixture, true, ["PRECEDES"]);
  });
});

it("does not retire a pair dropped only by the maxPairs cap", async () => {
  await withKgAxisFixture("probe-cap", async (fixture) => {
    const { ids } = await seedGraph(fixture, ["subject", "object a", "object b", "object c"], [
      { from: "subject", to: "object a", type: "USES", polarity: "positive" },
      { from: "subject", to: "object b", type: "USES", polarity: "positive" },
      { from: "subject", to: "object c", type: "USES", polarity: "positive" },
    ]);
    const change = changeOf(fixture, ids);
    await assessAndPersist(fixture, change);
    expect(await storedOf(fixture)).toHaveLength(3);

    const capped = await assessAndPersist(fixture, change, { maxPairs: "1" });

    expect(capped.kind).toBe("assessed");
    if (capped.kind !== "assessed") return;
    expect(capped.truncated).toBe(2);
    const rows = await storedOf(fixture);
    expect(rows).toHaveLength(3);
    expectAllReported(rows);
  });
});

for (const mutation of ["rejected", "retired", "missing"] as const) {
  it(`retires the finding when one edge side is ${mutation}`, async () => {
    await withKgAxisFixture(`probe-side-${mutation}`, async (fixture) => {
      const { change, edgeIds } = await assessedOpposed(fixture);
      await mutateSide(fixture, edgeIds[0]!, mutation);
      await assessAndPersist(fixture, change);

      expectAutoRetired(only(await storedOf(fixture)));
    });
  });
}

/** Findings with 0, 1 or 3 relationship affected rows: none is an edge pair. */
function ineligibleFindings(): readonly ContradictionFindingInput[] {
  const base = {
    rule: "kg.semantic-contradiction",
    severity: "warning",
    threat: "MEDIUM",
    tier: "provider-judgement",
    class: "relationship",
    subject: "shape",
    message: "an ineligible shape",
  } as const;
  const edge = (suffix: string) => ({
    kind: "relationship" as const,
    rowId: `55555555-5555-4555-8555-55555555555${suffix}`,
  });
  return [
    { ...base, id: "kgf:0000000000000000", affectedRows: [] },
    { ...base, id: "kgf:1111111111111111", affectedRows: [edge("1")] },
    { ...base, id: "kgf:2222222222222222", affectedRows: [edge("1"), edge("2"), edge("3")] },
  ];
}

it("skips findings with 0, 1 or 3 relationship affected rows", async () => {
  await withKgAxisFixture("probe-shapes", async (fixture) => {
    const change = changeOf(fixture, new Map());
    await fixture.db.transaction((tx) =>
      persistContradictionFindings(tx, fixture.stackId, ineligibleFindings(), "ev1:0000000000000000"));
    await assessAndPersist(fixture, change);

    const rows = await storedOf(fixture);
    expect(rows).toHaveLength(3);
    expectAllReported(rows);
  });
});

it("does not sweep on a skipped assessment, then retires on the next assessed round", async () => {
  await withKgAxisFixture("probe-skipped", async (fixture) => {
    const { change, edgeIds } = await assessedOpposed(fixture);
    await rejectEdges(fixture, edgeIds);

    await persistAssessment(fixture, change, { kind: "not-assessed", reason: "assessment-failed" });
    expect(only(await storedOf(fixture)).status).toBe("reported");

    await assessAndPersist(fixture, change);
    expect(only(await storedOf(fixture)).status).toBe("auto_retired");
  });
});

it("closes an open HIGH block to justified with no resolution event and lifts the hold", async () => {
  await withKgAxisFixture("probe-event-quiet", async (fixture) => {
    const { change, edgeIds } = await assessedOpposed(fixture);
    expect((await graphOf(fixture)).withheld.edges.count).toBe(2);
    expect(await resolutionEvents(fixture)).toHaveLength(0);

    await rejectEdges(fixture, edgeIds);
    await assessAndPersist(fixture, change);

    const block = only(await blocksOf(fixture));
    expect(block.status).toBe("justified");
    expect(block.resolvedAt).not.toBeNull();
    expect(await resolutionEvents(fixture)).toHaveLength(0);
    const graph = await graphOf(fixture);
    expect(graph.withheld.edges.count).toBe(0);
    expect(graph.edges.map((edge) => edge.id).sort()).toEqual([...edgeIds].sort());
  });
});

it("leaves an already rejected block, its instant and its one event untouched", async () => {
  await withKgAxisFixture("probe-answered-block", async (fixture) => {
    const { change, edgeIds } = await assessedOpposed(fixture);
    await resolveBlockForProbe(fixture);
    const answered = only(await blocksOf(fixture));
    await fixture.client`select pg_sleep(0.01)`;

    await rejectEdges(fixture, edgeIds);
    await assessAndPersist(fixture, change);

    const after = only(await blocksOf(fixture));
    expect(after.status).toBe("rejected");
    expect(after.resolvedAt).toBe(answered.resolvedAt);
    expect(await resolutionEvents(fixture)).toHaveLength(1);
    expect(only(await storedOf(fixture)).status).toBe("auto_retired");
  });
});
