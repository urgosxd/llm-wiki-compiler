# The fifth freshness state — a page with no owning source

Branch `feat/unowned-page-state`. An ownerless page stops being unclassifiable: freshness publishes a value for the `owners.length === 0` case, that value is counted separately on every count surface, and retrieval is MEASURED to return the same pages before and after.
Every S below quotes the Manager verbatim; the Log carries the assignment verbatim, the pre-change evidence, and the Manager's amendment.

## Specs

**S1 — a published classifier value for zero owners, taken from the enum, not invented.** Open the axis's published value list first and report what it contains. Then either reuse the true word it already has, or add the minimum new one — `unowned` is my candidate, not an instruction. **A new value outside the existing vocabulary is a dialect, not a state.** Report the name and quote the enum before and after. The `owners.length === 0` short-circuit stops returning `unverified`; the retraction path, stale path and orphan path keep their current precedence — say in one line where the new branch sits in the order and why.

**The state's meaning is "no owning source recorded in the snapshot", not "never owned" as a fact about history.** `removeSourceFrom` deletes the source key, so the snapshot carries no record of a retracted owner; the published docstring and the contract text must state that limit in the same breath as the value. A published value that implies more history than the data holds is the same defect as a false contract sentence.

**S2 — counted separately wherever a page count is published.** Never summed into orphaned or archived, and never into a total that already includes them. Do a **census and its complement**: enumerate every place a page count is published (payloads, MCP answers, HTTP responses, SDK types, log lines, summaries, viewer fields), and for each one either count the new state or write it down as a **named gap with the surface and the reason**. An enumeration listing only what you already found is not an enumeration — this repo has silently trimmed a field at three separate projection sites in the last day.

**S3 — absent versus zero, everywhere.** `unowned: null` means "this axis was not computed"; `unowned: 0` means "it was computed and there are none". **Never `null` where a `0` is meant, never an omitted key where a `0` is meant, and never a `0` standing in for "not measured".** This is the exact defect fixed one hour ago in the block store; do not reintroduce it in a new field.

**S4 — published, not enforced. Nothing becomes hidden.** Do not add, remove or widen a filter, a guard, a WHERE clause or a retrieval predicate. A page that appeared in a response before this change appears in the same response after it. A state that hides content by existing is a delete wearing a state's name.

**S5 — the two pins the instruction names.**
- (a) A page with **zero owning sources** classifies as the new state.
- (b) A page whose owner **was retracted** does **NOT** get the new state. **Find the retraction path, name it with `path:line`, and pin the value it actually returns.** A pin that only asserts "not the new state" is satisfied by a bug returning anything else — so it asserts both the negative and the positive.

**S5(c) — enumerate every code path that retracts or removes a source, and for each one state whether `removeRetractedSourcePages`/`removalForOrphan` runs before or after `removeSource`, with `path:line`.** Two acceptable outcomes: **No path exists** that leaves an exclusively-owned page behind → the limitation is closed by measurement, and say so with the enumeration as evidence. **A path exists** → do not fix it here (out of scope, and it would change retrieval behaviour under S4 by leaving pages around). **Name it as a gap with the surface and the path**, and the published docstring carries the limitation.

**S6 — the third pin, which is what makes S4 honest, and which I am adding:** the number of pages a retrieval returns for a fixed query is **identical** before and after the change, on a stack containing ownerless pages. Measure it on the pre-change tree and again on the post-change tree and paste both numbers. **"It does not change retrieval behaviour" is not declared here, it is measured.** Without this pin a filter that sneaks in hides the content and every other pin stays green.

**S7 — the corpus figure is reproduced or refused.** Report the ownerless and total page counts on a scratch stack you create, and how you counted them. If you cannot reproduce 488/619, say so and give your own numbers — **a figure inherited from another session is not a measurement.**

## Environment and rules

- One vitest at a time: `pgrep -af '[v]itest'` must print nothing immediately before **every** run (the bracket stops it matching itself). A second concurrent run shares `.llmwiki/test-database.json` and manufactures a false red.
- **Do not run the full suite.** Targeted tests plus `vitest related` on touched files only. The Manager runs the gate of record on the merged tree.
- **A preflight recipe correction you should know:** `docker ps | grep pgvector` and `--filter ancestor=pgvector/pgvector:pg16` both return **false negatives on this host** (the image carries no repo tag). Use `--filter name=` or `docker inspect`. And know that the test harness provisions **its own** container on a random port and refuses to adopt a foreign server — `llmwiki-kg-db-1` on 5434 is not what the suite uses.
- Test-first per S#: paste RED verbatim before the fix. A test that passes before and after is not the RED; say so per case, as the last two units did.
- **Commit authorization granted.** One commit per task, Conventional Commit, tests and docs with the behaviour. No `--no-verify`, no amend, no rebase, no push, no force. `git status --short` empty at the end.
- Files under 400 effective lines, functions and tests under 40, no `any`, `pnpm run lint` and `pnpm exec tsc --noEmit` clean.
- English throughout.

## Tasks

- T1 — Baseline measurement: ownerless/total pages and pre-change retrieval count (S6, S7) — route: worker — commit: n/a (measurement folded into L8)
- T2 — Classify a page with no owning source as the new state (S1, S3) — route: worker — commit: 3104004d
- T3 — Pin the retraction path's actual value (S5b) and enumerate every retract/remove path (S5c) — route: worker — commit: dd946401 (goldens half: `9d68c171`)
- T4 — Publish the count separately on every count surface (S2, S3) — route: worker — commit: 8ee0ac7d
- T4b — Carry the count through the two thin re-projections that re-list the count keys, so the wire stops trimming it (`/api/pages`, `/api/health`) (S2, S3) — route: worker — commit: 7a51324b
- T5 — Retrieval-invariance pin and post-change measurement (S4, S6) — route: worker — commit: 83717b9b
- T6 — Docs and gates (S1-S7) — route: worker — commit: 598dd64c
- T7 — Record the S7 measurement and close the ledger, then fix the three stale comments and pin the census against a per-page recompute (S7) — route: worker — commit: 3213b9dd (measurement and ledger), b6255e47 (three stale comments and the census pin)
- Note — S5(b) case 1 (exclusively-owned page) is NOT OBSERVABLE: the page is removed before classification (compiler/orphan.ts:145 -> removalForOrphan), so it is not a pin. It is covered by S4 and by S6's retrieval-count pin.

## Log

L1 — the assignment, verbatim:

