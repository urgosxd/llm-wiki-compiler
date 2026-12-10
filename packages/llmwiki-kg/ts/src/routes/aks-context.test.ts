/**
 * @file packages/llmwiki-kg/ts/src/routes/aks-context.test.ts
 * @description Hybrid retrieval, at the function AND at `POST /aks/v1/context`, with the LLM stubbed.
 *
 * The scoring cases write vectors directly, so every expected score is computable. The endpoint case
 * at the bottom runs the REAL retrieval and stubs only the provider seam (`core/llm_clients.js`: the
 * query embedding and the completion), which is the same seam the sibling context suite stubs — so the
 * predicate under measurement (`sd.forgotten_at is null`) is the shipped one, not a double.
 */

import { describe, expect, it, beforeEach, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { sql } from "drizzle-orm";
import { retrieveRelevantChunks, toVectorLiteral } from "../core/retrieval.js";
import { forgetDocumentRow } from "../core/document-consolidation.js";
import { createFixture, createTestApp, database, deleteFixtureRows, oppositeVector, orthogonallyMixed, state, unitVector, useDomainPrefix } from "./aks-harness.js";
import type { Fixture } from "./aks-harness.js";

/** The query vector the stubbed provider returns, and the one the seeded chunk carries. */
const SEAM = vi.hoisted(() => ({
  vector: new Array<number>(768).fill(0).map((_, index) => (index === 0 ? 1 : 0)),
  entityNames: ["Gateway"],
}));

vi.mock("../core/llm_clients.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/llm_clients.js")>();
  return {
    ...actual,
    embedQuery: async () => SEAM.vector,
    complete: async () =>
      JSON.stringify({
        entity_names: SEAM.entityNames,
        reasoning: "the gateway routes embedding traffic",
        confidence: "HIGH",
      }),
  };
});

/**
 * Writes one chunk with an explicit embedding, returning its id.
 *
 * Module scope, because both describes need it: the scoring cases for geometry, the endpoint case for
 * a chunk the served retrieval can actually find.
 *
 * @param fixture - The fixture Stack and document the chunk belongs to.
 * @param content - The chunk text.
 * @param embedding - Its vector.
 * @param chunkIndex - Position within the document.
 * @param ageDays - How old the chunk is, for the recency factor.
 * @returns The chunk id.
 */
async function createChunk(
  fixture: Fixture,
  content: string,
  embedding: readonly number[],
  chunkIndex: number,
  ageDays = 0,
): Promise<string> {
  const chunkId = randomUUID();
  await database().execute(sql`
    insert into document_chunks (
      id, document_id, stack_id, chunk_index, content, content_hash,
      token_count, embedding, created_at
    )
    values (
      ${chunkId}, ${fixture.documentId}, ${fixture.stackId}, ${chunkIndex},
      ${content}, ${`hash-${chunkId}`}, ${10},
      ${toVectorLiteral(embedding)}::vector,
      now() - (${ageDays} * interval '1 day')
    )
  `);
  return chunkId;
}

// This file owns its own domain namespace: the split suites run in parallel
// against one database and the cleanup deletes by prefix.
useDomainPrefix("context");

/**
 * Retrieval scoring, exercised without the gateway.
 *
 * Vectors are written directly, so every expected score is computable from the
 * formula rather than observed from a model: this is the only way to pin the
 * geometric mean, the two 0.5 text fallbacks and the recency multiplier without
 * spending a provider call.
 */
