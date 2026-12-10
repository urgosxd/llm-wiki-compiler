-- ============================================================
-- wiki.page_nodes -- the wiki topology projection: which CONCEPTS exist, with validity
--
-- ## Why there is a node table at all
--
-- Spec S1 states the topology as "que conceptos existen y que enlaces los unen": nodes AND edges.
-- `wiki.page_links` is the edge half, and an empty edge diff says nothing about a page that
-- vanished while its outgoing edges happened to be empty -- a NODE omission was as invisible as an
-- EDGE omission was before the reconciliation backstop. So the node set gets a table of its own,
-- from the same log, and is diffed with the same anti-join shape and the same population counts.
--
-- ## Why this file exists beside `schema.sql`'s copy
--
-- Same reason as `migration_wiki_page_links.sql`: `schema.sql` is the schema of RECORD, so a fresh
-- install reaches the table there, while a database that exists TODAY reaches it through the
-- migration list. `test/dimensions/db-parity-migration.test.ts` builds a database from the FROZEN
-- pre-migration snapshot plus every registered migration and compares it against a fresh install,
-- so a table only one of the two paths has fails there instead of in production.
--
-- ## Why this table is NOT `wiki.pages`
--
-- `wiki.pages` has exactly ONE writer: the markdown compiler. A projector writing it too would make
-- the stored page depend on which of the two ran last (S3). The node projection is a table of its
-- own, and `wiki.pages` stays the READ MODEL this projection is diffed against.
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
-- log keeps the history, and a row per validity interval here would be a second copy of it, leaving
-- two authorities for one fact. A retired row is NEVER deleted, for the same reason a withdrawn edge
-- keeps its row: deleting it is what would make a replay and this table disagree.
--
-- ## The check constraint is what makes the zero-length rule a rule
--
-- `topology-projection.ts` SKIPS a declaration and a retirement that carry the SAME instant, because
-- "valid for no time" and "never existed" are the same fact about the topology and only one of them
-- can be written down. Without this constraint that skip would be a convention; with it, the row the
-- naive apply would build is refused loudly (`page_nodes_vigencia_check`), exactly as
-- `page_links_vigencia_check` refuses the edge counterpart.
--
-- Idempotent and non-destructive: `if not exists` everywhere and the policy is dropped before it is
-- re-created, so a second apply is a no-op -- and a database that already reached this shape through
-- the mirror is left exactly as it was.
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

-- ============================================================
-- Row-level security, the wiki schema's shape
-- ============================================================
-- Enabled AND forced, with the predicate every other wiki table uses -- `nullif` on the tenant GUC
-- so an unset or empty setting matches nothing instead of raising on a malformed uuid cast. FORCE
-- matters because the table OWNER would otherwise bypass its own policy. Both halves of the policy
-- are written, so a write that moves a row to another tenant is refused rather than silently
-- accepted by an omitted `with check`.
alter table wiki.page_nodes enable row level security;
alter table wiki.page_nodes force row level security;

drop policy if exists tenant_isolation on wiki.page_nodes;
create policy tenant_isolation on wiki.page_nodes
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid)
    with check (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- The grant is not boilerplate: `migration_rls_tenancy.sql` grants on tables that existed when it
-- ran, so a table created later has to grant for itself or the application role can see it and not
-- use it.
grant select, insert, update, delete on wiki.page_nodes to llmwiki_app;
