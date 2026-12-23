/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-contradictions-refute.test.ts
 * @description S3-S5: the `refuted` verdict's act on its HTTP twin — one transaction that retires the
 * named relationship edge(s) through the event log, records the finding, and appends the one
 * `ResolutionRecorded`; the domain refusals that change nothing; and the DTO the reader serves.
 *
 * ## Why the live edges come from the real write path
 *
 * A `retired_at` mark is a PROJECTION of an appended `EdgeRetired` event, so a hand-inserted edge
 * row would prove nothing about the act: the fixture builds its edges through the consolidation pass
 * a compile takes (`consolidateEntityRows` + `consolidateRelationshipRowsDetailed`), so the fold and
 * the log the act reads are the ones the product writes.
 *
 * ## Why every refusal is measured as a DIGEST
 *
 * "Wrote nothing" is a claim about every table and the log, not about one column. Each refusal case
 * compares a digest of the Stack's events, edges, documents, findings, affected rows and blocks
 * before and after the call, so a stray event or a retired edge fails the case.
 */
import { createHash } from "node:crypto";

import { createEventStore } from "@repo/foundation/graph-events";
import { sql } from "drizzle-orm";
import express from "express";
import type { Express } from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { createRequireApiKey } from "../auth.js";
import { parseConfig } from "../config.js";
import { createRequestTransactionWrapper, type Database } from "../db.js";
import type { AffectedRowInput } from "../core/contradiction/affected-rows.js";
import {
  consolidateEntityRows,
  consolidateRelationshipRowsDetailed,
  registerDocumentRow,
} from "../core/document-consolidation.js";
import type { EntityWriteMap } from "../core/graph-support.js";
import { edge, node } from "../core/kg-events/shadow-emission-harness.js";
import { contradictionEvidenceFingerprint } from "../core/lint/contradiction-evidence.js";
import { persistContradictionFindings } from "../core/lint/contradiction-store.js";
import type { ContradictionFindingInput } from "../core/lint/contradiction-store.js";
import { withKgAxisFixture } from "../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../testing/kg-axis-suite.js";
import { createStacksRouter } from "./stacks.js";

/** The ground every accepted refutation states: the why and the caller-supplied who. */
const GROUND = { reason: "a newer source contradicts this edge", actor: "reviewer@example.test" };

/** The one finding every case refutes. */
const FINDING_ID = "kgf:1111111111111111";

/** The `/stacks` router on the fixture's own handle, which is all this route reads through. */
function appFor(database: Database): Express {
  const router = createStacksRouter({
    wrap: createRequestTransactionWrapper(database),
    apiKey: createRequireApiKey(parseConfig({})),
  });
  const server = express();
  server.use(express.json());
  server.use("/stacks", router);
  return server;
}

/** The Stack's two event-sourced edges, its document and its entity ids. */
interface Seeded {
  readonly documentId: string;
  readonly edges: readonly string[];
  readonly entities: readonly string[];
}

/** Seed two live edges through the real consolidation pass, answering their row ids. */
async function seedGraph(fixture: KgAxisFixture): Promise<Seeded> {
  return await fixture.db.transaction(async (tx) => {
    const documentId = await seedDocument(tx, fixture);
    const names = await seedEntities(tx, fixture, documentId);
    await seedRelationships(tx, fixture, names);
    return {
      documentId,
      edges: await relationshipIdsOf(tx, fixture),
      entities: await entityIdsOf(tx, fixture),
    };
  });
}

/** Register the document the fixture's live edges come from. */
async function seedDocument(tx: Database, fixture: KgAxisFixture): Promise<string> {
  return await registerDocumentRow(tx, {
    stackId: fixture.stackId,
    source: `kg-refute/${fixture.stackId}/doc.md`,
    body: "the body",
    title: "doc.md",
  });
}

