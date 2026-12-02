-- ============================================================
-- Migration: claim force (a stored relationship states polarity and modality)
-- ============================================================
-- Run once against an existing database, after `schema.sql`, or -- which is what an operator
-- actually does -- let `scripts/apply-schemas.sh` apply it in the order that file registers it.
--
--   docker compose exec -T db psql -U aks -d aks -f /path/to/this/file
--
-- MIRRORED FROM `packages/llmwiki-kg/db/schema.sql`, in the same idempotent form and with the same
-- effect. `schema.sql` is the container's own init script, so a fresh volume gets all of this from
-- it and never runs this file; this file is the upgrade a database that already exists needs. Keep
-- both in step: `scripts/schema-parity-check.ts` compares a live database against every registered
-- file, so drift between the two shows up as a parity failure instead of as a silent difference.
--
-- ## Why the graph needs a force at all
--
-- `ontology_relationships` could only ever state one thing: that an edge HOLDS. `polarity` and
-- `modality` were not columns, so the claim normalizer projected `positive` / `asserted` as
-- structural constants (`core/contradiction/normalize.ts`) and every compiled edge reached the
-- semantic engine as a plain affirmation. Measured consequence: "requires redis" and "does not
-- require redis" arrive as two identical affirmations about two objects, the deterministic
-- `opposed_polarity` guard cannot fire, and a real denial is reported as nothing at all. The
-- payload was the defect, not the engine.
--
-- This closes ONE of the eight false-positive classes registered in
-- `docs/contradiction-false-positives.md` -- case 5, "possibility vs obligation: modality and
-- polarity lost during normalization". It closes none of the other seven, and the deterministic
-- tiers a finding later carries are unchanged by it.
--
-- ## Non-destructive by construction
--
-- No `drop table`, no `drop column`, no `truncate`, no rebuild, no volume reset and no UPDATE. Both
-- columns arrive through `add column if not exists`, are nullable and carry NO default, so this is
-- a catalog-only change that rewrites no row -- and a row that states no force means exactly what
-- it meant before this file ran: a positive assertion (`S10`, and the normalizer's fallback).
--
-- ## Why the columns are NULLable instead of `not null default 'positive'`
--
-- A default would make every row assert a force whether or not its source ever stated one, and it
-- would erase the difference between "this document said it holds" and "nothing here said". NULL
-- is that difference. The vocabulary is enforced by the two CHECKs below, so an unadmitted value
-- cannot reach a row; a NULL is not an unknown value, it is the absence of a stated one.
--
-- ## O1 = A: the force is part of the assertion's identity
--
-- `unique_edge_per_stack` was `(stack_id, from_entity_id, to_entity_id, type)`, so two assertions
-- that differ ONLY in force could not both exist: "servicio-pagos requires redis" and "servicio-pagos
-- does not require redis" collapsed onto one row and the second silently overwrote the first. The
-- constraint now carries `polarity` and `modality`, which is what lets a denial be said about the
-- same object as its affirmation -- the whole reason a contradiction is expressible at all.
--
-- `unique_edge_identity_per_stack` carries them for the same reason, and it is NOT decorative: its
-- key is `lower(btrim(predicate))`, which two force-differing assertions share, so leaving it alone
-- would have kept the collapse this file removes. `identity_key` itself is unchanged and no row is
-- rewritten; only the constraint's column list grows.
--
-- ### `nulls not distinct`, and why it is load-bearing
--
-- PostgreSQL treats NULLs as DISTINCT in a unique index, so a 6-column constraint without this
-- clause would stop deduplicating every row written before this file ran (and every writer that
-- names no force): two identical legacy rows would both be admitted. `NULLS NOT DISTINCT` (15+)
-- makes NULL compare equal to NULL, which is what keeps the upsert's "one row per identity"
-- promise intact for a row that states nothing.
--
-- ### The consequence for every `on conflict`
--
-- An `on conflict (stack_id, from_entity_id, to_entity_id, type)` target can no longer infer this
-- constraint, because the inference has to match an index's column list. Every writer was updated
-- in the same change: `core/document-consolidation.ts` (which names the force and its six-column
-- target), `core/consolidation.ts` (the backfeed writer, which names no force and therefore
-- collides on `NULL, NULL` exactly as it collided on four columns before), and the pinned
-- upsert in `schema-identity-evidence.test.ts`. A deployment that runs this file against an OLDER
-- build of the server would break those writers, so the server and this migration travel together.
--
-- ### What it still does not allow
--
-- Two assertions about the same object that differ in neither force are still one row, and two
-- assertions that differ only in the PREDICATE are still one row when both fold to one `type`
-- (that is the collision `RelationCollision` reports). Nothing here changes either.

alter table ontology_relationships add column if not exists polarity text;
alter table ontology_relationships add column if not exists modality text;

-- The admitted vocabularies, closed at the database because a value the validator does not admit
-- must not be storable: the semantic guards key their opposition table on `modality:polarity`, and
-- a seventh spelling would silently match no entry and be read as "no contradiction asserted".
alter table ontology_relationships drop constraint if exists valid_relationship_polarity;
alter table ontology_relationships add constraint valid_relationship_polarity
    check (polarity is null or polarity in ('positive', 'negative'));

alter table ontology_relationships drop constraint if exists valid_relationship_modality;
alter table ontology_relationships add constraint valid_relationship_modality
    check (modality is null or modality in ('asserted', 'possible', 'required', 'prohibited'));

alter table ontology_relationships drop constraint if exists unique_edge_per_stack;
alter table ontology_relationships add constraint unique_edge_per_stack
    unique nulls not distinct (stack_id, from_entity_id, to_entity_id, type, polarity, modality);

alter table ontology_relationships drop constraint if exists unique_edge_identity_per_stack;
alter table ontology_relationships add constraint unique_edge_identity_per_stack
    unique nulls not distinct (stack_id, from_entity_id, to_entity_id, identity_key, polarity, modality);
