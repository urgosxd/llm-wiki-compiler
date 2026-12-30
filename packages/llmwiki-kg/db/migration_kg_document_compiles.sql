-- ============================================================
-- Migration: the document compile ledger
-- ============================================================
-- Apply it after `schema.sql`, or -- which is what an operator actually does -- let
-- `scripts/apply-schemas.sh` apply it in the order that file registers, where it is APPENDED at
-- the end because it alters no existing table and depends only on `public.stacks` and
-- `public.stack_documents`.
--
--   docker compose exec -T db psql -U aks -d aks -f /path/to/this/file
--
-- MIRRORED FROM `packages/llmwiki-kg/db/schema.sql`, GROUP 21, in the same idempotent form and
-- with the same effect. `schema.sql` is the container's own init script, so a fresh volume gets
-- this table from it and never runs this file; this file is the upgrade a database that already
-- exists needs. Keep both in step, for the reason `migration_contradiction_findings.sql` states,
-- and note that `scripts/schema-parity-check.ts` compares a live database against every
-- registered file, so drift between the two shows up as a parity failure instead of as a silent
-- difference.
--
-- ## What one row records, and why the key is a tuple
--
-- One row per document compile that `mode:"changed"` completed: which document of which Stack was
-- compiled, under WHICH version identity (the extraction model, the extraction prompt schema and
-- the resolved ontology) and over WHICH chunk state (`chunks_hash` is the SHA-256 of the ordered
-- `document_chunks.content_hash` values). A later changed-mode run skips the document's LLM
-- extraction exactly when a row exists for the same
-- `(stack_id, document_id, model_version, prompt_version, ontology_version)` carrying the same
-- `chunks_hash`.
--
-- The unique constraint is that lookup key, so a recompile of a changed document updates the ONE
-- row it already has (`compiled_at` moves, `chunks_hash` follows the new chunks) instead of
-- appending a history nobody reads. The version columns are part of the key rather than compared
-- by hand, so changing the model, the prompt contract or the ontology declaration is a new key
-- and therefore a cache miss by construction.
--
-- ## Why `id` exists beside the unique constraint
--
-- Every KG table of this family carries a `uuid` primary key with `gen_random_uuid()`, and the
-- uniqueness the ledger is keyed by lives in the named constraint below, so a reader can address
-- a row by id while the upsert conflicts on the key tuple.
--
-- ## Cascades
--
-- Both foreign keys cascade: forgetting a document or deleting a Stack leaves no ledger row about
-- rows that no longer exist. The ledger is a compile cache, never an audit log -- the document's
-- audit blob carries the compile's own record.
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
