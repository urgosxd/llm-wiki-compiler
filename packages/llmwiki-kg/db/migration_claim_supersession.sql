-- ============================================================
-- Migration: claim supersession (a retired claim is marked, never deleted)
-- ============================================================
-- Run once to upgrade an existing database without losing data:
--
--   docker compose exec db psql -U aks -d aks -f /path/to/this/file
--
-- It is ALSO registered in `scripts/apply-schemas.sh`, immediately after `schema.sql`, so a
-- database built by the runner reaches the same shape and no environment silently misses the
-- columns. The same DDL is mirrored into `schema.sql` too, because that file is the
-- container's own init script and a fresh volume never runs this list; the duplication is
-- this package's existing convention (see `migration_kg_ontology_verdict.sql`).
--
-- ## Non-destructive by construction
--
-- No `drop table`, no `drop column`, no `truncate`, no rebuild, no volume reset and no
-- UPDATE. Every column arrives through `add column if not exists` and every index through
-- `create index if not exists`, so re-running this file on an up-to-date database is a no-op.
-- Each new column is nullable with NO default, which makes it a catalog-only change that
-- rewrites no row: every row that exists when this runs is current by definition.
--
-- ## What the columns mean
--
-- `superseded_at` non-null means the row was superseded at that instant; null means it is
-- current, so ONE timestamp is the single source of truth and no second flag can disagree
-- with it. `superseded_by` names what superseded it (an opaque reference, deliberately NOT a
-- foreign key) and `superseded_reason` records why. A superseded row is KEPT, so as-of
-- queries and history recovery stay possible.
--
-- Supersession is NOT `verified`: flipping that flag changes `?verified_only=true` export
-- membership, so it is neither supersession nor reversible.
alter table stack_documents add column if not exists superseded_at timestamptz;
alter table stack_documents add column if not exists superseded_by text;
alter table stack_documents add column if not exists superseded_reason text;
alter table ontology_relationships add column if not exists superseded_at timestamptz;
alter table ontology_relationships add column if not exists superseded_by text;
alter table ontology_relationships add column if not exists superseded_reason text;

-- Serve the current-row filter and as-of reads. Neither index is unique: one current row per
-- `storage_path` is the engine's job once it marks rows, and a uniqueness rule here would
-- reject the second version the ingest path legally writes before anything is superseded.
-- Measured cost of this file on a live database: both indexes build under a SHARE lock, which
-- blocks writes (not reads) on the two tables while they build. On an empty or small table
-- that is milliseconds; on a large one, run it in a maintenance window.
create index if not exists idx_docs_current on stack_documents (stack_id, storage_path) where superseded_at is null;
create index if not exists idx_rels_current on ontology_relationships (stack_id) where superseded_at is null;
