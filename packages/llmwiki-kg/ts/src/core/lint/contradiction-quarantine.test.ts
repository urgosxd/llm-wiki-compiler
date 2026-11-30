/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-quarantine.test.ts
 * @description S3's data: which rows a persisted finding affects, which document the finding came
 * from, and the BLOCK a grave judgement opens — recorded, and deliberately not yet enforced.
 *
 * ## What this file is about, and what it deliberately leaves alone
 *
 * T1 is the DATA. A block that could not be recorded is a block nobody can answer, so the record
 * lands one unit BEFORE the tier vocabulary starts blocking (S5, L1). Nothing here asserts an HTTP
 * status, a resolve route, a retrieval filter or a tier change: those are T2, T3 and T4, and a suite
 * that pinned them here would be pinning behaviour this unit is forbidden to add.
 *
 * ## Why the affected rows are read out of the DATABASE
 *
 * The unit is a write with no reader yet (T2 owns the surfaces that list a block), so the observable
 * outcome IS the row: `kg_contradiction_affected_rows` and `kg_contradiction_blocks` are what the
 * next unit reads. Every case therefore drives the production write path — a real assessment of rows
 * the database holds, then `persistContradictionFindings` — and reads what landed.
 *
 * ## Why one extra edge proves a derivation and not a re-read
 *
 * The engine judges CANDIDATES, and the ids the join table records are the ids the two elements of
 * that candidate already carried (`RelationshipEdge.id`, `GraphNode.id`). The first case writes a
 * third colliding edge to the Stack AFTER the judgement: a re-read of the graph would name it, and
 * the candidate the classifier was asked about cannot.
 *
 * ## Why the block cases count rows instead of trusting the mint
 *
 * A token's only two properties are that it exists and that it is UNIQUE, and both are cheap to
 * observe: one block per grave finding, no second block when the same finding is re-assessed, and no
 * block at all for a judgement that was not grave. A mint that ran twice shows up as two rows.
 */
import { randomUUID } from "node:crypto";

import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import type { Database, TransactionRunner } from "../../db.js";
import { newStack } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import { suiteDatabase } from "../../testing/suite-database.js";
import { defaultTypeCatalog } from "../catalog/default_catalog.js";
import { affectedRowsOfPair } from "../contradiction/affected-rows.js";
import type { AffectedRowInput } from "../contradiction/affected-rows.js";
import { selectCandidatePairs } from "../contradiction/candidates.js";
import {
  contradictionAnswer,
  enabledRuntime,
} from "../contradiction/contradiction-test-fixtures.js";
import type { RelationshipEdge } from "../contradiction/types.js";
import type { ContradictionCandidate } from "../contradiction/types.js";
import { contradictionEvidenceFingerprint } from "./contradiction-evidence.js";
import { persistContradictionFindings } from "./contradiction-store.js";
import type {
  ContradictionFindingInput,
  PersistedContradictionFindings,
} from "./contradiction-store.js";
import { assessCommittedContradictions } from "./semantic-contradiction.js";
import type { ContradictionFindingRecord } from "./semantic-contradiction.js";

/** This process's database, and the gate for every case below. */
const probe = await suiteDatabase("The contradiction quarantine tables need a Postgres database.");

/** The predicate the seeded edges share, so retrieval emits exactly one candidate per pair. */
const PREDICATE = "cita";

/** The graph a case seeds: one subject citing `objects.length` policies. */
interface SeededGraph {
  /** The subject every edge leaves, and the one entity the compile touched. */
  readonly subject: string;
  /** The object rows the edges point at, in insertion order. */
  readonly objects: readonly string[];
  /** The relationship row ids, in insertion order. */
  readonly edges: readonly string[];
}

/** One `row_kind` / `row_id` pair as the join table stores it. */
interface StoredAffectedRow {
  readonly row_kind: string;
  readonly row_id: string;
}

/** One block row as the table stores it. */
interface StoredBlock {
  readonly block_id: string;
  readonly finding_id: string;
  readonly status: string;
  readonly note: string | null;
  readonly resolved_at: string | null;
}

