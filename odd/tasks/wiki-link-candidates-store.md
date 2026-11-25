# wiki-link-candidates-store

Phase 1 (additive and reversible only) of the wiki link-candidate map: make the
links axis and the candidate store *honest* about what each one really does, without
writing a candidate row, deleting an export, or changing a consumer.

## Specs

### S1 — Target 1: the real generator is the incremental link review, not the lint axis

`packages/wiki/src/linter/links-axis.ts:158` `measureBrokenWikilinks` measures broken
links only. Its own header says so: "THIS FILE MEASURES NOTHING NEW" (`:7`). It takes
`pages` and `findings` already collected (`:159-160`), filters the existing
`checkBrokenWikilinks` findings (`packages/wiki/src/linter/rules.ts:89`) down to the
`concepts` directory, and returns `count` / `population` / `items` — a *view*, not a
detector. It resolves no target, proposes no link and repairs nothing.

The real generator is `packages/wiki/src/compiler/link-review-candidates.ts:285`
`collectCandidates`, whose input is in-memory `Candidate[]` (`:108`). The module header
states the contract verbatim (`:7-10`): "It decides no link, calls no model, reads no
embedding and writes no page." Its single production consumer is
`packages/wiki/src/compiler/link-review.ts:257`, which then judges and applies edits
through `applyCompilePageWritesLocked` (`link-review.ts:66`).

#### Correction (S1) — the axis is a VIEW, never a stub

The Manager's brief asked to "establish which is the real generator and which is a stub". The
answer is asymmetric and neither is a stub of the other: `links-axis.ts` is a **view** over
findings `checkBrokenWikilinks` already produced (`packages/wiki/src/linter/rules.ts:89`), and
it measures nothing of its own — which its own header states (`:7`). That is a scope boundary,
not an unfinished pipeline, and `collectCandidates` is the one real generator of link
candidates with no stub standing in for it.

### S2 — Target 2: the candidate store's write half has no production producer

`packages/wiki/src/dimensions/wiki/candidate-store.ts:372` `saveStoredCandidate` delegates
to the unexported `:267` `insertCandidate`, which inserts into `wiki.review_candidates`
(`packages/wiki/src/dimensions/wiki/migration_wiki_candidates.sql:100`,
PK `(stack_id, candidate_id)` at `:100`).

`saveStoredCandidate` has **zero production callers**. The only wiring is the seam
`packages/wiki/src/dimensions/wiki/candidate-source.ts:96` (`save:` inside
`candidateRowsSource`). The five production `withCandidateSource` sites
(`packages/wiki/src/compiler/candidates.ts:104,148`;
`packages/wiki/src/compiler/candidate-read.ts:212,473,537`) call only
`list` / `get` / `remove`. Where a promotion surface would be,
`packages/wiki/src/compiler/index.ts:352-353` throws: the `review` compile option
"no longer exists: no surface promotes a held candidate".

### S3 — The table IS consumed, read-only

Rows are read in production exactly one way: `listLinkResolvablePendingSlugs`
(`packages/wiki/src/compiler/candidate-read.ts:122`) → `listCandidates` →
`source.list()` → `listStoredCandidates` (`candidate-store.ts:211`). Named consumers,
corrected path included:

- `packages/wiki/src/linter/rules.ts:83` (a dangling link to a pending candidate's slug
  is not reported as broken).
- `packages/wiki/src/compiler/link-repair.ts:359` (the repair resolver may point at a
  pending slug).
- `packages/wiki/src/compiler/resolver.ts:631` (the same pending-slug lookup, from
  `./candidate-read.js` — NOT `dimensions/*/resolver.ts`).

#### Correction (S3) — the resolver path in the Manager's brief does not exist

The brief named `dimensions/*/resolver.ts:631` as the third read consumer. There is no such
file: `packages/wiki/src/dimensions/` holds activation, stack authority and the per-dimension
stores, and no dimension ships a `resolver.ts`. The consumer is
`packages/wiki/src/compiler/resolver.ts:631` — `repairLookupFor` inside `resolveLinks`, which
imports `listLinkResolvablePendingSlugs` from `./candidate-read.js`. Confirmed by
`grep -rn "listLinkResolvablePendingSlugs" packages/wiki/src`, whose only three consumers are
`linter/rules.ts:83`, `compiler/link-repair.ts:359` and `compiler/resolver.ts:631`.

