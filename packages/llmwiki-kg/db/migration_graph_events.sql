-- ============================================================
-- Migration: the shared graph event store
-- ============================================================
-- Apply it after `schema.sql` and after `migration_rls_tenancy.sql`, or -- which is what an
-- operator actually does -- let `scripts/apply-schemas.sh` apply it in the order that file
-- registers, which is after both.
--
-- ## Why one shared log instead of one per dimension
--
-- The repository compiles two graphs: the knowledge graph (`public.ontology_entities` /
-- `public.ontology_relationships`) and the wiki graph (`wiki.pages` / `wiki.curated_links`).
-- They differ in their payloads, their identities and their readers, and not in the fact that
-- both are a sequence of immutable statements about a subject. Two per-dimension log tables
-- would duplicate every invariant this file is made of -- identity, versioning, tenancy,
-- ordering -- and then let the two copies drift, which is the one failure this repository has
-- already been repaired for elsewhere (`scripts/apply-schemas.sh`'s mirror comments). So there
-- is ONE table, and `graph_kind` is the discriminator: `('wiki','kg')`.
--
-- Dimension-specific meaning lives in `payload` and in the consumers, never in the table's
-- shape. A dimension that needs a new event type does not need a schema migration.
--
-- ## Why the log is append-only by contract
--
-- The log is the source of truth a read model is rebuilt FROM. An UPDATE would make the log
-- disagree with the projection it produced and leave no evidence of the disagreement; a DELETE
-- would erase the only record that a fact was ever stated. So there is deliberately NO update
-- path and NO delete path in any writer, and the tenancy below grants no `DELETE` policy to
-- `graph_events` -- an unprivileged session can delete no row because no policy permits one.
-- The append-only guarantee is a CONTRACT here, not a trigger: an owner or superuser connection
-- can still run an UPDATE, exactly as it can against every other table in this schema.
--
-- A correction is a NEW event on the same stream at the next `stream_version`, or a new stream
-- for a new identity. Nothing is rewritten.
--
-- ## Why `seq` may contain gaps, and why that is not a bug
--
-- `seq` is `bigint generated always as identity`: one global counter shared by every stream and
-- every tenant, and the value is consumed when a row is INSERTed. A transaction that rolls back
-- -- a failed compile, a rejected optimistic-concurrency write, a deployment the operator
-- aborted -- consumes its values and returns them to nobody (identity columns are not
-- transactional, and Postgres does not reuse them). So the surviving log reads
--
--     1, 2, 5, 6, 9, ...
--
-- and every reader must treat `seq` as an ORDER, never as a COUNT: a projection that consumed
-- "events 1..1000" has NOT necessarily seen 1000 events, and a checkpoint is a high-water mark,
-- not a row count. That is also why the counter is global rather than per stream: one monotone
-- order is what makes a checkpoint meaningful across streams, and per-stream versioning is
-- carried separately by `stream_version`, where a gap really would be a defect.
--
-- ## Streams, versions and the two time axes
--
-- A stream is one subject's own history: `stream_kind` is `node` or `edge`, and `stream_key` is
-- the subject's DOMAIN identity, fixed when the stream opens and never derived from a mutable
-- field. Re-typing an edge therefore does not update a stream -- it closes one and opens
-- another, whose key is the composite of (from, to, type, polarity, modality). `stream_version`
-- is the per-stream sequence number, and the unique constraint below is the whole optimistic
-- concurrency mechanism: the second writer of a version loses to the database, not to a
-- read-then-write check in the application.
--
-- `occurred_at` is when the fact became true in the domain; `recorded_at` is when this row was
-- written. They are independent on purpose: a replay must be able to answer "what did we
-- believe as of T" (`recorded_at`) without conflating it with "what was true as of T"
-- (`occurred_at`), and a backfill writes today's `recorded_at` for a past `occurred_at`.
--
-- `schema_version` travels WITH the event so a replay upcasts an old payload by what it was
-- written as, instead of consulting the current read model for what it means.
--
-- ## `projection_checkpoints` is for DERIVED projections only
--
-- The primary graph's projection is written in the same transaction that appends the events, so
-- it never needs a checkpoint: it cannot be behind the log, because it is the same commit. A
-- checkpoint exists for the things that CAN be rebuilt or can lag -- a derived view, a search
-- index, a metrics table -- so a rebuild knows where to resume. Keeping the primary projection
-- out of this table is what makes "same transaction" a property of the design instead of a hope.
--
-- ## Tenancy
--
-- Both tables are tenant tables and carry the same predicate every other tenant relation carries,
-- byte for byte:
--
--     stack_id = nullif(current_setting('app.stack_id', true), '')::uuid
--
-- NULLIF is not decoration: a setting explicitly reset to the empty string would otherwise raise
-- 22P02 on `''::uuid` instead of failing closed, and a missing binding must reach no row.
-- `FORCE` matters because some deployments connect as the table owner.
--
-- `graph_events` carries three policies -- SELECT, INSERT, UPDATE -- and deliberately no DELETE:
-- the append-only half that a policy can enforce is the absence of the delete policy. It is split
-- that way rather than as the customary single `FOR ALL` policy for exactly that reason; the
-- predicate is the same in all three. `projection_checkpoints` carries the customary single
-- policy, because a checkpoint is a row that is meant to be overwritten.
--
-- ## Additive only
--
-- Two `create table if not exists`, their indexes, and `drop policy if exists` before each
-- `create policy`, so re-running this file is a no-op. No existing table is altered, dropped,
-- backfilled or migrated, and no data is rewritten -- registering it in the runner's list is what
-- gets it to a database that already exists.

-- ------------------------------------------------------------
-- The log
-- ------------------------------------------------------------
-- `payload` has no default and is `not null` on purpose: an event with no content is not an
-- event, and a nullable payload would let one in by omission.
--
-- `event_id` is a stable identity for the event itself, independent of `seq`, so a consumer can
-- cite one event across a rebuild of the counter or a migration of the storage. It is unique
-- per database; the log's own ordering key is `(stack_id, seq)`.
--
-- `primary key (stack_id, seq)` rather than `seq` alone: every read in a multi-tenant database
-- binds the tenant first, and a Stack-scoped ordering key is what those reads can actually use.
-- The identity counter stays global, as the header explains.
--
-- `job_id` is a first-class column and not only a `metadata` key because it is the join back to
-- the compile job that produced the event: a job-scoped rollback or audit must be expressible as
-- an indexable predicate, and `metadata` is free-form.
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
    -- The optimistic-concurrency mechanism (S5). A duplicate version is refused HERE, so two
    -- writers racing on one stream cannot both win through an application-side check.
    constraint graph_events_stream_version_key
        unique (stack_id, stream_kind, stream_key, stream_version),
    constraint graph_events_graph_kind_check check (graph_kind in ('wiki', 'kg')),
    constraint graph_events_stream_kind_check check (stream_kind in ('node', 'edge')),
    constraint graph_events_stream_version_check check (stream_version >= 1),
    constraint graph_events_schema_version_check check (schema_version >= 1));

