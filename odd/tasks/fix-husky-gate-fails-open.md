# fix-husky-gate-fails-open

An absent husky shim must fail closed. Measured defect: `core.hooksPath=.husky/_` with `.husky/_` absent on disk, and `git commit --allow-empty` exits 0 with no hook executed. This document is the specification; read it down to `## Log` before writing anything.

## Specs

S1 — an absent shim must fail closed, not pass silently.
> **Make an absent husky shim FAIL CLOSED.** Today a fresh worktree of this repository commits with zero hooks and nothing says so.
> **Consequence observed: `git commit --allow-empty` succeeded with no hook executed.**
> **This is the worst shape a control can take in this repository's own vocabulary: a gate that appears to exist and does not.**

S2 — the fix must hold in the state that produced the defect.
> **The fix must survive a fresh clone and a fresh worktree with no `node_modules`.** **That is the state that produced the defect.** **A fix that only works after `pnpm install` reproduces it.**

S3 — pre-push carries the same Node exposure as pre-commit, and must reuse the mechanism, not copy it.
> **`.husky/pre-push` carries the identical Node 22 exposure that `pre-commit` had until `a385107e`.** **Apply the same selection mechanism, reusing `pre-commit`'s helper rather than copying it — five private copies of `verdictClause` already taught this repository what copying costs.**

S4 — engines versus the gate require one decided side, reported and pinned.
> **`engines` declares `>=24` while the gate requires exactly 24.** **A host whose only Node is 25 is now re-exec'd to 25 and then refused.** **Do not silently align them: report which side is wrong and why, and pin whichever you choose with a test.**

S5 — test-first, every observable effect, and the ungated case has its own test.
> **One RED test per rule; every observable effect per rule asserted — exit code, exact stderr, and that a refused commit leaves the repository unchanged (no new commit, `git status --porcelain` identical).** **The ungated case needs its own test: a commit attempted where the hook shim is absent must fail, and the assertion is that the commit did not happen.** **Spawned-process tier; say which tier.**

S6 — no observation side.
> **Do not add a watcher, a scheduler, or an observation side — the property is "a commit cannot silently skip the gate".**

S7 — no bypass, Node 24, no secrets.
> **No `--no-verify`, no `HUSKY=0`, ever.** **If you cannot commit, report it.** **Node 24 for every command.** **No `.env`, no keys, no credentials, no provider spend, no adopted test containers (`TESTCONTAINERS_REUSE_ENABLE=false`).**

S8 — delivery boundary.
> **Nothing pushed, no PR, no merge.** **Work-unit commits, Conventional Commits, `Risk: item 5` — this rebuilds the gate every branch passes through.**

S9 — known pre-existing defect carried as a report, not a repair.
> **Known pre-existing defect you must not attempt to fix here: the suite reports `[test-database] adopted running pgvector container` even with that variable false. Name it in your report; another unit owns it.**

S10 — evidence discipline.
> **Report every premise with `path:line`; an absence claim needs the command whose output was empty.**

## Evidence (measured in this worktree, branch fix/husky-gate-fails-open, HEAD 6b1144cc)

Commands and their output, as measured by a read-only probe:

