#!/usr/bin/env bash
#
# Apply every schema and migration a database needs, in dependency order.
#
# The container's init script is a single file (`packages/llmwiki-kg/db/schema.sql`),
# which creates the knowledge-graph tables and nothing else. A database built from it
# alone has NO `wiki` schema, NO row-level security policies, and NO ingress tables --
# measured: `pg_policies` came out 0, against 16 on a database that had been migrated
# by hand. The parts existed as separate files with no runner tying them together, so
# every environment drifted and nothing said so.
#
# This script is that runner. It is idempotent: every file uses `create ... if not
# exists` or `drop policy if exists`, so re-running it on an up-to-date database is a
# no-op.
#
# Usage:
#   ./scripts/apply-schemas.sh                      # against $DATABASE_URL
#   ./scripts/apply-schemas.sh postgres://u:p@h/db  # explicit target
#   ./scripts/apply-schemas.sh --check              # verify only, no writes
#   DATABASE_URL=... ./scripts/apply-schemas.sh --check   # verify only, no writes
#   CHECK_ONLY=true ./scripts/apply-schemas.sh       # same mode as --check
#
# `--check` and `CHECK_ONLY=true` are the same switch; CI uses the variable form. Any
# argument that is not `--check` is the connection target, and `$DATABASE_URL` is the
# fallback when none is given.
#
# `--check` answers THREE questions, and it answers all of them or it fails:
#
#   1. does every table on the tenant list below enforce row-level security,
#   2. is every tenant table in the database actually DECLARED -- a table with `stack_id` is
#      never asked about by question 1 unless it is on that list, so the list itself is
#      verified against the catalog, row-level security on or off, and a table that is
#      knowingly legacy may be declared in `LEGACY_TENANT_TABLES_EXEMPT` instead, and
#   3. does the database have every COLUMN the registered files declare
#      (`scripts/schema-parity-check.ts`, invoked through `node`).
#
# The column half was added after a deployment ran for months with
# `wiki.pages.aliases` absent: the production reader selects it, `schema.sql` declares
# it, `migration_wiki_db_parity.sql` adds it, and this mode reported a green because it
# only ever asked the first question. It is deliberately ONE mode and not a second
# script, because a second script is one someone runs the wrong one of.
#
# Requires `psql` on PATH, or set PSQL to a wrapper (the dev container is reachable
# with `docker exec -i llmwiki-kg-db-1 psql -U aks -d aks`).

set -euo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# `--check` used to be documented and never parsed, so it was consumed as the connection
# string: `./scripts/apply-schemas.sh --check` tried to reach a database named `--check`
# and exited 2 with "cannot connect", which reads as a broken database rather than a
# misread flag. Parse it, and reject anything else that looks like a flag instead of
# handing it to psql as a target.
TARGET=""
CHECK_ONLY="${CHECK_ONLY:-false}"
for argument in "$@"; do
  case "$argument" in
    --check) CHECK_ONLY="true" ;;
    -*) echo "error: unknown option: $argument" >&2; exit 2 ;;
    *) TARGET="$argument" ;;
  esac
done
TARGET="${TARGET:-${DATABASE_URL:-}}"
readonly TARGET CHECK_ONLY

