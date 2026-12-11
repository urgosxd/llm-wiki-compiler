# The 60 s worker deadline no config key moves, and the `spawnSync` that spends it

Maintainer reference. Repo-facing plain `.md`, not part of the published Mintlify site
(`docs.json` untouched, as for `docs/turborepo.md` and `docs/fallow-gates.md`). Code
locations are cited as `path:line`; every timing below is a measurement on this host
against a live `pgvector:pg16`, Node v24.21.0, not an estimate.

One sentence holds the whole mechanism. **Vitest's worker side gives the main thread
60 000 ms to answer an `onTaskUpdate` RPC; a test that blocks that worker synchronously
longer than 60 s cannot dispatch the answer, so the deadline expires the moment the loop
frees and the run fails with an error attached to no test.** The fix belongs to the test
that blocks.

## The symptom, and why it is expensive to read

The gate of record exits **1** with **zero failed tests** and one line in the output:

```text
Error: [vitest-worker]: Timeout calling "onTaskUpdate"
```

That is the whole trap. The error names no test, so the summary reports `0 failed` and the
run looks like an infrastructure hiccup rather than a specific file's cost. Do not trust the
failed count here: it is accurate about tests and silent about the real cause. If you see
`Timeout calling "onTaskUpdate"` anywhere in a full run, treat the run as failed because of
one synchronous child inside one test, and start measuring the slowest `spawnSync` in the
suite.

## The deadline is hard-coded

`node_modules/vitest/dist/chunks/index.B521nVV-.js:3` declares the worker-side RPC budget:

```text
const DEFAULT_TIMEOUT = 6e4;
```

It is armed as the default parameter at `index.B521nVV-.js:21` (`timeout = DEFAULT_TIMEOUT`)
and starts a timer per outstanding call at `index.B521nVV-.js:55-70`, which rejects with
`[birpc] timeout on calling "<method>"` — the error vitest re-labels with the `vitest-worker`
prefix and the `onTaskUpdate` method name above.

Nothing overrides it on the forks path: `createForksRpcOptions`
(`node_modules/vitest/dist/chunks/utils.CAioKnHs.js:25`) sets serialisation and event hooks
and never touches `timeout`. **No vitest configuration key reaches this value.** Raising it
is not an option the tree has, which is why the remedy is never in `vitest.config.ts`.

## Why the reply is missed

The order is what matters, and it is not a race you can lose slowly:

1. The main thread sends an RPC to the worker and arms its timer on the main thread.
2. The worker is inside a synchronous child call — `spawnSync` — so its event loop is fully
   occupied and its message port is unread for the child's whole lifetime.
3. The main thread replies promptly. The reply arrives as a message the worker will not
   process until the loop is free.
4. The deadline is a `setTimeout` **on that same blocked loop**. It cannot run early, and it
   does not become irrelevant when the reply is already sitting in the queue: the moment the
   loop frees, the expired timer runs in its turn, and the pending promise rejects.
5. The rejection surfaces as an unhandled error with no test attached, and vitest exits
   non-zero while every test passes.

So the failure condition is not "the main thread was slow". It is "the worker was deaf for
longer than the deadline", and the expiry lands on the very first tick after it wakes.

## Telling the worker side from the runner side

Sample the main thread's event-loop lag during a full run. Across three full runs, 14 427
samples, the main thread **never** stalled for 1 s or more. That rules the runner out: the
main thread answered on time, wrote its reply, and was not the side that went silent. When
the deadline error appears while main-thread lag stays near zero, the deaf side is the
worker, and the search narrows to synchronous children in tests — not to the pool, the
sharder, the scheduler or the machine.

## The rule for future tests

**Never run a long child synchronously inside a test.** `spawnSync` (and `execSync`,
`execFileSync`) occupies the worker's loop for the child's entire life; any such call longer
than 60 000 ms makes the gate red with no failing test named, and the report points at RPC
infrastructure rather than at your file. Use `spawn` or `execFile` wrapped in a promise, pipe
the child's stdio, accumulate both streams, and resolve on `close` — `close` rather than
`exit`, so the accumulated output is complete before you assert on it. Keep a real child-level
timeout (300 s here) so a wedged child fails one test instead of stalling the suite.

The measured cost of the one site that breached, `test/package-task-gate-parity.test.ts:196`
(the `scripts/package-tasks.ts typecheck` child, cited at `3f59a662`; the call was `:134` at
`b5c13a30` and moved with the awaited conversion, so a bare line number belongs to a
revision):

