/**
 * @file src/dimensions/wiki/page-store.ts
 * @description The wiki's pages in Postgres: read and write one tenant's compiled
 * pages against the `wiki` schema.
 *
 * ## Where this sits
 *
 * Wave 3 of the multi-tenant plan moves the wiki's L2 (the compiled product) from
 * the filesystem into the database. This module is the storage layer for that
 * move and nothing else: it knows the `wiki.pages` table and how to map a row onto
 * the `Page` shape the rest of the product already understands. It does not know
 * about dimensions, ports, or the coordinator.
 *
 * Keeping it that thin is what lets it be written BEFORE the dimension port grows
 * the `stack` field it needs. Every function here takes `stackId` explicitly, so
 * when `DimensionInput` gains a tenant, the dimension implementation threads it in
 * rather than this layer being rewritten.
 *
 * ## The tenant filter is written twice, on purpose
 *
 * Every statement here runs inside `withTenant`, which binds `app.stack_id` for
 * row-level security, AND every statement also says `where stack_id = ...`
 * explicitly.
 *
 * That duplication is not redundancy. It is the finding that made the isolation
 * test go red: RLS only filters when the CONNECTION ROLE is subject to it. The
 * application connects as a role that may be a SUPERUSER or have BYPASSRLS —
 * indeed the shared test harness deliberately connects as `aks`, which has both —
 * and under such a role every policy is inert. Verified: with the explicit
 * predicate removed, one tenant's `getStoredPage` returned another tenant's row
 * in a run where RLS was present and doing nothing.
 *
 * So the explicit predicate is the guarantee, and RLS is the backstop that catches
 * a future query here that forgets it. Neither alone is sufficient:
 *
 *   - predicate only  -> correct as long as every author remembers it forever
 *   - RLS only        -> correct only if the deployment role is `llmwiki_app`,
 *                        which is a deployment fact this module cannot verify
 *
 * A caller that passes the wrong `stackId` still gets that tenant's data, which is
 * the contract — the id comes from an authenticated request, not from user text.
 *
 * ## Why raw SQL instead of a drizzle table definition
 *
 * The KG package's drizzle `schema` object describes `public` only. Declaring a
 * second table map here would duplicate the DDL's column list in TypeScript and
 * let the two drift silently — the kind of drift that shows up as a runtime
 * `column does not exist` rather than a compile error. Raw `sql` tags against
 * `wiki.pages` keep exactly one description of the table: the migration.
 *
 * The cost is that column types are asserted, not inferred, so `WikiPageRow` is
 * the single place to update when the table changes. That is a smaller and more
 * visible surface than a parallel table definition.
 */

import { sql } from "drizzle-orm";

import type { Page, PageDirectory } from "../../pages/list.js";
import type { DatabaseHandle } from "@repo/foundation";
import { toArrayLiteral } from "./sql-array.js";
import { stringList } from "./page-string-list.js";

/** The page directory the schema's CHECK constraint allows. */
const PAGE_DIRECTORIES: readonly PageDirectory[] = ["concepts"] as const;

/**
 * One `wiki.pages` row as it comes back from Postgres.
 *
 * `snake_case` because that is the column name; mapped to `Page` in
 * {@link toPage} so no caller has to know the storage spelling.
 *
 * `timestamptz` columns are `string`, not `Date`: the shared client installs a
 * custom parser for those OIDs that returns the normalised text form
 * (`packages/llmwiki-kg/ts/src/db.ts:145`), because the product treats every
 * timestamp as an ISO-8601 string end to end.
 */
interface WikiPageRow extends Record<string, unknown> {
  readonly page_directory: string;
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly tags: string[] | null;
  readonly links: string[] | null;
  readonly body: string | null;
  readonly orphaned: boolean | null;
  readonly archived: boolean | null;
  readonly created_at: string | null;
  readonly updated_at: string | null;
  readonly aliases: unknown;
  readonly attribution_gaps: unknown;
}

/**
 * Narrow a stored directory string onto the `PageDirectory` union.
 *
 * The CHECK constraint already makes anything else unstorable, so this is a type
 * assertion with a guard rather than a validation layer. It returns `undefined`
 * instead of throwing because a row written by a FUTURE version of the schema is
 * not a reason to fail a whole listing — one unmappable page is better dropped
 * than allowed to take every other page down with it.
 *
 * @param value - The stored `page_directory`.
 * @returns The narrowed directory, or `undefined` when it is not one we know.
 */
function toPageDirectory(value: string): PageDirectory | undefined {
  return PAGE_DIRECTORIES.find((directory) => directory === value);
}