- `git -C <repo> config --show-origin --get-all core.hooksPath` -> `file:/home/urgosxd/Desktop/ofk/llm-wiki-compiler/.git/config` `.husky/_`. The value lives in **uncommitted** clone config, written by husky's installer; `git rev-parse --git-common-dir` confirms it is shared by every worktree of the clone.
- `ls -la <repo>/.husky/_` -> `No such file or directory`. The directory the config names is absent.
- `git ls-files .husky` -> `.husky/pre-commit`, `.husky/pre-push` only. Two tracked files; the shim directory is not among them.
- `prepare` is `husky` at `package.json:47`; husky is a devDependency at `package.json:121`. Neither has ever run in this worktree: `node_modules` is absent, so the config points at a directory only a future install would create.
- Scratch worktree (`git worktree add --detach`, shared config, no `node_modules`): `git commit --allow-empty` -> `commit_exit=0`, `639e462e probe`, no hook output. **Ungated commit reproduced.**
- Fresh clone (`git clone --no-hardlinks`, local config not inherited): `git config --get core.hooksPath` -> empty, exit 1; `.git/hooks` holds only `*.sample`; `git commit --allow-empty` -> exit 0, commit landed. **A fresh clone is ungated too.**
- `.husky/_` is not in the root `.gitignore` (`git check-ignore -v .husky/_` -> no output, exit 1). It self-ignores only once generated, via `.husky/_/.gitignore` containing `*`.
- husky's generated dispatcher fails open by design: a clone's `.husky/_/h:5` is `[ ! -f "$s" ] && exit 0`, and `h:14` is `[ "${HUSKY-}" = "0" ] && exit 0`.
- `engines` at `package.json:120-122` declares `"node": ">=24"`; `.github/workflows/ci.yml:28` is `node-version: [24]`, a single value.
- `test/control-gates.test.ts` parses `ci.yml` without spawning and has no hook-wiring assertion; a grep for hooksPath or husky there yields a comment only (`:205`).
- Commit `a385107e` is **not an ancestor of this branch**: `git branch -a --contains a385107e` -> `fix/pre-commit-node-resolution` only; `git rev-list --left-right --count origin/main...HEAD` -> `0 0`; `git show HEAD:.husky/pre-commit | grep -c LLMWIKI_PRECOMMIT_REEXEC` -> `0`.

## Design decision

The property the brief asks for cannot be literal, and the record says so instead of pretending. Git runs hooks from exactly two places: `core.hooksPath` and `$GIT_DIR/hooks`. Both are local, per-clone, and uncommittable, so **no committed artifact can gate the first commit of a fresh clone**. What is achievable, and what this unit implements:

1. **No checkout that shares this repository's config can point at a directory that does not exist.** The config will name a directory that is committed, so it is present in every worktree with zero install — the exact state that produced the defect.
2. **The wiring is verified rather than assumed.** The install path refuses, with an exact message, when the effective `core.hooksPath` is unset, names a missing directory, or the hooks it names are not executable. A fresh clone is therefore loud at its first install and at its first gate run.
3. **A repo-level check fails whenever the chain is not wired**, so an ungated checkout cannot pass the gate of record silently.

Rejected candidates, with the reason:

- **A guard inside a hook that refuses when `core.hooksPath` names a missing directory — structurally impossible.** The guard would have to run as a hook, and when the path is missing git executes nothing. A guard can only live in the install path, which is what item 2 is.
- **Committing husky's generated `_` directory** — copies vendor internals that are rewritten on every husky bump, whose dispatcher fails open twice (`h:5`, `h:14`), and whose `_/.gitignore` containing `*` fights `git add`. It keeps the ephemeral indirection that is the defect.
- **A verified `prepare` alone** — required, but insufficient: it only helps after `pnpm install`, which S2 rejects.
- **A committed symlink `_` pointing at `.\`** — husky's installer creates `_` as a real directory and conflicts with it.

## Premise corrections carried to the Manager

- **`a385107e` is not on this branch.** The Node-selection helper it introduced (`precommit_major_of`, `precommit_offer`) does not exist here, so S3's "reuse `pre-commit`'s helper" has no referent on this base. Route chosen pending the Manager's sequencing decision: extract one shared shell helper in this unit and have both hooks source it. Reported, not silently assumed.
- **A fresh clone is ungated too**, not only a fresh worktree, because `core.hooksPath` is never inherited by a clone.

## Tasks

| ID | Specs | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1-S10 | worker: author this record | docs(odd): open the husky fail-closed record |
| T2 | S1, S2, S5, S6 | worker: fail-closed wiring + RED test | fix(hooks): refuse to commit when the hook chain is not wired (64a43342); test(hooks): pin the remaining wiring refusals (718945d0) |
| T3 | S3 | worker: shared Node selection for all three hooks | fix(hooks): share one Node selection across every hook (f08207ad); test(hooks): copy the committed hook chain into the fixture (8384af72) |
| T4 | S4 | worker: engines pin + test | fix(engines): stop advertising a Node the gate refuses (cb364b6f); docs(odd): record the S4 decision and the T4 measurements (6274af5c) |
| T5 | S5, S7, S8, S9 | verify: independent verification | ACCEPTABLE as far as evidence goes; full suite green at full population; S1/S2/S5/S7 PARTIAL as recorded in L18 |
| T6 | S1, S3, S5 | worker: repair the full-suite regressions | test(hooks): copy the whole committed hook chain into every hook fixture (5ee174f6); docs(odd): record the T6 regression repair and its full-suite evidence (0d3b071c); docs(odd): complete the T6 row with both commits (b9daf994) |
| T7 | S3, S5 | worker: close the suffix blind spot and correct L16 | test(hooks): pin the hook command count against the suffix blind spot (6cff2f40); docs(odd): correct the L16 overclaim and record the L17 fix (1fa3a8f7) |

## Log

L1 — the human's assignment, verbatim:

Project assignment for branch fix/husky-gate-fails-open:

Make an absent husky shim FAIL CLOSED. Today a fresh worktree of this repository commits with zero hooks and nothing says so.

## The measured defect, from a worktree created today
**`core.hooksPath=.husky/_` while `.husky/_/` did not exist on disk.** **Consequence observed: `git commit --allow-empty` succeeded with no hook executed.** **The commit-time refusal only reproduced once a husky layer was present.** **This worktree is gated today only because a `pnpm exec` incidentally ran the workspace install.**

**The reported mechanism: `.husky/_` is husky's generated shim directory, produced by `prepare: husky`, and it is not committed. `core.hooksPath` is repository config, shared by every worktree. So every fresh worktree, and every worktree whose install has not run, has the config pointing at a directory that does not exist — and git silently runs nothing.**

**This is the worst shape a control can take in this repository's own vocabulary: a gate that appears to exist and does not.** **Every claim that "the commit passed the hook" from such a worktree was false.**

## Your task
**Make the absence loud.**

1. **Establish the mechanism with `path:line` and commands.** **Where is `core.hooksPath` set (committed config, `prepare` script, husky's own installer)?** **What creates `.husky/_`, when, and is it gitignored?** **Reproduce the ungated commit in a scratch worktree or a `mktemp -d` clone and paste the output.**
2. **Decide and implement the smallest change that makes an ungated commit impossible or loudly refused.** **Candidate shapes, and you must justify which:** **a guard that refuses when `core.hooksPath` names a missing directory; a committed shim; a `prepare` that is verified rather than assumed; a check in `test/control-gates.test.ts`'s family that fails when the hook chain is not wired.** **Do not add a watcher, a scheduler, or an observation side — the property is "a commit cannot silently skip the gate".**
3. **The fix must survive a fresh clone and a fresh worktree with no `node_modules`.** **That is the state that produced the defect.** **A fix that only works after `pnpm install` reproduces it.**
4. **Carry the two adjacent hook defects in the same unit, because they are the same file family and the same class:**
   - **`.husky/pre-push` carries the identical Node 22 exposure that `pre-commit` had until `a385107e`.** **Apply the same selection mechanism, reusing `pre-commit`'s helper rather than copying it — five private copies of `verdictClause` already taught this repository what copying costs.**
   - **`engines` declares `>=24` while the gate requires exactly 24.** **A host whose only Node is 25 is now re-exec'd to 25 and then refused.** **Do not silently align them: report which side is wrong and why, and pin whichever you choose with a test.**

## Tests
**One RED test per rule; every observable effect per rule asserted — exit code, exact stderr, and that a refused commit leaves the repository unchanged (no new commit, `git status --porcelain` identical).** **The ungated case needs its own test: a commit attempted where the hook shim is absent must fail, and the assertion is that the commit did not happen.** **Spawned-process tier; say which tier.**

## Constraints
- **Node 24 for every command.** **The pre-commit fix should mean commits no longer need the PATH prefix — if you still need it, that is itself a finding; report it.**
- **No `--no-verify`, no `HUSKY=0`, ever.** **If you cannot commit, report it.**
- **No `.env`, no keys, no credentials, no provider spend, no adopted test containers (`TESTCONTAINERS_REUSE_ENABLE=false`).** **Known pre-existing defect you must not attempt to fix here: the suite reports `[test-database] adopted running pgvector container` even with that variable false. Name it in your report; another unit owns it.**
- **Feature document `odd/tasks/fix-husky-gate-fails-open.md`** with `S#` specs quoting the human's words, `## Tasks`, and `## Log` with L1 verbatim.
- **Nothing pushed, no PR, no merge.** **Work-unit commits, Conventional Commits, `Risk: item 5` — this rebuilds the gate every branch passes through.**
- **Report every premise with `path:line`; an absence claim needs the command whose output was empty.**

