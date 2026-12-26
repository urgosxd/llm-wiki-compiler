-- ============================================================
-- Migration: the assessment cache's closed classification vocabulary (widening, idempotent, no data change)
-- ============================================================
-- Run once against an existing database, after `schema.sql`, or -- which is what an operator
-- actually does -- let `scripts/apply-schemas.sh` apply it in the order that file registers.
--
--   docker compose exec -T db psql -U aks -d aks -f /path/to/this/file
--
-- MIRRORED FROM `packages/llmwiki-kg/db/schema.sql`, in the same idempotent form and with the same
-- effect. `schema.sql` is the container's own init script, so a fresh volume gets the widened
-- constraint from its own `create table` block and never runs this file; this file is the upgrade
-- a database that already exists needs. Keep both in step, for the reason
-- `migration_kg_retirement.sql` states: a mirror that drifts from its migration is two shapes of
-- one schema, and `scripts/schema-parity-check.ts` compares a live database against every
-- registered file, so drift shows up as a parity failure instead of as a silent difference.
--
-- ## Why the constraint is DROPPED AND RE-ADDED
--
-- `valid_cache_classification` mirrors the CLOSED union `SemanticClassification`
-- (`packages/llmwiki-kg/ts/src/core/semantic/types.ts`), and that union has EIGHT members since
-- `inverted_ordering` joined it (`odd/tasks/inverted-ordering-class.md`, S3). The CHECK still
-- listed the first seven, so the eighth value was refused at the write with SQLSTATE `23514`
-- although `recordAssessment` and `assessPairWithCache` (`core/registry/assessment-cache.ts`) are
-- typed on the union and can produce it -- a value the code is allowed to hold and the database
-- was not, which is the drift this file ends. Postgres has no `add constraint if not exists` and
-- no `alter constraint` for a CHECK body, so the widening is `drop constraint if exists` followed
-- by `add constraint`: re-running this file on an up-to-date database leaves the identical
-- constraint, which matters because `scripts/apply-schemas.sh` replays its whole list on every
-- apply.
--
-- ## Widened, never opened
--
-- The vocabulary stays CLOSED. The eight literals below are the whole union and a value outside
-- them is still refused by the database rather than served back to a reader as a verdict nothing
-- can interpret, which is the property the constraint exists for.
--
-- ## Non-destructive by construction
--
-- No `drop table`, no `drop column`, no `create index`, no `truncate`, no rebuild, no UPDATE and
-- NO BACKFILL: every row a database already holds states one of the seven values the previous
-- CHECK accepted, and a wider CHECK accepts every one of them. No row is read, written or
-- rewritten, and the constraint is a catalog-only change.
alter table semantic_assessment_cache drop constraint if exists valid_cache_classification;
alter table semantic_assessment_cache add constraint valid_cache_classification
    check (classification in
        ('compatible', 'equivalent', 'direct_contradiction', 'temporal_change', 'context_mismatch',
         'partial_conflict', 'inverted_ordering', 'insufficient_information'));
