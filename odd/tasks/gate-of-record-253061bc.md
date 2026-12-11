# Gate of record — 253061bc

- Commit: `253061bcc7f2eb3dd59fde71896878d5c1216f83`
- Tree: `4076b81adb7f64a000564474fea37ae42186d933`
- Command: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//` (turbo `//#test`, never bare `pnpm test`)
- Measured in: `/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/chore-gate-final-main`, detached at the commit. This record names the tree it measured and its RELATION to `main`, never `main`'s tree — see "This record and the tree that carries it".

## Provenance — which tree was measured

`corepack pnpm install --frozen-lockfile` ran inside this worktree (exit 0, 1.9s, store warm), then `readlink -f` of the four workspace links:

```
/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/chore-gate-final-main/packages/api
/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/chore-gate-final-main/packages/foundation
/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/chore-gate-final-main/packages/llmwiki-kg/ts
/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/chore-gate-final-main/packages/wiki
```

All four resolve inside this worktree; no link resolves into another worktree.

## Population

```
Test Files  1364 passed | 4 skipped (1368)
     Tests  9595 passed | 5 skipped (9600)
```

0 failed files, 0 failed tests. No `Errors` line was printed. `onTaskUpdate` occurrences in this run's log: **0**.

## Skips, every one by name (5 tests in 4 files)

- `packages/llmwiki-kg/ts/src/routes/pages-gateway.test.ts` — 2 tests, 2 skipped
- `packages/llmwiki-kg/ts/src/routes/ingest-gateway.test.ts` — 1 test, 1 skipped
- `packages/llmwiki-kg/ts/src/routes/aks-gateway.test.ts` — 1 test, 1 skipped
- `test/fixtures/hatch-worker-env-probe.test.ts` — 1 test, 1 skipped

Reason: **not printed**. The reporter printed the `↓` marker and the per-file skip counts but no reason text for any of them.

## Database

```
[test-database] started pgvector/pgvector:pg16 container mystifying_tu on postgres://test:test@localhost:34136/test; fsync=off synchronous_commit=off full_page_writes=off wal_level=minimal max_wal_senders=0; schema replayed
```

The log also carries `[test-database] keeping reusable container gifted_ellis for the next run` four times.

## Durations

`Duration 834.28s (transform 19.16s, setup 18.49s, collect 1512.65s, tests 1276.04s, environment 371ms, prepare 132.72s)`; wall clock START `2026-12-11T09:24:14Z` to END `2026-12-11T09:38:10Z`, 836s; turbo `Time: 13m55.542s`.

## Turbo summary, with the cached-versus-executed split

```
 Tasks:    1 successful, 1 total
Cached:    0 cached, 1 total
  Time:    13m55.542s
```

`//:test: cache bypass, force executing 6498159651786bc1` — the one verdict task executed, zero came from cache, so `1 successful` here is a run and not a hit.

## Build decision

**UNOBSERVABLE.** The run printed no build-versus-cached line and no tsup output. `test/build-stamp.test.ts` (13 tests) and `test/build-stamp-source-coverage.test.ts` (2 tests) are tests *of* the stamp mechanism, not a record of the decision this run made, so the decision is not inferred from a stamp on disk.

## Strict-env pass-through

Not printed by turbo. Declared in `turbo.json`: `globalPassThroughEnv` is `DATABASE_URL`, `LLMWIKI_TEST_DATABASE_URL`, `AKS_DATABASE_URL`, `TESTCONTAINERS_REUSE_ENABLE`, and `//#test` carries `"cache": false`. The only observed consequence is that the pinned container started and the database-backed suites ran green; the pass-through itself was not echoed.

## Worker cap

Declared `maxWorkers: 4`, `minWorkers: 1` in `vitest.config.ts`; not printed by the run. Observed corroboration that workers ran concurrently: the summed `collect 1512.65s` plus `tests 1276.04s` exceed the 834.28s wall, which one worker cannot produce.

## Window, and the post-hoc contamination check

Six clauses, all reported from measurement: interval-row `vmstat` idle 82, 84 and 85 (never the since-boot row) across samples at `09:23:10Z`, `09:23:40Z` and one interval immediately before START; `so` sums to 0 and `si` sums to 24; zero `vitest`/`turbo`/`tsup` visible before launch; memory reported rather than thresholded (MemAvailable 5833/5814/5953 MB, SwapTotal 4095 MB with SwapFree 96–100 MB); two samples 15–30s apart plus owner-session liveness. Post-hoc over `[START, END]` by `/proc` start ticks: no surviving `vitest`/`turbo`/`tsup`, and the post-run re-read found no contaminant because none was identified beforehand. Two unrelated MCP servers (PIDs 2986248, 2986253, parent 66754) started at `09:36:03Z` inside the interval; neither is a test process.

