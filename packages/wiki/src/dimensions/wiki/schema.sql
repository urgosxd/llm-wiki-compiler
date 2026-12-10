-- ============================================================
-- The `wiki` schema: where compiled wiki pages live in Postgres
-- ============================================================
-- Run once against the same database the KG dimension already uses, as the DDL
-- owner (`aks`), after `packages/llmwiki-kg/db/migration_rls_tenancy.sql` so the
-- `llmwiki_app` role and the tenant GUC convention already exist:
--
--   docker compose exec db psql -U aks -d aks -f /path/to/this/file
--
-- ## Why a separate schema instead of a table beside the graph's
--
-- The wiki and the knowledge graph are two DIMENSIONS that share one database and
-- one connection pool, not one module. Putting compiled wiki pages in `public`
-- beside `stack_documents` and `ontology_entities` would make the wiki's
-- persistence indistinguishable from the graph's, and would put wiki DDL in the
-- vendored AKS package's migration files. A named schema keeps the boundary
-- visible in the one place an operator looks: `\dt wiki.*` versus `\dt public.*`.
--
-- What the wiki does NOT get from this file is independence from the KG client.
-- Both dimensions are reached through the same pooled `postgres` client the KG
-- barrel already exports, because a second driver and a second pool against one
-- database buys nothing and doubles the connection configuration. The schema
-- boundary is about ownership and review, not about connection topology.
--
-- ## The tenant is the stack, exactly as in `public`
--
-- `stack_id` is the tenant key here for the same reason it is there: `stacks.id`
-- IS the tenant. The row-level-security predicate is deliberately identical to
-- the one in `migration_rls_tenancy.sql` -- `stack_id = nullif(current_setting(
-- 'app.stack_id', true), '')::uuid` -- so a reader who has learned the convention
-- once does not have to learn a second one.
--
-- NULLIF is load-bearing and not defensive noise. `current_setting(..., true)`
-- returns NULL for an UNKNOWN setting, but a setting that was explicitly reset
-- returns the EMPTY STRING, and `select ''::uuid` raises 22P02 -- an error, not
-- "no rows". An unbound session must match nothing, not crash.
--
-- ## The grant trap this file exists to avoid
--
-- `migration_rls_tenancy.sql` grants `llmwiki_app` access with `on all tables in
-- schema public` plus matching `alter default privileges ... in schema public`.
-- Neither reaches a NEW schema: a table created here would be unreadable by the
-- application role, and the failure would look like "the wiki dimension silently
-- returns nothing" rather than "permission denied". The grants at the bottom are
-- therefore not boilerplate; without them this migration produces a schema the
-- app can see and not use.

-- ------------------------------------------------------------
-- The schema
-- ------------------------------------------------------------
create schema if not exists wiki;

-- ------------------------------------------------------------
-- Compiled pages
-- ------------------------------------------------------------
-- One row per compiled concept or query page. The primary key is the page's
-- natural identity -- `(stack_id, page_directory, slug)` -- because a slug is
-- unique only WITHIN a directory, and `wiki.ts`'s writer already treats a
-- directory collision as a different page. A surrogate id would allow duplicate
-- pages to coexist, which is the one thing the write path must never permit.
--
-- `page_directory` is constrained to the ONE directory the wiki dimension still
-- holds, `concepts`. Encoding that closed set in the database means a typo'd
-- directory is rejected on write instead of becoming a page no reader ever lists.
--
-- `queries` used to be the second value and is now a REJECTED input, not an ignored
-- one: the category was removed (its pages deleted, on the human's ruling -- see
-- `migration_wiki_concepts_only.sql`, which carries the same narrowing for a database
-- that already exists). A `'queries'` row can therefore no longer be written at all,
-- which is what makes the removal a schema fact rather than a convention.
--
-- `body` is stored inline rather than in an object store: W3 keeps L2 (the
-- compiled product) in the database and leaves L1 (raw source bytes) to Wave 4.
-- Keeping the two layers apart is what lets W4 move blobs without touching this
-- table.
create table if not exists wiki.pages (
    stack_id       uuid        not null references public.stacks(id) on delete cascade,
    page_directory text        not null check (page_directory in ('concepts')),
    slug           text        not null,
    title          text        not null,
    -- Source identity (URL, path, or digest) this page was compiled from.
    --
    -- A COLUMN, not something parsed out of the body, and not folded into the slug.
    -- `saveSource` treats source identity as the KEY: re-ingesting the same source
    -- under a changed title must update the existing page rather than fork a second
    -- one. On the filesystem that lookup means reading every file and parsing its
    -- frontmatter; with this column it is one indexed query.
    --
    -- NULL is meaningful: a page created outside an ingest (an authored page, or a
    -- row migrated from the filesystem without frontmatter) has no known source, and
    -- guessing one from the slug would make a later re-ingest update the wrong page.
    source_identity text       null,
    summary        text        not null default '',
    tags           text[]      not null default '{}',
    links          text[]      not null default '{}', -- normalized wikilink targets: a bare slug, or `<namespace>/<slug>`; a bare slug is NOT a page reference, because the primary key below is `(stack_id, page_directory, slug)`
    body           text        not null default '',
    orphaned       boolean     not null default false,
    archived       boolean     not null default false,
    created_at     timestamptz not null default now(),
    updated_at     timestamptz not null default now(),
    -- wiki-db-parity-mirror:begin -- mirrors `migration_wiki_db_parity.sql` section 1.
    -- The merged-away names that resolve to this page, in fold order. Same facts the
    -- file path keeps in page frontmatter, in the same per-page unit: `renderPageMarkdown`
    -- can only rebuild a page from columns, so an artifact with no column cannot survive
    -- the round trip. jsonb rather than a child table because nothing queries a single alias.
    aliases          jsonb not null default '[]'::jsonb,
    -- Sources this page draws on and does not cite, so a row-backed page is never read
    -- back as fully attributed when it is not (D2).
    attribution_gaps jsonb not null default '[]'::jsonb,
    -- wiki-db-parity-mirror:end
    primary key (stack_id, page_directory, slug)
);

