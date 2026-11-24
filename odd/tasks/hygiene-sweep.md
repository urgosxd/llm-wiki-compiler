# Hygiene Sweep — `chore/hygiene-sweep`

Five small, disjoint repairs on top of `8a7ebe89` (`main`). Deliberately small and mostly
non-behavioural: the only behaviour-adjacent surfaces are the `S1` assertion swap (test-only) and the
`S5` regression pin (test-only). If any item turns out to need a production behaviour change, stop
and report instead.

Idioma: this file is repository-facing documentation and is written in English, per the harness rule
that technical artifacts default to English. The human conversation stays Spanish.

## Specs

### S1 — The module-graph crawl test must not assert a wall clock

The assignment's exact words:

> **`test/module-graph-crawl.test.ts` asserts a wall clock it does not need.** `CRAWL_BUDGET_MS = 30_000` at `:109`, assertion at `:239-242`; the test **already computes** `closures.size === collected.length` at `:203-207`. **Replace the clock assertion with the counted quantity it already computes, and delete the clock.** **Rationale, measured: true `crawlMs` is 8.2–14.8 s against a 30 s budget — a 2–3× margin — and it inflates to 39.9 s under `loadavg` ~15 with two `onTaskUpdate` timeouts. It is the single reason two concurrent gates produce false reds.** **This item is the reason the rest of the sweep matters: it makes parallel gating safe.**

Acceptance: after the change the file carries no wall-clock budget constant and no elapsed-time
assertion; the replaced assertion compares the graph closures the crawl produced against the modules
it collected, using the quantity the test already computes. No other assertion in the file is relaxed
and no other test file changes.

**OPEN — ownership conflict, see L2.** The same assignment's gate rules say of this same file:
"Do not fix it — a separate unit owns that." Two units editing one file concurrently is a
parallel-writer breach, so `T1` does not start until the Manager resolves ownership.

### S2 — The `AGENTS.md` pre-commit checklist must name a type-check that covers the workspace

> **`pnpm exec tsc --noEmit` does not type-check `packages/llmwiki-kg`.** Root `tsconfig.json` includes only `packages/wiki`, `packages/api`, `packages/foundation` and excludes `**/*.test.ts`. **A unit can pass that step while its own package does not compile.** **Fix the documented checklist in `AGENTS.md` so step 1 names what actually covers the workspace (`gates:static`, or `typecheck:kg` + `typecheck:tests`).** **Do not invent a new script if one exists — `gates:static` already runs both.** **Documentation of process is not the consult-only documentation: `AGENTS.md` is the instruction file and must not describe a gate that does not do what it says.**

Acceptance: `AGENTS.md` "Pre-Commit Checks" step 1 names a command that actually type-checks
`packages/llmwiki-kg` and the test trees, using a script that already exists in the root
`package.json` (`gates:static`, or `typecheck:kg` + `typecheck:tests`). No script is added, no
script is renamed, and the other five checklist steps keep their meaning. This is the only
documentation change permitted: every other document in the repository is consult-only in this unit.

### S3 — Stale comments that name conditions which no longer hold

> **Stale comments that name conditions which no longer hold** — the class removed all day. Named: `router.ts:99`, `compile.ts:248`, `findings-on-transaction.ts:57`, `compile-lint-after-graph.test.ts:21`, `compile-verdict-escape.test.ts:21` (a `subject_ambiguous` "precondition P1" that no longer exists). **Read each; fix the ones that are false; delete any that describe a thing that is gone.**

Acceptance: all five named sites are read against the code each comment describes. A comment whose
stated condition no longer holds is corrected to state the real condition; a comment describing
something that no longer exists is deleted outright; a comment that is still accurate is left byte-
identical and reported as still true. No comment outside the five named sites changes, and no code
line changes except where a comment is deleted.

### S4 — De-duplicate 36 fixture lines

> **36 duplicated fixture lines**: `accept-finding-ambiguous.test.ts:59-86` vs `accept-finding.test.ts:102-137`. `fallow:kg` counts them, `fallow:ci` passes. **Extract the shared fixture helper and prove `fallow:kg` drops the clone group.**

Acceptance: the duplicated lines exist once, in a helper both files import; both test files still
pass unchanged in what they assert; `fallow:kg` no longer reports that clone group, with the
before and after counts reported as evidence. `fallow:ci` still passes. No production file changes.

### S5 — A regression pin for the `?? []` tolerance fix

> **A regression pin for the `?? []` tolerance fix** shipped in `8a7ebe89` — proven there by an independent probe, never committed as a case. **A classifier returning `undefined` must not throw.**

Acceptance: a committed test asserts that a classifier returning `undefined` does not throw, and
that test fails if the `?? []` tolerance is removed. It observes public behaviour through the module's
exported interface, never internal storage. Test-first: the pin's RED is produced by temporarily
removing the tolerance, and that RED output is the evidence returned.

