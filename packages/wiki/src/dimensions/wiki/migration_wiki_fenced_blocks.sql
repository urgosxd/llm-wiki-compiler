-- ============================================================
-- Migration: fenced blocks as rows, captured before the chunker runs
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
-- It is registered in `scripts/apply-schemas.sh`'s `SCHEMA_FILES` after the two
-- files that create `wiki.source_documents`, because it adds a column to that table
-- and creates a table whose foreign key targets its `(stack_id, source_identity)`
-- primary key. Nothing later reads either object, so its position below the source
-- files is the only order it needs.
--
-- It is MIRRORED in `src/dimensions/wiki/schema.sql`, so a fresh database reaches
-- the same shape from the start. The duplication is this package's existing
-- convention (see `migration_page_embeddings.sql` and `migration_wiki_sources.sql`):
-- there is no migration runner in the application, so `schema.sql` must be
-- self-sufficient for a clean install while a live database still needs this file
-- applied. `test/dimensions/db-parity-migration.test.ts` keeps the two honest by
-- building both and diffing their CATALOGUES, not their text.
--
-- ## Why the artifact is a row and not a file
--
-- The capture exists because the bytes cannot be recovered downstream:
-- `splitIntoChunks` (`utils/retrieval.ts:37`) trims every paragraph, collapses
-- interior blank lines, rebuilds sentences with single spaces and slices over-long
-- text mid-fence with `hardCut`. After it, the bytes are already lost. So the block
-- is stored where a query can reach it, next to the source it came from, and not in
-- a per-project file that a second reader would have to learn to parse.
--
-- ## Why the key is `(stack_id, source_identity, content_hash, occurrence)`
--
-- Identity starts at the SOURCE, not at a page. The design states it as a rule: the
-- page is an ATTRIBUTE of the block, not part of its identity, so a block that moves
-- between pages keeps its key. Nothing in this table names a page. `occurrence` is
-- stored rather than derived, is monotonic (max+1), and a hole in it is never
-- refilled: deleting one of two identical blocks leaves the survivor's number
-- alone, which is what makes the survivor keep its key. The store that maintains
-- those numbers is a separate piece of work; this file only provides the shape and
-- enforces the uniqueness that makes the key a fact.
--
-- ## Why the source foreign key and not a `stacks` reference
--
-- A block's lifecycle is INHERITED: it dies with its source, in the same
-- transaction. `on delete cascade` on the composite key to `wiki.source_documents`
-- is that rule expressed once, in the database, instead of in a sweep someone has to
-- remember to run. `stack_id` therefore needs no reference of its own -- exactly the
-- shape `wiki.category_members` already uses, where the composite key reaches the
-- tenant through the parent row and a stack's removal cascades from there.
--
-- ## What this file deliberately does not do
--
-- No data. No `insert`, no `update`, no backfill: there is no historical capture to
-- invent. The marker column below stays NULL on every row that exists today, which
-- is the honest answer -- "nobody looked" -- and a later capture records a timestamp
-- even when a document holds zero blocks, so a measured zero and an absent field
-- stay different answers.
--
-- Every statement is idempotent (`create ... if not exists`, `alter ... add column
-- if not exists`, `drop policy if exists`), so re-running it on an up-to-date
-- database is a no-op and this file can be applied twice without a trace.
-- ============================================================

