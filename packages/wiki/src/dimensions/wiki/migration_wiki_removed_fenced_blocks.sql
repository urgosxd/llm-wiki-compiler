-- ============================================================
-- Migration: record a removed fenced block, so its occurrence is never reissued
-- ============================================================
-- Run once to upgrade an existing database:
--
--   docker compose exec db psql -U aks -d aks -f /path/to/this/file
--
-- The runner owns the order, so the documented way to apply it to a live database
-- is the runner itself:
--
--   ./scripts/apply-schemas.sh postgres://aks:aks@localhost:5434/aks
--
-- It is registered in `scripts/apply-schemas.sh`'s `SCHEMA_FILES` immediately after
-- `migration_wiki_fenced_blocks.sql`, because it creates a table whose foreign key
-- targets `wiki.source_documents (stack_id, source_identity)`, which that file's
-- sibling `migration_wiki_sources.sql` creates. Nothing later reads the table, so its
-- position below the source and block files is the only order it needs.
--
-- It is MIRRORED in `src/dimensions/wiki/schema.sql`, so a fresh database reaches the
-- same shape from the start. The duplication is this package's existing convention
-- (see `migration_wiki_fenced_blocks.sql` and `migration_wiki_sources.sql`): there is
-- no migration runner in the application, so `schema.sql` must be self-sufficient for
-- a clean install while a live database still needs this file applied.
-- `test/dimensions/db-parity-migration.test.ts` keeps the two honest by building both
-- and diffing their CATALOGUES, not their text.
--
-- ## Why a RECORD, and not a high-water column
--
-- `wiki.fenced_blocks` states what a source states NOW. An occurrence that a later
-- body no longer states is deleted from it, and the deletion leaves no trace there --
-- which is correct for that table, whose rows are live claims, and wrong for the
-- occurrence counter, because `max(live occurrence) + 1` then hands out a number that
-- was already used. Measured: three identical fences captured as occurrences 1, 2, 3;
-- the third removed; a NEW identical fence appended came back as occurrence 3, so a
-- consumer that had already labelled occurrence 3 found it pointing at different
-- bytes.
--
-- The gap was never a missing column on the live table. A high-water mark would be a
-- second, denormalized answer to "which numbers were used", maintained on every write
-- and wrong the moment one path forgets it. The truth is a ROW SET: every occurrence
-- that was ever handed out and is no longer live. So the removal is recorded once, at
-- the instant it happens, in the same transaction as the delete.
--
-- ## Why the two-way asymmetry, which is the whole rule
--
-- A recorded removal with NO live row is the NORMAL state: that is what a hole is.
-- A key that is BOTH live and recorded is a DEFECT: it would mean one occurrence
-- names two claims at once, which is exactly the reuse this table exists to prevent.
-- The store therefore never deletes a record when a row comes back -- there is no
-- "comes back", because the recorded number is never assigned again -- and the pair
-- both-live-and-recorded is asserted to be empty rather than made impossible by the
-- schema alone, which cannot express it with a single-table constraint.
--
-- ## Why the source foreign key, exactly as `wiki.fenced_blocks` has it
--
-- A removal record is EVIDENCE, and evidence about a source that no longer exists has
-- no subject: the whole point of the number is the source whose blocks it numbered.
-- `on delete cascade` on the composite key to `wiki.source_documents` is that rule
-- expressed once, in the database, instead of in a sweep someone has to remember to
-- run. `stack_id` therefore needs no reference of its own, which is also the shape
-- `wiki.fenced_blocks` and `wiki.category_members` use.
--
-- ## What this file deliberately does not do
--
-- No data. No `insert`, no `update`, no backfill: a database that predates this file
-- has no recorded removals because nothing recorded them, and inferring holes from the
-- live rows would invent a history the rows cannot support (a missing occurrence is
-- either a removal or a capture that never reached that number -- the two are not
-- distinguishable after the fact). Such a database gains the guarantee from the NEXT
-- capture onward, which is the honest boundary.
--
-- Every statement is idempotent (`create ... if not exists`, `drop policy if exists`),
-- so re-running it on an up-to-date database is a no-op and this file can be applied
-- twice without a trace.
-- ============================================================

