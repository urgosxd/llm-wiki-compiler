/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/live-projection.test.ts
 * @description S13's pin, at the grain the flip actually changed: the projector is the ONLY writer of
 * the four graph tables, it has exactly ONE live target, and a command that states a fact sees that
 * fact in the live row inside its own transaction.
 *
 * ## Why the census is not enough on its own
 *
 * `writer-inventory.test.ts` proves no file other than `live-projection.ts` names a write of these
 * tables. That is a property of the SOURCE, and it is satisfied by a command that emits a fact and
 * forgets to project: no other writer appears, and the row simply keeps its old value until some later
 * command projects. That is the failure mode this suite exists for — a missing projection is invisible
 * to a scan and to any corpus whose last step projects, which is exactly how the edge arm of the
 * catalog decision survived a green boundary.
 *
 * ## What is measured, and through which interface
 *
 * - Through `persistClassification`, the transaction OWNER the ingest pipeline calls, so the assertion
 *   is about a command and not about a helper an earlier run happened to wire. Both decision arms run
 *   in one transaction, and both rows must carry their decision when it commits.
 * - Through `projectStack` itself for the second criterion (S7): the same log projected twice must
 *   leave the SAME rows, closures included — the live twin of the replay-twice instrument.
 * - Through the two target constructors for S13's structural half: one live target, and the scratch
 *   guard that keeps a replay unable to aim a materialized row at a live schema.
 */
import { sql } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";

import type { ClassificationWriteContext } from "../../routes/ingest/classification-log.js";
import { persistClassification } from "../../routes/ingest/persist-classification.js";
import type { SupportJudgements } from "../../routes/ingest/support-stage.js";
import type {
  EntityClassificationDecision,
  RelationClassificationDecision,
} from "../classify/types.js";
import { projectStack } from "./live-projection.js";
import { liveProjectionTarget, projectionTarget, shadowTarget } from "./projection-materialization.js";
import {
  edge,
  inTransaction,
  node,
  shadowFixtureContext,
  writeForgottenDocument,
} from "./shadow-emission-harness.js";

/** This process's database, its observer and the skip gate every database-backed suite shares. */
const context = await shadowFixtureContext("The live projection suite needs a Postgres database.");
const { driver, skipped } = context;

afterAll(async () => {
  await context.dropFixtures();
});

/** The versions a decision is made under, minus the Stack, which every case supplies itself. */
const VERSIONS = {
  catalogVersion: "catalog-v1",
  classifierVersion: "classifier-v1",
  jevModel: "model-v1",
} as const;

/** The two row ids and the edge's stored identity, read off the tables the document write produced. */
interface CatalogTargets {
  readonly alphaId: string;
  readonly betaId: string;
  readonly edgeKey: string;
}

/**
 * Resolve the rows one catalog decision addresses, addressed exactly as its callers address them.
 *
 * @param stackId - The Stack the fixture wrote.
 * @returns The two node row ids and the edge row's stored identity key.
 */
async function catalogTargets(stackId: string): Promise<CatalogTargets> {
  return await inTransaction(context.url, async (tx) => {
    const nodes = await tx.execute<{ id: string; identityKey: string }>(sql`
      select id, identity_key as "identityKey" from ontology_entities
      where stack_id = ${stackId} and identity_key in ('alpha', 'beta')`);
    const edges = await tx.execute<{ identityKey: string }>(sql`
      select identity_key as "identityKey" from ontology_relationships where stack_id = ${stackId}`);
    const alpha = nodes.find((row) => row.identityKey === "alpha");
    const beta = nodes.find((row) => row.identityKey === "beta");
    const edgeRow = edges[0];
    if (alpha === undefined || beta === undefined || edgeRow === undefined) {
      throw new Error("the fixture did not write the rows the catalog decision addresses");
    }
    return { alphaId: alpha.id, betaId: beta.id, edgeKey: edgeRow.identityKey };
  });
}

/** The node decision the fixture records: the catalog admits `Beta` as a `COMPANY`. */
function entityDecision(): EntityClassificationDecision {
  return {
    kind: "entity",
    ref: "candidate:beta",
    name: "Beta",
    classificationState: "classified",
    canonicalType: "COMPANY",
    supportState: "supported",
    reason: null,
    readout: {
      choice: "COMPANY",
      probabilities: { COMPANY: 0.91, concept: 0.09 },
      confidence: 0.82,
      topProbability: 0.91,
      model: VERSIONS.jevModel,
    },
    catalogVersion: VERSIONS.catalogVersion,
  };
}

/** The relation decision the fixture records: the two endpoints are compatible. */
function relationDecision(identityKey: string): RelationClassificationDecision {
  return {
    kind: "relationship",
    ref: "candidate:relates_to",
    fromName: "Alpha",
    toName: "Beta",
    predicate: "relates to",
    identityKey,
    compatibility: "compatible",
    classificationState: "classified",
    canonicalType: "RELATES_TO",
    supportState: "supported",
    reason: null,
    readout: {
      choice: "RELATES_TO",
      probabilities: { RELATES_TO: 0.77, requires: 0.23 },
      confidence: 0.66,
      topProbability: 0.77,
      model: VERSIONS.jevModel,
    },
    catalogVersion: VERSIONS.catalogVersion,
  };
}

