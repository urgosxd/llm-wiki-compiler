/**
 * @file packages/llmwiki-kg/ts/src/testing/contradiction-auto-retire-fixtures.ts
 * @description The Stack fixtures, compile-seam drivers and row assertions the two auto-retirement
 * suites share (S3): one opposed pair, one distinct-object pair, one reversal pair, the real
 * assessment + `persistCompileDecisions` round, and the public readers that prove the sweep's
 * effects.
 *
 * ## Why one shared module
 *
 * `contradiction-auto-retire.test.ts` and `contradiction-auto-retire-probes.test.ts` drive the same
 * seam over the same shapes; private copies drifted from each other and tripped the duplication
 * gate. Shared once here, under `testing/` beside `kg-axis-suite.ts`, so both suites seed, assess,
 * persist and read identically while the kg-events writer scan still sees production files only.
 * Fixtures, drivers and the small invariant assertions every case repeats; no production behavior
 * lives here.
 */
import { expect } from "vitest";

import { persistCompileDecisions } from "../routes/ingest/compile-stages.js";
import { idOf } from "./kg-axis-suite.js";
import type { KgAxisFixture } from "./kg-axis-suite.js";
import { contradictionAnswer } from "../core/contradiction/contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "../core/contradiction/engine-config.js";
import type { GraphChange } from "../core/contradiction/types.js";
import { scriptedJevClient } from "../core/jev/doubles.js";
import type { JevDecisionResponse } from "../core/jev/types.js";
import { readStackGraph } from "../core/stack_graph.js";
import { readContradictionBlocks, resolveContradictionBlock } from "../core/lint/contradiction-quarantine-store.js";
import { readContradictionFindings } from "../core/lint/contradiction-store.js";
import type { StoredContradictionFinding } from "../core/lint/contradiction-store.js";
import { readContradictionVerdicts } from "../core/lint/contradiction-verdict-store.js";
import { assessCommittedContradictions } from "../core/lint/semantic-contradiction.js";
import type { ContradictionAssessment } from "../core/lint/semantic-contradiction.js";
import { lintKgStackWithContradictions } from "../core/lint/stored-contradictions.js";

/** The model id the scripted runtime carries; nothing resolves it. */
const MODEL = "jev-test";

/** The ontology every seeded graph declares so its predicates are coherent with the rows. */
const ONTOLOGY = { entityTypes: ["DOCUMENT"], relationshipTypes: ["CONTAINS", "USES"] };

/** The declared ontology for a Stack that states the `PRECEDES` axiom itself. */
const PRECEDES_DECLARATION = {
  entityTypes: ["DOCUMENT"],
  relationshipTypes: ["PRECEDES"],
  antisymmetricRelationshipTypes: ["PRECEDES"],
};

/** The env name the sweep and the assessment both parse for multi-valued declarations. */
const MULTI_VALUED_ENV = "LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES";

/** The catalog version the classification persistence writes; nothing reads it back here. */
const CATALOG_VERSION = "auto-retire-fixtures";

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

/** What one assessment round varies: cap, answer, multi-valued and antisymmetric declarations. */
interface AssessmentRoundOptions {
  readonly multiValued?: string | undefined;
  readonly answer?: JevDecisionResponse | undefined;
  readonly maxPairs?: string | undefined;
  readonly antisymmetric?: readonly string[] | undefined;
}

