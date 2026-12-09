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
| T4 | S7, S8 | Writer | The projector interface plus the replay/rebuild harness, reading `projection_checkpoints` and upcasting by `schema_version` | 343e99a6 (done) |
| T5 | S1-S8 | Writer | The engineering record under `docs/` and its row in `docs/README.md` | 76e88173 (done; README row still due) |
| T6 | S2, S3, S4, S5 | Writer | The test corpus and fixtures: stream identity, version conflicts, gap tolerance and replay determinism | 343e99a6 (done) |
| T7 | S3, S5 | Writer | The two stream-identity defects T4 measured: the JSON-array key encoding (an edge with no polarity or modality could not be stored) and `graph_kind` in stream uniqueness, with their database tests, their corpus cases and the record's closed follow-ups | b7226522 + 07eff667 + e7c93c48 (done) |
| T8 | S5 | Writer | Convergence: the migration stops assuming `create table if not exists` reaches an existing table, re-converges the stream-version constraint in a catalog-guarded `do` block in both files, and the record states what a constraint-blind `--check` cannot see | c1146d75 + 4d678cdc (done) |

Slice boundaries, recorded because the delivery rule asks for them: T1 landed alone as
`63476068` (the migration and its registration). T2 landed as `262a33ab` (the contract, its
surface tests, the `schema.sql` mirror and the manifest), which is over the ~400-line guide and
could not be halved honestly: a vocabulary without a producer or a consumer is a type nothing
can use, and the surface test is what makes "no update and no delete" a checked fact instead of
a sentence. T3 landed on its own commit, with the two SQL barriers that make the log append-only
at the privilege layer.

T4 and T6 landed together as `343e99a6` -- the replay module, the barrel name it needs, the corpus
and three test files -- because the corpus is only evidence once something folds it, which is the one
half of this feature that could not honestly be split. Measured by the commit hook: 4686 authored
changed lines on the branch since `origin/main` (lock files excluded), most of them comments, which
this repository does not count against the ~400-line slice guide but does report. T5's record landed
separately as `76e88173` so the prose could be reviewed against the code it describes.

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

### T4 and T6 (`343e99a6`): the replay harness and the corpus it folds

One commit, because a corpus nobody folds is not evidence: the fixture and the fold that reads it
land together. `packages/foundation/src/graph-events/replay.ts` publishes two values through the new
interior name `#graph-events-replay` in the package manifest (the package ships raw `.ts`, so a
`./replay.js` specifier would ask Node for a file that does not exist -- the T2/T3 precedent).

- **`replayAll(store, projector, {stackId, graphKind, fromSeq?, upToSeq?})`** folds one graph's
  committed log, in `seq` order, through `projector.apply` from `initialState()`, and returns
  `{ state, consumed, lastSeq }`. The graph filter is the store's (`readFrom`), not a filter this
  module could forget. `fromSeq` is an exclusive cursor and `upToSeq` an inclusive bound, both
  compared as `bigint`, because `seq` is the driver's text and `"10" < "9"` lexicographically.
- **`replayFromCheckpoint(store, {projector, persist}, {tx, stackId, graphKind, upToSeq?})`** reads
  `projection_checkpoints.last_seq` for `(stack_id, projection_name)` **on the caller's `tx`**, folds
  only the events above it, then calls `persist(state, tx)` and writes the new `last_seq` on the SAME
  transaction. `greatest(...)` on the upsert is the invariant, not a nicety: a rebuild bounded by an
  older `upToSeq` must not un-consume events another run already folded. A run that folds nothing
  writes nothing.
- **The module header carries the S8 asymmetry**, and it is why the checkpointed path is a separate
  function rather than a flag: the primary graph's projection is written in the appending
  transaction, so it cannot lag, and a `last_seq` for it could only disagree with the commit it rode
  in on; a caller that wants a checkpoint is by definition building something derived. The same
  header states why `apply` receives only `(state, event)`, and why a gap in `seq` is legitimate.
- **`packages/foundation/test/graph-events/event-corpus.ts`** builds the corpus from the contract's
  own builders -- `nodeStreamKey` over two identities (one spelled `  Ada   Lovelace `, so the
  normalization is exercised) and `edgeStreamKey` over the full composite -- never from hand-written
  key strings. It covers: two nodes, an edge created, the same edge RE-TYPED (a new stream, spec S3),
  that edge retired at version 2 of its own stream, a `seq` gap produced by an append whose
  transaction is rolled back between two committed batches, and one `wiki` event registered INSIDE
  the kg graph's `seq` window, so a missing filter is caught rather than merely suspected.
