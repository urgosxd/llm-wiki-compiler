-- ============================================================
-- AKS Reference Server Schema
-- ============================================================

create extension if not exists vector;
create extension if not exists pg_trgm;
create extension if not exists pgcrypto;

-- ============================================================
-- GROUP 1: Stacks
-- ============================================================

create table if not exists stacks (
    id uuid primary key default gen_random_uuid(),
    name text not null,
    domain text not null unique,
    description text,
    scope text not null default 'stack',
    compilation_strategy text default 'incremental',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),

    -- Inactivation, not deletion (decision 1.3). Nine tables reference `stacks(id)` with
    -- `on delete cascade`, so a physical delete silently destroys them; an inactive Stack
    -- keeps its row (and its unique `domain`) and every authority resolution refuses it by
    -- name. Mirrored by `migration_stack_active.sql`, which reaches databases that already
    -- exist -- this file is the container's init script and is all a fresh volume gets.
    active boolean not null default true,

    constraint valid_scope        check (scope in ('stack', 'workspace', 'domain')),
    constraint valid_strategy     check (compilation_strategy in ('incremental', 'global')),
    constraint valid_domain_slug  check (domain ~ '^[a-z0-9-]+$')
);

create index if not exists idx_stacks_domain on stacks(domain);

-- ============================================================
-- GROUP 2: Documents
-- ============================================================

create table if not exists stack_documents (
    id uuid primary key default gen_random_uuid(),
    stack_id uuid not null references stacks(id) on delete cascade,

    -- The original filename as uploaded.
    filename text not null,

    -- Where the file lives on disk, relative to /code/uploads/ in the container.
    -- Format: {stack_id}/{document_id}{ext}
    storage_path text not null,

    -- Size of the file in bytes.
    size_bytes integer not null,

    -- MIME type from the upload, if provided.
    content_type text,

    -- SHA-256 of the file content. This is what makes upload idempotent —
    -- uploading the same content to the same Stack returns the existing record.
    -- Maps to AKSDocument.source_hash in the spec.
    source_hash text not null,

    -- Truncation metadata. Populated when text content exceeds the
    -- extraction limit (used in Group 3). Null otherwise.
    truncated boolean not null default false,
    original_length integer,

    -- Placeholder for the Group 3 quality audit. Stored as JSONB so we
    -- can put structured audit results here later without a schema change.
    audit jsonb,

    ingested_at timestamptz not null default now(),

    -- Same content can exist in different Stacks, but only once per Stack.
    constraint unique_hash_per_stack unique (stack_id, source_hash)
);

create index if not exists idx_docs_stack on stack_documents(stack_id);
create index if not exists idx_docs_hash on stack_documents(source_hash);

-- ============================================================
-- GROUP 3: Compilation pipeline tables
-- ============================================================

-- Chunks are the unit of extraction. One document produces many chunks.
-- Each chunk has its own embedding vector for similarity retrieval.
create table if not exists document_chunks (
    id uuid primary key default gen_random_uuid(),
    document_id uuid not null references stack_documents(id) on delete cascade,
    stack_id uuid not null references stacks(id) on delete cascade,

    -- 0-based position within the document. Lets us stitch neighbor
    -- context during retrieval and re-extract specific chunks on update.
    chunk_index integer not null,

    -- The text content of the chunk.
    content text not null,

    -- SHA-256 of content. When a document is re-ingested, chunks whose
    -- hash matches the previous extraction can be skipped.
    content_hash text not null,

    -- Approximate token count. Used for retrieval budget calculations.
    token_count integer,

    -- The embedding vector. Dimension must match config.EMBEDDING_DIM.
    -- nomic-embed-text-v1.5 produces 768-dim vectors (gateway provider).
    embedding vector(768),

    -- How this chunk was produced. Informational only.
    chunker_strategy text default 'sentence',

    created_at timestamptz not null default now(),

    constraint unique_chunk_per_doc unique (document_id, chunk_index)
);

-- HNSW index for fast cosine similarity search. This is what makes
-- semantic retrieval affordable as the corpus grows.
create index if not exists idx_chunks_embedding
    on document_chunks
    using hnsw (embedding vector_cosine_ops);

-- Trigram index for text similarity scoring in the hybrid retrieval
-- path described in the AKS spec's Retrieval Quality section.
create index if not exists idx_chunks_content_trgm
    on document_chunks
    using gin (content gin_trgm_ops);

create index if not exists idx_chunks_stack on document_chunks(stack_id);


-- Entities are the compiled knowledge units. Every entity belongs to
-- exactly one Stack and has a stable UUID that survives renaming.
create table if not exists ontology_entities (
    id uuid primary key default gen_random_uuid(),
    stack_id uuid not null references stacks(id) on delete cascade,

    name text not null,
    type text not null,  -- domain-defined: Concept, Process, Role, System, ...

    -- Compiled account of this entity within the full domain. Updated
    -- as more documents contribute via consolidation.
    description text,

    -- Arbitrary key-value metadata, schema-free.
    properties jsonb default '{}'::jsonb,

    -- Extraction confidence in [0.0, 1.0]. Increases during consolidation
    -- as more sources corroborate this entity.
    confidence real not null default 0.5,

    -- Unit of graduation evidence. Defaults false for machine extraction.
    -- Flips to true on human review or approved backfeed.
    verified boolean not null default false,

    -- Most recent ingestion that mentioned or consolidated into this entity.
    -- Drives the AKS staleness signal. NOT a confidence decay — pure metadata.
    last_seen_at timestamptz not null default now(),

    -- Extraction provenance.
    extracted_at timestamptz not null default now(),
    extracted_by_model text,
    source_kind text default 'document',  -- document | connector | backfeed | manual
    pipeline text default 'llamaindex-schema-extraction',

    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),

    -- Entity names are unique within a Stack. Prevents duplicates from
    -- consolidation bugs and makes name-to-id lookups O(1).
    constraint unique_name_per_stack unique (stack_id, name)
);

create index if not exists idx_entities_stack on ontology_entities(stack_id);
create index if not exists idx_entities_type on ontology_entities(type);


-- Relationships are typed directed edges between entities. Always stored
-- by UUID, never by name, so entities can be renamed without breaking edges.
create table if not exists ontology_relationships (
    id uuid primary key default gen_random_uuid(),
    stack_id uuid not null references stacks(id) on delete cascade,

    from_entity_id uuid not null references ontology_entities(id) on delete cascade,
    to_entity_id uuid not null references ontology_entities(id) on delete cascade,

    type text not null,  -- verb phrase: requires, triggers, produces, ...
    description text,

    confidence real not null default 0.5,
    verified boolean not null default false,

    extracted_at timestamptz not null default now(),
    extracted_by_model text,
    source_kind text default 'document',
    pipeline text default 'llamaindex-schema-extraction',

    created_at timestamptz not null default now(),

    -- Same edge between same entities is unique. Re-extraction consolidates
    -- via on conflict update rather than creating duplicate rows.
    constraint unique_edge_per_stack unique (stack_id, from_entity_id, to_entity_id, type)
);

create index if not exists idx_rels_stack on ontology_relationships(stack_id);
create index if not exists idx_rels_from on ontology_relationships(from_entity_id);
create index if not exists idx_rels_to on ontology_relationships(to_entity_id);


-- Contributing-documents join table. Tracks which documents fed into
-- each entity via extraction or consolidation. Maps directly to
-- AKSEntity.contributing_documents in the spec. Powers source citations
-- on entity pages in Group 5.
create table if not exists entity_source_documents (
    entity_id uuid not null references ontology_entities(id) on delete cascade,
    document_id uuid not null references stack_documents(id) on delete restrict,
    stack_id uuid not null references stacks(id) on delete cascade,
    contributed_at timestamptz not null default now(),
    primary key (entity_id, document_id)
);

create index if not exists idx_esd_entity on entity_source_documents(entity_id);
create index if not exists idx_esd_doc on entity_source_documents(document_id);

-- ============================================================
-- GROUP 5: Entity Pages
-- ============================================================

-- Cached entity pages. Pages are generated on demand from the compiled
-- graph and cached here. The graph_version field is a hash of the entity's
-- data and its relationships at generation time. When the underlying graph
-- changes, the hash changes, and the cache is implicitly invalidated.
create table if not exists entity_pages (
    entity_id uuid primary key references ontology_entities(id) on delete cascade,
    stack_id uuid not null references stacks(id) on delete cascade,
    entity_name text not null,
    markdown text not null,
    graph_version text not null,
    source_type text not null default 'compiled',
    generated_at timestamptz not null default now(),
    generated_by_model text
);

create index if not exists idx_pages_stack on entity_pages(stack_id);

alter table stacks add column if not exists synthesize_descriptions boolean not null default false;

-- ------------------------------------------------------------
-- Ontology, per Stack (nullable, and that is load-bearing)
-- ------------------------------------------------------------
-- A Stack's ontology is the declaration that constrains extraction: entity types,
-- relationship types, and the IS-A hierarchy between them.
--
-- NULL IS MEANINGFUL, NOT "EMPTY". `ontology is null` is the ORACLE's behaviour:
-- advertise the default type hints and accept whatever the model emits. That is
-- what every existing Stack does today, so a nullable column means existing rows
-- keep working with no backfill. A NOT NULL column with a `{}` default would
-- silently switch every existing Stack into enforcement mode and start rejecting
-- triplets it currently accepts.
--
-- ONE COLUMN, NOT A TABLE. The document is read and written whole, and an entity
-- type and the subtypes referencing it are only meaningful together; a half-applied
-- edit would leave a hierarchy pointing at types that no longer exist. A jsonb
-- column makes the write atomic. A `stack_entity_types` table would spread that
-- invariant across rows with no natural transaction boundary.
--
-- THE CHECK VALIDATES SHAPE ONLY. Cycles, undeclared parents and duplicate types
-- are enforced by `validateOntology` at load time, where the error can name the
-- offending type. Duplicating those rules in SQL would name nothing useful and the
-- two implementations would drift.
alter table stacks
    add column if not exists ontology jsonb;

alter table stacks
    drop constraint if exists valid_ontology_is_object;

alter table stacks
    add constraint valid_ontology_is_object
    check (ontology is null or jsonb_typeof(ontology) = 'object');

-- ============================================================
-- GROUP 6: Backfeed Queue
-- ============================================================
-- Pending and processed backfeed items. Each item is a proposed
-- change to the ontology — an entity to add or update, a relationship
-- to add, a description revision. Items live here until a human
-- approves or rejects them.