/** Store one accepted, asserted `ontology_relationships` row for the fixture Stack. */
async function insertEdge(
  fixture: KgAxisFixture,
  ids: ReadonlyMap<string, string>,
  edge: SeedEdge,
): Promise<string> {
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

/** Seed entities and edges for one Stack; an undefined ontology leaves `stacks.ontology` NULL. */
async function seedStack(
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

/** Seed entities and edges for one Stack declaring the shared `CONTAINS`/`USES` ontology. */
export async function seedGraph(
  fixture: KgAxisFixture,
  names: readonly string[],
  edges: readonly SeedEdge[],
): Promise<SeededGraph> {
  return await seedStack(fixture, names, edges, ONTOLOGY);
}

/** The production-shaped opposed pair: one object named positive and negative by one subject. */
export async function seedOpposed(fixture: KgAxisFixture): Promise<SeededGraph> {
  return await seedStack(fixture, ["subject", "object"], [
    { from: "subject", to: "object", type: "CONTAINS", polarity: "positive" },
    { from: "subject", to: "object", type: "CONTAINS", polarity: "negative" },
  ], ONTOLOGY);
}

/** The functional-collision pair: one subject and predicate over two distinct objects. */
export async function seedDistinct(fixture: KgAxisFixture): Promise<SeededGraph> {
  return await seedStack(fixture, ["subject", "object a", "object b"], [
    { from: "subject", to: "object a", type: "USES", polarity: "positive" },
    { from: "subject", to: "object b", type: "USES", polarity: "positive" },
  ], ONTOLOGY);
}

/** The `A PRECEDES B` / `B PRECEDES A` reversal, declared or on the default-ontology floor. */
async function seedReversal(fixture: KgAxisFixture, declared: boolean): Promise<SeededGraph> {
  return await seedStack(fixture, ["doc a", "doc b"], [
    { from: "doc a", to: "doc b", type: "PRECEDES", polarity: "positive" },
    { from: "doc b", to: "doc a", type: "PRECEDES", polarity: "positive" },
  ], declared ? PRECEDES_DECLARATION : undefined);
}

/** The change set naming every seeded entity as touched. */
export function changeOf(fixture: KgAxisFixture, ids: ReadonlyMap<string, string>): GraphChange {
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

/** Persist one assessment through the real compile seam. */
export async function persistAssessment(
  fixture: KgAxisFixture,
  change: GraphChange,
  assessment: ContradictionAssessment,
): Promise<void> {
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
}

/** Assess the committed change set with the given declarations and persist it. */
export async function assessAndPersist(
  fixture: KgAxisFixture,
  change: GraphChange,
  options: AssessmentRoundOptions = {},
): Promise<ContradictionAssessment> {
  const answer = options.answer ?? contradictionAnswer();
  const client = scriptedJevClient(Array.from({ length: 10 }, () => answer));
  const config = parseContradictionEngineConfig({
    LLMWIKI_CONTRADICTION_ENGINE: "1",
    ...(options.multiValued === undefined ? {} : { [MULTI_VALUED_ENV]: options.multiValued }),
    ...(options.maxPairs === undefined ? {} : { LLMWIKI_CONTRADICTION_MAX_PAIRS: options.maxPairs }),
  });
  const assessment = await assessCommittedContradictions(change, {
    runtime: { client, model: MODEL, config },
    run: (work) => fixture.db.transaction(work),
    ...(options.antisymmetric === undefined
      ? {}
      : { antisymmetricRelationshipTypes: options.antisymmetric }),
  });
  await withMultiValuedEnv(options.multiValued, async () => {
    await persistAssessment(fixture, change, assessment);
  });
  return assessment;
}

/** Assess a reversal pair twice with the given axioms, asserting it stays reported both rounds. */
export async function assessReversalTwice(
  fixture: KgAxisFixture,
  declared: boolean,
  axioms: readonly string[],
): Promise<void> {
  const { ids } = await seedReversal(fixture, declared);
  const change = changeOf(fixture, ids);
  await assessAndPersist(fixture, change, { antisymmetric: axioms });
  expect(only(await storedOf(fixture)).status).toBe("reported");
  await assessAndPersist(fixture, change, { antisymmetric: axioms });
  const row = only(await storedOf(fixture));
  expect(row.status).toBe("reported");
  expect(row.resolvedAt).toBeNull();
}

/** An opposed pair already assessed once, with its change set and stored edge ids. */
export async function assessedOpposed(
  fixture: KgAxisFixture,
  options: AssessmentRoundOptions = {},
): Promise<{ readonly edgeIds: readonly string[]; readonly change: GraphChange }> {
  const { ids, edgeIds } = await seedOpposed(fixture);
  const change = changeOf(fixture, ids);
  await assessAndPersist(fixture, change, options);
  return { edgeIds, change };
}

/** An assessed opposed pair plus the `kgf:` id of its single reported finding. */
export async function reportedOpposed(
  fixture: KgAxisFixture,
): Promise<{ readonly edgeIds: readonly string[]; readonly change: GraphChange; readonly findingId: string }> {
  const run = await assessedOpposed(fixture);
  return { ...run, findingId: only(await storedOf(fixture)).findingId };
}

/** An opposed pair assessed, rejected and re-assessed, plus the row the sweep retired. */
export async function retireOpposed(fixture: KgAxisFixture): Promise<{
  readonly edgeIds: readonly string[];
  readonly change: GraphChange;
  readonly retired: StoredContradictionFinding;
}> {
  const run = await assessedOpposed(fixture);
  await rejectEdges(fixture, run.edgeIds);
  await assessAndPersist(fixture, run.change);
  return { ...run, retired: only(await storedOf(fixture)) };
}

/** Mark every named edge rejected for the production rejection reason. */
export async function rejectEdges(fixture: KgAxisFixture, edgeIds: readonly string[]): Promise<void> {
  for (const id of edgeIds) {
    await fixture.client`
      update ontology_relationships
      set ontology_verdict = 'rejected', ontology_rejection_reason = 'SUBJECT_TYPE_NOT_IN_DOMAIN'
      where id = ${id}`;
  }
}

/** Flip every named edge back to accepted and live. */
export async function acceptEdges(fixture: KgAxisFixture, edgeIds: readonly string[]): Promise<void> {
  for (const id of edgeIds) {
    await fixture.client`
      update ontology_relationships
      set ontology_verdict = 'accepted', ontology_rejection_reason = null
      where id = ${id}`;
  }
}

/** Apply one side mutation to a single affected edge. */
export async function mutateSide(
  fixture: KgAxisFixture,
  edgeId: string,
  mutation: "rejected" | "retired" | "missing",
): Promise<void> {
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

/** Resolve the Stack's only open block as `rejected`, the already-answered probe fixture. */
export async function resolveBlockForProbe(fixture: KgAxisFixture): Promise<void> {
  const open = only(await openBlocksOf(fixture));
  await fixture.db.transaction((tx) =>
    resolveContradictionBlock(
      tx, fixture.stackId, open.token, "rejected", "the pair is a real conflict", "probe@example.test",
    ));
}

/** Read the Stack's findings through the public reader. */
export async function storedOf(fixture: KgAxisFixture): Promise<readonly StoredContradictionFinding[]> {
  return await fixture.db.transaction((tx) => readContradictionFindings(tx, fixture.stackId));
}

/** Read every block of the Stack, any status. */
export async function blocksOf(fixture: KgAxisFixture) {
  return await fixture.db.transaction((tx) => readContradictionBlocks(tx, fixture.stackId));
}

/** Read the Stack's open-block queue. */
export async function openBlocksOf(fixture: KgAxisFixture) {
  return await fixture.db.transaction((tx) =>
    readContradictionBlocks(tx, fixture.stackId, "open"));
}

/** Read the Stack's stored verdicts. */
export async function verdictsOf(fixture: KgAxisFixture) {
  return await fixture.db.transaction((tx) => readContradictionVerdicts(tx, fixture.stackId));
}

/** Read the served graph payload for the fixture Stack. */
export async function graphOf(fixture: KgAxisFixture) {
  const result = await fixture.db.transaction((tx) =>
    readStackGraph(tx, { stackId: fixture.stackId, minConfidence: 0, limit: 50 }));
  if (!result.ok) throw new Error("the served graph refused the fixture Stack");
  return result.value;
}

/** Find one composed finding by id, refusing a missing row. */
export async function composedOf(fixture: KgAxisFixture, findingId: string) {
  const report = await lintKgStackWithContradictions(fixture.db, fixture.stackId);
  const finding = report.findings.find((row) => row.id === findingId);
  if (finding === undefined) throw new Error(`the report carried no finding ${findingId}`);
  return finding;
}

/** The derived contradiction mark one served edge carries. */
export async function contestedOf(fixture: KgAxisFixture, edgeId: string): Promise<unknown> {
  const graph = await graphOf(fixture);
  return graph.edges.find((edge) => edge.id === edgeId)?.contested;
}

/** The only row of a list, refusing any other length. */
export function only<T>(rows: readonly T[]): T {
  const [row] = rows;
  if (row === undefined || rows.length !== 1) {
    throw new Error(`expected one row, found ${String(rows.length)}`);
  }
  return row;
}

/** Assert the finding is auto-retired with its instant recorded. */
export function expectAutoRetired(row: StoredContradictionFinding): void {
  expect(row.status).toBe("auto_retired");
  expect(row.resolvedAt).not.toBeNull();
}

/** Assert the finding is still reported and unresolved. */
export function expectReported(row: StoredContradictionFinding): void {
  expect(row.status).toBe("reported");
  expect(row.resolvedAt).toBeNull();
}

/** Assert every row of a list is still reported and unresolved. */
export function expectAllReported(rows: readonly StoredContradictionFinding[]): void {
  expect(rows.every((row) => row.status === "reported" && row.resolvedAt === null)).toBe(true);
}
