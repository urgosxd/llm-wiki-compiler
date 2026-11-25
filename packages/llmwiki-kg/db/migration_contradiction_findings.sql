-- ============================================================
-- Migration: durable contradiction findings
-- ============================================================
-- Run once against an existing database, after `schema.sql` and after every migration that
-- creates `public.stacks`, or -- which is what an operator actually does -- let
-- `scripts/apply-schemas.sh` apply it in the order that file registers.
--
--   docker compose exec -T db psql -U aks -d aks -f /path/to/this/file
--
-- MIRRORED FROM `packages/llmwiki-kg/db/schema.sql`, in the same idempotent form and with the same
-- effect. `schema.sql` is the container's own init script, so a fresh volume gets this table from
-- it and never runs this file; this file is the upgrade a database that already exists needs. Keep
-- both in step, for the reason `migration_claim_supersession.sql` states: an operator migration the
-- runner never applies is a deployment that silently misses the table, and a mirror that drifts
-- from its migration is two shapes of one schema. `scripts/schema-parity-check.ts` compares a live
-- database against every registered file, so drift between the two shows up as a parity failure
-- instead of as a silent difference.
--
-- ## One table, and why the finding needs to be stored at all
--
-- Every other rule's finding is re-derivable: it is a function of stored rows and the next lint pass
-- produces it again. A semantic contradiction is not. `lintKgStack`
-- (`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:132`) takes `[Database, string]` -- an arity
-- a type test guards -- so no lint pass can reach the contradiction engine, and the engine's answer
-- costs a billed call that is not repeated for free. Without a row, the finding is told to the user
-- once, in one response body, and is unreachable forever.
--
-- ## `(stack_id, finding_id)` is the idempotency mechanism, not just a key
--
-- `finding_id` is the `kgf:` hash `core/lint/finding-id.ts` derives from the finding's own content,
-- so the same contradiction assesses to the same id on every compile. The primary key turns that
-- into an upsert: a re-assessment updates the row it already has instead of appending a second one,
-- and a Stack's findings endpoint reports one disagreement once.
--
-- The Stack is part of the key because two Stacks holding the same finding id hold two findings,
-- exactly as `kg_finding_acceptances` states for a decision. A global key on `finding_id` alone
-- would let the first Stack to store a finding answer another Stack's read.
--
-- ## `evidence_fingerprint` binds the row to what it was judged against
--
-- The finding id hashes the finding's OWN fields and says nothing about the graph that produced it,
-- so a row carrying only the id would be an unfalsifiable claim: the contradiction could be
-- resolved, the rows could change, and the stored judgement would still read as true. The
-- fingerprint is an `ev1:` hash of the change set the assessment judged
-- (`core/lint/contradiction-evidence.ts`, over the ONE derivation in
-- `packages/foundation/src/contradiction-key.ts`) -- the Stack, the touched entity row ids and the
-- number of relationships the compile wrote -- so a stored judgement whose evidence no longer exists
-- is detectable rather than trusted.
--
-- ## `runs`, `first_seen_at`, `last_seen_at` and `status`
--
-- A re-assessment moves `last_seen_at` and increments `runs`; it must never move `first_seen_at`
-- (when the graph first disagreed is history) and never overwrite `status` (a human's decision about
-- this finding is not the compile's to erase). Those two columns are therefore written by the INSERT
-- only, and the store's `on conflict ... do update` list simply omits them.
--
-- ## Nothing here alters an existing table
--
-- `create table if not exists` on a table no database holds an older shape of, and the tenancy
-- triple below, which is idempotent by nature (`drop policy if exists` immediately before
-- `create policy`). No `alter table` of `stacks` or of any other existing relation, no column type
-- change, no backfill and no data rewrite: re-running this file on an up-to-date database is a
-- no-op.
--
-- No extra index: every read and every write is `stack_id = ...` with `finding_id`, and the primary
-- key's first column serves that prefix.
create table if not exists kg_contradiction_findings (
    stack_id uuid not null references stacks(id) on delete cascade,
    finding_id text not null,
    rule text not null,
    threat text not null,
    tier text not null,
    class text not null,
    subject text not null,
    message text not null,
    evidence_fingerprint text not null,
    status text not null default 'reported',
    runs integer not null default 1,
    first_seen_at timestamptz not null default now(),
    last_seen_at timestamptz not null default now(),
    primary key (stack_id, finding_id));

-- ------------------------------------------------------------
-- Tenancy
-- ------------------------------------------------------------
-- `migration_rls_tenancy.sql` lists the tables that existed when it was written, so this table
-- carries its own `enable`/`force`/`policy` triple here, as `kg_evidence` and
-- `kg_classification_log` do at the bottom of `schema.sql`. The predicate is that file's uniform
-- id-only one, unchanged:
--
--   stack_id = nullif(current_setting('app.stack_id', true), '')::uuid
--
-- NULLIF is not decoration: a setting explicitly reset to the empty string would otherwise raise
-- 22P02 on `''::uuid` instead of failing closed. A missing binding fails CLOSED, which is why the
-- store binds `app.stack_id` before it writes or reads. FORCE matters because the application
-- connects as the table OWNER in some deployments, where a policy that did not bind the owner would
-- govern nothing.
alter table kg_contradiction_findings enable row level security;
alter table kg_contradiction_findings force row level security;

drop policy if exists tenant_isolation on kg_contradiction_findings;
create policy tenant_isolation on kg_contradiction_findings
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);
