-- ============================================================
-- Migration: what a contradiction quarantines, and the block that holds it
-- ============================================================
-- Run once against an existing database, after `schema.sql` and after every
-- `migration_contradiction_*.sql` file that shapes the findings table, or -- which is what an
-- operator actually does -- let `scripts/apply-schemas.sh` apply it in the order that file
-- registers.
--
--   docker compose exec -T db psql -U aks -d aks -f /path/to/this/file
--
-- MIRRORED FROM `packages/llmwiki-kg/db/schema.sql`, in the same idempotent form and with the same
-- effect. `schema.sql` is the container's own init script, so a fresh volume gets all of this from
-- it and never runs this file; this file is the upgrade a database that already exists needs. Keep
-- both in step, for the reason `migration_contradiction_findings.sql` states, and note that
-- `scripts/schema-parity-check.ts` compares a live database against every registered file, so drift
-- between the two shows up as a parity failure instead of as a silent difference.
--
-- ## Why the provenance is a NULLABLE `document_id` on the findings table
--
-- A finding is a conclusion about GRAPH ROWS, and the rows can be written by paths that hold no
-- document at all: a backfeed, a consolidation, a repair. `document_id` records the compile
-- request's own document when there was one, and NULL is the honest answer when there was not --
-- never a default, and never a foreign id invented to fill the column. NOT NULL would force every
-- such producer to name a document it does not have.
--
-- `on delete set null` rather than `on delete cascade`: deleting the document that first stated a
-- contradiction does not make the contradiction true again, so the finding survives and its
-- provenance becomes what it now is -- unknown.
--
-- ## Why the affected rows are a TABLE and not an array
--
-- `evidence_fingerprint` is a hash of the change set: a summary, not a list, so nothing that reads a
-- finding can tell which entity or relationship rows produced it. The quarantine question is asked
-- PER ROW -- "is this row held?" -- by every retrieval surface that serves the graph, and an array
-- column cannot answer it without a GIN index over elements nothing can join to. A join table
-- answers it with one index probe, and it is many-to-many in the direction that matters: two
-- findings that name one row are two rows here, so answering one block never silently unblocks the
-- other.
--
-- ## Why a block is its own table and not a column on the finding
--
-- A finding says what the graph disagrees about. A BLOCK says that acting on it has been suspended
-- and how that ended -- a lifecycle that starts when the judgement lands and ends when a human
-- answers it, with its own handle. Folding the two together would make "this claim is disputed" and
-- "this write is waiting for an answer" one word, and the first reader that wanted only one of them
-- would have to unpick it.
--
-- The block references the finding by its own identity, `(stack_id, finding_id)`, with
-- `on delete cascade`: a block cannot outlive what it holds, and the Stack takes both.
--
-- ## What each column means
--
--   kg_contradiction_findings.document_id   the compile request's document, or NULL
--
--   kg_contradiction_affected_rows.row_kind  `entity` or `relationship`: WHICH table the id names
--   kg_contradiction_affected_rows.row_id    that table's primary key, verbatim as the candidate
--                                            carried it -- never re-read from the graph later, so a
--                                            row that changed after the judgement is still the row
--                                            the judgement was about
--
--   kg_contradiction_blocks.block_id         the `res_` token a resolver submits, minted once
--   kg_contradiction_blocks.finding_id       the `kgf:` finding this block holds
--   kg_contradiction_blocks.status           `open`, `justified` or `rejected`
--   kg_contradiction_blocks.note             what the resolver attached to the decision, if anything
--   kg_contradiction_blocks.created_at       when the judgement opened the block
--   kg_contradiction_blocks.resolved_at      when a human answered it; NULL while nobody has
--
-- ## No CHECK constraints, exactly as the two sibling tables carry none
--
-- The closed vocabularies live in TypeScript (`core/lint/contradiction-quarantine-store.ts`) and a
-- constraint over live rows is a migration failure waiting for the first unexpected value an older
-- derivation left behind. The one place a stored value is narrowed on read is the store, where the
-- failure can name the column and the value.
--
-- ## Why the affected-rows index is the one retrieval will use
--
-- The filter asks "which of these rows are held?", scoped to a Stack: `(stack_id, row_kind, row_id)`
-- serves exactly that predicate. The primary key cannot: its leading column after `stack_id` is
-- `finding_id`, which is the column the QUESTION does not know.
--
-- ## Nothing here alters a row
--
-- `add column if not exists` with no default, `create table if not exists` on tables no database
-- holds, and the two tenancy triples, which are idempotent by nature. No column type change, no
-- backfill and no data rewrite: re-running this file on an up-to-date database is a no-op, and the
-- findings that already existed keep a NULL provenance, which is exactly true of them.
alter table kg_contradiction_findings add column if not exists document_id uuid;

-- The constraint is dropped and re-added by name rather than written inline on the column, so the
-- catalogue is IDENTICAL whichever copy created it: an inline `references` would be named by
-- Postgres, and the two copies would then have to agree on Postgres's own naming rule.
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
    -- ONE block per finding: a re-assessment keeps the block it already has, so a second compile
    -- cannot undo a justification by observing the same contradiction again. This is also the
    -- conflict target the writer uses, which is what makes the token single.
    constraint kg_contradiction_blocks_finding_key unique (stack_id, finding_id),
    constraint kg_contradiction_blocks_finding_fkey
        foreign key (stack_id, finding_id)
        references kg_contradiction_findings (stack_id, finding_id) on delete cascade);

-- ------------------------------------------------------------
-- Tenancy
-- ------------------------------------------------------------
-- `migration_rls_tenancy.sql` lists the tables that existed when it was written, so these two carry
-- their own `enable`/`force`/`policy` triple here, as their sibling findings table does. The
-- predicate is that file's uniform id-only one, unchanged:
--
--   stack_id = nullif(current_setting('app.stack_id', true), '')::uuid
--
-- A missing binding fails CLOSED, which is why the store binds `app.stack_id` before it writes, and
-- FORCE matters because the application connects as the table OWNER in some deployments.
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
