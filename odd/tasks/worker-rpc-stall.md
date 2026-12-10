# worker-rpc-stall

Remove the worker-RPC stall that makes the gate of record exit 1 with zero failed tests: a hard-coded 60 s `onTaskUpdate` deadline on the vitest worker side, missed because one test blocks that worker synchronously for longer than the deadline. The fix is at the test, never at the runner or the config.

## Specs

S1 — The primary fix. Convert `test/package-task-gate-parity.test.ts:134` from `spawnSync` to an awaited asynchronous child (`spawn`/`execFile` wrapped in a promise). Preserve EXACTLY: the same command (`process.execPath`) and args (`scripts/package-tasks.ts`, `typecheck`, `--package`, `<name>`), the same `cwd` (`REPO_ROOT`), the same inherited environment, a 300 s child-level timeout (new behaviour: SPAWN_TIMEOUT_MS today is only the vitest `it` option, which cannot fire under `spawnSync`), and the same assertions on the result. Do not restructure the test. Amended by T2 after the convention gate found the original claim factually wrong: no child-level timeout exists at b5c13a30.

S2 — The anti-trap, and it is the condition that decides whether the fix is real. Converting to async must not stop checking failure. A case must make the child fail (non-zero exit) and prove the test still FAILS; if asyncisation swallows an exit code, the gate would go green by not testing anything. The guard's teeth are shown by MUTATION, quoted: make the helper resolve a synthesised `{status: 0}` regardless of the child, observe the new case RED, restore, observe it GREEN. A second case must show the hang guard still bites: a child exceeding the timeout yields a non-zero/unknown status that fails the assertions instead of hanging the suite.

S3 — Tier preservation. `scripts/test-partition.ts` classifies a file as integration when its source contains `spawnSync(`, `spawn(`, `execFile(`, `execFileSync(`, `execSync(`, `runCLI(` or a spawning fixture. The conversion MUST keep `test/package-task-gate-parity.test.ts` in the integration tier, verified by `node --experimental-strip-types scripts/test-partition.ts integration | grep package-task-gate-parity` printing the file (99 files in that tier before this change).

S4 — The other blocking sites, measured, and only breaches fixed. `test/schema/tenant-registration-helpers.ts:53` (`spawnSync("bash", [runner])`), `:66` (`spawnSync("psql", ["--version"])`) and `packages/llmwiki-kg/ts/src/testing/per-run-database.ts:481` (`spawnSync(process.execPath, …, DROP_SCRIPT)`). The worker-side deadline is a hard-coded 60 000 ms (`node_modules/vitest/dist/chunks/index.B521nVV-.js:3 const DEFAULT_TIMEOUT = 6e4`), armed at `:21` and `:55-70`, never overridden by `createForksRpcOptions`; no config key exists. A site breaches when its block exceeds 60 s, or sits within a stated margin of it under load. An unnecessary conversion is its own risk: a non-breaching site gets its measurement and a named follow-up, never a blind conversion.

S5 — Acceptance, and it is the whole point. Re-run the gate of record on the merged tree:

```bash
PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//
```

Report file and test counts, failed count, the exact count of `onTaskUpdate` occurrences, and the exit code. Success is exit 0 with `onTaskUpdate` 0 over a population of 1322 files / ~9259 tests and 0 failed tests. If the stall drops to 0 but a test fails, that is not success — report both. If the stall persists, name the file that still blocks, with its probe measurement.

S6 — The record. A maintainer meets this mechanism again: write it into `docs/` alongside the existing engineering records, mechanism-first (the deadline `path:line`, why the reply is missed, and the rule for future tests — never `spawnSync` a long child inside a test), and add its row to `docs/README.md` following that file's table shape. The two surfaces that state the record count (`docs/README.md`, `AGENTS.md`) move with it.

S7 — Rules. Only test files and testing helpers, `odd/tasks/worker-rpc-stall.md` and `docs/`. No production source, no `vitest.config.ts`, no `package.json`, no lockfile, no baselines, no workflows. `pnpm run lint` and `pnpm run fallow:ci` with `FALLOW_BASE` named and the compared-file count stated; a zero-compared run is a failure, not a pass. No push, no branch deletion, no rebase, no force, never `--no-verify`. Then merge into `main` from the primary checkout with `git -C`: primary on `main`, `status --short` empty, or STOP. Note that `git merge` fires `commit-msg` only, so no typecheck or fallow runs on the merge itself — do not claim one did.