## Verdict

1368 files (1364 passed, 4 skipped), 9600 tests (9595 passed, 5 skipped), 0 failed, `onTaskUpdate` 0, exit code 0.

## This record and the tree that carries it

This measurement is of tree `4076b81adb7f64a000564474fea37ae42186d933`. `main` carries this file on top of that tree, and therefore main's tree differs from the measured tree by this file — and by any other `.md` that lands on top of it — and by nothing else. The command is the claim:

```
git diff --name-only 4076b81adb7f64a000564474fea37ae42186d933 "$(git -C <primary> rev-parse main^{tree})" | grep -v '\.md$' | wc -l
```

It printed `0` when this file landed, and prints `0` for the commit that carries this paragraph, in which a second `.md` — the window-rule amendment — landed beside it. **THE CLAIM IS `.md`-ONLY RATHER THAN SINGLE-FILE**: the number of differing files may grow with every later landing and the `0` does not move, which is the difference between a relation that stays checkable and a hash that quietly expires.

**AND THE FORM IS DELIBERATE: A DOCUMENT THAT LANDS INSIDE THE THING IT DESCRIBES CANNOT NAME THAT THING'S IDENTITY, ONLY ITS RELATION TO IT.** Any sentence saying "main's tree is X" becomes false the moment the sentence lands, because landing changes the tree — while the relation plus its command stays checkable, and re-running the command after any later landing reports the true relation instead of a hash that has quietly expired.

## The +1 inside the +21: not reconciled, and now excluded from two explanations

Against the first conjunct (`d2ddc3cf`, tree `7686e37b`: 1364 files / 9579 tests) this tree reports 1368 files / 9600 tests. Diffed by name between the two trees:

- **Files: +4, and all four are ADDED** — `kg-events/arm-touch` (4 tests), `kg-events/compared-surface-kinds` (6), `kg-events/flip-certificate` (3), `kg-events/live-projection` (3). **Zero deleted and zero renamed**: `git diff --name-status` reports no `D` and no `R` for any path, so **no test file was renamed**.
- **Tests: +21, fully attributed by name** — +16 from those four added files, and +5 from three MODIFIED files: `catalog-compared` 2→4, `shadow-diff-validity` 11→13, `writer-inventory` 7→8. Static declaration counts reproduce the observed delta exactly (+21), and this run's observed per-file counts agree case by case.
- **Wiki contributed ZERO**: exactly one path under `packages/wiki/` changed — the consumer file `dimensions/wiki/page-removal-retires-graph.test.ts` — and its count is **3 tests before and 3 after**, statically and in this run's log alike; its three cases were rewritten in place, not added.

**So the +1 is not inside this merge's delta, and it is not a rename.** Its ORIGIN remains unexplained, and that exclusion is the evidence which narrows it: it cannot be a test added here, a test renamed here, or a wiki count that moved here. **A MERGE DELTA IS THE ONE THING THAT CAN ABSORB AN UNRECONCILED UNIT WITHOUT A TRACE** — which is why a larger population running clean does not answer it: +21 arriving together is exactly the shape in which a +1 hides.

## The synchronous-child class, enumerated (the read that this record owes)

**THE 1368 COUNTS COLLECTED FILES, NOT FILES ON DISK.** `1369` tracked `*.test.ts` exist at `b070ceb1`, and `vitest.config.ts:82` excludes exactly one — `test/sdk/packaging.test.ts`, which runs only under `test:pack` — so `1369` − `1` = **`1368` collected**, which is the number the gate printed (`Test Files 1364 passed | 4 skipped (1368)`). Zero `*.spec.ts` files exist, so vitest's default include adds nothing beyond the tracked set; the population reconciles as on-disk minus a declared exclusion, and by the config's own line rather than by recollection.

The stall's instance is closed by mechanism; its class is not, and the class cannot be discussed
without a denominator. On `b070ceb1`, every `spawnSync` / `execSync` / `execFileSync` call site in
the tree, from one reproducible read:

```
git grep -nE '\b(spawnSync|execSync|execFileSync)[[:space:]]*\(' HEAD -- '*.ts' '*.tsx' '*.mjs' '*.js'
```

