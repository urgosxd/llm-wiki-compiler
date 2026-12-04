/**
 * @file packages/llmwiki-kg/ts/src/core/block-entities.test.ts
 * @description One entity per captured fenced block, its derived identity, its parent link, and the
 * overwrite that link does not escape (S1, S2, S5).
 *
 * ## What is read back, and why only that
 *
 * Every assertion goes through plain SQL over the tables the contract names, or through the
 * generator's own entry point (`getOrGeneratePage`) — never through an internal of the module under
 * test. The point of the feature is what the DATABASE then holds, so anything read from the writer's
 * own return value would be the writer grading itself.
 *
 * ## Why the model is replaced at one seam
 *
 * Only the generator's markdown call is stubbed (`complete`, with the module's other exports kept).
 * The ingest path writes no model call at all, so a stub anywhere else would be hiding work this
 * module is not supposed to do.
 */
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, expect, it, vi } from "vitest";

/** The one body the page generator's stub returns, so the overwrite is visible in `markdown` too. */
const STUB_MARKDOWN = "A GENERATED PAGE";

vi.mock("./llm_clients.js", async (importOriginal) => {
const actual = await importOriginal<typeof import("./llm_clients.js")>();
return { ...actual, complete: async (): Promise<string> => STUB_MARKDOWN };
});

import type { Database } from "../db.js";
import { createDatabase } from "../db.js";
import { FixtureStacks } from "../routes/fixture-tenant.js";
import { withClient } from "../testing/per-run-database.js";
import { suiteDatabase } from "../testing/suite-database.js";
import { createBlockEntities } from "./block-entities.js";
import type { FencedBlockDescriptor } from "./block-entities.js";
import { defaultOntology } from "./default_ontology.js";
import { registerDocumentRow } from "./document-consolidation.js";
import { deriveBlockEntityName } from "./identity/block-entity-name.js";
import { validateOntology } from "./ontology.js";
import type { Ontology } from "./ontology.js";
import { getOrGeneratePage } from "./page/cache.js";
import { gatherEntityContext } from "./page/context-read.js";
import { computeGraphVersion } from "./page/graph-version.js";

/** This process's own database, and the gate for every block below. */
const probe = await suiteDatabase("The block-entity write needs a Postgres database.");

/** The fixture Stacks this file creates, dropped before it ends. */
const stacks = new FixtureStacks();

/** The source every block is captured from, unless a case says otherwise. */
const SOURCE = "docs/blocks.md";

/** The page that holds a source's blocks, unless a case says the source produced none. */
const PAGE_SLUG = "holding-page";

/** One captured block, keyed the way `wiki.fenced_blocks` keys it. */
function blockOf(overrides: Partial<FencedBlockDescriptor> = {}): FencedBlockDescriptor {
return {
  sourceIdentity: SOURCE,
  contentHash: "a".repeat(64),
  occurrence: 1,
  kind: "code",
  text: "```ts\nconst one = 1;\n```",
  ...overrides,
};
}

/** Run one read inside its own transaction, which is how every reader here connects. */
async function read<T>(work: (tx: Database) => Promise<T>): Promise<T> {
return await withClient(probe.url, (client) => createDatabase(client).transaction(work));
}

/** One Stack to write into, so no two cases can read each other's rows. */
async function newStack(): Promise<string> {
const stackId = randomUUID();
await read((tx) =>
  tx.execute(sql`
    insert into stacks (id, name, domain)
    values (${stackId}, ${`be-${stackId.slice(0, 8)}`}, ${`be-${stackId.slice(0, 8)}`})
  `),
);
stacks.add(stackId);
return stackId;
}

/**
 * Run the write the `kg` dimension's compile runs: the document row, then the block entities, on ONE
 * transaction — the same handle `writeGraphRows` hands over.
 *
 * @param stackId - Stack to write into.
 * @param blocks - The source's live blocks.
 * @param pageSlug - The page that holds them, or `null` when the source produced none.
 * @param source - Source identity the document is registered under.
 * @param ontology - The declaration the extraction was enforced against.
 * @returns The document id the entities were attributed to.
 */