# Order matters. The knowledge-graph schema first because the wiki schema and the
# migrations add tenant policies that assume `public.stacks` exists; the page
# embedding migration last because it extends tables the earlier files create.
# The wiki migrations that used to be applied by hand were MISSING from this list,
# so a database built from this runner alone had no `wiki.compile_config`, no
# `wiki.event_log`, no `wiki.review_candidates`, and none
# of the small marker tables -- while the developer machine had all of them, because
# they had been pasted in manually. Every environment drifted silently and nothing
# said so. A new stack (CI included) would come up missing tables that the code
# already writes to.
readonly SCHEMA_FILES=(
  "packages/llmwiki-kg/db/schema.sql"
  # Claim supersession. It ALTERS `stack_documents` and `ontology_relationships`, which
  # `schema.sql` above creates, so it must follow it -- and it is ALSO mirrored into
  # `schema.sql`, because that file is the container's own init script and a fresh volume
  # never runs this list. Keep both in step. Registered rather than mirrored-only: an
  # operator file the runner never applies is a deployment that silently misses the
  # columns, which is the drift this list exists to prevent.
  "packages/llmwiki-kg/db/migration_claim_supersession.sql"
  # Source retirement: one nullable `retired_at` column on `ontology_entities` and
  # `ontology_relationships`, plus the partial index over the LIVE rows on each. It ALTERS two
  # tables `schema.sql` above creates and depends on nothing, so it is registered HERE,
  # immediately after the claim-supersession file, because the two marks sit on the same rows for
  # different axes and a reader who finds one should find the other -- and it is ALSO mirrored
  # into `schema.sql`, because that file is the container's own init script and a fresh volume
  # never runs this list. Keep both in step. Registered rather than mirrored-only: an operator
  # file the runner never applies is a deployment that silently misses the columns, which is the
  # drift this list exists to prevent. Nothing later reads the column yet, so no order below
  # depends on it.
  "packages/llmwiki-kg/db/migration_kg_retirement.sql"
  # Claim force: `polarity` and `modality` on `ontology_relationships`, the two CHECKs that close
  # their vocabularies, and both uniqueness rules re-cut over them so a denial can be said about
  # the same object as its affirmation (O1 = A). It ALTERs a table `schema.sql` above creates and
  # drops/recreates a constraint the open-classification migration created, so it must follow both
  # -- and it is ALSO mirrored into `schema.sql`, which is what a fresh volume actually executes.
  # Registered rather than mirrored-only for the reason every entry here gives: an operator file
  # the runner never applies is a deployment that silently misses the columns. Nothing later in
  # this list names them, so its position below `schema.sql` is the only order it needs.
  "packages/llmwiki-kg/db/migration_relationship_polarity.sql"
  # The contradiction registry: four tables the registry store reads and writes (cases, their
  # transitions, acceptances, and the S6 assessment cache). It references `public.stacks`, which
  # `schema.sql` above creates, so it must follow it -- and it is ALSO mirrored into
  # `schema.sql`, because that file is the container's own init script
  # and a fresh volume never runs this list. Registered rather than mirrored-only for the reason
  # stated above: an operator file the runner never applies is a deployment that silently misses
  # the tables. It needs no later file: its grants to `llmwiki_app` come from the `alter default
  # privileges` in the tenancy migration below, and the tenancy migration GRANTS on all existing
  # tables as well, so the two orders agree. Its row-level-security policies travel with its DDL
  # (see the file) because the tenancy migration lists the tables that existed when it was
  # written.
  "packages/llmwiki-kg/db/migration_contradiction_registry.sql"
  # The EIGHTH classification value on the assessment cache: `valid_cache_classification` is
  # dropped and re-added over the whole closed union, because `inverted_ordering` joined
  # `SemanticClassification` (`core/semantic/types.ts`) and the seven-value CHECK refused a row the
  # registry's own writers are typed on (SQLSTATE 23514). It ALTERs `semantic_assessment_cache`,
  # which `schema.sql` above creates and `migration_contradiction_registry.sql` immediately above
  # mirrors, so it must follow that file -- and it is ALSO mirrored into `schema.sql` (the widened
  # list lives in the `create table` block there), which is what a fresh volume actually executes.
  # Keep both in step. Registered rather than mirrored-only for the reason every entry here gives:
  # an operator file the runner never applies is a deployment whose cache refuses the eighth
  # classification forever. Nothing later in this list names the constraint, so its position
  # immediately after the file that shapes the same table is the only order it needs.
  "packages/llmwiki-kg/db/migration_contradiction_cache_classification.sql"
  # The CLAIM-ID indexes on `contradiction_cases`: `idx_cases_claim_a` and `idx_cases_claim_b`, both
  # leading with `stack_id` so one index serves the tenant predicate and the claim predicate. It
  # indexes the table `schema.sql` above creates and `migration_contradiction_registry.sql` above
  # mirrors, so it must follow that file -- and it is ALSO mirrored into `schema.sql`, which is what
  # a fresh volume actually executes. Keep both in step. Registered rather than mirrored-only for
  # the reason every entry here gives: an operator file the runner never applies is a deployment
  # whose claim lookup stays a sequential scan of every case in every Stack, which is slow and
  # nothing says so. Nothing later in this list names these indexes, and it adds no column, so its
  # position immediately after the file that shapes the same table is the only order it needs.
  "packages/llmwiki-kg/db/migration_contradiction_case_claim_indexes.sql"
  # Durable contradiction findings: one table the lint surface writes after an assessment, so a
  # contradiction outlives the response that reported it. It references `public.stacks`, which
  # `schema.sql` above creates, so it must follow it -- and it is ALSO mirrored into `schema.sql`,
  # because that file is the container's own init script and a fresh volume never runs this list.
  # Registered rather than mirrored-only for the reason stated above: an operator file the runner
  # never applies is a deployment that silently misses the table. Its row-level-security policy
  # travels with its DDL (see the file) because the tenancy migration lists the tables that existed
  # when it was written.
  "packages/llmwiki-kg/db/migration_contradiction_findings.sql"
  # The resolution timestamp for those findings: one nullable `add column if not exists`, so a
  # database that already ran the file above gains it and a fresh one gets it from `schema.sql`.
  # It is registered HERE, immediately after the table it alters, because an operator file the
  # runner never applies is a deployment that silently misses the column -- and it is ALSO mirrored
  # into `schema.sql`, which is what a fresh volume actually executes.
  "packages/llmwiki-kg/db/migration_contradiction_resolution.sql"
  # The judgement a finding records: four nullable columns holding the model's confidence,
  # classification, severity band and the assessor's explanation. Registered HERE, immediately after
  # the two files that shape the same table, because an operator file the runner never applies is a
  # deployment that silently misses the columns -- and it is ALSO mirrored into `schema.sql`, which
  # is what a fresh volume actually executes. Nullable on purpose: the columns describe a judgement,
  # and a deterministic producer has none.
  "packages/llmwiki-kg/db/migration_contradiction_judgement.sql"
  # The contradiction VERDICTS: one row per billed evaluation, whether or not it became a finding.
  # A sibling table and not a flag on the findings table, because a verdict is not a conclusion.
  # Registered HERE, immediately after the three files that shape its sibling, because an operator
  # file the runner never applies is a deployment that silently misses the table -- and it is ALSO
  # mirrored into `schema.sql`, which is what a fresh volume actually executes.
  "packages/llmwiki-kg/db/migration_contradiction_verdicts.sql"
  # The claim ANCHOR on those verdicts: `claim_a_id` and `claim_b_id`, both nullable `text`, plus
  # the two claim indexes. It ALTERs `kg_contradiction_verdicts`, which `schema.sql` above creates
  # and `migration_contradiction_verdicts.sql` immediately above mirrors, so it must follow both --
  # and it is ALSO mirrored into `schema.sql`, which is what a fresh volume actually executes. Keep
  # both in step. Registered rather than mirrored-only for the reason every entry here gives: an
  # operator file the runner never applies is a deployment whose verdicts carry no referent, so the
  # derived mark has nothing to join and silently marks nothing. Nothing later in this list names
  # these columns, so its position immediately after the file that shapes the same table is the
  # only order it needs.
  "packages/llmwiki-kg/db/migration_contradiction_verdict_claim_anchor.sql"
  # The QUARANTINE: the rows a finding affects, the document it came from, and the block a grave
  # judgement is answered through. It ALTERS the findings table and creates two tables that reference
  # it, so it must follow every file that shapes that sibling -- and it is ALSO mirrored into
  # `schema.sql`, which is what a fresh volume actually executes. Registered rather than
  # mirrored-only because an operator file the runner never applies is a deployment that silently
  # misses the table.
  "packages/llmwiki-kg/db/migration_contradiction_quarantine.sql"
  # The PROSE payload of a prose contradiction finding: one nullable `prose jsonb` column on the
  # findings table, holding the page paragraph, its citation and the exact source span the citation
  # resolved to (six optional keys), NULL on every KG finding. Registered HERE, immediately after the
  # quarantine file that last shaped the same table, because an operator file the runner never
  # applies is a deployment whose prose findings silently lose their page, line and citation -- and
  # it is ALSO mirrored into `schema.sql`, which is what a fresh volume actually executes. Nullable
  # with no default: every existing row keeps its shape and keeps serving its 21 keys unchanged.
  "packages/llmwiki-kg/db/migration_contradiction_prose.sql"
  # Which documents stated a relationship. A new TABLE that references `ontology_relationships`,
  # `stack_documents` and `stacks`, all created by `schema.sql` first above, so it needs no later
  # file -- and it is ALSO mirrored into `schema.sql`, which is what a fresh volume actually
  # executes. Registered rather than mirrored-only for the reason every entry here gives: an
  # operator file the runner never applies is a deployment that silently misses the table, and this
  # one is read by a DELETE, so a missing table there is a retirement that cannot be attributed.
  # Its grants to `llmwiki_app` come from the tenancy migration later in this list, which grants on
  # all existing public tables; its row-level-security triple travels with its own DDL.
  "packages/llmwiki-kg/db/migration_relationship_source_documents.sql"
  "packages/llmwiki-kg/db/migration_stack_ontology.sql"
  "packages/llmwiki-kg/db/migration_synthesize_descriptions.sql"
  # The inactivation flag for `stacks` (decision 1.3: deactivation is a flag, never a
  # physical delete). Alters `stacks`, which `schema.sql` above creates, so it must follow
  # it -- and it is ALSO mirrored into `schema.sql`, because that file is the container's
  # own init script and a fresh volume never runs this list. Keep both in step.
  "packages/llmwiki-kg/db/migration_stack_active.sql"
  # The tenancy migration runs HERE, before the wiki schema, because it is the file
  # that creates the `llmwiki_app` role and `wiki/schema.sql` GRANTS to that role.
  # With the two swapped, a fresh database failed on its very first build with
  # `ERROR: role "llmwiki_app" does not exist` at schema.sql:386 — and the failure
  # was invisible on any machine whose database already had the role, because the
  # grant then succeeded. `wiki/schema.sql` says "this file runs AFTER the tenancy
  # migration" in so many words; the list disagreed with it.
  #
  # Its `public` grants still work here: `schema.sql` above already created
  # `stacks`, which is the table they need.
  "packages/llmwiki-kg/db/migration_rls_tenancy.sql"
  "packages/wiki/src/dimensions/wiki/schema.sql"
  "packages/wiki/src/dimensions/wiki/migration_wiki_sources.sql"
  # Alters `wiki.source_documents`, so it must follow the file above that creates the
  # table. Registered because an operator file the runner never applies is a deployment
  # that silently misses the column, and the retraction path reads it.
  "packages/wiki/src/dimensions/wiki/migration_wiki_sources_retraction.sql"
  # The capture artifact: `wiki.fenced_blocks` plus the nullable
  # `wiki.source_documents.fenced_blocks_captured_at` marker. It adds a column to the table
  # `wiki/schema.sql` and `migration_wiki_sources.sql` above create, and its foreign key targets
  # that table's `(stack_id, source_identity)` primary key, so it must follow both -- and it is
  # ALSO mirrored into `wiki/schema.sql`, which is what a fresh volume actually executes. Nothing
  # later reads either object, so its position below the source files is the only order it needs.
  # Registered rather than mirrored-only because an operator file the runner never applies is a
  # deployment that silently misses the table -- and a table the capture cannot write to is a
  # capture that silently records nothing.
  "packages/wiki/src/dimensions/wiki/migration_wiki_fenced_blocks.sql"
  # The REMOVED fenced blocks: one row per occurrence that was assigned and is no longer
  # live, which is what keeps a hole empty after the live row that held its number is
  # deleted. It creates a table whose foreign key targets `wiki.source_documents
  # (stack_id, source_identity)`, which the source files above create, so it must follow
  # them -- and it is ALSO mirrored into `wiki/schema.sql`, which is what a fresh volume
  # actually executes. Registered HERE, immediately after the file that creates the live
  # block table it complements, because the two row sets are read together and a reader who
  # finds one should find the other. Registered rather than mirrored-only because an operator
  # file the runner never applies is a deployment that silently misses the table -- and a
  # table the removal cannot record into is a deletion that reissues its number, which is the
  # exact defect this file exists to end.
  "packages/wiki/src/dimensions/wiki/migration_wiki_removed_fenced_blocks.sql"
  # The classification of a captured block: `kind` ('code' or 'diagram', defaulting to 'code'
  # so every row a database already holds keeps the only value true of it) and `lang` (the
  # fence's tag verbatim, nullable, never ''). It alters `wiki.fenced_blocks`, which the two
  # files above create, and creates nothing of its own -- and it is ALSO mirrored into
  # `wiki/schema.sql`, which is what a fresh volume actually executes. Registered rather than
  # mirrored-only because an operator file the runner never applies is a deployment whose
  # blocks carry no classification at all, which the store then cannot write.
  "packages/wiki/src/dimensions/wiki/migration_wiki_fenced_blocks_classification.sql"
  # The fenced-block CHUNK index: the block rows cut on their own line boundaries, plus its own
  # HNSW cosine index over `vector(768)`. It references `wiki.fenced_blocks`, which the three files
  # above create and classify, so it must follow them -- and it is ALSO mirrored into
  # `wiki/schema.sql`, which is what a fresh volume actually executes. Registered rather than
  # mirrored-only for the reason every entry here gives: an operator file the runner never applies
  # is a deployment whose blocks have no index at all, so the embedding pass and the search it
  # feeds would find nothing to embed and nothing to return.
  "packages/wiki/src/dimensions/wiki/migration_wiki_fenced_block_chunks.sql"
  "packages/wiki/src/dimensions/wiki/migration_wiki_compile_config.sql"
  "packages/wiki/src/dimensions/wiki/migration_wiki_graph.sql"
  "packages/wiki/src/dimensions/wiki/migration_wiki_candidates.sql"
  "packages/wiki/src/dimensions/wiki/migration_wiki_small_markers.sql"
  "packages/wiki/src/dimensions/wiki/migration_wiki_log.sql"
  "packages/wiki/src/dimensions/wiki/migration_wiki_derived.sql"
  "packages/wiki/src/dimensions/wiki/migration_wiki_project_config.sql"
  "packages/wiki/src/dimensions/wiki/migration_page_embeddings.sql"
  # Alters `wiki.embedding_store_meta`, so it must follow the file that creates it.
  "packages/wiki/src/dimensions/wiki/migration_wiki_embedding_store_inputs.sql"
  "packages/wiki/src/dimensions/wiki/migration_wiki_jobs.sql"
  # The ledger of pages removed with their source. A new TABLE that references
  # `public.stacks` (created by the KG schema, first above) and grants to
  # `llmwiki_app` (created by the tenancy migration, earlier), so it needs both and
  # depends on nothing else. Registered rather than mirrored-only because an operator
  # file the runner never applies is a deployment that silently misses the table --
  # and it is ALSO mirrored into `wiki/schema.sql`, which is what a fresh volume
  # actually executes. The two copies are compared by
  # `test/dimensions/db-parity-migration.test.ts`: a table that only the fresh install
  # reaches is precisely the drift that suite exists to catch.
  "packages/wiki/src/dimensions/wiki/migration_wiki_removed_pages.sql"
  # Last on purpose. It alters `wiki.pages` and creates three tables whose foreign keys
  # reach `public.stacks`, so it needs both the KG schema (first in this list) and
  # `wiki/schema.sql` to have run. Nothing after it depends on it, and its `if not exists`
  # statements make the mirror in `wiki/schema.sql` a no-op on a fresh database instead
  # of a conflict.
  "packages/wiki/src/dimensions/wiki/migration_wiki_db_parity.sql"
  # The chunk-hash ledger the kg dimension's re-ingest skip reads. It references
  # `public.stacks` (created by the KG schema, first above) and grants to
  # `llmwiki_app` (created by the tenancy migration, earlier), so it needs both and
  # depends on nothing, which is why it is last.
  "packages/wiki/src/dimensions/wiki/migration_wiki_kg_extracted_chunks.sql"
  # Deletes the stored `queries` pages AND the stored `queries` review candidates, then
  # narrows `wiki.pages.page_directory` and `wiki.review_candidates.target_directory` to
  # the single value `concepts`. It alters both tables, so it needs `wiki/schema.sql` and
  # `migration_wiki_candidates.sql` above; it is last because nothing after it may re-open
  # the category, and its `drop constraint if exists` makes the mirror in `wiki/schema.sql`
  # a no-op on a fresh database instead of a conflict.
  # DESTRUCTIVE on a database that still holds `queries` rows -- deliberately: the rows are
  # deleted, on the human's ruling recorded in `odd/tasks/wiki-concepts-only.md` S3.
  "packages/wiki/src/dimensions/wiki/migration_wiki_concepts_only.sql"
  # The shared graph event store: `public.graph_events` (both graphs, discriminated by
  # `graph_kind`) and `public.projection_checkpoints`. It references `public.stacks` (created by
  # the KG schema, first above) and grants to `llmwiki_app` (created by the tenancy migration,
  # earlier), so it needs both and depends on nothing else -- which is why it comes after them.
  # It creates nothing the wiki half of this list touches, so the entry above keeps its "last on
  # purpose" claim about the page category, and its own `if not exists` / `drop policy if exists`
  # statements make a re-run a no-op. Registered rather than mirrored-only because an operator
  # file the runner never applies is a deployment with no event store at all -- and, for this
  # one, no `--check` coverage of the tenancy on the project's only append-only log.
  "packages/llmwiki-kg/db/migration_graph_events.sql"
  # The wiki TOPOLOGY projection: `wiki.page_links`, one row per (stack, from, to) with its
  # validity. A new TABLE that references `public.stacks` (created by the KG schema, first above)
  # and grants to `llmwiki_app` (created by the tenancy migration, earlier), so it needs both and
  # depends on nothing else. It touches no table any entry above creates, so the "last on purpose"
  # claims above keep their meaning -- and it is ALSO mirrored into `wiki/schema.sql`, which is what
  # a fresh volume actually executes, with the two copies compared by
  # `test/dimensions/db-parity-migration.test.ts`. Registered rather than mirrored-only because an
  # operator file the runner never applies is a deployment whose topology table does not exist at
  # all, which a projection would discover only when it tried to write.
  "packages/wiki/src/dimensions/wiki/migration_wiki_page_links.sql"
  # The NODE half of the same projection: `wiki.page_nodes`, one row per concept page with the
  # instants it became and stopped being a node. Same dependencies as the entry above (it
  # references `public.stacks` and grants to `llmwiki_app`) and it touches no table any earlier
  # entry creates, so every "last on purpose" claim above keeps its meaning -- APPENDED at the end,
  # never reordered, so a concurrent change to this list merges cleanly. Mirrored into
  # `wiki/schema.sql` for the fresh install and compared by
  # `test/dimensions/db-parity-migration.test.ts`; registered here because an operator file the
  # runner never applies is a deployment whose node projection does not exist at all.
  "packages/wiki/src/dimensions/wiki/migration_wiki_page_nodes.sql"
  # The L1 document compile ledger: one row per `mode:"changed"` document compile, keyed by
  # (stack_id, document_id, model_version, prompt_version, ontology_version). It references
  # `public.stacks` and `public.stack_documents` (created by the KG schema, first above) and grants
  # to `llmwiki_app` (created by the tenancy migration, earlier), so it needs both and depends on
  # nothing else -- APPENDED at the end, never reordered, so a concurrent change to this list merges
  # cleanly. Mirrored into `schema.sql` GROUP 21 for the fresh install and compared by
  # `test/schema/kg-document-compiles-mirror.test.ts`; registered here because an operator file the
  # runner never applies is a deployment whose incremental compile never skips anything.
  "packages/llmwiki-kg/db/migration_kg_document_compiles.sql"
  # The L2 chunk extraction cache: one row per RAW per-chunk provider answer, keyed by
  # (stack_id, content_hash, model_version, prompt_version, ontology_version). It references
  # `public.stacks` (created by the KG schema, first above) and grants to `llmwiki_app` (created by
  # the tenancy migration, earlier), so it needs both and depends on nothing else -- APPENDED at the
  # end, never reordered, so a concurrent change to this list merges cleanly. Mirrored into
  # `schema.sql` GROUP 22 for the fresh install and compared by
  # `test/schema/chunk-extractions-mirror.test.ts`; registered here because an operator file the
  # runner never applies is a deployment whose incremental compile never reuses a chunk.
  "packages/llmwiki-kg/db/migration_chunk_extractions.sql"
)