-- One row per occurrence that WAS assigned to this source and is no longer live,
-- keyed by `(stack_id, source_identity, content_hash, occurrence)` -- the same key the
-- live table's identity uses, so the two row sets can be joined and compared.
create table if not exists wiki.removed_fenced_blocks (
    id uuid primary key default gen_random_uuid(),

    -- Whose removal. Declared without its own `stacks` reference, exactly as
    -- `wiki.fenced_blocks` does: the composite foreign key below already reaches the
    -- tenant through the source row, and a stack's removal cascades from there.
    stack_id uuid not null,

    -- The document whose block this occurrence belonged to. The foreign key below is
    -- what makes a record die with its source, in the same transaction.
    source_identity text not null,

    -- SHA-256 (hex) of the block bytes this occurrence numbered. The removal is
    -- per-continuity: the same bytes stated again never take this number back.
    content_hash text not null,

    -- The occurrence number that must never be reissued. Same domain as the live
    -- table's column, and the reason the check below mirrors it.
    occurrence integer not null,

    -- When the block was removed. A timestamp rather than a boolean because a later
    -- reader can tell a hole from last week's recompile from one a year old, which is
    -- the same reason `created_at`/`updated_at` are kept on the live table.
    removed_at timestamptz not null default now(),

    constraint valid_removed_block_occurrence check (occurrence >= 1),

    -- The occurrence itself, enforced by the database rather than by the store: one
    -- record per occurrence of one content hash within one source. This is also the
    -- target the store's `on conflict ... do nothing` names, which is what makes a
    -- retried removal idempotent instead of a second row.
    constraint unique_removed_fenced_block_per_source
        unique (stack_id, source_identity, content_hash, occurrence),

    -- The tenant-carrying reference target, the same shape
    -- `wiki.fenced_blocks` carries: a later child that also stores its own `stack_id`
    -- can then let the database refuse one whose tenant disagrees with its record's
    -- tenant. Redundant with the primary key as a uniqueness rule, and deliberate, for
    -- the same reason it is redundant there.
    constraint unique_removed_fenced_block_id_per_stack unique (id, stack_id),

    constraint removed_fenced_blocks_source_fkey
        foreign key (stack_id, source_identity)
        references wiki.source_documents (stack_id, source_identity)
        on delete cascade
);

-- Reading one source's recorded removals is the only access pattern this phase
-- defines, and it is also the predicate `tenant_isolation` filters on, so the index
-- leads with the tenant key exactly as the policy does.
create index if not exists idx_wiki_removed_fenced_blocks_source
    on wiki.removed_fenced_blocks (stack_id, source_identity);

-- ============================================================
-- Row-level security
-- ============================================================
-- Same shape as every other wiki table: enabled AND forced, policy reading
-- `app.stack_id` through `nullif` so an unset or empty GUC matches nothing instead
-- of raising on a malformed uuid cast. Registered in `REQUIRED_TENANT_TABLES`
-- (`scripts/apply-schemas.sh`) so `--check` verifies this policy rather than
-- assuming it: a removal record says which occurrence numbers belong to a Stack, so a
-- missing policy is a cross-tenant KEY COLLISION -- a session that could write this
-- table unbound could claim another tenant's numbers.
alter table wiki.removed_fenced_blocks enable row level security;
alter table wiki.removed_fenced_blocks force row level security;

drop policy if exists tenant_isolation on wiki.removed_fenced_blocks;
create policy tenant_isolation on wiki.removed_fenced_blocks
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- Explicit, matching the neighbouring migrations. `schema.sql`'s
-- `alter default privileges` already covers a table created after it, so this is a
-- second lock on the same door rather than a different lock -- and it is what makes a
-- hand-applied migration produce the same privileges as a fresh install.
grant select, insert, update, delete on wiki.removed_fenced_blocks to llmwiki_app;