/** Declare and store the fixture's three entities through the consolidation pass. */
async function seedEntities(
  tx: Database,
  fixture: KgAxisFixture,
  documentId: string,
): Promise<EntityWriteMap> {
  const rows = [node("Alpha"), node("Beta"), node("Gamma")];
  return await consolidateEntityRows(tx, fixture.stackId, documentId, rows);
}

/** Assert the fixture's two live edges through the consolidation pass. */
async function seedRelationships(
  tx: Database,
  fixture: KgAxisFixture,
  names: EntityWriteMap,
): Promise<void> {
  const rows = [edge("Alpha", "Beta", "RELATES_TO"), edge("Alpha", "Gamma", "MENTIONS")];
  await consolidateRelationshipRowsDetailed(tx, fixture.stackId, rows, names);
}

/** Every relationship row id of the Stack, ordered by type. */
async function relationshipIdsOf(tx: Database, fixture: KgAxisFixture): Promise<readonly string[]> {
  const rows = await tx.execute<{ id: string }>(sql`
    select id from ontology_relationships where stack_id = ${fixture.stackId} order by type`);
  return rows.map((row) => row.id);
}

/** Every entity row id of the Stack, ordered by name. */
async function entityIdsOf(tx: Database, fixture: KgAxisFixture): Promise<readonly string[]> {
  const rows = await tx.execute<{ id: string }>(sql`
    select id from ontology_entities where stack_id = ${fixture.stackId} order by name`);
  return rows.map((row) => row.id);
}

/** The one finding, with the affected rows a case wants and at most two sides. */
function findingWith(
  rows: readonly AffectedRowInput[],
  threat: "HIGH" | "MEDIUM" = "MEDIUM",
): ContradictionFindingInput {
  return {
    id: FINDING_ID,
    rule: "kg.semantic-contradiction",
    severity: "error",
    threat,
    tier: "provider-judgement",
    class: "relationship",
    subject: "RELATES_TO",
    message: "RELATES_TO carries two values the assessor judged contradictory.",
    affectedRows: rows,
  };
}

/** Store the finding through the real write path, with its document provenance. */
async function seedFinding(
  fixture: KgAxisFixture,
  finding: ContradictionFindingInput,
  documentId: string,
): Promise<void> {
  const evidence = contradictionEvidenceFingerprint({
    stackId: fixture.stackId,
    touchedEntityIds: ["66666666-6666-4666-8666-666666666666"],
    writtenRelationships: 1,
  });
  await fixture.db.transaction(async (tx) => {
    await persistContradictionFindings(tx, fixture.stackId, [finding], evidence, documentId);
  });
}

/** One fixture with its two live edges and a finding naming both of them. */
interface TwoSided {
  readonly graph: Seeded;
  readonly first: string;
  readonly second: string;
}

/** Seed the graph and the two-sided finding every two-sided case resolves. */
async function seedTwoSided(fixture: KgAxisFixture): Promise<TwoSided> {
  const graph = await seedGraph(fixture);
  const [first, second] = graph.edges as [string, string];
  const rows = graph.edges.map((rowId) => ({ kind: "relationship" as const, rowId }));
  await seedFinding(fixture, findingWith(rows), graph.documentId);
  return { graph, first, second };
}

/** POST one body to the resolve route of the finding under test. */
function postResolve(fixture: KgAxisFixture, body: Record<string, unknown>): request.Test {
  return request(appFor(fixture.db))
    .post(`/stacks/${fixture.stackId}/contradictions/${FINDING_ID}/resolve`)
    .send(body);
}

/** One entry of the Stack's log, as the cases read it. */
interface LogEntry {
  readonly eventType: string;
  readonly payload: Record<string, unknown>;
}

/** Every event this Stack's log holds, in its own order. */
async function logOf(fixture: KgAxisFixture): Promise<readonly LogEntry[]> {
  const entries = await createEventStore(fixture.db).readFrom<Record<string, unknown>>(
    fixture.stackId,
    "kg",
    "0",
  );
  return entries.map((entry) => ({ eventType: entry.eventType, payload: entry.payload }));
}

