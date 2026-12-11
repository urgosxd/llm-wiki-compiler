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
 * ## The retirement, and WHICH contract this file asserts — a contract CHANGE with its consumer
 *
 * THIS FILE IS THE CONSUMER of a changed contract, and the change is named here so a reader can
 * walk backwards from any assertion below to the commit that moved it: `9c8ed978`,
 * `2026-12-10 22:51:15`, *"feat(kg): make the projector the writer of the graph tables"*.
 *
 * BEFORE `9c8ed978` the removal batch was itself the writer of the mark: `core/source-forget.ts`
 * ran `update ontology_entities set retired_at = now()` and this file asserted that write. AFTER
 * it, the removal path no longer writes a graph row at all — it DECIDES (reads which identities the
 * source alone supported) and EMITS (`NodeRetired` / `EdgeRetired` on the batch's own
 * transaction) — and `retired_at` is materialised by `projectStack` from the fold, carrying the
 * retirement EVENT's own instant (`core/kg-events/clock-projection.ts`, `retiredInstantOf`).
 *
 * THE CONTRACT IS STATED POSITIVELY, BOTH HALVES, AND EVERY CASE BELOW PROVES BOTH: the removal
 * path EMITS one `NodeRetired` naming the block entity's identity key, and the projection
 * MATERIALISES the mark — the row survives, `retired_at` is not NULL, and it EQUALS the instant the
 * event states. The negative form is refused on purpose: an assertion that the batch no longer
 * writes the mark would also pass for a projection that silently stopped marking anything, and a
 * mark nobody materialises is an entity every graph reader still serves, because the reads are
 * spliced with `retired_at is null`.
 *
 * Consequence the materialisation keeps: `observed` reads through that same predicate, and a
 * closed entity is absent from the three surfaces exactly as a deleted one used to be. Two more
 * consequences are pinned rather than assumed: the ROW survives, and so does its `entity_pages`
 * parent link, because a mark fires no `on delete cascade`. Nothing in this feature deletes either
 * row, and a reader of `entity_pages` must filter the entity's mark itself — stated here because
 * the old cascade used to do that job and now nothing does.
 *
 * ## Why the fixture writes the graph rows itself, and then DECLARES them once
 *
 * The creation path is T3's pin (`dimensions/kg/block-entities-wiring.test.ts`), and re-driving the
 * compile here would test that phase a second time instead of this one. What these cases need is
 * the row shape the retirement reads: one document per source, its support rows, and an
 * `entity_pages` parent link per entity. Nothing below asserts a return value; every assertion is a
 * SELECT.
 *
 * AND ONE GENESIS, because both halves of the contract need the estate to be LOG-COVERED.
 * `retired_at` is materialised from the FOLD, and a fold can only close a record it holds; a row
 * inserted straight into `ontology_entities` is a fact no declaration states, so `retireNode`
 * (`core/kg-events/folds.ts`) finds no record for the identity the removal path names and states
 * nothing — the emission would be real and the materialisation impossible, which is the silent
 * half-contract this file must not be able to pass. `backfillGenesis`
 * (`core/kg-events/genesis.ts`, S27) is the producer for exactly that estate: one declaration per
 * existing row, attribution included, dated at one instant. It writes NO table, so the inserts
 * below are unchanged and the one-writer rule (S13) is untouched.
 *
 * ## What each case discriminates
 *
 * C1 — the removal path emits ONE `NodeRetired` for the block entity, the projection materialises
 *      its mark at the event's own instant, and the same Stack's shared entity and its parent link
 *      are untouched.
 * C2 — the retired entity's parent link survives WITH its row (a mark cascades nothing), and the
 *      survivor's own link is untouched, so the link's absence from the served surface is the
 *      entity's mark doing the work rather than a cascade — measured together with the emission and
 *      the mark that produce it.
 * C3 — the transaction, both halves: the retirement is made to run and then fail, so an emission
 *      that committed on its own transaction would leave a `NodeRetired` behind and a mark written
 *      outside it would survive the rollback. Both are asserted ABSENT after the rollback and both
 *      PRESENT after the retry, which makes "one commit or neither" a statement about the log and
 *      the projection together rather than about the page row alone.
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
import { backfillGenesis } from "../../../../llmwiki-kg/ts/src/core/kg-events/genesis.js";
import type { Database } from "../../../../llmwiki-kg/ts/src/db.js";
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
  /** The identity the log closes, read from the row so the assertion names the same string. */
  readonly blockIdentityKey: string;
  readonly sharedEntityId: string;
}