### S4 — The no-contradiction / no-HIGH rule

Verbatim from the Manager instruction:

> ## Non-negotiable scope rule for this unit
> **The wiki dimension will not handle contradiction and will not produce `HIGH`.** Do not touch `LintResult.contradiction`, do not touch `dimensions/review-hold.ts`, do not touch `BLOCKING_DIMENSIONS`, do not add any `threat: "HIGH"` producer in wiki. That decision is settled and is not yours to revisit.

> ## MUST NOT touch
> `db/schema.sql` and any migration; `BLOCKING_DIMENSIONS`; any MCP tool description, schema or refusal string; `eslint-baseline.json`; `vitest.config.ts`; `docs/`; and anything KG-side.

### S5 — Phase 1 is additive and reversible only

Only a new function, a new test, or a completion with no consumer change. Forbidden:

- (a) any write to `wiki.review_candidates`;
- (b) deleting an exported symbol;
- (c) changing a consumer's behaviour;
- (d) accepting KG's ephemeral candidates as a wiki write path (a proposal only, never
  a write).

This unit touches exactly four paths: this document, `test/linter/links-axis.test.ts`,
`test/compiler/link-review-candidates.test.ts`, and one JSDoc block on
`saveStoredCandidate` in `packages/wiki/src/dimensions/wiki/candidate-store.ts`.
Zero executable change in production code.

## Tasks

