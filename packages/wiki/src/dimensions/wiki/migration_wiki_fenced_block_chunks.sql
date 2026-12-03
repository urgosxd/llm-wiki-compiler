-- ============================================================
-- Migration: the fenced-block chunk index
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
-- It is registered in `scripts/apply-schemas.sh`'s `SCHEMA_FILES` after the files
-- that create `wiki.fenced_blocks`, because its foreign key targets that table's
-- `unique_fenced_block_per_source` key. Nothing later reads it, so its position
-- below the block files is the only order it needs.
--
-- It is MIRRORED in `src/dimensions/wiki/schema.sql`, so a fresh database reaches
-- the same shape from the start. The duplication is this package's existing
-- convention (see `migration_wiki_fenced_blocks.sql`): there is no migration runner
-- in the application, so `schema.sql` must be self-sufficient for a clean install
-- while a live database still needs this file applied.
-- `test/dimensions/db-parity-migration.test.ts` keeps the two honest by building
-- both and diffing their CATALOGUES, not their text.
--
-- ## Why the row cannot live in `wiki.page_chunk_embeddings`
--
-- That table's primary key is `(stack_id, page_directory, slug, chunk_index)`, which is
-- PAGE identity. A block's identity starts at the source: the page is an ATTRIBUTE of
-- the block, so a compile that reproduces the same source block on a different page
-- changes an attribute and must leave the key untouched (S5). Storing a block chunk
-- there would either need a page it may not have, or would renumber its key every time
-- the block moved.
--
-- So this table's key is the BLOCK's identity, `(stack_id, source_identity,
-- content_hash, occurrence)`, extended by `chunk_index` -- the chunk is a piece OF that
-- block, so it carries the block's key and adds only its own ordinal. Nothing in the key
-- names a page.
--
-- ## Why the foreign key, and why it cascades
--
-- A chunk is not evidence on its own; it is a piece of a block that exists. The composite
-- reference to `wiki.fenced_blocks (stack_id, source_identity, content_hash, occurrence)`
-- -- that table's `unique_fenced_block_per_source` constraint, not its surrogate id -- is
-- what makes the pair one fact. `on delete cascade` is then the retraction rule expressed
-- once, in the database (S6): rows, not files, so a block that is retracted takes its
-- chunks with it in the same transaction, and no sweep has to remember them. `stack_id`
-- needs no reference of its own, exactly as `wiki.fenced_blocks` and
-- `wiki.category_members` have it: the composite key reaches the tenant through the block.
--
-- ## Why `vector` is NULLABLE and this file writes no vectors
--
-- Capture is a pure database path that runs INSIDE the compile transaction, so it must not
-- acquire a model call: an embedding provider invoked there would put a network round trip
-- (and its failure modes) in the middle of a transaction that also writes pages. So the
-- writer inserts the chunk text and leaves `vector` NULL, and an embedding pass fills it in
-- a later stage, on its own schedule, keyed by the same identity.
--
-- NULL is the honest spelling of "not embedded yet" and a zero vector is not: a zero vector
-- is a real value with a real (and wrong) cosine distance to every query, so every
-- un-embedded chunk would be a nearest neighbour of everything. pgvector's HNSW index simply
-- does not index a NULL, so an un-embedded row is absent from similarity search instead of
-- poisoning it.
--
-- ## What this file deliberately does not do
--
-- No data. No `insert`, no `update`, no backfill: no chunk was ever stored, so there is
-- nothing to move and inferring chunks from stored pages would invent rows the block capture
-- never stated. A database that predates this file gains the index from the NEXT capture
-- onward, which is the honest boundary.
--
-- Every statement is idempotent (`create ... if not exists`, `drop policy if exists`), so
-- re-running it on an up-to-date database is a no-op and this file can be applied twice
-- without a trace.
-- ============================================================