L2 — evidence gathered before this record was written: the probe output summarised under `## Evidence`. Ungated commit reproduced in a scratch worktree (exit 0, no hook) and in a fresh clone (no `core.hooksPath` at all).

L3 — decision: the literal property is unreachable because git runs hooks only from `core.hooksPath` or `$GIT_DIR/hooks`, both local and uncommittable. This unit therefore guarantees three things instead: a wired config that names a committed directory, a verified install path that refuses loudly, and a repo-level check that fails when the chain is unwired. Rejected shapes and reasons are recorded under `## Design decision`.

L4 — premise correction: `a385107e` is not an ancestor of this branch, so S3's helper does not exist here. RESOLVED by L19: the helper was extracted in this unit as `.husky/lib/node-runtime.sh`, and `fix/pre-commit-node-resolution` is abandoned rather than reconciled — this branch supersedes it.

L5 — premise correction: a fresh clone is ungated as well, because `core.hooksPath` is never inherited by a clone.

L6 — accepted deviation (T2): neither .husky/pre-commit nor .husky/pre-push sourced husky's generated dispatcher; they were already plain hooks. Removing husky meant git runs them directly instead of under husky's `sh -e`, which would have made a failing gate line fail OPEN when followed by another line. `#!/bin/sh -e` was added as line 1 of both. Accepted: same file family, same fail-open class, gate commands unchanged.

L7 — coverage gap found in review (T2): the missing-directory, outside-work-tree and usage refusal paths were implemented but unpinned; S5 requires every observable effect per rule asserted. Pinned in test/hooks-wiring.test.ts, including the plain statement that a commit in the missing-directory state is not gated, which is the residual hole git leaves uncommittable.

L8 — S3 route: the `a385107e` helper is absent on this branch, so the shared selection was extracted here as `.husky/lib/node-runtime.sh`, sourced by all three hooks (`pre-commit`, `pre-push`, `commit-msg`); the required major is defined once, in that file only. Reconciliation with `fix/pre-commit-node-resolution` is left as mechanical follow-up for the Manager.

L9 — S4 decision applied by the selection: only major 24 is ever selected, so "re-exec into 25, then refuse" cannot happen; with no major-24 node the hook refuses and names the requirement.

L10 — T3 evidence and one open decision.

