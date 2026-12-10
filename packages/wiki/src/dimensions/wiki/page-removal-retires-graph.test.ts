/**
 * @file packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts
 * @description T4 of `odd/tasks/fenced-block-kg-entities.md` (S3): a block entity dies with its
 * source's PAGE, in the page-removal batch's own transaction.
 *
 * ## Why the batch is driven through `removeRetractedSourcePages` and the real seams
 *
 * The defect S3 names is a SILENCE: the page row goes (`deleteStoredPage`), the block index goes
 * (`retractSourceBlocks`), and the block ENTITY stays in `ontology_entities` — served by every graph
 * reader, because `ontology_entities` carries no document column and no cascade can reach it. A
 * unit test of a cleanup function cannot see that; only the batch that removes the page can, so
 * this file runs the production batch with the seams `resolvePageSeams` resolves, exactly as the
 * compiler does, and reads the result back with SQL over the contract's tables.
 *
 * ## What the retirement is, since T11 of the KG event-sourced graph
 *
 * The batch now CLOSES the block entity's validity (`retired_at`) instead of deleting the row, so
 * `observed` reads through the predicate every graph reader splices — `retired_at is null` — and a
 * closed entity is absent from the three surfaces exactly as a deleted one used to be. Two
 * consequences are pinned rather than assumed: the ROW survives, and so does its `entity_pages`
 * parent link, because a mark fires no `on delete cascade`. Nothing in this feature deletes
 * either row, and a reader of `entity_pages` must filter the entity's mark itself — stated here
 * because the old cascade used to do that job and now nothing does.
 *
 * ## Why the fixture writes the graph rows itself
 *
 * The creation path is T3's pin (`dimensions/kg/block-entities-wiring.test.ts`), and re-driving the
 * compile here would test that phase a second time instead of this one. What these cases need is
 * the row shape the retirement reads: one document per source, its support rows, and an
 * `entity_pages` parent link per entity. Nothing below asserts a return value; every assertion is a
 * SELECT.
 *
 * ## What each case discriminates
 *
 * C1 — the block entity is OUT OF THE READS after the batch commits, while the same Stack's shared
 *      entity and its parent link are not.
 * C2 — the retired entity's parent link survives WITH its row (a mark cascades nothing), and the
 *      survivor's own link is untouched, so the link's absence from the served surface is the
 *      entity's mark doing the work rather than a cascade.
 * C3 — the transaction: the retirement is made to run and then fail, so a retirement that opened
 *      its own transaction leaves the entity deleted while the page comes back with the rollback.
 *      The retry after it then lands both, so the survival above cannot be a batch that never
 *      reached the retirement.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";

import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { withStack } from "../../../../../test/fixtures/stack-harness.js";
import type { KgPostgresHarness } from "../../../../../test/fixtures/kg-postgres.js";
import { testDatabaseUrl } from "../../../../../test/fixtures/test-database.js";
import { removeRetractedSourcePages } from "../../compiler/orphan.js";
import { openSupportClause } from "../../../../llmwiki-kg/ts/src/core/source-forget.js";
import { CompileStateDraft } from "../../compiler/compile-state-draft.js";
import type { SourceRetractionCleanup } from "../../trust/page-apply.js";
import { writeState } from "../../utils/state.js";
import type { WikiState } from "../../utils/types.js";
import { resolvePageSeams } from "./page-source-seam.js";

/** The source that is retracted, and the page its concept owns. */
const SOURCE = "docs/retired-blocks.md";
const SLUG = "held-by-retired-source";

/** A source that STAYS live, and the entity both sources support. */
const OTHER = "docs/live-source.md";
const SHARED = "Shared-Concept";

/** The block the retired source states; its entity's name is T1's shape, restated. */
const BLOCK = "```ts\nconst retired = 1;\n```";

/** The page slug the surviving entity's parent link names. */
const SHARED_PAGE = "shared-page";

