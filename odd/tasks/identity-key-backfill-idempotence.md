# Identity key backfill idempotence

The fix makes schema re-apply a no-op over a DB holding a force-differing pair.
Recon was read-only; the triage result below is quoted verbatim.

## Specs

**S1 — the authorization, verbatim.** "The owner ordered the fix. Implement it in `llm-wiki-compiler` on this linked worktree branch, base `main` = `917d5ff7688c8f1cee8cd7ddb1d632348ffcb903`. The triage is done and its result is below — build on it, do not re-derive it."

**S2 — the defect, confirmed (verbatim).**

> `packages/llmwiki-kg/db/schema.sql` — the comment at `:434-439` claims a re-apply over a DB that already has `identity_key` is a no-op. It is false twice: it names `unique_identity_per_stack` (which does not exist — the real one is `unique_edge_identity_per_stack`, `schema.sql:577-579`) and that constraint no longer forbids two rows sharing `identity_key`.
> The collision backfill at `schema.sql:453-458` — `update ontology_relationships as r set identity_key = r.identity_key || '#' || r.id::text … partition by stack_id, from_entity_id, to_entity_id, identity_key … where ranked.position > 1` — partitions WITHOUT `polarity`/`modality`, so on a legitimate opposite-polarity pair of the same triple (C1: `RN-06 REQUIRES approver identifier` positive and negative, both `identity_key='requires'`) the second row gets `position = 2` and is UPDATEd. The trigger `kg_identity_key_is_fixed()` (`schema.sql:651-661`, installed at `:663-669`) raises at `:655` → `apply-schemas` exit 3 → `up` exit 1. A second `up` over a volume holding a contradictory pair is impossible.
>
> **The identity model is deliberate and stays:** `identity_key` is predicate-only (`kg_relationship_identity_key()`, `schema.sql:614-623`: `lower(btrim(predicate))`); force is distinguished by `unique_edge_identity_per_stack` (six columns) and by the edge stream key. **A force-differing pair SHARES `identity_key` by design. The row of that pair must NOT be rewritten.**

**S3 — the fix to implement (verbatim).**

1. Move the two `alter table ontology_relationships add column if not exists polarity text;` / `… modality text;` statements (currently `schema.sql:558-559`) ABOVE the backfill block (just above `:440`), so the columns exist when the partition runs on a fresh apply.
2. Add `, polarity, modality` to the partition at `schema.sql:455` — the window then equals `unique_edge_identity_per_stack` (`schema.sql:577-579`). Note `PARTITION BY` groups NULLs together, matching `NULLS NOT DISTINCT`.
3. Correct the false comment at `schema.sql:434-439`.
4. Apply the same partition fix to the loose mirror `packages/llmwiki-kg/db/migration_open_kg_classification.sql:250` (its relationships partition is the same un-force-aware form; `:214` is the entities one). Confirm whether it needs the columns moved too, or that they already exist where it is applied.
5. **Do NOT** relax `kg_identity_key_is_fixed()`, and **do NOT** put polarity/modality into `identity_key` — the triage rejected both with reasons (the guard is what stops a re-apply from changing a live key; the key format change would rewrite every existing row and contradicts `migration_relationship_polarity.sql:52-62`).

**No new migration file is needed** — `schema.sql` is applied on every `up` (`scripts/apply-schemas.sh:78` lists it first). Still, check whether `scripts/apply-schemas.sh` or any file list needs attention and say what you found.

Item 5's prohibitions are binding: "**Do NOT** relax `kg_identity_key_is_fixed()`, and **do NOT** put polarity/modality into `identity_key` — the triage rejected both with reasons (the guard is what stops a re-apply from changing a live key; the key format change would rewrite every existing row and contradicts `migration_relationship_polarity.sql:52-62`)."

**S4 — test first (verbatim).**

