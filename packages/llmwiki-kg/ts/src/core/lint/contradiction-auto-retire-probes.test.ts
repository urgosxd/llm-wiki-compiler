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

import { persistCompileDecisions } from "../../routes/ingest/compile-stages.js";
import { resolutionEvents } from "../../routes/contradiction-block-fixtures.js";
import { idOf, withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../../testing/kg-axis-suite.js";
import { contradictionAnswer } from "../contradiction/contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "../contradiction/engine-config.js";
import type { GraphChange } from "../contradiction/types.js";
import { defaultOntology } from "../default_ontology.js";
import { scriptedJevClient } from "../jev/doubles.js";
import { readStackGraph } from "../stack_graph.js";
import { readContradictionBlocks, resolveContradictionBlock } from "./contradiction-quarantine-store.js";
import { persistContradictionFindings, readContradictionFindings } from "./contradiction-store.js";
import type { ContradictionFindingInput, StoredContradictionFinding } from "./contradiction-store.js";
import { assessCommittedContradictions } from "./semantic-contradiction.js";
import type { ContradictionAssessment } from "./semantic-contradiction.js";

/** The model id the scripted runtime carries; nothing resolves it. */
const MODEL = "jev-test";

/** The declared ontology for a Stack that states the `PRECEDES` axiom itself. */
const PRECEDES_DECLARATION = {
  entityTypes: ["DOCUMENT"],
  relationshipTypes: ["PRECEDES"],
  antisymmetricRelationshipTypes: ["PRECEDES"],
};

/** The ontology the opposed-pair probes declare so `CONTAINS` is coherent. */
const CONTAINS_ONTOLOGY = { entityTypes: ["DOCUMENT"], relationshipTypes: ["CONTAINS", "USES"] };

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

/** What one assessment round varies: the pair cap and the antisymmetric declaration handed in. */
interface AssessOptions {
  readonly maxPairs?: string | undefined;
  readonly antisymmetric?: readonly string[] | undefined;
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

/** Seed entities and edges for one Stack; an absent ontology leaves `stacks.ontology` NULL. */
async function seedGraph(
  fixture: KgAxisFixture,
  names: readonly string[],
  edges: readonly SeedEdge[],
  ontology: unknown,
): Promise<SeededGraph> {
  await fixture.ontology(ontology);
  const ids = await fixture.namedEntities(names.map((name) => ({ name, type: "DOCUMENT" })));
  const edgeIds: string[] = [];
  for (const edge of edges) edgeIds.push(await insertEdge(fixture, ids, edge));
  return { ids, edgeIds };
}

/** The opposed same-object pair: one subject and object named positive and negative. */
async function seedOpposed(fixture: KgAxisFixture): Promise<SeededGraph> {
  return await seedGraph(fixture, ["subject", "object"], [
    { from: "subject", to: "object", type: "CONTAINS", polarity: "positive" },
    { from: "subject", to: "object", type: "CONTAINS", polarity: "negative" },
  ], CONTAINS_ONTOLOGY);
}

/** The `A PRECEDES B` / `B PRECEDES A` reversal, on a declared or undeclared Stack ontology. */
async function seedReversal(fixture: KgAxisFixture, declared: boolean): Promise<SeededGraph> {
  return await seedGraph(fixture, ["doc a", "doc b"], [
    { from: "doc a", to: "doc b", type: "PRECEDES", polarity: "positive" },
    { from: "doc b", to: "doc a", type: "PRECEDES", polarity: "positive" },
  ], declared ? PRECEDES_DECLARATION : undefined);
}

/** The change set naming every seeded entity as touched. */
function changeOf(fixture: KgAxisFixture, ids: ReadonlyMap<string, string>): GraphChange {
  return { stackId: fixture.stackId, touchedEntityIds: [...ids.values()], writtenRelationships: 2 };
}

/** Persist one assessment through the real compile seam. */
async function persistAssessment(
  fixture: KgAxisFixture,
  change: GraphChange,
  assessment: ContradictionAssessment,
): Promise<void> {
  await fixture.db.transaction((tx) =>
    persistCompileDecisions(tx, {
      stackId: fixture.stackId,
      catalogVersion: "auto-retire-probes",
      jevModel: "",
      entityIds: new Map(),
      spans: [],
      outcome: undefined,
      assessment,
      change,
    }),
  );
}

/** Assess the committed change set with the given declarations and persist it. */
async function assessAndPersist(
  fixture: KgAxisFixture,
  change: GraphChange,
  options: AssessOptions = {},
): Promise<ContradictionAssessment> {
  const client = scriptedJevClient(Array.from({ length: 10 }, () => contradictionAnswer()));
  const config = parseContradictionEngineConfig({
    LLMWIKI_CONTRADICTION_ENGINE: "1",
    ...(options.maxPairs === undefined ? {} : { LLMWIKI_CONTRADICTION_MAX_PAIRS: options.maxPairs }),
  });
  const assessment = await assessCommittedContradictions(change, {
    runtime: { client, model: MODEL, config },
    run: (work) => fixture.db.transaction(work),
    ...(options.antisymmetric === undefined
      ? {}
      : { antisymmetricRelationshipTypes: options.antisymmetric }),
  });
  await persistAssessment(fixture, change, assessment);
  return assessment;
}

/** Mark every named edge rejected. */
async function rejectEdges(fixture: KgAxisFixture, edgeIds: readonly string[]): Promise<void> {
  for (const id of edgeIds) {
    await fixture.client`
      update ontology_relationships
      set ontology_verdict = 'rejected', ontology_rejection_reason = 'SUBJECT_TYPE_NOT_IN_DOMAIN'
      where id = ${id}`;
  }
}

/** Apply one side mutation to a single affected edge. */
async function mutateSide(fixture: KgAxisFixture, edgeId: string, mutation: "rejected" | "retired" | "missing"): Promise<void> {
  if (mutation === "rejected") {
    await fixture.client`
      update ontology_relationships
      set ontology_verdict = 'rejected', ontology_rejection_reason = 'SUBJECT_TYPE_NOT_IN_DOMAIN'
      where id = ${edgeId}`;
  } else if (mutation === "retired") {
    await fixture.client`update ontology_relationships set retired_at = now() where id = ${edgeId}`;
  } else {
    await fixture.client`delete from ontology_relationships where id = ${edgeId}`;
  }
}

/** Read the Stack's findings through the public reader. */
async function storedOf(fixture: KgAxisFixture): Promise<readonly StoredContradictionFinding[]> {
  return await fixture.db.transaction((tx) => readContradictionFindings(tx, fixture.stackId));
}

/** Read every block of the Stack. */
async function blocksOf(fixture: KgAxisFixture) {
  return await fixture.db.transaction((tx) => readContradictionBlocks(tx, fixture.stackId));
}

/** Read the Stack's open-block queue. */
async function openBlocksOf(fixture: KgAxisFixture) {
  return await fixture.db.transaction((tx) => readContradictionBlocks(tx, fixture.stackId, "open"));
}

/** Read the served graph payload for the fixture Stack. */
async function graphOf(fixture: KgAxisFixture) {
  const result = await fixture.db.transaction((tx) =>
    readStackGraph(tx, { stackId: fixture.stackId, minConfidence: 0, limit: 50 }));
  if (!result.ok) throw new Error("the served graph refused the fixture Stack");
  return result.value;
}

/** The only row of a list, refusing any other length. */
function only<T>(rows: readonly T[]): T {
  const [row] = rows;
  if (row === undefined || rows.length !== 1) {
    throw new Error(`expected one row, found ${String(rows.length)}`);
  }
  return row;
}

it("keeps a PRECEDES reversal finding on an undeclared Stack under the default axiom", async () => {
  await withKgAxisFixture("probe-default-axiom", async (fixture) => {
    const { ids } = await seedReversal(fixture, false);
    const change = changeOf(fixture, ids);
    const axioms = defaultOntology().antisymmetricRelationshipTypes;
    await assessAndPersist(fixture, change, { antisymmetric: axioms });
    expect(only(await storedOf(fixture)).status).toBe("reported");

    await assessAndPersist(fixture, change, { antisymmetric: axioms });

    const row = only(await storedOf(fixture));
    expect(row.status).toBe("reported");
    expect(row.resolvedAt).toBeNull();
  });
});

it("keeps a PRECEDES reversal finding on a Stack that declared the axiom", async () => {
  await withKgAxisFixture("probe-declared-axiom", async (fixture) => {
    const { ids } = await seedReversal(fixture, true);
    const change = changeOf(fixture, ids);
    await assessAndPersist(fixture, change, { antisymmetric: ["PRECEDES"] });
    await assessAndPersist(fixture, change, { antisymmetric: ["PRECEDES"] });

    const row = only(await storedOf(fixture));
    expect(row.status).toBe("reported");
    expect(row.resolvedAt).toBeNull();
  });
});

it("does not retire a pair dropped only by the maxPairs cap", async () => {
  await withKgAxisFixture("probe-cap", async (fixture) => {
    const { ids } = await seedGraph(fixture, ["subject", "object a", "object b", "object c"], [
      { from: "subject", to: "object a", type: "USES", polarity: "positive" },
      { from: "subject", to: "object b", type: "USES", polarity: "positive" },
      { from: "subject", to: "object c", type: "USES", polarity: "positive" },
    ], CONTAINS_ONTOLOGY);
    const change = changeOf(fixture, ids);
    await assessAndPersist(fixture, change);
    expect(await storedOf(fixture)).toHaveLength(3);

    const capped = await assessAndPersist(fixture, change, { maxPairs: "1" });

    expect(capped.kind).toBe("assessed");
    if (capped.kind !== "assessed") return;
    expect(capped.truncated).toBe(2);
    const rows = await storedOf(fixture);
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.status === "reported" && row.resolvedAt === null)).toBe(true);
  });
});