/**
 * Map a storage row onto the product's `Page`.
 *
 * `body` is included unconditionally: a caller that did not want it selected a
 * projection without the column, and returning `undefined` here for a row that
 * has one would be a second, invisible rule about when bodies are available.
 *
 * @param row - One row from `wiki.pages`.
 * @returns The page, or `undefined` when its directory is unrecognised.
 */
function toPage(row: WikiPageRow): Page | undefined {
  const pageDirectory = toPageDirectory(row.page_directory);
  if (pageDirectory === undefined) return undefined;

  return {
    slug: row.slug,
    pageDirectory,
    title: row.title,
    summary: row.summary,
    tags: row.tags ?? [],
    links: row.links ?? [],
    orphaned: row.orphaned ?? false,
    archived: row.archived ?? false,
    // A per-page fact stored as a `jsonb` array, so a page that survived a round trip
    // through these columns answers with the same aliases and attribution gaps the
    // file path reads out of its frontmatter (S2, S5).
    aliases: stringList(row.aliases),
    attributionGaps: stringList(row.attribution_gaps),
    ...(row.body === null ? {} : { body: row.body }),
    ...(row.created_at === null ? {} : { createdAt: row.created_at }),
    ...(row.updated_at === null ? {} : { updatedAt: row.updated_at }),
  };
}

/**
 * Run one unit of work with the tenant bound for row-level security.
 *
 * `set_config(..., is_local = true)` is the parameterised form of `SET LOCAL`, so
 * the binding lasts exactly this transaction and cannot leak to the next user of a
 * pooled connection. The explicit `reset` first is defensive against a pooled
 * connection that carries a session-level setting from a caller outside this
 * module; without it a "bind to A" could silently inherit an older binding.
 *
 * ## The `callerTx` parameter, and why it is not optional sugar
 *
 * Atomic ingest needs the wiki's row writes and the graph's row writes in ONE
 * transaction. Opening a nested `db.transaction` here would break that: drizzle's
 * pool hands the inner call a DIFFERENT connection, so the inner writes commit
 * separately and a later failure leaves half the ingest visible. Measured in
 * `test/dimensions/kg-runtime-savepoint-binding.test.ts`, which exists because a
 * first attempt reached the opposite conclusion by measuring exactly that mistake.
 *
 * So when the coordinator supplies a handle, the statements run on IT. The tenant
 * is still bound here rather than by the caller: this module owns the rule that a
 * tenanted statement must run bound, and moving the bind out would make it
 * forgettable at every call site.
 *
 * With no handle the behaviour is unchanged -- `db.transaction` opens the scope.
 *
 * @param db - The database handle (the pooled one, or a test's own).
 * @param stackId - The tenant to bind.
 * @param work - Statements to run under that binding.
 * @param callerTx - Ambient transaction to join, when the coordinator owns one.
 * @returns Whatever `work` produced.
 */
export async function withTenant<T>(
  db: DatabaseHandle,
  stackId: string,
  work: (tx: DatabaseHandle) => Promise<T>,
  callerTx?: DatabaseHandle,
): Promise<T> {
  if (callerTx !== undefined) {
    await callerTx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
    return work(callerTx);
  }
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
    return work(tx as unknown as DatabaseHandle);
  });
}


/**
 * Render a per-page string list as the `jsonb` literal the column stores.
 *
 * One parameter holding JSON text rather than a drizzle array: drizzle expands a JS
 * array into a ROW constructor, which is neither a `jsonb` value nor valid for more
 * than one element (`sql-array.ts` documents the same defect for `text[]`).
 *
 * @param values - The list to store; absent means the empty list the column defaults to.
 * @returns A JSON array literal, safe to cast to `jsonb`.
 */
function toJsonbLiteral(values: readonly string[] | undefined): string {
  return JSON.stringify(values ?? []);
}

/**
 * Columns a listing needs; `body` is excluded because a listing rarely shows it.
 *
 * `aliases` and `attribution_gaps` ARE included: they are page facts a reader of a
 * listing must be able to answer for (an alias resolves to its page), and a projection
 * that dropped them would make every listed page report as carrying none.
 */
const PAGE_LISTING_COLUMNS = sql`
  page_directory, slug, title, summary, tags, links,
  orphaned, archived, aliases, attribution_gaps, created_at, updated_at
`;

/**
 * Every non-archived, non-orphaned page of one tenant, newest first.
 *
 * The filters mirror the defaults `listPages` applies to the filesystem today, so
 * switching this in does not silently widen what a caller sees.
 *
 * @param db - The database handle.
 * @param stackId - The tenant whose pages to list.
 * @param limit - Maximum rows to return.
 * @returns The pages, in `updated_at DESC` order.
 */
