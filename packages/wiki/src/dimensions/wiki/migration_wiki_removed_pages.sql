-- ============================================================
-- wiki.removed_pages — the ledger of pages removed with their source
--
-- ## Why this file exists beside `schema.sql`'s copy
--
-- `schema.sql` is the schema of RECORD and it already declares this table, so a
-- fresh install reaches it there. A database that exists TODAY reached its shape
-- through the migration list instead, and `create table if not exists` in
-- `schema.sql` is not enough to prove the two paths agree: `migration_wiki_db_parity`
-- compares a database built from the FROZEN pre-migration schema plus these
-- migrations against a fresh install, and a table that only the fresh install has
-- is exactly the split brain it catches. So the DDL is mirrored here, statement for
-- statement, and registered in `scripts/apply-schemas.sh`.
--
-- ## Why the table exists at all
--
-- A page that vanished because its last owning source was retracted, and a page that
-- was never compiled, must not look identical from any surface. Before this table
-- both were simply "no `wiki.pages` row", and the only surviving evidence of a
-- removal was the compile's terminal message — a log line rather than a record.
--
-- ## One row per removed page, keyed by the page's own identity
--
-- The primary key is `(stack_id, page_directory, slug)`, so a page compiled again and
-- removed again can never accumulate two rows: the second removal UPDATES the record
-- instead of appending one. A retraction that removes nothing writes nothing, so the
-- ledger never invents a fact about a page nobody removed.
--
-- There is NO foreign key to `wiki.pages`, deliberately: the page row is gone by the
-- time this record is read, and a reference to it would make the record die with the
-- row it exists to outlive.
--
-- Idempotent and non-destructive: `if not exists` everywhere, and the policy is
-- dropped before it is re-created, so a second apply is a no-op.
-- ============================================================

create table if not exists wiki.removed_pages (
    stack_id        uuid        not null references public.stacks(id) on delete cascade,
    page_directory  text        not null check (page_directory in ('concepts')),
    slug            text        not null,
    -- The identity whose retraction left the page ownerless: the `state.sources`
    -- key, which on a Stack-backed run is the retracted document's `storage_path`.
    source_identity text        not null,
    -- Why it went, in the words the compile logs (`source deleted`).
    reason          text        not null,
    -- When the removal happened. Not the source's own retraction instant: the page
    -- can be removed by a later run than the one that retracted the source.
    removed_at      timestamptz not null default now(),
    primary key (stack_id, page_directory, slug)
);

-- ============================================================
-- Row-level security, the wiki schema's shape
-- ============================================================
-- Enabled AND forced, with the predicate every other wiki table uses -- `nullif` on
-- the tenant GUC so an unset or empty setting matches nothing instead of raising on
-- a malformed uuid cast. FORCE matters because the table owner would otherwise
-- bypass its own policy.
alter table wiki.removed_pages enable row level security;
alter table wiki.removed_pages force row level security;

drop policy if exists tenant_isolation on wiki.removed_pages;
create policy tenant_isolation on wiki.removed_pages
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- The grant is not boilerplate: `migration_rls_tenancy.sql` grants on tables that
-- existed when it ran, so a table created later has to grant for itself or the
-- application role can see it and not use it.
grant select, insert, update, delete on wiki.removed_pages to llmwiki_app;
