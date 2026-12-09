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
-- ## Why the log is append-only, and what actually enforces it
--
-- The log is the source of truth a read model is rebuilt FROM. An UPDATE would make the log
-- disagree with the projection it produced and leave no evidence of the disagreement; a DELETE
-- would erase the only record that a fact was ever stated. So a correction is a NEW event on the
-- same stream at the next `stream_version`, or a new stream for a new identity. Nothing is
-- rewritten.
--
-- TWO INDEPENDENT BARRIERS hold that, at two different layers, and either one alone would be a
-- single point of failure:
--
--   1. PRIVILEGE. This file revokes `update` and `delete` on `public.graph_events` from the
--      application role, and the revoke is not decoration -- it is the only thing that can
--      subtract. `migration_rls_tenancy.sql` runs BEFORE this file (it is earlier in the runner's
--      list, and it is the file that creates the role), and it grants
--      `select, insert, update, delete on all tables in schema public` plus the matching
--      `alter default privileges` for tables created later. A table-level `grant select, insert`
--      below therefore ADDS nothing to what the role already holds: in SQL, grants are additive
--      and no grant can take a privilege away. The `revoke` is what removes the two write
--      privileges the tenancy migration handed over.
--
--   2. POLICY. Row-level security is enabled and FORCED on this table and there is no UPDATE policy
--      and no DELETE policy, so an unprivileged session that somehow still held the privilege
--      would match no policy and reach no row. `graph_events` carries SELECT and INSERT policies
--      only. That is why the policies are split rather than written as the customary single
--      `FOR ALL` policy: a `FOR ALL` policy would re-permit the two commands this table must
--      refuse.
--
-- Neither barrier reaches an owner or a superuser connection: an owner can grant itself back, and
-- a superuser bypasses both privilege checks and row-level security. That is stated rather than
-- hidden, and it is why the append-only guarantee is a property of the APPLICATION's access path
-- (the role and the policies below) rather than of the table's storage.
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
-- `graph_events` carries two policies -- SELECT and INSERT -- and neither an UPDATE nor a DELETE
-- policy, deliberately: the append-only half that a policy can enforce is the ABSENCE of those two
-- policies, which is why the set is split rather than written as the customary single `FOR ALL`
-- policy. The predicate is the same in both, and a `FOR ALL` policy would re-permit every command
-- this table must refuse. `projection_checkpoints` carries the customary single policy, because a
-- checkpoint is a row that is meant to be overwritten.
--
-- A database migrated by an earlier revision of this file still carries
-- `tenant_isolation_update on public.graph_events`. That policy is DROPPED below and never
-- recreated, so re-running this file is what removes it -- `drop policy if exists` is the
-- migration, and its absence of a matching `create` is the intent.
--
-- ## Additive only, plus the one object this file CONVERGES
--
-- Two `create table if not exists`, their indexes, `drop policy if exists` before each
-- `create policy` (and one that is only dropped), so re-running this file is a no-op. No existing
-- table is dropped, backfilled or migrated, and no data is rewritten -- registering it in the
-- runner's list is what gets it to a database that already exists. The one non-idempotent
-- CONSEQUENCE is intended and stated above: a database migrated by an earlier revision of this
-- file loses its UPDATE policy and its two write privileges, because that IS this file's
-- append-only guarantee.
--
-- ## Why the stream-version constraint is CONVERGED, not merely created
--
-- `create table if not exists` does NOTHING to a table that already exists. It adds no column, no
-- constraint and no index, and it reports no warning, so a database created by an earlier revision
-- of this file and a database created from this one can carry DIFFERENT constraints under the same
-- file name and neither says so. That is not hypothetical: the stream-version constraint's columns
-- changed on this branch, so a database from an earlier revision kept the narrower
-- `(stack_id, stream_kind, stream_key, stream_version)` key while a fresh database got the
-- four-column one -- and an append that shares one identity across both graphs failed on the old
-- one with `23505` on the old name, months after the file was read as up to date. Silence about a
-- divergence is the failure mode this repository documents as a green that did not run, and
-- `scripts/apply-schemas.sh --check` does not close it: its parity half compares COLUMNS, never
-- constraints (`scripts/schema-parity-check.ts`), so a constraint that never converged is reported
-- as ok. The blind spot is recorded as a follow-up in `docs/graph-event-store.md`; until a check
-- reads `pg_constraint`, converging here is the only thing that makes an existing database match
-- the declaration.
--
-- The `do` block under the table does it in two catalog-guarded halves: it drops the obsolete
-- `graph_events_stream_version_key` if it exists, and it adds the declared four-column
-- `graph_events_graph_stream_version_key` only when `pg_constraint` says it is absent -- a bare
-- `add constraint` fails on the second run, which is why the guard is a catalog read and not a
-- `if not exists`. Both halves are no-ops where their object never existed, so the file stays safe
-- to re-run any number of times and converges a database in either direction of the rename.
--
-- WHAT THIS COSTS, SAID PLAINLY: it is a `drop constraint` followed by an `add constraint`, so it
-- FAILS on a database whose rows violate the four-column key. This repository's data does not
-- matter -- the standing ruling recorded in `odd/tasks/graph-event-store.md` is that the data can
-- be dropped -- so converging anyway is correct here, and a database in that state is a database
-- to recreate rather than a reason for a permanent divergence. A database that only ever satisfied
-- the narrow key cannot be in that state: a set unique on fewer columns is unique on more of them.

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
    -- writers racing on one stream cannot both win through an application-side check. `graph_kind`
    -- is part of the key because the two graphs are two identity spaces: a wiki page and a kg
    -- entity may carry ONE identity string at the SAME version, and each continues its own chain.
    -- The name is load-bearing twice -- `event-store.ts` keys its `23505` translation on it, and
    -- the application-side chain check partitions on these same four columns -- so renaming it
    -- without that file is a bug, not a tidy-up. Declared HERE and re-converged by the `do` block
    -- immediately below, because `create table if not exists` cannot add a constraint to a table
    -- that already exists (see this file's header).
    constraint graph_events_graph_stream_version_key
        unique (stack_id, graph_kind, stream_kind, stream_key, stream_version),
    constraint graph_events_graph_kind_check check (graph_kind in ('wiki', 'kg')),
    constraint graph_events_stream_kind_check check (stream_kind in ('node', 'edge')),
    constraint graph_events_stream_version_check check (stream_version >= 1),
    constraint graph_events_schema_version_check check (schema_version >= 1));

