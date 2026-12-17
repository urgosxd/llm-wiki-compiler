# detached-checkout-tripwire

The owner's primary checkout was found detached at `d5173379` (the tip of `feat/mcp-list-pages`, not `main`) while `main` advanced from `3763f934` to `c2fc1838` to `3eecde69`; it has since been restored to `main` by hand. This document is the specification for the smallest honest thing that makes a future detachment loud instead of silent. Read it down to `## Log` before writing anything.

## Specs

S1 — the owner's instruction, verbatim, and the shape of the whole unit.
> **The owner's instruction: "no quiero que se vuelva a cambiar a detached".** Build the smallest honest thing that makes a future detachment loud instead of silent.

S2 — diagnose before proposing; a named mechanism or the word NOT ESTABLISHED.
> **PHASE 1 — DIAGNOSE BEFORE PROPOSING. Do not guess at the cause.** **Name the mechanism if the reflog names it, and say `NOT ESTABLISHED` if it does not.** Do not modify the primary in any way — read only.

S3 — what the hook must print, and what it must not do.
> A `post-checkout` hook that detects "this checkout left HEAD detached" and prints, to stderr, the sha, the branch that was left behind, and the one command that returns. Loud, short, no ceremony.
> **Do not auto-restore.** A hook that changes the checkout it was invoked by is a hook that can fight a human or loop; if you consider it, refuse it explicitly in the record with the reason.

S4 — message shape, one consistent choice.
> **Do not print a warning that reads like a pass**, and do not exit 0 while printing an error-shaped message: pick the shape and be consistent.

S5 — the honest ceiling is a complete answer.
> If M3 shows the hook cannot affect the checkout at all, then the deliverable is the tripwire plus a documented limit, and that is a complete answer — not an unfinished one.

S6 — proof, verbatim, and the tier.
> (1) `git checkout <sha>` → the tripwire fires, quote the output verbatim. (2) `git switch <branch>` → it does NOT fire. (3) A file checkout (`git checkout -- <path>`) → it does NOT fire. (4) Whatever M3 established about exit codes, demonstrated.
> (1) and (2) become committed tests. State the tier `scripts/test-partition.ts` assigns and why — the partitioner scans a test file's own raw text and does NOT follow imports.

S7 — the record must name its own blind spots.
> Name in the record: what the tripwire catches, **what it cannot catch (any detachment by a tool that ignores hooks, and any detachment on a machine where `core.hooksPath` is unset)**, and the fact that `REQUIRED_HOOKS` in `scripts/hooks-wiring.ts:59` does not yet list the new hook — `--verify` will be green with it missing, which is a known open defect that also applies to `pre-merge-commit`. **Add your hook to `REQUIRED_HOOKS` if that list is the right home; if it is not, say why and leave the gap named.**

S8 — allowed surfaces and delivery boundary.
> Allowed surfaces: `.husky/`, `scripts/`, `test/`, `docs/`, `odd/tasks/`, `AGENTS.md`. Nothing else. **Never modify the primary checkout** — read-only there, all writes in this worktree. No push, no merge, no rebase, no force, no `--no-verify`, no `HUSKY=0`. **`pnpm run lint` and `typecheck:tests` are red at the base — pre-existing, never absorbed; never touch `test-typecheck-baseline.json`.** This is delivery infrastructure: `Risk: item 5`, own commit.

## Evidence (measured in this worktree, branch fix/detached-checkout-tripwire, HEAD 3eecde69)

**M1 — the primary's reflog names the shape, not the actor.** `git -C <primary> reflog -30 --date=iso --format='%h %gd %gs'`:
- `d5173379 HEAD@{2026-12-12 16:47:09 -0500} checkout: moving from main to d5173379e8be41eb2ea8055755f735b78e8e915b`
- `3763f934 HEAD@{2026-12-12 20:21:23 -0500} checkout: moving from d5173379e8be41eb2ea8055755f735b78e8e915b to main`
- `d5173379 HEAD@{2026-12-12 23:19:17 -0500} checkout: moving from main to d5173379e8be41eb2ea8055755f735b78e8e915b`
- `3eecde69 HEAD@{2026-12-15 15:28:45 -0500} checkout: moving from d5173379e8be41eb2ea8055755f735b78e8e915b to main`