- **Specs the corpus exercises**: S2 (one log, two `graph_kind`s: each graph is folded and neither
  result contains the other's row), S3 (the re-typed edge derives a different key at its own version
  1; every stream's versions form an unbroken chain from 1), S4 (the rolled-back append leaves a real
  gap, and the fold consumes the committed `seq`s in ascending order across it), S5 (the corpus
  states the version chains `append` validates; the unique-constraint race itself stays pinned by
  T3's suite).
- **Tests**: `replay.test.ts` (8) -- deterministic fold, `seq` ordering observed from inside the
  projector, exactly two arguments per `apply`, graph isolation, gap tolerance, cursor/bound
  semantics, an empty window, and folding the same log twice into one state.
  `replay-checkpoint.test.ts` (5) -- first run over the whole log, resume after the checkpoint, an
  idle second run, a rolled-back caller transaction leaving NEITHER the projection's rows NOR the
  checkpoint, and a rebuild from a reset checkpoint leaving the same rows (keying, not counting).
  `event-corpus.test.ts` (5) -- the fixture's own claims, including that every key is derived.
- **TDD, observed**: RED before the implementation -- `TypeError: (0 , replayAll) is not a function`
  and `(0 , replayFromCheckpoint) is not a function`, 12 failed / 6 passed across the three files;
  GREEN after it, 68 tests over the 8 graph-event files. The RED is a missing export, not a failing
  assertion: this slice adds a module, so the first honest observation of it is that nothing resolves
  it yet. Said plainly rather than dressed up.

### T5 (`76e88173`): the engineering record

`docs/graph-event-store.md` states what the store is, that it is additive and **not yet the source of
truth for either graph**, the two time axes and why a `seq` gap is legitimate, stream identity and why
re-typing an edge opens a new stream, the two append-only barriers with the refusals measured on a
throwaway container, what a replay can and cannot answer today, and five named follow-ups. No content
pin accompanies it: it is a prose record, and this repository gates no document's content.

**Its row in `docs/README.md` is still due, and could not be staged.** That file carries
PRE-EXISTING uncommitted edits that are not this feature's -- the working-tree diff introduces the
engineering-records section and its table -- so adding the row would have committed someone else's
work under this branch's message. The exact row text to add when that work lands:

    | `graph-event-store.md` | What the shared, dimension-agnostic graph event log is today: the two time axes, stream identity, the append-only barriers, what a replay can answer, and what is not built yet. |

### Two facts this slice measured and did not paper over

1. **`pnpm-lock.yaml` had to change with the manifest, and it did.** `postgres` is now a
   `devDependency` of `@repo/foundation` (`^3.4.9`, already resolved in this lockfile): the store
   never names the driver, but `test/graph-events/event-store-harness.ts` builds the handle the way
   production does and previously resolved it only through workspace hoisting -- a phantom dependency
   a clean install or a hoisting change breaks. Measured before the reconciliation,
   `pnpm install --frozen-lockfile --lockfile-only` exits with `[ERR_PNPM_OUTDATED_LOCKFILE] ... 1
   dependencies were added: postgres@^3.4.9`, which is the install command `AGENTS.md` documents as
   the one. The lockfile edit is four machine-generated lines in the `packages/foundation` importer,
   written by pnpm itself while re-resolving, not by hand.
2. **An edge with a `null` polarity or modality cannot be stored at all.** `STREAM_KEY_NULL_COMPONENT`
   is `"\u0000null"`, so such an edge derives a `stream_key` containing `U+0000`, and Postgres
   refuses that character in a `text` value outright. Measured while seeding the corpus: `invalid
   byte sequence for encoding "UTF8": 0x00` (SQLSTATE `22021`) from the stream-version probe
   `append` runs before its insert. The corpus therefore states explicit `polarity` and `modality` on
   both of its edges, and the defect is follow-up 2 in the record. Fixing it changes the
   stream-identity encoding, so it is its own slice and nobody's silent edit.

### Verification of this slice (final tree, every command run by hand)

| Command | Observed |
| --- | --- |
| `pnpm run build` | success -- `dist/index.js` 1.28 MB, `dist/api.js` 1.88 MB, dts `dist/index.d.ts` 61.31 KB |
| `pnpm run typecheck:kg` | 693 files checked; 0 diagnostics baselined across 0 entries; no regression |
| `pnpm run fallow:kg` | 0 dead-code, 0 complexity, 0 duplication introduced since `d5173379` |
| `pnpm exec tsc --noEmit` | exit 0, no output |
| `pnpm run lint` | 2447 files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression |
| `pnpm run fallow:ci` | pass -- 0 dead-code, 0 complexity, 0 duplication |
| `pnpm --filter @repo/foundation test` | 815 files: 811 passed, 4 skipped; 4957 tests: 4952 passed, 5 skipped, **0 failed**; 560.63 s |
| `apply-schemas.sh` then `apply-schemas.sh --check` on a throwaway `pgvector:pg16` (removed after) | apply ok; check ok -- policies 48, 469 declared columns all present, parity ok, every tenant table enforces row-level security |
| `pnpm run typecheck:tests` | **fails on pre-existing debt, not on this slice**: `packages/wiki/src/ingest/web-error-redaction.test.ts: 1 diagnostics exceeds baseline 0`. That file is untouched here; `test-typecheck-baseline.json` is unchanged (no diff). |

### T7 (`b7226522`, `07eff667`, `e7c93c48`): the two stream-identity defects T4 measured

Two slices, because they are two different defects with two different subjects: the ENCODING of a key
and the COLUMNS the uniqueness constraint partitions on. Both were found by T4/T6 and recorded as
follow-ups 2 and 3 of `docs/graph-event-store.md`; this closes both. No data migration and no
compatibility shim for existing keys, per the user's standing decision that data does not matter here.

**Slice (a) — the key is a JSON component array (`b7226522`, 9 files, +387/−122).**

- RED, observed on the database before the fix: appending an edge whose `polarity` and `modality` are
  both `null` failed with `invalid byte sequence for encoding "UTF8": 0x00`, SQLSTATE `22021`
  (`where: 'unnamed portal parameter $3'`) from `lastStreamVersions`; a component carrying `U+0000`,
  `U+001F`, a quote and a backslash failed with `InvalidStreamKeyError: stream key component
  "identityKey" contains U+001F or U+0000, which the composite encoding reserves`; and seeding the
  corpus with the null edge skipped all 8 replay tests on the same `22021`.
- The encoder is now `JSON.stringify` of the normalized component tuple — trim, collapse whitespace
  runs, lowercase per component, `null` kept as JSON `null` — with **one** encoder for both stream
  kinds, so a node key is `["ada lovelace"]` and an edge key is
  `["ada lovelace","analytical engine","designed","positive","asserted"]`. No character is
  reserved; a control character is escaped, so the encoded key holds no raw control character and is
  always a legal `text` value. The empty component is still refused with the typed error, because it
  names no subject.
- `stream-key.test.ts` was REWRITTEN rather than trimmed: every old rule survives in its new form
  (normalization, the fixed point, direction, re-typing, null versus stated polarity/modality, the
  empty component) and the old reserved-character cases became their opposite — a separator-bearing
  component cannot forge a boundary, and the STRING `"null"` is not the absent component. New cases:
  a nine-tuple collision set whose keys are pairwise distinct, and a component carrying `U+0000`,
  `U+001F`, a quote and a backslash. `stream-identity-encoding.test.ts` is the database half: it
  appends both and reads them back unchanged.
- The corpus states the case that was unappendable (`admiration-created`, an edge with no polarity
  and no modality, key `["ada lovelace","charles babbage","admired",null,null]`), and `replay.test.ts`
  and `replay-checkpoint.test.ts` fold it (5 projected kg streams, not 4).

**Slice (b) — `graph_kind` in stream uniqueness (`07eff667`, 7 files, +195/−39).**

- RED, observed before the fix: the same identity at the same version under both graphs was refused
  by the application-side chain check first — `EventAppendError: stream "["ada lovelace"]" is at
  version 1 where the next event must be version 2; a stream is a sequence, so a version is never
  skipped or repeated` — and the raw insert, measured with `psql` on a throwaway container, was
  refused by the database with `ERROR:  duplicate key value violates unique constraint
  "graph_events_stream_version_key"` / `DETAIL:  Key (stack_id, stream_kind, stream_key,
  stream_version)=(<uuid>, node, ada lovelace, 1) already exists.` Bypassed, that `23505` reached the
  caller as `ConcurrencyError`, i.e. "re-read a stream that never moved".
- The constraint is `unique (stack_id, graph_kind, stream_kind, stream_key, stream_version)` in BOTH
  `migration_graph_events.sql` and `schema.sql`, named `graph_events_graph_stream_version_key`, and
  `event-store.ts` keys its `23505` translation on that name. The chain check in `append` partitions
  on the same four columns, so each graph continues its own versions instead of the wiki event being
  refused as a gap on the kg stream.
- Stated consequence, not papered over: `create table if not exists` cannot alter an existing table,
  so a database created by an earlier revision of the migration keeps the narrower constraint. **That
  was the state after this slice and it is no longer the state of the tree**: the path was a fresh
  volume, and T8 below replaces it with a catalog-guarded convergence block, measured.
- The corpus states the pair the old key forbade: the wiki event reuses the kg node's identity string
  at stream version 1, `replay.test.ts` folds both graphs over it and observes the same key holding
  `node.declared` in one graph and `page.compiled` in the other, and
  `stream-identity-uniqueness.test.ts` (2 tests) proves both rows exist and that the two version
  chains are independent.
- GREEN, after both slices: all 10 graph-event files, 75 tests.

**Verification of this slice (final tree, every command run by hand)**

| Command | Observed |
| --- | --- |
| `pnpm --filter @repo/foundation test` | 817 files: 813 passed, 4 skipped; 4964 tests: 4959 passed, 5 skipped, **0 failed**; 518.39 s |
| `pnpm exec tsc --noEmit` | exit 0, no output |
| `pnpm run lint` | 2450 files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression |
| `pnpm run fallow:ci` | pass — 0 dead-code, 0 complexity, 0 duplication introduced since `d5173379` |
| `pnpm run build` | success — ESM and DTS builds; `dist/index.d.ts` 61.31 KB |
| `apply-schemas.sh` then `apply-schemas.sh --check` on a throwaway `pgvector:pg16` (removed after) | apply ok; check ok — policies 48, 469 declared columns all present, parity ok, every tenant table enforces row-level security. Catalog confirms `graph_events_graph_stream_version_key | UNIQUE (stack_id, graph_kind, stream_kind, stream_key, stream_version)` |
| `pnpm run typecheck:tests` | **fails on pre-existing debt, not on this slice**: `packages/wiki/src/ingest/web-error-redaction.test.ts: 1 diagnostics exceeds baseline 0`. That file is untouched here; `test-typecheck-baseline.json` is unchanged. |

`pnpm-lock.yaml` is untouched by this slice: its `postgres` entry is required for a frozen-lockfile
install and stays as the deliberate keep decision recorded above.

The suite was re-run in full AFTER the dedup refactor `fallow:ci` forced (a 12-line clone group inside
`replay-checkpoint.test.ts`), so the counts above belong to the final tree.

### T8 (`c1146d75`, `4d678cdc`): the migration converges the constraint

**The defect in one sentence:** `create table if not exists` does nothing to a table that already
exists -- no constraint, no index, no column, and no warning -- so the earlier revision's narrower
`graph_events_stream_version_key` survived under this branch's four-column declaration, and the file
never converged an existing database at all. The same file name therefore described two different
schemas, and an append sharing one identity across both graphs failed on the database nobody could
tell was divergent.

**What changed**, in `migration_graph_events.sql` AND its `schema.sql` GROUP 18 mirror: a
catalog-guarded `do` block after the table creation drops `graph_events_stream_version_key` if it
exists and adds `graph_events_graph_stream_version_key` only when `pg_constraint` says it is absent
(`add constraint` has no `if not exists`, and a bare one fails `42710` on a fresh database, where the
`create table` has just added it). Same name, same four columns, same order -- `event-store.ts` keys
its `23505` translation on that name. Both headers were rewritten so the block explains itself
instead of looking like belt-and-braces, including what the drop-then-add costs: it fails on rows that
violate the four-column key, and this feature's data does not matter, so a database in that state is
a database to recreate rather than a reason for a permanent divergence.

**Which revision the "previous" database came from.** The delegated instruction named `c86867eb` as
the previous commit, and that is not the revision holding the obsolete constraint:
`git show c86867eb:packages/llmwiki-kg/db/schema.sql` already carries
`graph_events_graph_stream_version_key`, because `07eff667` changed the key before that docs commit.
The divergence exists only in a database built by `07eff667^` (`b7226522`), which is what the
measurement below used after `git show` confirmed both files' constraint at that revision.

**Measurement** -- one throwaway `pgvector:pg16` container (removed afterwards) holding two
databases: `oldrev`, built by the OLD revision's own runner from `git archive b7226522`, and `fresh`,
built from a clean database by the current runner.

| Step | Observed |
| --- | --- |
| old revision's declaration (`07eff667^`, both files) | `constraint graph_events_stream_version_key unique (stack_id, stream_kind, stream_key, stream_version)` |
| `oldrev` as built | `graph_events_event_id_key | UNIQUE (event_id)`, `graph_events_pkey | PRIMARY KEY (stack_id, seq)`, `graph_events_stream_version_key | UNIQUE (stack_id, stream_kind, stream_key, stream_version)`; the declared four-column key ABSENT |
| `--check` on `oldrev` BEFORE converging | exit 0 and GREEN on the divergence: `policies: 48` / `schema parity: 469 declared columns all present.` / `schema parity: ok` / `ok: every tenant table enforces row-level security.` |
| one `./scripts/apply-schemas.sh` pass | exit 0, ends `done.` |
| `oldrev` after the pass | `graph_events_event_id_key | UNIQUE (event_id)`, `graph_events_graph_stream_version_key | UNIQUE (stack_id, graph_kind, stream_kind, stream_key, stream_version)`, `graph_events_pkey | PRIMARY KEY (stack_id, seq)`; a count over both names returns `graph_events_graph_stream_version_key\|1` and nothing for the obsolete name |
| catalogue versus `fresh` | 181 `public`+`wiki` constraints and 123 indexes on each side; `diff` empty on both |
| SECOND pass on the same database | exit 0; 0 `ERROR` lines in 248 stderr lines; the only `graph_events` notices are `relation "graph_events" already exists, skipping` and `constraint "graph_events_stream_version_key" for relation "graph_events" does not exist, skipping`; catalogue identical to the pass before |
| obsolete key re-added by hand (the "both" state), one pass | converged: only the declared key remains, catalogue identical to `fresh` |

**What the gate cannot see, and why no gate was added.** `./scripts/apply-schemas.sh --check` asks
four questions -- the `pg_policies` count, tenant-table registration, row-level security, and columns
-- and reads no constraint anywhere: `scripts/schema-parity-check.ts:51-52` states the omission
itself, its only database query selects from `information_schema.columns` (`:574-580`), and its
declaration parser deliberately skips table-level items (`:110-119`, `:324-329`), so the declared
constraint never even enters the declared surface. What a constraint-blind check cannot see:
a constraint that is entirely absent; one that exists under another name; one whose COLUMN LIST
changed -- exactly this divergence, where every table and every column are present and the check is
green; a duplicated constraint; or a constraint a migration never re-applied. `test/dimensions/db-parity-migration.test.ts:301-311`
does read `pg_constraint` and is no substitute: both databases it compares are built from the CURRENT
tree's files, so it observes mirror drift and never a file replayed over a database an earlier
revision built. Recorded as follow-up 4 in `docs/graph-event-store.md`. **No check was changed and
none was added**: whether `--check` should read `pg_constraint`, and how it would normalise
`pg_get_constraintdef` output, is a review decision, not a task of this slice.

**Verification (final tree, every command run by hand)**

| Command | Observed |
| --- | --- |
| `./scripts/apply-schemas.sh --check` on the fresh database of the throwaway container | exit 0 -- `policies: 48`, `469 declared columns all present`, `schema parity: ok`, every tenant table enforces row-level security |
| `pnpm --filter @repo/foundation test` | 817 files: 813 passed, 4 skipped; 4964 tests: 4959 passed, 5 skipped, **0 failed**; 533.95 s |
| `pnpm exec vitest run packages/foundation/test/graph-events/` | 10 files, 75 tests, all passed -- the store suites replay the schema files this task changed |
| `pnpm run lint` | 2450 files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression |
| `pnpm run fallow:ci` | pass -- 0 dead-code, 0 complexity, 0 duplication introduced since `d5173379` |

**Not verified, said plainly:** no test replays a previous revision of a schema file against a
database, so this convergence block has the measurement above as its evidence and none from the
suite. Adding one means freezing an old migration the way
`test/fixtures/wiki-schema-pre-db-parity.sql` freezes the wiki schema, which is a decision of its own
and not part of this task. And `--check` cannot see the object this task converges, so its green is
not evidence that the constraint is right -- the catalogue queries above are.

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

L4. Sequencing correction on scope, verbatim:
> "recurda que por cada dimenios de madar el fetarue al final, ahora estamos haciendo lo sharde la estructura comun"

Per-dimension features are deferred to the end; this feature is the shared structure only, and nothing in it may touch ontology_* tables, wiki.pages or any per-dimension projector.
