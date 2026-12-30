-- ============================================================
-- Migration: the L2 chunk extraction cache
-- ============================================================
-- Apply it after `schema.sql`, or -- which is what an operator actually does -- let
-- `scripts/apply-schemas.sh` apply it in the order that file registers, where it is APPENDED at
-- the end because it alters no existing table and depends only on `public.stacks`.
--
--   docker compose exec -T db psql -U aks -d aks -f /path/to/this/file
--
-- MIRRORED FROM `packages/llmwiki-kg/db/schema.sql`, GROUP 22, in the same idempotent form and
-- with the same effect. `schema.sql` is the container's own init script, so a fresh volume gets
-- this table from it and never runs this file; this file is the upgrade a database that already
-- exists needs. Keep both in step, for the reason `migration_kg_document_compiles.sql` states, and
-- note that `scripts/schema-parity-check.ts` compares a live database against every registered
-- file, so drift between the two shows up as a parity failure instead of as a silent difference.
--
-- ## What one row records, and why the key is the version tuple
--
-- One row per chunk extraction that `mode:"changed"` completed: the RAW provider answer
-- (`argumentsJson` payload as a jsonb object) for one chunk of one Stack under one version
-- identity. The key is `(stack_id, content_hash, model_version, prompt_version, ontology_version)`
-- -- the tenant, the chunk's effective content hash (the `document_chunks.content_hash`, or the
-- SHA-256 of its body when a legacy row carries none) and the three extraction versions. Changing
-- the model, the prompt contract or the ontology declaration is therefore a new key and a cache
-- miss by construction, and a retry upserts `raw` and moves `cached_at` on the one row it already
-- has instead of appending a history nobody reads.
--
-- ## Cascades
--
-- The Stack foreign key cascades: deleting a Stack leaves no cached extraction about rows that no
-- longer exist. The cache is an optimization, never an audit log -- the chunk row, the ledger and
-- the graph's own events carry the facts.
--
-- ## Tenancy
--
-- `migration_rls_tenancy.sql` lists the tables that existed when it was written, so this table
-- carries its own `enable`/`force`/`policy` triple here, as every later KG table does. The
-- predicate is that file's uniform id-only one, unchanged, with an explicit `with check` so an
-- insert bound to another Stack is refused as well:
--
--   stack_id = nullif(current_setting('app.stack_id', true), '')::uuid
--
-- A missing binding fails CLOSED, which is why the writer binds `app.stack_id` before it reads or
-- writes, and FORCE matters because the application connects as the table OWNER in some
-- deployments.
--
-- ## Grants
--
-- This file is APPENDED at the end of `scripts/apply-schemas.sh`, after `migration_rls_tenancy.sql`,
-- so on a runner-built database the role `llmwiki_app` already exists and the tenancy migration's
-- `alter default privileges` may or may not have reached a table created in another role. The
-- grant is therefore GUARDED on the role's existence, the form `schema.sql` GROUP 18 uses for a
-- file that also runs before the role exists on a fresh volume; a replay is a no-op.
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