async function ingestBlocks(
stackId: string,
blocks: readonly FencedBlockDescriptor[],
pageSlug: string | null,
source = SOURCE,
ontology: Ontology = defaultOntology(),
): Promise<string> {
return await read(async (tx) => {
  const documentId = await registerDocumentRow(tx, {
    stackId,
    source,
    body: `the body of ${source}`,
    title: `${source}.md`,
  });
  await createBlockEntities(tx, { stackId, documentId, pageSlug, ontology, blocks });
  return documentId;
});
}

/** One stored entity row, by the columns the contract names. */
type EntityRow = {
id: string;
name: string;
type: string;
identity_key: string;
verdict: string;
reason: string | null;
offending: string | null;
properties: unknown;
};

/** One stored parent link. */
type PageRow = {
entity_id: string;
entity_name: string;
markdown: string;
graph_version: string;
};

/** Every entity row of `stackId`, in name order. */
async function entityRows(stackId: string): Promise<EntityRow[]> {
return await read((tx) =>
  tx.execute<EntityRow>(sql`
    select id, name, type, identity_key, properties,
           ontology_verdict as verdict,
           ontology_rejection_reason as reason,
           ontology_offending_type as offending
    from ontology_entities
    where stack_id = ${stackId}
    order by name
  `),
);
}

/** The one entity row of `stackId`, which every single-block case writes. */
async function onlyEntity(stackId: string): Promise<EntityRow> {
const [row] = await entityRows(stackId);
if (row === undefined) throw new Error("expected one stored entity row");
return row;
}

/** Every parent link of `stackId`, in entity-name order. */
async function pageRows(stackId: string): Promise<PageRow[]> {
return await read((tx) =>
  tx.execute<PageRow>(sql`
    select entity_id, entity_name, markdown, graph_version
    from entity_pages
    where stack_id = ${stackId}
    order by entity_name, markdown
  `),
);
}

/** The page context of one entity, which the generator and the hasher both read. */
async function contextOf(entityId: string) {
const context = await read((tx) => gatherEntityContext(tx, entityId));
if (context === null) throw new Error("expected one live entity row");
return context;
}

/** Every `entity_source_documents` row of `stackId`. */
async function contributionRows(
stackId: string,
): Promise<{ entity_id: string; document_id: string }[]> {
return await read((tx) =>
  tx.execute<{ entity_id: string; document_id: string }>(sql`
    select entity_id, document_id
    from entity_source_documents
    where stack_id = ${stackId}
    order by entity_id
  `),
);
}

/** The database gate every case below shares. */
const skip = probe.skipReason !== false;

afterAll(async () => {
if (skip) return;
await withClient(probe.url, (client) => stacks.deleteAll(createDatabase(client)));
});

it.skipIf(skip)("becomes one entity per block, of the fence's folded kind, and `properties` stays empty", async () => {
  const stackId = await newStack();
  const code = blockOf();
  const diagram = blockOf({
    contentHash: "b".repeat(64),
    kind: "diagram",
    text: "```mermaid\ngraph TD;\n```",
  });

  await ingestBlocks(stackId, [code, diagram], PAGE_SLUG);

  // Both fences land, each with its OWN folded kind rather than the raw `code`/`diagram`; the
  // trigger's `lower(btrim(name))` is byte-identical to the name because the caller supplied no
  // key; and `properties` is still the column default, because no writer here writes it (S4).
  expect(await entityRows(stackId)).toMatchObject([
    { name: deriveBlockEntityName(code), type: "CODE", identity_key: deriveBlockEntityName(code) },
    { name: deriveBlockEntityName(diagram), type: "DIAGRAM", identity_key: deriveBlockEntityName(diagram) },
  ]);
  expect((await entityRows(stackId)).map((row) => [row.verdict, row.reason, row.offending, row.properties]))
    .toEqual([
      ["accepted", null, null, {}],
      ["accepted", null, null, {}],
    ]);
});

it.skipIf(skip)("is supported by exactly the one document it was captured from", async () => {
  const stackId = await newStack();

  const documentId = await ingestBlocks(stackId, [blockOf()], PAGE_SLUG);

  const entity = await onlyEntity(stackId);
  // The contribution row IS the single-source support S3's retirement predicate reads, so a
  // writer that inserted entities directly would have made this the case that fails.
  expect(await contributionRows(stackId)).toEqual([
    { entity_id: entity.id, document_id: documentId },
  ]);
});