```markdown
# Implement the fifth freshness state: a page with no owning source

Today `if (owners.length === 0) return "unverified"` (`packages/wiki/src/freshness/index.ts:47`) makes an ownerless page **invisible to every axis at once**: not orphaned, not stale, not verified. That is a page with no state. Measured on the corpus this came from: **488 of 619 pages**.

The human has decided this gets implemented. It is **published, not enforced**.

## Specs

**S1 — a published classifier value for zero owners, taken from the enum, not invented.** Open the axis's published value list first and report what it contains. Then either reuse the true word it already has, or add the minimum new one — `unowned` is my candidate, not an instruction. **A new value outside the existing vocabulary is a dialect, not a state.** Report the name and quote the enum before and after. The `owners.length === 0` short-circuit stops returning `unverified`; the retraction path, stale path and orphan path keep their current precedence — say in one line where the new branch sits in the order and why.

**S2 — counted separately wherever a page count is published.** Never summed into orphaned or archived, and never into a total that already includes them. Do a **census and its complement**: enumerate every place a page count is published (payloads, MCP answers, HTTP responses, SDK types, log lines, summaries, viewer fields), and for each one either count the new state or write it down as a **named gap with the surface and the reason**. An enumeration listing only what you already found is not an enumeration — this repo has silently trimmed a field at three separate projection sites in the last day.

**S3 — absent versus zero, everywhere.** `unowned: null` means "this axis was not computed"; `unowned: 0` means "it was computed and there are none". **Never `null` where a `0` is meant, never an omitted key where a `0` is meant, and never a `0` standing in for "not measured".** This is the exact defect fixed one hour ago in the block store; do not reintroduce it in a new field.

**S4 — published, not enforced. Nothing becomes hidden.** Do not add, remove or widen a filter, a guard, a WHERE clause or a retrieval predicate. A page that appeared in a response before this change appears in the same response after it. A state that hides content by existing is a delete wearing a state's name.

**S5 — the two pins the instruction names.**
- (a) A page with **zero owning sources** classifies as the new state.
- (b) A page whose owner **was retracted** does **NOT** get the new state. **Find the retraction path, name it with `path:line`, and pin the value it actually returns.** A pin that only asserts "not the new state" is satisfied by a bug returning anything else — so it asserts both the negative and the positive.

**S6 — the third pin, which is what makes S4 honest, and which I am adding:** the number of pages a retrieval returns for a fixed query is **identical** before and after the change, on a stack containing ownerless pages. Measure it on the pre-change tree and again on the post-change tree and paste both numbers. **"It does not change retrieval behaviour" is not declared here, it is measured.** Without this pin a filter that sneaks in hides the content and every other pin stays green.

**S7 — the corpus figure is reproduced or refused.** Report the ownerless and total page counts on a scratch stack you create, and how you counted them. If you cannot reproduce 488/619, say so and give your own numbers — **a figure inherited from another session is not a measurement.**

## Environment and rules

- One vitest at a time: `pgrep -af '[v]itest'` must print nothing immediately before **every** run (the bracket stops it matching itself). A second concurrent run shares `.llmwiki/test-database.json` and manufactures a false red.
- **Do not run the full suite.** Targeted tests plus `vitest related` on touched files only. The Manager runs the gate of record on the merged tree.
- **A preflight recipe correction you should know:** `docker ps | grep pgvector` and `--filter ancestor=pgvector/pgvector:pg16` both return **false negatives on this host** (the image carries no repo tag). Use `--filter name=` or `docker inspect`. And know that the test harness provisions **its own** container on a random port and refuses to adopt a foreign server — `llmwiki-kg-db-1` on 5434 is not what the suite uses.
- Test-first per S#: paste RED verbatim before the fix. A test that passes before and after is not the RED; say so per case, as the last two units did.
- **Commit authorization granted.** One commit per task, Conventional Commit, tests and docs with the behaviour. No `--no-verify`, no amend, no rebase, no push, no force. `git status --short` empty at the end.
- Files under 400 effective lines, functions and tests under 40, no `any`, `pnpm run lint` and `pnpm exec tsc --noEmit` clean.
- English throughout.

## Report back

The enum's name before and after; where the new branch sits in the classification order; every surface that publishes the count (counted or named as a gap); the RED/GREEN per S#; **the two retrieval counts from S6**; the scratch-stack numbers from S7; both pin results from S5 including what a retracted page actually returns; your run counts; and the commits.
```

L2 — grounded evidence, pre-change tree (`d64cb060`), verified before any source change:

- Published vocabulary BEFORE (packages/wiki/src/freshness/types.ts:9, and a second published copy at :93): `export type FreshnessStatus = "fresh" | "stale" | "orphaned" | "unverified";`
- The short-circuit is packages/wiki/src/freshness/index.ts:47: `if (owners.length === 0) return "unverified";`
- Retraction path: packages/wiki/src/compiler/orphan.ts:145 `removeRetractedSourcePages` removes exclusively-owned pages, then calls `draft.removeSource(retractedIdentity)`; `removeSourceFrom` (packages/wiki/src/utils/state.ts:273-274) does `delete state.sources[sourceFile]`.
- `FreshnessSnapshot` = `{ stateStatus, sources }` (types.ts:36-38); `SourceFreshness` = `{ recordedHash, currentHash, exists, concepts }` (types.ts:17-21). No field distinguishes "never owned" from "owner retracted".
- `orphaned: true` frontmatter has exactly one writer: packages/wiki/src/compiler/orphan.ts:526.
- Count surfaces found so far: packages/wiki/src/viewer/types.ts:167-174 (`ViewerCounts`: concepts, sourceFiles, pendingReviews, compiledSources, stale, orphaned — no unverified bucket) and packages/wiki/src/viewer/snapshot.ts:289-298 (`buildCounts`).

L3 — Manager amendment: "Case 2 in scope, case 1 out — but not as a pass... The snapshot erases the evidence that the page ever had an owner... The state's meaning narrows to 'no owning source in the snapshot'... Case 1 — out of scope, and not counted as a pin... S5(c) — new, and it is the one that decides whether the limitation is closed or shipped." Full text: S5(c) requires enumerating every code path that retracts or removes a source and stating whether removeRetractedSourcePages/removalForOrphan runs before or after removeSource, with path:line; "No path exists" closes the limitation by measurement, "a path exists" becomes a named gap and the docstring carries the limitation; an unanswered one is not acceptable because a mislabeled page looks exactly like a correct one.

L4 — T2 measurement, re-grounded in the working tree. The L2 pointer `types.ts:9` plus its "second published copy at :93" is WRONG: `types.ts` held 52 lines before this change and carries exactly ONE published copy of the value list — the type alias itself. Nothing else in the repo repeats the list as a list; the other occurrences are one prose enumeration per doc, per-status client predicates, and the frozen parity goldens. Pointers below were re-read after the change (all paths repository-relative):

- The single published value list: `packages/wiki/src/freshness/types.ts:12` before -> `:20` (array) and `:23` (type derived from it) after.
- The changed branch: `packages/wiki/src/freshness/index.ts:47` before -> `:61` after; the two guards above it sit at `:55` (unread state) and `:56` (frontmatter orphan marker).
- The evidence eraser: `packages/wiki/src/utils/state.ts:274` (`delete state.sources[sourceFile]` in `removeSourceFrom`).
- The marker writer: `packages/wiki/src/compiler/orphan.ts:526`; `draft.removeSource` runs AFTER it on the mark path (`:105`) and AFTER `removeRetractedSourcePages` on the retraction path (`:165`).

Published value list, VERBATIM — before (`packages/wiki/src/freshness/types.ts:12`):
`export type FreshnessStatus = "fresh" | "stale" | "orphaned" | "unverified";`

After (`packages/wiki/src/freshness/types.ts:20`, `:23`):
`export const FRESHNESS_STATUSES = ["fresh", "stale", "orphaned", "unverified", "unowned"] as const;`
`export type FreshnessStatus = (typeof FRESHNESS_STATUSES)[number];`

One publication, not two: the type is derived from the array, so the test's membership assertion reads the same list the compiler checks and the two cannot drift.