-- ------------------------------------------------------------
-- Converge the stream-version constraint onto the declared shape
-- ------------------------------------------------------------
-- This block is the reason an existing database ends up matching the declaration above, and it is
-- not belt-and-braces: on a fresh database it is two catalog reads and two no-ops, and on a
-- database carrying the earlier revision's constraint it is the only statement in the file that
-- changes anything. The header states why `create table if not exists` cannot do this and what the
-- drop-then-add costs.
--
-- `drop constraint if exists` and the `pg_constraint` guard are BOTH conditional on the catalog, so
-- every ordering of the two constraints converges: obsolete only, declared only, both, or neither.
-- The declared name and column order are the ones above, unchanged, because `event-store.ts` keys
-- its `23505` translation on the name and its chain check on the same four columns.
do $$
begin
    -- The earlier revision's key: three tenant/identity columns plus the version. Dropped where it
    -- exists and a no-op where it never did, which is what makes a second run clean.
    alter table public.graph_events drop constraint if exists graph_events_stream_version_key;

    -- The declared key. `add constraint` has no `if not exists` form, so the guard is the catalog
    -- read: without it this block fails with `42710 constraint ... already exists` on a fresh
    -- database, where the `create table` above has just added it.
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

-- UPDATE is dropped and NOT recreated. The policy once lived here, reasoning that a correction
-- might need to touch a row; that reasoning was wrong for this table -- a correction is a new
-- event -- and the policy is now a capability nobody should hold. `drop policy if exists` removes
-- it from a database that already has it and is a no-op on a fresh one, which is what makes this
-- an idempotent migration instead of a second file.
drop policy if exists tenant_isolation_update on public.graph_events;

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
-- `projection_checkpoints` is granted `UPDATE` because a checkpoint is overwritten by design;
-- `graph_events` is granted the two read/write privileges an append needs and nothing else.
--
-- THESE GRANTS SUBTRACT NOTHING, and reading them as the append-only barrier would be a mistake:
-- the tenancy migration already gave this role `select, insert, update, delete` on every table in
-- `schema public` (and the same four through `alter default privileges`), and SQL grants are
-- additive -- granting `select, insert` to a role that holds all four is a no-op. The barrier is
-- the `revoke` immediately below, which is the one statement in this file that can take a
-- privilege away. It is guarded on the role's existence because this file must not fail on a
-- database where the tenancy migration has not run yet (a fresh volume initialized from
-- `schema.sql` alone); `revoke` of a privilege the role does not hold is a no-op in Postgres, so
-- the guarded form is also idempotent.
grant select, insert on public.graph_events to llmwiki_app;
grant select, insert, update on public.projection_checkpoints to llmwiki_app;

do $$
begin
    if exists (select 1 from pg_roles where rolname = 'llmwiki_app') then
        execute 'revoke update, delete on public.graph_events from llmwiki_app';
    end if;
end
$$;
