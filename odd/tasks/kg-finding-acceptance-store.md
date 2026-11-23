# kg-finding-acceptance-store — a durable, stack-scoped acceptance store for kg lint findings

LARGE tracked feature. Turns `accept_finding` from an honest stub — 5 of the 6 rules refuse with
`unsupported_finding_rule:<rule>` and nothing is written — into a store whose decision survives
recompilation, so an accepted finding is not reported again. Branch `feat/kg-finding-acceptance-store`.
Do not push, do not merge.

## Specs

**S1 — The store is keyed by finding id and is Stack-scoped.** "`deriveFindingId` hashes an explicit field
array; ids are stable against relabelling. **Stack-scope the acceptance even though the id may exclude
`stackId`** — two Stacks sharing a finding must not silence each other."

> Measured (evidence, not requirement): `deriveFindingId` today hashes
> `JSON.stringify([stackId, ...contentFields(finding), occurrence])`
> (`packages/llmwiki-kg/ts/src/core/lint/finding-id.ts:59-74`), so `stackId` is currently inside the id.
> The acceptance is stack-scoped **independently of that**: the uniqueness of an acceptance is
> `(stack_id, finding_id)`, never `finding_id` alone. Do not depend on the id containing the stack.

**S2 — Define the advisory lock; do not assume one.** "A `pg_advisory_lock` taken on a different database
than the work is **no lock at all**, and worse than none because it fails by racing rather than loudly.
**Route the lock through the same DSN resolver as the work** (`configuredDatabaseUrl`/`resolveDatabaseUrl`
in `@repo/foundation`, re-exported source-less at `packages/wiki/src/dimensions/activation.ts:122`).
Pin it structurally."

> Design decision (owned here, so the worker does not re-invent it): the lock is
> `pg_advisory_xact_lock(hashtext('kg-finding-accept:' || stackId))` issued **inside the same transaction, on
> the same `Database` handle** that inserts the acceptance row. A transaction-scoped lock cannot be held on a
> different database than its own insert, so S2's failure mode becomes structurally unreachable rather than
> merely intended. This also matches the repository's existing lock convention
> (`routes/classification-log/prune.ts:244`, `routes/reclassify/persist.ts:200`).
> `resolveDatabaseUrl` lives in `packages/llmwiki-kg/ts/src/database-url.ts:133-142`, not in
> `@repo/foundation`'s own sources; the worker must record, with quoted lines, which resolver
> `ts/src/db.ts` uses to build the pool and state that the store's lock rides that same handle. If the pool
> is built from a different resolver than the store's lock path, that is a design defect to report, not to fix
> silently.

**S3 — The contract, from the existing stub, must not change.** "`accepted` = `acceptedCount + 1` with
`findingCount` unchanged; `repaired` = both unchanged **and** the finding absent on the next run. Preserve
the `RULE_ANCHORS` totality against the six rule constants: adding a store must make every rule
accept-capable, and any rule that still cannot be anchored keeps refusing **by name**, not by silence."

> Settled by this spec, so it is not re-decided per task: `acceptedCount` is the number of acceptance rows
> stored for the stack *after* the insert (so `acceptedCount + 1` holds literally), and `findingCount` is the
> length of the lint report produced for that same call — unfiltered, so accepting a finding never changes it.
> The five rules that refuse today become accept-capable; only an unknown or non-constant rule keeps
> `unsupported_finding_rule:<rule>`. A rule must never be silenced by omission.

**S4 — `verified` is not an acceptance store.** "Flipping it true changes `?verified_only=true` export
membership **and** permanently pushes the row into `refused_verified`. Do not touch it. This is already the
recorded decision; re-deriving it is not required, but violating it is."

**S5 — The linter stays incapable of writing.** "The store is written by the acceptance call, never by the
lint pass. A report-only pass that can write is not report-only."

**S6 — Report the finding as accepted on subsequent runs, and prove it by a second run.** "The pin must show:
run 1 reports the finding, accept it, run 2 does not report it, and a *different* finding of the same rule
still reports. **An acceptance that silences the whole rule is a bug, not a feature.**"

> Derived consequence (required for S6 to be coherent, not a new requirement): the report surface is
> `lint_kg` (`packages/llmwiki-kg/ts/src/mcp/lint-kg.ts`) — the only surface that reports findings. Its
> `decision`/`verdict` must be computed from the **filtered** findings, otherwise run 2 answers
> `decision: review` with an empty list, which is not "does not report it".
> Filtering lives at that MCP surface, **not** inside `lintKgStack`: keep the internal lint result pure so
> `accept_finding` can still validate a findingId against the current report and so a second acceptance is
> not forced into a false "not found" refusal.