Order of the guards: `stateStatus !== "ok"` -> `unverified` FIRST (an axis never computed must not answer as a measured zero, S3); `frontmatter.orphaned === true` -> `orphaned` SECOND (the marker the source-deletion path writes BEFORE it deletes the source entry, so a marked page is orphaned, not unowned — S5(c)); `owners.length === 0` -> `unowned` THIRD, the only branch that reports a measured absence of owners.

Tests in `test/freshness.test.ts`, per case:

- S5(a) `unowned when the page has zero owning sources [S5a]` — THE RED, observed before the fix: `AssertionError: expected 'unverified' to be 'unowned'`, `Tests 1 failed | 16 passed (17)`.
- S3 `keeps unverified for an unread state with zero owners recorded [S3]` — NOT A RED: passes before and after by construction, because the unread guard is first.
- S5(c) `an orphaned-marked page with zero owners stays orphaned, never unowned [S5c]` — NOT A RED, a regression pin: passes before and after.
- S1/S3 `always answers a published value, never null or an absent key [S1/S3]` — NOT A RED: asserts every computed answer is a string and a member of `FRESHNESS_STATUSES`, so a `null`/undefined leak fails.

GREEN: `vitest run test/freshness.test.ts` -> `Tests 17 passed (17)`.

Copies of the value set found BY CONTENT, with surface and disposition:

- `README.md:237` prose ("Pages can be fresh, stale, orphaned, or unverified") — stale, outside T2's allowed edit surface: named gap for T6.
- `packages/wiki/src/export/types.ts:142` docstring ("`fresh`, `stale`, or `unverified` — never `orphaned`") — stale, outside T2's surface: named gap for T6, because the export now carries `unowned` for a live ownerless page.
- Client predicates and label maps, all deliberate subsets and none exhaustive: `packages/wiki/src/viewer/assets/viewer-format.js:161`, `packages/wiki/src/viewer/assets/viewer-graph.js:143`, `packages/wiki/src/viewer/assets/viewer-health.js:45` (`FRESHNESS_STATUSES` covers fresh/stale/orphaned only, so an `unowned` page is in no column there), `viewer-lists.js:29`, `viewer-rail.js:294`, `viewer-dashboard.js:353` (falls back to `unverified` when the field is absent). Named gaps for T4: a count for the new state is T4's surface, and these are presentation, not the count census.
- Frozen parity oracle: `test/parity/__golden__/sdk.exportJson.json`, `test/parity/__golden__/sdk.exportOkf.json` and `test/parity/__golden__/viewer.snapshot.json` record `unverified` for ownerless pages, so `vitest related` on T2's files reports 4 failing tests in `test/parity-default.test.ts` (three golden drifts plus the coverage-gate cascade of the same aborted captures). Outside T2's allowed edit surface.

Held in commit `3104004d`. Final counts, one run each, `pgrep -af '[v]itest'` empty immediately before each: `vitest run test/freshness.test.ts` -> `Tests 17 passed (17)`; `vitest related --run packages/wiki/src/freshness/index.ts packages/wiki/src/freshness/types.ts test/freshness.test.ts` -> `Test Files 1 failed | 228 passed (229)` / `Tests 4 failed | 1360 passed (1364)`, the 4 being `test/parity-default.test.ts` (three golden drifts and the coverage-gate cascade). `pnpm run lint` clean (no regression), `pnpm exec tsc --noEmit` clean.

L5 — T3: the parity goldens refreshed under audit (commit `9d68c171`), then the retraction path pinned (S5b cases 1-2) and the delete/retract population enumerated (S5c), held in the commit that carries this line. Everything below was re-read in the working tree; no line number is inherited.

**The regeneration mechanism, verified before use.** `test/parity/golden.ts:103` writes the golden when `UPDATE_GOLDEN` is set, and `golden.ts:101` declines when `CI` is set — `printenv CI` printed nothing in this shell, so `UPDATE_GOLDEN=1 npx vitest run test/parity-default.test.ts` was the repo's own mechanism, not a guessed one. Before regenerating, the three files were copied to `/tmp/odd-unowned/golden-before/` (sha256 `ce2bd60e…` sdk.exportJson, `5baa8a45…` sdk.exportOkf, `6980adc0…` viewer.snapshot).

**The audit.** Both `git diff` and a structural leaf-by-leaf JSON comparison (`JSON.parse` both sides, recurse, report every changed path and every added/removed key) were produced. Result: exactly THREE changed leaf paths per file, and ZERO added or removed keys anywhere.

