# Gate of record — tree f12e53d17e73879cca9c03a666becdc451b5a602 (commit c584484c858cbd6ee8be00e93e84d6a94b9fd97a)

**NO VERDICT. This run is ABORTED and CONTAMINATED. It is not a pass and not a fail.**
Host: urgosxd-Lenovo-V15-G4-ABP · 2026-12-11T08:20:33Z → 2026-12-11T08:24:20Z · turbo `Time: 3m45.792s` · `GATE_EXIT=1`
Command (as written): `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`
Note: the brief named HEAD `9e8aff47`; the measured HEAD was `c584484` (its child). The real sha is used throughout, including this filename.

## Population — UNAVAILABLE
The run's own summary block was never printed: vitest died on `⎯⎯ Unhandled Rejection ⎯⎯ Error: Channel closed` /
`Serialized Error: { code: 'ERR_IPC_CHANNEL_CLOSED' }` before `Test Files` / `Tests` / `Duration` lines.
Therefore: file count, test count, and the passed/skipped/failed split DO NOT EXIST for this run.
Observed only, my tally of the log's `✓` lines (not the run's summary): 13 files, 135 tests reported passing —
topology-comparison-coverage(3) viewer-server-security(17) schema/unregistered-tenant-table-check(6) viewer-server(24)
package-task-gate-parity(4) test-typecheck-command(13) packages/api/src/main.test.ts(13) schema-parity-check(15)
dimensions/wiki-reader(7) module-graph-crawl(7) package-selection-union(12) api-ingest-retraction(13) kg-lint-probe(1)

## Skipped tests — NONE PUBLISHED
No `↓`/skipped line appears in the log. The run aborted before any skip report, so this is "not reported", not "none".

## [test-database] line, verbatim
`[test-database] started pgvector/pgvector:pg16 container nifty_zhukovsky on postgres://test:test@localhost:34117/test; fsync=off synchronous_commit=off full_page_writes=off wal_level=minimal max_wal_senders=0; schema replayed`
Started (not adopted) · container `nifty_zhukovsky` · port `34117` · schema replayed.

## Turbo summary, verbatim
`Tasks:    0 successful, 1 total` · `Cached:    0 cached, 1 total` · `Time:    3m45.792s` · `Failed:    //#test`
Nothing was cached: `//:test: cache bypass, force executing 367ab2f837bf5eaf` — this green-path concern does not apply here.

## Build decision — UNOBSERVABLE
No `tsup` / build / stamp line appears anywhere in the log. Whether globalSetup rebuilt or the stamp held cannot be
answered from an aborted run; it is recorded as unknown rather than as "stamp held".

## Worker cap
`vitest.config.ts:73` `maxWorkers: 4` and `:74` `minWorkers: 1`, as measured in the file on this tree.
The run's own output prints NO worker count. External observation (ps, 08:23:11–08:23:24Z): workers labelled
`node (vitest 2)`, `node (vitest 4)`, `node (vitest 1)` with cwd this worktree, orphaned to systemd when the pool died.

## Why there is no verdict
A sibling full suite from worktree `feat-kg-event-sourced-graph` (pid 1555207, started 08:20:23Z, still running at close)
overlapped this gate end to end. Load average reached 45–55; swap went 3894 MB → 4095 MB of 4095 MB (100% full);
available memory fell to 1401 MB. The two figures the record states exactly are added here EXACT rather than as a
tighter band of that `45–55` — **ELEVEN `vitest` processes visible at the closing reading, and `loadavg` 45.83** —
because a range is not the absence of precision, it is precision's alibi: a figure recorded as a band becomes
uncheckable while still looking documented, and this band CONTAINED 45.83 without RECORDING it.
A worker's IPC channel closed under that pressure — the abort signature above.

## Limits of this file — a distillation, not evidence of execution. The raw log is the primary artifact while it survives:
`/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/feat-wiki-topology-delegated/.llmwiki/evidence/gate-9e8aff47.log`
`.llmwiki/` is GITIGNORED and dies with the worktree. THIS COMMITTED FILE is what a claim should cite — and the only
claim it supports is that no gate was measured on this tree.