**S7 — Migration is `item 1`.** "New table plus indexes. Follow `packages/llmwiki-kg/db/schema.sql`'s own
convention — this repository appends `alter table … if not exists` at EOF precisely so documented line
numbers do not move, and `kg-mcp-citations.test.ts` (29 claim rows + sha256 recompute) plus
`served-prose-citations.test.ts` go red when a documented line shifts. If any citation moves, update the pin
in the same commit and name the rows."

> Measured (evidence, not requirement): `packages/llmwiki-kg/db/schema.sql` is appended at EOF with
> `create table if not exists` + `create index if not exists` (`kg_evidence` at `:493-517`); nothing pins
> `schema.sql` line numbers, so appending is free. The 29 claim rows in
> `packages/llmwiki-kg/ts/src/mcp/kg-mcp-citations.test.ts` pin **code** files under
> `packages/llmwiki-kg/ts/src` (`mcp/tools.ts`, `mcp/dispatch.ts`, `core/lint/lint-stack.ts`,
> `mcp/handlers.ts`), and `packages/llmwiki-kg/ts/src/core/health/served-prose-citations.test.ts` pins prose
> anchors by line number. Any edit above a pinned range moves it: update the pin and `docs/kg-mcp.md` in the
> same commit as the source edit, and name the moved rows in the task result.

**S8 — Environment and gate.** "Node 24 only, `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`. No
`--no-verify`, no `HUSKY=0`. **One gate run at a time — no other full-suite run active on this host**;
parallel runs share container labels and one reaps the other's container. Gate of record on the handed-off
head: `turbo run test --filter=//`, `$?` captured numerically from an unpiped invocation,
`TESTCONTAINERS_REUSE_ENABLE` unset. Base `bd3c4dff` = **1061 files / 7769 tests**. Account for every delta
per test file with its count; state which half is git-verified and which is arithmetic."

## Tasks

- [x] T1 — Write this feature document. S: all. Route: gentle-ai-worker. Commit: f3d1cee0.
- [x] T2 — Migration: append `kg_finding_acceptances` (PK `(stack_id, finding_id)`, `stack_id` referencing
  `stacks(id) on delete cascade`, rule + timestamps) and its indexes at EOF of `schema.sql`; RED first: a
  test proving the table is absent before, present after. S: S1, S7. Route: gentle-ai-worker. Commit:
  20f734ea.
- [x] T3 — Store module: `recordAcceptance` / `loadAcceptedFindingIds` / `countAcceptances`, stack-scoped,
  `on conflict do nothing` idempotency, lock inside the inserting transaction. RED first, DB-backed.
  S: S1, S2, S3. Route: gentle-ai-worker. Commit: a8451a63.
- [x] T4 — `accept_finding` becomes the writer: all six rules accept-capable, `RULE_ANCHORS` totality
  preserved, unknown rule still refuses by name, `acceptedCount`/`findingCount` semantics as settled in S3,
  `verified` untouched; flip the five rule-refusal tests, keep alien/missing/ambiguous refusals green; update
  the tool description and any moved citation pin **in the same commit**. S: S3, S4, S7. Route:
  gentle-ai-worker. Commit: cdd2737d.
- [x] T5 — `lint_kg` goes quiet on accepted ids: filter findings and recompute `decision`/`verdict` from the
  filtered set, filter read-only, `lintKgStack` untouched. RED first; includes the S6 second-run pin (run 1
  reports, accept, run 2 silent, a different finding of the same rule still reports) and the S5 read-only pin
  (a lint pass writes no row and takes no lock). S: S5, S6. Route: gentle-ai-worker. Commit: 9f1c66ce.
- [x] T6 — S2 structural lock pin as its own test: observe the acceptance lock through `pg_locks` filtered to
  `current_database()` (the mechanism `test/lock-advisory-database-parity.test.ts` already uses), assert a
  second pool on a different database sees zero such locks, and assert the accepted row lands in the database
  holding the lock. S: S2. Route: gentle-ai-worker. Commit: 320e3e43.
- [x] T7 — Docs: `docs/kg-mcp.md` and any help text describing `accept_finding` ("never accepts anything")
  updated to the store's real contract; pins re-verified. S: S3, S7. Route: gentle-ai-worker. Commit:
  eeefb676.
- [x] T8 — Registry totality: `RULE_ANCHORS` classifies all EIGHT exported rule constants
  (`kg.relationship-cycle` and `kg.relationship-unattributed-result` added), so a served cycle finding
  is acceptable; the totality guarded by a case that derives the exported `KG_*_RULE` set from the
  package's own sources, plus a behavioural pin of the cycle rule; `docs/kg-mcp.md` corrected and its
  five moved citation rows re-pinned. S: S3. Route: gentle-ai-worker. Commit: 6218274d.