-- Replay scans a Stack's own log for one graph in registration order, which is precisely
-- `where stack_id = ... and graph_kind = ... order by seq` -- so the index carries the ordering
-- column, and the primary key's `(stack_id, seq)` is not enough once `graph_kind` filters.
create index if not exists graph_events_replay_idx
    on public.graph_events (stack_id, graph_kind, seq);

-- The other axis: "what happened to this Stack in this time range", answered from `occurred_at`
-- rather than from `seq`, because a backfill writes past facts now.
create index if not exists graph_events_occurred_at_idx
    on public.graph_events (stack_id, occurred_at);

-- ------------------------------------------------------------
-- The derived-projection checkpoints
-- ------------------------------------------------------------
-- `last_seq` is a high-water mark into `graph_events.seq`, so it inherits the gap semantics the
-- header describes: `0` means nothing consumed, and the next rebuild resumes after it. There is
-- intentionally no foreign key to `graph_events`: the row that carried `last_seq` may be older
-- than a retention decision about the log, and a checkpoint that could not be inserted because
-- its target seq had been archived would stop every rebuild.
--
-- `updated_at` is written by the checkpoint's own writer; the default only seeds a fresh row.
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

-- UPDATE is permitted by POLICY, because a correction may need to touch nothing and a policy
-- that refused every update would turn a mistaken write into an unrunnable repair. The
-- append-only rule is the writer's contract (no update path in code), stated where it belongs;
-- what no policy permits here is a DELETE.
drop policy if exists tenant_isolation_update on public.graph_events;
create policy tenant_isolation_update on public.graph_events
    for update
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- ------------------------------------------------------------
-- Tenancy: the checkpoints
-- ------------------------------------------------------------
alter table public.projection_checkpoints enable row level security;
alter table public.projection_checkpoints force row level security;

-- The customary single policy, unchanged predicate, with the omitted `WITH CHECK` falling back to
-- `USING` exactly as it does on every other tenant relation.
drop policy if exists tenant_isolation on public.projection_checkpoints;
create policy tenant_isolation on public.projection_checkpoints
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- ------------------------------------------------------------
-- Grants
-- ------------------------------------------------------------
-- Not boilerplate: `migration_rls_tenancy.sql` grants on the tables that existed when it ran, and
-- relies on `alter default privileges` for later ones, which only covers a database whose objects
-- are created by the same role that ran it. A table created later therefore grants for itself.
--
-- `graph_events` is granted `SELECT` and `INSERT` only. The privilege is the other place the
-- append-only contract can be stated, and it is the strongest statement available in this schema;
-- `projection_checkpoints` is granted `UPDATE` because a checkpoint is overwritten by design.
grant select, insert on public.graph_events to llmwiki_app;
grant select, insert, update on public.projection_checkpoints to llmwiki_app;
