/**
 * @file test/dimensions/kg-requirement-ingest-hold.test.ts
 * @description T4 of `odd/tasks/ontology-cardinality-requirements.md` (S2, S7), the OTHER
 * dimension: what the WIKI ingest does with a `HIGH` the graph dimension reports for an unmet
 * requirement its Stack declares.
 *
 * ## What was unknown, and what is OBSERVED here
 *
 * The KG compile route answers a structural `409` that rolls the write back and offers nothing to
 * resolve. The wiki ingest folds what each dimension's commit REPORTS, and
 * `packages/wiki/src/dimensions/coordinator.ts` confines a blocking verdict to KG-origin findings
 * (`BLOCKING_DIMENSIONS = ["kg"]`) rather than excluding them. So a real `kg`-origin `HIGH` is
 * eligible to refuse the run — and this file drives a REAL declaration through the REAL graph
 * dimension so the answer is a measurement instead of a reading of that constant.
 *
 * Nothing is injected at the verdict: the graph dimension's shipped `commit` runs the real
 * `writeGraph` and the real whole-Stack lint on the coordinator's own transaction, so the finding
 * is the one `kg.relationship-required-missing` derives. Only `prepare` is replaced, because that
 * is where the provider spend lives and this case is about the fold rather than about extraction.
 *
 * ## Why the hold hook is the production shape and not a recorder
 *
 * The token is the whole question. A recorder could answer any string, so the hook below persists
 * through the same `createPendingResolution` store the ingest service uses
 * (`packages/wiki/src/services/ingest/service.ts`), which is what makes the `res_` token in the
 * refusal a real one and the record on disk a real one.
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
import { createPendingResolution } from "../../packages/wiki/src/services/resolution/pending-store.js";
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
 * wiki dimension's prepared write — because that is the handle a justify replays later.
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

describe("S2/S7 — a KG-origin HIGH from a declared requirement reaching the wiki ingest", () => {
  it("refuses the whole ingest and holds it with a real res_ token", async () => {
    await withStack("kg-requirement-hold", async (harness) => {
      await declare(harness);
      const root = await mkdtemp(path.join(tmpdir(), "kgreq-hold-"));
      try {
        const wiki = createWikiStoreDimension({ db: harness.db, stackId: harness.stackId, root });
        const outcome = await ingestDimensions(
          harness.db,
          harness.stackId,
          INPUT,
          [wiki, graphDimension(harness)],
          { holdForReview: holding(root) },
        ).then(
          () => undefined,
          (error: unknown) => error,
        );

        // The refusal, and NOT the "reported and never blocks" answer the wiki dimension's own
        // findings get: this finding is `kg`-origin, which `BLOCKING_DIMENSIONS` permits.
        expect(outcome).toBeInstanceOf(IngestBlockedByThreat);
        const blocked = outcome as IngestBlockedByThreat;
        expect(blocked.verdict.decision).toBe("review");
        const cause = blocked.verdict.causes.find((entry) => entry.rule === RULE);
        expect(cause?.threat).toBe("HIGH");
        // The token is the OTHER half: the wiki hold answers with one, so this refusal is
        // resolvable where the compile route's structural 409 is not.
        expect(blocked.pending?.token).toMatch(/^res_[0-9A-Z]{26}$/);
        // The write did not land, in either dimension: the whole transaction rolled back.
        expect(await entitiesStored(harness)).toBe(0);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  });
});