# Tenant-isolated relations a complete database must expose. Used by --check to
# report drift instead of assuming the files above are all that exist.
readonly REQUIRED_TENANT_TABLES=(
  "public.backfeed_queue"
  # The L2 chunk extraction cache. Rows are one Stack's cached RAW chunk answers, so a missing
  # policy is a cross-tenant read of another Stack's source content -- and a cross-tenant REWRITE:
  # a session that could write this table unbound could poison another tenant's extraction cache.
  # Absent from this list, `--check` could never fail on it.
  "public.chunk_extractions"
  # The contradiction registry. `contradiction_case_transitions` carries no `stack_id` of its
  # own -- it inherits its tenant through the case it records -- but it is a tenant table all the
  # same, so a missing policy on it is a cross-tenant read of another Stack's audit history.
  "public.contradiction_acceptances"
  "public.contradiction_case_transitions"
  "public.contradiction_cases"
  "public.document_chunks"
  "public.entity_pages"
  "public.entity_source_documents"
  # The shared append-only event log. Rows are one Stack's own immutable history for BOTH graphs,
  # so a missing policy is a cross-tenant read of another Stack's facts -- and, worse, a
  # cross-tenant APPEND: a session that could write this table unbound could put events into
  # another Stack's history, which is the one table a rebuild trusts as the source of truth.
  # Absent from this list, `--check` could never fail on it.
  "public.graph_events"
  # The KG enforcement ledger. Rows here are one Stack's own findings, classifications and
  # acceptances, so a missing policy is a cross-tenant read of another Stack's verdicts. They
  # were ABSENT from this list while `schema.sql` enabled RLS on all three, which meant the check
  # could never fail on them: the policy was written, mirrored, and never verified.
  "public.kg_classification_log"
  "public.kg_contradiction_findings"
  # What a persisted contradiction quarantines: one row per (finding, affected row), so a missing
  # policy is a cross-tenant read of another Stack's quarantine -- and, worse, a cross-tenant ANSWER:
  # a session that could write this table unbound could unblock rows it was never bound to.
  "public.kg_contradiction_affected_rows"
  # The blocks a grave judgement opens. Rows are one Stack's own holds, with the `res_` tokens its
  # resolvers answer, so a missing policy here is a cross-tenant read of another Stack's open
  # decisions. Absent from this list, `--check` could never fail on them.
  "public.kg_contradiction_blocks"
  # The evaluations the engine was BILLED for, including the ones the severity gate rejected. Rows
  # are one Stack's own candidate judgements, so a missing policy is a cross-tenant read of another
  # Stack's spend. Absent from this list, `--check` could never fail on it.
  "public.kg_contradiction_verdicts"
  # The document compile ledger. Rows are one Stack's own compile keys and chunk hashes, so a
  # missing policy is a cross-tenant read of another Stack's compile state -- and a cross-tenant
  # REWRITE: a session that could write this table unbound could make another tenant's document
  # look unchanged and skip its extraction. Absent from this list, `--check` could never fail on it.
  "public.kg_document_compiles"
  "public.kg_evidence"
  "public.kg_finding_acceptances"
  "public.ontology_entities"
  "public.ontology_relationships"
  # Where a derived projection or a rebuild resumes in the log. Rows are one Stack's own progress,
  # so a missing policy is a cross-tenant read of another Stack's checkpoints -- and, worse, a
  # cross-tenant REWIND: a session that could write this table unbound could move another tenant's
  # rebuild backwards. Absent from this list, `--check` could never fail on it.
  "public.projection_checkpoints"
  # Which documents stated which relationship. Its rows are one Stack's own attribution, so a
  # missing policy is a cross-tenant read of another Stack's provenance -- and, worse, a
  # cross-tenant DELETE: the retirement this table exists for deletes graph rows, and a session
  # that could write it unbound could make another tenant's edge look unsupported.
  "public.relationship_source_documents"
  # The S6 assessment cache. Its rows are one Stack's verdicts about its own claim pairs, so a
  # missing policy here is a cross-tenant read of another Stack's assessments -- and, worse, a
  # cross-tenant TOMBSTONE: a session that could write this table unbound would be able to
  # invalidate or revive another tenant's cached verdicts.
  "public.semantic_assessment_cache"
  "public.stack_documents"
  "public.stacks"
  "wiki.category_members"
  "wiki.categories"
  "wiki.concept_aliases"
  "wiki.curated_links"
  "wiki.embedding_store_meta"
  "wiki.page_chunk_embeddings"
  "wiki.page_embeddings"
  "wiki.pages"
  # What a retraction removed and what it left, so a page that went with its source is
  # never confused with a page that was never compiled. Absent from this list, `--check`
  # could never fail on it, whatever its row-level security said.
  "wiki.removed_pages"
  "wiki.source_documents"
  "wiki.source_compile_state"
  # The fenced blocks captured from each source before the chunker alters them. Rows are one
  # Stack's own source content, so a missing policy is a cross-tenant read of another Stack's
  # code -- and, worse, a cross-tenant KEY COLLISION: a session that could write this table
  # unbound could claim another tenant's occurrence numbers.
  "wiki.fenced_blocks"
  # The occurrences that were assigned and are no longer live. Rows say which numbers belong
  # to a Stack and must never be handed out again, so a missing policy is a cross-tenant KEY
  # COLLISION: a session that could write this table unbound could claim another tenant's
  # occurrence numbers. Absent from this list, `--check` could never fail on it.
  "wiki.removed_fenced_blocks"
  # The block rows cut for retrieval. Rows are verbatim source content and their vectors are a
  # lossy encoding of it, so a missing policy here is a cross-tenant read of another Stack's code
  # through similarity search -- not merely a leaked count. Absent from this list, `--check` could
  # never fail on it, whatever its row-level security said.
  "wiki.fenced_block_chunks"
  "wiki.compile_config"
  "wiki.project_config"
  "wiki.event_log"
  "wiki.review_candidates"
  "wiki.embedding_refresh_marker"
  "wiki.lint_cache"
  "wiki.rule_extractor_state"
  # The wiki activity ledger, the derived-artifact cache and the ingest-job queue. Each enables
  # its own row-level security in the migration that creates it, and each was absent from this
  # list for the same reason as the KG three above.
  "wiki.activity_log"
  "wiki.derived_artifact"
  "wiki.ingest_job"
  # The durable compile-job queue. Rows carry one Stack's compile steps, lint state and
  # dimension outcomes, so a missing policy is a cross-tenant read of another Stack's compile
  # history -- and a cross-tenant REWRITE: a session that could write this table unbound could
  # replace another tenant's job snapshot. Absent from this list, `--check` could never fail on it.
  "wiki.compile_job"
  "wiki.kg_extracted_chunks"
  # The wiki topology projection. Its rows are one Stack's own concept-to-concept links with the
  # instants they became and stopped being valid, so a missing policy is a cross-tenant read of
  # another Stack's graph -- and, worse, a cross-tenant REWRITE: a session that could write this
  # table unbound could withdraw another tenant's edges. Absent from this list, `--check` could
  # never fail on it, whatever its row-level security said.
  "wiki.page_links"
  # The wiki node projection. Its rows are one Stack's own concept pages with the instants each was
  # declared and (if it ever was) retired, so a missing policy is a cross-tenant read of another
  # Stack's concept set -- and a cross-tenant REWRITE: a session that could write this table unbound
  # could retire another tenant's nodes. Absent from this list, `--check` could never fail on it,
  # whatever its row-level security said. APPENDED at the end, never reordered.
  "wiki.page_nodes"
)