-- One row per chunk of one captured block. The first four columns are the BLOCK's identity,
-- so a chunk row can never name a block that does not exist; the fifth is the piece's own
-- ordinal within that block, assigned by the block-boundary chunker in a stable order.
create table if not exists wiki.fenced_block_chunks (
    -- Whose block. Declared without its own `stacks` reference, exactly as
    -- `wiki.fenced_blocks` does: the composite foreign key below already reaches the tenant
    -- through the block row, and a stack's removal cascades from there.
    stack_id uuid not null,

    -- The document that stated the block this chunk is a piece of.
    source_identity text not null,

    -- SHA-256 (hex) of the whole block -- not of this chunk. It is the block's identity, which
    -- is what makes the key the block's key rather than a key invented for chunks.
    content_hash text not null,

    -- Which occurrence of those bytes within this source: the fourth element of the block's
    -- identity, and the reason two identical blocks yield two independent chunk sequences.
    occurrence integer not null,

    -- This piece's ordinal within the block, from 0, in the order the chunker produced. Not a
    -- derived value and not reused: a block's chunking is a pure function of its bytes, so the
    -- same key always yields the same ordinal for the same text.
    chunk_index integer not null,

    -- The piece's bytes, verbatim, cut on the block's own line boundaries. Joining the pieces of
    -- one block with a single newline (what `utils/block-chunks.ts` guarantees) recovers the block.
    text text not null,

    -- The embedding of `text`, NULL until an embedding pass fills it. Never a zero vector: see
    -- "Why `vector` is NULLABLE" above. The HNSW index below skips a NULL row rather than
    -- ranking it, so an un-embedded chunk is absent from similarity search, not wrong in it.
    vector vector(768),

    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),

    constraint valid_fenced_block_chunk_index check (chunk_index >= 0),

    -- The chunk's identity: its block's identity plus its own ordinal. Enforced by the database
    -- rather than by the writer, so a duplicated piece is a loud violation instead of a second
    -- row a reader has to de-duplicate.
    primary key (stack_id, source_identity, content_hash, occurrence, chunk_index),

    -- The pair that makes a chunk part of a block, and the cascade that retracts it with the
    -- block (S6). The target is the block table's `unique_fenced_block_per_source` constraint.
    constraint fenced_block_chunks_block_fkey
        foreign key (stack_id, source_identity, content_hash, occurrence)
        references wiki.fenced_blocks (stack_id, source_identity, content_hash, occurrence)
        on delete cascade
);

-- HNSW for cosine similarity, the same operator class the page embedding indexes use, because
-- the query this index serves is "which block chunks are nearest this query vector". It is this
-- table's own index: a block chunk is not a page chunk, so it cannot borrow that one.
create index if not exists idx_fenced_block_chunks_vector
    on wiki.fenced_block_chunks
    using hnsw (vector vector_cosine_ops);

-- ============================================================
-- Row-level security
-- ============================================================
-- Same shape as every other wiki table: enabled AND forced, policy reading `app.stack_id`
-- through `nullif` so an unset or empty GUC matches nothing instead of raising on a malformed
-- uuid cast. Registered in `REQUIRED_TENANT_TABLES` (`scripts/apply-schemas.sh`) so `--check`
-- verifies this policy rather than assuming it: a chunk row is verbatim source content, and its
-- vector is a lossy encoding of that content, so a missing policy leaks source code across
-- tenants through similarity search rather than merely leaking a count.
alter table wiki.fenced_block_chunks enable row level security;
alter table wiki.fenced_block_chunks force row level security;

drop policy if exists tenant_isolation on wiki.fenced_block_chunks;
create policy tenant_isolation on wiki.fenced_block_chunks
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- Explicit, matching the neighbouring migrations. `schema.sql`'s `alter default privileges`
-- already covers a table created after it, so this is a second lock on the same door rather
-- than a different lock -- and it is what makes a hand-applied migration produce the same
-- privileges as a fresh install.
grant select, insert, update, delete on wiki.fenced_block_chunks to llmwiki_app;
