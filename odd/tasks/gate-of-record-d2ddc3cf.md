# Gate of record — tree 7686e37b8a597c34ce47dd75c8f4bf4174bb5da5 (commit d2ddc3cf6d58fc7834b912863907e614d8b1db08)

**PASS — full suite, 0 failed, not disqualified by the post-hoc contamination check.**
Host: urgosxd-Lenovo-V15-G4-ABP · 2026-12-11T08:38:38.893Z → 2026-12-11T08:54:15.556Z (15m36.663s wall) · turbo `Time: 15m35.884s`
Command (as written): `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`
Preconditions: porcelain empty · HEAD d2ddc3cf / tree 7686e37b confirmed · fixture sha256 e4910e62…53d3ae3 · no vitest/turbo/tsup alive at open.

## Population, verbatim
`Test Files  1360 passed | 4 skipped (1364)`
`Tests  9574 passed | 5 skipped (9579)`
`Start at  03:38:40`
`Duration  934.53s (transform 21.14s, setup 21.51s, collect 1713.41s, tests 1444.43s, environment 410ms, prepare 151.54s)`
Split: passed 9574 · skipped 5 · failed 0. No `Failed:` turbo line, no failing-test marker, no unhandled rejection in the log.

## Skipped tests — names published, REASONS NOT PRINTED
The reporter published only file-level `↓` lines and no reason text for any of the 5 skips:
`↓ test/fixtures/hatch-worker-env-probe.test.ts (1 test | 1 skipped)`
`↓ packages/llmwiki-kg/ts/src/routes/aks-gateway.test.ts (1 test | 1 skipped)`
`↓ packages/llmwiki-kg/ts/src/routes/ingest-gateway.test.ts (1 test | 1 skipped)`
`↓ packages/llmwiki-kg/ts/src/routes/pages-gateway.test.ts (2 tests | 2 skipped)`
This run has no printed reason: "not printed", not "none". Guard as written in source (context, not log evidence):
`it.skipIf(expectation === "")` and `describe.skipIf(state.skipReason !== false || process.env["AKS_TEST_GATEWAY"] !== "1")`.
## [test-database] line, verbatim
`[test-database] started pgvector/pgvector:pg16 container intelligent_hypatia on postgres://test:test@localhost:34130/test; fsync=off synchronous_commit=off full_page_writes=off wal_level=minimal max_wal_senders=0; schema replayed`

## Turbo summary, verbatim
`Tasks:    1 successful, 1 total` · `Cached:    0 cached, 1 total` · `Time:    15m35.884s`
Executed 1, cached 0 — nothing was cached: `//:test: cache bypass, force executing 772880aca3ce4443`. No green here is a cache hit.

## Build decision — UNOBSERVABLE
No tsup / build / stamp line appears anywhere in the log, so the log cannot say whether globalSetup rebuilt; recorded as
UNOBSERVABLE rather than "stamp held". (Non-log side note, not evidence: `.llmwiki/build-stamp.json` mtime 07:49:42Z and `dist/api.js` 07:49:33Z both precede START, so a fresh stamp with no ~42s rebuild is consistent.)

## Worker cap, as measured
`vitest.config.ts:73` `maxWorkers: 4` · `:74` `minWorkers: 1`. The run's own output prints no worker count.

## Post-hoc contamination check — CLEAN
Interval `2026-12-11T08:38:38Z → 08:54:15Z`. Processes matching vitest/turbo/tsup visible at check time: NONE (both boundary `ps` samples also printed nothing).
Known contaminant pid 1555207: DEAD (`ps -p 1555207` printed the header only, no process line).
Sibling worktree `feat-kg-event-sourced-graph` processes alive: pid 57248 `/usr/bin/zsh` and pid 65987 `pi`, both `lstart Wed Dec 9 21:35` — OUTSIDE the interval; a persistent shell and agent, not a suite.
No pgvector container was created inside the interval (`gifted_ellis` 08:23:26Z predates START; the run's own `intelligent_hypatia` is gone).

## Limits — a distillation of one run, not the run itself
Raw log: `/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/feat-wiki-topology-delegated/.llmwiki/evidence/gate-d2ddc3cf.log` (8576 lines).
`.llmwiki/` is GITIGNORED and dies with the worktree. THIS COMMITTED FILE is what a claim should cite.
