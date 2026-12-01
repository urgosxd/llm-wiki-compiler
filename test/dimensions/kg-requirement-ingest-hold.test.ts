/**
 * @file test/dimensions/kg-requirement-ingest-hold.test.ts
 * @description S1, S2 and S3 of `odd/tasks/wiki-hold-structural-refusal.md`, RE-BASED by
 * `odd/tasks/kg-compile-phase.md` S8.a option (ii): what a `HIGH` deterministic finding over an unmet
 * requirement the Stack declares now does to a run.
 *
 * ## What the door used to answer, and what it answers after the compile moved
 *
 * The premise this file was written on was "a structural finding refuses the WIKI INGEST". The graph
 * write moved out of the ingest transaction (`kg-compile-phase.md` S3.b) and the gate moved with the
 * work (S8.a, option (ii)), so that premise is gone BY DECISION: the ingest is never refused, the
 * SOURCE stays stored, and it is the COMPILE that refuses -- rolling back its own graph and nothing
 * else.
 *
 * What survives unchanged is the property the original cases were really about: a structural HIGH
 * mints NO `res_` token, because there is no stored judgement a justify could replay. The token was
 * never the ingest's to mint; it is the compile's refusal that has no answer surface, and this file
 * now asserts that on the refusal that exists.
 *
 * ## Why the factory the coordinator holds is the PRODUCTION one
 *
 * Nothing is injected at the verdict: the graph dimension's shipped `compile` runs the real graph write
 * and the real whole-Stack lint on its own transaction, so the finding is the one
 * `kg.relationship-required-missing` derives. Only `prepare` is replaced, because that is where the
 * provider spend lives. And the hold hook is the ingest service's own shape
 * (`holdPendingResolution`, built here over `createPendingResolution`) rather than a recorder, so
 * "no pending record was written" is a fact about the store a justify would read.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { withStack } from "../fixtures/stack-harness.js";
import type { KgPostgresHarness } from "../fixtures/kg-postgres.js";
import {
  IngestBlockedByThreat,
  ingestDimensions,
} from "../../packages/wiki/src/dimensions/coordinator.js";
import type { HoldForReview } from "../../packages/wiki/src/dimensions/review-hold.js";
import { createKgDimension } from "../../packages/wiki/src/dimensions/kg/index.js";
import { createWikiStoreDimension } from "../../packages/wiki/src/dimensions/wiki/database.js";
import type { StoredWikiWrite } from "../../packages/wiki/src/dimensions/wiki/store-dimension.js";
import {
  createPendingResolution,
  listPendingResolutions,
} from "../../packages/wiki/src/services/resolution/pending-store.js";
import type {
  Dimension,
  DimensionInput,
  PreparedWrite,
} from "../../packages/wiki/src/dimensions/types.js";

/** The rule the declaration's violation reaches, by the id production declares. */
const RULE = "kg.relationship-required-missing";

/** S1's sentence as a declaration: a use case needs at least one business rule. */
const DECLARATION = {
  entityTypes: ["USE_CASE", "BUSINESS_RULE"],
  relationshipTypes: ["REQUIRES"],
  requirements: [{ entityType: "USE_CASE", relationshipType: "REQUIRES", minCount: 1 }],
};

/** One document, shaped exactly as an ingest builds it. */
const INPUT: DimensionInput = {
  source: "https://example.test/requirement",
  title: "Requirement",
  document: "# Requirement\n\nThe checkout use case is described here.\n",
  body: "The checkout use case is described here.",
};

/** One use case with no outgoing relationship: the unmet declaration, as a graph row. */
const USE_CASE = {
  name: "checkout",
  type: "USE_CASE",
  description: "A use case",
  confidence: 0.9,
  sourceChunkIndices: [0],
};

/** One chunk, shaped as `chunkAndEmbed` returns it. This path never writes it. */
const CHUNK = {
  documentId: "label",
  stackId: "ignored-by-commit",
  chunkIndex: 0,
  content: INPUT.body,
  contentHash: "a".repeat(64),
  tokenCount: 8,
  embedding: [0.1, 0.2],
  chunkerStrategy: "sentence",
};

