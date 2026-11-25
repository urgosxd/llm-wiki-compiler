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

- T1 — Create this feature document (header, S1-S5, tasks, L1 verbatim) — S1-S5 — inline — commit pending
- T2 — Direct test of `measureBrokenWikilinks` (the A4 view), no production change — S1 — inline — commit pending
- T3 — Direct test of `collectCandidates` (the real generator), no production change — S1 — inline — commit pending
- T4 — Retirement JSDoc on `saveStoredCandidate`; comment only — S2 — inline — commit pending
- T5 — Verification batch (focused vitest, tsc, typecheck:tests, build, lint, fallow:ci, fallow audit) — S5 — inline — commit pending
- T6 — Commit the work unit on `feat/wiki-link-candidates-store` — S1-S5 — inline — commit pending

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