/** Stand-in digests, for the columns the retirement never reads. `source_hash` is unique per Stack. */
const DIGEST = "a".repeat(64);
const OTHER_DIGEST = "b".repeat(64);

/** `block#s<sha256hex(source_identity)>.<content_hash>.<occurrence>`, as S2 fixes it. */
function blockName(): string {
  const sourceDigest = createHash("sha256").update(SOURCE, "utf8").digest("hex");
  const contentDigest = createHash("sha256").update(BLOCK, "utf8").digest("hex");
  return `block#s${sourceDigest}.${contentDigest}.1`;
}

/** The entities one seeded Stack holds: the block's, and the one both sources support. */
interface Seeded {
  readonly stackId: string;
  readonly blockEntityId: string;
  readonly sharedEntityId: string;
}

/**
 * Write what a compile of the retired source leaves behind: its page, its document, its block
 * entity with its parent link, and one entity the live source also supports.
 *
 * @param harness - The Stack this case owns.
 * @returns The ids a case needs to name a row in an assertion.
 */
async function seed(harness: KgPostgresHarness): Promise<Seeded> {
  const { stackId } = harness;
  await harness.db.execute(sql`
    insert into wiki.pages (stack_id, page_directory, slug, title, source_identity)
    values (${stackId}, ${"concepts"}, ${SLUG}, ${"Held"}, ${SOURCE})
  `);
  const documents = await harness.db.execute<{ id: string; storage_path: string }>(sql`
    insert into stack_documents (stack_id, filename, storage_path, size_bytes, source_hash)
    values (${stackId}, ${"retired.md"}, ${SOURCE}, ${1}, ${DIGEST}),
           (${stackId}, ${"live.md"}, ${OTHER}, ${1}, ${OTHER_DIGEST})
    returning id, storage_path
  `);
  const entities = await harness.db.execute<{ id: string; name: string }>(sql`
    insert into ontology_entities (stack_id, name, type)
    values (${stackId}, ${blockName()}, ${"CODE"}), (${stackId}, ${SHARED}, ${"CONCEPT"})
    returning id, name
  `);
  const blockEntityId = rowId(entities, blockName(), "the block entity");
  const sharedEntityId = rowId(entities, SHARED, "the shared entity");
  await harness.db.execute(sql`
    insert into entity_source_documents (entity_id, document_id, stack_id)
    values (${blockEntityId}, ${rowId(documents, SOURCE, "the retired document")}, ${stackId}),
           (${sharedEntityId}, ${rowId(documents, SOURCE, "the retired document")}, ${stackId}),
           (${sharedEntityId}, ${rowId(documents, OTHER, "the live document")}, ${stackId})
  `);
  await harness.db.execute(sql`
    insert into entity_pages (entity_id, stack_id, entity_name, markdown, graph_version)
    values (${blockEntityId}, ${stackId}, ${SLUG}, ${BLOCK}, ${"v1"}),
           (${sharedEntityId}, ${stackId}, ${SHARED_PAGE}, ${"shared body"}, ${"v1"})
  `);
  return { stackId, blockEntityId, sharedEntityId };
}

/**
 * The id of the row whose key equals `key`, refusing an absent one instead of passing `undefined`.
 *
 * @param rows - Rows returned by a `returning id, <key>` statement.
 * @param key - The value the statement returned for that column.
 * @param what - What is missing, for the failure message.
 * @returns That row's id.
 */
function rowId<K extends string>(
  rows: readonly { id: string }[] & readonly Record<K, string>[],
  key: string,
  what: string,
): string {
  const row = rows.find((candidate) => Object.values(candidate).includes(key));
  if (row === undefined) throw new Error(`expected ${what}`);
  return row.id;
}

/**
 * The environment a Stack-mode seam resolution reads: this case's Stack, in this case's database.
 *
 * @param harness - The Stack this case owns.
 * @returns The environment.
 */
