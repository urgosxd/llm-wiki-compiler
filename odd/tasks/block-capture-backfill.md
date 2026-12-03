# Capture the blocks documents already have

A deterministic, provider-free, offline **backfill** that captures fenced blocks for every
`wiki.source_documents` row whose `fenced_blocks_captured_at IS NULL`, by reusing the **existing**
`captureSourceBlocks`. Capture today runs only on the save path, so every pre-existing document has no
blocks and a NULL marker, and the read surfaces correctly report NOT VERIFIED.

Recon was read-only; no source, test, migration or doc was written to produce this document.

## Specs

**S1** The backfill is deterministic and provider-free: no model call of any kind, no credentials
required, no import from `llmwiki-kg`. It iterates `wiki.source_documents` where
`fenced_blocks_captured_at IS NULL`.

**S2** It reuses the existing `captureSourceBlocks` for extraction. It does not reimplement extraction,
does not touch the planner, and does not touch the store's write path.

**S3** One transaction per source, reusing the existing `SELECT ... FOR UPDATE` discipline: inside the
transaction, lock the source row and re-check `fenced_blocks_captured_at IS NULL` before capturing, so
two concurrent runs cannot both capture the same source.

**S4** The body passed to `captureSourceBlocks` is the SAME frontmatter-stripped body the save path
passes (`parseFrontmatterStatus(document.document).body` at `source-documents-store.ts:314`, or the
identical helper), so the backfill and the save path produce identical rows for identical input. Proven
by test.

**S5** `wiki.source_documents.content` is never modified: bytes stay identical.

**S6** The marker is set on completion, so a source with no fences ends as a MEASURED ZERO (marker set,
zero rows), never NULL. `null` = not captured yet; set-with-zero-rows = measured zero.

**S7** Idempotent: a second run captures nothing and reports zero work. The run reports these six
figures, and the script's **last line is machine-parseable**:

```
sources considered · sources captured · blocks written · sources still UNVERIFIED after the run
blocks skipped as already-present · removals recorded
```

## Tasks

| ID | S# | Task | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1, S2 | The runnable core of `scripts/block-capture-backfill.ts`: deterministic selection ordered by `stack_id, source_identity` over rows whose marker is NULL, extraction delegated to the existing `captureSourceBlocks`, no model and no `llmwiki-kg` import | worker | — |
| T2 | S3, S5 | One transaction per source: bind the tenant, `SELECT ... FOR UPDATE` the source row, re-check the marker inside that transaction, capture on the same handle; `wiki.source_documents.content` is read and never written | worker | — |
| T3 | S4, S6 | The body handed to the capture is the save path's `parseFrontmatterStatus(content).body`, so identical input yields identical rows; the marker is stamped by completion, so a fence-free source is a measured zero | worker | — |
| T4 | S7 | The six figures, the single parseable last line, per-source failure isolation and the exit code; a second run captures nothing and reports zero work | worker | — |

## Log

**L1 — the Manager's assignment, verbatim.**

~~~markdown
## Why this matters now, stated so you do not treat it as optional polish
**Capture runs only on the save path** (`source-documents-store.ts:311`). **Every document already in the database has no blocks and a NULL marker**, which the read surfaces correctly as **NOT VERIFIED** -- honest, but the feature does nothing for history. **The goal is that a user retrieving a block gets it complete; that must be true for documents ingested before today, or the feature only works forward.**

## What to build
**A deterministic, provider-free backfill** that captures blocks for every source whose `fenced_blocks_captured_at IS NULL`, reusing **the existing `captureSourceBlocks`** -- do not reimplement extraction, do not call any model, do not import from `llmwiki-kg`.
```
iterate wiki.source_documents where fenced_blocks_captured_at IS NULL
one transaction per source (or per batch with a stated size), same SELECT ... FOR UPDATE discipline
pass the SAME body the save path passes -- the frontmatter-stripped body, so the backfill and
  the save path produce identical rows for identical input. Prove that in a test.
never touch wiki.source_documents.content -- bytes must stay identical
set the marker on completion, so a source with no fences ends as a MEASURED ZERO, not NULL
idempotent: a second run captures nothing and reports zero work
```
**Entry point: a script under `scripts/`, runnable directly and offline. There is no CLI in this product -- do not add a command, do not add a flag to an existing surface.**