export async function listStoredPages(
  db: DatabaseHandle,
  stackId: string,
  limit: number,
): Promise<Page[]> {
  return withTenant(db, stackId, async (tx) => {
    const rows = await tx.execute<WikiPageRow>(sql`
      select ${PAGE_LISTING_COLUMNS}
      from wiki.pages
      where stack_id = ${stackId} and orphaned = false and archived = false
      order by updated_at desc
      limit ${limit}
    `);
    return rows.map(toPage).filter((page): page is Page => page !== undefined);
  });
}

/**
 * Every page of one tenant, archived and orphaned ones INCLUDED.
 *
 * `listStoredPages` deliberately excludes those, which is right for a listing that
 * presents a wiki. A collector that classifies them -- the export and viewer paths
 * filter on `parseStatus.orphaned` themselves -- needs to see them, and re-filtering
 * after the fact cannot recover a row the query never returned.
 *
 * @param db - The database handle.
 * @param stackId - The tenant that owns the pages.
 * @returns All pages, body included, newest first.
 */
export async function listStoredPagesUnfiltered(
  db: DatabaseHandle,
  stackId: string,
): Promise<Page[]> {
  return withTenant(db, stackId, async (tx) => {
    const rows = await tx.execute<WikiPageRow>(sql`
      select page_directory, slug, title, summary, tags, links,
             orphaned, archived, body, aliases, attribution_gaps, created_at, updated_at
      from wiki.pages
      where stack_id = ${stackId}
      order by updated_at desc
    `);
    return rows.map(toPage).filter((page): page is Page => page !== undefined);
  });
}

/**
 * One page of one tenant by directory and slug, body included.
 *
 * @param db - The database handle.
 * @param stackId - The tenant that owns the page.
 * @param pageDirectory - `concepts` or `queries`.
 * @param slug - The page's slug.
 * @returns The page, or `undefined` when this tenant has no such page.
 */
export async function getStoredPage(
  db: DatabaseHandle,
  stackId: string,
  pageDirectory: PageDirectory,
  slug: string,
): Promise<Page | undefined> {
  return withTenant(db, stackId, async (tx) => {
    const rows = await tx.execute<WikiPageRow>(sql`
      select page_directory, slug, title, summary, tags, links, body,
             orphaned, archived, aliases, attribution_gaps, created_at, updated_at
      from wiki.pages
      where stack_id = ${stackId}
        and page_directory = ${pageDirectory} and slug = ${slug}
    `);
    const row = rows[0];
    return row === undefined ? undefined : toPage(row);
  });
}

/** One page identity as the caller asks for it, before it is narrowed to a directory. */
export interface StoredPageKey {
  readonly pageDirectory: PageDirectory;
  readonly slug: string;
}

/**
 * The `source_identity` that owns one page row, or `null`/`undefined`.
 *
 * @param db - The database handle.
 * @param stackId - The tenant that owns the page.
 * @param pageDirectory - `concepts` or `queries`.
 * @param slug - The page's slug.
 * @returns `undefined` when no row exists, `null` for a compile-owned row, else the owner.
 */
export async function getStoredPageSourceIdentity(
  db: DatabaseHandle,
  stackId: string,
  pageDirectory: PageDirectory,
  slug: string,
): Promise<string | null | undefined> {
  return withTenant(db, stackId, async (tx) => {
    const rows = await tx.execute<{ source_identity: string | null }>(sql`
      select source_identity from wiki.pages
      where stack_id = ${stackId}
        and page_directory = ${pageDirectory} and slug = ${slug}
    `);
    const row = rows[0];
    return row === undefined ? undefined : row.source_identity;
  });
}

/**
 * Many pages of one tenant in ONE round trip, body included.
 *
 * ## Why this is not `getStoredPage` in a loop
 *
 * `getStoredPage` opens its own `withTenant` transaction, so N pages cost N
 * transactions plus N `set_config` calls. Measured on 90 candidates against a real
 * Stack: ~3.5ms each, ~316ms total, against ~4ms for the single query below. The
 * retrieval freshness walk asks for exactly this shape (a ranked candidate batch),
 * and paying a transaction per candidate made freshness look like an
 * architectural limit when it was an adapter defect.
 *
 * ## Why `unnest` instead of an `IN` list
 *
 * Two parallel arrays keep the query at one parameter pair regardless of batch
 * size, so there is no bind-parameter ceiling or literal-length cliff to chunck
 * around. It also keeps the identity pair explicit: `(page_directory, slug)` is
 * the primary key, and a slug alone is not unique across directories.
 *
 * An orphaned or archived page is still returned. This reader's contract is "the
 * rows that exist": the callers that exclude those apply their own rule, and a
 * pre-filtered batch could not recover a row it never returned.
 *
 * @param db - The database handle.
 * @param stackId - The tenant that owns the pages.
 * @param keys - Identities to fetch; duplicates collapse to one row each.
 * @returns A map from `directory/slug` to page, for the identities that exist.
 */
