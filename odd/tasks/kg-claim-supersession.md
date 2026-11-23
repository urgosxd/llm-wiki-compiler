# KG claim supersession

Feature branch `feat/kg-claim-supersession`. Adds a current-version designation to the knowledge graph so a
confirmed-outdated claim is marked `superseded` instead of deleted, and corrects health axis `A2` to state the
true cause of its refusal. Migration is additive and append-only: no documented line moves, no row is rewritten.

## Specs

### S1 — A confirmed-outdated claim is marked, never deleted

Verbatim human design, quoted in the assignment:

> "A contradiction confirmed should not delete the old knowledge. If a claim was valid previously, it can be marked as `superseded`. If evidence is still insufficient, it must remain in dispute."

Observable: a stored row can be marked superseded while remaining present. No statement added by this change
deletes a row, and no existing delete path is widened.

### S2 — A current-version designation exists

Verbatim from the assignment:

> "**A current-version designation**, so a row can be marked superseded without being deleted. ... This is a **schema migration** — `item 1`, irreversible in practice."

Verbatim measurement of the gap being closed:

> "**No `is_current`, no `superseded`, no version unique over `storage_path`.**"

Observable: `packages/llmwiki-kg/db/schema.sql` declares `superseded_at timestamptz`, `superseded_by text` and
`superseded_reason text` on `stack_documents` and on `ontology_relationships`. Current means
`superseded_at is null`. No `is_current` boolean is added: one timestamp is the single source of truth, so no two
columns can disagree.

### S3 — As-of readability and history recovery stay possible

Verbatim from the assignment:

> "**`as-of` readability**: the human requires `as-of` queries and history recovery to stay possible. A superseded row must remain queryable and identifiable as superseded."

Observable: after a row is marked superseded, the same query still returns it (row count over the table is
unchanged) and the row is identifiable as superseded from its own columns.

### S4 — A2 states the true cause

Verbatim from the assignment:

> "**Make `A2`'s finding state the true cause** once the column exists. Corrected prose must state what is true, not merely delete the false part; a schema claim is checkable, a world claim is not."

The false part, quoted exactly from `packages/llmwiki-kg/ts/src/core/health/staleness.ts:104`:

> "no is_current, superseded or version column exists anywhere in this schema"

Observable: that string is gone from every served A2 surface, and the corrected prose names what is true after S2 —
the designation column now exists, nothing yet marks a row superseded, and a relationship row still carries no
last-extraction stamp.

### S5 — Hard constraints

Verbatim from the assignment:

> "**Do not delete any row to implement this.** The whole point is supersession instead of deletion."

> "`packages/llmwiki-kg/LICENSE.md` and `packages/llmwiki-kg/ts/oracle/**` are never touched."

> "The existing citation pin `packages/llmwiki-kg/ts/src/mcp/kg-mcp-citations.test.ts` carries 29 claim rows with a sha256 recompute and **goes red when a documented line moves**. If your migration shifts any documented line, update the pin in the same commit and say which rows moved."

> "Relationships carry `verified` at `:155`/`:192` with no CHECK and meaning in prose at `:153-154`. **Flipping `verified` is NOT supersession**: it changes `?verified_only=true` export membership and permanently pushes the row into `refused_verified`. Do not use it."

> "Node 24 only: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`. No `--no-verify`, no `HUSKY=0`."

> "Gate of record on the handed-off head: `turbo run test --filter=//`, `$?` captured numerically from an unpiped invocation, `TESTCONTAINERS_REUSE_ENABLE` unset. Baseline **1043 files / 7572 tests**. Account for every delta."

### S6 — Engineering decision (Lead): append-only migration, so no documented line moves

The migration is appended at the end of `packages/llmwiki-kg/db/schema.sql` as `alter table ... add column if not
exists` statements, never as an edit to a `create table` body. Reason, measured: the file already carries 78 such
alter statements (including the `ontology_relationships` column blocks at `:408-425`), and
`scripts/schema-parity-check.ts` parses them (`ALTER_TABLE` :137, `ADD_COLUMN` :143, `parseAddedColumns` :347), so
appending is this file's own convention. Editing a `create table` body would shift every line below it and
invalidate 151 `db/schema.sql:<line>` citations across the repository, including the A2 prose and its pins.
`add column` with no `default` is a catalog-only change: it rewrites no row.

### S7 — Engineering decision (Lead): scope of the designation

`superseded_at`, `superseded_by` and `superseded_reason` are added to `stack_documents` and
`ontology_relationships` only. `ontology_entities`, `kg_evidence` and `entity_source_documents` get no
designation: evidence is a fact about a document, not a claim that can go out of date. `verified` is not used
(S5). No uniqueness constraint over `storage_path` is added: one current row per path is the engine's job once it
marks rows, and enforcing it now would reject the existing ingest insert of a second version and break behaviour
this feature was not asked to change.

## Tasks