/** The five node columns one decision carries, as the LIVE row holds them. */
async function liveNode(stackId: string): Promise<Record<string, unknown> | undefined> {
  const rows = await inTransaction(context.url, (tx) =>
    tx.execute<Record<string, unknown>>(sql`
      select classification_state as "classificationState",
             canonical_type as "canonicalType",
             support_state as "supportState",
             jev_choice as "jevChoice",
             jev_model as "jevModel"
      from ontology_entities where stack_id = ${stackId} and identity_key = 'beta'`),
  );
  return rows[0];
}

/** The four edge columns the same decision carries, `compatibility` included. */
async function liveEdge(stackId: string): Promise<Record<string, unknown> | undefined> {
  const rows = await inTransaction(context.url, (tx) =>
    tx.execute<Record<string, unknown>>(sql`
      select classification_state as "classificationState",
             canonical_type as "canonicalType",
             support_state as "supportState",
             compatibility
      from ontology_relationships where stack_id = ${stackId}`),
  );
  return rows[0];
}

/** Every row of the four projected tables, whole, so a re-statement is compared cell by cell. */
async function liveSnapshot(stackId: string): Promise<readonly unknown[]> {
  return await inTransaction(context.url, async (tx) => {
    const query = (table: string): Promise<readonly { row: unknown }[]> =>
      tx.execute<{ row: unknown }>(sql`
        select to_jsonb(projected) as row from (
          select * from ${sql.identifier(table)} where stack_id = ${stackId}
        ) projected`);
    const nodes = await query("ontology_entities");
    const edges = await query("ontology_relationships");
    const entityAttribution = await query("entity_source_documents");
    const edgeAttribution = await query("relationship_source_documents");
    return [nodes, edges, entityAttribution, edgeAttribution];
  });
}

it.skipIf(skipped)(
  "the catalog's decisions reach the live rows in the transaction that states them (S13)",
  async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, {
      label: "catalog-arm",
      nodes: [node("Alpha"), node("Beta")],
      edges: [edge("Alpha", "Beta", "RELATES_TO")],
    });
    const targets = await catalogTargets(stackId);
    const writeContext: ClassificationWriteContext = { ...VERSIONS, stackId };
    await inTransaction(context.url, (tx) =>
      persistClassification(
        tx,
        writeContext,
        new Map([
          ["alpha", targets.alphaId],
          ["beta", targets.betaId],
        ]),
        [],
        {
          entityDecisions: [entityDecision()],
          relationDecisions: [relationDecision(targets.edgeKey)],
          catalogVersion: VERSIONS.catalogVersion,
          support: new Map() as SupportJudgements,
        },
      ),
    );

    // Both arms are asserted because both run in the same transaction: the node arm projected before
    // the flip's writer existed, and the edge arm is the one that stated a fact and wrote no row.
    expect(await liveNode(stackId)).toEqual({
      classificationState: "classified",
      canonicalType: "COMPANY",
      supportState: "supported",
      jevChoice: "COMPANY",
      jevModel: VERSIONS.jevModel,
    });
    expect(await liveEdge(stackId)).toEqual({
      classificationState: "classified",
      canonicalType: "RELATES_TO",
      supportState: "supported",
      compatibility: "compatible",
    });
  },
);

it.skipIf(skipped)(
  "a SECOND projection over the same log re-states the same rows, closures included (S7)",
  async () => {
    const { stackId } = await writeForgottenDocument(context.url, driver, {
      label: "projected-twice",
      nodes: [node("Alpha"), node("Beta")],
      edges: [edge("Alpha", "Beta", "RELATES_TO")],
    });
    const first = await inTransaction(context.url, (tx) => projectStack(tx, stackId));
    const before = await liveSnapshot(stackId);
    const second = await inTransaction(context.url, (tx) => projectStack(tx, stackId));
    const after = await liveSnapshot(stackId);

    // Non-vacuity: the Stack holds rows on both graph tables and at least one CLOSED attribution, so a
    // second pass has something to re-state and something it could re-date.
    expect(first.nodes).toBeGreaterThan(0);
    expect(first.edges).toBeGreaterThan(0);
    expect(first.closedEntityAttribution + first.closedEdgeAttribution).toBeGreaterThan(0);
    expect(second).toEqual(first);
    expect(after).toEqual(before);
  },
);

it("the writer has ONE live target, and the scratch guard still refuses a live schema (S13)", () => {
  expect(liveProjectionTarget()).toEqual({ schema: "public", prefix: "", temporary: false });
  // The guard a replay cannot pass: `projectionTarget` accepts `pg_temp` and nothing else outside the
  // generated `kg_replay_` shape, so no materialized row can be aimed at the tables served in `public`.
  for (const refused of ["public", "pg_temp", "kg_replay_short", "ontology_public_0123456789ab"]) {
    expect(() => projectionTarget(refused)).toThrow(/refusing to materialize a projection/);
  }
  expect(projectionTarget("kg_replay_0123456789ab")).toEqual({
    schema: "kg_replay_0123456789ab",
    prefix: "",
    temporary: false,
  });
  expect(shadowTarget()).toEqual({ schema: "pg_temp", prefix: "kg_shadow_", temporary: true });
});