/** One relationship row's validity text, read from the table. */
async function retiredAtOf(fixture: KgAxisFixture, relationshipId: string): Promise<string | null> {
  const rows = await fixture.client<{ retired: string | null }[]>`
    select retired_at::text as retired from ontology_relationships
    where stack_id = ${fixture.stackId} and id = ${relationshipId}`;
  return rows[0]?.retired ?? null;
}

/** The finding row's status and instant, as the table holds them. */
async function findingRowOf(
  fixture: KgAxisFixture,
): Promise<{ status: string; resolved_at: string | null } | undefined> {
  const rows = await fixture.client<{ status: string; resolved_at: string | null }[]>`
    select status, resolved_at::text as resolved_at from kg_contradiction_findings
    where stack_id = ${fixture.stackId} and finding_id = ${FINDING_ID}`;
  return rows[0];
}

/** The block row a grave judgement opened, or `undefined` when none exists. */
async function blockRowOf(
  fixture: KgAxisFixture,
): Promise<Record<string, unknown> | undefined> {
  const rows = await fixture.client<Record<string, unknown>[]>`
    select block_id, status, note, coalesce(resolved_at::text, '') as resolved_at
      from kg_contradiction_blocks where stack_id = ${fixture.stackId}`;
  return rows[0];
}

/** A digest of everything an act could touch: the log and the row state of one Stack. */
async function digestOf(fixture: KgAxisFixture): Promise<string> {
  const log = await logOf(fixture);
  const rows = await fixture.client<Record<string, unknown>[]>`
    select 'rel' as kind, id::text as a, type as b, coalesce(retired_at::text, '') as c
      from ontology_relationships where stack_id = ${fixture.stackId}
    union all
    select 'doc', id::text, filename, '' from stack_documents where stack_id = ${fixture.stackId}
    union all
    select 'finding', finding_id, status, coalesce(resolved_at::text, '')
      from kg_contradiction_findings where stack_id = ${fixture.stackId}
    union all
    select 'affected', finding_id, row_kind, row_id::text
      from kg_contradiction_affected_rows where stack_id = ${fixture.stackId}
    union all
    select 'block', block_id, status,
           coalesce(resolved_at::text, '') || '|' || coalesce(note, '')
      from kg_contradiction_blocks where stack_id = ${fixture.stackId}
    order by 1, 2, 3, 4`;
  return createHash("sha256").update(JSON.stringify([log, rows])).digest("hex");
}

describe("refuting the single relationship side of a finding", () => {
  it("retires the edge, records the finding and appends the rejected resolution", async () => {
    await withKgAxisFixture("refute-one-side", async (fixture) => {
      const graph = await seedGraph(fixture);
      const [edgeId, otherEdge] = graph.edges as [string, string];
      const rows = [{ kind: "relationship" as const, rowId: edgeId }];
      await seedFinding(fixture, findingWith(rows), graph.documentId);

      const response = await postResolve(fixture, { status: "refuted", ...GROUND });
      expect(response.status).toBe(200);
      const body = response.body as Record<string, unknown>;
      expect(body["outcome"]).toBe("resolved");
      expect(body["status"]).toBe("refuted");
      expect(body["refutedRelationshipIds"]).toEqual([edgeId]);
      const row = await findingRowOf(fixture);
      expect(row?.status).toBe("refuted");
      expect(row?.resolved_at).not.toBeNull();
      expect(await retiredAtOf(fixture, edgeId)).not.toBeNull();
      expect(await retiredAtOf(fixture, otherEdge)).toBeNull();

      const log = await logOf(fixture);
      const retired = log.filter((entry) => entry.eventType === "EdgeRetired");
      expect(retired).toHaveLength(1);
      expect(retired[0]?.payload).toMatchObject({ reason: GROUND.reason, actor: GROUND.actor });
      const resolved = log.filter((entry) => entry.eventType === "ResolutionRecorded");
      expect(resolved).toHaveLength(1);
      expect(resolved[0]?.payload).toMatchObject({
        findingId: FINDING_ID,
        decision: "rejected",
        reason: GROUND.reason,
        actor: GROUND.actor,
      });
    });
  });
});