-- Listing one tenant's pages newest-first is the reader's hot path
-- (`createWikiReader` -> listPages). The index leads with `stack_id` because RLS
-- filters on it first, so it is also the predicate's own index.
create index if not exists idx_wiki_pages_listing
    on wiki.pages (stack_id, page_directory, updated_at desc);

-- Text search over title and summary replaces the in-memory scan
-- `matchingPages` performs today. `pg_trgm` is already installed by the KG
-- schema, so this adds no extension requirement of its own.
-- The re-ingest lookup: "does this source already have a page here?".
-- Partial, because rows with no source identity can never match the query and are
-- the minority a full index would carry for nothing.
create unique index if not exists idx_wiki_pages_source
    on wiki.pages (stack_id, page_directory, source_identity)
    where source_identity is not null;

create index if not exists idx_wiki_pages_title_trgm
    on wiki.pages using gin (title gin_trgm_ops);

create index if not exists idx_wiki_pages_summary_trgm
    on wiki.pages using gin (summary gin_trgm_ops);

-- ------------------------------------------------------------
-- Curated links, categories and membership evidence
-- ------------------------------------------------------------
-- The three stores the file path keeps in `.llmwiki/curated-links.json` and
-- `wiki/categories/<categoryId>.md`, and the row-backed path had nowhere to keep.
-- Mirrored statement for statement from `migration_wiki_db_parity.sql` sections 2-4, so
-- a fresh database and a MIGRATED one agree -- which
-- `test/dimensions/db-parity-migration.test.ts` proves by building both and diffing
-- their catalogues. The delimiters below are DOCUMENTATION ONLY: no code reads them.
-- That test builds its pre-migration database from the frozen snapshot
-- `test/fixtures/wiki-schema-pre-db-parity.sql`, applies the migration to it, and
-- compares the result against a fresh install built from THIS file -- it never strips
-- a region out of this file, because deriving both sides from one file would hide any
-- drift inside it. The delimiters stay because they mark exactly which statements are
-- the mirror: keep this region equal to the migration's.
-- wiki-db-parity-mirror:begin -- curated links and categories
create table if not exists wiki.curated_links (
    stack_id       uuid        not null references public.stacks(id) on delete cascade,
    stable_key     text        not null,
    source_page_id text        not null,
    target_page_id text        not null,
    anchor_text    text        not null,
    anchor_before  text        not null default '',
    anchor_after   text        not null default '',
    provenance     text        not null,
    created_at     timestamptz not null default now(),
    primary key (stack_id, stable_key)
);

create index if not exists idx_wiki_curated_links_source
    on wiki.curated_links (stack_id, source_page_id);

create index if not exists idx_wiki_curated_links_target
    on wiki.curated_links (stack_id, target_page_id);

create table if not exists wiki.categories (
    stack_id            uuid        not null references public.stacks(id) on delete cascade,
    category_id         text        not null,
    canonical_name      text        not null,
    description         text        not null default '',
    inclusion_criterion text        not null default '',
    created_at          timestamptz not null default now(),
    updated_at          timestamptz not null default now(),
    primary key (stack_id, category_id)
);

create table if not exists wiki.category_members (
    stack_id     uuid not null,
    category_id  text not null,
    page_id      text not null,
    reason       text not null default '',
    evidence_key text not null default '',
    primary key (stack_id, category_id, page_id),
    constraint category_members_category_fkey
        foreign key (stack_id, category_id)
        references wiki.categories (stack_id, category_id)
        on delete cascade
);

create index if not exists idx_wiki_category_members_page
    on wiki.category_members (stack_id, page_id);

alter table wiki.curated_links    enable row level security;
alter table wiki.curated_links    force row level security;
alter table wiki.categories       enable row level security;
alter table wiki.categories       force row level security;
alter table wiki.category_members enable row level security;
alter table wiki.category_members force row level security;

drop policy if exists tenant_isolation on wiki.curated_links;
create policy tenant_isolation on wiki.curated_links
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

drop policy if exists tenant_isolation on wiki.categories;
create policy tenant_isolation on wiki.categories
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

drop policy if exists tenant_isolation on wiki.category_members;
create policy tenant_isolation on wiki.category_members
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);
-- wiki-db-parity-mirror:end

