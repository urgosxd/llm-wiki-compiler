/**
 * @file test/dimensions/kg-requirement-ingest-hold.test.ts
 * @description S1, S2 and S3 of `odd/tasks/wiki-hold-structural-refusal.md`: what the WIKI ingest
 * does with the `HIGH` a DETERMINISTIC rule reports over an unmet requirement the Stack declares.
 *
 * ## What the door used to answer, and what it answers now
 *
 * The KG compile route refuses a structural finding tokenlessly (`odd/tasks/ontology-cardinality-
 * requirements.md` S7): the write is rolled back and there is nothing to resolve. The wiki door used
 * to mint a `res_` token for that SAME finding while also rolling both dimensions back, which
 * promised a stored record that did not exist — justifying it replayed the wiki artifact, published
 * the page, and left the graph rows unwritten, so the Stack still violated its declaration.
 *
 * A held block therefore requires a PERSISTED JUDGEMENT (`tier: "provider-judgement"`), and a
 * finding a deterministic rule derived from stored rows gets the structural refusal instead: no
 * token, no pending record, nothing written. That is what these cases observe.
 *
 * ## Why the factory the coordinator holds is the PRODUCTION one
 *
 * Nothing is injected at the verdict: the graph dimension's shipped `commit` runs the real
 * `writeGraph` and the real whole-Stack lint on the coordinator's own transaction, so the finding is
 * the one `kg.relationship-required-missing` derives. Only `prepare` is replaced, because that is
 * where the provider spend lives. And the hold hook is the ingest service's own shape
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
 * Drive one ingest of the declared-and-violating world and answer its refusal.
 *
 * @param root - Scratch project root the pending records would live under.
 * @param harness - The provisioned Stack.
 * @returns The refusal, narrowed, so the cases assert on the payload rather than on a string.
 * @throws When the run did NOT refuse, which is the failure every case here exists for.
 */
async function structuralRefusal(root: string, harness: KgPostgresHarness): Promise<IngestBlockedByThreat> {
  const wiki = createWikiStoreDimension({ db: harness.db, stackId: harness.stackId, root });
  const settled = await ingestDimensions(
    harness.db,
    harness.stackId,
    INPUT,
    [wiki, graphDimension(harness)],
    { holdForReview: holding(root) },
  ).then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(settled instanceof IngestBlockedByThreat)) {
    throw new Error(`expected an IngestBlockedByThreat, received ${String(settled)}`);
  }
  return settled;
}

describe("S2 — a structural finding at the wiki door mints no token", () => {
  it("refuses with no pending payload, and writes neither rows nor a pending record", async () => {
    await withStack("kg-requirement-refusal", async (harness) => {
      await declare(harness);
      const root = await mkdtemp(path.join(tmpdir(), "kgreq-refusal-"));
      try {
        const before = await fingerprintOf(harness);
        const blocked = await structuralRefusal(root, harness);

        // The token is the whole decision: this finding has no stored record to name, so a
        // `res_` token would promise something a justify cannot deliver.
        expect(blocked.pending?.token).toBeUndefined();
        expect(blocked.pending).toBeUndefined();
        // The sentence names the rule, its subject and every exit a client has.
        expect(blocked.message).toContain(RULE);
        expect(blocked.message).toContain("checkout");
        expect(blocked.message).toContain("ontology declaration");
        expect(blocked.message).toContain("accept_finding");
        // Both dimensions rolled back: no entity row and a byte-identical Stack fingerprint.
        expect(await entitiesStored(harness)).toBe(0);
        expect(await fingerprintOf(harness)).toEqual(before);
        // And the hold hook was never reached, so the store holds no record to list.
        expect(await listPendingResolutions(root)).toEqual([]);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  }, 120_000);

  it("leaves no token a client could resolve, so the publish path is unreachable", async () => {
    await withStack("kg-requirement-unresolvable", async (harness) => {
      await declare(harness);
      const root = await mkdtemp(path.join(tmpdir(), "kgreq-unresolvable-"));
      try {
        const blocked = await structuralRefusal(root, harness);

        // S3 from the other side: justifying is the ONLY publish path a blocked wiki ingest has,
        // and it is entered by a token. With no record there is no token, so no client can reach
        // the commit that would publish a page the graph dimension never wrote.
        expect(blocked.verdict.decision).toBe("review");
        expect(await listPendingResolutions(root)).toEqual([]);
        expect(await entitiesStored(harness)).toBe(0);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  }, 120_000);
});