/** Run `work` against this process's database through a client that outlives the statements. */
async function onDatabase<T>(work: (client: Sql) => Promise<T>): Promise<T> {
  return await withClient(probe.url, work);
}

/** Run `work` in its own transaction, which is what every store entry point takes. */
async function inTransaction<T>(work: (tx: Database) => Promise<T>): Promise<T> {
  return await withClient(probe.url, async (client) =>
    createDatabase(client).transaction(async (tx) => work(tx)),
  );
}

/** How the engine opens its short read transaction: the runner a deployment hands it. */
const run: TransactionRunner = (work) =>
  withClient(probe.url, async (client) => createDatabase(client).transaction(work));

/** A fresh Stack, so no assertion can see another case's rows. */
async function freshStack(label: string): Promise<string> {
  return await onDatabase((client) => newStack(client, `${label}-${randomUUID().slice(0, 8)}`));
}

/** The nth element of a list, or a failure naming which one was missing. */
function nth<T>(rows: readonly T[], index: number): T {
  const row = rows[index];
  if (row === undefined) throw new Error(`expected element ${String(index)}`);
  return row;
}

/** One entity row, of the class the shipped catalog declares and describes. */
async function seedEntity(client: Sql, stackId: string, name: string): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into ontology_entities (stack_id, name, type) values (${stackId}, ${name}, 'Policy')
    returning id`;
  return nth(rows, 0).id;
}

/** One relationship row between two entity rows. */
async function seedEdge(
  client: Sql,
  stackId: string,
  fromEntityId: string,
  toEntityId: string,
): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
    values (${stackId}, ${fromEntityId}, ${toEntityId}, ${PREDICATE}) returning id`;
  return nth(rows, 0).id;
}

/**
 * A graph holding one edge candidate per pair of `objectCount` edges, all citing from one subject.
 *
 * @param stackId - The Stack to seed.
 * @param objectCount - How many policies the subject cites; two by default.
 * @returns The rows it wrote.
 */
async function seedGraph(stackId: string, objectCount = 2): Promise<SeededGraph> {
  return await onDatabase(async (client) => {
    const subject = await seedEntity(client, stackId, "runbook");
    const objects: string[] = [];
    const edges: string[] = [];
    for (let index = 0; index < objectCount; index += 1) {
      const object = await seedEntity(client, stackId, `policy-${String(index)}`);
      objects.push(object);
      edges.push(await seedEdge(client, stackId, subject, object));
    }
    return { subject, objects, edges };
  });
}