- [x] T9 — Bookkeeping raised by independent verification, no behaviour change: the six T3–T8 commit
  shas recorded in `## Tasks`, the `schema.sql` line ranges in the tenancy follow-up corrected to
  `:698-704` (table) and `:709-710` (index), `lint-kg.ts`'s two comments corrected from five to six
  refolded axis records with the file's line count held at 207, the `lint-report-only.test.ts`
  `describe` title renamed to what its case proves, and that follow-up bullet removed. S: S8. Route:
  gentle-ai-worker. Commit: e97ae296.
- [x] T11 — Tenancy, the gate red: `kg_finding_acceptances` gains `enable row level security`,
  `force row level security` and the uniform `tenant_isolation` policy, appended at EOF of
  `db/schema.sql` (the one file a per-run database actually replays), and the store binds the tenant
  through `bindTenant` before its insert and inside each reader's own transaction, so a policy-bound
  role can still write and read. The four gate reds in `kg-rls-tenant-catalog.test.ts` and
  `kg-rls-write-refusal.test.ts` go green, plus one app-role case proving the store's own write path
  survives the forced policy. S: S7, S1. Route: gentle-ai-worker. Commit: this commit.
- [x] T12 — The static gate's red block, `fallow:kg`, and nothing else: three introduced findings that
  were all symptoms of the same untidiness. The module-private `AcceptancePayload` stops being an
  unused EXPORT (no test imports it; `payloadResult` is its only reader, and the interface's own line
  number is a citation `kg-mcp-citations.test.ts` pins). The two `<arrow>` callbacks the analyzer
  measured at CRAP 31.6 are split — `advertisedTool` resolves the advertised tool once so the
  advertisement case states its six claims without a `?.` per claim, and `expectOneFindingEach`
  asserts the two-Stacks pair and answers both ids — so neither body navigates optional fields. The
  cycle fixture (three service rows and the three edges of `a→b→c→a`, rotations included) moves into
  `testing/kg-axis-suite.ts` as `SERVICE_ROWS` and `serviceCycle`, so `core/lint/cycle-axis.test.ts`
  and `mcp/accept-finding-cycle-rule.test.ts` store the same graph from ONE declaration instead of a
  test importing a test, beside the `reportAccepting` helper that ends the duplicated
  `accepted`/`withoutAcceptedFindings` block in `mcp/lint-kg.test.ts`. No assertion is added, removed
  or reworded: `expect` calls per file are 46/18/48/46 before and after. S: S8. Route:
  gentle-ai-worker. Commit: this commit.

## Log

### L1
Project assignment for branch feat/kg-finding-acceptance-store:

LARGE tracked feature. Create `odd/tasks/kg-finding-acceptance-store.md` (header, numbered `## Specs`,
`## Tasks`, `## Log` with the human's request verbatim as `L1`). Commit in reviewable work units. Do not
push, do not merge.

## The gap, as measured
`accept_finding` exists and **refuses 5 of 6 rules** with `unsupported_finding_rule:<rule>` because those
rules have no unique row anchor. `packages/llmwiki-kg/ts/src/mcp/accept-finding.ts` holds `RULE_ANCHORS`,
total against the six `_RULE` constants. Today a well-formed request gets a JSON refusal, `acceptedCount: 0`,
writes nothing. **It is an honest stub, not a store.** Because of that, `A9`'s shapes rule and `A10`'s
`kg.relationship-cycle` cannot be accepted — which makes the rotation-invariant cycle id correct and unusable.

## What to build
A durable acceptance store, so a human decision survives recompilation and the finding is not reported again.

**S1 — The store is keyed by finding id and is Stack-scoped.** `deriveFindingId` hashes an explicit field
array; ids are stable against relabelling. **Stack-scope the acceptance even though the id may exclude
`stackId`** — two Stacks sharing a finding must not silence each other.

**S2 — Define the advisory lock; do not assume one.** A `pg_advisory_lock` taken on a different database
than the work is **no lock at all**, and worse than none because it fails by racing rather than loudly.
**Route the lock through the same DSN resolver as the work** (`configuredDatabaseUrl`/`resolveDatabaseUrl`
in `@repo/foundation`, re-exported source-less at `packages/wiki/src/dimensions/activation.ts:122`).
Pin it structurally.

**S3 — The contract, from the existing stub, must not change.** `accepted` = `acceptedCount + 1` with
`findingCount` unchanged; `repaired` = both unchanged **and** the finding absent on the next run. Preserve
the `RULE_ANCHORS` totality against the six rule constants: adding a store must make every rule
accept-capable, and any rule that still cannot be anchored keeps refusing **by name**, not by silence.

**S4 — `verified` is not an acceptance store.** Flipping it true changes `?verified_only=true` export
membership **and** permanently pushes the row into `refused_verified`. Do not touch it. This is already the
recorded decision; re-deriving it is not required, but violating it is.

**S5 — The linter stays incapable of writing.** The store is written by the acceptance call, never by the
lint pass. A report-only pass that can write is not report-only.

**S6 — Report the finding as accepted on subsequent runs, and prove it by a second run.** The pin must show:
run 1 reports the finding, accept it, run 2 does not report it, and a *different* finding of the same rule
still reports. **An acceptance that silences the whole rule is a bug, not a feature.**

**S7 — Migration is `item 1`.** New table plus indexes. Follow `packages/llmwiki-kg/db/schema.sql`'s own
convention — this repository appends `alter table … if not exists` at EOF precisely so documented line
numbers do not move, and `kg-mcp-citations.test.ts` (29 claim rows + sha256 recompute) plus
`served-prose-citations.test.ts` go red when a documented line shifts. If any citation moves, update the pin
in the same commit and name the rows.

**S8 — Environment and gate.** Node 24 only, `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`. No
`--no-verify`, no `HUSKY=0`. **One gate run at a time — no other full-suite run active on this host**;
parallel runs share container labels and one reaps the other's container. Gate of record on the handed-off
head: `turbo run test --filter=//`, `$?` captured numerically from an unpiped invocation,
`TESTCONTAINERS_REUSE_ENABLE` unset. Base `bd3c4dff` = **1061 files / 7769 tests**. Account for every delta
per test file with its count; state which half is git-verified and which is arithmetic.

Report a verdict per `S#`, the acceptance second-run pin, `Risk: item N` with reason.

---

Manager supervises project scope and assignment boundaries; you own technical decisions and orchestration of
execution. Herdsman automatically hands every completed direct-work response to the Manager role while this
assignment remains active. If no Manager is available, the handoff remains pending until a Manager can
receive it. After successfully delegating or continuing managed Agent work, the herd run owns that handoff
until it settles; summarize outcome, validation, and important unresolved points in your response.

## Follow-ups

Named, unowned, and deliberately not done in T7.

- **`kg_finding_acceptances` carries no tenancy policy.** CLOSED by T11. Every other tenant table
  enables and forces row-level security with a `tenant_isolation` policy
  (`packages/llmwiki-kg/db/migration_rls_tenancy.sql:74-90`, and the two kg tables at
  `packages/llmwiki-kg/db/migration_open_kg_classification.sql:564-567`); the acceptance table now
  carries the same three statements at EOF of `packages/llmwiki-kg/db/schema.sql` — table at
  `:698-704`, index at `:709-710`, `enable`/`force` at `:727-728`, policy at `:730-732` — because
  `scripts/apply-schemas.sh`'s `SCHEMA_FILES` is the list `testing/per-run-database.ts` parses and
  replays, and `migration_open_kg_classification.sql` is not on it. The gate proves it rather than
  the file claiming it: the catalog query over every `stack_id`-keyed relation and the app-role write
  probe both include `public.kg_finding_acceptances` and refuse a cross-tenant and an unbound INSERT
  with 42501. The store binds `app.stack_id` with `bindTenant`
  (`core/lint/finding-acceptances.ts:182,:224,:263`) before its insert and inside each reader's own
  transaction, which is what keeps the write path working under a FORCED policy.
- **`subject_ambiguous` still refuses for `kg.orphan-entity`.** The ambiguity pre-check
  (`packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:551`) survives from the unit that could not
  write at all, and acceptance no longer needs it: the store is keyed by finding id, not by a row,
  so an orphan finding whose subject names zero or two entity rows could be recorded. Removing it
  would change the refusal surface S3 fixed, so it was preserved — worth revisiting, not silently
  dropped.
- **The store's `MalformedFindingIdError` is unreachable through the handler.** `decisionFor`
  pre-checks the id with `isFindingId` (`packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:543`)
  before the store is called, so neither the store's own error nor the `instanceof` translation
  beside it (`:510`) is exercised by any `accept_finding` case. Defence in depth, not a
  case-exercised branch.
- **`scripts/apply-schemas.sh`'s `REQUIRED_TENANT_TABLES` does not list `kg_finding_acceptances`.**
  The operator check (`apply-schemas.sh --check`) iterates that list and verifies each tenant table
  carries its policy; `public.kg_finding_acceptances` is absent from it, so the check does not cover
  the table T11 gave a policy to. The tenant coverage is proved by the two gate suites
  (`kg-rls-tenant-catalog.test.ts`, `kg-rls-write-refusal.test.ts`) rather than by the operator check,
  and the script was outside T12's edit surfaces.
- **`refoldedAxes` re-reads five population denominators when acceptances actually drop a
  finding** (`packages/llmwiki-kg/ts/src/mcp/lint-kg.ts:148-160`): each `measure…` call reads its
  own population again. If that cost matters, the `core/lint` measurement functions need a
  population overload so the denominators can be read once and passed in.