# Tenant tables DECLARED legacy or foreign: present in a database, absent from `SCHEMA_FILES` and
# from every `create table` block in this repository, and therefore impossible to register without
# inventing a schema file for a table we do not own. Empty by default, and it stays empty until an
# operator has MEASURED the table and decided what happens to it.
#
# Why it exists: `--check` demands that every `stack_id` table be registered, and
# `test/schema/tenant-registration-coverage.test.ts` demands that every registered table be
# created by a registered file. On a database carrying a legacy table both controls are
# unsatisfiable at once, so that database has no non-destructive green at all -- and a control
# that cannot be cleared is one an operator clears by bypassing the whole check. This array is
# the declared way to say "this table is known, here is why it is not ours, and here is what is
# happening to it".
#
# Adding an entry is a REVIEWED DECISION, not a fix. A new line here claims the table is not ours
# to register and that its tenancy is handled some other way (or that it is being migrated away);
# it is not a way to quiet a table that SHOULD be registered. `check_unregistered_tenant_tables`
# prints one line per exemption it actually encounters and one line per entry that matches no
# table, so this array can neither hide nor rot in silence.
#
# Entry format: "<schema.table>|<reason>". The reason travels IN the entry rather than beside it,
# because the check has to repeat it when it FAILS: a control that leaves no non-destructive path
# on a drifted database is not obeyed, it is bypassed -- `--no-verify` is how -- so the failure
# output prints the exemptions in force, with their reasons, next to the remedy. Two parallel
# arrays would let a reason drift onto the wrong table; one array cannot.
readonly LEGACY_TENANT_TABLES_EXEMPT=(
  # "<schema.table>|<reason it is a legacy/foreign object and what must happen to it>"
)