## Tasks

| # | Task | Specs | Route | Risk | Status | Commit |
| --- | --- | --- | --- | --- | --- | --- |
| T1 | Create this feature document: Specs, Tasks, Log | S1-S7 | gentle-ai-worker | none | done | pending close-out |
| T2 | Convert the blocking site to an awaited child; add the failure-observed and hang-guard anti-trap cases; prove teeth by mutation and mutation-RED quote | S1, S2, S3, S4, S7 | gentle-ai-worker | none — the anti-trap cases are the test that would catch a swallowed exit code, and S2's mutation quote proves they bite | done | pending close-out |
| T3 | Write the engineering record, its `docs/README.md` row, and move the two record counts | S6, S7 | gentle-ai-worker | none | pending | pending close-out |
| T4 | Run the gate of record and record counts, `onTaskUpdate` count and exit code | S5 | Lead (bash) | none | pending | pending close-out |
| T5 | Fill every `Commit:` with the real SHA from `git log`, record the verdict and the merge, then merge into `main` | S5, S7 | gentle-ai-worker + Lead | none | pending | pending close-out |

## Log

**L1** — the assignment, verbatim:

> # Assignment: remove the worker-RPC stall by unblocking the test that causes it
>
> PRIMARY CHECKOUT: /home/urgosxd/Desktop/ofk/llm-wiki-compiler (main at b5c13a30). You commit on your own branch, then merge into main yourself with git -C (integrate_branch is unusable in this session).
>
> ## The diagnosis is already established. Do not re-derive it.
> The gate of record goes exit 1 with 0 failed tests because of "Error: [vitest-worker]: Timeout calling \"onTaskUpdate\"", attached to no test. Cause, measured:
> - test/package-task-gate-parity.test.ts:134 does spawnSync(process.execPath, args, {cwd: REPO_ROOT, encoding: "utf8"}) for a whole scripts/package-tasks.ts typecheck run, with SPAWN_TIMEOUT_MS = 300_000 at :110.
> - That blocks the worker's event loop 36.4 s alone, 68.7 s inside the gate (1.9x load amplification).
> - birpc's worker-side onTaskUpdate deadline is a hard-coded 60 000 ms (node_modules/vitest/dist/chunks/index.B521nVV-.js:3 const DEFAULT_TIMEOUT = 6e4), armed at :21 and :55-70, never overridden by createForksRpcOptions (utils.CAioKnHs.js:25). No config key exists.
> - A worker deaf for more than 60 s leaves the main thread's reply unread; on unblocking the expired timer runs before the reply is delivered, the promise rejects, and vitest reports it as an unhandled error that forces exit 1.
> - Main-thread event loop never stalled >=1 s in 14 427 samples across three full runs, so it is the worker, not the runner.
> - --pool=threads is not an option: process.chdir is unsupported in workers, 35 files / 229 tests red.
>
> ## Step 1 - the primary fix
> Convert test/package-task-gate-parity.test.ts:134 from spawnSync to an awaited asynchronous child (spawn/execFile with a promise), preserving EXACTLY: the same command and args, the same cwd, the same environment, a 300 s equivalent timeout, and the same assertions on the result. Do not restructure the test.
>
> THE ANTI-TRAP, and this is the condition that decides whether the fix is real: converting to async must not stop checking failure. Add a case, or reuse an existing one, that makes the child fail (non-zero exit) and proves the test still FAILS - if asyncisation swallows an exit code, the gate would go green by not testing anything. Quote that case red before the fix and green-after-fix-but-still-red-on-failure, i.e. prove the assertion still has teeth.
>
> ## Step 2 - measure the other blocking sites, fix only what breaches
> The same class at test/schema/tenant-registration-helpers.ts:53 (spawnSync bash runner) and :66 (spawnSync psql --version), and packages/llmwiki-kg/ts/src/testing/per-run-database.ts:481 (spawnSync DROP_SCRIPT). Measure each: how long does its worker block, alone and under a populated run? Fix the ones that block longer than 60 s, or within a stated margin of it under load (say the margin and why). Report the measured block time for each site whether you fix it or not, and leave the rest with a named follow-up rather than converting all four blindly - an unnecessary conversion is its own risk.
>
> ## Step 3 - acceptance, and it is the whole point
> Re-run the gate of record on your merged tree:
>   PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//
> Report: file and test counts, failed count, the exact count of 'onTaskUpdate' occurrences, and the exit code. Success is exit 0 with onTaskUpdate 0 over a population of 1322 files / ~9259 tests and 0 failed tests. If the stall drops to 0 but a test fails, that is not success - report both.
> If the stall persists, say so and state which file still blocks, with the probe measurement.
>
> ## Step 4 - record it
> The mechanism is worth a record entry where a maintainer will meet it: a hard-coded 60 s RPC deadline plus a synchronously blocked worker produces a red gate attached to no test, and the fix is at the test, not the runner or the config. Write it into docs/ alongside the existing engineering records, and add its row to docs/README.md following that file's table shape. Keep it short and mechanism-first: the deadline path:line, why the reply is missed, and the rule for future tests - never spawnSync a long child inside a test.
>
> ## Rules
> - Only test files and testing helpers. No production source, no vitest.config.ts, no package.json, no lockfile, no baselines, no workflows.
> - pnpm run lint and pnpm run fallow:ci with FALLOW_BASE named and the compared-file count stated; a zero-compared run is a failure, not a pass.
> - No push, no branch deletion, no rebase, no force, never --no-verify.
> - Then merge into main yourself: primary on main, status --short empty, or STOP. Report the merge SHA with both parents. Note git merge fires commit-msg only, so no typecheck or fallow runs on the merge itself - do not claim one did.
>
> ## Report
> The diff, the anti-trap case red then green, the per-site block measurements, the gate's counts + onTaskUpdate count + exit code, the record entry and its README row, every gate with its base, the merge SHA and parents, and anything you could not verify.