-- One row per fenced block found in a source's markdown, keyed by
-- `(stack_id, source_identity, content_hash, occurrence)`.
create table if not exists wiki.fenced_blocks (
    id uuid primary key default gen_random_uuid(),

    -- Whose block. Declared without its own `stacks` reference, exactly as
    -- `wiki.category_members` does: the composite foreign key below already reaches
    -- the tenant through the source row, and a stack's removal cascades from there.
    stack_id uuid not null,

    -- The document that stated the block. The foreign key below is what makes a
    -- block die with its source, in the same transaction, instead of relying on a
    -- sweep that may never run.
    source_identity text not null,

    -- SHA-256 (hex) of `block`, so identity is comparable without comparing text and
    -- an unchanged recompile can recognize the same bytes.
    content_hash text not null,

    -- Which occurrence of those bytes within this source: the fourth element of the
    -- key, and the reason two identical blocks are two keys rather than one.
    occurrence integer not null,

    -- Character index -- a UTF-16 CODE UNIT offset -- of the block's fence within the
    -- source BODY, so a live occurrence is pointable without re-parsing the document.
    -- Deliberately NOT a byte offset: phase 2 applies this number to a JavaScript
    -- string, whose indices are code units, so a byte offset would land in the wrong
    -- place for any character above the BMP (an emoji is 4 UTF-8 bytes, 2 code units;
    -- measured by `extractFencedBlocks` in `packages/wiki/src/utils/fenced-blocks.ts`,
    -- whose recognition contract pins that unit). Zero is a real position -- a fence at
    -- the first character of the body -- which is why the check below allows it.
    position integer not null,

    -- The block's bytes, verbatim, because no later stage can reproduce them.
    block text not null,

    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),

    constraint valid_block_occurrence check (occurrence >= 1),
    constraint valid_block_position check (position >= 0),

    -- The identity itself, enforced by the database rather than by the store: one row
    -- per occurrence of one content hash within one source.
    constraint unique_fenced_block_per_source
        unique (stack_id, source_identity, content_hash, occurrence),

    -- The tenant-carrying reference target, same shape as
    -- `public.contradiction_cases`'s `unique_case_id_per_stack`: a later child that
    -- also stores its own `stack_id` can then let the database refuse one whose
    -- tenant disagrees with its block's tenant. Redundant with the primary key as a
    -- uniqueness rule, and deliberate.
    constraint unique_fenced_block_id_per_stack unique (id, stack_id),

    constraint fenced_blocks_source_fkey
        foreign key (stack_id, source_identity)
        references wiki.source_documents (stack_id, source_identity)
        on delete cascade
);

-- Reading one source's blocks is the only access pattern this phase defines, and it
-- is also the predicate `tenant_isolation` filters on, so the index leads with the
-- tenant key exactly as the policy does.
create index if not exists idx_wiki_fenced_blocks_source
    on wiki.fenced_blocks (stack_id, source_identity);

-- ============================================================
-- The capture marker: a measured zero is not an absent field
-- ============================================================
-- Nullable, no default, no backfill. A document whose body holds no fenced block
-- still records a timestamp here, so "no blocks were captured from this source" and
-- "this source was never measured" are different answers forever. Every row that
-- exists when this migration runs keeps NULL, which is the truthful never-captured
-- state; nothing here invents a capture that never happened.
alter table wiki.source_documents
    add column if not exists fenced_blocks_captured_at timestamptz;

-- ============================================================
-- Row-level security
-- ============================================================
-- Same shape as every other wiki table: enabled AND forced, policy reading
-- `app.stack_id` through `nullif` so an unset or empty GUC matches nothing instead
-- of raising on a malformed uuid cast. Registered in `REQUIRED_TENANT_TABLES`
-- (`scripts/apply-schemas.sh`) so `--check` verifies this policy rather than
-- assuming it: a block row is a source's own content, so a missing policy is a
-- cross-tenant read of another Stack's code.
alter table wiki.fenced_blocks enable row level security;
alter table wiki.fenced_blocks force row level security;

drop policy if exists tenant_isolation on wiki.fenced_blocks;
create policy tenant_isolation on wiki.fenced_blocks
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- Explicit, matching the neighbouring migrations. `schema.sql`'s
-- `alter default privileges` already covers a table created after it, so this is a
-- second lock on the same door rather than a different lock -- and it is what makes
-- a hand-applied migration produce the same privileges as a fresh install.
grant select, insert, update, delete on wiki.fenced_blocks to llmwiki_app;
