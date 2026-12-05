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

- T1 — Baseline measurement: ownerless/total pages and pre-change retrieval count (S6, S7) — route: worker — commit: pending
- T2 — Classify a page with no owning source as the new state (S1, S3) — route: worker — commit: 3104004d
- T3 — Pin the retraction path's actual value (S5b) and enumerate every retract/remove path (S5c) — route: worker — commit: the commit carrying this line (a commit cannot record its own sha; the goldens half is `9d68c171`)
- T4 — Publish the count separately on every count surface (S2, S3) — route: worker — commit: pending
- T5 — Retrieval-invariance pin and post-change measurement (S4, S6) — route: worker — commit: pending
- T6 — Docs and gates (S1-S7) — route: worker — commit: pending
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