function envFor(harness: KgPostgresHarness): NodeJS.ProcessEnv {
  return { ...process.env, AKS_STACK_ID: harness.stackId, AKS_DATABASE_URL: testDatabaseUrl() };
}

/**
 * Run the production page-removal batch for {@link SOURCE}.
 *
 * @param root - Scratch project root holding the state file the draft reads.
 * @param harness - The Stack the batch runs in.
 * @param cleanup - The source cleanup to use; defaults to the seam's own.
 */
async function removeSourcePage(
  root: string,
  harness: KgPostgresHarness,
  cleanup?: SourceRetractionCleanup,
): Promise<void> {
  const seams = resolvePageSeams(harness.db, envFor(harness));
  const draft = await CompileStateDraft.load(root);
  await removeRetractedSourcePages(
    root, SOURCE, draft, seams.content, seams.sink, seams.remover,
    seams.transaction, seams.removalLedger, cleanup ?? seams.sourceCleanup,
  );
}

/**
 * Run the batch over a fresh scratch root, after asserting the Stack still holds what it seeded.
 *
 * One helper instead of a `try`/`finally` per case: the seeded state is what makes the assertions
 * after the batch mean anything, so every case that needs a root also needs this pair.
 *
 * @param harness - The Stack the batch runs in.
 * @param body - The batch, given the root.
 */
async function overSeededRoot(
  harness: KgPostgresHarness,
  body: (root: string) => Promise<void>,
): Promise<void> {
  await overScratchRoot(async (root) => {
    expect(await observed(harness)).toEqual(seededState());
    await body(root);
  });
}

/**
 * Run `body` over a scratch project root that already holds the compile state, and remove it.
 *
 * @param body - The work, given the root.
 */