for (const mutation of ["rejected", "retired", "missing"] as const) {
  it(`retires the finding when one edge side is ${mutation}`, async () => {
    await withKgAxisFixture(`probe-side-${mutation}`, async (fixture) => {
      const { ids, edgeIds } = await seedOpposed(fixture);
      const change = changeOf(fixture, ids);
      await assessAndPersist(fixture, change);
      await mutateSide(fixture, edgeIds[0]!, mutation);
      await assessAndPersist(fixture, change);

      const row = only(await storedOf(fixture));
      expect(row.status).toBe("auto_retired");
      expect(row.resolvedAt).not.toBeNull();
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
    expect(rows.every((row) => row.status === "reported" && row.resolvedAt === null)).toBe(true);
  });
});

it("does not sweep on a skipped assessment, then retires on the next assessed round", async () => {
  await withKgAxisFixture("probe-skipped", async (fixture) => {
    const { ids, edgeIds } = await seedOpposed(fixture);
    const change = changeOf(fixture, ids);
    await assessAndPersist(fixture, change);
    await rejectEdges(fixture, edgeIds);

    await persistAssessment(fixture, change, { kind: "not-assessed", reason: "assessment-failed" });
    expect(only(await storedOf(fixture)).status).toBe("reported");

    await assessAndPersist(fixture, change);
    expect(only(await storedOf(fixture)).status).toBe("auto_retired");
  });
});

it("closes an open HIGH block to justified with no resolution event and lifts the hold", async () => {
  await withKgAxisFixture("probe-event-quiet", async (fixture) => {
    const { ids, edgeIds } = await seedOpposed(fixture);
    const change = changeOf(fixture, ids);
    await assessAndPersist(fixture, change);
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
    const { ids, edgeIds } = await seedOpposed(fixture);
    const change = changeOf(fixture, ids);
    await assessAndPersist(fixture, change);
    const open = only(await openBlocksOf(fixture));
    await fixture.db.transaction((tx) =>
      resolveContradictionBlock(
        tx, fixture.stackId, open.token, "rejected", "the pair is a real conflict", "probe@example.test",
      ));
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
