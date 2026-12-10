-- ============================================================
-- Migration: which documents stated a relationship
-- ============================================================
-- Run once against an existing database, after `schema.sql`, or -- which is what an operator
-- actually does -- let `scripts/apply-schemas.sh` apply it in the order that file registers it.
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
-- ## Why a second support table, and why it mirrors `entity_source_documents` exactly
--
-- `entity_source_documents` answers "which documents contributed to this ENTITY". Nothing answered
-- the same question for an edge, so `forgetDocumentRows` could not retire a relationship this
-- source alone stated: `kg_evidence.candidate_ref` for a relationship is a RUN-SCOPED TEXT KEY
-- (`relationship:<documentId>:<from>|<predicate>|<to>`), never the relationship's UUID. This table
-- is that answer, with the same four columns, the same composite primary key, the same two indexes
-- and the same tenancy as its entity sibling, so a reader who knows one knows the other.
--
-- ## A ROW HERE IS EVIDENCE OF SUPPORT. ABSENCE IS UNKNOWN, NEVER "UNSUPPORTED"
--
-- Every relationship written before this file existed has ZERO rows here, and so does every row a
-- path that holds no document wrote (a backfeed, a consolidation, a repair). A retirement rule that
-- read absence as ownership would delete the whole pre-existing graph on the first retraction, so
-- the rule that reads this table is two `exists` clauses -- "this source supports it" AND "nothing
-- else does" -- and an edge with no rows at all satisfies neither. The attribution is added going
-- forward; it is never inferred backwards.
--
-- ## What each column means
--
--   relationship_source_documents.relationship_id  the stored `ontology_relationships.id` the
--                                                  document stated; cascades with the edge
--   relationship_source_documents.document_id      the `stack_documents` row that stated it. It does
--                                                  NOT cascade: a document that still has attribution
--                                                  cannot be deleted at all (S21b), because a cascade
--                                                  would erase the attribution with no fact in the log
--                                                  to replay
--   relationship_source_documents.stack_id         the Stack both belong to, which is what the
--                                                  tenancy policy below filters on
--   relationship_source_documents.contributed_at   when this document was last recorded as its
--                                                  witness; a re-ingest keeps the first instant,
--                                                  because the write is `on conflict do nothing`
--   relationship_source_documents.detached_at      when this document STOPPED being a source of the
--                                                  edge, or NULL while it still is (S21, S21a). The
--                                                  row is closed by a mark and never erased, and the
--                                                  reads that serve attribution filter it
--
-- ## Tenancy
--
-- `migration_rls_tenancy.sql` lists the tables that existed when it was written, so this one carries
-- its own `enable`/`force`/`policy` triple, as every later KG table does. The predicate is that
-- file's uniform id-only one, unchanged:
--
--   stack_id = nullif(current_setting('app.stack_id', true), '')::uuid
--
-- A missing binding fails CLOSED, which is why the writer binds `app.stack_id` before it inserts,
-- and FORCE matters because the application connects as the table OWNER in some deployments. The
-- grants to `llmwiki_app` need no statement here: this file is registered BEFORE the tenancy
-- migration, whose `grant ... on all tables in schema public` therefore covers it.
create table if not exists relationship_source_documents (
    relationship_id uuid not null references ontology_relationships(id) on delete cascade,
    document_id uuid not null references stack_documents(id) on delete restrict,
    stack_id uuid not null references stacks(id) on delete cascade,
    contributed_at timestamptz not null default now(),
    detached_at timestamptz,
    primary key (relationship_id, document_id)
);

create index if not exists idx_rsd_relationship on relationship_source_documents(relationship_id);
create index if not exists idx_rsd_doc on relationship_source_documents(document_id);

alter table relationship_source_documents enable row level security;
alter table relationship_source_documents force row level security;

drop policy if exists tenant_isolation on relationship_source_documents;
create policy tenant_isolation on relationship_source_documents
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);