| Context | Block time | vs the 60 s deadline |
| --- | --- | --- |
| One call alone | 20 517 ms / 15 723 ms | 2.9x / 3.8x under |
| The file alone, total | 36 240 ms | 1.7x under |
| The same file, total, inside the full gate | 68 700 ms | **1.15x over** |

Read the 68 700 ms as that file's **total** blocked time across its two routing cases, not as
one unbroken synchronous block: each case alone measured 20 517 ms and 15 723 ms. What the
deadline measures is how long the queued reply stays **undelivered**, so two consecutive
blocks in one file aggregate past 60 s even though neither reaches it alone. The single-call
figures are also why this looked fine in isolation and only broke in the gate: load
amplification of roughly 1.9x crossed the line, and nothing in the test said so. The breach
conclusion does not rest on the aggregate — the synchronous form reproduced the `onTaskUpdate`
error in this environment and the converted gate reports zero. That conversion keeps a literal
`spawn(` call site on purpose, because `scripts/test-partition.ts:93-103` classifies a file as
integration on that token and this test must stay in the integration tier.

A child that genuinely has to run synchronously belongs at a duration far under the
deadline — treat a few seconds as the ceiling and anything longer as needing the awaited
shape. The sites below are the measurements that decide the question; the worst is 7.2x
under, so they stay as they are.

## What is not the fix

- **Raising the deadline.** No config key exists (`utils.CAioKnHs.js:25` sets no `timeout`),
  and a larger budget only moves the threshold — the worker is still deaf for the child's
  whole life, which is the defect.
- **`--pool=threads`.** Workers do not support `process.chdir`, which this suite depends on
  in 35 files; measured 229 tests red. That trades one infrastructure error for a broken
  suite.
- **Changing `vitest.config.ts` or the runner.** The runner was never stalled. The fix is at
  the test whose child blocks the worker.

## Named follow-ups: same class, measured, deliberately not converted

These were measured so nobody has to re-derive them, and left alone because an unnecessary
conversion is its own risk. Re-measure before converting any of them; the numbers below are
what decided it, and all of them sit far under the deadline.

| Site | What blocks | Measured block time | Margin to 60 s |
| --- | --- | --- | --- |
| `test/schema/tenant-registration-helpers.ts:53` | `spawnSync("bash", [runner])` | 4 330 / 4 300 ms alone; 5 413-5 506 ms at 4-way; 8 298-8 383 ms at 8-way | 7.2x under at the suite's worst measured load |
| `test/schema/tenant-registration-helpers.ts:66` | `spawnSync("psql", ["--version"])` | 2 ms (ENOENT on this host, fails fast) | 30 000x under |
| `test/schema/tenant-registration-helpers.ts:76` | `spawnSync("docker", ["ps", …])` | 59 ms | 1 000x under |
| `packages/llmwiki-kg/ts/src/testing/per-run-database.ts:481` | `spawnSync(process.execPath, …, DROP_SCRIPT)` | 39-42 ms per database, reached only from `exit`/signal hooks | 1 400x under, and never mid-run |
| `test/fixtures/per-run-database.test.ts:402` | `spawnSync(tsx, …)` | 590-678 ms | ~90x under |
| `test/test-typecheck-command.test.ts:16` | `spawnSync` child | 628-2 746 ms per call | ~22x under |
| `test/scripts/fallow-base-precheck.test.ts:109` | `spawnSync` child | 31-84 ms | ~700x under |

`test/schema/tenant-registration-helpers.ts:53` is the one to watch: it is the only site
within an order of magnitude of the deadline under load, and a future suite that raises
`maxWorkers` or grows that runner's work would need its own measurement rather than a
guess.

**THIS TABLE IS A SAMPLE, AND STATING SO IS PART OF THE TABLE.** It was read as a census and is not one:
an enumeration on `b070ceb1` finds **80 synchronous-child call sites in 45 files, of which these seven
are 8.75%** — every citation above resolves, so the rows are true and the set is not complete
(`odd/tasks/gate-of-record-253061bc.md`, "The synchronous-child class, enumerated"). Two consequences
that the numbers force: **the stall is attributed to the file that runs while the block happens in the
file that was imported**, so helper modules (`scripts/`, `*/testing/`, `test/schema/`) are in scope and
are the tier nobody inspects; and **consecutive blocks aggregate**, so a file of many small synchronous
calls is as dangerous as one with a single large call, which is why the unit above is a file's total and
not its slowest call.
