/**
 * @file packages/wiki/src/dimensions/kg/block-entities-wiring.test.ts
 * @description T3 on the COMPILE PATH: the adapter reads a source's captured blocks and the page that
 * holds them, and one entity per fence lands (S1, S2, S5).
 *
 * ## Why this file exists beside `block-entities.test.ts`
 *
 * That suite proves the KG module. It hands the module its descriptors directly, so it cannot fail
 * when nobody calls the module — which is exactly the defect this file is here to catch: the phase 3
 * writer reached through the dimension's own `compile`, over rows phase 1 already captured, read back
 * with plain SQL over the tables the contract names.
 *
 * ## Why no statement here is read back off the write's return value
 *
 * The compile hands back a summary and a change set. Both are the writer grading itself, so every
 * assertion below is a SELECT over `ontology_entities`, `entity_pages` and `entity_source_documents` —
 * the same three tables S1, S2 and S5 name.
 *
 * ## Why nothing here imports `@repo/kg`
 *
 * `scripts/lint-ratchet.ts` forbids a wiki file from reaching the barrel, and the ratchet allows no NEW
 * file to hold one. The identity this suite expects is therefore DERIVED from the contract's own words
 * (`block#s<sha256hex(source_identity)>.<content_hash>.<occurrence>`) rather than imported from T1's
 * function, which makes the assertion independent of the implementation instead of a tautology over it.
 * The declaration the handle carries is likewise a plain object literal, because building one through
 * the barrel would be the same import.
 */
import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { withStack } from "../../../../../test/fixtures/stack-harness.js";
import type { KgPostgresHarness } from "../../../../../test/fixtures/kg-postgres.js";
import type { PreparedWrite } from "../types.js";
import { createKgDimension } from "./index.js";

/** The source the fences are captured from and the page that holds them. */
const SOURCE = "docs/blocks.md";
const PAGE_SLUG = "holding-page";

/** The two fences one document states, and the kind phase 1 classified each as. */
const CODE_FENCE = "```ts\nconst one = 1;\n```";
const DIAGRAM_FENCE = "```mermaid\ngraph TD;\n```";

/** One captured fence: its bytes and the kind `wiki.fenced_blocks.kind` holds for it. */
interface Fence {
  readonly text: string;
  readonly kind: string;
}

/** `wiki.fenced_blocks.content_hash`: SHA-256 (hex) of the block's bytes. */
function contentHashOf(block: string): string {
  return createHash("sha256").update(block, "utf8").digest("hex");
}

/**
 * T1's name, restated from the contract: the source digest, the block's own hash, its occurrence.
 *
 * @param block - The fence's bytes.
 * @param occurrence - 1-based position among identical blocks within the source.
 * @returns The name a block entity must store, which is also its identity key.
 */
function blockNameOf(block: string, occurrence = 1): string {
  const sourceDigest = createHash("sha256").update(SOURCE, "utf8").digest("hex");
  return `block#s${sourceDigest}.${contentHashOf(block)}.${occurrence}`;
}

/**
 * Write what phase 1 and the wiki compile already left behind: the source row, the page that holds
 * it, and the captured blocks.
 *
 * Standing these in with SQL is deliberate, not convenience: capture is phase 1's path
 * (`odd/tasks/block-capture.md`), and re-driving it here would test that phase a second time instead
 * of this one. What the case needs from it is only the row shape this path reads.
 *
 * @param harness - The provisioned Stack.
 * @param fences - The blocks the source states.
 */
async function seedCapturedSource(
  harness: KgPostgresHarness,
  fences: readonly Fence[],
): Promise<void> {
  const body = fences.map((fence) => fence.text).join("\n\n");
  await harness.db.execute(sql`
    insert into wiki.source_documents
      (stack_id, source_identity, title, filename, content, content_hash, size_bytes)
    values (${harness.stackId}, ${SOURCE}, ${"Blocks"}, ${"blocks.md"},
            ${body}, ${contentHashOf(body)}, ${Buffer.byteLength(body, "utf8")})
  `);
  await harness.db.execute(sql`
    insert into wiki.pages (stack_id, page_directory, slug, title, source_identity)
    values (${harness.stackId}, ${"concepts"}, ${PAGE_SLUG}, ${"Blocks"}, ${SOURCE})
  `);
  for (const [position, fence] of fences.entries()) {
    await harness.db.execute(sql`
      insert into wiki.fenced_blocks
        (stack_id, source_identity, content_hash, occurrence, position, block, kind)
      values (${harness.stackId}, ${SOURCE}, ${contentHashOf(fence.text)}, ${1},
              ${position}, ${fence.text}, ${fence.kind})
    `);
  }
}

/** One chunk, shaped as `chunkAndEmbed` returns one. This path never writes it. */
const CHUNK = {
  documentId: "label",
  stackId: "ignored-by-compile",
  chunkIndex: 0,
  content: "the body of the source",
  contentHash: "a".repeat(64),
  tokenCount: 5,
  embedding: [0.1],
  chunkerStrategy: "sentence",
};

/**
 * The declaration the prepared handle carries: the two kinds phase 3 writes, and no hierarchy.
 *
 * A literal rather than the barrel's builder for the import reason above. It is what the compile's
 * admission asks about, so a fence written as raw `code` would be refused by it — which is how the
 * fold is observable from this side.
 */