-- ------------------------------------------------------------
-- Concept alias records
-- ------------------------------------------------------------
-- The persisted identity decisions from `concept-aliases.ts`: which merged-away
-- names resolve to which canonical one, under which embedding fingerprint and
-- ruleset version.
--
-- Stored as ONE row per tenant holding two jsonb arrays rather than a row per
-- alias, because the record is consumed as a unit: `conceptAliasRecordUsable`
-- invalidates the WHOLE record when the fingerprint changes, so partial reads have
-- no use. A row per alias would invite mixing aliases from two fingerprints,
-- which is precisely the state the fingerprint exists to forbid.
create table if not exists wiki.concept_aliases (
    stack_id      uuid        not null primary key references public.stacks(id) on delete cascade,
    version       integer     not null,
    fingerprint   text        not null,
    ruleset       integer     not null,
    aliases       jsonb       not null default '[]'::jsonb,
    pending       jsonb       not null default '[]'::jsonb,
    recorded_at   timestamptz not null default now()
);

-- ------------------------------------------------------------
-- Row-level security, mirroring `public`
-- ------------------------------------------------------------
-- ENABLE makes policies apply to non-owners; FORCE also applies them to the table
-- owner. Neither binds a SUPERUSER or BYPASSRLS connection -- that is a ROLE
-- attribute, and it is why `migration_rls_tenancy.sql` creates `llmwiki_app`. This
-- file inherits that requirement instead of restating it; if the application still
-- connects as `aks`, every policy below is inert.
alter table wiki.pages            enable row level security;
alter table wiki.concept_aliases  enable row level security;

alter table wiki.pages            force row level security;
alter table wiki.concept_aliases  force row level security;

drop policy if exists tenant_isolation on wiki.pages;
create policy tenant_isolation on wiki.pages
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

drop policy if exists tenant_isolation on wiki.concept_aliases;
create policy tenant_isolation on wiki.concept_aliases
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- ------------------------------------------------------------
-- Raw wiki documents, replacing `sources/`
-- ------------------------------------------------------------
-- The directory held both the raw markdown and the answer to "what still needs
-- compiling", so neither could move alone. With work discoverable from rows, the
-- directory has no remaining job.
--
-- Deliberately NOT `stack_documents`: that one belongs to the knowledge-graph
-- dimension (`uploads/`), and the two dimensions compile their own corpora.

create table if not exists wiki.source_documents (
    stack_id uuid not null references stacks(id) on delete cascade,

    -- The ingest identity. Unique per Stack because the same URL ingested into two
    -- Stacks is two documents that must compile independently.
    source_identity text not null,

    -- Title and filename the ingest derived. `filename` is kept because existing
    -- compiler state keys documents by filename, and a migration must be able to
    -- recognize a document it already knows.
    title text not null,
    filename text not null,

    -- The raw markdown: frontmatter plus body, byte-for-byte what `saveSource`
    -- wrote. Retained whole because the compiler feeds it to the model and the
    -- provenance surfaces quote line ranges out of it.
    content text not null,

    -- SHA-256 (hex) of `content`. This is what makes incremental compilation
    -- correct, so it is stored rather than recomputed on read.
    content_hash text not null,

    -- Byte length of `content`, so a reader can size a document without loading it.
    size_bytes integer not null,

    -- When this document last CHANGED. Not "when the row was written": a re-ingest
    -- of identical bytes is a no-op, and a compile must not treat it as new work.
    changed_at timestamptz not null default now(),
    created_at timestamptz not null default now(),

    -- When this source STOPPED being a source of this Stack. `null` means it still
    -- is, which is every row that existed before retraction was expressible, so
    -- nothing needed a backfill. A RETRACTED row is deliberately kept rather than
    -- deleted: it is the only evidence left that can tell "already removed" from
    -- "never ingested", and the removal endpoint has to answer those two
    -- differently. The compile treats a retracted identity as a deleted source
    -- because `listSourceDocuments` stops listing it, so no second deletion path
    -- exists. Mirrors `migration_wiki_sources_retraction.sql`.
    retracted_at timestamptz,

    -- When this source's fenced blocks were last CAPTURED, or NULL when they never
    -- were. Nullable with no default, deliberately: the capture design requires a
    -- MEASURED zero, so a document whose body holds no fenced block records a
    -- timestamp and zero block rows, which is a different answer from "nobody
    -- looked". NULL is therefore the never-captured state, not an empty one.
    -- No backfill lives here: there is no historical capture to invent, and a source
    -- is measured the next time it is ingested or compiled.
    -- Mirrors `migration_wiki_fenced_blocks.sql`.
    fenced_blocks_captured_at timestamptz,

    primary key (stack_id, source_identity)
);

-- The compiler's discovery query: every document in this Stack, ordered so a
-- compile is reproducible. Without this the scan is a sequential read of the
-- whole corpus on every run.
create index if not exists idx_source_documents_scan
    on wiki.source_documents (stack_id, filename);

-- Lookup by content, used when a re-ingest asks "do these exact bytes already
-- exist under another identity?".
create index if not exists idx_source_documents_hash
    on wiki.source_documents (stack_id, content_hash);