it.skipIf(skip)("is linked to the page that holds it, by name, with the block's own bytes", async () => {
  const stackId = await newStack();
  const code = blockOf();

  await ingestBlocks(stackId, [code], PAGE_SLUG);

  const entity = await onlyEntity(stackId);
  const context = await contextOf(entity.id);
  expect(await pageRows(stackId)).toEqual([
    {
      entity_id: entity.id,
      entity_name: PAGE_SLUG,
      markdown: code.text,
      // The entity's OWN hash per `page/graph-version.ts`, not a literal and not the hash the
      // generator computes over the entity together with its support rows.
      graph_version: computeGraphVersion(context.entity, [], []),
    },
  ]);
});

it.skipIf(skip)("gets no parent link at all when its source produced no page", async () => {
  const stackId = await newStack();

  await ingestBlocks(stackId, [blockOf()], null);

  // S5's link needs a page to name. The entity is still created (S1); inventing a slug for it
  // would link the block to a page no reader can open.
  expect(await entityRows(stackId)).toHaveLength(1);
  expect(await pageRows(stackId)).toEqual([]);
});

it.skipIf(skip)("stores a REFUSED row when the declaration does not admit the folded type", async () => {
  const stackId = await newStack();
  // A Stack that declared a vocabulary without CODE. The class must be EARNED here: a writer that
  // supplied no verdict would be stored `accepted` by `insertEntity`'s own default.
  const declared = validateOntology({
    entityTypes: ["COMPANY", "PERSON"],
    relationshipTypes: ["RELATES_TO"],
    relationships: [{ type: "RELATES_TO", domains: ["COMPANY"], ranges: ["PERSON"] }],
  });

  await ingestBlocks(stackId, [blockOf()], PAGE_SLUG, SOURCE, declared);

  expect(await entityRows(stackId)).toMatchObject([
    {
      type: "CODE",
      verdict: "rejected",
      reason: "UNKNOWN_ENTITY_TYPE",
      offending: "CODE",
    },
  ]);
});

it.skipIf(skip)("keeps two blocks apart and re-ingests one block as one entity", async () => {
  const stackId = await newStack();
  // Three blocks: the same bytes twice (occurrence decides), and once with other bytes.
  const blocks = [blockOf(), blockOf({ occurrence: 2 }), blockOf({ contentHash: "c".repeat(64) })];
  const keysOf = async (): Promise<string[]> => (await entityRows(stackId)).map((row) => row.name);
  const expected = blocks.map(deriveBlockEntityName).sort();

  await ingestBlocks(stackId, blocks, PAGE_SLUG);
  expect(await keysOf()).toEqual(expected);

  // The identity claim paying rent: the same three blocks again are the SAME three rows.
  await ingestBlocks(stackId, blocks, PAGE_SLUG);
  expect(await keysOf()).toEqual(expected);
});

it.skipIf(skip)("is replaced by the on-demand generator: the link is a name, not a reference", async () => {
  const stackId = await newStack();
  await ingestBlocks(stackId, [blockOf()], PAGE_SLUG);
  const entity = await onlyEntity(stackId);
  const context = await contextOf(entity.id);
  const generatorVersion = computeGraphVersion(
    context.entity,
    [],
    context.documents.map((document) => document.id),
  );

  // The generator's cache key covers the entity's edges and contributing documents
  // (`page/cache.ts:69-77`); the placeholder stamped the entity's own state only, so the two
  // disagree by construction and the row is regenerated rather than served as fresh.
  expect(await pageRows(stackId)).toMatchObject([{ entity_name: PAGE_SLUG }]);
  expect((await pageRows(stackId))[0]?.graph_version).not.toBe(generatorVersion);

  await read((tx) => getOrGeneratePage(tx, entity.id));

  // The page routes own the row afterwards, `entity_name` included: the link is a string, and
  // nothing in the KG schema makes it survive the generator.
  expect(await pageRows(stackId)).toMatchObject([
    { entity_name: entity.name, markdown: STUB_MARKDOWN },
  ]);
});