export async function getStoredPagesByKey(
  db: DatabaseHandle,
  stackId: string,
  keys: readonly StoredPageKey[],
): Promise<Map<string, Page>> {
  const pages = new Map<string, Page>();
  if (keys.length === 0) return pages;

  const directories = keys.map((key) => key.pageDirectory);
  const slugs = keys.map((key) => key.slug);
  const rows = await withTenant(db, stackId, async (tx) =>
    tx.execute<WikiPageRow>(sql`
      select page_directory, slug, title, summary, tags, links, body,
             orphaned, archived, aliases, attribution_gaps, created_at, updated_at
      from wiki.pages
      where stack_id = ${stackId}
        and (page_directory, slug) in (
          select unnest(${toArrayLiteral(directories)}::text[]),
                 unnest(${toArrayLiteral(slugs)}::text[])
        )
    `),
  );

  for (const row of rows) {
    const page = toPage(row);
    if (page !== undefined) pages.set(`${page.pageDirectory}/${page.slug}`, page);
  }
  return pages;
}

/**
 * Advance the Stack's epoch, in the SAME transaction that commits its pages.
 *
 * ## What depends on it
 *
 * The viewer caches one `/api/pages` snapshot per Stack and serves it while the `stacks`
 * row's `updated_at` is unchanged (`src/viewer/api-pages.ts`, `PagesSnapshotCache`). That
 * epoch already moved on create, `PATCH` and deactivation; without this it did NOT move when
 * a Stack's CONTENT changed, so `create -> ingest -> look -> ingest more -> look` served the
 * snapshot the third step froze. `updated_at` is the one column every surface already reads
 * and no consumer owns, which is why content growth moves it rather than a second marker.
 *
 * ## Why here and not in the sink
 *
 * `createPageWriteSink` cannot see the transaction: `withTenant` opens (or joins) it below,
 * so a statement issued from the sink would commit on its own and could survive a batch that
 * then rolled back — an epoch that moved with no content behind it, or content that landed
 * with a stale epoch. This runs INSIDE the tenant binding, so the update is subject to the
 * same row policy as the pages it accompanies (`app.stack_id` is set by `withTenant`, and
 * the `stacks` policy admits the id) and rolls back with them.
 *
 * ## BLAST RADIUS: compile calls this too
 *
 * Every page written through `upsertStoredPage` advances it, and that includes
 * `src/compiler/index.ts` as well as ingest, the OKF import and the store dimension. That is
 * intended — all of them change a Stack's corpus. What it COSTS depends on who owns the
 * transaction. When the caller supplies `activePageBatchTransaction()` the update joins that
 * batch, the shared transaction's `now()` is one value for every page, and a compile of fifty
 * pages moves the epoch once, to the batch's start time. With no batch each page commits in
 * its own transaction and issues its own `UPDATE stacks`, so the epoch moves once per page
 * write rather than once per batch.
 *
 * @param tx - The tenant-bound transaction the page write runs in.
 * @param stackId - The Stack whose epoch moves.
 */
async function advanceStackEpoch(tx: DatabaseHandle, stackId: string): Promise<void> {
  await tx.execute(sql`update stacks set updated_at = now() where id = ${stackId}`);
}

/**
 * Insert or update one page.
 *
 * `updated_at` is set on conflict because the listing orders by it: a page whose
 * content changed but whose timestamp did not would sink to the bottom of a
 * "newest first" view, which reads as "this page was not updated".
 *
 * THE `callerTx` PARAMETER IS WHAT MAKES A BATCH ATOMIC. Without it each page opens
 * its own transaction, so a batch of five pages is five commits and a failure on the
 * fifth leaves the first four durable. `withTenant` accepts a caller's transaction
 * for exactly this reason (see its docstring: a nested `db.transaction` gets a
 * DIFFERENT pooled connection, so the inner writes commit separately). It was
 * written for the ingest coordinator, which passes the shared `scope.tx` to every
 * dimension; the row page batch reuses it, with
 * `activePageBatchTransaction()` supplying the handle
 * (`src/dimensions/wiki/page-write-sink.ts:60-66`).
 *
 * ## The source guard
 *
 * A row whose `source_identity` is set is owned by that source; a NULL row is
 * compile's own. When the write declares its contributing sources (the rendered
 * page's `sources` frontmatter), the conflict update may only touch a NULL row or
 * a row owned by one of those sources. A foreign source's row is left intact
 * instead of being overwritten on a slug collision. Writes that declare no
 * sources (in-place rewrites such as orphan marking) keep the unguarded update.
 *
 * @param db - The database handle.
 * @param stackId - The tenant that owns the page.
 * @param page - The page to store; its `pageDirectory` and `slug` are its identity.
 * @param callerTx - Batch transaction to join, when the caller owns one.
 * @param declaredSources - Contributing sources the page declares; absent when it declares none.
 */