- `test/parity/__golden__/sdk.exportJson.json` — `/pages/2/freshnessStatus`, `/pages/3/freshnessStatus`, `/pages/4/freshnessStatus`: `unverified` -> `unowned`. Those three records are `empty-edge`, `Foo Bar` and `研究` — the corpus pages whose `sources` array is empty. `pageCount: 5` is unchanged, and `alpha` (`fresh`) / `beta` (`stale`) are unchanged. No path, ordering, count or null moved.
- `test/parity/__golden__/sdk.exportOkf.json` — `/tree/concepts/Foo Bar.md`, `/tree/concepts/empty-edge.md`, `/tree/concepts/研究.md`: each written page's `freshnessStatus: unverified` -> `unowned`. Every other byte of every file in the tree, and the whole `report`, is unchanged.
- `test/parity/__golden__/viewer.snapshot.json` — `/pages/0/freshness/freshnessStatus`, `/pages/3/…`, `/pages/5/…`: same three pages, `unverified` -> `unowned`. `counts` is unchanged (`compiledSources 2, concepts 6, orphaned 1, pendingReviews 0, sourceFiles 2, stale 1` — there is still no `unowned` bucket there; that is T4's surface, not a silent trim), and the corpus's `orphan` page still reads `orphaned`.

VERDICT: accepted, per file. The only difference is the freshness state of pages with zero owning sources. Nothing else in the oracle moved. Pre-regeneration RED, for the record: `test/parity-default.test.ts` -> `Test Files 1 failed (1)` / `Tests 4 failed | 1 passed (5)`, the four being `Golden drift for surface "sdk.exportJson"`, `…"sdk.exportOkf"`, `…"viewer.snapshot"` and the coverage-gate cascade (the aborted captures). After regeneration: `Tests 5 passed (5)`.

**Retraction entry point, measured pins.** `removeRetractedSourcePages` — `packages/wiki/src/compiler/orphan.ts:137`. Its shared-slug skip is `findSharedConcepts` (`orphan.ts:152`), and it deletes the source entry at `orphan.ts:165`, after the removal batch. Tests live in `test/freshness-retraction.test.ts`.

- Case 2 (the only pinnable case, `[S5b case 2]`): the source is one of several owners, so the page survives with its remaining owner and never reaches the empty-owners branch. The literal was MEASURED, not invented: the case was first run asserting a sentinel and reported `AssertionError: expected 'fresh' to be '__MEASURE__' // Object.is equality — Received: "fresh"`. The pin is therefore `toBe("fresh")` plus `not.toBe("unowned")`, and it also asserts the page was absent from the removal batch and still holds its original bytes.
- Case 1 (`[S5b case 1]`): NOT OBSERVABLE — `removalForOrphan` (`orphan.ts:228`) removes the exclusively-owned page before any classifier runs, so no state is pinned. The case asserts the removal instead: the returned list equals `["exclusive-topic"]` and the page file is gone.
- S5(c) — a source DELETED from disk, not retracted, driven through two real `compileAndReport` passes (harness copied from `test/compile-state-via-draft.test.ts` + `useCompileProject`). The dispatch, all paths repository-relative: `reconcileDeletedSources` (`packages/wiki/src/compiler/index.ts:1479`) splits the deleted bucket on `retractedIdentitiesOf`; a non-retracted source goes to `markOrphaned` (`orphan.ts:84`), which writes `orphaned: true` (`orphan.ts:103`) BEFORE it deletes the state entry (`orphan.ts:105`). The resulting page therefore classifies `orphaned` (`freshness/index.ts:56`), never `unowned` (`:61`) — MEASURED: `AssertionError: expected 'orphaned' to be '__MEASURE_ORPHAN__' // Object.is equality — Received: "orphaned"`. The case also asserts the page actually carries `orphaned: true` on disk and that the source entry is gone, so the pin is non-vacuous.

**S5(c) enumeration — every path that retracts or removes a source, with order, `path:line`.** There is exactly ONE population of source-entry deletions, and both of its branches act on the pages FIRST:

1. Retraction branch — `removeRetractedSourcePages` (`orphan.ts:137`), called from `compiler/index.ts:1489`: exclusives removed (`orphan.ts:161`), then `draft.removeSource` (`orphan.ts:165`) -> AFTER.
2. Deletion branch — `markOrphaned` (`orphan.ts:84`), called from `compiler/index.ts:1494` for every other deleted source: exclusives marked (`orphan.ts:103`), then `draft.removeSource` (`orphan.ts:105`) -> AFTER.
3. `orphanUnownedFrozenPages` (`orphan.ts:430`), called at `compiler/index.ts:831` and `:972`: runs AFTER the state update and only MARKS; it removes no source entry.
4. `orphanSupersededAliasPages` (`orphan.ts:478`), called at `compiler/index.ts:967`: marks merged-away pages; removes no source entry.
5. `removeSourceState` (`packages/wiki/src/utils/state.ts:314`) — the on-disk per-source remover: no caller left in `packages/` (a compile test mocks it to prove the pipeline never calls it), so it retracts nothing.

OUTCOME: **no path exists** that leaves an exclusively-owned page behind un-owned — every entry deletion is preceded by a mark or a removal for that source's exclusive pages. The S5(c) test is the measurement behind that sentence for the mark branch, and case 1 covers the retraction branch. The limitation the docstring carries is the narrower one S1 already states: a page whose owner was retracted in a *previous* run, and which was shared at the time, is indistinguishable later from one that never had an owner.

**Test-first honesty, per case.** None of the three cases could be RED against this change: the production branch landed in `3104004d`. All three are regression pins. They are not vacuous — the sentinel runs above show each status assertion failing on a wrong literal, and each case asserts the positive literal, not only "not `unowned`".

**Runs**, one at a time, `pgrep -af '[v]itest'` empty immediately before every one: `test/parity-default.test.ts` pre-regeneration `Tests 4 failed | 1 passed (5)`; `UPDATE_GOLDEN=1 …` `Tests 5 passed (5)` with `git status --short` naming exactly the three goldens; `test/parity-default.test.ts` post-regeneration `Tests 5 passed (5)`; `test/freshness-retraction.test.ts test/freshness.test.ts` -> `Test Files 2 passed (2)` / `Tests 20 passed (20)`; `vitest related --run test/freshness-retraction.test.ts test/parity/__golden__/*.json` -> `Test Files 1 passed (1)` / `Tests 3 passed (3)` (the goldens are read through `fs`, not imported, so nothing in the module graph depends on them; their consumer is `test/parity-default.test.ts`, run above); the whole unit together -> `Test Files 3 passed (3)` / `Tests 25 passed (25)`. Gates: `pnpm run lint` no regression, `pnpm exec tsc --noEmit` clean, `fallow audit --gate new-only` no issues.

L6 — T4: the `unowned` page count, published separately (S2, S3, S4). Every pointer below was re-read in the working tree during this task; none is inherited.

**The census, by MECHANISM (three search shapes, run before any edit).**

1. Each state literal as an object-literal key — `grep -rn --include=*.ts --include=*.js --include=*.json -E "(^|[^A-Za-z_$])<state>\s*:" packages test`: `stale:` 27, `orphaned:` 96, `unverified:` 1, `fresh:` 11, `unowned:` 0, 135 hits total. Most are frontmatter booleans (`orphaned: boolean`), predicates and type fields; every count-shaped hit is in the table below.
2. Every `freshnessStatus` consumer — 112 hits in 43 files, all opened.
3. Count-shaped identifiers — `grep -rn -E "\b<id>\b"`: `pageCount` 68, `totalPages` 0, `counts` 1153, `byState` 0, `byStatus` 0, `totals` 104, `summary` 1299, `stats` 65.

**Verdict table — 19 surfaces, 5 COUNTED, 14 GAP.** (Surface | `path:line` | verdict.)

COUNTED (in this task's edit surface, changed here):

1. `/api/pages.counts` + `/api/health` type | `packages/wiki/src/viewer/types.ts:167` | `stale: number; orphaned: number;` -> `unowned: number;` added, docstring carries the shape rule.
2. snapshot producer | `packages/wiki/src/viewer/snapshot.ts:296` | `orphaned: pages.filter((p) => p.freshness.freshnessStatus === "orphaned").length,` -> plus `unowned: pages.filter((p) => p.freshness.freshnessStatus === "unowned").length,`.
3. unresolved-stack default counts | `packages/wiki/src/viewer/snapshot.ts:117` | `stale: 0, orphaned: 0,` -> plus `unowned: 0` (zero pages, so the exact count).
4. health panel bar, one per page | `packages/wiki/src/viewer/assets/viewer-health.js:52` | `const FRESHNESS_STATUSES = new Set(["fresh", "stale", "orphaned"]);` -> `... "unowned"];` so the bar renders `is-unowned` instead of collapsing into `is-unverified`.
5. health panel derived counts + sentence | `packages/wiki/src/viewer/assets/viewer-health.js:145` | `orphanedPages: countStatus(conceptPages, "orphaned"),` -> plus `unownedPages: countStatus(conceptPages, "unowned"),`, and a note branch for it.

GAP (named, surface + reason; none edited here):

6. `/api/pages` envelope counts projection | `packages/wiki/src/viewer/api-pages.ts:96-103` | re-lists `concepts/sourceFiles/pendingReviews/compiledSources/stale/orphaned` key by key, so `unowned` does NOT reach the wire even though `ViewerCounts` carries it. OUTSIDE the T4 edit surface: needs `packages/wiki/src/viewer/api-pages.ts`.
7. `/api/health` response | `packages/wiki/src/viewer/health.ts:22-52` | own interface `ViewerHealthResponse` plus a key-by-key rebuild (`stale: snapshot.counts.stale, orphaned: snapshot.counts.orphaned,`); `unowned` absent. OUTSIDE the edit surface: needs `packages/wiki/src/viewer/health.ts`.
8. MCP `wiki_status` | `packages/wiki/src/status/collect.ts:69-77` and `:174-186` | `stalePages: string[]; staleCount: number; … orphanedPages: string[]; orphanedCount: number;` — `if (freshnessStatus === "stale") … else if (freshnessStatus === "orphaned")`, no third bucket. OUTSIDE the edit surface. (Pinned by `test/freshness-mcp-status.test.ts`.)
9. lint cache persisted counts | `packages/wiki/src/linter/cache.ts:29-30`, `:217-218` | `stalePages: countByRule(summary.results, "stale-page"), orphanedPages: countByRule(…, "orphaned-page")`. OUTSIDE the edit surface.
10. lint findings | `packages/wiki/src/linter/rules.ts:152-166` | `if (freshnessStatus === "stale") … else if (freshnessStatus === "orphaned")` push a finding — findings, not counts, and no `unowned` finding. OUTSIDE the edit surface. (Pinned by `test/freshness-lint.test.ts`.)
11. lint freshness-axis measurement | `packages/wiki/src/linter/freshness-axis.ts:109-113` | `const { freshnessStatus } = computeFreshness(…)` then `{ slug, status: freshnessStatus }`; the A2 measurement counts stale only. OUTSIDE the edit surface.
12. project status message | `packages/wiki/src/project/state.ts:383-386` | `` `${f.stalePages} stale, ${f.orphanedPages} orphaned page(s) as of the last lint …` ``. OUTSIDE the edit surface.
13. export payload | `packages/wiki/src/export/collect.ts:197` (`freshnessStatus: freshness.freshnessStatus,`) and `packages/wiki/src/export/json-export.ts:127` (`pageCount: pages.length,`) | publishes the per-page state and a page total, no per-state counts. OUTSIDE the edit surface.
14. context payload | `packages/wiki/src/context/ranking.ts:293`, `packages/wiki/src/context/types.ts:211` | `freshnessStatus: freshness.freshnessStatus,` — status only, no count. OUTSIDE the edit surface. (Pinned by `test/freshness-context.test.ts`.)
15. compile report | `packages/wiki/src/compiler/compile-report.ts:116` | `...(orphanedPages.length === 0 ? {} : { orphanedPages }),` — the REMOVED-page list, a different axis from freshness states. OUTSIDE the edit surface.
16. API host run result | `packages/api/src/host/api-source-retraction.ts:694` | `const removed = compiled.orphanedPages ?? [];` — removed pages, not state counts. OUTSIDE the edit surface.
17. header verdict | `packages/wiki/src/viewer/assets/viewer-header.js:129` | `return [findings, counts.stale, counts.orphaned, profileProblems].some((count) => count > 0);` — consumes two counts, publishes a boolean verdict. Deliberately unchanged: an `unowned` term there would redesign the verdict.
18. per-page status maps/labels | `assets/viewer-lists.js:29-30`, `viewer-format.js:161`, `viewer-graph.js:143`, `viewer-rail.js:294-295`, `viewer-dashboard.js:353` | each is a predicate or `?? "unverified"` fallback, so `unowned` flows through as a real string; none publishes a count. Unchanged.
19. eval tooling totals | `packages/wiki/src/eval/stats.ts:75-81`, `eval/graph-health.ts:131` | `pageCount: pages.length` — page totals, no state buckets. OUTSIDE the edit surface.

The four test files Step 1 named, and the surface each pins: `test/freshness-mcp-status.test.ts` -> MCP `wiki_status` (row 8, GAP); `test/freshness-context.test.ts` -> the context primary payload's `freshnessStatus` (row 14, GAP); `test/freshness-viewer.test.ts` -> `ViewerSnapshot.counts` (rows 1-3, COUNTED); `test/freshness-lint.test.ts` -> lint findings (row 10, GAP).

**TRIM audit — every projection that rebuilds a payload from page fields one by one.** The page-level field SURVIVES everywhere (`pageListRow` at `api-pages.ts:330` copies `freshness: page.freshness` whole; `toExportPage` at `export/collect.ts:197-199` and `context/ranking.ts:293-295` each copy all THREE `PageFreshness` fields — `freshnessStatus`, `contradicted`, `archived` — so nothing of a page's freshness is dropped). The trim sites are all at the COUNT level, and there are four: `api-pages.ts:96-103` (row 6, GAP), `health.ts:43-52` (row 7, GAP), the panel's own `HEALTH_COUNT_KEYS` whitelist at `assets/viewer-health.js:108` (`["concepts", "queries", "sources", "sourceFiles", "pendingReviews"]`, which is why the panel derives its state counts from the page rows instead), and `countableState` at `snapshot.ts:220`, which fails `compiledSources` closed on a non-ok state and touches no state bucket.

**The field's shape: `unowned: number` — required, never `null`, never optional, always produced by `buildCounts`.** Why not `number | null`: the field counts pages the classifier LABELLED `unowned` in this frozen snapshot. When `state.json` is unreadable the classifier's very first guard answers `unverified` for every page, so no page carries the `unowned` label and `0` is a true statement about the labels — while the not-measured fact is published beside it as the snapshot's `stateStatus` and each page's own `unverified`. A `null` here would duplicate that signal in a second channel that could disagree with it. This is exactly the contract `stale` and `orphaned` already carry, so the new bucket introduces no third shape for a consumer to learn. On the unresolved-stack snapshot the page list is empty, so `0` is the exact count, not a placeholder.

Separation (S2): `unowned` is a filter over `freshnessStatus === "unowned"` only — it is never added to `orphaned`, and never added to `concepts`, which already counts every concept page including the unowned ones. No grand total was added, so nothing can double count. Measured on the parity corpus: `concepts 6`, `unowned 3`, `orphaned 1`, `stale 1`, and the three unowned slugs are exactly `Foo Bar`, `empty-edge`, `研究`.

**The viewer hole (Step 3).** Grepping the assets for the state literals found ONE place where a state is used as a map key to render something: `assets/viewer-health.js:370-372`, `const known = FRESHNESS_STATUSES.has(status) ? status : "unverified"; bars.appendChild(el("div", `freshness-bar is-${known}`));`. Pre-change, `unowned` is not in that set, so an unowned page's bar renders as `is-unverified` — the "freshness could not be computed" bar — and `unverifiedPages: conceptPages.length - countVerified(conceptPages)` (`:139`) counts it, making the panel say "Freshness could not be checked for 3 pages — state.json is missing or unreadable", which is false for a measured state. That is the S3 defect in the UI, not a `undefined` in the DOM: the fallback absorbs the unknown key, which is why the wrong label was silent. Minimal addition, no new panel and no new filter: `unowned` joins the resolved-status set, the model gains `unownedPages: countStatus(conceptPages, "unowned")`, `freshnessNote` gains one branch AFTER the unverified branch (so the verified/unverified wording is untouched and the all-clear sentence can no longer be said over pages that have no source to be newer than) — that branch pushed it one cyclomatic point over the repo gate, so the sentence is split into `problemNote` (stale/orphaned) and `measuredNote` (unverified, then unowned, then the all-clear) rather than suppressed with an ignore comment — and one CSS rule gives the bar a real tone (`.freshness-bar.is-unowned { background: var(--fg-faint); }` — `--fg-faint`, not the `--fg-disabled` the unverified bar uses).

**RED, verbatim, before the fix.** `test/freshness-viewer.test.ts` (7 tests): `Tests 3 failed | 4 passed` — S2 `AssertionError: expected undefined to be 1` at `expect(snap.counts.unowned).toBe(1)`; S3 `AssertionError: expected false to be true` at `expect(Object.prototype.hasOwnProperty.call(snap.counts, "unowned")).toBe(true)`; the third red was the S4 case carrying a `counts.unowned` assertion, which I then removed so S4 is honestly a not-a-RED. After GREEN: `Tests 7 passed (7)`. The asset case was made RED the hard way, by restoring the PRE-CHANGE `viewer-health.js` from HEAD over the working copy (mine copied to `/tmp/odd-unowned/t4/viewer-health.after.js` and restored right after): `AssertionError: expected [ 'is-fresh', 'is-unverified' ] to deeply equal [ 'is-fresh', 'is-unowned' ]` — that is the collapse, measured. Green again after restore: `Tests 9 passed (9)`.

**NOT A RED, stated plainly:** the S4 case (`returns the same page list with the same order after the count is added [S4]`) passes before and after by construction — a count is not a filter — and the PRESERVE case (`keeps the existing bars and notes for fresh, stale, orphaned and absent [preserve]`, asserting `["is-fresh", "is-stale", "is-orphaned", "is-unverified"]` and `"1 page stale and 1 page orphaned out of 4."`) is also a regression pin, not a RED: it is green in both trees. The existing out-of-surface panel suites were run and left unchanged: `test/viewer-health-panels.test.ts` and `test/viewer-health-dashboard.test.ts` still pass, which is the independent evidence that the four pre-existing bars and their sentences did not move.

**The golden, audited.** Copied to `/tmp/odd-unowned/golden-before-t4/viewer.snapshot.json` first, sha256 `22235513a1e1ce3536ed6b9af7f1dab579a063e0b5f52017386bb006f3bdf9a3`, then regenerated with the repo's own mechanism (`UPDATE_GOLDEN=1 npx vitest run test/parity-default.test.ts`; `printenv CI` empty, so `test/parity/golden.ts:101` did not decline). Pre-regeneration drift, for the record: `AssertionError: Golden drift for surface "viewer.snapshot": expected { counts: { …(7) }, …(8) }` plus the coverage-gate cascade. Structural leaf audit (parse both sides, recurse, report every changed path and added/removed key): exactly ONE changed leaf, `/counts/unowned` ADDED `3`; zero other value changes, zero removed keys, no ordering or length change. `git diff --stat` on the goldens: `viewer.snapshot.json | 3 ++-` and the other two goldens untouched. New sha256 `770aa053aace93bc0ad8716c9f800565be806494b7d69e630f2131e0fbd40af0`. The value is right: the golden's three unowned pages are the same three `sources`-empty ones L5 recorded, and `orphaned`/`stale`/`concepts` are unchanged.

**Runs**, each one alone with `pgrep -af '[v]itest'` printing nothing immediately before it: `test/freshness-viewer.test.ts` RED `3 failed | 4 passed`; GREEN `7 passed`; asset RED `1 failed`; GREEN `9 passed`; `test/freshness-viewer.test.ts test/viewer-health-panels.test.ts test/viewer-health-dashboard.test.ts test/viewer-server.test.ts` -> `Test Files 4 passed (4)` / `Tests 67 passed (67)`; `vitest related --run packages/wiki/src/viewer/types.ts packages/wiki/src/viewer/snapshot.ts packages/wiki/src/viewer/assets/viewer-health.js test/freshness-viewer.test.ts` -> `Test Files 138 passed (138)` / `Tests 724 passed (724)`; `test/parity-default.test.ts` -> `Tests 5 passed (5)` after regeneration; the unit together (`test/freshness-viewer.test.ts test/viewer-health-panels.test.ts test/parity-default.test.ts`) -> `Test Files 3 passed (3)` / `Tests 34 passed (34)`. Gates: `pnpm run lint` -> `2410 files scanned; 550 baseline violations … no regression`; `pnpm exec tsc --noEmit` -> exit 0, no output. The repo's own `fallow` pre-commit gate rejected the FIRST commit attempt with `1 complexity, 1 duplication introduced`: `freshnessNote` at cyclomatic 5 (`assets/viewer-health.js:394`) and a 13-line clone between the two new test setups (`test/freshness-viewer.test.ts:113-125` / `:147-159`). Both were fixed instead of suppressed (the note split above; one `seedMixedStack()` helper shared by the two cases), after which the same audit reported `✓ No issues in 13 changed files` — that is the tree the commit landed on.

**Left as gaps deliberately, and they need T4b:** the wire is NOT carrying the new count yet. `ViewerCounts.unowned` is computed and typed, and the client panel derives its own per-page `unownedPages` from `/api/pages` rows, but neither `/api/pages.counts` (`api-pages.ts:96-103`) nor `/api/health` (`health.ts:22-52`) serialises it, and MCP `wiki_status` (`status/collect.ts:174-186`) has no unowned bucket at all. Those three files are outside this task's allowed edit surface, so the count is published in the type, the producer and the UI, and trimmed at two of the three thin re-projections — the exact defect this spec was written about, found rather than caused here.


L7 — T4b, T5, T6: the wire stops trimming the count, retrieval is pinned by measurement, and the prose lists publish the fifth state. Every pointer below was re-read in the working tree during this task; none is inherited.

**T4b (S2, S3) — the two thin re-projections now carry the bucket.** Both surfaces REBUILD the count key by key, which is why the field `buildCounts` computed was dropped before any consumer saw it:

1. `/api/pages` bootstrap envelope — `packages/wiki/src/viewer/api-pages.ts:96-104`, key-by-key rebuild. Fixed at `:103`: `unowned: snapshot.counts.unowned,`, added after `orphaned`.
2. `/api/health` response — `packages/wiki/src/viewer/health.ts:22-34` (its OWN `ViewerHealthResponse` interface, so the bucket needed declaring too: `unowned: number;` at `:30`) and the rebuild in `buildHealthResponse` (`:41-56`), fixed at `:52`. The field is a REQUIRED `number` on both, the same shape as `stale`/`orphaned`: no filter, no predicate, no change to the returned page rows. `pageListRow` (`api-pages.ts:321`) still copies `freshness: page.freshness` whole.

The two remaining GAPs L6 named are unchanged and still gaps, both outside every surface this feature was allowed to touch: MCP `wiki_status` (`packages/wiki/src/status/collect.ts:69-77`, `:174-186`) has no unowned bucket, and the lint cache/status counts (`packages/wiki/src/linter/cache.ts:29-30`, `:217-218`; `packages/wiki/src/project/state.ts:383-386`) count stale and orphaned only. No surface was added to the census in this task; the census itself is L6's 19 rows.

**RED, verbatim, before the fix** — four new cases in `test/freshness-viewer.test.ts` (13 tests in the file, `Tests 4 failed | 9 passed`):

- `/api/pages` S2: `AssertionError: expected undefined to be 1 // Object.is equality` at `expect(counts.unowned).toBe(1)`.
- `/api/pages` S3: `AssertionError: expected false to be true // Object.is equality` at `expect(Object.prototype.hasOwnProperty.call(counts, "unowned")).toBe(true)`.
- `/api/health` S2: `AssertionError: expected undefined to be 1 // Object.is equality` at `expect(health.unowned).toBe(1)`.
- `/api/health` S3: `AssertionError: expected false to be true // Object.is equality` at `expect(Object.prototype.hasOwnProperty.call(health, "unowned")).toBe(true)`.

After GREEN: `Tests 13 passed (13)`. The four cases read the WIRE, not the snapshot: `handleApiPages` is driven with a bare `ServerResponse` stand-in that keeps what `writeJson` writes (`captureResponse`, `test/freshness-viewer.test.ts:151`), and the health body is `JSON.stringify` of exactly what the route serialises. Reading the snapshot object would have asserted the producer, which is the site that was already right in T4.

**The frozen inline golden, deliberately moved — the one file outside this task's original surfaces.** `test/viewer-typed-pages-default-parity.test.ts:48-55` freezes the whole pre-change `/api/pages` envelope in `GOLDEN_ENVELOPE` and compares it with `toEqual`, so the authorized wire change broke it: `1 failed | 274 passed` across `vitest related`. The Manager approved the extension BY NAME for one key. Added `unowned: 0,` after `orphaned` (`:59`) with a four-line comment stating the S3 reasoning, and NOTHING else in that file moved — `ENVELOPE_KEYS` and both envelope-order assertions are untouched, which the diff confirms (`5 ++`). The value is `0` because that fixture has no `state.json`: `stateStatus` is `"missing"`, the classifier's first guard answers `unverified` for every page, so no page carries the `unowned` label. `0` there means "nothing was labelled unowned"; the not-measured fact is published beside it as `stateStatus: "missing"` plus each page's own `unverified` — it must never be read as "measured, and none exist". After the edit, `vitest related` on the unit: `Test Files 52 passed (52)` / `Tests 275 passed (275)`.

**T5 (S4, S6) — the measurement, before and after, side by side.** Same recipe both times: `/tmp/odd-unowned/base/measure-m2.ts`, byte-for-byte the query `"what is alpha"`, function `pickSearchRefs`, refs length, vendor mocked with `@copilotkit/aimock` plus `OPENAI_BASE_URL`/`OPENAI_API_KEY`/`LLMWIKI_PROVIDER=openai`/`LLMWIKI_MODEL=gpt-4o`/`LLMWIKI_EMBEDDING_MODEL=text-embedding-3-small` (a mock key, no credential), stack = four concept pages with a HEALTHY state owning only `alpha` so the other three are genuinely ownerless.

- PRE-CHANGE, `cd /tmp/odd-unowned/base && npx tsx measure-m2.ts` -> `"refsCount": 4`, page ids `concepts/alpha`, `-handwritten-a`, `-b`, `-c`, `"candidatePoolCount": 4` (the cross-check agrees).
- POST-CHANGE, `cd /tmp/odd-s6-post && npx tsx measure-m2.ts` (same script, `packages` and `node_modules` symlinked at the current worktree) -> `"refsCount": 4`, the same four page ids in the same order, `"candidatePoolCount": 4`.

IDENTICAL. Retrieval returns the same pages after the state was added, measured rather than declared.

The committed pin is `test/search-unowned-invariance.test.ts` — the harness is the one the instruction named (`vi.mock` of `utils/llm.js`, `stubSelectPages`, `useFallbackProject`; DB-free, no embeddings, no provider), and the corpus is that measured stack: four concepts, an ownership snapshot owning NONE of them. Two cases:

- `retrieves the ownerless pages for the fixed query [S4, S6]` — asserts the EXACT ref count (`4`), the exact ids in order, and that the ownerless slugs are in the result. It also asserts the corpus is genuinely ownerless through `buildFreshnessSnapshot` (`stateStatus: "ok"`) and `computeFreshness` (`"unowned"`), so an empty answer cannot be excused as never measured.
- `returns the same refs it returns with those pages' state ignored [S6]` — measures twice in ONE root: with `state.json` (pages `unowned`) and after removing it (`stateStatus: "missing"`, pages `unverified`, a different label through a different `classify` branch), and asserts the two ref lists are equal and still four.

NOT A RED, stated plainly: this test could not be RED before the classifier change — that change landed in `3104004d` — so it is a REGRESSION PIN, not a lifecycle witness. Its job is exactly that: it fails if any FUTURE change adds a filter that hides an ownerless page, either in `selectFallbackSelection`'s candidate pool (`packages/wiki/src/search/retrieval.ts:639-641`, where a selected token that names no candidate is dropped at `:648-653`) or anywhere upstream of it: the count moves off four and the ownerless slugs leave the list.

**T6 (S1) — the two published prose lists now name the fifth state, with its limit.** Both were still the old four-value vocabulary, and the limit is now stated in the same breath as the value:

- `README.md:237` — "Pages can be fresh, stale, orphaned, unverified, or unowned — no owning source is recorded in the snapshot for an unowned page, which is a fact about the snapshot and not about the page's history, because a retracted owner leaves no record behind". The same bullet's export parenthetical was the second copy of the list (`fresh`/`stale`/`unverified`) and now reads `fresh`/`stale`/`unverified`/`unowned` — a list left at four beside a list at five is the dialect this spec forbids.
- `packages/wiki/src/export/types.ts:138-147` — the `freshnessStatus` docstring now says `fresh`, `stale`, `unowned` (no owning source is recorded in the snapshot — a fact about the snapshot, not about the page's history, because a retracted owner leaves no record behind), or `unverified` — never `orphaned`.

Surrounding prose untouched; no requirement added; neither doc grew a new list. `README.md:316`'s "remain unverified" is about Windows validation, not this axis, and was left alone.

**Runs**, each one alone with `pgrep -af '[v]itest'` printing nothing immediately before it (the pgrep is its own shell invocation: run from the same command line as `npx vitest`, the `-af` output matches that command line itself and is not a second runner): `test/freshness-viewer.test.ts` RED `4 failed | 9 passed`; GREEN `13 passed (13)`; `vitest related --run packages/wiki/src/viewer/api-pages.ts packages/wiki/src/viewer/health.ts test/freshness-viewer.test.ts` -> `Test Files 1 failed | 51 passed (52)` / `Tests 1 failed | 274 passed (275)` (the frozen golden, before the approved edit); `test/viewer-typed-pages-default-parity.test.ts test/freshness-viewer.test.ts` after it -> `Test Files 2 passed (2)` / `Tests 18 passed (18)`; related again on all four unit-1 files -> `Test Files 52 passed (52)` / `Tests 275 passed (275)`; `test/search-unowned-invariance.test.ts test/search-index-fallback-namespace.test.ts` -> `Test Files 2 passed (2)` / `Tests 4 passed (4)`. Gates before each commit: `pnpm run lint` -> `2411 files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression`; `pnpm exec tsc --noEmit` -> exit 0, no output. `fallow audit --gate new-only` is not on `PATH` in this shell; it ran through the repo's own `pre-commit` hook as `bash scripts/fallow-ci.sh` against merge-base `d64cb060` and reported `Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced … (verdict pass)` on both commits. No `--no-verify`, no amend, no rebase, no push.

**Commits.** T4b `7a51324b` (`fix(viewer): carry the unowned count through the pages and health payloads`, 4 files), T5 `83717b9b` (`test(search): pin that the unowned state hides no page`, 1 file), T6 the commit carrying this line (a commit cannot record its own sha). The pre-commit slice advisory fired on both (`835` then `949` authored changed lines since `origin/main`): this feature's delivery strategy is one commit per task, which the instruction fixes, so the boundary is recorded here rather than sliced differently.

L8 — T7, closing the ledger: the S7 measurement is recorded, the inherited figure is refused, and the census has a pin. No number below was re-derived in this task; they are the measurements T1 and the independent verifier already produced, and the ledger was silent about them.

**S7 measurement (task T1).** Scratch stack built with the project's OWN pipeline: `writeState` (`packages/wiki/src/utils/state.ts:245`) plus plain page files under `wiki/concepts/`, counted with `buildViewerSnapshot`, the zero-owner count cross-checked against `buildFreshnessSnapshot` (per page through `computeFreshness`, an independent path from the viewer's own count). Stack recorded at `/tmp/odd-unowned/stack-KqQVYu`, with its identical copy at `/tmp/odd-unowned/stack-izDUin`; each holds **13** concept pages. Result: total concept pages **13**, zero-owner pages **9**, per-state breakdown fresh 1 / stale 2 / orphaned 2 / unverified 8.

**The inherited figure: REFUSED, not failed.** The assignment's **488 of 619** is **NOT reproduced** and is explicitly refused. It is a different corpus — 619 pages against this stack's 13 concept pages — so a reproduction was never available from it, and inheriting it would have published another session's number as a measurement. S7 asks for the figure to be "reproduced or refused"; this is the refusal, and the counts above are what stands in its place.

**Independent corroboration.** The verifier built its OWN scratch stack, separately from T1's, of 7 pages, and it reported `{concepts: 7, unowned: 3, orphaned: 1}` while its per-page recompute agreed (`ownerlessByRecompute: 3`). Two constructions of the same question, one answer, so the census is not an artefact of a single fixture.

**Open named gaps — each publishes per-state counts or lists with no `unowned` bucket, and none is on this branch's authorized surfaces.**

- MCP `wiki_status` — `packages/wiki/src/status/collect.ts:69-77` (the `stalePages`/`orphanedPages` list fields and their true totals) and `:174-186` (the classifier loop: `if (freshnessStatus === "stale") … else if (freshnessStatus === "orphaned")`, no third bucket). Out of scope: the file is outside every surface this feature was allowed to edit.
- Lint cache counts — `packages/wiki/src/linter/cache.ts:29-30` (`LintFreshnessCounts`: `stalePages`/`orphanedPages`) and `:217-218` (the persisted per-rule counts). Out of scope: same reason.
- Project status warning — `packages/wiki/src/project/state.ts:383-386` (`` `${f.stalePages} stale, ${f.orphanedPages} orphaned page(s) as of the last lint …` ``), which publishes only the two inherited buckets. Out of scope: same reason.

The assignment named the MCP surface as `packages/llmwiki-kg/ts/src/status/collect.ts`. That path does not exist in this repo — `packages/llmwiki-kg/ts/src/` carries no `status/` directory — while the quoted line ranges match `packages/wiki/src/status/collect.ts` exactly, so the path recorded above is the verified one and the line numbers are the assignment's own.

L9 — the closing condition: the READ now always carries the status, and the pairing is pinned rather than described. The Manager accepted the branch on one condition, in its own words: "Your own fixture proves the hazard: `unowned: 0` published beside `stateStatus: \"missing\"`. A consumer that reads only `unowned` sees 'measured, none' where the truth is 'nothing was labelled, because nothing was read'. The not-measured fact is publishable AND skippable, and a consumer that skips it will get the wrong answer from a shape we certified." The shape does not change — `unowned: number`, no `null`, no new channel, no count logic touched — and every pointer below was re-read in the working tree during this task.

**The sentence, two homes and one refusal.** Placed essentially verbatim: "`unowned` reports what the classifier labelled; when `stateStatus` is not `ok` nothing was labelled, so `0` here means \"none labelled\", not \"none exist\" — read the status, not the count alone."

- `packages/wiki/src/viewer/types.ts` — `ViewerCounts`' docstring, as a new paragraph after the zero-vs-absent paragraph and before `COUNTED SEPARATELY`, so the rule sits with the field it governs. This is the primary home: it is the field a count consumer reads.
- `README.md:237` — the last sentence of the freshness bullet this feature already touched; no neighbour rewritten.
- `packages/wiki/src/export/types.ts` — EXAMINED AND DELIBERATELY NOT ADDED. That contract publishes a per-page `freshnessStatus` and NO `stateStatus` anywhere (`grep -rn stateStatus packages/wiki/src/export/` returns nothing), and it publishes no `unowned` count at all. A sentence instructing an export consumer to "read the status, not the count alone" would point at a field that surface never carries, which is the same class of defect as the one being fixed; the honest sentence there would be about a different contract, and this condition authorized the status/count pairing, not a new export rule.

**The pin — a REGRESSION PIN, not a RED, stated plainly.** `test/freshness-viewer.test.ts`, "publishes unowned: 0 only beside a non-ok stateStatus when nothing was read [S3]": the fixture writes pages and NO `state.json` at all (`writePages(["alpha", "beta"])`, no `writeSourceState`), and ONE test asserts both `expect(snap.stateStatus).not.toBe("ok")` and `expect(snap.counts.unowned).toBe(0)`, with the comment "The count tells you what was labelled; the status tells you whether anything was read — asserted together so the count cannot be read on its own." It passes before and after the doc change by construction, so it observes no lifecycle and is not dressed as one; its job is to fail if a future change lets the `0` travel without a readable status, or starts labelling pages when no state was read.

**How it differs from the existing present-zero case.** That one ("publishes unowned: 0 (present, a number) when no page is unowned [S3]") seeds `seedOwnedOnlyStack`, where `state.json` IS read and `stateStatus` is `ok`: it proves the KEY is present with a measured `0`. The new case proves the `0` ARRIVES with a non-`ok` status — the exact configuration in which `0` must not be read as "measured, none". Different fixtures, different facts, no duplication.

**Runs and gates.** `pgrep -af '[v]itest'` (its own invocation) printed nothing before every run. Two runs: `npx vitest run test/freshness-viewer.test.ts` -> `Test Files 1 passed (1)` / `Tests 14 passed (14)`; `npx vitest related --run packages/wiki/src/viewer/types.ts packages/wiki/src/export/types.ts test/freshness-viewer.test.ts` -> `Test Files 143 passed (143)` / `Tests 778 passed (778)` (the related fan-out of two type files, not an intentional suite run). Gates before the commit: `pnpm run lint` -> `2412 files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression`; `pnpm exec tsc --noEmit` -> exit 0, no output; `bash scripts/fallow-ci.sh` -> `Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced since d64cb060… (verdict pass)`. No `--no-verify`, no amend, no rebase, no push.

This branch now holds 13 commits; the `## Commits` table lists 11 — the commit that adds the table and this one cannot name their own shas.

## Commits

Every commit on this branch, oldest first, with the task it holds:

| short sha | subject | task |
| --- | --- | --- |
| 42ae6b65 | docs(odd): add unowned-page-state feature document | follow-up (the feature document itself; no task) |
| 3104004d | feat(freshness): classify a page with no owning source as unowned | T2 |
| 50450784 | docs(odd): record the T2 commit and its measured evidence | T2 (follow-up) |
| 9d68c171 | test(parity): refresh goldens for the unowned freshness state | T3 (follow-up) |
| dd946401 | test(freshness): pin the retraction path against the unowned state | T3 |
| 8ee0ac7d | feat(viewer): publish an unowned page count | T4 |
| 7a51324b | fix(viewer): carry the unowned count through the pages and health payloads | T4b |
| 83717b9b | test(search): pin that the unowned state hides no page | T5 |
| 598dd64c | docs: publish the unowned state in the freshness value lists | T6 |
| 3213b9dd | docs(odd): record the unowned census and refuse the inherited figure | T7 |
| b6255e47 | test(viewer): pin the unowned count against a per-page census | T7 (follow-up) |

The commit that adds this table is the only one not listed, because a commit cannot name its own sha.