- T1 — Create this feature document (header, S1-S5, tasks, L1 verbatim) — S1-S5 — inline — done in `4f4b1eb2`
- T2 — Direct test of `measureBrokenWikilinks` (the A4 view), no production change — S1 — inline — done in `4f4b1eb2`
- T3 — Direct test of `collectCandidates` (the real generator), no production change — S1 — inline — done in `4f4b1eb2`
- T4 — Retirement JSDoc on `saveStoredCandidate`; comment only — S2 — inline — done in `4f4b1eb2`
- T5 — Verification batch (focused vitest, tsc, typecheck:tests, build, lint, fallow:ci, fallow audit) — S5 — inline — done in `4f4b1eb2`
- T6 — Commit the work unit on `feat/wiki-link-candidates-store` — S1-S5 — inline — done in `4f4b1eb2`
- T7 — Delete the retired write half (`saveStoredCandidate`, `insertCandidate`, `toInsertValues`, the seam's `save:` member), reseed the nine fixture/test sites with test-only SQL, and prove the read path unchanged by differential — S2, S3 — inline — done in the deletion commit below
- T8 — Gate batch for the deletion (tsc, typecheck:tests, build, lint, fallow:ci, fallow audit, focused vitest) — S5 — inline — done (exit codes in the Log entry below)
- T9 — Commit the deletion on `feat/wiki-link-candidates-store` — S2, S3, S5 — inline — done in this commit (the commit that carries this line)

## Log

L1 — the Manager instruction, verbatim:

```text
Project assignment for branch feat/wiki-link-candidates-store:

AUTHORIZED WORK, two targets in the **wiki** dimension. `main` = `d9dc692a68cceaa6ddc0441a5c63011fd1dc2d67`. Verify every fact below yourself — my premises in this repo have been wrong repeatedly and correcting me is part of the job.

## Non-negotiable scope rule for this unit
**The wiki dimension will not handle contradiction and will not produce `HIGH`.** Do not touch `LintResult.contradiction`, do not touch `dimensions/review-hold.ts`, do not touch `BLOCKING_DIMENSIONS`, do not add any `threat: "HIGH"` producer in wiki. That decision is settled and is not yours to revisit.

## Target 1 — link candidates in wiki
Reported state: `packages/wiki/src/linter/links-axis.ts:158` measures broken links only ("partial"). But a real pipeline appears to exist: `compiler/link-review-candidates.ts:285 collectCandidates`, `:146 loadEarlierPages`, `:191 withDeclaredAliases`, in-memory `Candidate` at `:108`, and its own header says it writes no page (`:7-10`); then `compiler/link-review.ts:66 applyCompilePageWritesLocked`, edit at `:261`, curated-link store at `:478-482`.
**Establish which is the real generator and which is a stub**, with `path:line`. If the axis is a stub of the pipeline, say so and say what it is for.

## Target 2 — the candidate store, which may be a dead write path
`packages/wiki/src/dimensions/wiki/candidate-store.ts:372 saveStoredCandidate` → `:267 insertCandidate` → `insert into wiki.review_candidates` (`migration_wiki_candidates.sql:100`, PK `:100`); readers `:211 listStoredCandidates`, `:236 getStoredCandidate`, `:392 deleteStoredCandidate`. Reported: **`saveStoredCandidate` has 0 production callers**, only the seam `dimensions/wiki/candidate-source.ts:96`, and `compiler/index.ts:352-353` throws where a promotion surface would be. Meanwhile the table is **consumed**: `linter/rules.ts:83`, `compiler/link-repair.ts:359`, `dimensions/*/resolver.ts:631`.

## Order of work — map first, then only-additive
**Phase 0 (required, short, before any edit).** Reply with: the verified map of both targets; which pipeline is real; what the store is *for* given that compile applies edits directly; and a ranked list of the smallest changes that would make each target honest. Include the option "delete the dead path" for the store, with what it would touch.
**Phase 1 — implement only what is additive and reversible**: new function, new test, or a completion of something with no consumer change. Anything that would (a) write to `wiki.review_candidates`, (b) delete an exported symbol, (c) change a consumer's behaviour, or (d) accept KG's ephemeral candidate output as a write path — **STOP and report options with cost, risk and a named consumer** instead of building it. KG now serves read-only ephemeral candidates (`GET /aks/v1/link-candidates/:stackId`); using them is allowed only if the wiki side stays a *proposal*, never a write.

## MUST NOT touch
`db/schema.sql` and any migration; `BLOCKING_DIMENSIONS`; any MCP tool description, schema or refusal string; `eslint-baseline.json`; `vitest.config.ts`; `docs/`; and anything KG-side.

## Tracking and verification
Create `odd/tasks/wiki-link-candidates-store.md` before the first source write: header; `## Specs` with numbered `S#` quoting the two targets and the no-contradiction/no-HIGH rule; `## Tasks`; `## Log` with L1 = this instruction verbatim.
Per touched file: colocated tests, and **name any touched module that has no test**. Plus `pnpm run build`, `tsc --noEmit`, `typecheck:tests`, `pnpm run lint` (stays red at exactly `host/api-resolutions.test.ts` and `test/services/preview-readonly.test.ts`, gaining nothing), `fallow:ci` and the non-vacuous `fallow audit --changed-since d9dc692a` since local `fallow:ci` is vacuous when `main` is HEAD. **No full suite.**
**Host guard:** read `/proc/loadavg` before each build/test batch; if 1-min > 8, bounded 60s sleeps up to 10 minutes. A prior unit breached this at 12.45; do not be the second.

## Report
Phase 0 map under 400 tokens first. Then, after Phase 1, per commit: SHA, files, lines, `S#`, exit codes, tests by name, anything you stopped on and why, `Risk:` line per commit.
```

### L2 — the Manager ruling, verbatim

```text
From Manager: Phase 0 accepted, and two of my premises were wrong in ways that change the plan: `links-axis.ts` is not a stub of anything (its own header says it measures nothing new, and it is a view over `rules.ts:89` findings), and the reader is `packages/wiki/src/compiler/resolver.ts:631`, not `dimensions/*/resolver.ts`. Record both corrections in the doc as corrections to the Manager's brief.

## Phase 1 — proceed as you proposed, exactly
Item (2) direct test of `measureBrokenWikilinks`, item (3) JSDoc on `saveStoredCandidate` recording the retirement and the no-producer fact. Nothing else.

## Ruling on item (4), the deletion: AUTHORIZED, as its own follow-up commit in this same unit
The evidence settles it — `compiler/candidates.ts:3-10` records that `writeCandidate` "has no producer any more", `compiler/index.ts:352-353` throws on any review key with "no surface promotes a held candidate … will not come back", the module is not in the barrel, and `candidate-source.ts` is its only importer. A retired capability that still ships a write API is worse than no API: it is why two separate reports described a "candidate store" that does not store.

Constraints for that commit:
- Delete `saveStoredCandidate`, `insertCandidate`, and the seam's `save:` member; update the 8+ fixtures and test files you identified.
- **The read path must be proven unchanged, not assumed**: differential on `listLinkResolvablePendingSlugs` → `listCandidates` → `listStoredCandidates` and its three consumers (`linter/rules.ts:83`, `link-repair.ts:359`, `compiler/resolver.ts:631`) against the base commit in a `mktemp -d`, comparing stdout, stderr and exit code. Any difference is a regression: fix it and pin it.
- Keep the docstring you added in item (3) — move its content into the Log entry for this commit so the reason survives the code.
- No table DDL. `wiki.review_candidates` stays; the read half stays.
- If deleting the seam member turns out to break a consumer you did not find, **STOP and report** rather than inventing a compatibility shim.

## Item (5) — REJECTED for now, and recorded
Consuming KG's `GET /aks/v1/link-candidates/:stackId` as wiki proposals is a new cross-service surface with its own failure modes. Named follow-up, not built here. Log it as declined with that reason.

## Coverage debt, named and left
`candidate-source.ts` (no test imports it), `link-review-candidates.ts` (only indirect, via `link-review.test.ts:24`), `links-axis.ts` (only indirect, via `lint()`). After your item (2) the last one improves; list the other two in the report as pre-existing debt with the paths you checked, and do not expand scope to fix them.

Report per commit: SHA, files, lines, exit codes, the differential result for the deletion, every touched module with its test path or "none", and `Risk:` per commit. `Risk: item 3` is the right call for the deletion; do not label it none.
```

### L3 — T7-T9, the deletion commit (S2, S3)

**What the code says now.** `packages/wiki/src/dimensions/wiki/candidate-store.ts` lists, reads
and deletes; `insertCandidate`, `toInsertValues` and `saveStoredCandidate` are deleted, and the
three readers are byte-identical. `packages/wiki/src/dimensions/wiki/candidate-source.ts` no
longer declares or wires `save`. `StoreHandle` is re-derived from a SURVIVING consumer of the
same handle in this dimension (`createPageWriteSink`, whose first parameter is the same
`DatabaseHandle`), so no reader signature changes type. The module is not in
`packages/wiki/src/index.ts`, so no shipped export disappears and no `!` marker applies.

**Census, before the edit.** `grep -rn --include=*.ts -E
"saveStoredCandidate|insertCandidate|CandidateRowsSource|withCandidateSource" packages test
scripts` returned zero production callers of `saveStoredCandidate` and exactly nine test/fixture
sites that seeded rows through it: `test/dimensions/candidate-store.test.ts`,
`test/fixtures/request-stack.ts`, `test/fixtures/stack-status-fixtures.ts`,
`test/compile-candidate-seam-resolved.test.ts`, `packages/api/src/boot-review-surfaces.test.ts`,
`test/query-publication-sdk-mcp.test.ts`, `test/mcp/ambient-state-isolation.test.ts`,
`test/mcp/retired-parity-payloads.test.ts`. No file type-annotates or implements
`CandidateRowsSource` besides `candidate-source.ts` itself, so deleting the member broke no test
double. `pnpm exec tsc --noEmit` was 0 both before and after, which is the proof that no
production consumer existed outside the seam.

**Why, in the words of the JSDoc this commit retires.** The item-(3) docstring recorded that the
write half had no producer, and the retirement it cited is unchanged by its own deletion: the
file-backed half already records that a new candidate record "has no producer any more"
(`packages/wiki/src/compiler/candidates.ts:3-10`), and the promotion surface throws rather than
invent one — a compile carrying the old `review` option fails because "no surface promotes a
held candidate" (`packages/wiki/src/compiler/index.ts:352-353`). A retired capability that still
ships a write API is worse than no API: it is why two separate reports described a "candidate
store" that does not store. The read half stays because the queue is genuinely consumed (see
S3), and restoring a producer is a DESIGN decision — what may create a candidate and what
promotes it — never a caller added back near the store.