/** The graph write this run would commit, built by hand so no provider is called. */
function prepared(): PreparedWrite {
  return {
    unchanged: false,
    handle: {
      documentId: "label",
      registration: { source: INPUT.source, body: INPUT.body, title: INPUT.title },
      chunks: [CHUNK],
      entities: [USE_CASE],
      relationships: [],
      rejected: [],
      failedChunks: 0,
      mangledChunks: 0,
      schemaViolations: 0,
      reusedChunks: 0,
      extractedChunks: 0,
      extractedHashes: [],
    },
  };
}

/** The shipped graph dimension with its provider stage replaced by {@link prepared}. */
function graphDimension(harness: KgPostgresHarness): Dimension {
  const shipped = createKgDimension({
    stackId: harness.stackId,
    stackName: "kg-requirement-hold",
    databaseUrl: harness.url,
  });
  return { ...shipped, prepare: async () => prepared() };
}

/**
 * The ingest service's own hold shape: persist the record and answer its `res_` token.
 *
 * The artifact is chosen exactly as `heldArtifactOf` (`services/ingest/service.ts`) chooses it — the
 * wiki dimension's prepared write — because that is the handle a justify replays later. Supplying it
 * is what makes "no record was written" a claim about the hook rather than about its absence.
 */
function holding(root: string): HoldForReview {
  return async (hold) => {
    const held = hold.artifacts.find((artifact) => artifact.dimension === "wiki");
    const record = await createPendingResolution({
      root,
      stackId: hold.stackId,
      resolutionKeys: hold.resolutionKeys,
      evidenceFingerprints: hold.evidenceFingerprints,
      findingIds: hold.findings.map((finding) => finding.id),
      remediation: hold.remediation,
      artifact: held?.handle as StoredWikiWrite,
    });
    return { token: record.token };
  };
}

/** Store the declaration on the Stack, the way the index writes that column. */
async function declare(harness: KgPostgresHarness): Promise<void> {
  await harness.db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.stack_id', ${harness.stackId}, true)`);
    await tx.execute(
      sql`update stacks set ontology = ${JSON.stringify(DECLARATION)}::jsonb
          where id = ${harness.stackId}`,
    );
  });
}

/** How many graph entity rows this Stack holds, read after the run. */
async function entitiesStored(harness: KgPostgresHarness): Promise<number> {
  const rows = await harness.db.execute<{ n: number }>(
    sql`select count(*)::int as n from ontology_entities where stack_id = ${harness.stackId}`,
  );
  return (rows[0] as { n?: number } | undefined)?.n ?? -1;
}

/**
 * Every tenant-scoped table one compile can write, as the KG fingerprint names them.
 *
 * Spelled here because the boundary gate forbids a wiki-side test from importing the KG's own
 * `stackFingerprint` (`test/**` is wiki-side, `eslint.config.mjs`'s `WIKI_SIDE`), and the property
 * this file needs is the same one: a per-table content digest, so an `UPDATE` that moves no count
 * still fails. `packages/api/src/host/wiki-hold-path-proof.test.ts` asserts the very same property
 * through the real instrument from the one zone allowed to reach both sides.
 */
const FINGERPRINTED_TABLES = [
  "document_chunks",
  "ontology_entities",
  "ontology_relationships",
  "kg_evidence",
  "kg_classification_log",
  "entity_source_documents",
  "stack_documents",
] as const;

/**
 * What this Stack holds at CONTENT level: one row count and one whole-row digest per table.
 *
 * @param harness - The provisioned Stack.
 * @returns `table:count:digest` per fingerprinted table, in the declared order.
 */