## The two-way figures, because a store that quietly shrinks cannot be trusted
**The script must report, and its last line must be parseable:**
```
sources considered · sources captured · blocks written · sources still UNVERIFIED after the run
blocks skipped as already-present · removals recorded
```
**`still UNVERIFIED` is the figure that matters:** if it is non-zero after a clean run, the run did not finish, and a zero that cannot be told from 'never ran' is the defect we have fixed three times today.

## RED first, and it must be the historical case
**Write the test that fails on `220410a1`**: a source row inserted **directly through SQL** (never through `saveSourceDocument`, so no capture ever ran) with a fenced block in its content -- assert its blocks are absent and its marker is NULL; run the backfill; assert the block exists, the marker is set, and `content` is byte-identical to what was inserted. **Paste that RED verbatim.**
Then the second test: **a source with no fences** -- after the backfill, zero blocks AND the marker set (**measured zero**, never NULL).
Then idempotency: **a second run reports zero captured and writes no rows.**

## Bounds
```
no model call of any kind -- the backfill must run with no credentials present
no change to extraction, the planner, the store's write path, or any existing table
no schema change -- fenced_blocks_captured_at already exists
no doc edits: docs are FROZEN by the human's word. If a doc change seems needed, STOP and report.
no --no-verify, no amend, no rebase, no push, no full suite
no manager, peer or human to contact; report in ENGLISH
```
**A gate refusal on duplication YOU introduced is work to fix, not a stop. A refusal for any other cause is terminal: paste it and stop.**

## Checks
the two new tests, `pnpm exec vitest related <changed files>`, `tsc --noEmit`, `typecheck:tests`. Report counts. **Say whether any existing test needed editing -- the answer must be none.**

## Report
Verbatim RED. The script's path and how it is invoked. The literal last-line figures from a real run on a scratch database with at least one fenced source, one unfenced source, and one source that already had blocks. Proof `content` is byte-identical before and after (the check you ran, and its output). Idempotency result. Whether existing tests needed editing. Anything `unknown`. Risk line.
~~~

**L2 — the write thread, and what each check observed.** Base `220410a1`; nothing committed (the Manager's
order), so every task row above still reads `—` in the commit column.

*Surfaces touched, and nothing else:* `scripts/block-capture-backfill.ts` (new, 504 raw / 228 effective
lines), `test/dimensions/block-capture-backfill.test.ts` (new, 248 / 157), and
`test/fixtures/block-capture-backfill-harness.ts` (new, 168 / 69). No existing test, fixture, source or
doc was edited — the required answer, and `git status --short` lists exactly those four paths.

*Why the fixture exists, and why it is a second one.* `fenced-blocks-store-harness.ts` is pinned to ONE
identity (`SOURCE`) and its readers take no identity argument; S4 compares TWO sources holding the same
document, so no reader there can express the case. Widening it was unavailable (no existing fixture may be
edited), so a sibling parameterized on the identity is the only path that does not duplicate five raw
`select`s inline across the cases.

*Why the suite is `test/dimensions/` and not `scripts/`.* The nearest convention is co-location
(`scripts/link-candidates-db.test.ts`), and it does not apply: this suite needs a real migrated Postgres
and the dimension fixtures, which is what `test/dimensions/` is for. The public surface it asserts is
`backfillBlockCapture` and the figures it reports, never an internal shape.

**RED, verbatim, against the no-op core** (`pnpm exec vitest run test/dimensions/block-capture-backfill.test.ts`):

~~~
× the fenced-block backfill > captures the blocks of a source that predates capture (S1-S5) 38ms
     → expected [] to deeply equal [ { …(6) } ]

 FAIL  test/dimensions/block-capture-backfill.test.ts > the fenced-block backfill > captures the blocks of a source that predates capture (S1-S5)
AssertionError: expected [] to deeply equal [ { …(6) } ]

- Expected
+ Received