-- No index carries `retracted_at`: every read of it filters by the primary key
-- (`stack_id, source_identity`) or lists a Stack's corpus, which
-- `idx_source_documents_scan` already serves. A partial index over
-- `retracted_at is null` would be maintained on every ingest for a predicate the
-- primary key answers.

-- ------------------------------------------------------------
-- Fenced blocks, captured before any chunker can damage them
-- ------------------------------------------------------------
-- One row per fenced block found in a source's markdown. Capture happens on the
-- markdown, BEFORE `splitIntoChunks` (`utils/retrieval.ts:37`), whose per-paragraph
-- trim, interior blank-line collapse, newline-to-space rejoin and `hardCut` slice
-- all alter fenced content -- after it, the bytes are already lost, so a later
-- stage cannot reconstruct the block this table exists to keep verbatim.
--
-- The row IS the artifact, and its key IS its identity:
-- `(stack_id, source_identity, content_hash, occurrence)`. Nothing in that key
-- names a page, deliberately: the page is an ATTRIBUTE of the block, so a compile
-- that reproduces the same source block on a different page changes an attribute
-- and leaves identity untouched. `occurrence` is stored rather than derived, is
-- monotonic (max+1), and a hole in it is never refilled -- the survivor of a
-- deletion keeps its number.
--
-- Mirrored statement for statement from `migration_wiki_fenced_blocks.sql`, so a
-- fresh database and a MIGRATED one agree. There is no migration runner: this file
-- must be self-sufficient for a clean install, while a database that already exists
-- needs that migration.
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

    -- What the block IS, from a closed set of two: 'diagram' for a `mermaid` fence and
    -- 'code' for everything else, which is also the default because every row this
    -- table already holds was captured as code. The set is enforced by
    -- `valid_block_kind` below.
    kind text not null default 'code',

    -- The fence's language tag EXACTLY as the opening line wrote it, or NULL when the
    -- opening line carried no tag. Deliberately nullable with no default: absence is
    -- an absent value, and a default of '' would spell it with a zero-length tag no
    -- reader could tell from a fence whose tag really was empty.
    lang text,

    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),

    constraint valid_block_occurrence check (occurrence >= 1),
    constraint valid_block_position check (position >= 0),

    -- The classification rule as a fact the database refuses to contradict, spelled
    -- identically to `migration_wiki_fenced_blocks_classification.sql` so a migrated
    -- and a fresh catalogue carry the same definition.
    constraint valid_block_kind check (kind in ('code', 'diagram')),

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

-- ------------------------------------------------------------
-- Removed fenced blocks: the occurrences that are gone, not forgotten
-- ------------------------------------------------------------
-- One row per occurrence that WAS assigned to a source and is no longer live. The live
-- table above states what a source states NOW, so a removal deletes its row there -- and
-- that row was the only evidence the number had ever been handed out. `max(live) + 1`
-- then reissued it: measured, three identical fences numbered 1, 2, 3, the third removed,
-- and a NEW identical fence came back as 3 while a consumer still held 3 as its label.
--
-- The fix is a RECORD rather than a high-water column on the live table: a column would be
-- a second, denormalized answer to "which numbers were used", maintained on every write
-- and wrong the moment one path forgets it, while the truth is a row SET -- every number
-- ever handed out that is no longer live. The store reads `max` over the live rows UNION
-- these records, so a removal alone moves the figure forward and a hole stays empty for the
-- life of the source, which is the design's "a hole is never refilled".
--
-- The asymmetry IS the rule: a record with no live row is NORMAL (that is what a hole is),
-- and a key both live and recorded is a DEFECT (one occurrence naming two claims), which is
-- asserted rather than made impossible by a single-table constraint.
--
-- Mirrored statement for statement from `migration_wiki_removed_fenced_blocks.sql`, so a
-- fresh database and a MIGRATED one agree. There is no migration runner: this file must be
-- self-sufficient for a clean install, while a database that already exists needs that
-- migration.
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
    -- reader can tell last week's recompile from a hole a year old, the same reason the
    -- live table keeps `created_at`/`updated_at`.
    removed_at timestamptz not null default now(),

    constraint valid_removed_block_occurrence check (occurrence >= 1),

    -- The occurrence itself, enforced by the database rather than by the store: one
    -- record per occurrence of one content hash within one source. This is also the
    -- target the store's `on conflict ... do nothing` names, which is what makes a
    -- retried removal idempotent instead of a second row.
    constraint unique_removed_fenced_block_per_source
        unique (stack_id, source_identity, content_hash, occurrence),

    -- The tenant-carrying reference target, the same shape `wiki.fenced_blocks`
    -- carries: a later child that also stores its own `stack_id` can then let the
    -- database refuse one whose tenant disagrees with its record's tenant. Redundant
    -- with the primary key as a uniqueness rule, and deliberate, for the same reason it
    -- is redundant there.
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