async function fingerprintOf(harness: KgPostgresHarness): Promise<readonly string[]> {
  const rows = await harness.db.execute<{ table_name: string; rows: number; digest: string }>(sql`
    select 'document_chunks' as table_name, count(*)::int as rows,
           coalesce(md5(string_agg(t::text, '|' order by t::text)), '') as digest
      from document_chunks t where t.stack_id = ${harness.stackId}
    union all select 'ontology_entities', count(*)::int,
           coalesce(md5(string_agg(t::text, '|' order by t::text)), '')
      from ontology_entities t where t.stack_id = ${harness.stackId}
    union all select 'ontology_relationships', count(*)::int,
           coalesce(md5(string_agg(t::text, '|' order by t::text)), '')
      from ontology_relationships t where t.stack_id = ${harness.stackId}
    union all select 'kg_evidence', count(*)::int,
           coalesce(md5(string_agg(t::text, '|' order by t::text)), '')
      from kg_evidence t where t.stack_id = ${harness.stackId}
    union all select 'kg_classification_log', count(*)::int,
           coalesce(md5(string_agg(t::text, '|' order by t::text)), '')
      from kg_classification_log t where t.stack_id = ${harness.stackId}
    union all select 'entity_source_documents', count(*)::int,
           coalesce(md5(string_agg(t::text, '|' order by t::text)), '')
      from entity_source_documents t where t.stack_id = ${harness.stackId}
    union all select 'stack_documents', count(*)::int,
           coalesce(md5(string_agg(sd.id::text || ':' || coalesce(sd.audit::text, 'null'), '|' order by sd.id)), '')
      from stack_documents sd where sd.stack_id = ${harness.stackId}
  `);
  return FINGERPRINTED_TABLES.map((table) => {
    const row = rows.find((entry) => entry.table_name === table);
    if (row === undefined) throw new Error(`the fingerprint read returned no row for ${table}`);
    return `${table}:${row.rows}:${row.digest}`;
  });
}

/**
 * Drive one ingest of the declared-and-violating world and answer its outcome.
 *
 * The run must NOT throw: a refused compile is not a failed ingest (S6), and the whole point of the
 * decision this file was re-based on is that the stored source survives the refusal. A throw here is
 * the regression.
 *
 * @param root - Scratch project root the pending records would live under.
 * @param harness - The provisioned Stack.
 * @returns The outcome, so a case can read both halves off it.
 */
async function refusedCompile(
  root: string,
  harness: KgPostgresHarness,
): Promise<Awaited<ReturnType<typeof ingestDimensions>>> {
  const wiki = createWikiStoreDimension({ db: harness.db, stackId: harness.stackId, root });
  return await ingestDimensions(
    harness.db,
    harness.stackId,
    INPUT,
    [wiki, graphDimension(harness)],
    { holdForReview: holding(root) },
  );
}

describe("S2, re-based — a structural finding refuses the COMPILE and mints no token", () => {
  it("leaves the source stored, the graph absent, and no pending record behind", async () => {
    await withStack("kg-requirement-refusal", async (harness) => {
      await declare(harness);
      const root = await mkdtemp(path.join(tmpdir(), "kgreq-refusal-"));
      try {
        const before = await fingerprintOf(harness);
        const outcome = await refusedCompile(root, harness);

        // THE INGEST WAS NOT REFUSED: the run returned, and its dimension report says the write landed.
        const kgRun = outcome.dimensionRuns.find((entry) => entry.name === "kg");
        expect(kgRun?.state).toBe("committed");
        // THE COMPILE WAS: one entry, failed, naming the rule the declaration's violation reaches.
        expect(outcome.dimensionCompiles).toHaveLength(1);
        expect(outcome.dimensionCompiles?.[0]).toMatchObject({
          name: "kg",
          state: "failed",
          error: expect.stringContaining(RULE),
        });
        // THE SURVIVAL ASSERTION, and it is only honest across two transactions: the SOURCE is stored
        // (`wiki.source_documents` is the ingest's row) while not one graph row exists. Asserting a
        // surviving `stack_documents` here would assert the coupling this feature removed -- that table
        // is the graph's own registration row, written inside the compile's transaction.
        const sources = await harness.db.execute<{ n: number }>(sql`
          select count(*)::int as n from wiki.source_documents where stack_id = ${harness.stackId}
        `);
        expect((sources[0] as { n?: number } | undefined)?.n).toBe(1);
        // The graph half is byte-identical to before the run: no entity, no document, no evidence row.
        expect(await entitiesStored(harness)).toBe(0);
        expect(await fingerprintOf(harness)).toEqual(before);
        // And the hold hook was never reached, so the store holds no record to list: a structural
        // cause has no stored judgement behind it, which is the property the token rule encodes.
        expect(await listPendingResolutions(root)).toEqual([]);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  }, 120_000);
});