**80 call sites in 45 files. `docs/vitest-worker-rpc-timeout.md` names 7 of them: 8.75%.** All seven
citations still resolve to a synchronous call at `b070ceb1`, so the table is TRUE everywhere it speaks
— it simply speaks about a twelfth of its own subject. **ACCURACY PER ROW IS NOT COMPLETENESS OF THE
SET**: an accurate entry certifies the set it sits in while no row was omitted on purpose. A census
that was never a census. The missing word was never "wrong", it was "complete".

### Tiers, because a script's block and a helper's block are not the same event

| Tier | What it means | Files | Sites |
| --- | --- | --- | --- |
| T1 | collected test file — the call runs in a worker | 31 | 56 |
| T2 | module IMPORTED IN-PROCESS by a test — blocks the importing test's worker | 8 | 12 |
| T3 | separate process only, imported by no test — cannot stall a worker | 5 | 5 |
| T4 | `test/sdk/packaging.test.ts` — outside the default gate, runs only in `test:pack` | 1 | 7 |

**Worker-stall-reachable = T1 + T2 = 68 sites in 39 files; 7 named, 61 unnamed.** T2 is where the
stall is invisible, and it is the tier nothing in a helper's name suggests: `scripts/pnpm-invocation.ts`
(2), `scripts/test-affected.ts`, `scripts/package-tasks.ts`, `scripts/schema-parity-check.ts`,
`scripts/run-affected-tests.ts`, `packages/wiki/src/utils/lock-owner.ts` (2),
`test/schema/tenant-registration-helpers.ts` (3),
`packages/llmwiki-kg/ts/src/testing/per-run-database.ts` — only the last two appear in the record.
**THE STALL IS ATTRIBUTED TO THE FILE THAT RUNS WHILE THE BLOCK HAPPENS IN THE FILE THAT WAS IMPORTED.**

### The instrument, and why file duration is the right unit rather than a weaker one

The deadline measures **how long a queued reply stays undelivered**, so consecutive blocks AGGREGATE:
`test/package-task-gate-parity.test.ts` reached 68 700 ms in-gate on two calls of 20 517 ms and
15 723 ms, neither of which approaches 60 000 ms alone. **A file with many small blocks is as dangerous
as one with a single big one**, which is why a file's own duration is the correct bound on its
aggregate synchronous time and not a loose one. The instrument is right in kind; only its coverage is open.

At `253061bc`, no collected file with a synchronous-child site reached the deadline. Largest overall:
`test/test-typecheck-command.test.ts` 29 511 ms (2.03x under, and named). **Largest UNNAMED:
`test/schema-parity-check.test.ts` 22 395 ms, 2.68x under** — and **that margin is a property of this
tree at this load, not a property the table established.** Every T2 helper site is unmeasured at the
call except the two the record covers; the watch site remains
`test/schema/tenant-registration-helpers.ts:53` at 7.2x measured at 8-way.

### The status line, with its denominator

**Instance closed with its mechanism named; class open and monitored; watch site
`test/schema/tenant-registration-helpers.ts:53` at 7.2x measured; and 61 OF 68 REACHABLE SITES UNNAMED
AND WITHOUT A CALL-LEVEL MEASUREMENT.** N = 1 for the class; N = 1-plus-mechanism for the instance.

### The guard, named and deliberately not built here

`local/no-blocking-sync-child`, a local ESLint rule on the pattern of
`scripts/eslint-rules/dimension-boundary.mjs`. Duration cannot be measured statically; **an explicit
sub-deadline `timeout:` can**, so the rule checks the thing that is checkable. It requires every
`spawnSync` / `execSync` / `execFileSync` call to pass `timeout:` below 60 000 ms and names the test in
its message. **13 of the 80 sites already pass one**, so the rule ratifies a habit a sixth of the surface
already follows, and its **67 violations are a work-list with a number** rather than a request for
diligence. A ratchet entry was rejected: freezing 80 sites teaches nothing. Its home is a separate
repository unit whose thesis is that **the harness must not be able to lose a worker to a synchronous child.**

## Limits of this record

The build decision is unobservable and the skip reasons are not printed; the pass-through and worker cap are declared configuration, not run output. The host carried many long-lived `pgvector` containers and near-full swap throughout, reported but not thresholded. This is one measurement of one tree: it is evidence about `4076b81a` only and says nothing about any other tree.