No `reset:`, `rebase`, `worktree`, `pull` or `merge` entry produced the detachment. Git records the outcome (`checkout` to a bare sha) and never which command form or which tool issued it. **Actor: NOT ESTABLISHED.**

**M2 — a deliberating-detaching family exists, and it is not the primary's cause.** `cat .git/worktrees/*/HEAD` shows 26+ `/tmp/…/fallow-audit-base-cache-*` worktrees holding bare shas, two of them at `d5173379`. Zero repository hits for `worktree add|remove|prune`; the creation comes from the external `fallow` binary (`package.json:126`) reached via `scripts/fallow-ci.sh:148`, and `git worktree add` cannot move the caller's `HEAD`. Grep `checkout --detach` in `scripts/ .husky/ .github/` → only `.github/workflows/ci.yml:232` and `:340`, on a CI runner workspace.

**M3 — the ceiling, measured on git 2.43.0 in a scratch repo.** `$1`/`$2` are old/new HEAD; `$3` is `1` for every HEAD-moving checkout (branch, tag, `-b`, `switch`, `worktree add`) and `0` for every file checkout, where `$1 == $2` is the unchanged HEAD. A non-zero `post-checkout` exit does **not** cancel and does **not** revert: the checkout completes fully and git reports a non-zero status afterwards (`1` for HEAD-moving, the hook's own code for a path checkout). No configuration forbids a detached HEAD — `advice.detachedHead` only silences the advice text; the other probed keys are not real git keys. **Ceiling: TRIPWIRE.**

**M3b — why the tripwire exits 0.** `git worktree add <path> <sha>` fires `post-checkout` inside the NEW worktree (`pwd` = new worktree, `$3=1`, `$1` = 40 zeros). With a hook that exits `1`, `git worktree add` itself exits `1` while the directory, checkout, registration and `rev-parse HEAD` all survive. `pnpm run fallow:ci` drives exactly that plumbing, so a non-zero exit would break a gate this unit does not own. Detection primitive: `git symbolic-ref -q --short HEAD` — exit 0 plus a branch name on a branch, exit 1 and empty output when detached; `rev-parse --abbrev-ref HEAD` prints `HEAD` with exit 0 when detached, so its exit status alone cannot distinguish.

## Design decision

The property "a checkout cannot leave HEAD detached" is not available: a `post-checkout` hook runs after HEAD and the worktree have already moved, and its exit status cannot undo either (S5, measured). What is achievable, and what this unit implements:

1. **A tripwire, not a guard.** Entering a detached HEAD prints a notice to stderr naming the sha, the branch that was left behind, and the command that returns.
2. **Notice shape, exit 0, deliberately.** The hook never exits non-zero, because `git worktree add` propagates a hook failure and `fallow`'s audit-cache worktrees would break (M3b). The message is shaped as a notification, never as `error:`/`fatal:` and never as a pass.
3. **No auto-restore**, refused on the record: a hook that changes the checkout it was invoked by can fight a human, and a checkout that returns to a branch from inside `post-checkout` can re-enter the hook and loop.
4. **Wired, not merely present.** `post-checkout` joins `REQUIRED_HOOKS` so `hooks-wiring.ts --verify` fails when the hook is missing, and `commit-msg` runs `--verify` on every commit.

## Tasks

| ID | Specs | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1-S5 | worker: author `.husky/post-checkout`, wire it into `REQUIRED_HOOKS` | done — Commit: 622942538b12d978a8a901543271912ad7266679 |
| T2 | S6 | worker: committed tests — fires on a sha, silent on a branch, silent on a file checkout; name the partitioner tier | done — Commit: 622942538b12d978a8a901543271912ad7266679 |
| T3 | S7, S8 | worker: extend `AGENTS.md` where it becomes false; name the limits | done — Commit: 622942538b12d978a8a901543271912ad7266679 |
| T4 | S7 | worker: pin the REQUIRED_HOOKS decision and the pre-merge-commit gap in a test | this commit |

## Log

L1 — the Manager's project assignment, verbatim in its operative sentences:

> Project assignment for branch fix/detached-checkout-tripwire:
>
> The owner's primary checkout was found detached at `d5173379` — the tip of `feat/mcp-list-pages`, not `main` — while `main` advanced from `3763f934` to `c2fc1838` to `3eecde69`. It has since been restored to `main` by hand. **The owner's instruction: "no quiero que se vuelva a cambiar a detached".** Build the smallest honest thing that makes a future detachment loud instead of silent. `main` is `3eecde696db8a7c99693b5077e6f0a3bce3b8c9c`.
>
> **PHASE 1 — DIAGNOSE BEFORE PROPOSING. Do not guess at the cause.**
>
> **PHASE 2 — IMPLEMENT the smallest thing M3 permits**
>
> **PHASE 3 — PROVE IT**
>
> **PHASE 4 — the record, and the honest ceiling**

L2 — measurement round 1 (M1-M3) delegated read-only, recorded in `## Evidence` above. M1 could not name the actor and the record says `NOT ESTABLISHED` rather than guessing: the reflog records an outcome, not an author.

L3 — the corroborating lead (`fallow-audit-base-cache-*` worktrees detached at the same sha) was chased and closed as a non-cause: zero repository code creates worktrees, the binary is external, and `git worktree add` cannot move the caller's `HEAD`. Recorded because a plausible-looking cause that is false is worth less than the word NOT ESTABLISHED.

L4 — T1-T3 implemented test-first; no commit made (the work-unit commit is pending close-out, parent-owned). Convention-gate decisions: `#!/bin/sh` with NO `-e` (this hook must never exit non-zero, and `-e` is pinned only for `pre-commit`/`pre-push`); no sourcing of `.husky/lib/node-runtime.sh` and no `llmwiki_hook_use_node` (the hook runs no Node, and that helper exits non-zero when it cannot prove major 24, which would break the exit-0 rule; precedent `.husky/pre-merge-commit`); `"post-checkout"` appended LAST in `REQUIRED_HOOKS` (`scripts/hooks-wiring.ts:59`) so the pinned first-hit `pre-commit` message is unchanged; the new suite reuses `test/fixtures/hooks-git-fixture.ts` and copies only `.husky/post-checkout` into each fixture, preserving mode, matching the fixture's documented per-suite population intent. Commit mode is 100755 (`--verify` checks `mode & 0o111` at `scripts/hooks-wiring.ts:184`). Measured branch detection: `git rev-parse --abbrev-ref 'HEAD@{1}'` yields EMPTY inside `post-checkout` (also `--symbolic-full-name 'HEAD@{1}'` empty), because `HEAD@{1}` is the previous commit, not a symbolic ref; the chosen mechanism is `git rev-parse --abbrev-ref '@{-1}'` validated with `git show-ref --verify --quiet "refs/heads/$candidate"`, measured to yield `main`/`feature` from a branch checkout, empty from an already-detached checkout, and the literal `@{-1}` for a fresh `git worktree add --detach` which the `refs/heads/` check turns into the none branch; no reflog subject text is parsed. Detection primitive is `git symbolic-ref -q --short HEAD` (exit 0 plus branch on a branch; exit 1 and empty when detached); `rev-parse --abbrev-ref HEAD` prints `HEAD` with exit 0 when detached. RED/GREEN: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec vitest run test/post-checkout-tripwire.test.ts` — RED with the hook absent: 2 failed | 1 passed (the firing assertions failed on stderr lacking the tripwire marker; the silent-switch case passed vacuously); GREEN with the hook installed: 3 passed (3). Partitioner tier is `unit` (`node scripts/test-partition.ts unit` lists `test/post-checkout-tripwire.test.ts`; `integration` does not), even though every case runs real git and the hook, because the scan reads the test file's own raw source and does not follow imports while the spawn lives in `test/fixtures/hooks-git-fixture.ts`, whose path is not in `SPAWN_PATTERNS` — the same documented gap as `test/pre-merge-commit-gate.test.ts`. Blast-radius notes while the hook is untracked: `test/hooks-wiring.test.ts` copies hooks from `git ls-files .husky`, so the untracked `.husky/post-checkout` is absent from its fixtures until the parent commits it, making the two fixture-install cases fail on the missing required hook; and `test/package-selection-union.test.ts` is already RED at this base (excluding the new test file: meta=86, orphan=39 with `test/hooks-wiring.test.ts` in meta while `FROZEN_ORPHANS` still lists it), independent of this unit and not touched.

Convention: an informational hook must exit 0 because `git worktree add` propagates a non-zero `post-checkout` and would fail while leaving the worktree in place.

Convention: a hook that runs no Node is exempt from `.husky/lib/node-runtime.sh`, because that helper exits non-zero when no accepted major is proven and would break the exit-0 rule.

L5 — feature close-out and the T4 pin. The feature-close verifier's verdict was ACCEPT with S1-S8 MET; its measured summary: the implementation landed as `622942538b12d978a8a901543271912ad7266679` (six paths: `.husky/lib/node-runtime.sh`, `.husky/post-checkout`, `AGENTS.md`, `odd/tasks/detached-checkout-tripwire.md`, `scripts/hooks-wiring.ts`, `test/post-checkout-tripwire.test.ts`; 293 insertions, 7 deletions), the pre-commit gate passed 14 tests before that commit and `node scripts/hooks-wiring.ts --verify` exited 0, and the `--verify` triple was measured directly: exit 0 with everything present and no output, exit 0 with `.husky/pre-merge-commit` removed (the documented, unchanged gap), and exit 1 with `.husky/post-checkout` removed with stderr exactly `hooks: .husky/post-checkout is missing, so git would skip it and the commit gate would not run.` The gap T4 closes: `test/hooks-wiring.test.ts` holds its OWN three-entry copy of `REQUIRED_HOOKS` (`pre-commit`, `pre-push`, `commit-msg`), so removing `"post-checkout"` from the real list in `scripts/hooks-wiring.ts` broke no committed test — the unit's central wiring decision was unpinned; that stale duplicate is named here as known debt and NOT repaired in this unit. `test/post-checkout-required-hook.test.ts` copies the real script (self-contained: imports only `node:` builtins, no sibling files needed) and the five hooks into a fresh `git init` fixture and asserts the triple; measured RED against a scratch copy of the script with `"post-checkout"` removed from `REQUIRED_HOOKS` (missing-hook `--verify` exited 0 with empty stderr where the pin expects exit 1), GREEN as written (1 test passed), and the existing suites stayed green (14 tests across `test/post-checkout-tripwire.test.ts` and `test/hooks-wiring.test.ts`). Partitioner tier for the new file is `unit` (`node scripts/test-partition.ts unit` lists it; `integration` does not), because `SPAWN_PATTERNS` does not name `fixtures/hooks-git-fixture` and the scan reads this file's own raw source, not its imports. Package-selection union remains RED at the base on its orphan ratchet only (`FROZEN_ORPHANS` still lists `test/hooks-wiring.test.ts`, 40 expected vs 39 derived); the new file lands in `meta` (meta=88, orphan=39, no `FROZEN_ORPHANS` edit needed). `pnpm run lint` remains RED at the base and neither of this unit's two files appears in its output.

Convention: `--verify` requires every `REQUIRED_HOOKS` entry, while `pre-merge-commit` is documented as an intentional gap pinned green by `test/post-checkout-required-hook.test.ts`.