## Tasks

One line per task: ID, spec, route, commit.

- `T1` — `S1` — route `gentle-ai-worker` — **BLOCKED** on the L2 ownership decision; not started; no commit.
- `T2` — `S2` — route `gentle-ai-worker` — edit surface `AGENTS.md` — done; evidence in `L4`; commit recorded in `L8`.
- `T3` — `S3` — route `gentle-ai-worker` — edit surfaces: the five named files, plus the approved in-file extension at `findings-on-transaction.ts:44-46` — done; evidence in `L5`; commit recorded in `L8`.
- `T4` — `S4` — route `gentle-ai-worker` — edit surfaces: the two test files plus the new `accept-finding-harness.ts` — done; evidence in `L6`; commit recorded in `L8`.
- `T5` — `S5` — route `gentle-ai-worker` — edit surface: `packages/wiki/src/services/ingest/authority-lint-parity.test.ts` — done; evidence in `L7`; commit recorded in `L8`.

## Log

- `L1` (Manager assignment, received verbatim as the project assignment for branch
  `chore/hygiene-sweep`) — in scope, verbatim:

  > **Five small, disjoint repairs.** Gate alone, hand off. `main` = `8a7ebe89`. **This unit is deliberately small and mostly non-behavioural. Do not let it grow.**
  >
  > 1. **`test/module-graph-crawl.test.ts` asserts a wall clock it does not need** … **Replace the clock assertion with the counted quantity it already computes, and delete the clock.** … **This item is the reason the rest of the sweep matters: it makes parallel gating safe.**
  > 2. **`pnpm exec tsc --noEmit` does not type-check `packages/llmwiki-kg`.** … **Fix the documented checklist in `AGENTS.md` so step 1 names what actually covers the workspace …**
  > 3. **Stale comments that name conditions which no longer hold** — the class removed all day. Named: `router.ts:99`, `compile.ts:248`, `findings-on-transaction.ts:57`, `compile-lint-after-graph.test.ts:21`, `compile-verdict-escape.test.ts:21` …
  > 4. **36 duplicated fixture lines**: `accept-finding-ambiguous.test.ts:59-86` vs `accept-finding.test.ts:102-137` … **Extract the shared fixture helper and prove `fallow:kg` drops the clone group.**
  > 5. **A regression pin for the `?? []` tolerance fix** shipped in `8a7ebe89` … **A classifier returning `undefined` must not throw.**

  Out of scope, verbatim: **Any behaviour change beyond item 1's assertion swap and item 5's pin.**
  Also out of scope: tiers, the contradiction engine, health axes, `get_entities` parity,
  `deriveFindingId`, any rule's `message`/`class`; documentation (consult-only) except
  `AGENTS.md`'s process checklist; `eslint-baseline.json`; the prunable worktrees, `/tmp/verify-*`
  and token rotations.