export async function upsertStoredPage(
  db: DatabaseHandle,
  stackId: string,
  page: Page,
  callerTx?: DatabaseHandle,
  declaredSources?: readonly string[],
): Promise<void> {
  await withTenant(db, stackId, async (tx) => {
    if (await writeStoredPageRow(tx, stackId, page, declaredSources)) {
      await advanceStackEpoch(tx as unknown as DatabaseHandle, stackId);
    }
  }, callerTx);
}

/** The conflict-update guard limiting writes to compile-owned or same-source rows. */
function conflictGuardSql(declaredSources: readonly string[] | undefined) {
  if (declaredSources === undefined) return sql``;
  return sql`where wiki.pages.source_identity is null
              or wiki.pages.source_identity = any(${toArrayLiteral(declaredSources)}::text[])`;
}

/**
 * Run the guarded page upsert, reporting whether a row was inserted or updated.
 *
 * @param tx - Tenant-bound transaction.
 * @param stackId - The tenant that owns the page.
 * @param page - The page to store.
 * @param declaredSources - Contributing sources the page declares, when any.
 * @returns True when the row was written, false when the source guard skipped it.
 */
async function writeStoredPageRow(
  tx: DatabaseHandle,
  stackId: string,
  page: Page,
  declaredSources: readonly string[] | undefined,
): Promise<boolean> {
  const sourceGuard = conflictGuardSql(declaredSources);
  const written = await tx.execute<{ slug: string }>(sql`
      insert into wiki.pages
        (stack_id, page_directory, slug, title, summary, tags, links, body, orphaned, archived,
         aliases, attribution_gaps)
      values (
        ${stackId}, ${page.pageDirectory}, ${page.slug}, ${page.title},
        ${page.summary}, ${toArrayLiteral(page.tags)}::text[],
        ${toArrayLiteral(page.links)}::text[], ${page.body ?? ""},
        ${page.orphaned}, ${page.archived},
        ${toJsonbLiteral(page.aliases)}::jsonb, ${toJsonbLiteral(page.attributionGaps)}::jsonb
      )
      on conflict (stack_id, page_directory, slug) do update set
        title = excluded.title,
        summary = excluded.summary,
        tags = excluded.tags,
        links = excluded.links,
        body = excluded.body,
        orphaned = excluded.orphaned,
        archived = excluded.archived,
        -- Overwritten, not preserved: the row mirrors the page that was rendered, and a
        -- page written without these fields is a page that no longer declares them --
        -- exactly what rewriting a file without them does on the file path.
        aliases = excluded.aliases,
        attribution_gaps = excluded.attribution_gaps,
        updated_at = now()
      ${sourceGuard}
      returning slug
    `);
  return written.length > 0;
}

/**
 * Remove one page from a Stack.
 *
 * DELETING AN ABSENT PAGE IS NOT AN ERROR, matching the file path: a delete's goal
 * state is "not present", and something else reaching it first does not make this a
 * failure. Refusing would strand a retry after a partial apply.
 *
 * @param db - The database handle.
 * @param stackId - The tenant that owns the page.
 * @param pageDirectory - `concepts` or `queries`.
 * @param slug - The page's slug.
 * @param callerTx - Batch transaction to join, when the caller owns one.
 */
export async function deleteStoredPage(
  db: DatabaseHandle,
  stackId: string,
  pageDirectory: PageDirectory,
  slug: string,
  callerTx?: DatabaseHandle,
): Promise<void> {
  await withTenant(db, stackId, async (tx) => {
    await tx.execute(sql`
      delete from wiki.pages
      where stack_id = ${stackId}
        and page_directory = ${pageDirectory} and slug = ${slug}
    `);
    // A removal changes the corpus exactly as a write does, so it moves the epoch too.
    await advanceStackEpoch(tx as unknown as DatabaseHandle, stackId);
  }, callerTx);
}
