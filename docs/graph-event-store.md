# The shared graph event store

`public.graph_events` is one append-only log for **both** graphs this repository compiles — KG: `public.ontology_entities` / `public.ontology_relationships`; wiki: `wiki.page_links` / `wiki.page_nodes` (the wiki graph's projection, while `wiki.pages` holds page text and `wiki.curated_links` holds curated links) — discriminated by `graph_kind in ('wiki', 'kg')`. One vocabulary, one stream-identity derivation, one set of version and provenance columns, and no per-dimension event table anywhere: a dimension that writes events writes this one.

Nothing here is a proposal. It records what is in the tree at this branch, and the parts that are deliberately not built yet.

## It is additive, and it is the write model for both graphs now

The migration is `packages/llmwiki-kg/db/migration_graph_events.sql`, registered in `SCHEMA_FILES` and `REQUIRED_TENANT_TABLES`. It creates two tables and nothing else: no existing table is dropped, altered, backfilled or migrated, and re-running it is a no-op except for two intended consequences stated below — an earlier revision's UPDATE policy and write privileges are revoked, and the stream-version **constraint** is converged onto the declared shape.

**For BOTH graphs the log is the WRITE model at this commit, and the graph tables are derived state
written only by their projector.** That is a change from the state this section was first written in, and
it landed per dimension, each in a feature of its own:

- **wiki** (`graph_kind = 'wiki'`): `wiki.page_links` and `wiki.page_nodes` are written ONLY by
  `packages/wiki/src/dimensions/wiki/topology-projection.ts`, materialized at the end of each compile stage
  that states facts, and the viewer graph and the graph eval READ them through `readWikiTopologyRows`
  (`packages/wiki/src/dimensions/wiki/topology-rows.ts`). `wiki.pages.links` is still the compiler's
  rendered artefact and is no longer an edge source; page TEXT stays the markdown compiler's and this log
  never governs it. `docs/wiki-event-sourced-topology.md`, §"The flip: the graph reads its own projection",
  is the record.
- **kg** (`graph_kind = 'kg'`): `packages/llmwiki-kg/ts/src/core/kg-events/live-projection.ts` is the ONE
  writer of `ontology_entities`, `ontology_relationships` and the two attribution tables, folding the
  Stack's log through the caller's transaction; the command paths STATE a fact instead of writing a row
  (`core/document-consolidation.ts` decides from that fold), and `projectStack` is called by the ingest,
  reclassify, description-synthesis and consolidation paths.

Reads still answer from the TABLES — that is what a projection is for — but the tables no longer decide
what is true. What the two dimensions do differently, stated rather than flattened: the wiki's
`rebuildWikiPageLinks` is delete-then-insert, so a row the log does not state is REMOVED by the next
materialization; the kg projector never deletes, because absence of a fact is not a fact — forget is a
mark, never an erasure. **A fact can be in the log and not in a projection only in the window before that
projection is materialized, which is why the wiki's materialization runs inside the same transaction as
the facts it derives from.** `docs/kg-event-sourced-graph.md` still describes the kg dimension's
emission-only phase and is STALE at this commit; the paragraph above, not that page, is what holds for kg.

The migration stays additive — nothing is dropped, altered or backfilled — and the sentence that used to
follow it, that the feature can be reverted by not reading the log, is **no longer available for either
dimension**: the tables are written only by the projectors, so reverting means reverting the writers, with
no data migration back.

## An existing database converges onto the declaration — and the gate does not check that

`create table if not exists` does **nothing** to a table that already exists: no column, no constraint, no index, and no warning. So this feature's one shape change — per-stream version uniqueness, from `(stack_id, stream_kind, stream_key, stream_version)` to `(stack_id, graph_kind, stream_kind, stream_key, stream_version)` — left every database built by the earlier revision of the migration carrying the narrower key while a fresh database got the four-column one. Two different schemas, one file name, and silence about the difference.

So `migration_graph_events.sql` re-converges it, and its `schema.sql` GROUP 18 mirror does the same: a catalog-guarded `do` block drops the obsolete `graph_events_stream_version_key` where it exists and adds `graph_events_graph_stream_version_key` only when `pg_constraint` says it is absent — `add constraint` has no `if not exists` form, so a bare one fails on a fresh database where the `create table` has just added it. Both halves are no-ops where their object never existed, so every intermediate state converges: obsolete only, declared only, both, or neither, and a second run changes nothing.

It is a drop followed by an add, so it **would fail on rows that violate the four-column key**. This feature's data does not matter — the standing ruling recorded in `odd/tasks/graph-event-store.md` is that it can be dropped — so converging is correct here, and a database in that state is a database to recreate rather than a permanent divergence. A database that only ever satisfied the narrow key cannot be in that state anyway: a set unique on fewer columns is unique on more of them.

**Measured on a throwaway `pgvector:pg16` container** (removed afterwards), a database built by the revision before the constraint changed (`07eff667^`), then one `./scripts/apply-schemas.sh` pass:

| Step | Catalogue |
| --- | --- |
| as built | `graph_events_stream_version_key` → `UNIQUE (stack_id, stream_kind, stream_key, stream_version)`; no `graph_events_graph_stream_version_key` at all |
| after one pass | `graph_events_graph_stream_version_key` → `UNIQUE (stack_id, graph_kind, stream_kind, stream_key, stream_version)`; obsolete absent; the declared name counted `1` |
| against a fresh database from `schema.sql` | all 181 `public`+`wiki` constraints and all 123 indexes identical, line for line |
| second pass, same database | exit `0`, zero `ERROR` lines, catalogue identical; the only notices are `relation "graph_events" already exists, skipping` and `constraint "graph_events_stream_version_key" for relation "graph_events" does not exist, skipping` |
| obsolete constraint re-added by hand (the "both" state) | one pass drops it and leaves the declared one, count `1` |

### What the gate cannot see — follow-up 4, recorded and not fixed here

`./scripts/apply-schemas.sh --check` answers four questions: the `pg_policies` count, tenant-table registration, row-level security on every registered tenant table, and **columns**. It reads no constraint, anywhere:

- `scripts/schema-parity-check.ts:51-52` says so in its own header: *"Does NOT catch: a wrong column TYPE, a missing or different DEFAULT, a changed NULLABILITY, a missing INDEX, a missing CONSTRAINT …"*.
- `scripts/schema-parity-check.ts:574-580` — the file's only database query selects `table_schema` and `column_name` from `information_schema.columns`, and nothing else.
- `scripts/schema-parity-check.ts:110-119` with `:324-329` — the **declaration** side skips table-level items on purpose: a `create table` body entry opening with `constraint`, `primary`, `unique`, `check`, `foreign`, `exclude` or `like` is not a column, so the declared constraint never even enters the declared surface.

A **constraint-blind** check therefore cannot see: a `unique`, `check`, `foreign key` or `primary key` that is entirely absent; one that exists under a different name; one whose **column list changed** — exactly this feature's divergence, where the table and every column are present and the check is green; a duplicated constraint; or any constraint a migration never re-applied because the file had already run. Measured on the divergent database above, *before* the converging pass, `--check` printed:

```text
policies: 48
schema parity: 469 declared columns all present.
schema parity: ok
ok: every tenant table enforces row-level security.
```

That is a green over the exact divergence this branch converges: this repository's "a green that did not run" failure mode, inside the gate the project relies on. It is why the convergence lives in the migration instead of in an assumption that the gate would notice — and why adding a constraint half to `--check` is a **review decision**, deliberately not taken in this change (follow-up 4 below).

`test/dimensions/db-parity-migration.test.ts:301-311` does read `pg_constraint`, and it is no substitute: the databases it compares are both built from the **current** tree's files, so it observes mirror drift and never a file replayed over a database an earlier revision built.

## Two time axes, and why `seq` has gaps

Three orderings live on every row, and they answer different questions:

| Column | What it is | Who produces it |
| --- | --- | --- |
| `occurred_at` | when the fact became true in the domain | the appender; `timestamptz`, `not null` |
| `recorded_at` | when the row was written | the database's `now()` |
| `seq` | registration order across every stream and every tenant | `bigint generated always as identity` |

`occurred_at` and `recorded_at` are independent on purpose: a backfill writes old facts now, and an event that arrived late is not an event that happened late. Sorting by `recorded_at` answers "what did this compile change"; sorting by `occurred_at` answers "what was true when". The two indexes on the table are the two questions — `graph_events_replay_idx (stack_id, graph_kind, seq)` and `graph_events_occurred_at_idx (stack_id, occurred_at)`.

**A gap in `seq` is normal and is not a defect.** The identity counter is not transactional: a transaction that inserts events and then rolls back consumes its values and returns them to nobody. So the log's registration order is a sparse sequence, and every reader must treat `seq` as an ORDER, never as a count:

- a checkpoint is a high-water mark (`projection_checkpoints.last_seq`), never "how many events I have seen";
- a resume cursor is exclusive, because the cursor is the `seq` of an event already consumed;
- nothing may compute "events I am missing" as `max(seq) - count(*)`.

The test corpus produces this fact rather than stating it: `packages/foundation/test/graph-events/event-corpus.ts` appends a batch, appends one more event inside a transaction it deliberately rolls back, then appends the rest — so the suite observes a real gap with real values, and a replay that mistook `seq` for a count would fail on it.

`seq` reaches TypeScript as **text**, not a number: the driver hands `int8` back as a string, and `Number(seq)` is lossy past 2^53. `StoredEvent.seq` is therefore `string` (typed `EventSeq`), and the replay harness compares cursors as `bigint`.

## Stream identity, and why re-typing an edge opens a new stream

`stream_key` is the subject's **domain identity**, fixed at creation and never derived from a mutable field. It is derived in exactly one place, `packages/foundation/src/graph-events/stream-key.ts`, because two derivations would not "mostly agree": they would open two streams for one subject, the unique version constraint would never fire across them, and a replay would see two half-histories that each look complete.

- Every component is normalized the same way: trimmed, internal whitespace runs collapsed, lowercased. Lowercase is agreement, not taste — `kg_entity_identity_key()` in `schema.sql` derives `lower(btrim(name))` for the identity the database itself mints.
- The key is **`JSON.stringify` of the component tuple**. A **node** key is a one-element array of its normalized identity (`["ada lovelace"]`); an **edge** key is the five-element array `(from, to, type, polarity, modality)`, normalized — `["ada lovelace","analytical engine","designed","positive","asserted"]`. **One encoder serves both stream kinds**, so there is exactly one definition of identity and no prefix is needed to keep a node key apart from an edge key.
- An absent polarity or modality is JSON **`null`**: a literal inside the array, not a sentinel. The encoding is therefore collision-free **by construction** and reserves **no character at all**. The array's own brackets and commas are the component boundaries, and a component cannot forge one because JSON escapes `"` and `\`; the STRING `"null"` is not the `null` literal; and every control character (`U+0000`–`U+001F`) is escaped, so an encoded key contains no raw control character and is always a legal `text` value.
- The only refusal left is an **empty identity component**: a component that normalizes to nothing names no subject, so it raises `InvalidStreamKeyError`. Nothing is refused for what it contains.

The previous encoding joined the components with `U+001F` and marked absence with a sentinel beginning `U+0000`, and it refused both characters inside a component. It is gone, and follow-up 2 below records why: the sentinel made an edge with no polarity or modality unappendable.

Because the type and the claim force are *in* the key, **re-typing an edge is closing one stream and opening another, never an update**: `A collaborated with B` and `A corresponded with B` are different claims about the same two objects, each with its own version chain, so a correction stays distinguishable from a contradiction. In the corpus the two keys are derived from the raw identities and the test asserts they differ, both at version 1.

Concurrency is per stream: `unique (stack_id, graph_kind, stream_kind, stream_key, stream_version)` — constraint `graph_events_graph_stream_version_key` — is the arbiter, so two writers racing on one stream cannot both win through an application check. `EventStore.append` translates SQLSTATE `23505` on that constraint into `ConcurrencyError` and does not pre-check. The one thing it does check itself is a **gap in the version chain** (a request for version 7 on a stream at 2), which the database cannot see because 7 is unique; that check partitions on the same four columns, so each graph continues its own chain.

`graph_kind` is part of the key because the two graphs are two identity spaces: a wiki page and a KG entity may carry the same identity string at the same stream version, and each keeps its own version chain. The corpus states exactly that pair — the wiki event reuses the KG node's identity at stream version 1 — and the replay suites fold both graphs over it. Follow-up 3 below records the defect this closes.

## Provenance and versioning travel with the event

`metadata jsonb` carries at minimum `job_id`, `document_id`, `model`, `source_hash`, so source attribution in a read model stays rebuildable from the log alone. `job_id` is *also* a first-class column, because "everything this compile produced" has to be an indexable predicate while `metadata` stays free-form.

`schema_version` is stored per event, and `upcast.ts` moves an old payload forward one version at a time on read. So a change to a payload shape never rewrites the log, and a replay's meaning of an old event depends on the event and the upcaster, not on the current read model. `SCHEMA_VERSION` is `1` today, so the process-wide chain has nothing to apply yet; the registry value (`createUpcasterRegistry(target)`) is public so the chain is testable before it is first needed.

## Append-only, enforced twice by the database

There is no `update`, no `delete` and no `replace` on the store's surface — not as a convention, but as the absence of a name to call. The database says the same thing at two layers that fail independently, which is why both are measured rather than inferred:

1. **Privilege.** `migration_graph_events.sql` runs `revoke update, delete on public.graph_events from llmwiki_app`, guarded on the role's existence. The tenancy migration had already granted all four privileges on every table in `public` (and through `alter default privileges`), and grants are additive — so the `revoke` is the one statement in that file that can take something away. Measured on a throwaway `pgvector:pg16` container: at the base commit the application role ran `UPDATE 1` and the row read `tampered`; on this branch the same statement gets `ERROR: permission denied for table graph_events` (SQLSTATE `42501`), and so does `DELETE`.
2. **Policy.** Row-level security is enabled and FORCED, and there is **no UPDATE policy and no DELETE policy** — the append-only half a policy can enforce is the absence of those two policies, which is why the set is split instead of the customary single `FOR ALL` policy. Measured with a probe role that is granted those privileges back: `UPDATE 0` and `DELETE 0`, with the row unchanged, because a session that matches no policy reaches no row.

The only write capability the application role keeps beyond `SELECT`/`INSERT` is `nextval` on the identity sequence, which can create a `seq` gap (legitimate, above) and cannot rewrite or erase a row. `UPDATE`, `DELETE`, `TRUNCATE`, an upsert's `DO UPDATE` branch and `setval` are all refused.

`test/dimensions/kg-rls-tenant-catalog.test.ts` holds the catalog control that notices a regression here: it declares the append-only relations **by name** (`public.graph_events`, no pattern, no heuristic) and requires an INSERT policy, no UPDATE policy, no DELETE policy, and no UPDATE/DELETE privilege for `llmwiki_app`. Every other tenant relation keeps the original "INSERT and UPDATE policy" rule unchanged.

## Two projections, and only one of them has a checkpoint

The **primary graph's** projection is written in the SAME database transaction that appends the events. There is no outbox and no asynchronous consumer, so it cannot be behind its own log: if the transaction commits, both exist; if it rolls back, neither does. That is why `EventStore.append` takes the caller's transaction instead of opening one, and why no checkpoint row exists for it — a `last_seq` there could only ever disagree with the commit it rode in on.

`projection_checkpoints` therefore exists for **derived projections and rebuilds**: things that can lag, be dropped, or be built by a process that is not the one that appended. The wrapper in `packages/foundation/src/graph-events/replay.ts` (`replayFromCheckpoint`) reads `last_seq` for `(stack_id, projection_name)`, folds only the events above it, then writes the projection's rows and the new `last_seq` **on the caller's transaction** — so a rollback moves neither, and a mark can only move forward (`greatest`), never backward.

## What a replay can and cannot answer today

`replayAll(store, projector, { stackId, graphKind, fromSeq?, upToSeq? })` folds one graph's committed log in `seq` order through `projector.apply(state, event)` and returns the final state plus the last `seq` it consumed. `apply` receives exactly two arguments — the state it built and one event — which is the signature-level half of "a replay never reads a read model"; the rest is stated in the module header and cannot be enforced by a type.

**It can answer:**

- what a graph's read model looks like when derived from the log alone, deterministically: the same log folded by the same code yields the same state, which is what makes a rebuild a *check* on a projection instead of a way to change it;
- what changed up to a point in the log (`upToSeq`), i.e. "rebuild the state as it stood before the incident";
- what is missing since a checkpoint, because a checkpoint is a `seq` mark and gaps are tolerated;
- which stream a fact belongs to, and whether two facts are the same claim (stream identity), independently of any read model.

**It cannot answer, today:**

- **anything about facts that were never appended.** The log begins when a dimension starts writing it. There is no backfill of history that predates it, and no tool in the tree reconstructs one.
- **which dimension's projection is right.** The store publishes no projector of its own: `packages/foundation`
  ships the contract, one graph-agnostic harness, and the corpus, and each dimension folds its own log in
  its own package (`dimensions/wiki/topology-projection.ts`, `kg-events/projector.ts`). What is still
  per-dimension work is the CHECKPOINTED wiring — follow-up 3 below.
- **anything from a superseded payload without an upcaster.** `SCHEMA_VERSION` is 1, so nothing has changed shape yet; the first payload change obliges an upcaster for every event type it touches, and a replay without one raises `UpcastError` rather than guessing.
- **"what did the primary graph look like according to the log" as an independent cross-check.** Because the primary projection is written in the appending transaction, a replay of it would only re-derive what that transaction already wrote; comparing the two is not an independent test of either.

## Two `exactOptionalPropertyTypes` defects, and the gate that now covers the class

`driverVerdict` returned a `constraint` member set explicitly to `undefined` when the driver
reported no constraint name, and `replayFromCheckpoint` passed `upToSeq: undefined` into a
`ReplayRequest` whose member is optional. Both are errors under
`exactOptionalPropertyTypes` and neither is an error without it. Compiled under the four
strict flags this branch now applies to the directory, with both files taken from the base
commit `a75a7ae0`, the program reported exactly two diagnostics and nothing else:

```text
packages/foundation/src/graph-events/event-store.ts(452,7): error TS2375: Type '{ code: string; constraint: string | undefined; }' is not assignable to type '{ code?: string; constraint?: string; }' with 'exactOptionalPropertyTypes: true'. Consider adding 'undefined' to the types of the target's properties.
  Types of property 'constraint' are incompatible.
    Type 'string | undefined' is not assignable to type 'string'.
      Type 'undefined' is not assignable to type 'string'.
packages/foundation/src/graph-events/replay.ts(200,64): error TS2379: Argument of type '{ stackId: string; graphKind: GraphKind; fromSeq: string; upToSeq: string | undefined; }' is not assignable to parameter of type 'ReplayRequest' with 'exactOptionalPropertyTypes: true'. Consider adding 'undefined' to the type of the target's properties.
  Types of property 'upToSeq' are incompatible.
    Type 'string | undefined' is not assignable to type 'string'.
      Type 'undefined' is not assignable to type 'string'.
```

### Why no gate saw them

Both files live in `packages/foundation/src`, which the root program (`tsconfig.json`) does
include — but the root program does not set `exactOptionalPropertyTypes`, so both compiled
there. The one program in the tree that does set it is the KG package program
(`packages/llmwiki-kg/ts/tsconfig.json`), and it included **zero** files under
`graph-events/`: `tsc -p packages/llmwiki-kg/ts/tsconfig.json --listFiles | grep -c
graph-events` → `0`, against `11` matches for `packages/foundation/src`. So
`pnpm run typecheck:kg` printed `0 diagnostics baselined; no regression` over a tree
carrying two real diagnostics, and that sentence was true about its baseline the whole time.

A diagnostic can only come from a program that includes the file, and a file is only
checked under a flag the program sets. Those are the two questions that falsify a claim like
this one before anyone acts on it, one command each, and they are what `AGENTS.md` states
under "Read a gate's output for what it measured".

### The fix: absence spelled as absence

The fix is a conditional spread in each place — `driverVerdict` omits `constraint` when the
driver reported no constraint name, `replayFromCheckpoint` omits `upToSeq` when no bound was
given — so a missing constraint name and an absent replay bound are missing members instead
of present members holding `undefined`. No `any`, no `ts-expect-error`, no cast, no baseline
edit, and no change to `ReplayRequest`, `ReplayOutcome`, `EventStore` or any export.

Behaviour is unchanged, and it is unchanged **by construction for these consumers**:
`asConcurrencyError` reads `verdict.code` and `verdict.constraint` by value, so an absent
member and a member holding `undefined` are the same value there; `withinUpperBound` reads
only the value and returns the event list untouched when no bound is given; and nothing in
`graph-events/` enumerates keys or tests presence with `in` or `hasOwnProperty`, which is
the only way "present and `undefined`" and "absent" could be told apart. A consumer that
did either of those is the thing to check before this encoding is changed again.

### The gate that covers the class now

`pnpm run typecheck:foundation` runs `tsconfig.foundation-strict.json`: the root config plus
`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noUnusedLocals` and
`noUnusedParameters`, over `packages/foundation/src` only. Tests stay out on purpose —
`typecheck:tests` owns that tier with its own baselined program, so this gate is not claimed
to cover foundation's tests. It runs in `pnpm run gates:static`, in `.husky/pre-commit` and
in CI's existing `build-and-test` step, which it shares with `typecheck:kg`.

It was observed red on this defect before it was trusted: reverting `replay.ts` alone to
`a75a7ae0` (`sha256` `f24a5d06…ffa9`) made it exit `2` naming
`replay.ts(200,64): error TS2379`, and restoring the file returned the digest to
`7b1fe77e…c2b0` and the gate to exit `0` with no output. The three programs, the asymmetry
that made a third one necessary, and that red-then-green episode are recorded in
`docs/turborepo.md` under "The foundation strict program".

### The regression pin, and what it does not prove

`packages/foundation/test/graph-events/event-store.test.ts` gained `append: passes a
code-only 23505 through instead of calling it a lost race`. It installs a `BEFORE INSERT`
trigger on `public.graph_events`, scoped `when (new.stream_key = 'node-code-only-23505')`,
that raises SQLSTATE `23505` with no constraint name, appends to that key, and asserts that
the error is not a `ConcurrencyError`, that its SQLSTATE is `23505`, that the raised
sentence arrived intact one cause down, and that nothing moved: the log count is unchanged
and the stream holds no rows. Trigger and function are dropped in a `finally`, so nothing
outlives the test.

What it pins is the branch the fix introduced: `append` translates `23505` into a
`ConcurrencyError` only when the constraint name says the stream-version index answered,
and a constraint name is exactly what the fix stopped inventing. What it does **not** prove
is the compiler error — it passes on the pre-fix tree too, by design, because it
characterises behaviour the fix preserved rather than the diagnostic the fix removed. The
RED evidence for the fix is the strict program's exit `2`, quoted above. Read the pin as a
regression pin on `asConcurrencyError`'s translation rule, never as evidence that
`exactOptionalPropertyTypes` is satisfied.

## Named follow-ups

The numbers are the original record's, so a reader holding an older copy can match them; 2 and 3
are closed below rather than deleted.

1. **README index row.** `docs/README.md` carries the engineering-records table this file belongs in. That file has uncommitted edits that are not this feature's, so the row was recorded in `odd/tasks/graph-event-store.md` instead of being added here. Exact row text:
   `| \`graph-event-store.md\` | What the shared, dimension-agnostic graph event log is today: the two time axes, stream identity, the append-only barriers, what a replay can answer, and what is not built yet. |`
2. **`@repo/foundation` declares `postgres` as a devDependency** for `test/graph-events/event-store-harness.ts`, which builds the handle the way production does. The declaration and its `pnpm-lock.yaml` entry have to land together: with the manifest alone, `corepack pnpm install --frozen-lockfile` refuses with `ERR_PNPM_OUTDATED_LOCKFILE`, which is the command `AGENTS.md` documents as *the* install.
3. **No per-dimension CHECKPOINTED wiring.** Both dimensions have a projector and both materialize their
   projection in production; neither rides `projection_checkpoints`, so the checkpointed path is exercised
   only by the corpus suite — which is real evidence about the harness and no evidence about a dimension.
4. **`--check` is constraint-blind.** `scripts/schema-parity-check.ts` compares declared **columns** against `information_schema.columns` (`scripts/schema-parity-check.ts:574-580`) and states the omission itself (`:51-52`); its declaration parser skips table-level items (`:110-119`, `:324-329`). What it cannot see: a missing, renamed, duplicated or differently-columned `unique` / `check` / `foreign key` / `primary key` — including the obsolete `graph_events_stream_version_key` this branch now converges, which measured green on `--check` while the four-column key was absent. Adding a constraint half to the check is a review decision: whether `--check` should read `pg_constraint`, and how it would normalise `pg_get_constraintdef` output, is one decision about one gate, not a footnote to this feature.

## Follow-ups closed on this branch

**2. The `null` composite component is storable now.** It was not: the sentinel began with `U+0000`, Postgres refuses that character in a `text` value, and an edge stating neither polarity nor modality therefore could not be appended at all — measured as `invalid byte sequence for encoding "UTF8": 0x00` (SQLSTATE `22021`) from the stream-version probe `append` runs before its insert. The encoding is the JSON component array above: no reserved character, control characters escaped rather than refused, `null` as a literal. The case is now permanent corpus: `admiration-created` states an edge with `polarity: null` and `modality: null`, its key is `["ada lovelace","charles babbage","admired",null,null]`, it carries no raw control character, and the suite appends it, reads it back unchanged and folds it through the corpus projector. Collisions are pinned rather than argued: an empty component is refused where a `null` one is encoded, the string `"null"` derives a different key from `null`, and a component carrying the old separator (or a JSON boundary) cannot impersonate one.

**3. `graph_kind` is part of stream uniqueness now.** It was not, so one identity could not be a kg node at version 1 and a wiki node at version 1 in one Stack. Measured before the fix: the application-side chain check refused the second append first (`stream "["ada lovelace"]" is at version 1 where the next event must be version 2`), and with that check bypassed the database refused it too — `duplicate key value violates unique constraint "graph_events_stream_version_key"`, `DETAIL: Key (stack_id, stream_kind, stream_key, stream_version)=(..., node, ada lovelace, 1) already exists`. The key is `(stack_id, graph_kind, stream_kind, stream_key, stream_version)`, its constraint is named `graph_events_graph_stream_version_key` and `append` keys its `23505` translation on that name, and the corpus states one identity at one version in both graphs while each graph folds its own chain. **One consequence stood here and is now closed:** this record said `create table if not exists` cannot alter an existing table, so the path for a database carrying the narrower key was a fresh volume. It is not any more — the migration converges the constraint, measured above in "An existing database converges onto the declaration".
