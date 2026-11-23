# Contradiction registry — iteration 2 of the Semantic Contradiction Engine

Feature branch `feat/contradiction-registry`, base `bd3c4dff` (1061 files / 7769 tests).
Scope: persist, key, state, staleness-check and cache semantic conflict cases. Retrieval is out of scope; the registry never mutates the knowledge graph.

## Specs

### S1 — Exactly one hash

**S1 — Exactly one hash. The registry mints `cck:` by calling the existing `contradictionKey` on `orderClaimPair`'s output.** Importing it across the wiki↔kg boundary is forbidden and copying it is the rival key this project has already refused. **If the boundary makes the call impossible, the answer is to publish the function from `@repo/foundation`, not to write a second hash.** Two suppression keys that disagree means a resolved contradiction re-reports — silently.

### S2 — Order independence, pinned

**S2 — Order independence, pinned.** Ingesting A then B and B then A must yield the identical case id and the identical `cck:`. Pin both directions. **An order-dependent key produces either a duplicate re-report or a false "already resolved"; both are silent.**

### S3 — Case states

**S3 — Case states.** `Detected` → `Under Review` → `Resolved`, plus `unresolved`, `false positive`, and `reopened` when new evidence appears. Every transition is recorded with its reason. **A case is never deleted.**

### S4 — Evidence fingerprint and staleness

**S4 — Evidence fingerprint and staleness.** An acceptance records the set of evidence identities it covered. **When that set changes, the acceptance is stale and the finding re-reports.** Without this one acceptance permanently silences a growing contradiction — an acceptance that outlives its justification is a bug, not a policy.

### S5 — The registry does not mutate knowledge

**S5 — The registry does not mutate knowledge.** It records diagnoses and states only. **No `superseded_at` writes, no deletes, no graph edits.** The resolver that acts on a case is a separate unit; this one must be structurally incapable of changing the graph. **`direct_contradiction` at high confidence opens a case — it never supersedes a row.**

### S6 — Assessment caching keyed on model and policy version

**S6 — Assessment caching keyed on model and policy version.** Re-evaluating the same pair on every compile wastes JEV calls and money. Cache on (canonical pair key, model version, policy version). **When a source or a claim changes, invalidate only the affected assessments, not all of them.** Say how you identify "affected" and prove it with a test that changes one claim and shows the untouched ones still cache-hit.

### S7 — Pairs come from the caller

**S7 — Pairs come from the caller.** Retrieval is iteration 3 and is **out of scope**. Accept pairs, do not build a retriever. **Do not compare all pairs:** if you find yourself needing a loop over every claim, stop and say so.

### S8 — Environment and gate

**S8 — Environment and gate.** Node 24 only, `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`. No `--no-verify`, no `HUSKY=0`. **One gate run at a time.** Gate of record on the handed-off head: `turbo run test --filter=//`, numeric `$?` from an unpiped invocation, `TESTCONTAINERS_REUSE_ENABLE` unset. Base `bd3c4dff` = **1061 files / 7769 tests**; account for every delta per test file with its count and say which half is git-verified.

### Risk classification (the human's line, quoted verbatim, unnumbered by them)

A migration is `item 1`; a cross-Stage acceptance that can silence the wrong Stack is `item 3`; a cache that can serve a stale verdict is `item 6`. Say which apply and why.

## Tasks

One line per task: ID, linked specs, route, commit. `Surfaces:` is the task's allowed edit surface, handed to the worker by reference to this document.

- **T1** — S1, S2 — worker — commit `95d016dc`
  Surfaces: `packages/foundation/src/contradiction-key.ts` (new), `packages/foundation/src/contradiction-key.test.ts` (new), `packages/foundation/src/index.ts`, `packages/foundation/package.json`, `packages/wiki/src/linter/contradiction-key.ts`, `packages/wiki/src/linter/contradiction-key.test.ts`
  Done when: the single derivation is published from `@repo/foundation`; wiki's `contradictionKey`/`evidenceFingerprint` delegate to it and keep their exact exported signatures; wiki's existing golden value `cck:de1b33f04cbff87d` and `ev1:` assertions pass unchanged, which is the byte-parity proof; one sha256 in the tree.

- **T2** — S3 — worker — high risk (items 1, 2, 3) — commit `fc6f9c10`
  Surfaces: `packages/llmwiki-kg/db/schema.sql`, `packages/llmwiki-kg/db/migration_contradiction_registry.sql` (new), `scripts/apply-schemas.sh`
  Done when: the case tables exist in the idempotent schema file and in an additive migration registered with the runner; the new tenant table carries the row-level-security policy pattern the other tenant tables carry; the case key is unique per Stack, not globally.