Write the pinning test before the fix and show it failing. Suggested: `test/schema/kg-schema-idempotence.test.ts` (or a case in `test/dimensions/db-parity-migration.test.ts` — choose by what the harness makes honest) that:
1. creates a fresh suite DB and applies the real `SCHEMA_FILES` list;
2. inserts one stack and two entities, then two `ontology_relationships` rows with identical `(stack_id, from_entity_id, to_entity_id, type='requires', modality)` and `polarity` `'positive'` vs `'negative'`, letting the BEFORE INSERT trigger fill `identity_key` — assert both are `'requires'`;
3. snapshots both rows' `(id, identity_key)`;
4. applies the schema files a SECOND time and asserts no error and both `identity_key` values byte-identical;
5. asserts the guard still refuses a real `identity_key` change afterwards (the fix must not weaken it);
6. a genuine-collision case (a pre-constraint same-force duplicate) is suffixed exactly once and stays stable on a third apply.

Follow the repository constraints: files under 400 lines, functions under 40 lines, no `any`, tests under 40 lines each. No wall-clock assertions.

**S5 — verification and cost rule (verbatim).**

- **ZERO vendor calls.** Do not run any compile/ingest against a real provider.
- **Live double-apply**: apply the schema twice over a database that ALREADY holds the contradictory pair, and show `apply-schemas.sh` (or the equivalent harness path) exit 0 on the second pass. Use an EPHEMERAL postgres you own (a throwaway container with your own project name, or the suite's per-run database) — **NEVER the volume `testenv-probe_corpus-12_*`, which is evidence; never any `testenv-*` project of another run.** If you would need the testenv venue, STOP and ask — the Orchestrator of the pair owns that environment.
- Run the relevant suites and report the counts and the exit codes. `pnpm run lint` and `typecheck:tests` are red at base — pre-existing, never absorbed; do not touch `test-typecheck-baseline.json` or `eslint-baseline.json`.

**S6 — hard rules (verbatim).**

- **Do NOT touch the primary checkout of `llm-wiki-compiler`** — it must stay `dirty=no, untracked=0` (`917d5ff7`): the four CERTIFIED records of the pair pin its content and one loose byte kills them. Work only in this linked worktree.
- No push, no merge to `main`, no commit to another branch. Do not touch the core `test-wiki-agent` (`5322f43`), `pairs/llmwiki-agentdoc`, or `AgentDocumentor`.
- Conventional commit(s) in reviewable units. `Risk: item 1` (edits a schema backfill that rewrites stored `identity_key`). No `--no-verify`, no `HUSKY=0`, no rebase, no force.
- If a measurement contradicts the triage, STOP and report it rather than improvising a different fix.

## Tasks

| ID | S# | Task | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | S2, S3, S4 | Pin identity_key re-apply idempotence with a failing test; move the polarity/modality add-column above the backfill; add ", polarity, modality" to the PARTITION BY; correct the false comment; mirror the partition fix in migration_open_kg_classification.sql | worker | Status: done; Commit: 39eafca1fe6793e58977e755788f57c42065d9f3; probe commit: d5a0cd41ed7f2c36a10dc51abfed0bd9cef55abd |
| T2 | S5, S6 | Independent verification: live double-apply over an ephemeral postgres, relevant suites, typecheck; evidence only | verify | Verification-only; verdict: met S1-S6; verified head: d5a0cd41ed7f2c36a10dc51abfed0bd9cef55abd |

## Log

**L1 — the assignment, verbatim.**

~~~~
Project assignment for branch fix-identity-key-backfill-idempotence:

The owner ordered the fix. Implement it in `llm-wiki-compiler` on this linked worktree branch, base `main` = `917d5ff7688c8f1cee8cd7ddb1d632348ffcb903`. The triage is done and its result is below — build on it, do not re-derive it.

## The defect, confirmed

`packages/llmwiki-kg/db/schema.sql` — the comment at `:434-439` claims a re-apply over a DB that already has `identity_key` is a no-op. It is false twice: it names `unique_identity_per_stack` (which does not exist — the real one is `unique_edge_identity_per_stack`, `schema.sql:577-579`) and that constraint no longer forbids two rows sharing `identity_key`.
The collision backfill at `schema.sql:453-458` — `update ontology_relationships as r set identity_key = r.identity_key || '#' || r.id::text … partition by stack_id, from_entity_id, to_entity_id, identity_key … where ranked.position > 1` — partitions WITHOUT `polarity`/`modality`, so on a legitimate opposite-polarity pair of the same triple (C1: `RN-06 REQUIRES approver identifier` positive and negative, both `identity_key='requires'`) the second row gets `position = 2` and is UPDATEd. The trigger `kg_identity_key_is_fixed()` (`schema.sql:651-661`, installed at `:663-669`) raises at `:655` → `apply-schemas` exit 3 → `up` exit 1. A second `up` over a volume holding a contradictory pair is impossible.

**The identity model is deliberate and stays:** `identity_key` is predicate-only (`kg_relationship_identity_key()`, `schema.sql:614-623`: `lower(btrim(predicate))`); force is distinguished by `unique_edge_identity_per_stack` (six columns) and by the edge stream key. **A force-differing pair SHARES `identity_key` by design. The row of that pair must NOT be rewritten.**

## The fix (from the triage — implement this, adjust only if a measurement forces it and say so)

1. Move the two `alter table ontology_relationships add column if not exists polarity text;` / `… modality text;` statements (currently `schema.sql:558-559`) ABOVE the backfill block (just above `:440`), so the columns exist when the partition runs on a fresh apply.
2. Add `, polarity, modality` to the partition at `schema.sql:455` — the window then equals `unique_edge_identity_per_stack` (`schema.sql:577-579`). Note `PARTITION BY` groups NULLs together, matching `NULLS NOT DISTINCT`.
3. Correct the false comment at `schema.sql:434-439`.
4. Apply the same partition fix to the loose mirror `packages/llmwiki-kg/db/migration_open_kg_classification.sql:250` (its relationships partition is the same un-force-aware form; `:214` is the entities one). Confirm whether it needs the columns moved too, or that they already exist where it is applied.
5. **Do NOT** relax `kg_identity_key_is_fixed()`, and **do NOT** put polarity/modality into `identity_key` — the triage rejected both with reasons (the guard is what stops a re-apply from changing a live key; the key format change would rewrite every existing row and contradicts `migration_relationship_polarity.sql:52-62`).

**No new migration file is needed** — `schema.sql` is applied on every `up` (`scripts/apply-schemas.sh:78` lists it first). Still, check whether `scripts/apply-schemas.sh` or any file list needs attention and say what you found.

## Test FIRST — observe RED, then GREEN

Write the pinning test before the fix and show it failing. Suggested: `test/schema/kg-schema-idempotence.test.ts` (or a case in `test/dimensions/db-parity-migration.test.ts` — choose by what the harness makes honest) that:
1. creates a fresh suite DB and applies the real `SCHEMA_FILES` list;
2. inserts one stack and two entities, then two `ontology_relationships` rows with identical `(stack_id, from_entity_id, to_entity_id, type='requires', modality)` and `polarity` `'positive'` vs `'negative'`, letting the BEFORE INSERT trigger fill `identity_key` — assert both are `'requires'`;
3. snapshots both rows' `(id, identity_key)`;
4. applies the schema files a SECOND time and asserts no error and both `identity_key` values byte-identical;
5. asserts the guard still refuses a real `identity_key` change afterwards (the fix must not weaken it);
6. a genuine-collision case (a pre-constraint same-force duplicate) is suffixed exactly once and stays stable on a third apply.

Follow the repository constraints: files under 400 lines, functions under 40 lines, no `any`, tests under 40 lines each. No wall-clock assertions.

## Verification, and the cost rule

- **ZERO vendor calls.** Do not run any compile/ingest against a real provider.
- **Live double-apply**: apply the schema twice over a database that ALREADY holds the contradictory pair, and show `apply-schemas.sh` (or the equivalent harness path) exit 0 on the second pass. Use an EPHEMERAL postgres you own (a throwaway container with your own project name, or the suite's per-run database) — **NEVER the volume `testenv-probe_corpus-12_*`, which is evidence; never any `testenv-*` project of another run.** If you would need the testenv venue, STOP and ask — the Orchestrator of the pair owns that environment.
- Run the relevant suites and report the counts and the exit codes. `pnpm run lint` and `typecheck:tests` are red at base — pre-existing, never absorbed; do not touch `test-typecheck-baseline.json` or `eslint-baseline.json`.

## Hard rules

- **Do NOT touch the primary checkout of `llm-wiki-compiler`** — it must stay `dirty=no, untracked=0` (`917d5ff7`): the four CERTIFIED records of the pair pin its content and one loose byte kills them. Work only in this linked worktree.
- No push, no merge to `main`, no commit to another branch. Do not touch the core `test-wiki-agent` (`5322f43`), `pairs/llmwiki-agentdoc`, or `AgentDocumentor`.
- Conventional commit(s) in reviewable units. `Risk: item 1` (edits a schema backfill that rewrites stored `identity_key`). No `--no-verify`, no `HUSKY=0`, no rebase, no force.
- If a measurement contradicts the triage, STOP and report it rather than improvising a different fix.

## Deliverable

Root cause with `file:line`; the diff (`git diff --stat` and the actual hunks); the RED output of the new test before the fix and its GREEN after; the suites run with counts and exit codes; the live double-apply evidence (command, exit codes, what the rows look like after); `git status --short` of the primary checkout empty at `917d5ff7`; branch + head SHA; and FAILED / SKIPPED / UNPROVEN separated. `Risk: item N (reason)`.
~~~~

**L2 — T1 evidence and closure (worker).**

T1 closed (S2, S3, S4) in the worktree `fix-identity-key-backfill-idempotence`; no commit made.
`skill_resolution: none` (no skill paths injected).

RED, `test/schema/kg-schema-idempotence.test.ts` before any fix (1 file, 2 tests failed, exit 1).
Verbatim failing statement, `applySchema` second pass over a DB holding the opposite-polarity pair:

~~~~
update ontology_relationships as r set identity_key = r.identity_key || '#' || r.id::text => refusing to change identity_key on ontology_relationships: identity is fixed at declaration, so the key for row 3752e3ef-df8f-48a9-b5f8-8f656a4926e5 stays requires and does not become requires#3752e3ef-df8f-48a9-b5f8-8f656a4926e5; declare a new identity instead of rewriting this one, which would fork the subject's event stream
~~~~

Measured harness fact: `applySchema` does not throw on a failed statement — it replays the file
statement by statement and reports each failure through `console.warn`, so the suite asserts
`console.warn` stayed silent, which is the harness's only failure channel.

Item 4 (loose mirror) measurement, as required: `migration_open_kg_classification.sql` is applied
by `schema-open-classification-harness.ts` BEFORE `migration_relationship_polarity.sql`, and it
declared no polarity/modality columns at all, so the two `add column if not exists polarity text;`
/ `... modality text;` statements were added above its relationships backfill (next to its own
`identity_key` add-column block) and the partition gained `, polarity, modality`. Its historical
four-column `unique (stack_id, from_entity_id, to_entity_id, identity_key)` was NOT widened, and no
polarity-aware identity_key was introduced.

Two measurement-forced deviations from the prescribed edit list, both inside the allowed surface
`schema.sql`: (a) after the partition fix the guard refusal was gone but the re-apply STILL failed —
`alter table ontology_relationships add constraint unique_edge_identity_per_stack => could not
create unique index "unique_edge_identity_per_stack"` — because a stale pre-force four-column
`unique_edge_identity_per_stack` block (~:543-548) is re-added 30 lines before the force-aware
six-column version that supersedes it; those three statements were removed. (b) S4 item 6's
same-force duplicate cannot exist in this schema: `unique_edge_per_stack` is
`unique nulls not distinct (stack_id, from_entity_id, to_entity_id, type, polarity, modality)`, so
two identical-force duplicates are refused by that constraint on every path; the genuine identity
collision it can produce is two rows with the SAME `predicate` (`requires`) and DIFFERENT `type`
(`requires` / `REQUIERE`), which is what the second test now pins (constraint and guard trigger
dropped to simulate the pre-constraint, pre-guard database the repair path was written for).

GREEN after the fix: `test/schema/kg-schema-idempotence.test.ts` — 1 file passed, 2 tests passed,
0 failed, exit 0. Regressions: `test/dimensions/db-parity-migration.test.ts`,
`test/schema-parity-check.test.ts`, `test/schema/merge-union-registry.test.ts` — 3 files, 43 tests,
43 passed, exit 0; the 36 `schema-open-classification` suites — 36 files, 263 tests, 263 passed,
exit 0; `tsc --noEmit` exit 0. `kg_identity_key_is_fixed()`, `kg_relationship_identity_key()` and
the identity_key format are untouched.

**L3 — T1 lint blockers resolved (same worker, resuming).**

T1 remains the work unit this closes; `Commit: pending close-out`; no SHA exists and none is claimed.
`skill_resolution: none`. Only `test/schema/kg-schema-idempotence.test.ts` and
`test/fixtures/per-run-database.ts` changed in this pass; `schema.sql` and
`migration_open_kg_classification.sql` were NOT touched again.

The independent verifier's `pnpm run lint` named two change-caused violations, both resolved:

1. `test/schema/kg-schema-idempotence.test.ts:164 max-lines-per-function` (describe callback 45
   lines > 39): the single `describe` was split into two — `re-applying the schema over a
   force-differing pair` and `re-applying the schema over a genuine identity collision` — one `it`
   each. No assertion was deleted and no behavior changed; the file is 215 lines, tests 18 and 30
   lines.
2. `test/schema/kg-schema-idempotence.test.ts:25 no-restricted-imports` on
   `@repo/kg/testing/per-run-database` (the wiki-side tree, which includes `test/`, may not import
   the KG package directly): the suite now imports `applySchema`, `createSuiteDatabase` and
   `withClient` from the sanctioned shim `test/fixtures/per-run-database.js`. That shim did not
   export the first and the third, so it now re-exports `applySchema` and `withClient` beside
   `PER_RUN_DATABASE_PREFIX` and `isPerRunDatabaseName` in the same `export { ... }` style; the
   `withClient` re-export is what avoids duplicating the kg module's notice-silencing client.

Results after the fix: `vitest run test/schema/kg-schema-idempotence.test.ts` — 1 file passed,
2 tests passed, 0 failed, exit 0. `pnpm run lint` — exit 1, 10 violation lines, all on files outside
this work unit (document-consolidation.ts, flip-certificate.ts, live-projection.test.ts,
verdict-writers.test.ts, source-forget.test.ts, reclassify.test.ts, page-removal-retires-graph.test.ts);
NO violation line names `test/schema/kg-schema-idempotence.test.ts`,
`test/fixtures/per-run-database.ts`, `packages/llmwiki-kg/db/schema.sql`,
`packages/llmwiki-kg/db/migration_open_kg_classification.sql` or this feature document, and
`eslint-baseline.json` was not touched. Because the shim changed,
`test/dimensions/db-parity-migration.test.ts`, `test/schema-parity-check.test.ts` and
`test/schema/merge-union-registry.test.ts` were re-run — 3 files, 43 tests, 43 passed, exit 0.
`tsc --noEmit` exit 0. The verifier's two scratch paths
(`/tmp/herdr-ikbi-verify.M5ZaXh`, `/tmp/herdr-ikbi-scratch-path.txt`) are removed and confirmed gone.

**L4 — T1 probe regression case added (same worker, resuming).**

T1 remains the work unit this closes; the first commit of the unit is
`39eafca1fe6793e58977e755788f57c42065d9f3` and this pass is a second commit in the same unit.
`skill_resolution: none`. Only `test/schema/kg-schema-idempotence.test.ts` and this L4 entry
changed; `schema.sql`, `migration_open_kg_classification.sql`, `test/fixtures/per-run-database.ts`
and every baseline file were NOT touched again.

The independent verifier returned one probe regression case for the SAME partition rule, on the
MODALITY axis, and it is added here as a third `describe` block +
`it` in the existing file (no new file): two edges of one triple with identical
`(stack_id, from_entity_id, to_entity_id, type='requires', polarity='positive')` differing ONLY in
`modality` (`asserted` vs `possible`), `identity_key` omitted so the trigger fills it; assert both
keys are `requires`; snapshot `(id, identity_key)` ordered by `created_at, id`; re-apply every
registered schema file through the file's `replayFailures` helper and assert it reported nothing;
assert both rows are byte-identical to the snapshot; assert `identity_key_is_fixed` still refuses a
real key change and the stored value is unchanged. It reuses `withFreshDatabase`, `newStack`,
`twoEntities`, `insertEdge`, `keysById`, `replayFailures` and `expectGuarded`; the only helper change
is an optional `modality` field on `EdgeSpec` (default `required`, so the two earlier cases are
byte-identical in behavior). File is 237 lines; every function, including each describe callback,
is under 40 lines; no `as` cast and no `any`.

RED applicability: the probe pins the same rule whose RED was observed in L2; the pre-fix partition
`(stack_id, from_entity_id, to_entity_id, identity_key)` omitted `modality` as well as `polarity`,
so the same `refusing to change identity_key on ontology_relationships` refusal applied to this
pair. The observation is reasoned from the pre-fix partition, not re-run after the commit.

Results: `vitest run test/schema/kg-schema-idempotence.test.ts` — 1 file passed, 3 tests passed,
3 total, exit 0. `pnpm run lint` — exit 1, the same 10 violation lines on files outside this work
unit and ZERO mentions of `test/schema/kg-schema-idempotence.test.ts`; nothing baselined.
`tsc --noEmit` exit 0. The close-verifier's scratch dir `/tmp/herdr-verify-ikbi.MxqOue` is removed
and confirmed gone.

**L5 — L4 probe de-duplicated after the pre-commit hook refused the commit (same worker).**

T1 remains the work unit this closes. No commit SHA exists for this pass: the pre-commit hook
REFUSED the probe commit at gate one (`fallow:ci`) and nothing was bypassed. The hook's verdict,
verbatim:

~~~~
14 lines  2 instances
test/schema/kg-schema-idempotence.test.ts:170-183
test/schema/kg-schema-idempotence.test.ts:224-237
Fallow CI: 0 dead-code, 0 complexity, 1 duplication introduced since 917d5ff7 (verdict warn)
~~~~

The duplication was real: the new modality case repeated the whole body of the opposite-polarity
case. Resolved by extracting ONE local helper, `expectForceDifferingPairIntact(label, [firstForce,
secondForce])`, which owns the whole no-op contract — fresh suite database, stack and two entities
through the existing `newStack`/`twoEntities`, the two edges through `insertEdge` with the force
fields passed in, the `requires`/`requires` assertion, the `(id, identity_key)` snapshot,
`replayFailures` empty, byte-identical keys after the re-apply, and `expectGuarded`. Both
describe blocks now call it, each naming only its own axis: the polarity case
`[{ positive }, { negative }]` (both modalities default to `required`, exactly the SQL the case
wrote before) and the modality case `[{ positive, asserted }, { positive, possible }]`. A
`Force = Pick<EdgeSpec, "polarity" | "modality">` type carries the pair; no `as` cast, no `any`.
The genuine-collision case and its assertions are untouched. `skill_resolution: none`. Only
`test/schema/kg-schema-idempotence.test.ts` and this L5 entry changed; nothing was staged,
unstaged or baselined, and the primary checkout stayed clean at `917d5ff7`.

Results: `vitest run test/schema/kg-schema-idempotence.test.ts` — 1 file passed, 3 tests passed,
3 total, exit 0. `./node_modules/.bin/fallow --root . audit --gate new-only --changed-since
917d5ff7688c8f1cee8cd7ddb1d632348ffcb903` — exit 0, "No issues in 5 changed files", JSON verdict
`pass` with `duplication_introduced: 0` and `duplication_clone_groups: 0` (the same numbers the
refusing hook reported, now zero). `pnpm run lint` — exit 1, the same 10 pre-existing violation
lines outside this work unit, zero mentions of this test file. `tsc --noEmit` exit 0.

**L6 — T2 closure: independent verification, final checks, and feature close-out (document writer).**

T2 closed (S5, S6) as verification-only; `skill_resolution: none`. Only this document changed.

Independent verification verdicts: close-verify at `39eafca1fe6793e58977e755788f57c42065d9f3` —
S1..S6 met, no blocker; final-verify at `d5a0cd41ed7f2c36a10dc51abfed0bd9cef55abd` — S1..S6 met,
no blocker.

Live double-apply evidence (T2): an ephemeral pgvector container under its own project name,
removed afterwards; no `testenv-*` volume was touched. `PSQL="docker exec -i <container> psql -U
postgres -d ikbi" bash scripts/apply-schemas.sh` — apply #1 exit 0; inserted the opposite-polarity
pair (both `identity_key` `requires`, polarity `positive`/`negative`, modality asserted, type
`requires`); apply #2 exit 0; both keys byte-identical; the guard UPDATE was rejected with
"refusing to change identity_key on ontology_relationships … stays requires and does not become
other" and the stored value was unchanged; genuine-collision probe (constraint and trigger
dropped, same-predicate/different-type pair) — apply #3 exit 0, exactly one row suffixed to
`requires#<id>`, constraint and trigger restored; apply #4 exit 0 with keys stable.

Final checks at `d5a0cd41ed7f2c36a10dc51abfed0bd9cef55abd`: `vitest
test/schema/kg-schema-idempotence.test.ts` — 1 file / 3 tests passed, exit 0; the 3-suite
regression (`db-parity-migration`, `schema-parity-check`, `merge-union-registry`) — 3 files / 43
tests passed, exit 0; the 36 schema-open-classification suites — 36 files / 263 tests passed, exit
0; `tsc --noEmit` exit 0; `fallow audit --gate new-only --changed-since 917d5ff7` — "No issues in 5
changed files", exit 0.

FAILED: none in scope.
PRE-EXISTING / NOT ABSORBED: `pnpm run lint` exit 1 with 10 violations, all on untouched files
(10 pre-existing violations outside the change; none names any changed path); `pnpm run
typecheck:tests` exit 1 with diagnostics on untouched files (`web-error-redaction.test.ts`,
`viewer-graph.test.ts`); `eslint-baseline.json` and `test-typecheck-baseline.json` untouched.
SKIPPED/UNPROVEN: the baseline RED was not independently re-run against the final head
(writer-recorded verbatim in L2, statically consistent with the baseline `schema.sql`); the mirror
`migration_open_kg_classification.sql` partition is not applied by `SCHEMA_FILES` and has no
isolated committed regression (exercised through the open-classification suites).

Known gaps/nits: `applySchema` reports failed statements only through `console.warn` (the
harness's only failure channel — the test pins it); L4's "237 lines" is stale — the test file is
248 lines at `d5a0cd41ed7f2c36a10dc51abfed0bd9cef55abd`.

Primary checkout `/home/urgosxd/Desktop/ofk/llm-wiki-compiler`: clean at
`917d5ff7688c8f1cee8cd7ddb1d632348ffcb903`, never written to; no push, no merge, no rebase, no
force, no `--no-verify`.

Close-out: this docs-only commit is recorded as "Commit: this commit".
