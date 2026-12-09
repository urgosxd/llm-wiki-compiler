# graph event store

The shared, dimension-agnostic event store for both graphs this repository compiles
(KG: `public.ontology_entities` / `public.ontology_relationships`; wiki:
`wiki.pages` / `wiki.curated_links`). One append-only log carries both, discriminated by
`graph_kind`; every dimension reads and appends through the same structure, so no
per-dimension event table is ever created.

## Specs

S1. The event store is additive: no existing table is dropped, altered, backfilled or
migrated in this feature.

S2. A single shared append-only table `public.graph_events` holds events for both graphs,
discriminated by `graph_kind in ('wiki','kg')`.

S3. Stream identity: `stream_key` is the domain identity, fixed at creation and never
derived from a mutable field. An edge stream key is the composite of (from, to, type,
polarity, modality); re-typing an edge is closing one stream and opening another, never
an update.

S4. Two independent time axes: `occurred_at` (when the fact became true in the domain)
and `recorded_at` (when it was written); `seq` is the registration order and may contain
gaps, because a rolled-back transaction's events never happened.

S5. Optimistic concurrency per stream via unique
`(stack_id, stream_kind, stream_key, stream_version)`; a duplicate version is rejected by
the database, not by application logic.

S6. Every event carries provenance in `metadata` (at minimum `job_id`, `document_id`,
`model`, `source_hash`) so that source attribution in the read model stays rebuildable
from the log.

S7. `schema_version` is stored per event so a replay can upcast old events; no replay may
read the current read model to decide what an event means.

S8. The projection of the primary graph is written in the SAME database transaction that
appends the events; there is no outbox and no asynchronous consumer for it.
`projection_checkpoints` exists only for derived projections and rebuilds.

## Tasks

| ID | Specs | Route | Work | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1-S8 | Writer | This document, `packages/llmwiki-kg/db/migration_graph_events.sql` (both tables, constraints, indexes, tenancy) and its registration in `SCHEMA_FILES` + `REQUIRED_TENANT_TABLES` | 63476068 (done) |
| T2 | S2, S3, S5, S6, S7 | Writer | The TypeScript event contract: event types, the two graph kinds, the edge stream-key composition, and the `metadata` provenance shape, with no database access | 262a33ab (done) |
| T3 | S4, S5, S8 | Writer | `EventStore.append` in the caller's own transaction, so the primary projection commits or rolls back with the events | b52f87e6 (done) |
| T4 | S7, S8 | Writer | The projector interface plus the replay/rebuild harness, reading `projection_checkpoints` and upcasting by `schema_version` | pending |
| T5 | S1-S8 | Writer | The engineering record under `docs/` and its row in `docs/README.md` | pending |
| T6 | S2, S3, S4, S5 | Writer | The test corpus and fixtures: stream identity, version conflicts, gap tolerance and replay determinism | pending |

Slice boundaries, recorded because the delivery rule asks for them: T1 landed alone as
`63476068` (the migration and its registration). T2 landed as `262a33ab` (the contract, its
surface tests, the `schema.sql` mirror and the manifest), which is over the ~400-line guide and
could not be halved honestly: a vocabulary without a producer or a consumer is a type nothing
can use, and the surface test is what makes "no update and no delete" a checked fact instead of
a sentence. T3 lands on its own commit, with the two SQL barriers that make the log append-only
at the privilege layer.

T3's evidence, recorded here because this document's Log is the user's verbatim record and this
slice adds no entry to it: `createEventStore` appends on the caller's transaction (S8) and reads a
stream or one graph's log; the version chain is checked in the transaction and a `23505` on
`graph_events_stream_version_key` becomes `ConcurrencyError` (S5); `seq` gaps are preserved and
`readFrom` takes an exclusive cursor (S4). The append-only guarantee is enforced twice in
`migration_graph_events.sql` and its `schema.sql` mirror: no UPDATE policy exists any more, and
`revoke update, delete on public.graph_events from llmwiki_app` runs guarded on the role's existence.
Measured on a throwaway container: at the base commit the application role ran `UPDATE 1` and the
row read `tampered`; on this branch it gets `ERROR: permission denied for table graph_events`
(42501) for both UPDATE and DELETE, and a role granted those two privileges back still gets
`UPDATE 0` / `DELETE 0` with the row unchanged, because no policy permits either command.

T3 also had to teach the RLS catalog control a second shape, because the control encoded one:
`test/dimensions/kg-rls-tenant-catalog.test.ts` asserted that every `stack_id` relation carries an
INSERT **and** an UPDATE policy, which an append-only log must not. The append-only relations are
now DECLARED by name (`public.graph_events`, no pattern and no heuristic) and held to a stricter
rule -- an INSERT policy, no UPDATE policy, no DELETE policy, and no UPDATE or DELETE privilege for
`llmwiki_app` -- while every other relation keeps the original rule unchanged. The assertion was
observed to fail with its own message before it passed: with an UPDATE policy present it reported
"an append-only log must carry NO UPDATE policy ... its policy commands are [INSERT, SELECT,
UPDATE]", and with the two privileges granted back it reported "llmwiki_app must not hold UPDATE".
This follow-up commit closes that control; the file was restored byte-for-byte from a checksum. The
only read-write capability the app role keeps on the log besides `append` is `nextval` on the
identity sequence, which can create a `seq` gap (S4 says gaps are normal) and cannot rewrite or
erase a row; `UPDATE`, `DELETE`, `TRUNCATE`, an upsert's DO UPDATE branch and `setval` are all
refused.

## Log

L1. Original request, verbatim:
> "primero hagamos la estructura comun, luego haremos features por dimension cuando yo te diga, te pasare el contexto de mi investigacion , si es mejor hacerlo separado por dimenision me avisas"

L2. Answers on immutability and existing data, verbatim:
> "1 si inmutabiladad , decide tu lo mejor ? 2 ya no se tendra, eso se manejaran versiones y proyecciones osea inmutabilidad 3 No importa la data actual puedes borrar, y entonces solo haria falta crear el corpus de pruebas pero esta implementacion es lo mas importante ahora los datos no importan"

L3. Scope decision taken from L1 and L2: the common structure is **additive only**. The
user authorized deleting the current data, but this slice drops nothing and migrates
nothing, because a delete is irreversible and buys the implementation nothing: S1 keeps
the change reversible and reviewable, and the test corpus (T6) is what makes existing
data irrelevant rather than a destructive statement. Deletion stays available as a
separate, explicitly requested operation over the corpus, never a side effect of
introducing the store.