create table if not exists backfeed_queue (
    id uuid primary key default gen_random_uuid(),
    stack_id uuid not null references stacks(id) on delete cascade,

    -- Where did this item come from?
    --   run    - produced by an agent run over the Stack
    --   direct - submitted directly by a human or non-agent process
    origin text not null,

    -- What was the trigger that produced this?
    --   manual - a human explicitly flagged something
    --   auto   - an agent runtime auto-flagged based on confidence/policy
    --   api    - submitted programmatically (CI, webhook, etc.)
    trigger_type text not null default 'manual',

    -- The proposed change. Stored as JSONB so we can carry whatever
    -- shape the proposal needs without schema changes.
    --
    -- Expected shape:
    --   {
    --     "entities": [
    --       { "name": "...", "type": "...", "description": "...", "confidence": 0.8 }
    --     ],
    --     "relationships": [
    --       { "from": "...", "to": "...", "type": "...", "description": "...", "confidence": 0.8 }
    --     ]
    --   }
    --
    -- Either entities or relationships (or both) may be present.
    proposal jsonb not null,

    -- Optional human-readable note explaining why this was flagged
    note text,

    -- Optional metadata: agent run id, document reference, user id, etc.
    -- Stored as JSONB so callers can pass arbitrary context.
    metadata jsonb default '{}'::jsonb,

    -- Lifecycle
    status text not null default 'pending',  -- pending | approved | rejected
    reviewed_at timestamptz,
    reviewed_by text,                          -- who approved/rejected (string ID, optional)
    review_note text,

    created_at timestamptz not null default now(),

    constraint valid_origin       check (origin in ('run', 'direct')),
    constraint valid_trigger_type check (trigger_type in ('manual', 'auto', 'api')),
    constraint valid_status       check (status in ('pending', 'approved', 'rejected'))
);

create index if not exists idx_backfeed_stack on backfeed_queue(stack_id);
create index if not exists idx_backfeed_status on backfeed_queue(status);
create index if not exists idx_backfeed_created on backfeed_queue(created_at desc);

-- There is deliberately no `ingest_outbox` table. Cross-dimension atomicity comes
-- from the single transaction in `src/dimensions/coordinator.ts`, so the table was
-- dropped rather than kept: it was written inside that transaction (a rollback
-- erased it), its reconciler's outcome was discarded by the only caller, and it
-- stored a full copy of every document and body. A database created before the
-- drop is converted by `migration_drop_ingest_outbox.sql`, which is destructive and
-- is applied by an operator, never by this file.

-- ============================================================
-- GROUP 7: Open classification (entities, relationships, evidence)
-- ============================================================
-- MIRRORED FROM `migration_open_kg_classification.sql`, in the same idempotent form
-- and with the same effect. That file is the upgrade an operator runs on a live
-- database; this one is the clean-install path, which additionally has to be safe
-- when `scripts/apply-schemas.sh` replays it against a database that already has
-- rows (the `create table if not exists` bodies above are no-ops there, so every
-- new column arrives through the ALTERs below and the backfill still has to run
-- before `identity_key` can become NOT NULL).
--
-- Column meanings are documented in full in the migration file. In one line each:
--   classification_state  classified | free_no_match | free_uncertain | pending | failed; NULL = never decided
--   canonical_type        the catalog type, set only when classification_state = 'classified'
--   proposed_type         what the extractor proposed, kept so a later catalog can be compared to it
--   support_state         whether the quoted evidence backs the claim: supported | unsupported | uncertain
--   predicate             the immutable original relation predicate (never normalized away)
--   compatibility         compatible | conflict | indeterminate; NULL = not evaluated
--   jev_*                 raw classifier output with its original meaning; never folded into `confidence`
--   identity_key          what makes two rows the same thing, as opposed to the same spelling

-- The per-Stack catalog: NULL means "no catalog of its own", so the Stack falls back
-- to the legacy `ontology` column and the documented default catalog.
alter table stacks add column if not exists type_catalog jsonb;
alter table stacks add column if not exists catalog_version text;
alter table stacks drop constraint if exists valid_type_catalog_is_object;
alter table stacks add constraint valid_type_catalog_is_object
    check (type_catalog is null or jsonb_typeof(type_catalog) = 'object');

-- Entity classification, provenance and identity.
alter table ontology_entities add column if not exists classification_state text;
alter table ontology_entities add column if not exists canonical_type text;
alter table ontology_entities add column if not exists proposed_type text;
alter table ontology_entities add column if not exists support_state text;
alter table ontology_entities add column if not exists jev_choice text;
alter table ontology_entities add column if not exists jev_confidence real;
alter table ontology_entities add column if not exists jev_top_probability real;
alter table ontology_entities add column if not exists jev_model text;
alter table ontology_entities add column if not exists jev_classified_at timestamptz;
alter table ontology_entities add column if not exists catalog_version text;
alter table ontology_entities add column if not exists classifier_version text;
alter table ontology_entities add column if not exists classification_updated_at timestamptz;
alter table ontology_entities add column if not exists identity_key text;

-- Ontology verdict, deliberately NOT `classification_state` above: that column is the
-- catalog-match vocabulary (`classified | free_no_match | ...`) and `persist-classification.ts`
-- UPDATEs it after insert, so a verdict written there would be overwritten rather than kept.
-- `accepted` is the default because every row that exists before this change WAS accepted by
-- the ontology; `offending_type` keeps the type the classifier refused, so the reason survives
-- onto the row instead of being reduced to a boolean. Full meanings: `migration_kg_ontology_verdict.sql`.
alter table ontology_entities add column if not exists ontology_verdict text not null default 'accepted';
alter table ontology_entities add column if not exists ontology_rejection_reason text;
alter table ontology_entities add column if not exists ontology_offending_type text;

-- Relationship classification, provenance and identity.
alter table ontology_relationships add column if not exists predicate text;
alter table ontology_relationships add column if not exists canonical_type text;
alter table ontology_relationships add column if not exists classification_state text;
alter table ontology_relationships add column if not exists support_state text;
alter table ontology_relationships add column if not exists compatibility text;
alter table ontology_relationships add column if not exists jev_choice text;
alter table ontology_relationships add column if not exists jev_confidence real;
alter table ontology_relationships add column if not exists jev_top_probability real;
alter table ontology_relationships add column if not exists jev_model text;
alter table ontology_relationships add column if not exists jev_classified_at timestamptz;
alter table ontology_relationships add column if not exists catalog_version text;
alter table ontology_relationships add column if not exists classifier_version text;
alter table ontology_relationships add column if not exists classification_updated_at timestamptz;
alter table ontology_relationships add column if not exists identity_key text;

-- Same verdict axis as the entity block above, on the edge's own row.
alter table ontology_relationships add column if not exists ontology_verdict text not null default 'accepted';
alter table ontology_relationships add column if not exists ontology_rejection_reason text;
alter table ontology_relationships add column if not exists ontology_offending_type text;

-- Claim force columns. They are declared HERE, above the identity backfill, because that
-- backfill partitions by them; their constraints stay with the force block further down.
alter table ontology_relationships add column if not exists polarity text;
alter table ontology_relationships add column if not exists modality text;

-- Backfill: state what is already true, invent nothing. Existing rows were accepted
-- with a type label and no evidence judgement was ever made about them, so they are
-- `classified` with `support_state = 'uncertain'` -- never `supported`, which would
-- fabricate a judgement. `verified`, `confidence`, `properties`, `source_kind` and
-- `pipeline` are read but never written here.
--
-- These UPDATEs are the ONE place this file writes an identity key, and they must stay ABOVE
-- the `identity_key_is_fixed` guard further down: the guard refuses every UPDATE that changes a
-- key, and it is created after them on purpose, so the backfill of a database that predates the
-- column is not refused by the rule the backfill itself established. On a database that already
-- has the column they match NO rows: each partition is exactly the column set of the unique
-- constraint that governs it, so a row the constraint admits is ALONE in its partition and no
-- `position > 1` row exists to rewrite — `(stack_id, identity_key)` for entities, and
-- `unique_edge_identity_per_stack` `(stack_id, from_entity_id, to_entity_id, identity_key,
-- polarity, modality)` for relationships. Note a force-differing pair (opposite polarity or
-- modality) SHARES `identity_key` by design, because the key is predicate-only, so polarity and
-- modality ARE part of the relationships partition: that is what keeps the pair from being read
-- as a collision and rewritten.
update ontology_entities set identity_key = lower(name) where identity_key is null;
update ontology_relationships set predicate = type where predicate is null;
update ontology_relationships set identity_key = lower(predicate) where identity_key is null;

-- Case variants (`Gateway`, `gateway`) are distinct rows under `unique (stack_id, name)`
-- but collapse onto one identity key. They are kept APART, never merged: the later row
-- of a deterministic order gets a suffix from its own UUID, stable across re-runs.
update ontology_entities as e set identity_key = e.identity_key || '#' || e.id::text
from (select id from (select id, row_number() over (
        partition by stack_id, identity_key order by created_at, id) as position
    from ontology_entities) ranked where ranked.position > 1) collided
where e.id = collided.id;

update ontology_relationships as r set identity_key = r.identity_key || '#' || r.id::text
from (select id from (select id, row_number() over (
        partition by stack_id, from_entity_id, to_entity_id, identity_key, polarity, modality
        order by created_at, id) as position
    from ontology_relationships) ranked where ranked.position > 1) collided
where r.id = collided.id;

update ontology_entities set classification_state = 'classified', canonical_type = type,
    proposed_type = type, support_state = 'uncertain', classification_updated_at = now()
where classification_state is null;
update ontology_relationships set classification_state = 'classified',
    canonical_type = type, support_state = 'uncertain', classification_updated_at = now()
where classification_state is null;

-- State constraints. `drop ... if exists` then `add` is the idempotent pair this file
-- already uses for `valid_ontology_is_object`; Postgres has no `add constraint if not exists`.
alter table ontology_entities drop constraint if exists valid_entity_classification_state;
alter table ontology_entities add constraint valid_entity_classification_state
    check (classification_state is null or classification_state in
        ('classified', 'free_no_match', 'free_uncertain', 'pending', 'failed'));
alter table ontology_entities drop constraint if exists valid_entity_support_state;
alter table ontology_entities add constraint valid_entity_support_state
    check (support_state is null or support_state in ('supported', 'unsupported', 'uncertain'));
-- A canonical type without `classified` would be a label no classifier returned.
alter table ontology_entities drop constraint if exists canonical_type_requires_classified;
alter table ontology_entities add constraint canonical_type_requires_classified
    check (canonical_type is null or classification_state = 'classified');

-- The ontology verdict is a closed two-class vocabulary, and its reason is one of the four
-- the classifier can return. The third check is the one that keeps the pair honest: a
-- rejected row ALWAYS carries its reason and an accepted row NEVER does, so "rejected with
-- no reason" is unrepresentable rather than merely discouraged. Existing rows are
-- `accepted` with a NULL reason, which is exactly the state it admits.
alter table ontology_entities drop constraint if exists valid_entity_ontology_verdict;
alter table ontology_entities add constraint valid_entity_ontology_verdict
    check (ontology_verdict in ('accepted', 'rejected'));
alter table ontology_entities drop constraint if exists valid_entity_ontology_rejection_reason;
alter table ontology_entities add constraint valid_entity_ontology_rejection_reason
    check (ontology_rejection_reason is null or ontology_rejection_reason in
        ('UNKNOWN_ENTITY_TYPE', 'UNKNOWN_RELATIONSHIP_TYPE', 'SUBJECT_TYPE_NOT_IN_DOMAIN',
         'OBJECT_TYPE_NOT_IN_RANGE'));
alter table ontology_entities drop constraint if exists ontology_rejection_reason_requires_rejected;
alter table ontology_entities add constraint ontology_rejection_reason_requires_rejected
    check ((ontology_verdict = 'rejected') = (ontology_rejection_reason is not null));