# Fail before doing anything when no target was supplied, unless `PSQL` is set (that wrapper
# carries its own connection). Split out of `psql_run` because `require_connection` redirects the
# probe's stderr, which used to swallow this message and leave CI with a bare exit code 2.
require_target() {
  if [[ -z "${PSQL:-}" && ( -z "$TARGET" || "$TARGET" == "x" ) ]]; then
    echo "error: no target. Pass a connection string or set DATABASE_URL." >&2
    exit 2
  fi
}

# Run psql against the target, using whatever invocation the environment provides.
#
# `PSQL` exists because the dev database lives in a container: the file to apply is on
# the HOST, so it must be piped in on stdin rather than named as a server-side path.
psql_run() {
  if [[ -n "${PSQL:-}" ]]; then
    # shellcheck disable=SC2086
    $PSQL "$@"
  else
    require_target
    psql "$TARGET" "$@"
  fi
}

# Apply one SQL file, reading it from the host so a containerised server can use it.
apply_file() {
  local path="$1"
  if [[ -n "${PSQL:-}" ]]; then
    psql_run -v ON_ERROR_STOP=1 -q < "$path"
  else
    psql_run -v ON_ERROR_STOP=1 -q -f "$path"
  fi
}

# Fail early and clearly rather than midway through a partial migration.
#
# `require_target` runs first, and outside the redirection below: a missing target is a
# configuration error whose message the reader has to see, and the `2>&1` that hides
# psql's connection noise would hide it too.
require_connection() {
  require_target
  if ! psql_run -tAc "select 1" >/dev/null 2>&1; then
    echo "error: cannot connect to the database." >&2
    exit 2
  fi
}