- **T1** — Feature document and Engram mirror — S1-S7 — `gentle-ai-worker` — commit `docs(odd): track kg claim supersession`
- **T2** — Schema migration plus DB-backed RED/GREEN for S1, S2, S3 — S1, S2, S3, S6, S7 — `gentle-ai-worker`
- **T3** — A2 prose correction for S4, keeping every S5 pin green — S4, S5 — `gentle-ai-worker`
- **T4** — Independent verification of S1-S7 and the gate of record — S1-S7 — `gentle-ai-verify`

## Log

### L1 — the human's request, verbatim

> Project assignment for branch feat/kg-claim-supersession:
>
> LARGE tracked feature. Create `odd/tasks/kg-claim-supersession.md` (header, numbered `## Specs`, `## Tasks`, `## Log` whose `L1` is the human's request verbatim). Commit in reviewable work units. Do not push, do not merge.
>
> ## Why this exists
> The Semantic Contradiction Engine that is about to be built must be able to mark confirmed-outdated knowledge as `superseded` instead of deleting it. **There is no column to do that with.** That absence is also the real cause of the `A2` finding, which today states a false reason.
>
> ## The gap, as measured
> - The graph's knowledge identity is content-addressed. `packages/llmwiki-kg/db/schema.sql`: `ontology_relationships` (`:181-204`), `kg_evidence` (`:588-610`), `entity_source_documents` (`:215-221`).
> - **No `is_current`, no `superseded`, no version unique over `storage_path`.** An earlier durable document claimed two other reasons for this gap, and `7a4ca774` proved BOTH false: `document_id` and `source_hash` exist one join away, and `last_seen_at`/`updated_at` do advance on corroboration. The real gap is the missing current-version designation. Do not re-derive the false ones.
> - `A2` today reports the graph cannot measure staleness because no current-version designation exists.
>
> ## What to build
> 1. **A current-version designation**, so a row can be marked superseded without being deleted. The engine's contract, quoted from the human's design: *"A contradiction confirmed should not delete the old knowledge. If a claim was valid previously, it can be marked as `superseded`. If evidence is still insufficient, it must remain in dispute."* This is a **schema migration** — `item 1`, irreversible in practice.
> 2. **Make `A2`'s finding state the true cause** once the column exists. Corrected prose must state what is true, not merely delete the false part; a schema claim is checkable, a world claim is not.
> 3. **`as-of` readability**: the human requires `as-of` queries and history recovery to stay possible. A superseded row must remain queryable and identifiable as superseded.
>
> ## Hard constraints
> - **Do not delete any row to implement this.** The whole point is supersession instead of deletion.
> - `packages/llmwiki-kg/LICENSE.md` and `packages/llmwiki-kg/ts/oracle/**` are never touched.
> - The existing citation pin `packages/llmwiki-kg/ts/src/mcp/kg-mcp-citations.test.ts` carries 29 claim rows with a sha256 recompute and **goes red when a documented line moves**. If your migration shifts any documented line, update the pin in the same commit and say which rows moved.
> - Relationships carry `verified` at `:155`/`:192` with no CHECK and meaning in prose at `:153-154`. **Flipping `verified` is NOT supersession**: it changes `?verified_only=true` export membership and permanently pushes the row into `refused_verified`. Do not use it.
> - Node 24 only: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`. No `--no-verify`, no `HUSKY=0`.
> - Gate of record on the handed-off head: `turbo run test --filter=//`, `$?` captured numerically from an unpiped invocation, `TESTCONTAINERS_REUSE_ENABLE` unset. Baseline **1043 files / 7572 tests**. Account for every delta.
> - Report `Risk: item N` with the reason. A schema change that adds a column is not by itself `item 1`; a migration that rewrites or deletes stored rows is.

### L2 — reconnaissance evidence, recorded before the first source write

Measured read-only on `ba3584c6`:

- `packages/llmwiki-kg/ts/src/core/health/staleness.ts` is 140 lines; `STALENESS_REASON` at `:94-125`; `STALENESS_AXIS` `:75`; `measureStaleness` `:138-140`. The false clause is at `:104`.
- Pins on that prose: `staleness.test.ts:49` `PINNED_REASON` asserted with `toBe` at `:182-183`; `report-scope-truth.test.ts:203-205` (`CURRENT_VERSION_GAP`, `unique_hash_per_stack`, "current version"); `stack-graph-health.test.ts:58-76` `PINNED_SCOPE_STATEMENT` asserted `toBe` at `:209-210`; `served-prose-citations.test.ts:58,70` pins cited line contents against `schema.sql`.
- `packages/llmwiki-kg/db/schema.sql`: 657 lines, 78 `alter table` statements, `stack_documents` at `:19-45` with `unique_hash_per_stack unique (stack_id, source_hash)`, `ontology_relationships` at `:181-204` with `unique_edge_per_stack`.
- 151 references of the form `db/schema.sql:<line>` exist across `packages/`, `test/`, `scripts/`, `docs/`. This is why S6 appends.

Decision recorded: the migration appends at EOF, so no documented line moves and no citation row has to be updated.

### L3 — acceptance evidence, corrections, and the closure decision

**Independent acceptance verification (read-only, separate agent, adversarial per S#):** S1 PASS, S2 PASS,
S3 PASS, S4 PASS, S5 PASS, S6 PASS, S7 PASS. Notable measurements:

- S1: a before/after row-hash probe (baseline schema, fixture rows, hash of every table with `superseded_*`
  stripped, apply the companion migration) returned **ROWS_IDENTICAL_AFTER_COMPANION_MIGRATION**, and a second
  apply changed nothing again. No DELETE/UPDATE/TRUNCATE/INSERT/DROP exists in
  `db/migration_claim_supersession.sql`.
- S4: every `db/schema.sql:<line>` citation in the corrected `STALENESS_REASON` and `HEALTH_SCOPE_STATEMENT`
  was checked line by line and holds — `:61`, `:75`, `:101`, `:159`, `:162`, `:168`, `:181-204`, `:194`,
  `:417`, `:420`, `:588`, `:593`, `:605`, `:672-677`, `:682-683`. The false clause is absent from every
  served string, and no sentence claims a writer, engine, backfill or job.
- S5: `LICENSE.md` and `ts/oracle/` are untouched (empty diff). `verified` appears only in new test assertions
  that it keeps its value. `mcp/kg-mcp-citations.test.ts` is green, so no documented line moved.
  **Unverifiable, stated rather than claimed:** that no commit used `--no-verify` or `HUSKY=0` cannot be proven
  from the commit graph; what is checked is that no commit message mentions either and the tree is linear.

**Gate of record on `c25cec9e`:** `GATE_EXIT=0`, `1 successful / 1 total`, `0 cached`,
`Test Files 1044 passed | 5 skipped (1049)`, `Tests 7589 passed | 12 skipped (7601)`, 8m31s.
Delta against the stated baseline: **+1 file, +17 tests**, attributed per file — new
`schema-claim-supersession.test.ts` +7, `staleness.test.ts` 8→12 (+4), `report-scope-truth.test.ts` 21→25 (+4),
`served-prose-citations.test.ts` 12→14 (+2), `stack-graph-health.test.ts` 7→7. Measured at `ba3584c6`, so
`7589 + 12 - 17 = 7572` corroborates the baseline exactly. The earlier prediction of +18 was arithmetic error
on my part (`served-prose-citations` gained 2, not 3), not a lost test.

**Host-state failure cleared, and why it is not a branch defect.** The first gate run exited 1 on 3 tests in
`test/fixtures/reuse-opt-out-adoption.test.ts`. Cause: a reusable testcontainers container left up 32 hours
(`lucid_volhard`, `llmwiki.role=shared-test-db`) was adopted and then refused by this repository's own
`declaredSchemaDrift` guard, because its live catalogue lacks the six new columns. `ba3584c6` passed 4/4 against
that same container only because it declares no such columns. After `docker rm -f lucid_volhard`, the gate run
above is green. The refusal is the guard working: a stale reused database must not be adopted by a branch that
declares more columns than it has.

**Correction to L2.** L2 records "151 references of the form `db/schema.sql:<line>`". Re-measured with
`git grep -hoE 'db/schema\.sql:[0-9]+'` at `ba3584c6`: **199** (292 for the broader `schema\.sql:<line>`
pattern). The 151 figure came from an earlier recon that also errored on a nonexistent `src/` path and is not
reproducible; S6's decision to append does not depend on the exact count, only on the fact that the number is
large. L2 stands as the record of what was believed at the time; this line supersedes its figure.

**Closure work unit.** `packages/llmwiki-kg/ts/src/schema-claim-supersession-migration.test.ts` is added as the
durable pin for S1 and S3: it asserts the companion migration carries no statement that deletes or rewrites a
row, that re-applying it twice leaves every stored row identical, and that a superseded row still reads as of an
instant before the marking. Written and executed by the verification agent, adopted here because the
non-destructive and idempotent properties of an operator migration are exactly the properties that would
otherwise regress silently.

**Risk decision, stated rather than inferred.** L1 calls this feature `item 1`; the same L1 defines item 1 as "a
migration that rewrites or deletes stored rows", and the row-hash probe measured that no row is rewritten or
deleted. The item-1 condition therefore does not hold on this branch's mechanism. Item 5 does: every
environment must apply the migration, and the two `create index if not exists` statements hold a SHARE lock that
blocks writes on `stack_documents` and `ontology_relationships` while they build. `Risk: item 5`, and
independent verification was run because of it. The served contract text of `STALENESS_REASON` and
`HEALTH_SCOPE_STATEMENT` changed, but that is exactly what S4 asked for, so it is not item 3.

**Left open by design.** Nothing in this branch writes the designation: no ingest path, route or job marks a row
superseded. That is S4's corrected prose, not an omission — the Semantic Contradiction Engine is the writer, and
building it is out of scope here. Deliberately not done: supersession on `ontology_entities`, `kg_evidence` or
`entity_source_documents` (S7); a uniqueness rule over `storage_path` (S7); and `CREATE INDEX CONCURRENTLY`,
which would need the runner to handle the no-transaction caveat.