**The read path, proven unchanged by differential (patch-swap, never a tree copy).** The seven
suites that exercise `listLinkResolvablePendingSlugs` → `listCandidates` → `source.list()` →
`listStoredCandidates` ran twice on this machine, before and after re-applying the deletion
patch (sha256 `e3395850…0970c`, re-applied and re-hashed to the same value):
`test/dimensions/candidate-store.test.ts` (the store's readers),
`test/pending-target-lint.test.ts` (`linter/rules.ts:83`),
`test/compile-request-stack-candidate-env.test.ts` (the same rule across two tenants),
`test/link-repair-morphology.test.ts` (`link-repair.ts:359`), `test/resolver.test.ts`
(`resolver.ts:631` through `resolveLinks`), `test/compile-candidate-seam-resolved.test.ts` (the
seam's row read) and `test/dimensions/resolver-from-rows.test.ts` (the resolver reading rows).
Result: **exit 0 → 0, 7 files → 7 files, 40 → 39 tests, zero failures both sides, and the exact
set of test names identical except one** — `replaces a candidate with the same id instead of
duplicating`, deleted under rule (a) because the behaviour it proved (the upsert) no longer
exists. No read-path test changed verdict.

**Row parity of the reseeding fixture.** `test/fixtures/candidate-rows.ts` inserts the same 25
columns in the same order as the retired `insertCandidate`, with the same casts (7 `::jsonb`, 1
`::text[]`, 1 `::timestamptz`), the same absent→NULL mapping (`value === undefined ? null :
JSON.stringify(value)`), the same defaults (`targetDirectory ?? "concepts"`,
`expectTargetAbsent === true`, `contradicted ?? null`), and the same tenant binding
(`select set_config('app.stack_id', …, true)` inside the same transaction the table's
`tenant_isolation` policy requires). The one intentional difference is the `on conflict (stack_id,
candidate_id) do update set …` arm: seeding is insert-only, because the store has no write to
reconcile with and no fixture seeds a duplicate id for one Stack.

**Item (5) — DECLINED.** Consuming KG's `GET /aks/v1/link-candidates/:stackId` as wiki proposals
is a new cross-service surface with its own failure modes. Named follow-up, not built here.

**Coverage debt, named and left (pre-existing, NOT fixed).**
`packages/wiki/src/dimensions/wiki/candidate-source.ts` — no test imports it, so the seam's
`list`/`get`/`remove` wiring is only exercised through its callers
(`packages/wiki/src/compiler/candidates.ts:104,148`,
`packages/wiki/src/compiler/candidate-read.ts:212,473,537`).
`packages/wiki/src/compiler/link-review-candidates.ts` — before this unit it was covered only
indirectly by `test/compiler/link-review.test.ts:24`; `test/compiler/link-review-candidates.test.ts`
(commit `4f4b1eb2`) now calls `collectCandidates` directly. `links-axis.ts` left the same debt in
`4f4b1eb2`.

**Gate state for this commit.** `pnpm exec tsc --noEmit` 0, `pnpm run typecheck:tests` 0,
`pnpm run build` 0, `pnpm run fallow:ci` 0, `pnpm exec fallow audit --changed-since d9dc692a` 0
("No issues in 14 changed files"), focused vitest 13 files / 84 tests 0. `pnpm run lint` stays red
at exactly the two pre-existing files (`packages/api/src/host/api-resolutions.test.ts`,
`test/services/preview-readonly.test.ts`) and gains no new violation; it also reports that the
`max-lines-per-function` allowance for `candidate-store.ts` went from 2 to 0, which is a
REDUCTION only `pnpm run lint:update` can record — `eslint-baseline.json` is out of this unit's
scope, so it is reported rather than edited.

`Risk: item 3` — deleting `saveStoredCandidate` and the seam's `save:` member removes a
contract that any unexamined caller could have consumed; the census, the 0-error `tsc` before
and after, and the seven-suite differential are what hold that removal safe.

**Named follow-up — stale lint allowance, NOT executed.** The `max-lines-per-function` allowance for `packages/wiki/src/dimensions/wiki/candidate-store.ts` is now stale: the violations it covers decreased 2 -> 0, so it is a reduction the lint ratchet will accept, but clearing it requires `pnpm run lint:update`, which writes `eslint-baseline.json` and is out of bounds for this unit — recorded as a named follow-up, not executed.