- **T3** — S2, S3 — worker — commit `841dcaba`
  Surfaces: `packages/llmwiki-kg/ts/src/core/registry/**` (new directory)
  Done when: ingesting A-then-B and B-then-A in one Stack yields the identical case id and identical `cck:` (both directions pinned); the six states exist and every transition is append-recorded with a non-empty reason; no delete path exists.

- **T4** — S4 — worker — commit `da2ba81a`
  Surfaces: `packages/llmwiki-kg/ts/src/core/registry/**`
  Done when: an acceptance records the sorted deduped evidence identity set it covered plus the derived fingerprint; adding one evidence identity makes that acceptance stale and the finding re-reports; an unchanged set stays accepted.

- **T5** — S5 — worker — commit `e082d09e`
  Surfaces: `packages/llmwiki-kg/ts/src/core/registry/**`
  Done when: a full case lifecycle including a `direct_contradiction` assessment leaves every graph column (`superseded_at`, `superseded_by`, `superseded_reason`) and every graph row untouched, proven behaviourally, and the absence of a graph-write path is enforced structurally rather than by convention.

- **T6** — S6 — worker — high risk (item 6) — commit `bbb3684f`
  Surfaces: `packages/llmwiki-kg/db/schema.sql`, `packages/llmwiki-kg/db/migration_contradiction_registry.sql`, `scripts/apply-schemas.sh`, `packages/llmwiki-kg/ts/src/core/registry/**`
  Done when: assessments are cached on (canonical pair key, model version, policy version); a changed claim invalidates only the assessments that pair it; a test changes one claim and shows the untouched pairs still cache-hit with no new assessment call.

- **T7** — S7 — worker — commit `4a26a2b2`
  Surfaces: `packages/llmwiki-kg/ts/src/core/registry/**`
  Done when: the public surface accepts a caller-supplied pair and nothing else; no retriever and no all-claims loop exist in the registry; N ingested pairs produce exactly N assessments.

- **T8** — S8 — verify — commit n/a
  Surfaces: none (read-only)
  Done when: the gate of record has run once on the handed-off head with a numeric exit code from an unpiped invocation, and every file/test delta against 1061/7769 is accounted for per test file.

## Log

### L1 - the human's design text, verbatim

