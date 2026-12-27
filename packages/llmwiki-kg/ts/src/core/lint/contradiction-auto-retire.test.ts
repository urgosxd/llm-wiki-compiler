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
 * graph and persists it through the real compile seam, then reads the finding back through the
 * public readers (`readContradictionFindings`, `readContradictionBlocks`, the composed report and
 * the served graph). Only the edge mutation is fixture SQL, because a rejected or retired row has
 * no lighter test-time shape.
 *
 * ## Why the terminal policy is pinned here
 *
 * Auto-retirement is one-way: when the pair becomes a candidate again the assessment produces the
 * finding again and the upsert refreshes its runs, but the row stays `auto_retired`, the block
 * stays `justified` and the questions and contested mark do not return.
 */
import { expect, it } from "vitest";

import { kgAxisStack, idOf, withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../../testing/kg-axis-suite.js";
import { persistCompileDecisions } from "../../routes/ingest/compile-stages.js";
import { classified, contradictionAnswer } from "../contradiction/contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "../contradiction/engine-config.js";
import type { GraphChange } from "../contradiction/types.js";
import type { JevDecisionResponse } from "../jev/types.js";
import { scriptedJevClient } from "../jev/doubles.js";
import { readStackGraph } from "../stack_graph.js";
import { readContradictionBlocks } from "./contradiction-quarantine-store.js";
import {
  persistContradictionFindings,
  readContradictionFindings,
  resolveContradictionFinding,
} from "./contradiction-store.js";
import type { ContradictionFindingInput, StoredContradictionFinding } from "./contradiction-store.js";
import { readContradictionVerdicts } from "./contradiction-verdict-store.js";
import { assessCommittedContradictions } from "./semantic-contradiction.js";
import type { ContradictionAssessment } from "./semantic-contradiction.js";
import { lintKgStackWithContradictions } from "./stored-contradictions.js";

/** The ontology every fixture declares so both predicates are coherent with the seeded rows. */
const ONTOLOGY = { entityTypes: ["DOCUMENT"], relationshipTypes: ["CONTAINS", "USES"] };

/** The model id the scripted runtime carries; nothing resolves it. */
const MODEL = "jev-test";

/** The catalog version the classification persistence writes; nothing reads it back here. */
const CATALOG_VERSION = "auto-retire-test";

/** The env name the sweep and the assessment both parse for multi-valued declarations. */
const MULTI_VALUED_ENV = "LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES";

/** One seeded edge: endpoints by fixture name, predicate and stored polarity. */
interface SeedEdge {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly polarity: "positive" | "negative";
}

/** What one graph seed produced: entity ids by name and the stored edge ids. */
interface SeededGraph {
  readonly ids: ReadonlyMap<string, string>;
  readonly edgeIds: readonly string[];
}

/** Store one accepted, asserted `ontology_relationships` row for the fixture Stack. */
async function insertEdge(fixture: KgAxisFixture, ids: ReadonlyMap<string, string>, edge: SeedEdge): Promise<string> {
  const rows = await fixture.client<{ id: string }[]>`
    insert into ontology_relationships
      (stack_id, from_entity_id, to_entity_id, type, polarity, modality, ontology_verdict)
    values (${fixture.stackId}, ${idOf(ids, edge.from)}, ${idOf(ids, edge.to)}, ${edge.type},
            ${edge.polarity}, 'asserted', 'accepted')
    returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("the fixture stored no relationship row");
  return id;
}

/** Seed entities and edges for one Stack, declaring the shared ontology first. */
async function seedGraph(
  fixture: KgAxisFixture,
  names: readonly string[],
  edges: readonly SeedEdge[],
): Promise<SeededGraph> {
  await fixture.ontology(ONTOLOGY);
  const ids = await fixture.namedEntities(names.map((name) => ({ name, type: "DOCUMENT" })));
  const edgeIds: string[] = [];
  for (const edge of edges) edgeIds.push(await insertEdge(fixture, ids, edge));
  return { ids, edgeIds };
}

/** The production-shaped opposed pair: one object named positive and negative by one subject. */
async function seedOpposed(fixture: KgAxisFixture): Promise<SeededGraph> {
  return await seedGraph(fixture, ["subject", "object"], [
    { from: "subject", to: "object", type: "CONTAINS", polarity: "positive" },
    { from: "subject", to: "object", type: "CONTAINS", polarity: "negative" },
  ]);
}

/** The functional-collision pair: one subject and predicate over two distinct objects. */
async function seedDistinct(fixture: KgAxisFixture): Promise<SeededGraph> {
  return await seedGraph(fixture, ["subject", "object a", "object b"], [
    { from: "subject", to: "object a", type: "USES", polarity: "positive" },
    { from: "subject", to: "object b", type: "USES", polarity: "positive" },
  ]);
}

/** The change set naming every seeded entity as touched. */
function changeOf(fixture: KgAxisFixture, ids: ReadonlyMap<string, string>): GraphChange {
  return { stackId: fixture.stackId, touchedEntityIds: [...ids.values()], writtenRelationships: 2 };
}

/** Set the multi-valued declaration env for one call and restore whatever was there before. */
async function withMultiValuedEnv<T>(value: string | undefined, work: () => Promise<T>): Promise<T> {
  const previous = process.env[MULTI_VALUED_ENV];
  if (value === undefined) delete process.env[MULTI_VALUED_ENV];
  else process.env[MULTI_VALUED_ENV] = value;
  try {
    return await work();
  } finally {
    if (previous === undefined) delete process.env[MULTI_VALUED_ENV];
    else process.env[MULTI_VALUED_ENV] = previous;
  }
}

/** What one assessment round varies: the vendor answer and the multi-valued declaration. */
interface RoundOptions {
  readonly multiValued?: string | undefined;
  readonly answer?: JevDecisionResponse | undefined;
}

/** Assess the committed change set and persist it through the real compile seam. */
async function assessAndPersist(
  fixture: KgAxisFixture,
  change: GraphChange,
  options: RoundOptions = {},
): Promise<ContradictionAssessment> {
  const answer = options.answer ?? contradictionAnswer();
  const client = scriptedJevClient(Array.from({ length: 8 }, () => answer));
  const config = parseContradictionEngineConfig({
    LLMWIKI_CONTRADICTION_ENGINE: "1",
    ...(options.multiValued === undefined ? {} : { [MULTI_VALUED_ENV]: options.multiValued }),
  });
  const assessment = await assessCommittedContradictions(change, {
    runtime: { client, model: MODEL, config },
    run: (work) => fixture.db.transaction(work),
  });
  await withMultiValuedEnv(options.multiValued, async () => {
    await fixture.db.transaction((tx) =>
      persistCompileDecisions(tx, {
        stackId: fixture.stackId,
        catalogVersion: CATALOG_VERSION,
        jevModel: "",
        entityIds: new Map(),
        spans: [],
        outcome: undefined,
        assessment,
        change,
      }),
    );
  });
  return assessment;
}

/** Mark every named edge rejected for the production rejection reason. */
async function rejectEdges(fixture: KgAxisFixture, edgeIds: readonly string[]): Promise<void> {
  for (const id of edgeIds) {
    await fixture.client`
      update ontology_relationships
      set ontology_verdict = 'rejected', ontology_rejection_reason = 'SUBJECT_TYPE_NOT_IN_DOMAIN'
      where id = ${id}`;
  }
}

/** Flip every named edge back to accepted and live. */
async function acceptEdges(fixture: KgAxisFixture, edgeIds: readonly string[]): Promise<void> {
  for (const id of edgeIds) {
    await fixture.client`
      update ontology_relationships
      set ontology_verdict = 'accepted', ontology_rejection_reason = null
      where id = ${id}`;
  }
}

/** Read the Stack's findings through the public reader. */
async function storedOf(fixture: KgAxisFixture): Promise<readonly StoredContradictionFinding[]> {
  return await fixture.db.transaction((tx) => readContradictionFindings(tx, fixture.stackId));
}

/** Read every block of the Stack, any status. */
async function blocksOf(fixture: KgAxisFixture) {
  return await fixture.db.transaction((tx) => readContradictionBlocks(tx, fixture.stackId));
}

/** Read the Stack's open-block queue. */
async function openBlocksOf(fixture: KgAxisFixture) {
  return await fixture.db.transaction((tx) =>
    readContradictionBlocks(tx, fixture.stackId, "open"));
}

/** Read the Stack's stored verdicts. */
async function verdictsOf(fixture: KgAxisFixture) {
  return await fixture.db.transaction((tx) => readContradictionVerdicts(tx, fixture.stackId));
}

/** Find one composed finding by id, refusing a missing row. */
async function composedOf(fixture: KgAxisFixture, findingId: string) {
  const report = await lintKgStackWithContradictions(fixture.db, fixture.stackId);
  const finding = report.findings.find((row) => row.id === findingId);
  if (finding === undefined) throw new Error(`the report carried no finding ${findingId}`);
  return finding;
}

/** The derived contradiction mark one served edge carries. */
async function contestedOf(fixture: KgAxisFixture, edgeId: string): Promise<unknown> {
  const result = await fixture.db.transaction((tx) =>
    readStackGraph(tx, { stackId: fixture.stackId, minConfidence: 0, limit: 50 }));
  if (!result.ok) throw new Error("the served graph refused the fixture Stack");
  return result.value.edges.find((edge) => edge.id === edgeId)?.contested;
}

/** The only row of a list, refusing any other length. */
function only<T>(rows: readonly T[]): T {
  const [row] = rows;
  if (row === undefined || rows.length !== 1) {
    throw new Error(`expected one row, found ${String(rows.length)}`);
  }
  return row;
}

it("retires the finding when its two edges become rejected, keeping the row", async () => {
  await withKgAxisFixture("autoretire-rejected", async (fixture) => {
    const { ids, edgeIds } = await seedOpposed(fixture);
    const change = changeOf(fixture, ids);
    await assessAndPersist(fixture, change);
    const before = only(await storedOf(fixture));
    expect(before.status).toBe("reported");

    await rejectEdges(fixture, edgeIds);
    await assessAndPersist(fixture, change);

    const after = only(await storedOf(fixture));
    expect(after.findingId).toBe(before.findingId);
    expect(after.status).toBe("auto_retired");
    expect(after.resolvedAt).not.toBeNull();
    expect(after.runs).toBe(before.runs);
    expect(after.message).toBe(before.message);
  });
});

it("keeps a reported finding while its pair is still a live accepted candidate", async () => {
  await withKgAxisFixture("autoretire-candidate", async (fixture) => {
    const { ids } = await seedOpposed(fixture);
    const change = changeOf(fixture, ids);
    await assessAndPersist(fixture, change);
    await assessAndPersist(fixture, change);

    const row = only(await storedOf(fixture));
    expect(row.status).toBe("reported");
    expect(row.resolvedAt).toBeNull();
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
    const row = only(await storedOf(fixture));
    expect(row.status).toBe("auto_retired");
    expect(row.resolvedAt).not.toBeNull();
  });
});

it("leaves another Stack's reported finding untouched", async () => {
  await withKgAxisFixture("autoretire-isolation", async (fixture) => {
    const other = await kgAxisStack(fixture.client, "autoretire-isolation-other");
    const one = await seedOpposed(fixture);
    const two = await seedOpposed(other);
    await assessAndPersist(fixture, changeOf(fixture, one.ids));
    await assessAndPersist(other, changeOf(other, two.ids));

    await rejectEdges(fixture, one.edgeIds);
    await assessAndPersist(fixture, changeOf(fixture, one.ids));

    expect(only(await storedOf(fixture)).status).toBe("auto_retired");
    const untouched = only(await storedOf(other));
    expect(untouched.status).toBe("reported");
    expect(untouched.resolvedAt).toBeNull();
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
    const { ids, edgeIds } = await seedOpposed(fixture);
    const change = changeOf(fixture, ids);
    await assessAndPersist(fixture, change);
    await rejectEdges(fixture, edgeIds);
    await assessAndPersist(fixture, change);
    const retired = only(await storedOf(fixture));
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
    const { ids, edgeIds } = await seedOpposed(fixture);
    const change = changeOf(fixture, ids);
    await assessAndPersist(fixture, change);
    const findingId = only(await storedOf(fixture)).findingId;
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
    const { ids, edgeIds } = await seedOpposed(fixture);
    const change = changeOf(fixture, ids);
    await assessAndPersist(fixture, change);
    await rejectEdges(fixture, edgeIds);
    await assessAndPersist(fixture, change);
    const retired = only(await storedOf(fixture));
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
    const { ids, edgeIds } = await seedOpposed(fixture);
    const change = changeOf(fixture, ids);
    await assessAndPersist(fixture, change);
    const findingId = only(await storedOf(fixture)).findingId;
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

it("drops the contested mark of an auto-retired finding's verdicts while they remain", async () => {
  await withKgAxisFixture("autoretire-contested", async (fixture) => {
    const { ids, edgeIds } = await seedOpposed(fixture);
    const change = changeOf(fixture, ids);
    const answer = classified("direct_contradiction", 0.8, "moderate");
    await assessAndPersist(fixture, change, { answer });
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