describe.skipIf(state.skipReason !== false)(
  "hybrid retrieval scoring (no gateway)",
  () => {
    beforeEach(async () => {
      await deleteFixtureRows();
    });

    afterAll(async () => {
      await deleteFixtureRows();
    });

    it("renders pgvector literals the way Postgres reads them", () => {
      expect(toVectorLiteral([0.1, -0.2, 0])).toBe("[0.1,-0.2,0]");
      expect(toVectorLiteral([])).toBe("[]");
    });

    it("ranks a chunk that matches both signals above one that matches only one", async () => {
      const fixture = await createFixture();
      // Query text is long enough (>= 12 chars) to use trigram similarity.
      const query = "gateway routes embedding traffic";
      const [qa, qb] = await Promise.all([
        // Aligned with the query vector and sharing vocabulary.
        createChunk(fixture, `${query} through the nomic model`, unitVector(0), 0),
        // Aligned with the query vector but sharing no trigrams.
        createChunk(fixture, "zzzz wwwww qqqqq vvvvv", unitVector(0), 1),
      ]);
      // Orthogonal to the query vector but sharing vocabulary.
      const c = await createChunk(fixture, `${query} through the nomic model`, unitVector(1), 2);
      expect(c).not.toBe(qa);

      const chunks = await retrieveRelevantChunks(
        database(),
        fixture.stackId,
        query,
        unitVector(0),
        10,
      );

      const order = chunks.map((chunk) => chunk.id);
      expect(order[0]).toBe(qa);
      expect(order).toContain(qb);
      // The orthogonal chunk has vector_sim clamped to 0, so its score is 0.
      expect(chunks.find((chunk) => chunk.id === qb)?.similarity).toBeGreaterThan(0);
    });

    it("serves no chunk of a FORGOTTEN document, while the chunk row survives closed", async () => {
      const fixture = await createFixture();
      const query = "gateway routes embedding traffic";
      const chunkId = await createChunk(fixture, `${query} from a forgotten source`, unitVector(0), 0);
      // The precondition: the retrieval read serves this chunk BEFORE the forget, so the zero below is
      // a statement about the predicate and not about a corpus that never had a hit.
      const before = await retrieveRelevantChunks(database(), fixture.stackId, query, unitVector(0), 10);
      expect(before.map((chunk) => chunk.id)).toContain(chunkId);

      // The production forget path, not raw SQL: the closure of the attribution and the mark on the
      // document row, in one transaction.
      await database().transaction((tx) =>
        forgetDocumentRow(tx, fixture.stackId, fixture.documentId),
      );

      const after = await retrieveRelevantChunks(database(), fixture.stackId, query, unitVector(0), 10);
      expect(after.map((chunk) => chunk.id)).not.toContain(chunkId);
      // The chunk is still STORED — closed by the join, not swept by a cascade — which is what makes
      // the zero above `sd.forgotten_at is null`'s work.
      const stored = await database().execute<{ n: number }>(sql`
        select count(*)::int as n from document_chunks where id = ${chunkId}::uuid
      `);
      expect(stored[0]?.n).toBe(1);
    });

    it("clamps negative cosine similarity to zero instead of producing NaN", async () => {
      const fixture = await createFixture();
      const query = "opposing vector chunk";
      const id = await createChunk(fixture, query, oppositeVector(0), 0);

      const chunks = await retrieveRelevantChunks(
        database(),
        fixture.stackId,
        query,
        unitVector(0),
        10,
      );

      const found = chunks.find((chunk) => chunk.id === id);
      expect(found).toBeDefined();
      expect(Number.isNaN(found?.similarity ?? Number.NaN)).toBe(false);
      expect(found?.similarity).toBe(0);
    });

    it("applies the neutral 0.5 trigram fallback for a short query", async () => {
      const fixture = await createFixture();
      // Under 12 characters, so `text_sim` is exactly 0.5.
      const query = "gateway";
      const chunkId = await createChunk(fixture, "unrelated content entirely", unitVector(0), 0);

      const chunks = await retrieveRelevantChunks(
        database(),
        fixture.stackId,
        query,
        unitVector(0),
        10,
      );

      const found = chunks.find((chunk) => chunk.id === chunkId);
      // vector_sim ~= 1, text_sim == 0.5, recency ~= 1 -> sqrt(0.5) ~= 0.7071.
      expect(found?.similarity).toBeCloseTo(Math.sqrt(0.5), 3);
    });

    it("applies the same 0.5 fallback when trigram similarity is below 0.05", async () => {
      const fixture = await createFixture();
      // A long query with no trigram overlap at all: similarity() would be ~0.
      const query = "completely dissimilar phrasing here";
      const chunkId = await createChunk(fixture, "xxxxxxxx yyyyyyyy", unitVector(0), 0);

      const chunks = await retrieveRelevantChunks(
        database(),
        fixture.stackId,
        query,
        unitVector(0),
        10,
      );

      const found = chunks.find((chunk) => chunk.id === chunkId);
      expect(found?.similarity).toBeCloseTo(Math.sqrt(0.5), 3);
    });

    it("multiplies by the recency factor, so an older chunk scores lower", async () => {
      const fixture = await createFixture();
      const query = "recency comparison chunk";
      const fresh = await createChunk(fixture, query, unitVector(0), 0, 0);
      const old = await createChunk(fixture, query, unitVector(0), 1, 365);

      const chunks = await retrieveRelevantChunks(
        database(),
        fixture.stackId,
        query,
        unitVector(0),
        10,
      );

      const freshScore = chunks.find((chunk) => chunk.id === fresh)?.similarity ?? 0;
      const oldScore = chunks.find((chunk) => chunk.id === old)?.similarity ?? 0;

      expect(freshScore).toBeGreaterThan(oldScore);
      // One year of decay: 0.85 + 0.15 * e^-1, versus ~1.0 when brand new.
      const ratio = oldScore / freshScore;
      expect(ratio).toBeCloseTo(0.85 + 0.15 * Math.exp(-1), 2);
    });

    it("scopes the search to one Stack and skips chunks with no embedding", async () => {
      const mine = await createFixture();
      const other = await createFixture();
      const mineId = await createChunk(mine, "scoped retrieval chunk", unitVector(0), 0);
      await createChunk(other, "scoped retrieval chunk", unitVector(0), 0);

      // A NULL embedding is excluded by `where dc.embedding is not null`.
      await database().execute(sql`
        insert into document_chunks (
          id, document_id, stack_id, chunk_index, content, content_hash, token_count
        )
        values (
          ${randomUUID()}, ${mine.documentId}, ${mine.stackId}, 9,
          ${"no embedding here"}, ${randomUUID()}, ${3}
        )
      `);

      const chunks = await retrieveRelevantChunks(
        database(),
        mine.stackId,
        "scoped retrieval chunk",
        unitVector(0),
        10,
      );

      expect(chunks.map((chunk) => chunk.id)).toEqual([mineId]);
    });

    it("honours the limit and returns the highest scores first", async () => {
      const fixture = await createFixture();
      const query = "ordering check chunk";
      const a = await createChunk(fixture, query, unitVector(0), 0);
      const b = await createChunk(fixture, query, unitVector(0), 1, 365);
      const c = await createChunk(fixture, query, orthogonallyMixed(), 2);

      const all = await retrieveRelevantChunks(database(), fixture.stackId, query, unitVector(0), 10);
      expect(all).toHaveLength(3);

      const top = await retrieveRelevantChunks(database(), fixture.stackId, query, unitVector(0), 2);
      expect(top).toHaveLength(2);
      // Fresh, then stale, then the weakly-aligned one.
      expect([top[0]?.id, top[1]?.id]).toEqual([a, b]);
      expect(all.some((chunk) => chunk.id === c)).toBe(true);
      // Scores are non-increasing.
      for (let index = 1; index < all.length; index += 1) {
        const previous = all[index - 1]?.similarity ?? 0;
        const current = all[index]?.similarity ?? 0;
        expect(previous).toBeGreaterThanOrEqual(current);
      }
    });
  },
);