describe("a two-sided finding refused without the side named", () => {
  it("refuses refuted_by_required 422 when refutedBy is omitted, changing nothing", async () => {
    await withKgAxisFixture("refute-two-omitted", async (fixture) => {
      await seedTwoSided(fixture);
      const before = await digestOf(fixture);

      const response = await postResolve(fixture, { status: "refuted", ...GROUND });
      expect(response.status).toBe(422);
      expect(String((response.body as { detail: string }).detail)).toContain("refuted_by_required");
      expect(await digestOf(fixture)).toBe(before);
    });
  });
});

describe("retiring the side refutedBy names", () => {
  it("retires only that side, leaving the other edge served", async () => {
    await withKgAxisFixture("refute-two-one", async (fixture) => {
      const { first, second } = await seedTwoSided(fixture);

      const body = { status: "refuted", ...GROUND, refutedBy: [first] };
      const response = await postResolve(fixture, body);
      expect(response.status).toBe(200);
      expect((response.body as Record<string, unknown>)["refutedRelationshipIds"]).toEqual([first]);
      expect(await retiredAtOf(fixture, first)).not.toBeNull();
      expect(await retiredAtOf(fixture, second)).toBeNull();
    });
  });
});

describe("retiring both sides of a two-sided finding", () => {
  it("retires both edges when refutedBy names both", async () => {
    await withKgAxisFixture("refute-two-both", async (fixture) => {
      const { graph } = await seedTwoSided(fixture);

      const body = { status: "refuted", ...GROUND, refutedBy: [...graph.edges] };
      const response = await postResolve(fixture, body);
      expect(response.status).toBe(200);
      expect(await retiredAtOf(fixture, graph.edges[0] as string)).not.toBeNull();
      expect(await retiredAtOf(fixture, graph.edges[1] as string)).not.toBeNull();
      const log = await logOf(fixture);
      expect(log.filter((entry) => entry.eventType === "EdgeRetired")).toHaveLength(2);
    });
  });
});

describe("a foreign refutedBy id on a two-sided finding", () => {
  it("refuses 422 not_an_affected_relationship, changing nothing", async () => {
    await withKgAxisFixture("refute-two-foreign", async (fixture) => {
      await seedTwoSided(fixture);
      const before = await digestOf(fixture);

      const body = {
        status: "refuted",
        ...GROUND,
        refutedBy: ["99999999-9999-4999-8999-999999999999"],
      };
      const response = await postResolve(fixture, body);
      expect(response.status).toBe(422);
      expect(String((response.body as { detail: string }).detail)).toContain(
        "not_an_affected_relationship",
      );
      expect(await digestOf(fixture)).toBe(before);
    });
  });
});

describe("duplicate refutedBy ids on a two-sided finding", () => {
  it("deduplicates them, appending one EdgeRetired per edge", async () => {
    await withKgAxisFixture("refute-two-duplicates", async (fixture) => {
      const { first, second } = await seedTwoSided(fixture);

      const refutedBy = [first, first.toUpperCase(), second];
      const response = await postResolve(fixture, { status: "refuted", ...GROUND, refutedBy });
      expect(response.status).toBe(200);
      const retired = (await logOf(fixture)).filter((entry) => entry.eventType === "EdgeRetired");
      expect(retired).toHaveLength(2);
      expect(await retiredAtOf(fixture, first)).not.toBeNull();
      expect(await retiredAtOf(fixture, second)).not.toBeNull();
    });
  });
});