# Report every tenant table that is missing or lacks row-level security.
check_tenant_isolation() {
  local missing=0
  for table in "${REQUIRED_TENANT_TABLES[@]}"; do
    local secured
    secured="$(psql_run -tAc "
      select count(*) from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = '${table%%.*}' and c.relname = '${table#*.}' and c.relrowsecurity
    " 2>/dev/null | tr -d '[:space:]')"
    if [[ "$secured" != "1" ]]; then
      echo "  MISSING RLS: $table" >&2
      missing=$((missing + 1))
    fi
  done
  return "$missing"
}

# Is `$1` one of the arguments after it? Membership over bash arrays, so no entry is ever
# re-parsed: `[[ " a b " == *"$1"* ]]`-style matching would call `wiki.pages` a member because
# `wiki.pages_archive` is one.
list_contains() {
  local needle="$1" entry
  shift
  for entry in "$@"; do
    if [[ "$entry" == "$needle" ]]; then return 0; fi
  done
  return 1
}

# Print the declared exemptions currently in force, so a FAILED check still shows the sanctioned
# way out. Printed on the failure path ONLY: a green run says nothing about exemptions unless an
# exempt table was actually encountered, so the success output stays one count line and one ok.
report_declared_exemptions() {
  local entry name reason
  if [[ "${#LEGACY_TENANT_TABLES_EXEMPT[@]}" -eq 0 ]]; then
    echo "declared tenant-table exemptions in force: none" >&2
    return 0
  fi
  echo "declared tenant-table exemptions in force:" >&2
  for entry in "${LEGACY_TENANT_TABLES_EXEMPT[@]}"; do
    name="${entry%%|*}"
    reason="${entry#*|}"
    if [[ "$reason" == "$entry" ]]; then reason="(no reason declared)"; fi
    echo "  $name  -> $reason" >&2
  done
}