async function overScratchRoot(body: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "page-removal-graph-"));
  const state: WikiState = {
    version: 2,
    indexHash: "",
    sources: {
      [SOURCE]: { hash: DIGEST, concepts: [SLUG], compiledAt: new Date(0).toISOString(), source: SOURCE },
    },
    frozenSlugs: [],
  };
  await writeState(root, state);
  try {
    await body(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** The rows every case reads: the page, the entities, and the parent links. */
interface Observed {
  readonly pages: readonly string[];
  readonly entities: readonly string[];
  readonly links: readonly string[];
}

/** Read all three tables at one instant, in code-unit order so collation cannot matter. */
async function observed(harness: KgPostgresHarness): Promise<Observed> {
  const { stackId } = harness;
  const pages = await harness.db.execute<{ slug: string }>(
    sql`select slug from wiki.pages where stack_id = ${stackId}`,
  );
  const entities = await harness.db.execute<{ name: string }>(
    sql`select name from ontology_entities
         where stack_id = ${stackId} and retired_at is null`,
  );
  const links = await harness.db.execute<{ link: string }>(sql`
    select entity.name || '->' || page.entity_name as link
    from entity_pages page
    join ontology_entities entity on entity.id = page.entity_id
    where page.stack_id = ${stackId} and entity.retired_at is null
  `);
  return {
    pages: pages.map((row) => row.slug).sort(),
    entities: entities.map((row) => row.name).sort(),
    links: links.map((row) => row.link).sort(),
  };
}

/** What {@link observed} answers on a freshly seeded Stack. */
function seededState(): Observed {
  return {
    pages: [SLUG],
    entities: [SHARED, blockName()].sort(),
    links: [`${SHARED}->${SHARED_PAGE}`, `${blockName()}->${SLUG}`].sort(),
  };
}

/** What {@link observed} answers once the retired source's page is gone and its entity is closed. */
function retiredState(): Observed {
  return { pages: [], entities: [SHARED], links: [`${SHARED}->${SHARED_PAGE}`] };
}

/**
 * The `storage_path` of every document still supporting `entityId`.
 *
 * `detached_at` is spliced from `openSupportClause` in `core/source-forget.ts` rather than spelled
 * here: it is the SAME clause the retirement predicate reads, so a change to "who supports what"
 * reaches this assertion or reds it, instead of leaving a test that agrees with production only by
 * coincidence. The import is the deep cross-package path the API host already uses for this module
 * (`api/src/host/api-source-retraction.ts` imports `…/core/source-forget.js`); `source-forget.ts` is
 * not on a public barrel, and adding it to one is not this task's surface.
 */
async function supportersOf(harness: KgPostgresHarness, entityId: string): Promise<string[]> {
  const rows = await harness.db.execute<{ storage_path: string }>(sql`
    select document.storage_path
    from entity_source_documents support
    join stack_documents document on document.id = support.document_id
    where support.entity_id = ${entityId} and support.stack_id = ${harness.stackId}
      and ${openSupportClause("support")}
    order by document.storage_path
  `);
  return rows.map((row) => row.storage_path);
}

/**
 * The production cleanup, made to run and THEN fail, and the batch driven with it.
 *
 * Running first is what makes the failure late: the entity marks are really written on the
 * transaction before it throws, so a retirement that opened a transaction of its own commits those
 * marks and the rollback restores only the page.
 *
 * @param root - Scratch project root holding the state file the draft reads.
 * @param harness - The Stack the batch runs in.
 */
async function removeAndFailLate(root: string, harness: KgPostgresHarness): Promise<void> {
  const cleanup = resolvePageSeams(harness.db, envFor(harness)).sourceCleanup;
  if (cleanup === undefined) throw new Error("no source cleanup resolved");
  const failLate: SourceRetractionCleanup = async (sourceIdentity) => {
    await cleanup(sourceIdentity);
    throw new Error("synthetic failure after the retirement");
  };
  await expect(removeSourcePage(root, harness, failLate)).rejects.toThrow(
    /synthetic failure after the retirement/,
  );
}

describe("a page removal retires the graph rows its source alone supported", () => {
  it("takes the block entity with the page, and leaves the entity a live source also supports", async () => {
    await withStack("page-removal-graph", async (harness) => {
      const seeded = await seed(harness);
      await overSeededRoot(harness, async (root) => await removeSourcePage(root, harness));
      // The page went, the block entity left the reads with it, and the shared entity is untouched.
      // The retired ROW is still there — `retired_at` is the mark, not a delete — and `observed`
      // reads what a reader is served.
      expect(await observed(harness)).toEqual(retiredState());
      expect(await supportersOf(harness, seeded.sharedEntityId)).toEqual([OTHER]);
    });
  });

  it("leaves the parent link with its retired entity, and the survivor's stays", async () => {
    await withStack("page-removal-graph-cascade", async (harness) => {
      const seeded = await seed(harness);
      await overScratchRoot(async (root) => {
        // The premise as a fact: two parent links exist before the batch, one per entity.
        expect((await observed(harness)).links).toHaveLength(2);
        await removeSourcePage(root, harness);
      });
      // Only the survivor's link is SERVED, because the retired entity is closed — and the retired
      // entity's link row is still there, which is the difference S20c makes: no statement here may
      // delete it, so a reader of `entity_pages` reaches it and must filter the entity's mark.
      expect((await observed(harness)).links).toEqual([`${SHARED}->${SHARED_PAGE}`]);
      const surviving = await harness.db.execute<{ n: number }>(
        sql`select count(*)::int as n from entity_pages where entity_id = ${seeded.blockEntityId}`,
      );
      expect(surviving[0]?.n).toBe(1);
    });
  });

  it("rolls the entity back with the page, and lands both on the retry", async () => {
    await withStack("page-removal-graph-rollback", async (harness) => {
      await seed(harness);
      await overSeededRoot(harness, async (root) => {
        await removeAndFailLate(root, harness);
        // One commit or neither: the page is back, and so is the entity and its parent link — the
        // marks are rolled back with them.
        expect(await observed(harness)).toEqual(seededState());
        await removeSourcePage(root, harness);
      });
      expect(await observed(harness)).toEqual(retiredState());
    });
  });
});