alter table ontology_relationships drop constraint if exists valid_relationship_classification_state;
alter table ontology_relationships add constraint valid_relationship_classification_state
    check (classification_state is null or classification_state in
        ('classified', 'free_no_match', 'free_uncertain', 'pending', 'failed'));
alter table ontology_relationships drop constraint if exists valid_relationship_support_state;
alter table ontology_relationships add constraint valid_relationship_support_state
    check (support_state is null or support_state in ('supported', 'unsupported', 'uncertain'));
alter table ontology_relationships drop constraint if exists valid_relationship_compatibility;
alter table ontology_relationships add constraint valid_relationship_compatibility
    check (compatibility is null or compatibility in ('compatible', 'conflict', 'indeterminate'));
alter table ontology_relationships drop constraint if exists canonical_type_requires_classified;
alter table ontology_relationships add constraint canonical_type_requires_classified
    check (canonical_type is null or classification_state = 'classified');

-- The same three checks on the edge's row; see the entity block above for why the pair
-- is enforced as an equivalence rather than as two independent conditions.
alter table ontology_relationships drop constraint if exists valid_relationship_ontology_verdict;
alter table ontology_relationships add constraint valid_relationship_ontology_verdict
    check (ontology_verdict in ('accepted', 'rejected'));
alter table ontology_relationships drop constraint if exists valid_relationship_ontology_rejection_reason;
alter table ontology_relationships add constraint valid_relationship_ontology_rejection_reason
    check (ontology_rejection_reason is null or ontology_rejection_reason in
        ('UNKNOWN_ENTITY_TYPE', 'UNKNOWN_RELATIONSHIP_TYPE', 'SUBJECT_TYPE_NOT_IN_DOMAIN',
         'OBJECT_TYPE_NOT_IN_RANGE'));
alter table ontology_relationships drop constraint if exists ontology_rejection_reason_requires_rejected;
alter table ontology_relationships add constraint ontology_rejection_reason_requires_rejected
    check ((ontology_verdict = 'rejected') = (ontology_rejection_reason is not null));

-- Identity instead of spelling: `unique (stack_id, name)` merged homonyms, so the
-- identity key replaces it. The plain `(stack_id, name)` index keeps the `lower(name)`
-- lookups the read paths perform fast.
alter table ontology_entities drop constraint if exists unique_name_per_stack;
alter table ontology_entities drop constraint if exists unique_identity_per_stack;
alter table ontology_entities add constraint unique_identity_per_stack
    unique (stack_id, identity_key);
create index if not exists idx_entities_stack_name on ontology_entities (stack_id, name);

-- The verdict is read as a filter, never as prose: every graph read that can narrow by class
-- asks `where stack_id = ? and ontology_verdict = ?`, so the pair is the index. Without it the
-- filter would be correct and still scan the whole Stack's rows.
create index if not exists idx_entities_ontology_verdict
    on ontology_entities (stack_id, ontology_verdict);
create index if not exists idx_rels_ontology_verdict
    on ontology_relationships (stack_id, ontology_verdict);

-- `unique_edge_identity_per_stack` is NOT restated here in its pre-force four-column form:
-- re-adding `unique (stack_id, from_entity_id, to_entity_id, identity_key)` fails on any database
-- holding an opposite-polarity pair of one triple, which is a legal shape. Its one statement is
-- the force-aware version at the end of the block below, whose window is the same six columns the
-- identity backfill partitions by.

-- Claim force: the polarity and modality one stored assertion states, so "requires X" and
-- "does not require X" can both exist for the same object instead of being two positive
-- assertions about two objects. Mirrored from `db/migration_relationship_polarity.sql`, which
-- carries the full reasoning, the O1 ruling and the `on conflict` consequence; this block is the
-- fresh-volume copy and must stay identical in effect.
--
-- NULL is not an unknown value here, it is the absence of a stated force: a row that predates the
-- columns asserts exactly what it asserted before (`positive` / `asserted`). The two columns
-- themselves are added above, before the identity backfill that partitions by them.

alter table ontology_relationships drop constraint if exists valid_relationship_polarity;
alter table ontology_relationships add constraint valid_relationship_polarity
    check (polarity is null or polarity in ('positive', 'negative'));

alter table ontology_relationships drop constraint if exists valid_relationship_modality;
alter table ontology_relationships add constraint valid_relationship_modality
    check (modality is null or modality in ('asserted', 'possible', 'required', 'prohibited'));

-- The force joins both uniqueness rules. `unique_edge_per_stack` alone would keep collapsing the
-- denial onto its affirmation, and `unique_edge_identity_per_stack` would keep doing it through
-- the predicate-only identity key. `nulls not distinct` is what keeps one row per identity for a
-- row that states no force, since PostgreSQL otherwise treats two NULLs as distinct.
alter table ontology_relationships drop constraint if exists unique_edge_per_stack;
alter table ontology_relationships add constraint unique_edge_per_stack
    unique nulls not distinct (stack_id, from_entity_id, to_entity_id, type, polarity, modality);

alter table ontology_relationships drop constraint if exists unique_edge_identity_per_stack;
alter table ontology_relationships add constraint unique_edge_identity_per_stack
    unique nulls not distinct (stack_id, from_entity_id, to_entity_id, identity_key, polarity, modality);

-- `identity_key` is NOT NULL so no row can exist without an identity, and it is DERIVED ONCE:
-- at declaration of the row, never from a value that can move afterwards.
--
-- ## Why the derivation is no longer the trigger's to perform on UPDATE
--
-- These triggers used to fire `on update of name, identity_key` as well, and to write
-- `lower(btrim(name))` whenever the key was null or blank. That made identity a function of the
-- CURRENT spelling: one ordinary statement -- `set name = ..., identity_key = null` -- rewrote the
-- key from the new name while the row kept its `id`, so the same subject silently changed what it
-- IS. Nothing in the graph looked wrong, and it is fatal to the feature that makes `graph_events`
-- the source of truth, because a stream key IS the identity: that write forks the subject's history
-- in two, filing everything after it under a stream nobody had appended to.
--
-- So the trigger fires on INSERT only. On the command path the key is supplied by
-- `deriveIdentityKey` (`ts/src/core/identity/key.ts`), which writes the same `lower(btrim(name))`
-- byte for byte; the trigger stays for the callers that list their columns and do not name the key
-- -- every INSERT in this repository, the backfeed insert, and the test fixtures that seed rows
-- directly -- so no writer loses its identity by omission.
--
-- The triggers also fill `proposed_type` / `predicate` when absent, because for a writer that
-- predates the classifier the stored `type` IS the proposal and the original predicate, and
-- `predicate` is immutable so a later normalization must not erase what was asserted.
create or replace function kg_entity_identity_key() returns trigger
language plpgsql as $$
begin
    if new.proposed_type is null then new.proposed_type := new.type; end if;
    if new.identity_key is null or btrim(new.identity_key) = '' then
        new.identity_key := lower(btrim(new.name));
    end if;
    return new;
end
$$;

create or replace function kg_relationship_identity_key() returns trigger
language plpgsql as $$
begin
    if new.predicate is null then new.predicate := new.type; end if;
    if new.identity_key is null or btrim(new.identity_key) = '' then
        new.identity_key := lower(btrim(new.predicate));
    end if;
    return new;
end
$$;

drop trigger if exists fill_identity_key on ontology_entities;
create trigger fill_identity_key before insert
    on ontology_entities for each row execute function kg_entity_identity_key();
drop trigger if exists fill_identity_key on ontology_relationships;
create trigger fill_identity_key before insert
    on ontology_relationships for each row execute function kg_relationship_identity_key();

-- ## The guard: an identity key is fixed at declaration
--
-- With derivation gone from UPDATE, a writer that clears the key on the way to a rename would be
-- refused by `not null` and derive nothing -- but that is a constraint's accident, not a rule, and
-- a writer that reached it would learn only that the column cannot be null. The identity is fixed at
-- DECLARATION, so the rule is stated: an UPDATE may not change `identity_key`, and the refusal
-- names the rule so the writer is told it cannot rather than left to guess. Silently keeping the
-- old key would be worse still: the writer would believe it renamed an identity.
--
-- The predicate is `is distinct from`, deliberately exact. Plenty of writers in this repository set
-- the whole row, key included, to the value it already holds (`do update set` fragments, the
-- reclassify path, the test fixtures that rewrite a row); refusing those would turn the guard into
-- something every writer has to work around. Only an actual CHANGE is refused.
--
-- `before update of identity_key` rather than a plain `before update`: the guard then fires exactly
-- on the statements that write the column, and a confidence bump or a `retired_at` mark -- both hot
-- paths -- pays nothing. That is complete rather than merely cheap, because a value can only move if
-- the statement names the column: the two triggers above are INSERT-only now, and no other function
-- in this file assigns `new.identity_key`.
create or replace function kg_identity_key_is_fixed() returns trigger
language plpgsql as $$
begin
    if new.identity_key is distinct from old.identity_key then
        raise exception 'refusing to change identity_key on %: identity is fixed at declaration, '
            'so the key for row % stays % and does not become %; declare a new identity instead of '
            'rewriting this one, which would fork the subject''s event stream',
            tg_table_name, old.id, old.identity_key, new.identity_key;
    end if;
    return new;
end
$$;

drop trigger if exists identity_key_is_fixed on ontology_entities;
create trigger identity_key_is_fixed before update of identity_key
    on ontology_entities for each row execute function kg_identity_key_is_fixed();
drop trigger if exists identity_key_is_fixed on ontology_relationships;
create trigger identity_key_is_fixed before update of identity_key
    on ontology_relationships for each row execute function kg_identity_key_is_fixed();

alter table ontology_entities alter column identity_key set not null;
alter table ontology_relationships alter column identity_key set not null;

-- Per-candidate provenance. One row per (candidate, source span): the same claim is
-- usually stated in several places and corroboration must survive a re-ingest. A
-- candidate is judged BEFORE it has a UUID, so `candidate_ref` is the run-scoped
-- identifier the pipeline assigned, not a foreign key. `evidence_kind` keeps two
-- different facts apart: a quote that exists in the source is not an evaluation that
-- the quote supports the claim.
create table if not exists kg_evidence (
    id uuid primary key default gen_random_uuid(),
    stack_id uuid not null references stacks(id) on delete cascade,
    candidate_kind text not null,
    candidate_ref text not null,
    document_id uuid not null references stack_documents(id) on delete cascade,
    chunk_id uuid references document_chunks(id) on delete cascade,
    chunk_index integer,
    evidence_text text not null,
    char_start integer,
    char_end integer,
    normalized_match boolean not null default false,
    evidence_kind text not null default 'textual',
    model text,
    pipeline_version text,
    catalog_version text,
    created_at timestamptz not null default now(),
    constraint valid_evidence_candidate_kind check (candidate_kind in ('entity', 'relationship')),
    constraint valid_evidence_kind check (evidence_kind in ('textual', 'semantic')),
    constraint valid_evidence_offsets check (
        (char_start is null and char_end is null)
        or (char_start is not null and char_end is not null and char_start >= 0 and char_end > char_start))
);
create index if not exists idx_evidence_candidate
    on kg_evidence (stack_id, candidate_kind, candidate_ref);