- `L2` (scope conflict escalated, Lead) — the assignment states two contradictory things about
  `test/module-graph-crawl.test.ts`. IN SCOPE item 1 assigns the fix to this unit
  ("Replace the clock assertion with the counted quantity it already computes, and delete the
  clock"); the gate rules of the same assignment say "**Do not fix it — a separate unit owns
  that.**" Because a wrong guess would put two concurrent units in one file, `T1` is not started
  and the file is not read for editing; the conflict was sent to the Manager as the single decision
  needed. Items 2–5 continue in the meantime.

- `L3` (gate conditions, from the assignment) — gate of record:
  `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`,
  `$?` captured numerically, no `tee`, `TESTCONTAINERS_REUSE_ENABLE` and
  `LLMWIKI_TEST_ALLOW_NO_DATABASE` unset. Base: **1112 passed files / 8012 passed tests** at
  `8a7ebe89`. Population accounting table is mandatory. `pnpm run lint` is already RED at base in
  `packages/api/src/host/api-resolutions.test.ts` and `test/services/preview-readonly.test.ts`
  (byte-identical to base, absent from the baseline) — not this unit's to fix. Root
  `tsc --noEmit` does not cover `packages/llmwiki-kg`, so `typecheck:kg` and `typecheck:tests`
  are reported explicitly. `vendor-contract.test.ts` SKIPs without `TYPESAFE_API_KEY`:
  UNVERIFIED, not passed. Nothing is committed after the gate; the worktree is left clean.

- `L4` (`T2` evidence, `S2`) — `AGENTS.md:219-220`, one hunk,
  `2 insertions(+), 1 deletion(-)`. Step 1 now runs `pnpm exec tsc --noEmit` **and**
  `pnpm run typecheck:kg`, with the clause that root `tsc` does not reach `packages/llmwiki-kg`
  and that unchanged step 2 covers the test trees. `gates:static` was deliberately not named:
  it also runs `lint` and `fallow:ci`, which are RED at base on this host, so naming it in step 1
  would make the step claim a gate that fails for reasons outside the step — `typecheck:kg` plus the
  untouched step 2 is the second form `S2` authorises. Post-edit runs: `typecheck:kg` exit 0
  (533 files, 0 diagnostics), `typecheck:tests` exit 0 (2023 files). The root `package.json` has
  no bare `typecheck` script — only `typecheck:kg`, `typecheck:tests` and their `:update` forms.

- `L5` (`T3` evidence, `S3`) — four of the five named sites stated the same false premise and were
  corrected in comment text only; the fifth described a gone precondition. Root cause, as the worker
  verified: the A10 relationship-cycle rule became the first shipped `HIGH` producer
  (`core/lint/graph-cycles.ts:129` `threat: "HIGH"`, reaching the aggregate through
  `core/lint/lint-stack.ts:136`), which falsified "no shipped KG rule declares a `HIGH` threat" in
  `router.ts`, `compile.ts`, `findings-on-transaction.ts` and `compile-lint-after-graph.test.ts`.
  `compile-verdict-escape.test.ts` lost the `subject_ambiguous` / "precondition P1" clause, which
  no longer exists: `grep -rn SUBJECT_AMBIGUOUS --include=*.ts` over non-test source returns zero
  hits, the token having been removed from `mcp/accept-finding.ts` by the
  `kg-orphan-entity-acceptable` unit. Approved in-file extension: `findings-on-transaction.ts:44-46`,
  the file header carrying the same false premise as the named `:57` — leaving it would have put a
  false statement and its correction in one file. Not fixed, reported instead:
  `core/lint/lint-stack.ts:104-108` ("INERT until a real `HIGH` producer exists ... The first
  production producer is the contradiction engine."), a different file whose text is about the
  contradiction engine, which this unit's brief puts out of scope. The diff is comment-only and
  proven mechanically: over the five files, the changed lines that are not comment lines number
  zero. Focused tests: 4 files / 14 tests passed, exit 0.

- `L6` (`T4` evidence, `S4`) — the three MCP payload shapes and `reportOf` now live once, in
  `packages/llmwiki-kg/ts/src/mcp/accept-finding-harness.ts` (69 lines, `reportOf` 3 lines,
  importing `../mcp-harness.js` inside the same package so no import boundary is crossed).
  `fallow:kg` is changeset-scoped (`audit --gate new-only`: before the edit it reported
  `changed_files_count: 1`, `duplication_clone_groups: 0`), so its empty report was NOT evidence
  about the tree; the clone group was measured with the full-tree detector instead
  (`fallow dupes` over `packages/llmwiki-kg/ts`). Before: `groups[41]`, 36 lines / 100 tokens,
  instances `accept-finding-ambiguous.test.ts:59-86` and `accept-finding.test.ts:102-137`, totals
  265 groups / 690 instances / 8308 duplicated lines. After: 264 / 688 / 8244, with zero clone
  groups naming either file or the new harness. Assertions untouched —
  `git diff -U0 | grep "^[+-].*expect("` returns none — and both files are 2 files / 18 tests green
  before and after. `fallow:ci` exit 0; `typecheck:kg` exit 0 (534 files).

- `L7` (`T5` evidence, `S5`) — the tolerance is
  `packages/wiki/src/services/ingest/service.ts:488` in `writeAsFiles`, the `?? []` that
  `8a7ebe89` added; the `dimensions/coordinator.ts:1001` fallback is the row path's pre-existing
  one and is not this pin's subject. The pin is at
  `packages/wiki/src/services/ingest/authority-lint-parity.test.ts:188-213`, the file `8a7ebe89`
  itself created for this path. RED was observed with the tolerance physically removed:
  `TypeError: Cannot read properties of undefined (reading 'map')` at `stampClassifierFindings`
  → `classifierLintObservation` → `writeAsFiles`, `Tests 1 failed | 3 passed`. The production
  file was restored byte-identically — `sha256` identical and `git diff -- service.ts` empty.
  GREEN with the tolerance back: `Tests 4 passed`, exit 0. The pin asserts the whole observable
  payload (`{"decision":"proceed","findings":[]}`, the same `writeStatus` as an `[]` classifier,
  one source on disk), not merely that nothing throws.

- `L8` (work-unit commit) — the checks above share one commit because the whole unit is a few
  hundred authored lines across five disjoint areas. The commit is
  `1cbb2be5c4dad9f31a99de09e2cb1132d32ece48` — `chore: correct stale comments, dedupe
  accept-finding fixtures, pin ??:[] tolerance`, 11 files, `301 insertions(+), 74 deletions(-)`.
  The gate of record runs after this commit, because `fallow:ci`'s `--gate new-only` compares
  against `main` and is vacuously green while the branch holds no commits; and this entry is itself
  carried by a second, documentation-only commit, since a commit cannot name its own SHA. The gate's
  population accounting is therefore recorded in the Lead's handoff, not here: nothing may be
  committed after the gate.