/**
 * The served surface a client actually reaches.
 *
 * The function-level case above pins `retrieveRelevantChunks`; this one pins the ENDPOINT that calls
 * it, with the real retrieval and only the provider stubbed. A forgotten document's chunk must stop
 * reaching the answer, and the endpoint says so in its own vocabulary: with no candidate chunk it
 * short-circuits to `entities: []`, `confidence: "LOW"` and its "No relevant chunks" reasoning.
 */
describe.skipIf(state.skipReason !== false)("POST /aks/v1/context serves no chunk of a forgotten document", () => {
  beforeEach(async () => {
    await deleteFixtureRows();
  });

  afterAll(async () => {
    await deleteFixtureRows();
  });

  it("answers the no-chunks short-circuit once the document is forgotten, and the chunk row survives", async () => {
    const app = createTestApp();
    const fixture = await createFixture();
    const query = "how does the gateway route embedding traffic";
    const chunkId = await createChunk(fixture, `${query} to the embedding model`, SEAM.vector, 0);

    // The precondition: the endpoint's answer carries the entity the model selected FROM this chunk,
    // so the short-circuit below is the retrieval's zero and not a pipeline that never ran.
    const before = await request(app).post("/aks/v1/context").send({ domain: fixture.domain, query }).expect(200);
    const servedBefore = before.body as { entities: { name: string }[]; reasoning: string };
    expect(servedBefore.entities.map((entity) => entity.name)).toContain("Gateway");
    expect(servedBefore.reasoning).not.toBe("No relevant chunks found in the Stack.");

    // The production forget path: the closure of the attribution plus the document's own mark.
    await database().transaction((tx) => forgetDocumentRow(tx, fixture.stackId, fixture.documentId));

    // SERVED: the endpoint has no candidate chunk, and says exactly that.
    const after = await request(app).post("/aks/v1/context").send({ domain: fixture.domain, query }).expect(200);
    expect(after.body).toMatchObject({
      entities: [],
      relationships: [],
      confidence: "LOW",
      reasoning: "No relevant chunks found in the Stack.",
    });

    // ... and the chunk is still STORED: the join hides it, and no cascade removed it.
    const stored = await database().execute<{ n: number }>(sql`
      select count(*)::int as n from document_chunks where id = ${chunkId}::uuid
    `);
    expect(stored[0]?.n).toBe(1);
  });
});