create index if not exists idx_evidence_document on kg_evidence (document_id);
create index if not exists idx_evidence_chunk on kg_evidence (chunk_id);

-- Append-only classification history: what the row was, what it became, which catalog
-- and classifier version decided it, and why. The JEV columns repeat here on purpose;
-- reading the current row would only ever show the LATEST answer.
create table if not exists kg_classification_log (
    id uuid primary key default gen_random_uuid(),
    stack_id uuid not null references stacks(id) on delete cascade,
    candidate_kind text not null,
    candidate_ref text not null,
    previous_state text,
    new_state text not null,
    previous_canonical_type text,
    new_canonical_type text,
    jev_choice text,
    jev_confidence real,
    jev_top_probability real,
    jev_model text,
    catalog_version text,
    classifier_version text,
    reason text,
    created_at timestamptz not null default now(),
    constraint valid_log_candidate_kind check (candidate_kind in ('entity', 'relationship')),
    constraint valid_log_new_state check (new_state in
        ('classified', 'free_no_match', 'free_uncertain', 'pending', 'failed')),
    constraint valid_log_previous_state check (previous_state is null or previous_state in
        ('classified', 'free_no_match', 'free_uncertain', 'pending', 'failed'))
);
create index if not exists idx_classification_log_candidate
    on kg_classification_log (stack_id, candidate_kind, candidate_ref, created_at desc);

-- Tenancy for the two tables created above: `migration_rls_tenancy.sql` lists the
-- tables that existed when it was written, so their DDL and their policy travel
-- together here, with the same uniform `stack_id` predicate that file uses.
alter table kg_evidence enable row level security;
alter table kg_evidence force row level security;
alter table kg_classification_log enable row level security;
alter table kg_classification_log force row level security;
drop policy if exists tenant_isolation on kg_evidence;
create policy tenant_isolation on kg_evidence
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);
drop policy if exists tenant_isolation on kg_classification_log;
create policy tenant_isolation on kg_classification_log
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- ============================================================
-- GROUP 11: Claim supersession
-- ============================================================

-- A confirmed contradiction retires a claim; it never deletes one. `superseded_at` non-null
-- means the row was superseded at that instant and null means it is current, so one timestamp
-- is the single source of truth for "current" and no second flag can disagree with it.
-- A superseded row is KEPT, so as-of queries and history recovery stay possible:
-- `superseded_by` names what superseded it (an opaque reference, deliberately NOT a foreign
-- key) and `superseded_reason` records why. Supersession is not `verified`: flipping that flag
-- changes `?verified_only=true` export membership, so it is neither supersession nor
-- reversible. Nullable with no default, which makes every `add column` below a catalog-only
-- change that rewrites no row.
alter table stack_documents add column if not exists superseded_at timestamptz;
alter table stack_documents add column if not exists superseded_by text;
alter table stack_documents add column if not exists superseded_reason text;
alter table ontology_relationships add column if not exists superseded_at timestamptz;
alter table ontology_relationships add column if not exists superseded_by text;
alter table ontology_relationships add column if not exists superseded_reason text;

-- Serve the current-row filter and as-of reads. Neither is unique: the writer addresses one
-- live row per `storage_path` by ordering, and a uniqueness rule here would still reject the
-- two-row residue older stacks hold before anything was superseded.
create index if not exists idx_docs_current on stack_documents (stack_id, storage_path) where superseded_at is null;
create index if not exists idx_rels_current on ontology_relationships (stack_id) where superseded_at is null;

-- ============================================================
-- GROUP 11, second axis: source retirement
-- ============================================================

-- A mark on the same rows as the supersession pair above, for a DIFFERENT axis, which is
-- why it is a second column and not a re-meaning of the first: supersession retires a CLAIM
-- after a confirmed contradiction, while `retired_at` says the SOURCE that supported the row
-- stopped supporting it. `retired_at` non-null means the row was retired at that instant and
-- null means LIVE, so one timestamp is the single source of truth and no second flag can
-- disagree with it -- which is why there is no `retired` boolean (a mark carrying a time
-- tells an operator WHEN). The deciding predicate is `retired_at is null` and nothing else.
-- There is no `retired_reason`: `superseded_reason` exists because a contradiction has a
-- finding to point at, while a retirement's cause is a source identity the retraction already
-- records in its own row (`wiki.source_documents`). Like `superseded_by`, the mark names no
-- source: it is deliberately not a foreign key. A retired row is KEPT, which is what lets a
-- returning source clear the mark through the row's ordinary write path. Nullable with no
-- default, so each `add column` below is a catalog-only change that rewrites no row.
-- Mirrors `migration_kg_retirement.sql`.
alter table ontology_entities add column if not exists retired_at timestamptz;
alter table ontology_relationships add column if not exists retired_at timestamptz;

-- The two marks are indexed differently ON PURPOSE, and the difference is the reason this
-- block exists. `packages/wiki/src/dimensions/wiki/schema.sql:329-333` records that no index
-- carries the wiki's own mark: every read of `wiki.source_documents.retracted_at` filters by
-- the PRIMARY KEY, so a partial index over `retracted_at is null` would be maintained on
-- every ingest for a predicate the primary key already answers. THE KG'S READS ARE NOT LIKE
-- THAT: they scan whole tables by `stack_id`, so the wiki's no-index choice is not
-- transferable, and these two partial indexes are the opposite decision for a measured
-- reason rather than for symmetry. Same style as `idx_rels_current` above -- partial on the
-- live predicate, NOT unique.
create index if not exists idx_entities_live on ontology_entities (stack_id) where retired_at is null;
create index if not exists idx_rels_live on ontology_relationships (stack_id) where retired_at is null;

-- ============================================================
-- GROUP 12: Finding acceptances
-- ============================================================

-- A human's "this finding is fine" decision, kept so the next compilation does not report it
-- again. The key is `(stack_id, finding_id)`, NEVER `finding_id` alone: the acceptance is
-- Stack-scoped even though a finding id's derivation may or may not carry the Stack, so two
-- Stacks that happen to share a finding cannot silence each other.
--
-- There is deliberately no `verified` column. Flipping that flag changes `?verified_only=true`
-- export membership AND permanently pushes the row into `refused_verified`, which is a different
-- decision about a different question; an acceptance must stay reversible and must never touch
-- export membership.
create table if not exists kg_finding_acceptances (
    stack_id uuid not null references stacks(id) on delete cascade,
    finding_id text not null,
    rule text not null,
    accepted_at timestamptz not null default now(),
    primary key (stack_id, finding_id)
);

-- The report reads a Stack's decisions back by rule — "is a DIFFERENT finding of this rule
-- still reported?" — so the pair is the index. Without it that read is correct and scans the
-- Stack's whole decision list on every lint pass.
create index if not exists idx_kg_finding_acceptances_rule
    on kg_finding_acceptances (stack_id, rule);

-- ------------------------------------------------------------
-- Tenancy for the table above
-- ------------------------------------------------------------
-- `migration_rls_tenancy.sql` lists the tables that existed when it was written, so this one
-- would otherwise be the only `stack_id`-keyed relation in the schema with no policy — and
-- `test/dimensions/kg-rls-tenant-catalog.test.ts` derives its population from the catalog, so
-- an ungoverned tenant table is a failure there rather than a smaller loop.
--
-- The DDL and the policy travel together here, in the one file a per-run database replays: the
-- predicates are the same uniform `stack_id` form `migration_rls_tenancy.sql` uses, and FORCE
-- matters because the application connects as the table OWNER in some deployments, where a
-- policy that did not bind the owner would govern nothing. A missing binding fails CLOSED —
-- `nullif(..., '')` turns both an unset GUC and a RESET empty string into NULL, which matches
-- no row — so the store must bind `app.stack_id` before it writes or reads (see
-- `packages/llmwiki-kg/ts/src/core/lint/finding-acceptances.ts`).
alter table kg_finding_acceptances enable row level security;
alter table kg_finding_acceptances force row level security;

drop policy if exists tenant_isolation on kg_finding_acceptances;
create policy tenant_isolation on kg_finding_acceptances
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- ============================================================
-- GROUP 13: Contradiction registry
-- ============================================================
-- MIRRORED FROM `migration_contradiction_registry.sql`, in the same idempotent form and with
-- the same effect. That file is the upgrade an existing database runs; this one is the
-- container's init script, which is all a fresh volume gets. Column meanings, the S3 state
-- mapping, the cascade-versus-restrict reasoning and the tenancy rationale are documented in
-- full in the migration file; the short version of the three decisions that are easy to
-- "simplify" into a defect:
--
--   cascade on STACK teardown, restrict on case history
--       `stack_id` references cascade like every other tenant row, so physically removing a
--       Stack still works. "A case is never deleted" constrains the registry API, not tenant
--       deletion, and it is made structural by `on delete restrict` on the two child tables:
--       a case that has any history cannot be deleted from any connection.
--
--   the case key is unique PER STACK
--       `unique (stack_id, contradiction_key)`, never a global unique on the key alone. Two
--       Stacks holding the same claim identities hold two different disagreements; a global
--       key would let one Stack's acceptance silence the other's identical finding, silently.
--
--   states are stored lower snake_case
--       detected | under_review | resolved | unresolved | false_positive | reopened, which is
--       S3's `Detected` / `Under Review` / `Resolved` / `unresolved` / `false positive` /
--       `reopened`. The display forms belong to the API; the check is on the storage form.

create table if not exists contradiction_cases (
    id uuid primary key default gen_random_uuid(),
    stack_id uuid not null references stacks(id) on delete cascade,
    contradiction_key text not null,
    state text not null default 'detected',
    classification text not null,
    confidence real not null,
    claim_a_id text not null,
    claim_b_id text not null,
    detected_at timestamptz not null default now(),
    -- Defaulted here and updated BY THE STORE, not by a trigger: T3 sets it explicitly on every
    -- transition, so the case's timestamp and its transition row are written in one statement.
    updated_at timestamptz not null default now(),
    constraint valid_case_state check (state in
        ('detected', 'under_review', 'resolved', 'unresolved', 'false_positive', 'reopened')),
    constraint unique_case_per_stack unique (stack_id, contradiction_key),
    -- The reference target for a child that also stores the tenant: an acceptance carries its
    -- own `stack_id`, and this is what lets the database refuse one whose tenant disagrees with
    -- its case's tenant. Redundant with the primary key as a uniqueness rule, and deliberate.
    constraint unique_case_id_per_stack unique (id, stack_id)
);

create index if not exists idx_cases_stack_state on contradiction_cases (stack_id, state);