/** One document row, so a finding's provenance has a real target. */
async function seedDocument(client: Sql, stackId: string): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into stack_documents (stack_id, filename, storage_path, size_bytes, source_hash)
    values (${stackId}, 'runbook.md', ${`${stackId}/runbook.md`}, 64, ${randomUUID()})
    returning id`;
  return nth(rows, 0).id;
}

/**
 * Judge the seeded graph with a configured engine whose client answers every pair the same way.
 *
 * Two answers: the edge pass asks about the one candidate pair, the node pass asks about the one
 * `node-ontology` pair of the touched subject. Both come back a grave contradiction.
 *
 * @param stackId - The Stack the change set belongs to.
 * @param graph - The rows the compile is said to have touched.
 * @returns The findings the assessment produced, each carrying the rows it affects.
 */
async function judged(
  stackId: string,
  graph: SeededGraph,
): Promise<readonly ContradictionFindingRecord[]> {
  const { runtime } = enabledRuntime([contradictionAnswer(), contradictionAnswer()]);
  const assessment = await assessCommittedContradictions(
    { stackId, touchedEntityIds: [graph.subject], writtenRelationships: graph.edges.length },
    { runtime, run, classVocabulary: defaultTypeCatalog() },
  );
  if (assessment.kind !== "assessed") throw new Error(`not assessed: ${JSON.stringify(assessment)}`);
  return assessment.findings;
}

/** Store one assessment's findings, in one transaction, with the write's own provenance. */
async function persist(
  stackId: string,
  findings: readonly ContradictionFindingInput[],
  documentId?: string,
): Promise<PersistedContradictionFindings> {
  return await inTransaction((tx) =>
    persistContradictionFindings(
      tx,
      stackId,
      findings,
      contradictionEvidenceFingerprint({ stackId, touchedEntityIds: [], writtenRelationships: 0 }),
      documentId,
    ),
  );
}

/** The order both sides of a row comparison use: kind first, then id, by code unit. */
function byRow(left: StoredAffectedRow, right: StoredAffectedRow): number {
  const key = (row: StoredAffectedRow): string => `${row.row_kind}:${row.row_id}`;
  return key(left) < key(right) ? -1 : key(left) > key(right) ? 1 : 0;
}

/** One Stack's affected rows, in a fixed order. */
async function affected(stackId: string): Promise<readonly StoredAffectedRow[]> {
  const rows = await onDatabase((client) =>
    client<{ row_kind: string; row_id: string }[]>`
      select row_kind, row_id::text as row_id from kg_contradiction_affected_rows
      where stack_id = ${stackId}`,
  );
  return rows
    .map((row) => ({ row_kind: row.row_kind, row_id: row.row_id }))
    .sort(byRow);
}

/** One Stack's blocks, in a fixed order. */
async function blocks(stackId: string): Promise<readonly StoredBlock[]> {
  const rows = await onDatabase((client) =>
    client<StoredBlock[]>`
      select block_id, finding_id, status, note, resolved_at::text as resolved_at
      from kg_contradiction_blocks where stack_id = ${stackId} order by block_id`,
  );
  return rows.map((row) => ({
    block_id: row.block_id,
    finding_id: row.finding_id,
    status: row.status,
    note: row.note,
    resolved_at: row.resolved_at,
  }));
}

/** The Stack's relationship rows, as the engine's own edge projection sees them. */
async function storedEdges(stackId: string): Promise<readonly RelationshipEdge[]> {
  const rows = await onDatabase((client) =>
    client<{ id: string; from_entity_id: string; to_entity_id: string; type: string }[]>`
      select id::text as id, from_entity_id::text as from_entity_id,
             to_entity_id::text as to_entity_id, type
      from ontology_relationships where stack_id = ${stackId} order by id`,
  );
  return rows.map((row) => ({
    id: row.id,
    stackId,
    fromEntityId: row.from_entity_id,
    toEntityId: row.to_entity_id,
    type: row.type,
  }));
}

/** The first two candidates retrieval emits, which share an edge when three edges share a subject. */
function firstTwoCandidates(
  edges: readonly RelationshipEdge[],
  stackId: string,
  subject: string,
): readonly [ContradictionCandidate, ContradictionCandidate] {
  const change = { stackId, touchedEntityIds: [subject], writtenRelationships: edges.length };
  const candidates = selectCandidatePairs(edges, change).candidates;
  return [nth(candidates, 0), nth(candidates, 1)];
}

/** The rows a case expects for the seeded graph: the subject, and every edge it cites. */
function expectedRows(graph: SeededGraph): readonly StoredAffectedRow[] {
  return [
    { row_kind: "entity", row_id: graph.subject },
    ...graph.edges.map((rowId) => ({ row_kind: "relationship", row_id: rowId })),
  ].sort(byRow);
}

/** One more colliding edge AFTER a judgement: a re-read of the graph would name it, a candidate cannot. */
async function seedLateEdge(stackId: string, subject: string): Promise<string> {
  return await onDatabase(async (client) => {
    const late = await seedEntity(client, stackId, "policy-late");
    return await seedEdge(client, stackId, subject, late);
  });
}

/** One finding the store is handed directly, for the cases that are about the join. */
function findingNamed(
  id: string,
  rows: readonly AffectedRowInput[],
  overrides: Partial<ContradictionFindingInput> = {},
): ContradictionFindingInput {
  return {
    id,
    rule: "kg.semantic-contradiction",
    severity: "error",
    threat: "HIGH",
    tier: "provider-judgement",
    class: "relationship",
    subject: "cita",
    message: `the classifier judged the assertions behind ${id} contradictory`,
    affectedRows: rows,
    ...overrides,
  };
}

describe("the rows a persisted finding affects", () => {
  it("records the entity and relationship rows the judged candidates named, not a later read", async () => {
    const stackId = await freshStack("quarantine-affected");
    const graph = await seedGraph(stackId);
    const findings = await judged(stackId, graph);
    expect(findings.map((finding) => finding.class)).toEqual(["relationship", "entity"]);

    // A THIRD colliding edge lands after the judgement: a re-read of the graph would name it, and
    // the candidate the classifier was asked about cannot.
    await seedLateEdge(stackId, graph.subject);
    await persist(stackId, findings);

    expect(await affected(stackId)).toEqual(expectedRows(graph));
  });

  it("records one row under both findings that name it, instead of collapsing one", async () => {
    const stackId = await freshStack("quarantine-many");
    const graph = await seedGraph(stackId, 3);
    const [left, right] = firstTwoCandidates(await storedEdges(stackId), stackId, graph.subject);
    const first = affectedRowsOfPair(left);
    const second = affectedRowsOfPair(right);
    const shared = first.filter((row) => second.some((other) => other.rowId === row.rowId));
    expect(shared.length).toBe(1);

    await persist(stackId, [
      findingNamed("kgf:0000000000000001", first),
      findingNamed("kgf:0000000000000002", second),
    ]);

    const rows = await affected(stackId);
    expect(rows.length).toBe(4);
    expect(rows.filter((row) => row.row_id === nth(shared, 0).rowId).length).toBe(2);
  });
});

describe("the document a finding came from", () => {
  it("stores the request's document, and null when the write carried no provenance", async () => {
    const stackId = await freshStack("quarantine-provenance");
    const documentId = await onDatabase((client) => seedDocument(client, stackId));

    await persist(stackId, [findingNamed("kgf:0000000000000011", [])]);
    await persist(stackId, [findingNamed("kgf:0000000000000012", [])], documentId);

    const rows = await onDatabase((client) =>
      client<{ finding_id: string; document_id: string | null }[]>`
        select finding_id, document_id::text as document_id from kg_contradiction_findings
        where stack_id = ${stackId} order by finding_id`,
    );
    expect(rows).toEqual([
      { finding_id: "kgf:0000000000000011", document_id: null },
      { finding_id: "kgf:0000000000000012", document_id: documentId },
    ]);
  });
});

describe("the block a grave judgement opens", () => {
  it("opens one unanswered block carrying a token, for a judgement that is grave", async () => {
    const stackId = await freshStack("quarantine-block");
    const graph = await seedGraph(stackId);
    await persist(stackId, await judged(stackId, graph));

    const stored = await blocks(stackId);
    expect(stored.length).toBe(2);
    for (const block of stored) {
      expect(block.status).toBe("open");
      expect(block.resolved_at).toBeNull();
      expect(block.note).toBeNull();
      expect(block.block_id).toMatch(/^res_[A-Za-z0-9]+$/);
    }
    expect(new Set(stored.map((block) => block.block_id)).size).toBe(2);
  });

  it("opens no block for a judgement that is not grave, and no second one on re-assessment", async () => {
    const stackId = await freshStack("quarantine-not-grave");
    const mild = findingNamed("kgf:0000000000000021", [], { severity: "warning", threat: "MEDIUM" });
    await persist(stackId, [mild]);
    await persist(stackId, [{ ...mild, message: "re-judged" }]);
    expect(await blocks(stackId)).toEqual([]);

    const grave = findingNamed("kgf:0000000000000022", []);
    await persist(stackId, [grave]);
    await persist(stackId, [{ ...grave, message: "re-judged" }]);
    expect((await blocks(stackId)).length).toBe(1);
  });

  it("takes the affected rows and the block with the Stack when it is deleted", async () => {
    const stackId = await freshStack("quarantine-cascade");
    const graph = await seedGraph(stackId);
    await persist(stackId, await judged(stackId, graph));
    expect((await blocks(stackId)).length).toBeGreaterThan(0);

    await onDatabase((client) => client`delete from stacks where id = ${stackId}`);

    expect(await affected(stackId)).toEqual([]);
    expect(await blocks(stackId)).toEqual([]);
  });
});
