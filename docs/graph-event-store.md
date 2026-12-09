# The shared graph event store

`public.graph_events` is one append-only log for **both** graphs this repository compiles — KG: `public.ontology_entities` / `public.ontology_relationships`; wiki: `wiki.pages` / `wiki.curated_links` — discriminated by `graph_kind in ('wiki', 'kg')`. One vocabulary, one stream-identity derivation, one set of version and provenance columns, and no per-dimension event table anywhere: a dimension that writes events writes this one.

Nothing here is a proposal. It records what is in the tree at this branch, and the parts that are deliberately not built yet.

## It is additive, and it is not the source of truth yet

The migration is `packages/llmwiki-kg/db/migration_graph_events.sql`, registered in `SCHEMA_FILES` and `REQUIRED_TENANT_TABLES`. It creates two tables and nothing else: no existing table is dropped, altered, backfilled or migrated, and re-running it is a no-op except for one intended consequence stated below.

**`graph_events` is not the source of truth for either graph.** `public.ontology_entities`, `public.ontology_relationships`, `wiki.pages` and `wiki.curated_links` are still what reads answer from. The log is written beside those tables, and a dimension starts *reading* history through it as a separate change, per dimension, once it says so. So today the log is a record with a producer and no consumer of record: a fact can be in the log and not in a projection only if a caller wrote it there and did not write the projection, which is exactly the thing spec S8's single transaction prevents.

That is why the feature is additive: it can be reverted by not reading the log, without a data migration back.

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
- **which dimension's projection is right.** The store publishes no projector for a real dimension yet: `packages/foundation` ships the contract, one graph-agnostic harness, and the corpus. Wiki and KG projectors, and their checkpointed wiring, are per-dimension work.
- **anything from a superseded payload without an upcaster.** `SCHEMA_VERSION` is 1, so nothing has changed shape yet; the first payload change obliges an upcaster for every event type it touches, and a replay without one raises `UpcastError` rather than guessing.
- **"what did the primary graph look like according to the log" as an independent cross-check.** Because the primary projection is written in the appending transaction, a replay of it would only re-derive what that transaction already wrote; comparing the two is not an independent test of either.

## Named follow-ups

The numbers are the original record's, so a reader holding an older copy can match them; 2 and 3
are closed below rather than deleted.

1. **README index row.** `docs/README.md` carries the engineering-records table this file belongs in. That file has uncommitted edits that are not this feature's, so the row was recorded in `odd/tasks/graph-event-store.md` instead of being added here. Exact row text:
   `| \`graph-event-store.md\` | What the shared, dimension-agnostic graph event log is today: the two time axes, stream identity, the append-only barriers, what a replay can answer, and what is not built yet. |`
2. **`@repo/foundation` declares `postgres` as a devDependency** for `test/graph-events/event-store-harness.ts`, which builds the handle the way production does. The declaration and its `pnpm-lock.yaml` entry have to land together: with the manifest alone, `corepack pnpm install --frozen-lockfile` refuses with `ERR_PNPM_OUTDATED_LOCKFILE`, which is the command `AGENTS.md` documents as *the* install.
3. **No per-dimension projector is wired.** Until one is, the checkpointed path is exercised only by the corpus suite — which is real evidence about the harness and no evidence about a dimension.

## Follow-ups closed on this branch

**2. The `null` composite component is storable now.** It was not: the sentinel began with `U+0000`, Postgres refuses that character in a `text` value, and an edge stating neither polarity nor modality therefore could not be appended at all — measured as `invalid byte sequence for encoding "UTF8": 0x00` (SQLSTATE `22021`) from the stream-version probe `append` runs before its insert. The encoding is the JSON component array above: no reserved character, control characters escaped rather than refused, `null` as a literal. The case is now permanent corpus: `admiration-created` states an edge with `polarity: null` and `modality: null`, its key is `["ada lovelace","charles babbage","admired",null,null]`, it carries no raw control character, and the suite appends it, reads it back unchanged and folds it through the corpus projector. Collisions are pinned rather than argued: an empty component is refused where a `null` one is encoded, the string `"null"` derives a different key from `null`, and a component carrying the old separator (or a JSON boundary) cannot impersonate one.

**3. `graph_kind` is part of stream uniqueness now.** It was not, so one identity could not be a kg node at version 1 and a wiki node at version 1 in one Stack. Measured before the fix: the application-side chain check refused the second append first (`stream "["ada lovelace"]" is at version 1 where the next event must be version 2`), and with that check bypassed the database refused it too — `duplicate key value violates unique constraint "graph_events_stream_version_key"`, `DETAIL: Key (stack_id, stream_kind, stream_key, stream_version)=(..., node, ada lovelace, 1) already exists`. The key is `(stack_id, graph_kind, stream_kind, stream_key, stream_version)`, its constraint is named `graph_events_graph_stream_version_key` and `append` keys its `23505` translation on that name, and the corpus states one identity at one version in both graphs while each graph folds its own chain. **One consequence is stated rather than papered over:** `create table if not exists` cannot alter a table that already exists, so a database created by an earlier revision of the migration keeps the narrower constraint. No data migration is written — this feature's data does not matter, and a shim would have to invent what an existing key meant under the older definition — so the path is a fresh volume.
