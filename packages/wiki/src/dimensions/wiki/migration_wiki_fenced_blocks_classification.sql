-- ============================================================
-- Migration: a captured block's kind, and its language tag verbatim
-- ============================================================
-- Run once to upgrade an existing database:
--
--   docker compose exec db psql -U aks -d aks -f /path/to/this/file
--
-- The runner owns the order, so the documented way to apply it to a live database
-- is the runner itself:
--
--   ./scripts/apply-schemas.sh postgres://aks:aks@localhost:5434/aks
--
-- It is registered in `scripts/apply-schemas.sh`'s `SCHEMA_FILES` after the file that
-- creates `wiki.fenced_blocks`, because it ALTERS that table and creates nothing of
-- its own. Nothing later reads either column, so its position below the block files is
-- the only order it needs.
--
-- It is MIRRORED in `src/dimensions/wiki/schema.sql`, so a fresh database reaches the
-- same shape from the start. The duplication is this package's existing convention
-- (see `migration_wiki_fenced_blocks.sql` and `migration_wiki_removed_fenced_blocks.sql`):
-- there is no migration runner in the application, so `schema.sql` must be
-- self-sufficient for a clean install while a live database still needs this file
-- applied. `test/dimensions/db-parity-migration.test.ts` keeps the two honest by
-- building both and diffing their CATALOGUES, not their text.
--
-- ## The classification rule these two columns exist to carry
--
--   a fence WITH a language tag  -> lang = the tag VERBATIM; kind = 'diagram' when the
--                                   tag is `mermaid` (compared CASE-INSENSITIVELY, and
--                                   only for the comparison -- never for the value)
--   a fence with NO tag          -> kind = 'code', lang = NULL (never '', never dropped)
--   everything else              -> kind = 'code'
--
-- The tag is stored with the exact characters the author wrote. Normalising it --
-- lowercasing `Mermaid` to `mermaid`, say -- would be inventing a convention over a
-- structural fact: the fence stated those characters, and a later reader that
-- round-trips the block has to reproduce them. So the comparison lowercases a COPY of
-- the tag and the column keeps the original.
--
-- ## Why `kind` is NOT NULL with a default, and why `lang` is nullable with none
--
-- Every row a database has today was captured from a fence and classified by nothing at
-- all, so 'code' is the only population that is true of it: the value is what the rule
-- above assigns to every fence that is not a diagram, and no stored row can be shown to
-- be a diagram, because nothing ever asked. The default is therefore the whole backfill
-- -- a `kind = 'diagram'` update here would invent a classification no row carries
-- evidence for.
--
-- `lang` is different in kind, not in degree: the absence of a tag is an ABSENT value,
-- so the column is nullable and has no default. A default of `''` would spell "no tag"
-- with a zero-length tag, and no consumer could tell that from a fence whose tag really
-- was empty. That distinction is pinned by the store's suite rather than left to
-- convention.
--
-- ## What this file deliberately does not do
--
-- No data. No `insert`, no `update`, no backfill beyond the column defaults: `kind`
-- reads 'code' for every existing row because a default is what the DDL says, and
-- `lang` reads NULL because nothing was ever recorded. Recomputing either from the
-- stored `block` would be a capture that did not happen, and the next capture of each
-- source writes both columns from the bytes it reads.
--
-- Every statement is idempotent (`add column if not exists`, `drop constraint if
-- exists`), so re-running it on an up-to-date database is a no-op and this file can be
-- applied twice without a trace.
-- ============================================================

-- What the block IS, from a closed set of two. NOT NULL with a default of 'code' so a
-- database that already holds rows gains the value the rule gives every non-diagram
-- fence; the check below is what makes the pair a fact rather than a comment.
alter table wiki.fenced_blocks
    add column if not exists kind text not null default 'code';

-- The fence's language tag, EXACTLY as the opening line wrote it, or NULL when the
-- opening line carried no tag at all. Nullable and undefaulted on purpose: absence is
-- not a zero-length string, and a later reader must be able to tell the two apart.
alter table wiki.fenced_blocks
    add column if not exists lang text;

-- `drop ... if exists` then `add` is the idempotent pair this repository already uses
-- (`migration_kg_ontology_verdict.sql`): Postgres has no `add constraint if not
-- exists`. The predicate is spelled identically to the mirror in `schema.sql`, so the
-- migrated and the fresh catalogue carry the same constraint definition.
alter table wiki.fenced_blocks
    drop constraint if exists valid_block_kind;
alter table wiki.fenced_blocks
    add constraint valid_block_kind
    check (kind in ('code', 'diagram'));