-- The pair lookup: "every case whose claim is edge X". `stack_id` leads, as on
-- `idx_assessment_cache_claim_a` / `idx_assessment_cache_claim_b` below, because every read of this
-- registry is already scoped to one Stack. The predicate these serve is TEXT equality against the
-- rendered uuid -- `claim_a_id = ontology_relationships.id::text` -- never a cast on the indexed
-- column: a cast there is non-sargable, so no btree index could serve it, and it throws on a stored
-- value that is not a valid uuid. Additive on purpose: `idx_cases_stack_state` stays, because
-- replacing it would charge this feature's indexes to every `(stack_id, state)` read.
-- Mirrors `migration_contradiction_case_claim_indexes.sql`; keep both in step.
create index if not exists idx_cases_claim_a on contradiction_cases (stack_id, claim_a_id);
create index if not exists idx_cases_claim_b on contradiction_cases (stack_id, claim_b_id);

create table if not exists contradiction_case_transitions (
    id uuid primary key default gen_random_uuid(),
    case_id uuid not null references contradiction_cases(id) on delete restrict,
    from_state text,
    to_state text not null,
    reason text not null,
    recorded_at timestamptz not null default now(),
    constraint valid_transition_from_state check (from_state is null or from_state in
        ('detected', 'under_review', 'resolved', 'unresolved', 'false_positive', 'reopened')),
    constraint valid_transition_to_state check (to_state in
        ('detected', 'under_review', 'resolved', 'unresolved', 'false_positive', 'reopened')),
    constraint transition_reason_not_blank check (btrim(reason) <> '')
);

create index if not exists idx_case_transitions_case
    on contradiction_case_transitions (case_id, recorded_at desc);

create table if not exists contradiction_acceptances (
    id uuid primary key default gen_random_uuid(),
    case_id uuid not null,
    stack_id uuid not null references stacks(id) on delete cascade,
    evidence_ids jsonb not null,
    evidence_fingerprint text not null,
    accepted_at timestamptz not null default now(),
    constraint valid_acceptance_evidence_ids check (jsonb_typeof(evidence_ids) = 'array'),
    -- The tenant check: `stack_id` is duplicated from the case on purpose (the policy needs a
    -- local column), and this COMPOSITE reference keeps the copy honest, so an acceptance
    -- naming another tenant's case is refused with 23503 instead of silent.
    constraint contradiction_acceptance_case_tenant_fkey
        foreign key (case_id, stack_id) references contradiction_cases (id, stack_id)
        on delete restrict,
    constraint unique_acceptance_per_case unique (case_id)
);