**L2** — per-site block measurements taken by the Lead at `b5c13a30` on this host (Node v24.21.0 via nvm, live `pgvector:pg16`), before any edit. The worker-side deadline is 60 000 ms; a site is a breach only above it, or within a stated margin of it under load.

- `test/package-task-gate-parity.test.ts:134` — the only breach. Alone, per call: 20 517 ms and 15 723 ms (file total 36.24 s), matching the diagnosis's 36.4 s. Inside the gate the diagnosis measured 68.7 s (1.9x), i.e. 1.15x OVER the 60 s deadline. Fix.
- `test/schema/tenant-registration-helpers.ts:53` — 4 330 ms and 4 300 ms alone; 5 413-5 506 ms at 4-way concurrency (1.26x, the suite's actual `maxWorkers: 4`); 8 298-8 383 ms at 8-way (1.93x). Worst measured 8.4 s is 7.2x under the deadline. No fix; named follow-up.
- `test/schema/tenant-registration-helpers.ts:66` (`psql --version`, absent on this host so it fails fast with ENOENT) — 2 ms. No fix.
- `test/schema/tenant-registration-helpers.ts:76` (`docker ps --format`, the same class, unnamed in the assignment) — 59 ms. No fix.
- `packages/llmwiki-kg/ts/src/testing/per-run-database.ts:481` (`DROP_SCRIPT` child) — 39-42 ms per database, and reached only from the `exit`/signal hooks, never mid-run. No fix.
- Neighbours of the same class, measured so a later reader does not have to: `test/fixtures/per-run-database.test.ts:402` (`spawnSync(tsx, …)`, 120 s timeout) 590-678 ms; `test/test-typecheck-command.test.ts:16` 628-2 746 ms per call; `test/scripts/fallow-base-precheck.test.ts:109` 31-84 ms. No fix; named follow-up.

**L3** — T2 landed (S1, S2, S3; S4 and S7 are read-only for it). One file changed:
`test/package-task-gate-parity.test.ts`.

- Shape, by the house's closest precedents. `spawn(process.execPath, args, { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"], timeout: timeoutMs })`, both pipes accumulated with `chunk.toString()`, resolved on **`close`** (after stdio drains, which is what makes the stdout assertions sound) — `test/env-examples-and-dotenv-cwd.test.ts:321-338`. `spawn`, not `promisify(execFile)`: `CliRun` must carry `status`, and a promisified `execFile` rejects on non-zero exit with no catch-and-normalise precedent in this house. A hung child must FAIL, never hang the suite — `test/lock-postgres-crash-release.test.ts:237-247`. The literal `spawn(` call site is load-bearing for tier classification (`scripts/test-partition.ts:93-103`); `spawnSync` import removed (a leftover is a `tsc` error).
- Two timeouts, now both real and both documented in the header: the child's own `timeout` (`SPAWN_TIMEOUT_MS`, does the killing) and the `it` option on every case (`SPAWN_TIMEOUT_MS`; under the old synchronous call NEITHER could fire). The helper takes exactly one optional second parameter (`timeoutMs = SPAWN_TIMEOUT_MS`) so the hang guard is observable without a 300 s wait.
- `Convention:` `test/env-examples-and-dotenv-cwd.test.ts:321-338` (spawn + `close`, status-preserving) and `test/lock-postgres-crash-release.test.ts:237-247` (a hung child must FAIL, never hang the suite) are the shapes followed.
- Tier, unchanged: `node --experimental-strip-types scripts/test-partition.ts integration | grep -c 'package-task-gate-parity'` → `1`; `… | wc -l` → `99`.
- Per-case durations, full file, verbose reporter (`vitest run test/package-task-gate-parity.test.ts --reporter=verbose`), load average 4.19 on this host: `@repo/kg` 22 760 ms, `@repo/foundation` 23 287 ms, undeclared-package case 930 ms, hang-guard case 13 ms — 4 passed, no unhandled errors, no `onTaskUpdate` (the file total was 46.99 s of tests, i.e. above the 60 s RPC deadline only when the two routing cases are summed, and no longer blocking the worker at any point).
- RED, leg (i) — the gate of record at `b5c13a30`: exit 1 with `Error: [vitest-worker]: Timeout calling "onTaskUpdate"`, 0 failed tests. Reproduced inside this very slice by the intermediate run below.
- RED, leg (ii) — the hang case against the still-synchronous helper, which ignored the injected bound and ran the whole type-check: `FAIL test/package-task-gate-parity.test.ts > fails a child that outlives its timeout instead of hanging the suite` / `AssertionError: expected null to be 'SIGTERM' // Object.is equality` at the `expect(run.signal).toBe("SIGTERM")` line — 3 passed, 1 failed, `Errors 1 error` and `Duration 94.07s`. That run also re-reproduced the defect: `Error: [vitest-worker]: Timeout calling "onTaskUpdate"`. No timing or tick assertion is used anywhere: the case asserts the signal the child died of, never elapsed time (`AGENTS.md`).
- RED, leg (iii) — the mutation demanded by S2, NOT committed. Helper's last line temporarily `return { status: 0, signal, stdout, stderr };` (a status-swallowing helper), then `vitest run … -t 'teeth'`:
  `FAIL … > reports a non-zero exit instead of swallowing it, so the assertions above have teeth` / `: expected +0 to be 1 // Object.is equality` / `- Expected 1 / + Received 0` — `Tests 1 failed | 3 skipped (4)`, exit 1.
  Mutation reverted by exact-text restore; `sha256sum test/package-task-gate-parity.test.ts` was `492de5b25da2e4a82ba9462ba2ccc28570784b0fe992d3e7576e55efccfb8a27` before the mutation and is the same value after it. Re-run GREEN: `✓ … reports a non-zero exit instead of swallowing it, so the assertions above have teeth 1096ms` — `Tests 1 passed | 3 skipped (4)`, exit 0.
- Gates: `tsc --noEmit` clean; `pnpm run lint` → `ESLint ratchet: 2465 files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression.`
- **Open, pre-existing, out of this task's surfaces:** `pnpm run typecheck:tests` exits 1 with `packages/wiki/src/ingest/web-error-redaction.test.ts: 1 diagnostics exceeds baseline 0`. Neither that file nor `test-typecheck-baseline.json` is modified in this worktree, the ratchet's configuration hash is unchanged (`64ed8f76…`), and `git merge-base --is-ancestor 093fb8dc de346600` shows the baseline re-pin (2026-11-22) predates the last change to that test file (2026-12-05) — a stale-allowance gap that exists at `b5c13a30`, not in this diff. A dry-run `--rebaseline` lists exactly one added entry (that file) and nothing from `test/package-task-gate-parity.test.ts`. Fixing it means editing a baseline, which S7 forbids here.