describe("a finding whose affected rows name no relationship side", () => {
  it("refuses 409 no_refutable_claim, changing nothing", async () => {
    await withKgAxisFixture("refute-no-claim", async (fixture) => {
      const graph = await seedGraph(fixture);
      const entityId = graph.entities[0] as string;
      await seedFinding(
        fixture,
        findingWith([{ kind: "entity", rowId: entityId }]),
        graph.documentId,
      );
      const before = await digestOf(fixture);

      const response = await postResolve(fixture, { status: "refuted", ...GROUND });
      expect(response.status).toBe(409);
      expect(String((response.body as { detail: string }).detail)).toContain("no_refutable_claim");
      expect(await digestOf(fixture)).toBe(before);
    });
  });
});

describe("an edge that already carries retired_at", () => {
  it("appends no second EdgeRetired and still refutes the finding", async () => {
    await withKgAxisFixture("refute-already-retired", async (fixture) => {
      const graph = await seedGraph(fixture);
      const edgeId = graph.edges[0] as string;
      await seedFinding(
        fixture,
        findingWith([{ kind: "relationship", rowId: edgeId }]),
        graph.documentId,
      );
      const retireUrl = `/stacks/${fixture.stackId}/relationships/${edgeId}/retire`;
      await request(appFor(fixture.db)).post(retireUrl).send(GROUND).expect(200);

      const response = await postResolve(fixture, { status: "refuted", ...GROUND });
      expect(response.status).toBe(200);
      const log = await logOf(fixture);
      expect(log.filter((entry) => entry.eventType === "EdgeRetired")).toHaveLength(1);
      expect(log.filter((entry) => entry.eventType === "ResolutionRecorded")).toHaveLength(1);
      expect((await findingRowOf(fixture))?.status).toBe("refuted");
    });
  });
});

describe("an open HIGH block on the refuted finding", () => {
  it("is untouched by the refute act", async () => {
    await withKgAxisFixture("refute-high-block", async (fixture) => {
      const graph = await seedGraph(fixture);
      const edgeId = graph.edges[0] as string;
      await seedFinding(
        fixture,
        findingWith([{ kind: "relationship", rowId: edgeId }], "HIGH"),
        graph.documentId,
      );
      const blockBefore = await blockRowOf(fixture);
      expect(blockBefore?.["status"]).toBe("open");

      const response = await postResolve(fixture, { status: "refuted", ...GROUND });
      expect(response.status).toBe(200);
      expect(await blockRowOf(fixture)).toEqual(blockBefore);
      const log = await logOf(fixture);
      expect(log.filter((entry) => entry.eventType === "ResolutionRecorded")).toHaveLength(1);
    });
  });
});

describe("GET /stacks/:stackId/contradictions serves the additive DTO keys", () => {
  it("exposes documentId, affectedRelationshipIds and refutedRelationshipIds", async () => {
    await withKgAxisFixture("refute-dto", async (fixture) => {
      const { graph, first } = await seedTwoSided(fixture);
      const sorted = [...graph.edges].sort();
      const url = `/stacks/${fixture.stackId}/contradictions`;

      const before = await request(appFor(fixture.db)).get(url).expect(200);
      const [unrefuted] = before.body as readonly Record<string, unknown>[];
      expect(unrefuted?.["documentId"]).toBe(graph.documentId);
      expect(unrefuted?.["affectedRelationshipIds"]).toEqual(sorted);
      expect(unrefuted?.["refutedRelationshipIds"]).toEqual([]);
      expect(Object.keys(unrefuted ?? {}).slice(-3)).toEqual([
        "documentId",
        "affectedRelationshipIds",
        "refutedRelationshipIds",
      ]);

      await postResolve(fixture, { status: "refuted", ...GROUND, refutedBy: [first] }).expect(200);
      const after = await request(appFor(fixture.db)).get(url).expect(200);
      const [refuted] = after.body as readonly Record<string, unknown>[];
      expect(refuted?.["affectedRelationshipIds"]).toEqual(sorted);
      expect(refuted?.["refutedRelationshipIds"]).toEqual([first]);
      expect(refuted?.["status"]).toBe("refuted");
    });
  });
});