-- The S6 assessment cache: the verdict a pair already received, stored under a key that is only
-- reused while the QUESTION is unchanged. The tuple IS the cache key and the unique slot:
--
--   (stack_id, contradiction_key, model_version, policy_version)
--
-- `stack_id` because one Stack's verdict is not another's; `contradiction_key` because the `cck:`
-- minted by `@repo/foundation` is the identity a case is opened under; `model_version` because a
-- different model holds a different opinion about the same pair; `policy_version` because a moved
-- threshold makes the stored answer an answer to a question nobody asks any more.
create table if not exists semantic_assessment_cache (
    id uuid primary key default gen_random_uuid(),
    stack_id uuid not null references stacks(id) on delete cascade,
    contradiction_key text not null,
    -- The pair this row assessed, in CANONICAL order. This is what makes "affected" decidable:
    -- invalidation tombstones the rows naming a changed claim and nothing else (S6), so a changed
    -- claim costs the assessments that pair it and no others.
    claim_a_id text not null,
    claim_b_id text not null,
    model_version text not null,
    policy_version text not null,
    classification text not null,
    confidence real not null,
    recommendation text not null,
    explanation text,
    -- The evidence the verdict rests on, as the assessor listed it. A SET, so anything but an array
    -- is a shape the reader would have to guess at (same style as the acceptance table above).
    evidence_ids jsonb not null,
    computed_at timestamptz not null default now(),
    -- NULL means the verdict still counts. A timestamp is a TOMBSTONE, NEVER A DELETE: the row stays
    -- (S3's never-delete philosophy, and `graph-immutability-sources.test.ts` refuses a delete in
    -- this feature's code), it records WHEN the verdict stopped counting, and every hit requires
    -- this column to be null, so a tombstoned row can never be served as an answer.
    invalidated_at timestamptz,
    constraint valid_cache_evidence_ids check (jsonb_typeof(evidence_ids) = 'array'),
    -- The two closed vocabularies the read path hands back as an assessment
    -- (`core/semantic/types.ts`). A cached value outside them would be SERVED as a verdict nothing
    -- can interpret, so the database refuses it at the write instead of at the reader. The
    -- classification list is the WHOLE eight-member union since `inverted_ordering` joined it
    -- (`migration_contradiction_cache_classification.sql` widens the same CHECK on a database that
    -- already exists; keep the two in step).
    constraint valid_cache_classification check (classification in
        ('compatible', 'equivalent', 'direct_contradiction', 'temporal_change', 'context_mismatch',
         'partial_conflict', 'inverted_ordering', 'insufficient_information')),
    constraint valid_cache_recommendation check (recommendation in
        ('no_action', 'preserve_both', 'investigate', 'propose_supersession', 'human_review')),
    -- THE CACHE KEY. A second row for the same tuple would be two answers to one question with no
    -- way to choose between them.
    constraint unique_assessment_per_key
        unique (stack_id, contradiction_key, model_version, policy_version)
);

-- Invalidation is `claim_a_id in (...) or claim_b_id in (...)`, so the two claim columns carry the
-- index. Without them one changed claim scans the Stack's whole cache.
create index if not exists idx_assessment_cache_claim_a
    on semantic_assessment_cache (stack_id, claim_a_id);
create index if not exists idx_assessment_cache_claim_b
    on semantic_assessment_cache (stack_id, claim_b_id);

-- Tenancy for the four tables created above: `migration_rls_tenancy.sql` lists the tables
-- that existed when it was written, so their DDL and their policy travel together here, with
-- the same predicate that file uses. `contradiction_case_transitions` has no `stack_id` of its
-- own, so it inherits its tenant through the case it records.
alter table contradiction_cases enable row level security;
alter table contradiction_cases force row level security;
alter table contradiction_case_transitions enable row level security;
alter table contradiction_case_transitions force row level security;
alter table contradiction_acceptances enable row level security;
alter table contradiction_acceptances force row level security;
alter table semantic_assessment_cache enable row level security;
alter table semantic_assessment_cache force row level security;

drop policy if exists tenant_isolation on contradiction_cases;
create policy tenant_isolation on contradiction_cases
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- The single-column predicate here is backed by the database, not by convention: the composite
-- `contradiction_acceptance_case_tenant_fkey` makes `stack_id` unable to disagree with its case's
-- tenant, so checking this column IS checking the case's tenant.
drop policy if exists tenant_isolation on contradiction_acceptances;
create policy tenant_isolation on contradiction_acceptances
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

drop policy if exists tenant_isolation on contradiction_case_transitions;
create policy tenant_isolation on contradiction_case_transitions
    using (exists (
        select 1 from contradiction_cases
        where contradiction_cases.id = contradiction_case_transitions.case_id
          and contradiction_cases.stack_id = nullif(current_setting('app.stack_id', true), '')::uuid
    ));

-- The cache carries its own `stack_id`, so the uniform id-only predicate applies unchanged: a
-- session bound to one Stack can neither read nor tombstone another Stack's assessments.
drop policy if exists tenant_isolation on semantic_assessment_cache;
create policy tenant_isolation on semantic_assessment_cache
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- ============================================================
-- GROUP 14: Contradiction findings
-- ============================================================
-- MIRRORED FROM `migration_contradiction_findings.sql`, in the same idempotent form and with the
-- same effect. That file is the upgrade an existing database runs; this one is the container's init
-- script, which is all a fresh volume gets. The column meanings, the idempotency argument and the
-- evidence-binding rationale are documented in full in the migration file; the short version of the
-- three decisions that are easy to "simplify" into a defect:
--
--   the finding is STORED because it cannot be recomputed
--       every other rule's finding is a function of stored rows, so the next lint pass produces it
--       again. `lintKgStack` cannot reach the contradiction engine (its `[Database, string]` arity
--       is guarded by a type test), and that engine's answer costs a billed call, so without a row
--       the finding is told to the user once and is unreachable forever.
--
--   `(stack_id, finding_id)` is the idempotency mechanism
--       the id is the `kgf:` hash of the finding's own content, so the same contradiction assesses
--       to the same id on every compile and a re-assessment upserts instead of appending. The Stack
--       is in the key for the reason `kg_finding_acceptances` states: two Stacks holding one id hold
--       two findings.
--
--   `first_seen_at` and `status` survive a re-assessment
--       a re-assessment moves `last_seen_at` and increments `runs`; it must never move when the
--       graph first disagreed, and never overwrite a human's decision about the finding.
create table if not exists kg_contradiction_findings (
    stack_id uuid not null references stacks(id) on delete cascade,
    finding_id text not null,
    rule text not null,
    threat text not null,
    tier text not null,
    class text not null,
    subject text not null,
    message text not null,
    -- The `ev1:` fingerprint of the change set the assessment judged
    -- (`core/lint/contradiction-evidence.ts`, over `packages/foundation`'s ONE derivation). The
    -- finding id hashes the finding's OWN fields and says nothing about the graph that produced
    -- it, so a row carrying only the id would be an unfalsifiable claim.
    evidence_fingerprint text not null,
    status text not null default 'reported',
    runs integer not null default 1,
    first_seen_at timestamptz not null default now(),
    last_seen_at timestamptz not null default now(),
    primary key (stack_id, finding_id));

-- When a human's verdict about the finding was recorded, and null while nobody has decided.
-- A STATUS ALONE WOULD NOT SAY WHEN, and `last_seen_at` cannot stand in for it: that column moves on
-- every re-assessment, so it answers "when did the graph last disagree" and not "when did a person
-- settle it". Nullable with NO default, so the column is a catalog-only change that rewrites no row:
-- every row that exists when this runs is `reported` by definition, which is exactly what null means.
-- `migration_contradiction_resolution.sql` is the operator's copy of this statement, and a NEW file
-- rather than an edit to `migration_contradiction_findings.sql` because a migration an operator
-- already ran is never rewritten -- the same reason `migration_claim_supersession.sql` exists.
-- No `resolved_by`: nothing on either transport carries an authenticated ACTOR (the HTTP surface
-- checks a shared API key, and MCP has no caller identity at all), so a text column here would hold
-- whatever a caller typed and would read as a provenance the surface cannot establish.
alter table kg_contradiction_findings add column if not exists resolved_at timestamptz;

-- What the MODEL answered about the pair, in its own words (S3). All four were computed by the
-- assessor and dropped before the store, so the row said `HIGH` without saying what the judgement
-- was; `core/lint/semantic-judgement.ts` now derives the severity and the threat from exactly these
-- values, which is why they have to survive the write to be weighable afterwards.
--   confidence     the vendor's confidence in the classification, verbatim
--   classification the arm it chose, verbatim
--   severity_band  the band it named (`none` .. `critical`), its own word and not a number, so
--                  `core/semantic/questions.ts` stays the only scale
--   explanation    the assessor's DETERMINISTIC sentence (guards' basis + band), never model prose
-- NULLABLE and with NO default, because these describe a JUDGEMENT and not every future producer of
-- a finding is one: a deterministic rule decides from a declared constraint and has nothing to be
-- confident about, so `not null` would force it to invent a value and a default would read as an
-- answer nobody gave. A row written before this statement keeps NULL, which is exactly true.
-- `migration_contradiction_judgement.sql` is the operator's copy of these four statements, and a NEW
-- file for the same reason the statement above has one: a migration an operator already ran is never
-- rewritten.
alter table kg_contradiction_findings add column if not exists confidence real;
alter table kg_contradiction_findings add column if not exists classification text;
alter table kg_contradiction_findings add column if not exists severity_band text;
alter table kg_contradiction_findings add column if not exists explanation text;

-- The prose detail a prose contradiction finding carries: one nullable `jsonb` object holding the
-- page paragraph, its citation and the exact source span the citation resolved to (six optional
-- keys: `documentId`, `page`, `line`, `claim`, `citation`, `fragment`). NULL on every KG finding,
-- which is what keeps the findings DTO's 21-key order untouched: the server APPENDS `prose` last
-- and only when non-null (`core/lint/contradiction-store.ts`). Nullable with NO default, so a row
-- written before this statement reads NULL and a fresh row that is not about prose stores NULL;
-- no CHECK constraint, because the closed vocabularies live in TypeScript.
-- `migration_contradiction_prose.sql` is the operator's copy of this statement, and a NEW file for
-- the same reason the statements above have one: a migration an operator already ran is never
-- rewritten.
alter table kg_contradiction_findings add column if not exists prose jsonb;

-- Tenancy for the table above, in the same uniform id-only form every tenant relation uses.
-- `migration_rls_tenancy.sql` lists the tables that existed when it was written, so this one would
-- otherwise be the only `stack_id`-keyed relation in the schema with no policy -- and the tenant
-- registration checks derive their population from the catalog
-- (`scripts/apply-schemas.sh`, `test/schema/tenant-registration-coverage.test.ts`), so an ungoverned
-- tenant table is a failure there rather than a smaller loop. FORCE matters because the application
-- connects as the table OWNER in some deployments; a missing binding fails CLOSED, so the store
-- binds `app.stack_id` before it writes or reads
-- (`packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts`).
alter table kg_contradiction_findings enable row level security;
alter table kg_contradiction_findings force row level security;

drop policy if exists tenant_isolation on kg_contradiction_findings;
create policy tenant_isolation on kg_contradiction_findings
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- ============================================================
-- GROUP 15: Contradiction verdicts
-- ============================================================
-- MIRRORED FROM `migration_contradiction_verdicts.sql`, in the same idempotent form and with the
-- same effect. That file is the upgrade an existing database runs; this one is the container's init
-- script, which is all a fresh volume gets. The column meanings and the two decisions that are easy
-- to "simplify" into a defect are documented in full in the migration file:
--
--   one row per BILLED evaluation, whether or not it became a finding
--       the findings table holds CONCLUSIONS. A candidate the severity gate rejected produced no
--       conclusion, so a boolean column on that table would push "this row is not really a finding"
--       into every reader that already treats it as one -- `list_contradictions`, the flow's
--       `contradiction_cases` operation and `accept_finding` -- and the first reader that forgot
--       would answer a withheld candidate as a contradiction somebody has to resolve.
--
--   a candidate SKIPPED before the spend has no row here
--       the heuristics that run before a request (undeclared class, multi-valued predicate, empty
--       change set, the pair ceilings) never billed anything, so no model judged those candidates.
--       "We paid and this is what came back" and "we never asked" are different facts.
--
-- The five judgement columns are NULLABLE with no default, for the reason the findings mirror gives
-- one group up: absence is honest and a zero reads as an answer nobody gave. No CHECK constraints,
-- exactly as the sibling table carries none.
create table if not exists kg_contradiction_verdicts (
    stack_id uuid not null references stacks(id) on delete cascade,
    candidate_key text not null,
    kind text not null,
    rule text not null,
    classification text,
    severity_band text,
    confidence real,
    sufficiency real,
    explanation text,
    became_finding boolean not null default false,
    finding_id text,
    runs integer not null default 1,
    first_seen_at timestamptz not null default now(),
    last_seen_at timestamptz not null default now(),
    primary key (stack_id, candidate_key));

-- Tenancy for the table above, in the same uniform id-only form every tenant relation uses, and for
-- the reason the findings mirror states: the runner's tenant registration checks derive their
-- population from the catalog, so an ungoverned tenant table is a failure there rather than a
-- smaller loop. FORCE matters because the application connects as the table OWNER in some
-- deployments, and a missing binding fails CLOSED, so the store binds `app.stack_id` before it
-- writes or reads (`packages/llmwiki-kg/ts/src/core/lint/contradiction-verdict-store.ts`).
alter table kg_contradiction_verdicts enable row level security;
alter table kg_contradiction_verdicts force row level security;

drop policy if exists tenant_isolation on kg_contradiction_verdicts;
create policy tenant_isolation on kg_contradiction_verdicts
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- Mirrors `migration_contradiction_verdict_claim_anchor.sql`; keep both in step. The two anchors
-- name the claims a verdict was formed on. NULLABLE on purpose: every row written before the
-- anchor existed has no referent and a backfill is not authorized, so `not null` would fail on
-- those rows or force an invented claim id. NO foreign key, also on purpose: a verdict must
-- outlive the edge it judged -- `on delete cascade` would erase the record of a judgement when
-- the asserted row is retired, and `on delete restrict` would block retiring a contradicted edge,
-- which is what the retirement path exists to do. `finding_id` above is bare `text` for the same
-- family of reasons. The two indexes serve the derived mark's per-row "which verdicts judged this"
-- lookup; both lead with `stack_id`, the same shape and the same reason as
-- `idx_cases_claim_a` / `idx_cases_claim_b` on `contradiction_cases`.
alter table kg_contradiction_verdicts add column if not exists claim_a_id text;
alter table kg_contradiction_verdicts add column if not exists claim_b_id text;

create index if not exists idx_verdicts_claim_a on kg_contradiction_verdicts (stack_id, claim_a_id);
create index if not exists idx_verdicts_claim_b on kg_contradiction_verdicts (stack_id, claim_b_id);

-- ============================================================
-- GROUP 16: Contradiction quarantine
-- ============================================================
-- MIRRORED FROM `migration_contradiction_quarantine.sql`, in the same idempotent form and with the
-- same effect. That file is the upgrade an existing database runs; this one is the container's init
-- script, which is all a fresh volume gets. The column meanings and the four decisions that are easy
-- to "simplify" into a defect are documented in full in the migration file:
--
--   the provenance is NULLABLE, and `on delete set null`
--       a finding is a conclusion about GRAPH ROWS, and those rows can be written by paths that hold
--       no document at all (a backfeed, a consolidation, a repair). NULL is then the honest answer,
--       never a default and never an invented foreign id. Deleting the document that first stated a
--       contradiction does not make the contradiction true again, so the finding survives and its
--       provenance becomes unknown.
--
--   the affected rows are a TABLE, never an array
--       `evidence_fingerprint` is a hash of the change set, so nothing that reads a finding could
--       tell which rows produced it. The quarantine question is asked PER ROW, and an array column
--       cannot answer it without an index over elements nothing can join to. The table is
--       many-to-many where it matters: two findings naming one row are two rows here, so answering
--       one block never silently unblocks the other.
--
--   a block is a table of its own
--       a finding says what the graph disagrees about; a block says that acting on it has been
--       suspended and how that ended, with the `res_` token a resolver submits. Folding them
--       together would make "this claim is disputed" and "this write is waiting" one word.
--
--   no CHECK constraints
--       exactly as the two sibling contradiction tables carry none: the closed vocabularies live in
--       TypeScript (`core/lint/contradiction-quarantine-store.ts`) and a constraint over live rows
--       is a migration failure waiting for the first unexpected value an older derivation left.
alter table kg_contradiction_findings add column if not exists document_id uuid;

alter table kg_contradiction_findings
    drop constraint if exists kg_contradiction_findings_document_id_fkey;
alter table kg_contradiction_findings
    add constraint kg_contradiction_findings_document_id_fkey
    foreign key (document_id) references stack_documents(id) on delete set null;

create table if not exists kg_contradiction_affected_rows (
    stack_id uuid not null references stacks(id) on delete cascade,
    finding_id text not null,
    row_kind text not null,
    row_id uuid not null,
    primary key (stack_id, finding_id, row_kind, row_id),
    constraint kg_contradiction_affected_rows_finding_fkey
        foreign key (stack_id, finding_id)
        references kg_contradiction_findings (stack_id, finding_id) on delete cascade);

-- The index the quarantine filter needs: a row id and a Stack, with no finding id in hand.
create index if not exists idx_kg_contradiction_affected_rows_row
    on kg_contradiction_affected_rows (stack_id, row_kind, row_id);

create table if not exists kg_contradiction_blocks (
    stack_id uuid not null references stacks(id) on delete cascade,
    block_id text not null,
    finding_id text not null,
    status text not null default 'open',
    note text,
    created_at timestamptz not null default now(),
    resolved_at timestamptz,
    primary key (stack_id, block_id),
    -- ONE block per finding: the writer's conflict target, which is what makes the token single.
    constraint kg_contradiction_blocks_finding_key unique (stack_id, finding_id),
    constraint kg_contradiction_blocks_finding_fkey
        foreign key (stack_id, finding_id)
        references kg_contradiction_findings (stack_id, finding_id) on delete cascade);

-- Tenancy for the two tables created above, in the same uniform id-only form every tenant relation
-- uses, and for the reason the findings mirror states: the runner's tenant registration checks
-- derive their population from the catalog, so an ungoverned tenant table is a failure there rather
-- than a smaller loop. FORCE matters because the application connects as the table OWNER in some
-- deployments, and a missing binding fails CLOSED, so the store binds `app.stack_id` before it
-- writes (`core/lint/contradiction-quarantine-store.ts`).
alter table kg_contradiction_affected_rows enable row level security;
alter table kg_contradiction_affected_rows force row level security;
alter table kg_contradiction_blocks enable row level security;
alter table kg_contradiction_blocks force row level security;

drop policy if exists tenant_isolation on kg_contradiction_affected_rows;
create policy tenant_isolation on kg_contradiction_affected_rows
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

drop policy if exists tenant_isolation on kg_contradiction_blocks;
create policy tenant_isolation on kg_contradiction_blocks
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- ============================================================
-- GROUP 17: Relationship provenance
-- ============================================================
-- Relationship-level provenance, mirroring `entity_source_documents` in every field: the
-- same four columns, the same composite primary key, the same two indexes and the same
-- tenancy, so a reader who knows one knows the other.
--
-- WHY IT IS ITS OWN TRAILING GROUP rather than a block beside `entity_source_documents` in
-- GROUP 3: every table added after the original schema has been appended this way (GROUPs 13
-- to 16 are the contradiction tables), and the served prose in `core/health/report.ts` and
-- `core/health/staleness.ts` cites this file by ABSOLUTE line number -- `:61`, `:75`, `:101`,
-- `:159`, `:162`, `:168`, `:194`, `:417`, `:593` -- with a suite that reads the fact at each
-- one. Inserting above those lines would move each citation without changing what it says; an
-- append cannot.
--
-- WHY IT EXISTS. `entity_source_documents` answers "which documents contributed to this
-- ENTITY" and nothing answered it for an edge, so a source could not be retired from the
-- GRAPH: `kg_evidence.candidate_ref` for a relationship is a RUN-SCOPED TEXT KEY
-- (`relationship:<documentId>:<from>|<predicate>|<to>`), never the relationship's UUID, so
-- no edge row was attributable to the documents that stated it.
--
-- A ROW HERE IS EVIDENCE OF SUPPORT. ABSENCE IS UNKNOWN, NEVER "UNSUPPORTED". Every edge
-- written before this table existed has ZERO rows here, and so does every row a path that
-- holds no document wrote (a backfeed, a consolidation, a repair). The retirement rule that
-- reads this table is therefore two `exists` clauses -- "this source supports it" AND
-- "nothing else does" -- and an edge with no rows at all satisfies neither. The attribution
-- is added going forward; it is never inferred backwards.
create table if not exists relationship_source_documents (
    relationship_id uuid not null references ontology_relationships(id) on delete cascade,
    document_id uuid not null references stack_documents(id) on delete restrict,
    stack_id uuid not null references stacks(id) on delete cascade,
    contributed_at timestamptz not null default now(),
    primary key (relationship_id, document_id)
);

create index if not exists idx_rsd_relationship on relationship_source_documents(relationship_id);
create index if not exists idx_rsd_doc on relationship_source_documents(document_id);

-- Its own tenancy triple, because `migration_rls_tenancy.sql` lists the tables that existed
-- when it was written. The predicate is that file's uniform id-only one, unchanged, and the
-- grants to `llmwiki_app` arrive from its `grant ... on all tables in schema public`, which
-- runs after this file creates the table.
alter table relationship_source_documents enable row level security;
alter table relationship_source_documents force row level security;

drop policy if exists tenant_isolation on relationship_source_documents;
create policy tenant_isolation on relationship_source_documents
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- ============================================================
-- GROUP 18: The shared graph event store
-- ============================================================
-- Mirrors `db/migration_graph_events.sql` object for object -- the two tables, their indexes,
-- their RLS, their policies and their grants -- because a fresh volume never runs the operator's
-- list: this file is the container's init script and is all a fresh volume gets. APPENDED, never
-- inserted, for the reason GROUP 17 states: the served prose in `core/health/report.ts` and
-- `core/health/staleness.ts` cites this file by ABSOLUTE line number, and an append cannot move a
-- citation while an insertion would move every one below it.
--
-- ONE LOG FOR BOTH GRAPHS. `graph_kind in ('wiki','kg')` is the discriminator and `stream_kind`
-- says whether the subject is a node or an edge; dimension-specific meaning lives in `payload` and
-- in the consumers, never in the table's shape. Two per-dimension log tables would duplicate every
-- invariant this block is made of -- identity, versioning, tenancy, ordering -- and then let the
-- copies drift.
--
-- APPEND-ONLY, BY TWO INDEPENDENT BARRIERS. No writer carries an update path or a delete path;
-- `graph_events` carries SELECT and INSERT policies and neither an UPDATE nor a DELETE policy; and
-- the guarded block at the end of this GROUP revokes `update` and `delete` from `llmwiki_app`. The
-- revoke is the load-bearing half, not a tidy-up: `migration_rls_tenancy.sql` grants
-- `select, insert, update, delete` on EVERY table in `schema public` (and the same four through
-- `alter default privileges` for tables created later), SQL grants are additive, so no
-- table-level `grant select, insert` here can subtract what those already gave. Only `revoke`
-- can, and it is guarded because this file runs BEFORE the role exists. (The table owner can
-- still grant itself back and a superuser bypasses privileges and row-level security alike, which
-- is why the guarantee is a property of the application's access path -- role plus policies --
-- rather than of the table's storage.) A correction is a NEW event at the next `stream_version`,
-- or a new stream for a new identity; nothing is rewritten.
--
-- `seq` MAY CONTAIN GAPS AND THAT IS NOT A BUG. It is `bigint generated always as identity`: one
-- global counter, consumed by INSERT and not transactional, so a rolled-back transaction's values
-- are returned to nobody and the surviving log reads 1, 2, 5, 6, 9, ... Every reader therefore
-- treats `seq` as an ORDER, never as a count, which is also why a checkpoint is a high-water mark.
--
-- TWO TIME AXES, and they are independent on purpose. `occurred_at` is when the fact became true
-- in the domain, `recorded_at` is when the row was written, so a backfill writes today's
-- `recorded_at` for a past `occurred_at`. `schema_version` travels WITH the event so a replay
-- upcasts by what the event WAS WRITTEN AS instead of reading the read model for what it means.
--
-- `projection_checkpoints` IS FOR DERIVED PROJECTIONS ONLY. The primary graph's projection is
-- written in the same transaction that appends the events, so it cannot lag behind them and needs
-- no checkpoint; a checkpoint exists for what CAN lag or be rebuilt -- a derived view, a search
-- index, a metrics table.
--
-- THE STREAM-VERSION CONSTRAINT IS CONVERGED, NOT JUST CREATED, and the `do` block under the table
-- is the reason this file and `migration_graph_events.sql` leave a database in the SAME shape when
-- one of them is replayed over an older one. `create table if not exists` does nothing to a table
-- that already exists and says nothing about it, so the earlier revision's narrower
-- `(stack_id, stream_kind, stream_key, stream_version)` key survived under this file's four-column
-- declaration invisibly. The block drops the obsolete name where it exists and adds the declared
-- one only when `pg_constraint` says it is absent, so it is a no-op on the fresh volume this file
-- initializes and the only converging statement on a database a previous revision built. The drop
-- and re-add would fail on rows violating the four-column key, which this repository's data does
-- not matter enough to preserve (see the migration's header). `scripts/apply-schemas.sh --check`
-- cannot see any of this: it compares columns, never constraints.
--
-- WHY THE GRANTS BELOW ARE GUARDED, AND WHY GROUP 17 COULD OMIT THEIRS. This file runs FIRST (it is
-- `SCHEMA_FILES[0]`), and `migration_rls_tenancy.sql` -- which creates `llmwiki_app` and grants on
-- every table in schema `public` -- runs after it. An unguarded `grant ... to llmwiki_app` here
-- would fail on a fresh volume with `role "llmwiki_app" does not exist` and take the init script
-- down with it. So each grant -- and the revoke beside them, which is the append-only barrier the
-- header describes -- is applied only where the role already exists: exact on a replay against a
-- migrated database, and deferred to the tenancy migration on a volume this file initializes.
-- Either order leaves `llmwiki_app` able to select and insert an event and to update a checkpoint,
-- and unable to update or delete an event.
create table if not exists public.graph_events (
    seq bigint generated always as identity,
    stack_id uuid not null references public.stacks(id) on delete cascade,
    event_id uuid not null default gen_random_uuid(),
    graph_kind text not null,
    stream_kind text not null,
    stream_key text not null,
    stream_version integer not null,
    event_type text not null,
    schema_version integer not null default 1,
    job_id text,
    payload jsonb not null,
    metadata jsonb not null default '{}'::jsonb,
    occurred_at timestamptz not null,
    recorded_at timestamptz not null default now(),
    constraint graph_events_pkey primary key (stack_id, seq),
    constraint graph_events_event_id_key unique (event_id),
    -- Optimistic concurrency per stream (S5): the second writer of a version loses to the DATABASE,
    -- so two writers racing on one stream cannot both win through a read-then-write check.
    -- `graph_kind` is part of the key because the two graphs are two identity spaces: one identity
    -- string may exist in both graphs at the same version, and each continues its own chain.
    -- Declared HERE and re-converged by the `do` block below, because `create table if not exists`
    -- cannot add it to a table that already exists.
    constraint graph_events_graph_stream_version_key
        unique (stack_id, graph_kind, stream_kind, stream_key, stream_version),
    constraint graph_events_graph_kind_check check (graph_kind in ('wiki', 'kg')),
    constraint graph_events_stream_kind_check check (stream_kind in ('node', 'edge')),
    constraint graph_events_stream_version_check check (stream_version >= 1),
    constraint graph_events_schema_version_check check (schema_version >= 1));

-- Converge the stream-version constraint onto the declaration just above, so a database an earlier
-- revision built ends up in the same shape as this file's own fresh volume. Both halves are
-- guarded by the catalog, so every state converges and a second run changes nothing: the obsolete
-- name is dropped where it exists, and the declared name is added only where `pg_constraint` says
-- it is absent (`add constraint` has no `if not exists` form, and a bare one fails with `42710`
-- here, where the `create table` above has just added it). The GROUP 18 header states why this is
-- required rather than defensive, and what the drop-then-add costs.
do $$
begin
    alter table public.graph_events drop constraint if exists graph_events_stream_version_key;

    if not exists (
        select 1 from pg_constraint
        where conrelid = 'public.graph_events'::regclass
          and conname = 'graph_events_graph_stream_version_key'
    ) then
        alter table public.graph_events
            add constraint graph_events_graph_stream_version_key
            unique (stack_id, graph_kind, stream_kind, stream_key, stream_version);
    end if;
end
$$;

-- Replay scans one Stack's log for one graph in registration order, which is exactly
-- `where stack_id = ... and graph_kind = ... order by seq`, so the index carries the ordering
-- column -- the primary key's `(stack_id, seq)` stops being enough once `graph_kind` filters.
create index if not exists graph_events_replay_idx
    on public.graph_events (stack_id, graph_kind, seq);

-- The other axis: "what happened to this Stack in this time range", answered from `occurred_at`
-- rather than from `seq`, because a backfill writes past facts now.
create index if not exists graph_events_occurred_at_idx
    on public.graph_events (stack_id, occurred_at);

-- `last_seq` is a high-water mark into `graph_events.seq`, so it inherits the gap semantics above:
-- `0` means nothing consumed, and the next rebuild resumes after it. There is deliberately no
-- foreign key to `graph_events`: the row that carried a `last_seq` may be older than a retention
-- decision about the log, and a checkpoint that could not be inserted because its target had been
-- archived would stop every rebuild.
create table if not exists public.projection_checkpoints (
    stack_id uuid not null references public.stacks(id) on delete cascade,
    projection_name text not null,
    last_seq bigint not null default 0,
    updated_at timestamptz not null default now(),
    constraint projection_checkpoints_pkey primary key (stack_id, projection_name));

-- ------------------------------------------------------------
-- Tenancy: the log
-- ------------------------------------------------------------
alter table public.graph_events enable row level security;
alter table public.graph_events force row level security;

drop policy if exists tenant_isolation_select on public.graph_events;
create policy tenant_isolation_select on public.graph_events
    for select
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

drop policy if exists tenant_isolation_insert on public.graph_events;
create policy tenant_isolation_insert on public.graph_events
    for insert
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- UPDATE is dropped and NOT recreated: an event is never updated, so no policy may permit it. The
-- two lines that once created this policy are gone on purpose -- `drop policy if exists` is what
-- removes it from a database migrated by an earlier revision, and the missing `create` is the
-- intent. What no policy permits here is a DELETE either; SELECT and INSERT are the whole set.
-- `NULLIF` is not decoration: a setting explicitly reset to the empty string would otherwise raise
-- 22P02 on `''::uuid` instead of failing closed.
drop policy if exists tenant_isolation_update on public.graph_events;

-- ------------------------------------------------------------
-- Tenancy: the checkpoints
-- ------------------------------------------------------------
alter table public.projection_checkpoints enable row level security;
alter table public.projection_checkpoints force row level security;

-- The customary single policy, same predicate, with the omitted `WITH CHECK` falling back to
-- `USING` exactly as it does on every other tenant relation: a checkpoint is a row meant to be
-- overwritten, so it is one policy rather than three.
drop policy if exists tenant_isolation on public.projection_checkpoints;
create policy tenant_isolation on public.projection_checkpoints
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- ------------------------------------------------------------
-- Grants
-- ------------------------------------------------------------
-- The append-only barrier itself: SELECT and INSERT on the log, UPDATE only on the checkpoints, and
-- an explicit `revoke update, delete` on the log because the tenancy migration's grants (and its
-- `alter default privileges`) hand this role all four on tables they never see, and no grant can
-- take one back. Guarded as the GROUP 18 header explains -- the role is created by
-- `migration_rls_tenancy.sql`, which this file precedes. `revoke` of a privilege the role does not
-- hold is a no-op, so the statement is idempotent on a replay.
do $$
begin
    if exists (select 1 from pg_roles where rolname = 'llmwiki_app') then
        execute 'grant select, insert on public.graph_events to llmwiki_app';
        execute 'grant select, insert, update on public.projection_checkpoints to llmwiki_app';
        execute 'revoke update, delete on public.graph_events from llmwiki_app';
    end if;
end
$$;

-- ============================================================
-- GROUP 19: Attribution validity
-- ============================================================
-- A DOCUMENT LEAVING A STACK IS A FACT, NEVER AN ERASURE (S21, S21a). The `stack_documents` delete
-- used to reach these two tables through `on delete cascade`, which erased attribution rows in the
-- same statement that deleted the document: no event stated the change, so no replay could rebuild
-- it. The GRAPH half of the same ruling closed validity with `retired_at` and kept the row
-- (`db/migration_kg_retirement.sql`); the attribution half had nowhere to put the same mark.
--
-- `detached_at` IS THAT MARK, and it is a NEW NAME rather than a reuse of `retired_at`: the two are
-- different facts about different subjects. `retired_at` says the source that ALONE supported a node
-- or an edge is gone, so the SUBJECT stops being served; `detached_at` says one DOCUMENT stopped
-- being a source of this subject, so the ATTRIBUTION stops being presented while the row and its
-- `contributed_at` stay readable. One name for both would make every reader filter on a word that
-- means two things.
--
-- WHY AN INSTANT AND NOT A VALIDITY RANGE: `contributed_at` is never rewritten, so this mark is the
-- only mutable column on the row. A range would add a second end that needs a sentinel for "open",
-- which is exactly the shape a nullable instant already is.
--
-- WHY THE FOREIGN KEYS STOP CASCADING (S21b). A cascade is what makes a log unreplayable: the rows
-- leave inside the parent's `DELETE`, no fact states it, and a rebuild cannot reproduce what the
-- tables no longer hold. `restrict` is the refusal side of the same rule — a document that still has
-- attribution cannot be deleted — so the delete path must state the facts first and the two
-- mechanisms cannot race with the winner decided by ordering.
--
-- APPENDED, never inserted: the served prose in `core/health/report.ts` and
-- `core/health/staleness.ts` cites this file by ABSOLUTE line number, with suites that read the fact
-- at each one (GROUP 17's header states this convention). An append cannot move a citation.
--
-- Every statement is `if not exists` / drop-then-add, because `create table if not exists` above is
-- a no-op on a database that already holds the old shape: this block is the MIRROR, exactly as
-- `superseded_at` and `retired_at` are, and re-running the file has to converge rather than fail.
alter table entity_source_documents
    add column if not exists detached_at timestamptz;

alter table relationship_source_documents
    add column if not exists detached_at timestamptz;

-- The two actions, re-created so an EXISTING database converges too: the `create table` above is
-- only the shape a FRESH volume gets, and a database built from the previous file still holds
-- `cascade` on both. The constraint names are the ones Postgres generates for these columns, and
-- drop-then-add is idempotent, so a database that never had the old shape ends where it would have
-- anyway and a second pass changes nothing.
alter table entity_source_documents
    drop constraint if exists entity_source_documents_document_id_fkey,
    add constraint entity_source_documents_document_id_fkey
        foreign key (document_id) references stack_documents(id) on delete restrict;

alter table relationship_source_documents
    drop constraint if exists relationship_source_documents_document_id_fkey,
    add constraint relationship_source_documents_document_id_fkey
        foreign key (document_id) references stack_documents(id) on delete restrict;

-- ============================================================
-- GROUP 20: Document validity
-- ============================================================
-- THE DOCUMENT ROW IS CLOSED, NOT ERASED (S21e, from S21's own first line: "deleting a document is a
-- FACT, never an erasure"). Forgetting a source used to DELETE its `stack_documents` rows and let the
-- foreign keys take the chunks, the attribution and the evidence with them; the graph half of the same
-- ruling closed validity with `retired_at` and kept the row, and GROUP 19 gave the attribution rows
-- `detached_at` and kept them too. The document row had no mark, so it was the last thing still leaving
-- silently — and once the attribution is PRESERVED, its `on delete restrict` keys make the delete
-- impossible anyway. A row that may not be erased is MARKED.
--
-- `forgotten_at` AND NOT `superseded_at`: supersession is a different axis with a different meaning --
-- "a newer claim replaced this one" -- and its columns (`superseded_at`, `superseded_by`,
-- `superseded_reason`) are the CLAIM axis, asserted by three suites never to be written by any other
-- path (`schema-claim-supersession.test.ts`, `schema-claim-supersession-migration.test.ts` and the
-- staleness/report pins). Reusing it here would make a forgotten document read as a superseded claim.
-- A forgotten source's text is not superseded by anything; it is no longer a source.
--
-- WHERE THE FILTER IS OWED. Every read that LISTS, SERVES or COUNTS a document or a chunk filters this
-- column, exactly as every graph read filters `retired_at`: the document list and the single-document
-- read, the Stack export, retrieval over chunks, the page-context grounding read and the synthesized
-- description's grounding chunks. The reads that decide what a WRITE states (the ingest's own document
-- lookup, the chunk compile, the reclassify selection, the retraction's own count and identity reads)
-- deliberately do NOT filter it, for the reason `loadKnownIdentities` records: a write decision made
-- blind to a row the Stack still holds is how an identity forks.
--
-- APPENDED, because the served prose cites this file by ABSOLUTE line number (GROUP 17's header), and
-- `add column if not exists` rather than a column in the `create table` above, because the `create
-- table if not exists` is a no-op on a database that already holds the row: this statement is the
-- mirror, and it reaches a fresh volume and an existing one through the same file, which
-- `scripts/apply-schemas.sh` always applies first.
alter table stack_documents
    add column if not exists forgotten_at timestamptz;

-- ============================================================
-- GROUP 21: The document compile ledger
-- ============================================================
-- MIRRORED FROM `migration_kg_document_compiles.sql`, in the same idempotent form and with the same
-- effect. That file is the upgrade an existing database runs; this group is the container's init
-- script, which is all a fresh volume gets. The column meanings and the key decisions are
-- documented in full in the migration file:
--
--   the key is the version tuple
--       `unique_document_compile_per_key` spans `(stack_id, document_id, model_version,
--       prompt_version, ontology_version)`, so a recompile of a changed document updates the one
--       row it already has and changing any version is a new key by construction.
--
--   `chunks_hash` is the ordered chunk state
--       SHA-256 over the ordered `document_chunks.content_hash` values. A later `mode:"changed"`
--       run skips the LLM extraction only when a row for the same key carries the same hash.
--
--   both foreign keys cascade
--       the ledger is a compile cache, never an audit log: forgetting a document or deleting a
--       Stack leaves no ledger row about rows that no longer exist.
--
-- APPENDED, never inserted: the served prose in `core/health/report.ts` and
-- `core/health/staleness.ts` cites this file by ABSOLUTE line number (GROUP 17's header states
-- this convention). An append cannot move a citation.
create table if not exists public.kg_document_compiles (
    id uuid primary key default gen_random_uuid(),
    stack_id uuid not null references public.stacks(id) on delete cascade,
    document_id uuid not null references public.stack_documents(id) on delete cascade,
    chunks_hash text not null,
    model_version text not null,
    prompt_version text not null,
    ontology_version text not null,
    compiled_at timestamptz not null default now(),
    constraint unique_document_compile_per_key
        unique (stack_id, document_id, model_version, prompt_version, ontology_version)
);

alter table public.kg_document_compiles enable row level security;
alter table public.kg_document_compiles force row level security;

drop policy if exists tenant_isolation on public.kg_document_compiles;
create policy tenant_isolation on public.kg_document_compiles
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

do $$
begin
    if exists (select 1 from pg_roles where rolname = 'llmwiki_app') then
        execute 'grant select, insert, update, delete on public.kg_document_compiles to llmwiki_app';
    end if;
end
$$;


-- ============================================================
-- GROUP 22: The L2 chunk extraction cache
-- ============================================================
-- MIRRORED FROM `migration_chunk_extractions.sql`, in the same idempotent form and with the same
-- effect. That file is the upgrade an existing database runs; this group is the container's init
-- script, which is all a fresh volume gets. The column meanings and the key decisions are
-- documented in full in the migration file:
--
--   the key is the tenant + chunk identity + version tuple
--       `(stack_id, content_hash, model_version, prompt_version, ontology_version)`, so a retry
--       updates the one row it already has and changing any version is a new key by construction.
--
--   `raw` is the RAW provider answer
--       the `argumentsJson` payload as a jsonb object, replayed through the same parse/admission
--       branch as a fresh answer; a failed or shape-mangled answer is never stored.
--
--   the Stack foreign key cascades
--       the cache is an optimization, never an audit log: deleting a Stack leaves no cached
--       extraction about rows that no longer exist.
--
-- APPENDED, never inserted: the served prose in `core/health/report.ts` and
-- `core/health/staleness.ts` cites this file by ABSOLUTE line number (GROUP 17's header states
-- this convention). An append cannot move a citation.
create table if not exists public.chunk_extractions (
    stack_id uuid not null references public.stacks(id) on delete cascade,
    content_hash text not null,
    model_version text not null,
    prompt_version text not null,
    ontology_version text not null,
    raw jsonb not null,
    cached_at timestamptz not null default now(),
    primary key (stack_id, content_hash, model_version, prompt_version, ontology_version)
);

alter table public.chunk_extractions enable row level security;
alter table public.chunk_extractions force row level security;

drop policy if exists tenant_isolation on public.chunk_extractions;
create policy tenant_isolation on public.chunk_extractions
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

do $$
begin
    if exists (select 1 from pg_roles where rolname = 'llmwiki_app') then
        execute 'grant select, insert, update, delete on public.chunk_extractions to llmwiki_app';
    end if;
end
$$;