-- ------------------------------------------------------------
-- The fenced-block chunk index: the block rows, cut for retrieval
-- ------------------------------------------------------------
-- One row per chunk of one captured block. `wiki.page_chunk_embeddings` cannot hold
-- these: its primary key is `(stack_id, page_directory, slug, chunk_index)`, which is
-- PAGE identity, while a block's identity starts at the SOURCE and the page is only an
-- ATTRIBUTE of it (S5). So the key here is the BLOCK's own identity, extended by the
-- piece's ordinal -- nothing in it names a page.
--
-- The composite foreign key to `wiki.fenced_blocks` is on that table's
-- `unique_fenced_block_per_source` key, and it cascades, which is the retraction rule
-- (S6) expressed once in the database: rows, not files, so a block that goes takes its
-- chunks with it in the same transaction.
--
-- `vector` is NULLABLE and the capture-time writer stores NULL. Capture runs INSIDE the
-- compile transaction, so it must not acquire a model call; an embedding pass fills the
-- column in later, on its own schedule. A zero vector is deliberately not used as the
-- placeholder: it is a real value whose cosine distance to every query is wrong, while a
-- NULL is simply not indexed by HNSW and therefore absent from similarity search.
--
-- Mirrored statement for statement from `migration_wiki_fenced_block_chunks.sql`, so a
-- fresh database and a MIGRATED one agree. There is no migration runner: this file must
-- be self-sufficient for a clean install, while a database that already exists needs
-- that migration.
create table if not exists wiki.fenced_block_chunks (
    -- Whose block. Declared without its own `stacks` reference, exactly as
    -- `wiki.fenced_blocks` does: the composite foreign key below reaches the tenant
    -- through the block row, and a stack's removal cascades from there.
    stack_id uuid not null,

    -- The document that stated the block this chunk is a piece of.
    source_identity text not null,

    -- SHA-256 (hex) of the WHOLE block, not of this chunk: it is the block's identity,
    -- which is what makes this key the block's key rather than one invented for chunks.
    content_hash text not null,

    -- Which occurrence of those bytes within this source: the reason two identical
    -- blocks yield two independent chunk sequences.
    occurrence integer not null,

    -- This piece's ordinal within the block, from 0, in the order the chunker produced.
    -- A block's chunking is a pure function of its bytes, so the same key always yields
    -- the same ordinal for the same text.
    chunk_index integer not null,

    -- The piece's bytes, verbatim, cut on the block's own line boundaries. Joining the
    -- pieces of one block with a single newline (what `utils/block-chunks.ts` guarantees)
    -- recovers the block exactly.
    text text not null,

    -- The embedding of `text`, NULL until an embedding pass fills it -- never a zero
    -- vector, for the reason the header above gives.
    vector vector(768),

    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),

    constraint valid_fenced_block_chunk_index check (chunk_index >= 0),

    -- The chunk's identity: its block's identity plus its own ordinal. Enforced by the
    -- database rather than by the writer, so a duplicated piece is a loud violation
    -- instead of a second row a reader has to de-duplicate.
    primary key (stack_id, source_identity, content_hash, occurrence, chunk_index),

    -- The pair that makes a chunk part of a block, and the cascade that retracts it with
    -- the block. The target is the block table's `unique_fenced_block_per_source` key.
    constraint fenced_block_chunks_block_fkey
        foreign key (stack_id, source_identity, content_hash, occurrence)
        references wiki.fenced_blocks (stack_id, source_identity, content_hash, occurrence)
        on delete cascade
);

-- HNSW for cosine similarity, the same operator class the page embedding indexes use,
-- because the query this index serves is "which block chunks are nearest this query
-- vector". It is this table's own index: a block chunk is not a page chunk.
create index if not exists idx_fenced_block_chunks_vector
    on wiki.fenced_block_chunks
    using hnsw (vector vector_cosine_ops);

-- ============================================================
-- The compile state that used to be `.llmwiki/state.json`
-- ============================================================
-- Per-document compilation outcome. `wiki.source_documents` says what exists;
-- this says what has been done with it. Split in two because they change on
-- different schedules: an ingest touches the first, a compile touches the second,
-- and keeping them together would make every ingest rewrite compile bookkeeping.
create table if not exists wiki.source_compile_state (
    stack_id uuid not null references stacks(id) on delete cascade,
    source_identity text not null,

    -- Hash of the content that was actually compiled. Compared against
    -- `source_documents.content_hash` to decide whether recompilation is needed;
    -- a mismatch IS the "changed" signal.
    compiled_hash text not null,

    -- Concept slugs this document produced, so deleting the document can retire
    -- exactly its pages rather than scanning for orphans.
    concept_slugs text[] not null default '{}',

    compiled_at timestamptz not null default now(),

    -- Reusable extraction snapshot: the ExtractedConcept[] an unchanged source can
    -- skip re-extracting. Kept as jsonb because it is a CACHE validated on read
    -- (fingerprint + sourceHash + slug ownership); losing it costs LLM calls, never
    -- correctness. Without this column, migrating state.json would silently throw
    -- away every reusable extraction.
    extraction jsonb,

    -- Typed mirror of `concept_slugs`, as branded `concepts/<slug>` ids.
    entities text[] not null default '{}',

    -- Output language the extraction ran under. Read by rule-extractor to decide
    -- whether an unchanged source's extraction is still reusable.
    output_language text,

    -- The source identity recorded at ingest time. Persisted so a REMOVED source can
    -- still be named: by the time a deletion is detected its file is gone, and
    -- without this nothing could tell the graph which document to retire.
    source_ref text,

    -- Deliberately NO foreign key to `wiki.source_documents (stack_id, source_identity)`.
    -- This row must OUTLIVE its document, because it IS the deletion record: it is the
    -- only thing left that can still name a source whose document is gone. The
    -- `on delete cascade` that used to sit here deleted the compile record in the same
    -- instant as the document it describes, so a removed source left no trace at all:
    -- `findDeletedDocuments` compared against nothing, `buckets.deleted` stayed empty,
    -- and the graph was never retired. `stack_id` still cascades from `stacks`, so
    -- dropping a whole Stack takes its compile records with it.
    primary key (stack_id, source_identity)
);