const DECLARED = {
  entityTypes: ["CODE", "DIAGRAM"],
  parentsOf: new Map<string, readonly string[]>(),
};

/**
 * Run the graph dimension's COMPILE phase over one prepared document, against a real database.
 *
 * `compile` is the public entry point the ingest's compile half calls, and it is the phase that owns
 * `writeGraphRows` — the seam this suite is about. Nothing of the extraction is faked except the
 * entities it would have found, which are empty on purpose: a block entity comes from a CAPTURED
 * block, never from a model's answer.
 *
 * @param harness - The provisioned Stack.
 */
async function compileOnce(harness: KgPostgresHarness): Promise<void> {
  const dimension = createKgDimension({
    stackId: harness.stackId,
    stackName: "block-wiring",
    databaseUrl: harness.url,
  });
  const prepared: PreparedWrite = {
    unchanged: false,
    handle: {
      documentId: "label",
      registration: { source: SOURCE, body: "the body of the source", title: "blocks.md" },
      chunks: [CHUNK],
      entities: [],
      relationships: [],
      rejected: [],
      failedChunks: 0,
      mangledChunks: 0,
      schemaViolations: 0,
      reusedChunks: 0,
      extractedChunks: 0,
      extractedHashes: [],
      ontology: DECLARED,
    },
  };
  await dimension.compile?.(prepared, { stage: () => undefined, now: () => new Date().toISOString() });
}

/** One stored block entity, by the columns the contract names. */
type EntityRow = {
  name: string;
  type: string;
  identity_key: string;
  verdict: string;
  properties: unknown;
};

/** Every entity row of the harness's Stack, in type order. */
async function entityRows(harness: KgPostgresHarness): Promise<EntityRow[]> {
  return await harness.db.execute<EntityRow>(sql`
    select name, type, identity_key, properties, ontology_verdict as verdict
    from ontology_entities
    where stack_id = ${harness.stackId}
    order by type
  `);
}

/** Every parent link of the harness's Stack, in the entity's type order. */
async function pageRows(
  harness: KgPostgresHarness,
): Promise<{ entity_name: string; markdown: string }[]> {
  return await harness.db.execute(sql`
    select p.entity_name, p.markdown
    from entity_pages p
    join ontology_entities e on e.id = p.entity_id
    where p.stack_id = ${harness.stackId}
    order by e.type
  `);
}

/** Every support row of the harness's Stack, with the document it names. */
async function contributionRows(
  harness: KgPostgresHarness,
): Promise<{ entity: string; storage_path: string }[]> {
  return await harness.db.execute(sql`
    select e.name as entity, d.storage_path
    from entity_source_documents c
    join ontology_entities e on e.id = c.entity_id
    join stack_documents d on d.id = c.document_id
    where c.stack_id = ${harness.stackId}
    order by e.name
  `);
}

describe("a compile over a source with captured fences", () => {
  it("creates one entity per fence, of the fence's folded kind, accepted and with a derived identity", async () => {
    await withStack("block-wiring", async (harness) => {
      await seedCapturedSource(harness, [
        { text: CODE_FENCE, kind: "code" }, { text: DIAGRAM_FENCE, kind: "diagram" },
      ]);

      await compileOnce(harness);

      // Both fences land, each with its OWN kind folded to the declaration's spelling; the class is
      // the one the ontology gave, and the identity key is the trigger's `lower(btrim(name))` — which
      // is byte-identical to the name because the writer supplied no key.
      expect(await entityRows(harness)).toMatchObject([
        { name: blockNameOf(CODE_FENCE), type: "CODE", identity_key: blockNameOf(CODE_FENCE) },
        {
          name: blockNameOf(DIAGRAM_FENCE),
          type: "DIAGRAM",
          identity_key: blockNameOf(DIAGRAM_FENCE),
        },
      ]);
      expect((await entityRows(harness)).map((row) => [row.verdict, row.properties])).toEqual([
        ["accepted", {}],
        ["accepted", {}],
      ]);
    });
  });

  it("links each block entity to the holding page, with that block's bytes, on the holding document", async () => {
    await withStack("block-wiring", async (harness) => {
      await seedCapturedSource(harness, [
        { text: CODE_FENCE, kind: "code" }, { text: DIAGRAM_FENCE, kind: "diagram" },
      ]);

      await compileOnce(harness);

      // The parent link is a NAME (`entity_name`), and the body is the block verbatim: no page
      // generator ran, and none of this is a foreign key to `wiki.pages`.
      expect(await pageRows(harness)).toEqual([
        { entity_name: PAGE_SLUG, markdown: CODE_FENCE },
        { entity_name: PAGE_SLUG, markdown: DIAGRAM_FENCE },
      ]);
      // Exactly one support row per block entity, and it names the document this compile registered
      // for the source — which is what makes the block single-source-supported for S3's retirement.
      expect(await contributionRows(harness)).toEqual([
        { entity: blockNameOf(CODE_FENCE), storage_path: SOURCE },
        { entity: blockNameOf(DIAGRAM_FENCE), storage_path: SOURCE },
      ]);
    });
  });
});
