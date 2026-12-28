/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-auto-retire.test.ts
 * @description T4 (S3): a reported contradiction whose edge pair is no longer a candidate is
 * auto-retired at the assessment persistence seam — history kept, HIGH block closed, questions
 * cleared and contested dropped — while live candidates, other Stacks and human verdicts survive.
 *
 * ## Why every case drives the real seam
 *
 * The sweep is part of `persistCompileDecisions`, so a case that called the sweep directly would
 * assert a function instead of the product. Each round runs the real assessment over the committed
 * graph and persists it through the compile seam (`contradiction-auto-retire-fixtures.ts`), then
 * reads the finding back through the public readers. Only the edge mutation is fixture SQL, because
 * a rejected or retired row has no lighter test-time shape.
 *
 * ## Why the terminal policy is pinned here
 *
 * Auto-retirement is one-way: when the pair becomes a candidate again the assessment produces the
 * finding again and the upsert refreshes its runs, but the row stays `auto_retired`, the block
 * stays `justified` and the questions and contested mark do not return.
 */
import { expect, it } from "vitest";

import { kgAxisStack, idOf, withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import { classified } from "../contradiction/contradiction-test-fixtures.js";
import {
  persistContradictionFindings,
  resolveContradictionFinding,
} from "./contradiction-store.js";
import type { ContradictionFindingInput } from "./contradiction-store.js";
import { KG_PROSE_CONTRADICTION_RULE } from "./prose-contradiction-rule.js";
import {
  acceptEdges,
  assessedOpposed,
  assessAndPersist,
  blocksOf,
  changeOf,
  composedOf,
  contestedOf,
  expectAutoRetired,
  expectReported,
  only,
  openBlocksOf,
  rejectEdges,
  reportedOpposed,
  retireOpposed,
  seedDistinct,
  seedOpposed,
  storedOf,
  verdictsOf,
} from "../../testing/contradiction-auto-retire-fixtures.js";

it("retires the finding when its two edges become rejected, keeping the row", async () => {
  await withKgAxisFixture("autoretire-rejected", async (fixture) => {
    const { change, edgeIds } = await assessedOpposed(fixture);
    const before = only(await storedOf(fixture));
    expect(before.status).toBe("reported");

    await rejectEdges(fixture, edgeIds);
    await assessAndPersist(fixture, change);

    const after = only(await storedOf(fixture));
    expect(after.findingId).toBe(before.findingId);
    expectAutoRetired(after);
    expect(after.runs).toBe(before.runs);
    expect(after.message).toBe(before.message);
  });
});

it("keeps a reported finding while its pair is still a live accepted candidate", async () => {
  await withKgAxisFixture("autoretire-candidate", async (fixture) => {
    const { change } = await assessedOpposed(fixture);
    await assessAndPersist(fixture, change);

    const row = only(await storedOf(fixture));
    expectReported(row);
    expect(row.runs).toBe(2);
  });
});

it("retires a reported distinct-object finding once its predicate is declared multi-valued", async () => {
  await withKgAxisFixture("autoretire-multivalued", async (fixture) => {
    const { ids } = await seedDistinct(fixture);
    const change = changeOf(fixture, ids);
    await assessAndPersist(fixture, change);
    expect(only(await storedOf(fixture)).status).toBe("reported");

    const second = await assessAndPersist(fixture, change, { multiValued: "USES" });

    expect(second.kind).toBe("assessed");
    if (second.kind !== "assessed") return;
    expect(second.suppressed).toBe(1);
    expect(second.findings).toEqual([]);
    expectAutoRetired(only(await storedOf(fixture)));
  });
});

it("leaves another Stack's reported finding untouched", async () => {
  await withKgAxisFixture("autoretire-isolation", async (fixture) => {
    const other = await kgAxisStack(fixture.client, "autoretire-isolation-other");
    const one = await assessedOpposed(fixture);
    await assessedOpposed(other);

    await rejectEdges(fixture, one.edgeIds);
    await assessAndPersist(fixture, one.change);

    expectAutoRetired(only(await storedOf(fixture)));
    expectReported(only(await storedOf(other)));
  });
});

it("leaves node findings and findings without exactly two relationship sides untouched", async () => {
  await withKgAxisFixture("autoretire-shape", async (fixture) => {
    const { ids, edgeIds } = await seedOpposed(fixture);
    await rejectEdges(fixture, edgeIds);
    const entityId = idOf(ids, "subject");
    const base = {
      rule: "kg.semantic-type-mismatch",
      severity: "warning",
      threat: "MEDIUM",
      tier: "provider-judgement",
      subject: "subject",
      message: "an ineligible shape",
    } as const;
    const findings: readonly ContradictionFindingInput[] = [
      { ...base, id: "kgf:1111111111111111", class: "entity", affectedRows: [{ kind: "entity", rowId: entityId }] },
      { ...base, id: "kgf:2222222222222222", class: "relationship", affectedRows: [{ kind: "relationship", rowId: edgeIds[0]! }] },
    ];
    await fixture.db.transaction((tx) =>
      persistContradictionFindings(tx, fixture.stackId, findings, "ev1:0000000000000000"));

    await assessAndPersist(fixture, changeOf(fixture, ids));

    const rows = await storedOf(fixture);
    expect(rows.map((row) => row.status)).toEqual(["reported", "reported"]);
    expect(rows.every((row) => row.resolvedAt === null)).toBe(true);
  });
});

it("leaves an auto-retired finding unchanged on a later sweep", async () => {
  await withKgAxisFixture("autoretire-idempotent", async (fixture) => {
    const { change, retired } = await retireOpposed(fixture);
    await fixture.client`select pg_sleep(0.01)`;

    await assessAndPersist(fixture, change);

    const again = only(await storedOf(fixture));
    expect(again.status).toBe("auto_retired");
    expect(again.resolvedAt).toBe(retired.resolvedAt);
    expect(again.runs).toBe(retired.runs);
    const outcome = await fixture.db.transaction((tx) =>
      resolveContradictionFinding(tx, fixture.stackId, retired.findingId, "keep_both"));
    expect(outcome.kind).toBe("already_resolved");
  });
});

it("does not overwrite a finding a human already resolved, nor its open block", async () => {
  await withKgAxisFixture("autoretire-manual", async (fixture) => {
    const { change, edgeIds, findingId } = await reportedOpposed(fixture);
    await fixture.db.transaction((tx) =>
      resolveContradictionFinding(tx, fixture.stackId, findingId, "keep_both"));
    const manual = only(await storedOf(fixture));
    await fixture.client`select pg_sleep(0.01)`;

    await rejectEdges(fixture, edgeIds);
    await assessAndPersist(fixture, change);

    const after = only(await storedOf(fixture));
    expect(after.status).toBe("keep_both");
    expect(after.resolvedAt).toBe(manual.resolvedAt);
    expect(await openBlocksOf(fixture)).toHaveLength(1);
  });
});

it("never reopens an auto-retired finding when its pair becomes a candidate again", async () => {
  await withKgAxisFixture("autoretire-terminal", async (fixture) => {
    const { change, edgeIds, retired } = await retireOpposed(fixture);
    await fixture.client`select pg_sleep(0.01)`;

    await acceptEdges(fixture, edgeIds);
    await assessAndPersist(fixture, change);

    const after = only(await storedOf(fixture));
    expect(after.status).toBe("auto_retired");
    expect(after.resolvedAt).toBe(retired.resolvedAt);
    expect(after.runs).toBe(retired.runs + 1);
    expect((await blocksOf(fixture)).map((block) => block.status)).toEqual(["justified"]);
    expect(await openBlocksOf(fixture)).toEqual([]);
    const composed = await composedOf(fixture, retired.findingId);
    expect(composed.questions).toEqual([]);
    expect(composed.token).toBeUndefined();
    expect(await contestedOf(fixture, edgeIds[0]!)).toEqual({ resolution: "unknown" });
  });
});

it("closes the open block, empties questions and drops contested while verdicts remain", async () => {
  await withKgAxisFixture("autoretire-high", async (fixture) => {
    const { change, edgeIds, findingId } = await reportedOpposed(fixture);
    expect(await openBlocksOf(fixture)).toHaveLength(1);
    expect((await composedOf(fixture, findingId)).questions?.length).toBeGreaterThan(0);

    await rejectEdges(fixture, edgeIds);
    await assessAndPersist(fixture, change);

    const blocks = await blocksOf(fixture);
    expect(only(blocks).status).toBe("justified");
    expect(only(blocks).resolvedAt).not.toBeNull();
    expect(await openBlocksOf(fixture)).toEqual([]);
    const composed = await composedOf(fixture, findingId);
    expect(composed.questions).toEqual([]);
    expect(composed.token).toBeUndefined();
    expect(await verdictsOf(fixture)).toHaveLength(1);
  });
});

it("never auto-retires a prose finding, even one naming two rejected relationship rows", async () => {
  await withKgAxisFixture("autoretire-prose", async (fixture) => {
    const { ids, edgeIds } = await seedOpposed(fixture);
    await rejectEdges(fixture, edgeIds);
    const affectedRows = edgeIds.map((rowId) => ({ kind: "relationship" as const, rowId }));
    const base = {
      severity: "warning",
      threat: "MEDIUM",
      tier: "provider-judgement",
      message: "a reported finding naming the same two edges",
      affectedRows,
    } as const;
    const kgFinding: ContradictionFindingInput = {
      ...base, id: "kgf:3333333333333333", rule: "kg.semantic-contradiction",
      class: "relationship", subject: "subject CONTAINS object",
    };
    const proseFinding: ContradictionFindingInput = {
      ...base, id: "kgf:4444444444444444", rule: KG_PROSE_CONTRADICTION_RULE,
      class: "prose", subject: '["concept-page",7,"doc.md",1,2,"abc"]',
      prose: { page: "concept-page", line: 7, citation: "doc.md:1-2" },
    };
    await fixture.db.transaction((tx) =>
      persistContradictionFindings(
        tx, fixture.stackId, [kgFinding, proseFinding], "ev1:0000000000000000"));

    await assessAndPersist(fixture, changeOf(fixture, ids));

    const byId = new Map((await storedOf(fixture)).map((row) => [row.findingId, row]));
    expectAutoRetired(byId.get(kgFinding.id)!);
    expectReported(byId.get(proseFinding.id)!);
  });
});

it("drops the contested mark of an auto-retired finding's verdicts while they remain", async () => {
  await withKgAxisFixture("autoretire-contested", async (fixture) => {
    const answer = classified("direct_contradiction", 0.8, "moderate");
    const { change, edgeIds } = await assessedOpposed(fixture, { answer });
    const edgeId = edgeIds[0]!;
    expect(only(await storedOf(fixture)).threat).toBe("MEDIUM");
    expect(await contestedOf(fixture, edgeId)).toEqual({
      resolution: "contested",
      rules: ["kg.semantic-contradiction"],
    });

    await rejectEdges(fixture, edgeIds);
    await assessAndPersist(fixture, change, { answer });

    expect(only(await storedOf(fixture)).status).toBe("auto_retired");
    expect(await contestedOf(fixture, edgeId)).toEqual({ resolution: "unknown" });
    expect(await verdictsOf(fixture)).toHaveLength(1);
  });
});