-- ============================================================
-- Row-level security
-- ============================================================
-- Same shape as every other wiki table: enabled AND forced, policy reading
-- `app.stack_id` through `nullif` so an unset or empty GUC matches nothing
-- instead of raising on a malformed uuid cast.
alter table wiki.source_documents enable row level security;
alter table wiki.source_documents force row level security;
alter table wiki.source_compile_state enable row level security;
alter table wiki.source_compile_state force row level security;
alter table wiki.fenced_blocks enable row level security;
alter table wiki.fenced_blocks force row level security;
alter table wiki.removed_fenced_blocks enable row level security;
alter table wiki.removed_fenced_blocks force row level security;
alter table wiki.fenced_block_chunks enable row level security;
alter table wiki.fenced_block_chunks force row level security;

drop policy if exists tenant_isolation on wiki.source_documents;
create policy tenant_isolation on wiki.source_documents
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

drop policy if exists tenant_isolation on wiki.source_compile_state;
create policy tenant_isolation on wiki.source_compile_state
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

drop policy if exists tenant_isolation on wiki.fenced_blocks;
create policy tenant_isolation on wiki.fenced_blocks
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

drop policy if exists tenant_isolation on wiki.removed_fenced_blocks;
create policy tenant_isolation on wiki.removed_fenced_blocks
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- A chunk row is verbatim source content and its vector is a lossy encoding of that
-- content, so this policy is not only about counts: without it, similarity search would
-- reach another tenant's code.
drop policy if exists tenant_isolation on wiki.fenced_block_chunks;
create policy tenant_isolation on wiki.fenced_block_chunks
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);


-- ------------------------------------------------------------
-- Page and chunk embedding vectors
-- ------------------------------------------------------------
-- Moved out of `.llmwiki/embeddings.json`, where the whole corpus lived in one
-- document and had to be parsed into memory to answer anything -- the origin of
-- the 64 MiB cap. These hang off `wiki.pages`, not `document_chunks`, because a
-- compiled page and a raw source document are different subjects.

create table if not exists wiki.page_embeddings (
    stack_id uuid not null references stacks(id) on delete cascade,
    page_directory text not null,
    slug text not null,

    title text not null,
    summary text not null,

    -- SHA-256 (hex) of the exact string passed to the embedding provider.
    embedding_text_hash text not null,

    -- Dimension must match config.EMBEDDING_DIM (nomic-embed-text-v1.5 → 768).
    vector vector(768) not null,

    updated_at timestamptz not null default now(),

    primary key (stack_id, page_directory, slug),
    constraint page_embeddings_page_fkey
        foreign key (stack_id, page_directory, slug)
        references wiki.pages (stack_id, page_directory, slug)
        on delete cascade
);

-- HNSW for cosine similarity: the whole point of moving off the file is that a
-- nearest-neighbour query stops requiring a full scan of everything in memory.
create index if not exists idx_page_embeddings_vector
    on wiki.page_embeddings
    using hnsw (vector vector_cosine_ops);

-- One row per page chunk. Chunk identity is always `(page, chunk_index)` -- never a
-- delimited string like `${pageId}#${chunkIndex}`, which cannot be indexed
-- separately and breaks the moment a page id contains the delimiter.
create table if not exists wiki.page_chunk_embeddings (
    stack_id uuid not null references stacks(id) on delete cascade,
    page_directory text not null,
    slug text not null,
    chunk_index integer not null,

    title text not null,
    -- SHA-256 (hex) of the chunk text, for hash-based reuse across re-embeds.
    content_hash text not null,
    text text not null,

    vector vector(768) not null,

    updated_at timestamptz not null default now(),

    primary key (stack_id, page_directory, slug, chunk_index),
    constraint page_chunk_embeddings_page_fkey
        foreign key (stack_id, page_directory, slug)
        references wiki.pages (stack_id, page_directory, slug)
        on delete cascade
);

create index if not exists idx_page_chunk_embeddings_vector
    on wiki.page_chunk_embeddings
    using hnsw (vector vector_cosine_ops);

-- ============================================================
-- Row-level security
-- ============================================================
-- Same shape as `wiki.pages` and `ingest_outbox`: enabled AND forced, so the table
-- owner is subject to it too, with the policy reading `app.stack_id`.
--
-- This matters more here than anywhere else: an embedding vector is a lossy but
-- real encoding of the text it came from, so a missing tenant predicate does not
-- merely leak a count -- it leaks content across tenants through similarity search.
alter table wiki.page_embeddings enable row level security;
alter table wiki.page_embeddings force row level security;
alter table wiki.page_chunk_embeddings enable row level security;
alter table wiki.page_chunk_embeddings force row level security;