- Candidate order, one deviation measured: `/usr/bin/node` on this host is `v24.22.2`, so an unconditional well-known-system-path slot makes the required "no Node 24 found" refusal unreachable — and therefore untestable — on any host that ships a distro Node 24. The slot is therefore consulted only when `PATH` carries no `node` at all, which is the broken-PATH case it exists for; `PATH`, `$NVM_BIN`, the `v24*` nvm glob and `LLMWIKI_HOOK_NODE` cover every configured host. Documented in the helper header.
- Naked commit accepted: `git commit` with no `PATH=` prefix re-executed both `pre-commit` and `commit-msg` into `/home/urgosxd/.nvm/versions/node/v24.21.0/bin/node` (v24.21.0) on its own and landed `f08207ad`. S7's "commits no longer need the PATH prefix" holds with no bypass.
- Superseded by L11 (kept for the trail): the helper's absence had to be either copied into that fixture or dropped from `commit-msg`.

L11 — fixture divergence found while landing T3: commit-msg now sources the committed .husky/lib/node-runtime.sh, and the wiring fixture copied a hard-coded subset of .husky, so 3 cases died on dash's `. x: cannot open`. Resolved by driving the fixture's copy list from the repository index instead of a hand-maintained list, so a future committed hook or helper cannot silently diverge from it. Rejected alternatives: a `[ -r ]` wrapper (skips the guard silently when the helper is deleted) and dropping the guard from commit-msg (runs a TypeScript gate through an unvalidated node).

(The owner's reply labels this entry L10; it is L11 here because L10 had already been written and committed when that reply arrived. The paragraph above is the owner's text, verbatim.)

L12 — L11 measured, both states of the bite check: with `.husky/pre-commit` deleted, the index-driven fixture now prints `hooks: .husky/pre-commit is missing, so git would skip it and the commit gate would not run.` (exit 1, no commit); the pre-fix fixture printed `.husky/commit-msg: 19: .: cannot open .husky/lib/node-runtime.sh: No such file` for the same state. `grep -c "cannot open"` over the combined wiring and selection run is 0.

L13 — S4 decision (implemented in T4): `engines` is the wrong side, not the gate. The gate of record is CI on a single node-version 24 and the commit gate requires exactly major 24; `">=24"` advertised 25+ which the chain refuses. Narrowed to `"^24"`, pinned by test/engines-node-range.test.ts against LLMWIKI_HOOK_NODE_MAJOR so the promise and the enforcement cannot drift apart silently. Widening the gate instead was rejected: it admits an untested runtime to the gate of record.

L14 — T4 measured: the pin bites in both directions — mutation to `">=24"` and to `"^25"` each failed both cases with a message naming both values, and each restore passed; `corepack pnpm install --frozen-lockfile` exited 0 (`Already up to date`), so an engines edit needs no lockfile change; `.husky/_` (17 generated files plus its directory) was deleted with the tracked tree unchanged, `core.hooksPath` still `.husky`, and the T4 commits still gated and still naked.

L15 — regression found by independent verification and repaired in T6: the full CI-equivalent run was RED with 7 change-caused failures. scripts/pnpm-invocation.test.ts pinned the literal pre-commit and pre-push bodies and its fixtures copied a single hook file, so the sourced helper was missing from them — the same fixture-divergence class as L11, one file over. Both fixtures now derive their copies from `git ls-files .husky`. test/package-selection-union.test.ts needed the three new test files attributed. Debt accepted by the parent: T3's allowed edit surfaces excluded scripts/pnpm-invocation.test.ts, so the worker could not have kept it green.

L16 — T6 measured: the repair is green at FULL population — 962 files passed | 5 skipped (967), 6970 tests passed | 12 skipped (6982), `1 successful` task, exit 0 (`corepack pnpm exec turbo run test --filter=//`), and `gates:static` reports all 6 passed. Assertion changes, stated exactly: the gate-order pins moved from FULL-BODY equality to SUFFIX equality, so the order is still pinned but a command inserted EARLIER in a hook became invisible — a narrowing, closed in L17; the foreign-runtime case asserts the refusal message the shared helper actually prints, which no longer names the running version (only the deleted private copy interpolated it), so that detail stopped being asserted; `expectRefusedCommit` was tightened from "not zero" to exactly `EXIT_UNWIRED`.

