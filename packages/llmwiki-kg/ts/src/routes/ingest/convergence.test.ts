/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/convergence.test.ts
 * @description Two ingest-level facts a reclassification pass depends on: a
 * re-ingest must not duplicate the evidence it already recorded, and two
 * assertions that fold onto ONE stored edge must not lose the second one
 * silently.
 *
 * WHY THIS FILE EXISTS. Both are silent by nature.
 *
 * - `kg_evidence` is append-only and was written with a plain INSERT, so a
 *   re-ingest of the same document recorded the same quote twice and "how many
 *   sources back this fact" became a count of retries (S45.12).
 * - `unique_edge_per_stack` is `(stack_id, from, to, type)`, and `type` is the
 *   FOLDED label, so two spellings of one verb between the same endpoints
 *   collide there while their identity keys differ. The `on conflict do update`
 *   keeps the first predicate — which is the right survivor — but said nothing
 *   about the second assertion, so the loss was invisible (S43).
 *
 * No classifier is configured in this file: neither fact is a classification, and
 * leaving the decision stage out keeps the counts exact.
 */

import "../../core/extraction-provider-env.js";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Express } from "express";
import { sql } from "drizzle-orm";

import { withFixtureTenant } from "../fixture-tenant.js";
import { installFetchStub, uninstallFetchStub } from "../../core/extraction-harness.js";
import {
  createDocument,
  database,
  deleteFixtureRows,
  skipReason,
  useDomainPrefix,
} from "../ingest-harness.js";
import {
  buildIngestApp,
  createLabeledStack,
  ingestAndCompile as runIngestAndCompile,
  OPEN_QUERY,
} from "./ingest-compile-helpers.js";

useDomainPrefix("converge");

/** The prose both documents paraphrase, with the verb spelled two ways. */
const BODY_SPACED = "El runbook deja sin efecto la política anterior.";
const BODY_SNAKED = "El runbook deja_sin_efecto la política anterior.";

/** The triplet the model answers for each spelling. */
function triplet(relation: string): unknown {
  return {
    triplets: [
      {
        subject: { type: "document", name: "runbook" },
        relation: { type: relation },
        object: { type: "policy", name: "política anterior" },
      },
    ],
    entities: [],
  };
}

/** Builds an app with the production transaction shape and no classifier. */
function buildApp(): Express {
  return buildIngestApp({ decisions: () => undefined });
}

/** Creates a Stack with no `type_catalog`, so the documented default is in force. */
function createStack(app: Express, label: string): Promise<string> {
  return createLabeledStack(app, "Converge", label);
}

/**
 * Ingests one document and compiles it under the OPEN contract.
 *
 * The Stack declares no ontology, so the open contract is what keeps the two spellings of
 * the free-form verb this suite converges on.
 *
 * @param app - The running app.
 * @param stackId - The Stack that owns the document.
 * @param documentId - The document to ingest and compile.
 * @param answer - What the extraction model answers for that document.
 */
function ingestAndCompile(
  app: Express,
  stackId: string,
  documentId: string,
  answer: unknown,
) {
  return runIngestAndCompile(app, stackId, documentId, [answer], OPEN_QUERY);
}

/** How many evidence rows this Stack holds. */
async function evidenceCount(stackId: string): Promise<number> {
  const rows = await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute<{ n: number }>(sql`
      select count(*)::int as n from kg_evidence where stack_id = ${stackId}
    `),
  );
  return rows[0]?.n ?? -1;
}

/** Every classification-log row written for this Stack, newest last. */
async function logRows(stackId: string) {
  return withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute<{ candidate_kind: string; candidate_ref: string; new_state: string; reason: string | null }>(sql`
      select candidate_kind, candidate_ref, new_state, reason
      from kg_classification_log where stack_id = ${stackId} order by created_at, id
    `),
  );
}

describe.skipIf(skipReason !== false)("re-ingest keeps one evidence row per span", () => {
  let app: Express;

  beforeEach(async () => {
    await deleteFixtureRows();
    app = buildApp();
    installFetchStub();
  });

  afterEach(async () => {
    uninstallFetchStub();
    await deleteFixtureRows();
  });

  it("keeps a second document's evidence for the same entity (S43)", async () => {
    const stackId = await createStack(app, "accumulate");
    const first = await createDocument(stackId, BODY_SPACED, "first.txt");
    const second = await createDocument(stackId, BODY_SNAKED, "second.txt");

    await ingestAndCompile(app, stackId, first, triplet("deja sin efecto"));
    await ingestAndCompile(app, stackId, second, triplet("deja_sin_efecto"));

    // Two documents that state the same claim corroborate it: the second one adds its
    // own span and never replaces the first, so provenance keeps every source.
    const documents = await withFixtureTenant(database(), { stackId }, (tx) =>
      tx.execute<{ n: number }>(sql`
        select count(distinct document_id)::int as n from kg_evidence
        where stack_id = ${stackId} and candidate_kind = 'entity' and evidence_text = 'runbook'
      `),
    );
    expect(documents[0]?.n).toBe(2);
  });

  it("does not duplicate a candidate's evidence on a second ingest (S45.12)", async () => {
    const stackId = await createStack(app, "evidence");
    const documentId = await createDocument(stackId, BODY_SPACED);
    const answer = triplet("deja sin efecto");

    await ingestAndCompile(app, stackId, documentId, answer);
    const afterFirst = await evidenceCount(stackId);
    await ingestAndCompile(app, stackId, documentId, answer);
    const afterSecond = await evidenceCount(stackId);

    // Two entities and one relation, one textual row each. The same span judged
    // again is the same evidence, not corroboration: a retried compile must not
    // inflate provenance into a count of attempts.
    expect(afterFirst).toBe(3);
    expect(afterSecond).toBe(afterFirst);
  });
});

describe.skipIf(skipReason !== false)("two predicates folding onto one edge", () => {
  let app: Express;

  beforeEach(async () => {
    await deleteFixtureRows();
    app = buildApp();
    installFetchStub();
  });

  afterEach(async () => {
    uninstallFetchStub();
    await deleteFixtureRows();
  });

  it("keeps the first predicate and records the collision (S45.11, S43)", async () => {
    const stackId = await createStack(app, "collision");
    const first = await createDocument(stackId, BODY_SPACED, "first.txt");
    const second = await createDocument(stackId, BODY_SNAKED, "second.txt");

    await ingestAndCompile(app, stackId, first, triplet("deja sin efecto"));
    await ingestAndCompile(app, stackId, second, triplet("deja_sin_efecto"));

    const edges = await withFixtureTenant(database(), { stackId }, (tx) =>
      tx.execute<{ type: string; predicate: string | null; identity_key: string }>(sql`
        select type, predicate, identity_key from ontology_relationships where stack_id = ${stackId}
      `),
    );
    // One edge, because `unique_edge_per_stack` folds the two spellings into one
    // `type`. The survivor carries the FIRST document's verb, never the last
    // writer's, and the `predicate` column is never overwritten.
    expect(edges).toHaveLength(1);
    expect(edges[0]?.predicate).toBe("deja sin efecto");

    // The second assertion is not silently gone: the collision is on the record,
    // naming the ref that was absorbed and the predicate that survived.
    const logs = await logRows(stackId);
    const collision = logs.find((row) => row.reason?.startsWith("relation_collision") === true);
    expect(collision).toBeDefined();
    expect(collision?.candidate_kind).toBe("relationship");
    expect(collision?.candidate_ref).toContain("deja_sin_efecto");
    expect(collision?.reason).toContain("deja sin efecto");
  });
});