drop policy if exists tenant_isolation on wiki.page_embeddings;
create policy tenant_isolation on wiki.page_embeddings
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

drop policy if exists tenant_isolation on wiki.page_chunk_embeddings;
create policy tenant_isolation on wiki.page_chunk_embeddings
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);


-- ------------------------------------------------------------
-- Grants (see "The grant trap" above)
-- ------------------------------------------------------------
-- `if not exists` on the role is intentionally absent: this file runs AFTER the
-- tenancy migration, and silently creating a role with different attributes would
-- defeat the point of that migration having verified them.
grant usage on schema wiki to llmwiki_app;
grant select, insert, update, delete on all tables in schema wiki to llmwiki_app;

-- Future tables in this schema are covered too, so a later wiki table does not
-- arrive ungranted the way this whole schema would have without these lines.
alter default privileges in schema wiki
    grant select, insert, update, delete on tables to llmwiki_app;


-- ============================================================
-- wiki.compile_config — Stack-scoped compile coordination
--
-- The last piece of `.llmwiki/state.json`: `frozenSlugs`, `frozenEntities` and
-- `promptModifiers` are properties of the COMPILE, not of a document, so
-- `source_compile_state` has no home for them. One row per Stack.
-- See `migration_wiki_compile_config.sql` for the full rationale.
-- ============================================================
create table if not exists wiki.compile_config (
    stack_id uuid primary key references stacks(id) on delete cascade,
    frozen_slugs text[] not null default '{}',
    frozen_entities text[] not null default '{}',
    prompt_modifiers text,
    updated_at timestamptz not null default now()
);

alter table wiki.compile_config enable row level security;
alter table wiki.compile_config force row level security;

drop policy if exists tenant_isolation on wiki.compile_config;
create policy tenant_isolation on wiki.compile_config
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

grant select, insert, update, delete on wiki.compile_config to llmwiki_app;

-- ============================================================
-- wiki.removed_pages — the ledger of pages removed with their source
--
-- ## Why this table exists
--
-- A page that vanished because its last owning source was retracted, and a page
-- that was never compiled, must not look identical from any surface. Before this
-- table both were simply "no `wiki.pages` row": the only surviving evidence of the
-- removal was the compile's terminal message, which is a log line rather than a
-- record -- the defect this table fixes.
--
-- ## One row per removed page, keyed by the page's own identity
--
-- The primary key is `(stack_id, page_directory, slug)`, so a page that is
-- compiled again and removed again can never accumulate two rows: the second
-- removal UPDATES the record instead of appending one. A retraction that removes
-- nothing writes nothing, so the ledger never invents a fact about a page nobody
-- removed.
--
-- ## No foreign key to `wiki.pages`, deliberately
--
-- The page row is GONE by the time this record is read, and a reference to it
-- would make the record die with the row it exists to outlive.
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

alter table wiki.removed_pages enable row level security;
alter table wiki.removed_pages force row level security;

drop policy if exists tenant_isolation on wiki.removed_pages;
create policy tenant_isolation on wiki.removed_pages
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

grant select, insert, update, delete on wiki.removed_pages to llmwiki_app;

-- ============================================================
-- wiki.page_links — the wiki topology projection: from/to, with validity
--
-- ## Why this table is NOT `wiki.pages`
--
-- `wiki.pages` has exactly ONE writer: the markdown compiler. A projection writing it
-- too would make the stored page depend on which of the two ran last -- the
-- double-writer conflict that makes the wiki dimension different from the knowledge
-- graph, and the reason the wiki half of the shadow projection needs a table of its
-- own. `wiki.pages.links` stays what it is: a rendered artefact owned by the compiler.
--
-- ## The columns carry the QUALIFIED page id
--
-- `from_page_id` and `to_page_id` hold `concepts/<slug>`, the SAME spelling
-- `wiki.curated_links.source_page_id` / `target_page_id` already carry
-- (`packages/wiki/src/dimensions/wiki/curated-links-row-store.ts:49-51`), so the two
-- link stores compare without a translation step.
--
-- ## One row per (stack, from, to), and `valid_to IS NULL` means "currently valid"
--
-- A withdrawal sets `valid_to`; a re-establishment resets `valid_from = now()` and
-- `valid_to = NULL`. So this table is the CURRENT state and not a history: the log
-- keeps the history, and a row per validity interval here would be a second copy of it,
-- leaving two authorities for one fact. Deliberate, and the decision a later reader
-- will question, so it is written down instead of inferred from the DDL.
--
-- ## Mirror
--
-- Mirrored statement for statement from `migration_wiki_page_links.sql`, which is what a
-- database that already EXISTS receives -- and that is what this file is for a fresh
-- volume. The two are compared by `test/dimensions/db-parity-migration.test.ts`, whose
-- pre-migration side is a frozen snapshot, so drift between the copies fails there.
-- ============================================================
create table if not exists wiki.page_links (
    stack_id     uuid        not null references public.stacks(id) on delete cascade,
    from_page_id text        not null,
    to_page_id   text        not null,
    valid_from   timestamptz not null default now(),
    -- NULL = currently valid. A withdrawal records the instant here; the row is never
    -- deleted, because deleting it is what would make a replay and this table disagree.
    valid_to     timestamptz null,
    primary key (stack_id, from_page_id, to_page_id),
    constraint page_links_vigencia_check check (valid_to is null or valid_to > valid_from)
);