LARGE tracked feature: iteration 2 of the Semantic Contradiction Engine — the conflict registry. Create `odd/tasks/contradiction-registry.md` (header, numbered `## Specs`, `## Tasks`, `## Log` with the human's design text verbatim as `L1`). Do not push, do not merge.

## What already exists
- **Iteration 1, merged**: `packages/llmwiki-kg/ts/src/core/semantic/` — `SemanticClassification` (7 classes), `SemanticClaim`, `SemanticConflictAssessment`, `orderClaimPair`, three JEV questions over one state, deterministic guards, structural evidence-id rejection, a recommendation policy where `confidence` never gates and sufficiency does.
- **The single `cck:` hash**: `packages/wiki/src/linter/contradiction-key.ts` — `contradictionKey` over an ordered pair, `sha256`, 16 hex, prefix `cck:`, consumed at `review-hold.ts:48`.
- **The wiki resolution store**: hold → justify (commits the held artifact) / reject (returns `whatMustChange`) → suppression by resolution key plus an **evidence fingerprint** that invalidates an acceptance when the evidence set changes.
- `superseded_at` / `superseded_by` / `superseded_reason` exist on `stack_documents` and `ontology_relationships`.

## What to build: the registry that persists conflict cases

**S1 — Exactly one hash. The registry mints `cck:` by calling the existing `contradictionKey` on `orderClaimPair`'s output.** Importing it across the wiki↔kg boundary is forbidden and copying it is the rival key this project has already refused. **If the boundary makes the call impossible, the answer is to publish the function from `@repo/foundation`, not to write a second hash.** Two suppression keys that disagree means a resolved contradiction re-reports — silently.

**S2 — Order independence, pinned.** Ingesting A then B and B then A must yield the identical case id and the identical `cck:`. Pin both directions. **An order-dependent key produces either a duplicate re-report or a false "already resolved"; both are silent.**

**S3 — Case states.** `Detected` → `Under Review` → `Resolved`, plus `unresolved`, `false positive`, and `reopened` when new evidence appears. Every transition is recorded with its reason. **A case is never deleted.**

**S4 — Evidence fingerprint and staleness.** An acceptance records the set of evidence identities it covered. **When that set changes, the acceptance is stale and the finding re-reports.** Without this one acceptance permanently silences a growing contradiction — an acceptance that outlives its justification is a bug, not a policy.

**S5 — The registry does not mutate knowledge.** It records diagnoses and states only. **No `superseded_at` writes, no deletes, no graph edits.** The resolver that acts on a case is a separate unit; this one must be structurally incapable of changing the graph. **`direct_contradiction` at high confidence opens a case — it never supersedes a row.**

**S6 — Assessment caching keyed on model and policy version.** Re-evaluating the same pair on every compile wastes JEV calls and money. Cache on (canonical pair key, model version, policy version). **When a source or a claim changes, invalidate only the affected assessments, not all of them.** Say how you identify "affected" and prove it with a test that changes one claim and shows the untouched ones still cache-hit.

**S7 — Pairs come from the caller.** Retrieval is iteration 3 and is **out of scope**. Accept pairs, do not build a retriever. **Do not compare all pairs:** if you find yourself needing a loop over every claim, stop and say so.

**S8 — Environment and gate.** Node 24 only, `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`. No `--no-verify`, no `HUSKY=0`. **One gate run at a time.** Gate of record on the handed-off head: `turbo run test --filter=//`, numeric `$?` from an unpiped invocation, `TESTCONTAINERS_REUSE_ENABLE` unset. Base `bd3c4dff` = **1061 files / 7769 tests**; account for every delta per test file with its count and say which half is git-verified.

A migration is `item 1`; a cross-Stage acceptance that can silence the wrong Stack is `item 3`; a cache that can serve a stale verdict is `item 6`. Say which apply and why.

### L2 - Lead decomposition decisions

Grounding read on the branch before writing: `contradictionKey` hashes `JSON.stringify([sideA.identity, sideB.identity].sort())`, so a pair derivation published from `@repo/foundation` is byte-identical to wiki's, and wiki's existing golden assertion is the parity proof. `@repo/foundation` publishes raw TypeScript through an `exports` subpath map, wiki already imports it at runtime (`packages/wiki/src/dimensions/coordinator.ts:82`), and kg already imports it (`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:55`). S1 is therefore solvable without a boundary violation and without a second hash.

- **Registry location: the kg side**, `packages/llmwiki-kg/ts/src/core/registry/`, because it consumes the semantic assessor and the claim identities, and because kg state is Postgres-only. The shared derivation is the one thing that must move down to `@repo/foundation`, which is exactly what S1's second sentence authorises.
- **Case identity is Stack-scoped**: unique `(stack_id, contradiction_key)`, never a global unique on the key alone. Two Stacks containing the same claim identities are different disagreements, and a global key would let one Stack's acceptance silence the other — the human's `item 3` hazard.
- **The human's risk line applies as stated**: T2 is `item 1` (a migration is data-writing and cannot be rebuilt from the diff) and additionally `item 2` (a new `stack_id` table carries tenant data, so a missing row-level-security policy is a cross-tenant read, not a formatting defect); the case-key scoping in T2/T3 is `item 3`; T6 is `item 6` (a cache that serves a stale verdict is a silent wrong answer no test would catch unless one is written for it). T1, T4, T5, T7 are `Risk: none`.
- **`reopened` is a state a case returns to**, not a new case: new evidence arrives for a decided case, it re-enters `reopened` with the reason recorded, and the case id and `cck:` are unchanged. Anything else would violate S2's "identical case id".
- **"Affected" for S6 is identified by claim id membership, not by source sweep**: the cache row records the two claim ids it assessed, so a changed claim invalidates exactly the rows naming it and no others. That is provable with the single test S6 demands.

### L3 — corrections applied to this document

- The first write of this file used ASCII hyphens where the human's text carries em dashes, and numbered the human's risk line as a spec (`S9`) that they never numbered. Both were the Lead's composition errors; this rewrite restores the em dashes, leaves `## Specs` at the human's own numbering S1-S8, and quotes the risk line unnumbered at the end of `## Specs`.
- `git ls-files '*.test.ts' | wc -l` reports **1062** tracked test files while S8 fixes the base at **1061**. Not a discrepancy: `test/sdk/packaging.test.ts` is tracked but excluded from vitest collection by `vitest.config.ts`, so 1062 tracked = 1061 collected. T8 accounts deltas against the collected count.
- HEAD is `bd3c4dff` and the merge-base with `origin/main` is `6b1144cc`, with 251 commits between them. `origin/main` sits behind the base; those 251 commits are inherited history, not feature delta, and are excluded from T8's accounting.

### L4 — T2 reopened for a cross-tenant acceptance hole

Independent verification of T2 passed every claim in that handoff and found one thing it missed. Recorded in full because it is the item-3 hazard appearing in exactly the shape the schema file's own comment said could not happen.

- **The defect.** `contradiction_acceptances` duplicates the tenant: it carries `case_id` and its own `stack_id`, and nothing tied the two together. Its policy checks only its own column, and the foreign key to `contradiction_cases(id)` was validated without row-level security. So a session bound to Stack A could insert `(case_id = <Stack B's case>, stack_id = A)`: the policy's WITH CHECK passed, the row landed on another tenant's case, it occupied the single live-acceptance slot (`unique_acceptance_per_case` then refused Stack B's own real acceptance), and `on delete restrict` made B's case undeletable. One Stack's row silenced another Stack's disagreement, silently.
- **Severity.** Not reachable through the program at `fc6f9c10` -- no store exists yet, so nothing in the tree can write that row. It becomes reachable the moment T3's store inserts an acceptance, which is why it is fixed before T3 rather than after it.
- **The fix.** `contradiction_cases` gains `constraint unique_case_id_per_stack unique (id, stack_id)`, and the acceptance's single-column reference is replaced by `constraint contradiction_acceptance_case_tenant_fkey foreign key (case_id, stack_id) references contradiction_cases (id, stack_id) on delete restrict`. The duplicated tenant column stops being a free-floating copy that can drift from its case: the database now validates case and tenant in one check, so the acceptance policy's single-column predicate is backed by the database rather than by convention. `on delete restrict` is kept, so a case with an acceptance still cannot be deleted.
- **Closed by test.** `packages/llmwiki-kg/ts/src/schema-contradiction-registry.test.ts`, one case per property: the cross-tenant acceptance is refused with SQLSTATE `23503` (RED first -- `{ crossTenant: 'accepted' }` against the previous schema, so the hole was reproduced before it was closed); `schema.sql` and the registered file set agree by CATALOGUE, comparing columns, types, nullability, defaults, indexes and constraint definitions, because a text diff of two `create table` blocks is not a gate; `relrowsecurity` AND `relforcerowsecurity` hold on all three tables, the latter asserted nowhere else in the repository; and a case holding a transition and an acceptance cannot be deleted (`23503`).
- **Constraint recorded for T6 (forward hazard).** `create table if not exists` applied to a database that already holds an older shape of these three tables skips them SILENTLY -- there is no compensating `alter table ... add column if not exists` -- so this fix reaches a database only if it has never created them. Any later change to these tables must therefore be expressed as additive `alter table ... add column if not exists` statements in both files, not only in the `create table` text. `scripts/schema-parity-check.ts` catches a declared COLUMN that is missing, but not a missing or different CONSTRAINT, so a composite foreign key added only to the `create table` body would pass parity on an older database and leave the hole open.

### L5 — T3 recorded decisions (the store over the three tables)

Evidence: `packages/llmwiki-kg/ts/src/core/registry/**` (8 files, 15 tests, focused suite green).

- **Tenancy is `bindTenant`, and it takes a TRANSACTION.** `packages/llmwiki-kg/ts/src/core/stack_resolver.ts:113` binds `app.stack_id` (and `app.stack_domain` when resolution used it) with `set_config(..., true)`, which is transaction-local. Every store function therefore takes a transaction, never a pool; no second mechanism was introduced. `stack_resolver.ts:158` (`bindCreatingStackDomain`) is what the SUITE uses to create a fixture Stack, because a Stack is the tenant its own insert produces.
- **One key derivation, one call site.** `contradictionKeyOfIdentities(...orderClaimPair(claimAId, claimBId))`, in `core/registry/case-key.ts`, from `@repo/foundation` (T1) and `core/semantic/pair.ts`. Nothing else in the directory hashes anything.
- **`updated_at`/`recorded_at` are written by the store, with `clock_timestamp()` on a state change and `now()` on opening.** There is no trigger (T2 recorded that). `now()` is the TRANSACTION timestamp, so two transitions inside one transaction would share an instant and the append-only history would have no order to read back; `clock_timestamp()` is per statement. The case's `updated_at` and the transition's `recorded_at` are one value, so the row and the record explaining it cannot disagree.
- **No delete path, and the suite cleans up through its database.** `contradiction_case_transitions` references its case `on delete restrict`, so a Stack carrying history cannot be dropped at all; each suite process owns a per-run database that is dropped when it ends, and every test creates a fresh Stack instead of deleting one.
- **Open is idempotent at the database, not in the code.** `insert ... on conflict (stack_id, contradiction_key) do nothing returning ...`: the winner writes the `null → detected` record, the loser reads the case already holding the key and appends nothing. A blank reason is refused by the layer before either path, so the refusal names the caller's mistake instead of `btrim`'s constraint.

### L6 — the typecheck:kg gap and the parity oracle

- **An unused import failed a gate no test-tier command reaches.** The schema test imported `TEST_SERVER_URL` and never read it, which is `TS6133` under `packages/llmwiki-kg/ts/tsconfig.json` (`noUnusedLocals: true`) and fails `pnpm run typecheck:kg` outright, because its baseline has empty counts. Nothing in `turbo run test --filter=//` runs that ratchet: `tsc --noEmit`, `typecheck:tests` and the ESLint ratchet are all green with such an import in the tree, so a slice can ship a red CI gate and every check its worker was given still passes. The specifier is now removed; the gate's remaining failures are not this task's (see the note below).
- **Case (b) could not see a migration-only divergence.** The oracle compared the full registered file set against `schema.sql` alone, but `schema.sql` is applied FIRST in that list, so the migration's `create table if not exists` was a no-op and a constraint present in `schema.sql` and absent from the migration produced two identical catalogues. It proved "the end state equals `schema.sql`", not "the two files agree". The case now builds a THIRD database, applies `schema.sql`, drops the three registry tables children-first, applies only `migration_contradiction_registry.sql`, and asserts that catalogue equals both of the others. Proved, not asserted: removing the composite FK from the migration file alone turned the case RED (`contradiction_acceptance_case_tenant_fkey` present on one side, absent on the other), and restoring the file returned it to GREEN.
- **Retroactivity of the composite-FK fix: accepted, not fixed.** `fc6f9c10` created these tables with the single-column reference, and the composite-key fix (`ec7e91bf`) reaches a database only if that database has never created them. That is accepted rather than fixed: no environment outside ephemeral testcontainers has applied `fc6f9c10`, so no durable database holds the old shape and a compensating migration would be ceremony over an environment that does not exist. That is a judgement about TODAY's footprint, not a licence to skip additive DDL later: T6's constraint stands unchanged -- any later change to these tables must be additive `alter table ... add column if not exists` in BOTH files, because `if not exists` is silent and parity does not compare constraints.
- **Resolved by `9ec380b6` — the claim below is struck, not standing.** ~~`pnpm run typecheck:kg` still exits `1` on seven `TS6133 'db' is declared but its value is never read` diagnostics in `packages/llmwiki-kg/ts/src/core/registry/case-store.test.ts` and needs a T3 owner to fix.~~ That was true when it was written and is not true of the branch: `9ec380b6` dropped those seven unused parameters, and the gate now exits `0` with `493 files checked; 0 diagnostics` on that head (`498 files checked; 0 diagnostics` at T4's head, after its five new files). The gate is green and no task owns a repair of it.

### L7 — the kg type-check ratchet is a per-slice check

Every task touching `packages/llmwiki-kg/ts/**` runs `pnpm run typecheck:kg` before its commit: it is the only reachable ratchet over that tree, because `tsc --noEmit`, `pnpm run typecheck:tests` and the ESLint ratchet are all green with an unused import or parameter sitting inside it and no test-tier command runs the kg one. A per-slice gate that a later task can satisfy only by running `typecheck:kg:update` is not a gate, so the baseline stays empty and the code gets fixed.

### L8 — T4 recorded decisions (the evidence set and staleness)

Evidence: `packages/llmwiki-kg/ts/src/core/registry/**` — `evidence.ts`, `acceptance-store.ts`, `case-rows.ts` (new) and `acceptance-store.test.ts` (new); focused suite `20 tests` green.

- **Staleness is a fingerprint over the canonical set, from the one published derivation.** An acceptance stores the evidence identity list it covered, deduped and sorted by code unit, plus `evidenceFingerprintOfIdentities` over exactly that list. The derivation is called in ONE place in this directory (`evidence.ts:86`, inside `evidenceSetOf`) so the registry cannot mint a second `ev1:`. `live` is equality with the fingerprint the CURRENT list derives; anything else is `stale`; a case with no acceptance is `absent`, its own outcome, because "the decision went out of date" is a false sentence about a decision nobody took.
- **The registry reports re-report; it does not re-report.** `acceptanceStateOf` answers `live`/`stale`/`absent` with `mustReport`, and `refreshCase` records the `resolved → reopened` transition with a reason naming the change (how many identities arrived, and which). Raising the finding again belongs to the caller that owns the report loop, the same boundary S5 draws for the graph: this unit records, it does not act.
- **A re-taken decision walks the matrix instead of widening it.** Accepting a `reopened`, `unresolved` or `false_positive` case cannot jump to `resolved` — S3's chain says a decided case returns to review first — so accepting walks `pathToState` (breadth-first over `ALLOWED_TRANSITIONS`) and records every step, with the caller's reason on the `resolved` record. Softening the matrix would erase the record that the earlier decision was questioned.
- **One live acceptance per case.** Accepting again is `on conflict (case_id) do update`, so `unique_acceptance_per_case` holds one decision and the row's id survives the replacement; `accepted_at` moves with it.
- **Shared plumbing is one module, not two copies.** `case-rows.ts` now holds the column lists, the row mappers, `readCase`, `appendTransition` and `writeState`, because the case store and the acceptance store write the SAME two rows through the SAME statements; it is deliberately not exported from `index.ts`, so no caller can move a case without recording why. T3's suite is unchanged and still green over the extraction, which is the evidence that the move was behaviour-preserving.

### L9 — T5 recorded decisions (the two guards that make S5 structural)

Evidence: `packages/llmwiki-kg/ts/src/core/registry/graph-immutability.test.ts` (new, 1 test) and `graph-immutability-sources.test.ts` (new, 5 tests); focused suite `26 tests` green; commit `e082d09e`. No production module was changed.

- **The behavioural guard measures the SCHEMA's columns, not a list this file remembered.** The snapshot is built from `information_schema.columns` ordered by `ordinal_position` and rendered by the server with `to_jsonb(entry)`, per graph table, per Stack. A column added to `ontology_relationships` later is covered without editing the test, and a timestamp the driver would hand back as a `Date` cannot look like a change because the comparison is on Postgres's own JSON text. The seeded counts (`2 entities, 1 relationship, 1 document`) are pinned BEFORE the equality, because a snapshot of three empty tables equals a snapshot of three empty tables.
- **`propose_supersession` on a `direct_contradiction` is stated on purpose.** `core/semantic/policy.ts` never emits that pair (`human_review` is that row, and no escalation below it reaches supersession), so the fixture asserts the worst input the registry could ever be handed. It is also structurally unable to act on it: `openCase` takes the classification and the confidence, and has no parameter a recommendation could arrive through. That absence is the property; the guard is what stops someone adding one.
- **Guard B scans code, not prose.** The modules' documentation talks about exactly what they refuse to do — `case-store.ts:9` says it never touches `superseded_*`, `acceptance-store.ts` says a case cannot be dropped — so a raw text scan would fail on the files that keep the promise. Comments are stripped (strings and template literals, where SQL lives, are preserved and scanned); prose naming a column it promises not to write is the opposite of a violation, an occurrence in executable text is the violation.
- **The scan is pinned to an EXACT table set, so it cannot vacuum-pass.** A source scan that stops matching passes every allowlist assertion put to it. `REFERENCES` is asserted to be exactly the three registry tables plus `stacks`, so a broken extractor, a module that stopped being read, or a table that quietly stopped being named all fail. The one exception is `case-harness.ts` naming `stacks` — it creates the fixture tenant — and that file's reference set is itself pinned to `contradiction_cases`, `contradiction_acceptances` and `stacks`, so the exception cannot grow into a door. Graph tables stay forbidden there too.
- **Both guards were seen to fail before being trusted.** Guard A: `update ontology_relationships set superseded_at = now()` injected into the lifecycle path → the snapshot comparison failed naming `superseded_at: null` vs a timestamp. Guard B: the same statement injected as a string constant in `case-store.ts` → three failures (the allowlist naming `ontology_relationships`, the exact-set control, and the supersession scan naming `case-store.ts`). Both restored under proof: `git diff --stat packages/llmwiki-kg/ts/src/core/registry/` empty of the temporary changes, `case-store.ts` byte-identical to HEAD (`sha256 922c3005fae678235f9d150b03ca530a4fd7764cc986bbe69e16379b20d1d86e`), and no `RED-PROOF` token left in any registry file.
- **What remains for the resolver.** Acting on a case is out of scope here and still unwritten: writing `superseded_at`/`superseded_by`/`superseded_reason`, retiring a row and re-reporting are the separate unit S5 names. This slice is the boundary that unit cannot cross from `core/registry/`, not the action itself.

### L10 — T6 recorded decisions (the assessment cache)

Evidence: `packages/llmwiki-kg/ts/src/core/registry/assessment-cache.ts` + `assessment-cache.test.ts` (new, 4 tests), `db/schema.sql` and `db/migration_contradiction_registry.sql` (the `semantic_assessment_cache` table), `scripts/apply-schemas.sh` (`public.semantic_assessment_cache` in `REQUIRED_TENANT_TABLES`), the two guard suites that pin the catalogue and the sources; commit `bbb3684f`. Focused suite `30 tests` green (was 26).

- **"Affected" is claim-id membership, in one sentence.** A cache row records the two claim ids it assessed in canonical order, so `invalidateAssessmentsForClaims(tx, stack, claimIds)` tombstones exactly the rows whose `claim_a_id` or `claim_b_id` is one of the changed claims — no source sweep, no heuristic, no flush. The test changes `claim-one` in a cache of three disjoint pairs `(c1,c2) (c3,c4) (c5,c6)` and observes ONE tombstoned row, a re-assessment of `(c1,c2)` costing the fourth and only the fourth assessor call, and the other two pairs still answering with ZERO calls behind them.
- **The policy version had no existing home.** Searched `core/semantic/` before declaring anything: the policy's identity is two named thresholds (`SUFFICIENCY_THRESHOLD`, `SEVERITY_ESCALATION_BAND` in `policy.ts`) plus the question texts in `questions.ts`, and NO version string exists in that directory. So `POLICY_VERSION` is declared in `assessment-cache.ts`, with the header stating it must move in the same commit as any threshold, table row or question wording change — the model version was NOT declared, because one already exists as `SemanticAssessmentDeps.model` and the caller passes it in.
- **A miss names one of four components.** `no_row` (this pair under any model or policy was never assessed), `model_version_mismatch`, `policy_version_mismatch`, `invalidated`, plus `storedKeys` — every key the pair IS cached under — so a miss explains itself instead of only refusing. The model is named first when both versions differ, and `storedKeys` carries the rest.
- **Tombstone, and what makes it structural.** A hit requires `invalidated_at is null`; invalidation stamps it with `clock_timestamp()` and touches only rows not already tombstoned (so the count returned is this call's, not a running total); `recordAssessment` sets it back to null on conflict, reviving the slot without a delete. T5's `graph-immutability-sources.test.ts` now lists `semantic_assessment_cache` in its allowlist AND its exact-set expectation, so a `delete from` in this module cannot land: that guard is the proof the invalidation is a tombstone.
- **A `cck:` collision is a miss, not a wrong answer.** The read predicate carries the two claim ids as well as the key, so a colliding row naming other claims is not found; and `recordAssessment` does not rewrite the canonical pair on conflict, so a collision cannot silently re-point a stored row.
- **Idempotency, statement by statement (L4).** Nothing here alters the three existing tables. `create table if not exists semantic_assessment_cache` is safe because the table is NEW — no database holds an older shape of it, which is exactly the case L4 does not cover; the two `create index if not exists` statements likewise; `enable`/`force row level security` are idempotent by nature; and the policy is `drop policy if exists tenant_isolation` immediately followed by `create policy`, the pattern every tenant table in this schema uses, because `create policy` alone is the one non-idempotent statement in the file.
- **Signature note.** The delegated sketch said `invalidateAssessmentsForClaims(tx, stackId, claimIds)`. It takes `stack: RegistryStack` instead, like `openCase`, `transitionCase` and `acceptCase`, because `RegistryStack` is exactly the field `bindTenant` reads and a module that took bare ids here and tenants there would be two conventions in one directory.
- **Item 6, and what still could go wrong.** A stale verdict cannot be served because the key is the whole question (`stack_id`, `cck:`, model version, policy version) and because a tombstoned row is unreachable by a hit. What remains is discipline, not mechanism: a policy or question change that forgets to bump `POLICY_VERSION` would serve old answers under a version that claims to be current — the constant is one edit in one file, and its header says so.

### L11 — T7 recorded decisions (pairs come from the caller, and the surface is pinned)

Evidence: `packages/llmwiki-kg/ts/src/core/registry/public-surface.test.ts` (new, 3 tests), `pair-sourcing.test.ts` (new, 2), `pair-sourcing-sources.test.ts` (new, 4), `source-scan.ts` (new shared reader), `core/registry/index.ts` (header), `packages/llmwiki-kg/ts/src/core-index.ts` (the barrel block); commit `4a26a2b2`. Focused suite `39 tests` green (was 30); schema suite `5 tests` green.

- **The pinned surface is 23 values.** `ALLOWED_TRANSITIONS`, `CASE_STATES`, `POLICY_VERSION`, `acceptCase`, `acceptanceStateOf`, `assessPairWithCache`, `blankReasonRefusal`, `cachedAssessmentOf`, `canonicalEvidenceIds`, `caseIdentityOf`, `contradictionKeyForPair`, `evidenceChangeOf`, `evidenceChangeReason`, `evidenceSetOf`, `invalidateAssessmentsForClaims`, `isCaseState`, `listTransitions`, `openCase`, `pathToState`, `recordAssessment`, `refreshCase`, `transitionCase`, `transitionRefusal` — plus 26 published TYPES, listed verbatim in the test. Nothing in that list produces, lists or combines a claim, which is what S7 says the surface may not have.
- **Pinned twice, because a runtime namespace cannot see types.** `Object.keys` over `./index.js` pins the values; the KG barrel's own text is then scanned for its two `from "./core/registry/index.js"` blocks and pinned against values-plus-types. So a name the barrel forwards while the registry stopped exporting it — and a surface that grew here and was not forwarded — both fail, and neither is visible to an import-time assertion.
- **The barrel block is additive.** `core-index.ts` gained one commented value block and one type block; no existing export changed, no `exports` map entry was added, so the package's published subpath set is unchanged. The registry WAS reachable only by relative path inside the package until this slice; it is now reachable from another package through `@repo/kg` / `@repo/kg/core-index`, which is the door the compiler's `kg` dimension needs and the only one it gets.
- **The five-claim test measures the DESIGN, not the outcome.** Three caller-supplied pairs among five claims cost exactly three assessor calls, three cache rows and three cases; the naive design costs C(5,2) = 10 of each and returns the same verdicts for the three supplied pairs, so only the count can tell them apart. The unsupplied-pair control is computed by the test (`everyPairAmong`), never by the registry, and pins `unsupplied: 7`.
- **The import allowlist is per module and exact.** Every module in the directory has a pin, a module with no pin fails, and a specifier a module ADDS fails until it is written down on purpose. `claimIds.map(...)` is the ONE admitted claim-shaped iteration and it is pinned to `assessment-cache.ts`, because it parameterises a tombstone with the caller's own list and queries nothing; the exception cannot spread into a second module. Positive controls (a synthetic all-pairs loop, four forbidden specifier samples) keep both patterns from passing vacuously.
- **Both guards were seen to fail before being trusted.** Three injections, each reverted under sha256 proof. Exporting a `retrieveCandidatePairs` from `core/registry/index.ts` failed the surface pin naming it. A naive all-pairs warm-up injected into `assessPairWithCache` produced `calls: 10`, ten cache keys instead of three and an extra `(claim-one, claim-three)` in the asked list — and, from the same injection, three source-guard failures naming the loop and the added `../retrieval.js` import. Restored: `assessment-cache.ts` byte-identical (`sha256 91560dd7…`), `case-store.ts` never touched (`922c3005…`), `core/registry/index.ts` holding only its header paragraph (`160ef821…`), and no `RED-PROOF` token anywhere in the directory.
- **T5's guard lost its copy of the reader, not an assertion.** `stripComments`/`moduleSources` moved to `source-scan.ts` — deliberately NOT exported from `index.ts`, so a guard's reader is not part of the published surface — and `graph-immutability-sources.test.ts` imports it. Its five cases are textually unchanged and green, which is the evidence that the extraction was behaviour-preserving.
- **Dead-code signal, honestly bounded.** `fallow:ci` passes with 0 introduced dead code, but that config lists `packages/llmwiki-kg/**` in `ignorePatterns`, so its verdict says NOTHING about this directory, and the kg-scoped `fallow:kg` gate was not part of T7's authorized checks. The answer to "is anything here unused" is the pin instead: a name nobody calls still has to be written down on purpose, so an unused export cannot appear by accident.
- **Risk: none.** No schema, no migration, no graph write and no delete path (T5's guards are green with the additions); nothing here changes tenancy, since every function still binds the tenant per call through the existing `bindTenant`; and the only surface change is additive, so no consumer's existing behaviour moves. No retriever-shaped need surfaced while doing this: the registry accepts a pair and the cache answers about a pair, and both were already the caller's.