/**
 * The instant the seeded estate is declared as of.
 *
 * ONE fixed value rather than `new Date()`: a genesis is a survey, and a survey with a moving clock
 * would date the same estate differently on every run. It is the declaration's instant, never the
 * retirement's — `retired_at` is asserted against the `NodeRetired` event below, not against this.
 */
const GENESIS_T0 = new Date("2026-01-01T00:00:00.000Z");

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
  const entities = await harness.db.execute<{ id: string; name: string; identity_key: string }>(sql`
    insert into ontology_entities (stack_id, name, type)
    values (${stackId}, ${blockName()}, ${"CODE"}), (${stackId}, ${SHARED}, ${"CONCEPT"})
    returning id, name, identity_key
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
  await declareSeededEstate(harness);
  return {
    stackId,
    blockEntityId,
    blockIdentityKey: identityKeyOf(entities, blockEntityId),
    sharedEntityId,
  };
}

/**
 * State the rows {@link seed} inserted as a GENESIS, so the fold covers the estate.
 *
 * See the header: the projection materialises `retired_at` from the fold, so a retirement stated
 * against an identity no declaration names is an emission the projection cannot act on. The rows
 * themselves are untouched — `backfillGenesis` writes events and no table — which is why the raw
 * inserts above did not have to change.
 *
 * @param harness - The Stack this case owns.
 */
async function declareSeededEstate(harness: KgPostgresHarness): Promise<void> {
  // One transaction, because `set_config(..., true)` is transaction-local: the binding the append
  // reads dies with the transaction it was set in.
  await harness.db.transaction(async (tx: Database) => {
    await backfillGenesis(tx, harness.stackId, GENESIS_T0);
  });
}

/**
 * The `identity_key` of the row whose id is `id`, refusing an absent one instead of passing
 * `undefined`.
 *
 * @param rows - Rows returned by a `returning id, identity_key` statement.
 * @param id - The row id the case holds.
 * @returns That row's identity key, as the trigger and the command layer derived it.
 */
function identityKeyOf(rows: readonly { id: string; identity_key: string }[], id: string): string {
  const row = rows.find((candidate) => candidate.id === id);
  if (row === undefined || row.identity_key === "") {
    throw new Error(`expected the identity key of ${id}`);
  }
  return row.identity_key;
}

/** One retirement the log states: the identity it closes, and the instant it became true. */
interface StatedRetirement {
  readonly identityKey: string;
  readonly occurredAt: string;
}

/**
 * Every `NodeRetired` this Stack's log states, in `seq` order.
 *
 * The LOG is read rather than a counter, because the first half of the contract is an emission and
 * nothing else can show it: `retired_at` alone cannot distinguish an event the projection acted on
 * from a statement the command wrote. The instant is rendered exactly as the event store renders
 * `occurred_at`, so it can be compared character for character with the mark it dates.
 *
 * @param harness - The Stack this case owns.
 * @returns One entry per stated retirement; empty while nothing has been retired.
 */
async function statedRetirements(harness: KgPostgresHarness): Promise<StatedRetirement[]> {
  const rows = await harness.db.execute<{ identityKey: string; occurredAt: string }>(sql`
    select payload ->> 'identityKey' as "identityKey",
           to_char(occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "occurredAt"
    from graph_events
    where stack_id = ${harness.stackId} and event_type = 'NodeRetired'
    order by seq
  `);
  return rows.map((row) => ({ identityKey: row.identityKey, occurredAt: row.occurredAt }));
}

/** The validity mark of one entity row, as the projection wrote it. */
interface RetiredMark {
  /** How many rows carry this id: `0` would mean the retirement erased the row instead of marking it. */
  readonly rows: number;
  /** `retired_at` in the store's own instant format, or `null` while the record is open. */
  readonly retiredAt: string | null;
}

/**
 * Read one entity's mark back from the table the projection writes.
 *
 * @param harness - The Stack this case owns.
 * @param entityId - The row the case holds.
 * @returns The mark and the row count.
 */
async function retiredMark(harness: KgPostgresHarness, entityId: string): Promise<RetiredMark> {
  const rows = await harness.db.execute<{ retired: string | null }>(sql`
    select to_char(retired_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as retired
    from ontology_entities
    where id = ${entityId} and stack_id = ${harness.stackId}
  `);
  return { rows: rows.length, retiredAt: rows[0]?.retired ?? null };
}

/**
 * Assert BOTH halves of the contract for the block entity, as one statement of it.
 *
 * ONE helper rather than the same two assertions in three cases: the contract IS the pair — the
 * removal path emits, and the projection materialises what it emitted — so a copy per case would
 * let one copy drift and leave the contract stated three times in three accents. Both halves stay
 * POSITIVE here: the log must state exactly one retirement naming the identity the ROW carries
 * (read back from the row, not spelled), and the mark must be NOT NULL, must still have its row,
 * and must EQUAL the instant that event states — the value a command stamping `now()` cannot
 * write, and the value a projection that stopped marking cannot produce at all.
 *
 * @param harness - The Stack this case owns.
 * @param seeded - What {@link seed} returned, for the two identities it holds.
 */
async function expectMaterialised(harness: KgPostgresHarness, seeded: Seeded): Promise<void> {
  const stated = await statedRetirements(harness);
  expect(stated.map((retirement) => retirement.identityKey)).toEqual([seeded.blockIdentityKey]);
  const retirement = stated[0];
  if (retirement === undefined) throw new Error("the log states no retirement to assert against");
  expect(await retiredMark(harness, seeded.blockEntityId)).toEqual({
    rows: 1,
    retiredAt: retirement.occurredAt,
  });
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
 * Running first is what makes the failure late: the retirement is really EMITTED and the projection
 * really MATERIALISES its mark on the transaction before it throws, so an emission or a projection
 * that opened a transaction of its own commits those facts and the rollback restores only the page.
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
  it("emits the retirement, and the projection materialises it on the block entity alone", async () => {
    await withStack("page-removal-graph", async (harness) => {
      const seeded = await seed(harness);
      // The premise of the assertion below, stated rather than assumed: the log states no
      // retirement yet, so the mark it materialises has to be NULL while the record is open.
      expect(await statedRetirements(harness)).toEqual([]);
      await overSeededRoot(harness, async (root) => {
        await removeSourcePage(root, harness);
        await expectMaterialised(harness, seeded);
      });
      // Below the mark, the same contract this file always held: the page went, the block entity
      // left the reads with it, the ROW survived, and the shared entity is untouched.
      expect(await observed(harness)).toEqual(retiredState());
      expect(await retiredMark(harness, seeded.sharedEntityId)).toEqual({ rows: 1, retiredAt: null });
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
      // The row and its link survive because the retirement is a MARK, and the mark is only real
      // if the two halves above produced it: one stated event, and a row carrying its instant.
      await expectMaterialised(harness, seeded);
    });
  });

  it("rolls the retirement and the mark back with the page, and lands both on the retry", async () => {
    await withStack("page-removal-graph-rollback", async (harness) => {
      const seeded = await seed(harness);
      await overSeededRoot(harness, async (root) => {
        await removeAndFailLate(root, harness);
        // One commit or neither, and BOTH halves are read: the page is back, the entity and its
        // parent link are back, the LOG states no retirement — an emission that committed on its
        // own transaction would still be there — and the mark its projection writes is NULL again.
        expect(await observed(harness)).toEqual(seededState());
        expect(await statedRetirements(harness)).toEqual([]);
        expect(await retiredMark(harness, seeded.blockEntityId)).toEqual({ rows: 1, retiredAt: null });
        await removeSourcePage(root, harness);
      });
      // The retry lands the event and the mark it materialises, so the survival above cannot be a
      // batch that never reached the retirement.
      await expectMaterialised(harness, seeded);
      expect(await observed(harness)).toEqual(retiredState());
    });
  });
});
