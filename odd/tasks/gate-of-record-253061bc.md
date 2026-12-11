# Gate of record — 253061bc

- Commit: `253061bcc7f2eb3dd59fde71896878d5c1216f83`
- Tree: `4076b81adb7f64a000564474fea37ae42186d933`
- Command: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//` (turbo `//#test`, never bare `pnpm test`)
- Measured in: `/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/chore-gate-final-main`, detached at the commit; primary checkout on `main` at the same commit and tree.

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

## Limits of this record

The build decision is unobservable and the skip reasons are not printed; the pass-through and worker cap are declared configuration, not run output. The host carried many long-lived `pgvector` containers and near-full swap throughout, reported but not thresholded. This is one measurement of one tree: it is evidence about `4076b81a` only and says nothing about any other tree.
