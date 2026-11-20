-- ============================================================
-- wiki holds concepts only: delete the `queries` pages, close the category,
-- and close the candidate destination that pointed into it
--
-- ## What this file does, and why the order is not negotiable
--
--   1. DELETES every `wiki.pages` row whose `page_directory` is `'queries'`.
--   2. NARROWS the `page_directory` CHECK to the single value `'concepts'`.
--   3. DELETES every `wiki.review_candidates` row whose `target_directory` is `'queries'`.
--   4. NARROWS the `target_directory` CHECK to the single value `'concepts'`.
--
-- Swapped, either delete fails its own narrowing: adding a CHECK validates the rows
-- already stored, and the database this file exists for is exactly the one that still
-- holds them. So the rows go first -- and that ordering is also what makes the CHECK
-- the proof that the delete happened. An `add constraint` that validates SEES any
-- surviving `queries` row and refuses it, so a delete that silently removed nothing
-- cannot end in a green apply. The failure is loud, at migration time, instead of a page
-- or a queue entry that lingers forever in a category no reader lists.
--
-- ## Why the candidate table is in THIS file rather than a second migration
--
-- A saved answer had two durable halves: the page it wrote and the review candidate that
-- proposed it. Removing the category from one and not the other leaves a queue holding
-- proposals to publish into a destination the publication path now refuses -- entries
-- that can never be approved, shown to a reviewer forever. One file tells one story, and
-- the single transaction below makes the two halves inseparable.
--
-- The tolerant READER is untouched: a stored candidate row or answer manifest still
-- PARSES, and this narrowing governs what can be WRITTEN, not what can be read.
--
-- ## ONE transaction, and why that is part of the design rather than a detail
--
-- The deletes are irreversible and the constraint swaps are what make them final, so the
-- four steps must not be separable: a file that commits a delete and only then touches a
-- constraint leaves, on ANY failure of the constraint step (a cancelled statement, a
-- lock timeout, a lost connection, a DDL error), a database whose saved answers are
-- gone while the WIDE constraint is still installed -- the one state the operator
-- cannot repair by re-running the file, because the rows it would delete are already
-- deleted and the category it would close is still open.
--
-- So the whole file is a single transaction with exactly ONE `commit`, at its end, and
-- nothing after it. Either every statement below lands or none does, and the database a
-- failed apply leaves behind is byte-for-byte the one it started from. `test/dimensions/
-- wiki-concepts-only-migration.test.ts` proves that behaviourally instead of trusting
-- this paragraph: it runs the file with its constraint step replaced by a statement that
-- always fails, and asserts the `queries` rows and the wide CHECK are BOTH still there
-- afterwards (R8), then that a clean apply still deletes them. R9 repeats the proof at
-- the CANDIDATE step, so the second delete cannot quietly commit on its own.
--
-- ## The ruling behind the destructive statement
--
-- Existing `queries` pages are DELETED -- not reclassified into `concepts`, not
-- archived, not preserved behind a `deprecated` flag -- and there is no recovery path,
-- because the human was shown that cost and accepted it ("no importan las páginas
-- queries elimínalas", `odd/tasks/wiki-concepts-only.md` S3). A reader who finds a
-- bare `delete` here needs to know it was decided, not overlooked. Reclassifying these
-- rows would populate `concepts` with saved answers, which is the one thing S3 rules out.
--
-- ## Why FORCE row-level security is lifted for the delete, and only for it
--
-- `wiki.pages` is `enable`d AND `force`d with a policy reading `app.stack_id`
-- (`schema.sql:246-254`), and a migration binds no Stack. FORCE binds the table OWNER
-- too, so an owner-level connection with no bound Stack matches NO row: the `delete`
-- below would remove nothing and report success, and the CHECK that follows would then
-- fail on the rows still there -- or, in the narrow case where the table happens to be
-- empty for that Stack, quietly leave a database whose category was never closed. Either
-- way the cause would be invisible. So the owner exemption is restored for the length of
-- one transaction and FORCE is put back before that transaction commits: a reader who
-- arrives after a success OR after a failure finds the table exactly as isolated as it
-- was, and the exemption never outlives the statement that needs it.
--
-- A `superuser` or `bypassrls` connection is unaffected by any of this; the lift exists
-- for the owner-level operator, who is the one it would otherwise fail silently for.
-- `llmwiki_app` is not that operator: it owns nothing here and cannot run this file.
--
-- The same suite proves the FORCE reading too: the rows are gone when the file is run AS
-- an owner under FORCE with no bound Stack, and FORCE is back on after both a success
-- and an abort.
-- ============================================================

begin;

alter table wiki.pages no force row level security;

delete from wiki.pages where page_directory = 'queries';

alter table wiki.pages force row level security;

-- ------------------------------------------------------------
-- The closed set is one value
-- ------------------------------------------------------------
-- The constraint name is the one Postgres derived from the column-level CHECK that
-- `schema.sql` used to carry (`pages_page_directory_check`), so a migrated catalogue and
-- a fresh install's carry the SAME name and definition and
-- `test/dimensions/db-parity-migration.test.ts` compares them equal. Dropping by name is
-- deliberate: `if exists` makes a re-apply a no-op, and naming the constraint the schema
-- of record names keeps the two copies of this fact converging on one identifier instead
-- of accumulating one constraint per apply.
--
-- No `not valid`: the default validates existing rows, and that validation is the point
-- (see the ordering note above).
alter table wiki.pages drop constraint if exists pages_page_directory_check;

alter table wiki.pages
    add constraint pages_page_directory_check check (page_directory in ('concepts'));

-- ------------------------------------------------------------
-- The candidate destination closes with it
-- ------------------------------------------------------------
-- `wiki.review_candidates.target_directory` is where an approved candidate publishes,
-- and `migration_wiki_candidates.sql` declares it as `('concepts', 'queries')`. A
-- candidate naming `queries` survives the save refusal as a DEAD PROPOSAL: nothing can
-- publish it, because the publication path refuses the destination, so it would sit in a
-- reviewer's queue forever. It is deleted here, on the same ruling that deletes the
-- pages (S3), rather than reclassified -- a reclassification would stage a saved answer
-- as a concept, which is the one thing that ruling rules out.
--
-- FORCE is lifted for this delete for the reason it is lifted for `wiki.pages`: the table
-- is `enable`d and `force`d with a policy reading `app.stack_id` (`migration_wiki_
-- candidates.sql`), a migration binds no Stack, and FORCE binds the table OWNER too, so
-- an owner-level connection would delete nothing and report success. The exemption lasts
-- one transaction: FORCE is restored before the `commit` below, so a failure leaves the
-- table exactly as isolated as it found it.
--
-- The constraint name is the one Postgres derived from the column-level CHECK in
-- `migration_wiki_candidates.sql`, so dropping it by name replaces that declaration
-- instead of stacking a second one beside it, and a re-apply is a no-op.
alter table wiki.review_candidates no force row level security;

delete from wiki.review_candidates where target_directory = 'queries';

alter table wiki.review_candidates force row level security;

alter table wiki.review_candidates
    drop constraint if exists review_candidates_target_directory_check;

alter table wiki.review_candidates
    add constraint review_candidates_target_directory_check
    check (target_directory in ('concepts'));

commit;
