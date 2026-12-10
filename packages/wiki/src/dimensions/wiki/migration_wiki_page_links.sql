-- ============================================================
-- wiki.page_links — the wiki topology projection: from/to, with validity
--
-- ## Why this file exists beside `schema.sql`'s copy
--
-- `schema.sql` is the schema of RECORD and it already declares this table, so a fresh
-- install reaches it there. A database that exists TODAY reaches its shape through the
-- migration list instead, and `create table if not exists` in `schema.sql` is not enough
-- to prove the two paths agree: a table that only the fresh install has is exactly the
-- split brain `test/dimensions/db-parity-migration.test.ts` exists to catch -- it builds
-- a database from the FROZEN pre-migration snapshot plus every registered migration and
-- compares it against a fresh install. So the DDL is mirrored here, statement for
-- statement, and registered in `scripts/apply-schemas.sh`.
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
-- Idempotent and non-destructive: `if not exists` everywhere and the policy is dropped
-- before it is re-created, so a second apply is a no-op -- and a database that already
-- reached this shape through the mirror is left exactly as it was.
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

-- ============================================================
-- Row-level security, the wiki schema's shape
-- ============================================================
-- Enabled AND forced, with the predicate every other wiki table uses -- `nullif` on the
-- tenant GUC so an unset or empty setting matches nothing instead of raising on a
-- malformed uuid cast. FORCE matters because the table OWNER would otherwise bypass its
-- own policy. Both halves of the policy are written, so a write that moves a row to
-- another tenant is refused rather than silently accepted by an omitted `with check`.
alter table wiki.page_links enable row level security;
alter table wiki.page_links force row level security;

drop policy if exists tenant_isolation on wiki.page_links;
create policy tenant_isolation on wiki.page_links
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- The grant is not boilerplate: `migration_rls_tenancy.sql` grants on tables that
-- existed when it ran, so a table created later has to grant for itself or the
-- application role can see it and not use it.
grant select, insert, update, delete on wiki.page_links to llmwiki_app;