# Fail when the database holds a tenant table neither list above declares.
#
# The list can only report what someone remembered to add, which makes it a control that
# degrades on its own: `check_tenant_isolation` iterates it and nothing else, so a table that
# was never added can never fail the check. Ask the CATALOG instead. A table with a `stack_id`
# column is a tenant table whether or not any `create table` block in this repository mentions
# it -- a future `alter table ... add column stack_id` makes one too, which is why this is a
# catalog query and not a search over the SQL text.
#
# ROW-LEVEL SECURITY IS REPORTED, NEVER FILTERED ON. This query used to require
# `relrowsecurity`, which made a `stack_id` table with NO policy invisible to BOTH halves: it is
# not on `REQUIRED_TENANT_TABLES` (so `check_tenant_isolation` never asks about it) and it did
# not satisfy this query's `where` clause either. The single worst case there is -- a tenant
# table every session can read across tenants -- was the one case that passed silently. The
# state is now part of the message, so the two cases are told apart instead of merged.
#
# Declared exemptions are not offenders, but they are NAMED on every run, and an entry that
# matches no table in the catalog is named too: an exemption nobody can see is indistinguishable
# from a list that silently widened, and a stale one quietly re-widens it.
#
# Additive to `check_tenant_isolation`, never a replacement: that one proves every registered
# table enforces row-level security, this one proves the declaration is not short.
check_unregistered_tenant_tables() {
  local found="" name state exempt missing=0 exemptions=0
  # One sentinel entry: `set -u` plus an EMPTY array is an unbound-variable error on any bash
  # older than 4.4, and a catalog with no tenant tables is a legitimate state.
  local -a catalog=("")
  local -a exempt_names=("")
  # `LEGACY_TENANT_TABLES_EXEMPT` ships empty on purpose, so it is only expanded when it holds
  # something -- the same portability reason one line up.
  exemptions="${#LEGACY_TENANT_TABLES_EXEMPT[@]}"
  if [[ "$exemptions" -gt 0 ]]; then
    for exempt in "${LEGACY_TENANT_TABLES_EXEMPT[@]}"; do
      exempt_names+=("${exempt%%|*}")
    done
  fi
  found="$(psql_run -tAc "
    select n.nspname || '.' || c.relname || E'\t'
           || case when c.relrowsecurity then 'rls' else 'no-rls' end
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join information_schema.columns column_info
      on column_info.table_schema = n.nspname
     and column_info.table_name = c.relname
     and column_info.column_name = 'stack_id'
    where n.nspname in ('public', 'wiki')
      and c.relkind in ('r', 'p')
    order by 1
  ")" || { echo "error: cannot read the table catalog." >&2; exit 2; }
  while IFS=$'\t' read -r name state; do
    if [[ -z "$name" ]]; then continue; fi
    catalog+=("$name")
    if list_contains "$name" "${REQUIRED_TENANT_TABLES[@]}"; then continue; fi
    if [[ "$exemptions" -gt 0 ]] && list_contains "$name" "${exempt_names[@]}"; then
      echo "exempt tenant table (declared): $name"
      continue
    fi
    if [[ "$state" == "rls" ]]; then
      echo "  UNREGISTERED TENANT TABLE: $name has stack_id and row-level security but is not in REQUIRED_TENANT_TABLES" >&2
    else
      echo "  UNREGISTERED TENANT TABLE: $name has stack_id and NO row-level security, and is not in REQUIRED_TENANT_TABLES" >&2
    fi
    missing=$((missing + 1))
  done <<< "$found"
  # A stale exemption is reported and does NOT fail the check: it hides no live table, so it
  # cannot leave a tenant unverified, and failing on bookkeeping would make a correct database
  # red for a reason an operator cannot fix without editing this script. It is loud on stderr
  # every run instead, which is what makes it removable.
  if [[ "$exemptions" -gt 0 ]]; then
    for exempt in "${exempt_names[@]}"; do
      if [[ -z "$exempt" ]]; then continue; fi
      if ! list_contains "$exempt" "${catalog[@]}"; then
        echo "stale exemption, no such table: $exempt" >&2
      fi
    done
  fi
  # A COUNT is not an exit status: `return "$missing"` reported 256 offenders as success, and
  # the caller's `||` guard then let the runner print its ok line over a broken database.
  if [[ "$missing" -gt 0 ]]; then
    report_declared_exemptions
    echo "remedy: register the table in REQUIRED_TENANT_TABLES if a registered schema file creates it, or add a reviewed entry to LEGACY_TENANT_TABLES_EXEMPT with a reason if it is a legacy object. Do not disable this check." >&2
    return 1
  fi
  return 0
}