-- Inbound traversal ("what links TO this page") is the one query the outbound primary key
-- cannot serve. It leads with `stack_id` because RLS filters on it first, so it is also
-- the tenant predicate's own index -- the counterpart of `idx_wiki_curated_links_target`.
create index if not exists idx_wiki_page_links_target
    on wiki.page_links (stack_id, to_page_id);

-- Row-level security, the wiki schema's shape: enabled AND forced, with the predicate
-- every other wiki table uses -- `nullif` on the tenant GUC so an unset or empty setting
-- matches nothing instead of raising on a malformed uuid cast. FORCE matters because the
-- table OWNER would otherwise bypass its own policy. Both halves of the policy are
-- written, so a write that moves a row to another tenant is refused rather than silently
-- accepted by an omitted `with check`.
alter table wiki.page_links enable row level security;
alter table wiki.page_links force row level security;

drop policy if exists tenant_isolation on wiki.page_links;
create policy tenant_isolation on wiki.page_links
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- The grant is not boilerplate: `migration_rls_tenancy.sql` grants on the tables that
-- existed when it ran, so a table created later has to grant for itself or the
-- application role can see it and not use it.
grant select, insert, update, delete on wiki.page_links to llmwiki_app;

-- ============================================================
-- wiki.page_nodes — the wiki topology projection: which CONCEPTS exist, with validity
--
-- ## Why there is a node table at all
--
-- Spec S1 states the topology as "que conceptos existen y que enlaces los unen": nodes AND edges.
-- `wiki.page_links` is the edge half, and an empty edge diff says nothing about a page that
-- vanished while its outgoing edges happened to be empty -- a NODE omission was as invisible as an
-- EDGE omission was before the reconciliation backstop. So the node set gets a table of its own,
-- from the same log, and is diffed with the same anti-join shape and the same population counts.
--
-- ## The column carries the QUALIFIED page id
--
-- `page_id` holds `concepts/<slug>`, the SAME spelling `wiki.page_links.from_page_id` /
-- `to_page_id` and `wiki.curated_links.source_page_id` / `target_page_id` carry, so the node and
-- edge projections of one Stack join without a translation step.
--
-- ## One row per (stack, page), and `retired_at IS NULL` means "currently a node"
--
-- A `ConceptMerged` or a `ConceptDeprecated` sets `retired_at`; a node re-declared afterwards resets
-- `declared_at` and clears `retired_at`. So this table is the CURRENT state and not a history: the
-- log keeps the history. A retired row is NEVER deleted, for the same reason a withdrawn edge keeps
-- its row: deleting it is what would make a replay and this table disagree.
--
-- ## The check constraint is what makes the zero-length rule a rule
--
-- `topology-projection.ts` SKIPS a declaration and a retirement that carry the SAME instant, because
-- "valid for no time" and "never existed" are the same fact about the topology and only one of them
-- can be written down. Without this constraint that skip would be a convention; with it, the row the
-- naive apply would build is refused loudly, exactly as `page_links_vigencia_check` refuses the edge
-- counterpart.
--
-- ## Mirror
--
-- Mirrored statement for statement from `migration_wiki_page_nodes.sql`, which is what a database
-- that already EXISTS receives -- and this file is what a fresh volume executes. The two are
-- compared by `test/dimensions/db-parity-migration.test.ts`.
-- ============================================================
create table if not exists wiki.page_nodes (
    stack_id    uuid        not null references public.stacks(id) on delete cascade,
    page_id     text        not null,
    -- The declaring event's `occurred_at`: a node's instants are the LOG's, never the fold's clock.
    declared_at timestamptz not null,
    -- NULL = currently a node of this Stack's topology.
    retired_at  timestamptz null,
    primary key (stack_id, page_id),
    constraint page_nodes_vigencia_check check (retired_at is null or retired_at > declared_at)
);

-- Row-level security, the wiki schema's shape: enabled AND forced, with the predicate every other
-- wiki table uses -- `nullif` on the tenant GUC so an unset or empty setting matches nothing
-- instead of raising on a malformed uuid cast. FORCE matters because the table OWNER would
-- otherwise bypass its own policy. Both halves of the policy are written, so a write that moves a
-- row to another tenant is refused rather than silently accepted by an omitted `with check`.
alter table wiki.page_nodes enable row level security;
alter table wiki.page_nodes force row level security;

drop policy if exists tenant_isolation on wiki.page_nodes;
create policy tenant_isolation on wiki.page_nodes
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- The grant is not boilerplate: `migration_rls_tenancy.sql` grants on the tables that existed when
-- it ran, so a table created later has to grant for itself or the application role can see it and
-- not use it.
grant select, insert, update, delete on wiki.page_nodes to llmwiki_app;