L17 — the narrowed gate-order assertion, found by re-verification: replacing full-body equality with suffix equality left an extra command inserted EARLIER in a hook invisible (bit-tested: green with the insertion). Closed by pinning the command count in scripts/pnpm-invocation.test.ts, bit-tested red in both hooks. The record's own L16 sentence claiming no assertion was weakened was corrected here, because a record that overstates its coverage is the same defect as a gate that only appears to exist.

L18 — closing record. Branch fix/husky-gate-fails-open, nothing pushed, no PR, no merge. Independent verification (an agent that implemented none of this) returned: ACCEPTABLE to merge as far as evidence goes, with the full suite green at full population in its own scratch copy (962 files passed | 5 skipped of 967; 6970 tests passed | 12 skipped of 6982; 1 successful; exit 0) and gates:static 6/6.

Per-S# verdicts at close, unchanged from the verifier's first pass except where noted:
S1 PARTIAL — missing and non-executable sibling refusal proven (exit 1, exact stderr, commit did not land); the state where core.hooksPath names a missing directory still commits silently ungated.
S2 PARTIAL — a wired worktree, including a fresh one, is gated with no install; a fresh clone is not, because core.hooksPath is never inherited and no committed artifact can supply it.
S3 PASS — one shared helper, sourced by all three hooks; no version literal, nvm path or candidate list in any hook body.
S4 PASS — engines.node "^24", pinned to LLMWIKI_HOOK_NODE_MAJOR by test/engines-node-range.test.ts.
S5 PARTIAL — every refusal asserts exit code, exact stderr and an unchanged repository; the ungated case is asserted as the documented residual SUCCEEDING, which is the opposite of the wording the brief used, and is stated as such.
S6 PASS — no watcher, scheduler or observation side.
S7 PARTIAL — Node 24 enforced for the whole chain and naked commits proven; whether any commit used --no-verify or HUSKY=0 is unverifiable, because git records no hook-execution evidence in commit objects, reflog or messages.
S8 PASS — every commit on the branch against origin/main is Conventional and Risk: item 5 is recorded; nothing pushed.
S9 PASS (as a report) — the suite still logs the reusable/adopted pgvector container lines with TESTCONTAINERS_REUSE_ENABLE=false; this branch touches no test-database file and did not attempt the repair.
S10 PASS — premises carry path:line, with the caveat that the husky shim claim in ## Evidence is no longer re-checkable here because husky and .husky/_ were removed.

Residual, bounded and not repairable in git: a fresh clone and a core.hooksPath naming a missing directory both commit silently ungated. Everything else refuses loudly or is impossible by construction.

Named follow-ups, not part of this unit:
1. .husky/lib/node-runtime.sh needs no reconciliation: fix/pre-commit-node-resolution (a385107e) is abandoned per L19(a) and this branch supersedes it, so there is nothing to reconcile and no action remains.
2. The three new guards run only in the full suite; they are FROZEN_ORPHANS, so no affected/selective run selects them by package filter.
3. core.hooksPath is clone-shared config: it was rewired from .husky/_ to .husky in the main clone, so every worktree of that clone (~459 listed) now resolves .husky against its own tree. Worktrees on branches predating this change are gated by their own older hooks.

L19 — Manager ruling after this branch was reported complete: (a) fix/pre-commit-node-resolution / a385107e is ABANDONED and will not be merged; this branch supersedes it, its finding (the ungated worktree) is what this unit fixed, and no merge, reconciliation or cherry-pick is to be attempted. (b) The blast radius is ACCEPTED: core.hooksPath was rewired in the clone-shared .git/config and every worktree of that clone now resolves .husky against its own tree; older-branch worktrees being gated by their own older hooks is accepted as shipped history, and no compatibility shim will be added. (c) The branch was rebased onto main at b6a071a4 with a proven-empty changed-file intersection.