- [
-   {
-     "block": "```js
- const answer = 42;
- ```",
-     "content_hash": "4d581a7ffc61cbd5142dec98a33090e503ad3ddb6f37c3a3d1b03d9f87aeab78",
-     "kind": "code",
-     "lang": "js",
-     "occurrence": 1,
-     "position": 6,
-   },
- ]
+ []

 ❯ test/dimensions/block-capture-backfill.test.ts:50:50
 Test Files  1 failed (1)
      Tests  1 failed (1)
~~~

**GREEN, after the implementation** — the suite now holds six cases: the historical source (S1-S5), the
identical-rows comparison against `saveSourceDocument` (S4), the measured zero (S6), the second run (S7),
two overlapping runs over one source (S3), and the report's shape including its parseable last line (S7).

- `pnpm exec vitest run test/dimensions/block-capture-backfill.test.ts` → `Tests 6 passed (6)`.
- `pnpm exec vitest related scripts/block-capture-backfill.ts test/dimensions/block-capture-backfill.test.ts test/fixtures/block-capture-backfill-harness.ts` → `Test Files 1 passed (1)`, `Tests 6 passed (6)`, exit 0.
- `pnpm exec tsc --noEmit` → exit 0.
- `pnpm run typecheck:tests` → `2271 files checked; 234 baseline diagnostics in 85 files; no regression.` exit 0.
- `pnpm run fallow:ci` → `0 dead-code, 0 complexity, 0 duplication introduced … verdict pass`, exit 0. The first attempt refused with THREE unused exports of mine (`figuresLine`, `renderBackfillReport`, `exitCodeFor`); the fix was not a suppression — the renderer now emits the figures line as its LAST element and the suite consumes `renderBackfillReport` and `exitCodeFor`, so the refusal was work this task owned.
- `pnpm run lint` → exit 1 on TWO findings in files this task did not touch,
  `packages/wiki/src/utils/fenced-blocks-store.test.ts:63` and
  `packages/wiki/src/utils/fenced-blocks.test.ts:230` (`max-lines-per-function`, "no frozen allowance in
  this file"). The same command was run against the base commit extracted with `git archive 220410a1`
  into `/tmp/backfill-base-hLW0` and reports the SAME two findings and exit 1, so the refusal predates this
  task (commit `220410a1` landed those test files without refreshing `eslint-baseline.json`). Both the
  baseline and the two test files sit outside this task's allowed edit surfaces, so it is reported, not
  patched. This task's own third finding (`test/dimensions/block-capture-backfill.test.ts:70`, a 98-line
  `describe` callback) was fixed by naming each case and registering it, and no longer appears.

**The real run, on a throwaway database, not a test.** Invocation:
`AKS_DATABASE_URL=<suite url> pnpm exec tsx scripts/block-capture-backfill.ts`. The database was created by
`createSuiteDatabase` (`packages/llmwiki-kg/ts/src/testing/per-run-database.ts`) on the documented local
server, holding one Stack and three sources: a fenced document inserted by raw SQL with no capture, an
unfenced document inserted the same way, and a document written by `saveSourceDocument` so it already had
its block and its marker.

~~~
Fenced-block capture backfill
  sources considered:                 2
  sources captured:                   2
  blocks written:                     1
  sources still UNVERIFIED after run: 0
  blocks skipped as already-present:  0
  removals recorded:                  0
  failures: none
block-capture-backfill considered=2 captured=2 written=1 unverified=0 skipped_already_present=0 removals=0
~~~

Exit code `0`. The already-captured source is not in `considered` because the selection is the marker
predicate, and `skipped as already-present` counts the block rows held by a source this run skipped under
the lock -- the concurrent case -- so it is 0 on a run whose selections all needed work.

Second run, same command, same database: `considered=0 captured=0 written=0 unverified=0
skipped_already_present=0 removals=0`, exit 0, and the block rows are the ones the first run left.

**S5's proof, as the check actually run.** Before the first run, each source's content hash and marker were
recorded in one query: `encode(sha256(convert_to(content, 'UTF8')), 'hex')` beside the marker. After both
runs the same query was re-run and the six values compared:

~~~
before: ["scratch://fenced 842ebf70b7c41397302bce6d127837ba8397cf18ce9b2394ecaade52ffafaa11","scratch://saved 2bcf5f0f37b5baa47a881ad092e4c9123356cc7a3b2877b63ce5c8c548f55017","scratch://unfenced 62dc5c4545bbe3e58940286bed1c2c180abf72d3dbffb9b116cbca177a0e0eca"]
after:  ["scratch://fenced 842ebf70b7c41397302bce6d127837ba8397cf18ce9b2394ecaade52ffafaa11","scratch://saved 2bcf5f0f37b5baa47a881ad092e4c9123356cc7a3b2877b63ce5c8c548f55017","scratch://unfenced 62dc5c4545bbe3e58940286bed1c2c180abf72d3dbffb9b116cbca177a0e0eca"]
content sha256 identical before vs after: true
~~~

and the markers moved exactly where S6 says they must: `fenced` NULL → set with 1 block, `unfenced` NULL →
set with 0 blocks, `saved` untouched.

**Recorded deviations, stated rather than absorbed.** (a) This worktree had no `node_modules`; the first
`pnpm exec` performed pnpm's implicit install (593 packages reused from the store, 0 downloaded) and the
`prepare` hook ran. `pnpm-lock.yaml` is unchanged and `git status --short` lists none of it. (b) The
Postgres the suite and the run used is testcontainers' (`pgvector/pgvector:pg16`, started per run by
`test/global-setup.ts`) for the suite, and the local `llmwiki-kg-db-1` container on port 5434 (started for
this run) for the throwaway-database run. (c) Scratch left outside the worktree for the parent to remove:
`/tmp/backfill-base-hLW0`, `/tmp/backfill-scratch-P3Ex`, `/tmp/backfill-scratch-state.*`,
`/tmp/backfill-run1.txt`, `/tmp/backfill-run2.txt`, and the throwaway database
`llmwiki_suite_mx7ty59n_1199562_3627e6ec` on port 5434 (the fixture's own reaper collects it after 30
minutes).

**L3 — two corrections from the independent verifier, and the mutation experiment they demanded.** Same
branch, same worktree, still nothing committed. `S1`-`S7` were confirmed passing as delivered; the verifier
then proved two DEFECTS in the delivered artifacts, and only those two were fixed.

*Fix 1 — `S3` was pinned by construction only.* The verifier deleted `for update`
(`scripts/block-capture-backfill.ts:326`) and the in-transaction re-check (`:290`) and **all six tests still
passed**, because the plan is idempotent: a second run that reaches the source without the lock finds the
live row, plans no write, and leaves one block row, one written block and no failure. The rule was in the
code and in no assertion. So the overlap case (`test/dimensions/block-capture-backfill.test.ts`,
`concurrentCase`) now asserts on the **reported figures**, order-independently: both runs report
`sourcesConsidered: 1`, exactly one reports `sourcesCaptured: 1`, the other reports `sourcesCaptured: 0` with
`blocksSkippedAsAlreadyPresent: 1`. The row, marker and failure assertions stay as the backstop.

*The first version of that fix was itself racy, and was caught by its own check.* Adding
`expect(reports.map(r => r.sourcesConsidered)).toEqual([1, 1])` to two runs started in the same tick is a
hope, not an overlap: the losing run's selection can land after the winner commits, it then considers NO
source, and the case asserts over one run. Observed once in `vitest related`:

~~~
AssertionError: expected [ 1, +0 ] to deeply equal [ 1, 1 ]
 FAIL  test/dimensions/block-capture-backfill.test.ts > the fenced-block backfill > never captures one source twice when two runs overlap (S3)
 ❯ concurrentCase test/dimensions/block-capture-backfill.test.ts:209:63
~~~

So the case now ARRANGES the overlap instead of racing it: it holds the source's row lock itself (tenant
bound first, because `wiki.source_documents` is under a tenant policy), starts both runs against that lock,
and releases it only when the SERVER reports both runs blocked on a lock (`pg_stat_activity`,
`wait_event_type = 'Lock'`; recursive poll, 20 ms interval, 5 s budget, timeout THROWS rather than
degrading). Selection happens before the lock and neither run can commit while the test holds it, so "both
considered it, exactly one captured it" is a fact at release time. Three consecutive runs: `6 passed (6)`.

*The mutation proof, in the order the Manager asked.* (a) With the new assertions: `Tests 6 passed (6)`.
(b) `sha256` of the script recorded first — `918fd3cddfbc020c9a6e9d0d5033c7a16a31282c6f93d674481c907c2cb20680` —
then `for update` and the re-check deleted (`grep -c "for update"` → `0`), suite run:

~~~
 × the fenced-block backfill > never captures one source twice when two runs overlap (S3) 78ms
     → expected [ Array(2) ] to have a length of 1 but got 2

 FAIL  test/dimensions/block-capture-backfill.test.ts > the fenced-block backfill > never captures one source twice when two runs overlap (S3)
AssertionError: expected [ Array(2) ] to have a length of 1 but got 2

- Expected
+ Received

- 1
+ 2

 ❯ concurrentCase test/dimensions/block-capture-backfill.test.ts:345:23
    345|     expect(capturers).toHaveLength(1);
 Test Files  1 failed (1)
      Tests  1 failed | 5 passed (6)
~~~

Both runs report `sourcesCaptured: 1` with the lock deleted: the mutant the verifier built is now caught, on
both of two mutant runs. (c) Restored from the pre-mutation copy: `Tests 6 passed (6)`. (d) Byte-exact
restore: the restored file's `sha256` is `918fd3cddfbc020c9a6e9d0d5033c7a16a31282c6f93d674481c907c2cb20680`,
identical to the hash recorded before the mutation, and `diff -u <copy> scripts/block-capture-backfill.ts`
prints nothing (exit 0). `for update` is back at line 326 and the re-check at line 290.

*Fix 2 — the summary label had drifted from `S7`.* `S7` says `sources still UNVERIFIED after the run`; the
summary printed `after run`. The label now prints the spec's wording exactly, and the report-shape test's
`toContain` moves with it. The machine-parseable last line is untouched — same six keys, same order, same
`key=value` shape — and its verbatim pin still holds.

*The corrected run, printed.* Scratch database on the local server (port 5434) holding one Stack whose only
source was a fenced document inserted by raw SQL with no capture, after the throwaway database from L2 was
reused for it:

~~~
Fenced-block capture backfill
  sources considered:                 1
  sources captured:                   1
  blocks written:                     1
  sources still UNVERIFIED after the run: 0
  blocks skipped as already-present:  0
  removals recorded:                  0
  failures: none
block-capture-backfill considered=1 captured=1 written=1 unverified=0 skipped_already_present=0 removals=0
~~~

Exit code `0`.

*Checks re-run for these two corrections.* `vitest run test/dimensions/block-capture-backfill.test.ts` →
`Tests 6 passed (6)` (and again across three consecutive runs). `vitest related
scripts/block-capture-backfill.ts test/dimensions/block-capture-backfill.test.ts
test/fixtures/block-capture-backfill-harness.ts` → `Test Files 1 passed (1)`, `Tests 6 passed (6)`, exit 0.
`tsc --noEmit` → exit 0. `node scripts/typecheck-tests.ts` (`pnpm run typecheck:tests`) → `2271 files
checked; 234 baseline diagnostics in 85 files; no regression`, exit 0. `eslint scripts/block-capture-backfill.ts
test/dimensions/block-capture-backfill.test.ts` → exit 0, no finding, so the new lock-gate helpers add none.
`pnpm run lint` was NOT run as a gate: it is red on `packages/wiki/src/utils/fenced-blocks-store.test.ts:63`
and `packages/wiki/src/utils/fenced-blocks.test.ts:230`, inherited from the parent branch and recorded in L2.
No existing test or fixture was edited — `git status --short` lists the four new paths and no modification.

*Cleanup done here:* `/tmp/verify-backfill-scratch-path.txt`, `/tmp/verify-backfill-CBOQTY`,
`/tmp/backfill-base-hLW0`, `/tmp/backfill-scratch-P3Ex`, `/tmp/backfill-scratch-state.{url,stack,before}`,
`/tmp/backfill-run1.txt`, `/tmp/backfill-run2.txt` removed; container `verify-backfill-pg-1229514` removed;
the throwaway suite database on port 5434 dropped (after the run above, which reused it). The shared local
server `llmwiki-kg-db-1` was left running, and this correction's own scratch
(`/tmp/fix-verify-script-original.ts`, `/tmp/fix-verify-script-hash-before.txt`,
`/tmp/fix-verify-typecheck-tests.txt`, the `lockprobe` database) was removed too.