# Compare the database's actual columns against what the registered files declare.
#
# The comparison itself is `scripts/schema-parity-check.ts`, run through `node`: reading a
# column list out of 17 SQL files needs depth-0 comma splitting (a `numeric(12,2)` type or a
# `check (x in ('a','b'))` predicate would otherwise be split), comment removal that leaves
# quoted literals alone, and quoted-identifier handling. None of that is expressible as a
# `psql` query, and a bash parse of it would be a second, silently different parser.
#
# It inherits the connection this script already resolved — `PSQL` first, then the target —
# so there is one connection and one check. A missing `node` FAILS: reporting a green that
# only validated row-level security is the exact defect this half exists to close, and
# skipping quietly would reproduce it.
run_parity_check() {
  local node_bin="" status=0
  if ! node_bin="$(command -v node)"; then
    echo "error: node is required for the schema parity check and is not on PATH." >&2
    echo "error: refusing to report a row-level-security-only result as a schema check." >&2
    exit 2
  fi
  local -a invocation=("$REPO_ROOT/scripts/schema-parity-check.ts")
  if [[ -n "$TARGET" ]]; then invocation+=("$TARGET"); fi
  "$node_bin" "${invocation[@]}" || status=$?
  if [[ "$status" -ne 0 ]]; then
    if [[ "$status" -eq 1 ]]; then echo "drift detected." >&2; fi
    exit "$status"
  fi
}

main() {
  require_connection
  if [[ "$CHECK_ONLY" == "true" ]]; then
    local count=0
    count="$(psql_run -tAc "select count(*) from pg_policies" | tr -d '[:space:]')"
    echo "policies: $count"
    run_parity_check
    check_tenant_isolation || { echo "drift detected." >&2; exit 1; }
    check_unregistered_tenant_tables || { echo "drift detected." >&2; exit 1; }
    echo "ok: every tenant table enforces row-level security."
    return 0
  fi
  for file in "${SCHEMA_FILES[@]}"; do
    local path="$REPO_ROOT/$file"
    [[ -f "$path" ]] || { echo "error: missing $file" >&2; exit 1; }
    echo "applying $file"
    apply_file "$path" >/dev/null
  done
  echo "done."
}

main "$@"
