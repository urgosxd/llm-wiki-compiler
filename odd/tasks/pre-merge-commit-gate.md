# pre-merge-commit-gate

Merge commits are ungated as a class: git dispatches `pre-merge-commit` only when a file of that name
exists under `core.hooksPath`, and `.husky/` had none, so a merge ran `commit-msg` alone. This
document is the specification; read it down to `## Log` before writing anything.

## Specs

S1 — a merge commit must run the commit gates, and the measured defect is that it ran none of them.
> **"Git routes merge-commit creation through the `pre-merge-commit` hook, and chains it to `pre-commit` only when `.husky/pre-merge-commit` exists."**
> **"During the merge of `feature/contradiction-surfaces` only `commit-msg` fired"** — `fallow:ci`,
> `tsc --noEmit` and `typecheck:foundation` did not run, so a guard that exists for one path silently
> did not fire for another, and non-firing was indistinguishable from passing.

S2 — delegate, do not duplicate.
> **"Delegate, do not duplicate."**

S3 — the hook must block.
> **"A hook that runs but does not block is a log line, not a guard."**

S4 — run what is sound, and record why the rest is excluded.
> **"Run the subset that is SOUND at pre-merge-commit, and record the reason the rest is excluded"**

S5 — proof, not presence.
> **"Turn at least (1) and (3) into committed tests."**

S6 — the record states scope and exclusions.
> **"State the new hook's scope and its exclusions."**

S7 — the refused merge, diagnosed and fixed at the cause.
> **"Diagnose the one dead-code, and fix the CAUSE"** / **"Do not weaken the gate to make it pass."** /
> **"Write the missing `odd/tasks/` record now"**

S8 — the wiring gap stays open.
> **"Record the `REQUIRED_HOOKS` gap (`scripts/hooks-wiring.ts:59` omits `pre-merge-commit`, so `--verify` is green with the gate deleted) as an open defect, not as fixed."**

## Evidence (measured on this branch; every number below was observed, not inferred)

- **M1, the vacuity interaction.** `FALLOW_BASE` and `FALLOW_CI_REQUIRE_DISTINCT_BASE` are unset in
  the ambient local configuration, and CI sets the second (`.github/workflows/ci.yml:330`). At a true
  pre-merge-commit state (`HEAD == merge-base(main, HEAD) == HEAD`, `MERGE_HEAD` set, merged content
  staged), `sh -e .husky/pre-commit` exits **0** with the `refs/heads/main already contains everything
  this checkout has` WARNING on stderr, and `fallow:ci` reports `changed_files_count=1` for a one-file
  merge — a real comparison. With `FALLOW_CI_REQUIRE_DISTINCT_BASE=1` exported, the same state exits
  **2** at `fallow:ci` and `tsc`/`typecheck:foundation` are never reached. So unconditional delegation
  is sound in the ambient configuration, and refuses every merge only under the CI-only variable.
- **M2, firing without a reinstall.** husky is not a dependency (`package.json` `prepare` is
  `node scripts/hooks-wiring.ts`; `grep -c husky package.json` → 0), `.husky/_` does not exist, and
  `core.hooksPath` is `.husky` (written at `scripts/hooks-wiring.ts:228`). Git runs
  `<core.hooksPath>/<hook>` directly, so a new file fires with **no reinstall** given the exact hook
  name and the executable bit (`EXECUTABLE_BITS 0o111`, `scripts/hooks-wiring.ts:68`). Firing was
  observed, not assumed.
- **The empty-merge boundary.** `scripts/check-fallow-report.mjs:77-80` refuses a report with
  `changed_files_count === 0` (exit 2) — but the condition that decides it is whether the RESOLVED
  COMPARISON BASE already contains everything `HEAD` has, not `base == HEAD`; with `origin/main`
  trailing local `main` the same empty merge is a real comparison and LANDS (measured, exit 0).
- **The gate's scope, by delegation.** `.husky/pre-merge-commit` `exec`s `.husky/pre-commit`, so a
  merge runs `fallow:ci` (`.husky/pre-commit:26`), `tsc --noEmit` (`:27`) and `typecheck:foundation`
  (`:32`) and nothing else. A refusal at gate one leaves the other two UNREACHED, not passed.
- **Excluded paths, stated.** A fast-forward merge creates no merge commit, so git dispatches
  nothing (measured: `Fast-forward`, exit 0, no hook line, no gate output); it is sound because no
  new tree and no new commit enters — every commit it moves onto was already created through
  `pre-commit` on its own branch. Completing a CONFLICTED merge never runs `pre-merge-commit` either;
  the concluding `git commit` runs `pre-commit`, the same three gates (verified).
- **Commit `71476f2ddfe8200d1fd48e4c311dc4deea061486`** carries the hook, the two suites, the shared
  fixture, and the two record edits: parent `c2fc1838`, six paths.
- **The refusal that followed, and its cause.** `fallow:ci` refused the merge on **one unresolved
  import**: `test/fixtures/hooks-git-fixture.ts` `"../.."`, `dead_code_introduced: 1` with
  `changed_files_count: 318` in the merge state and never 0 — so exit **1**
  (`scripts/check-fallow-report.mjs:82-89`), not the exit-2 vacuity path.
- **The false green, measured three ways on `71476f2d` at base `c2fc1838`:** built worktree (`dist/`
  present) → `changed_files_count: 6`, `0` dead code introduced, exit **0**; fresh clone with no
  `dist/` → same 6 files, `dead_code_introduced: 1` naming the fixture, exit **1**; fresh clone plus
  a stub `dist/index.js` + `dist/index.d.ts` → exit **0** again. `fallow` reads the base string of a
  `new URL("<path>", import.meta.url)` call as a module specifier, and a directory specifier resolves
  through the root `package.json` `main` (`./dist/index.js`). Cache state is NOT the difference: in
  the built worktree both the warm-cache and the cold-cache runs exit 0 with 0 sidecar WARNs.
- **The fix, measured in two states.** `REPO_ROOT` is now
  `path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")`
  (`test/fixtures/hooks-git-fixture.ts:66`): branch cold cache, `dist/` present → exit 0,
  `changed_files_count: 6`; branch cold cache, `dist/` ABSENT → exit 0, `changed_files_count: 6`,
  fixture absent from the report. **The merged-state clause that stood here was WRONG and is replaced:**
  against a base that IS the merge's first parent (`origin/main` at main's tip, so
  `merge-base(origin/main, HEAD) == HEAD`), the same 318-file changeset with `dist/` ABSENT measured
  `Fallow CI: 2 dead-code, 0 complexity, 0 duplication introduced since d5173379… (verdict fail)` →
  **exit 1**, `dead_code_introduced: 2`, naming
  `test/dimensions/wiki-projection-sole-writer.test.ts:80` and
  `test/fixtures/no-database-skip-census.ts:61` (both `"../.."`) — pre-existing findings promoted to
  introduced by the BASE, not by the branch. With a stub `dist/index.js` the same run was exit 0 with
  those two as inherited. The Manager's first refusal reported `dead_code_introduced: 1` against base
  `c2fc1838`; the difference is which commit `origin/main` named in each clone, not the fix.
- **T4, the repair, measured in the honest environment.** The same no-specifier form applied to both
  inherited sites (`test/fixtures/no-database-skip-census.ts:66`,
  `test/dimensions/wiki-projection-sole-writer.test.ts:85`). Neither binding is exported and neither
  is compared as a string: the census one is used as a child's `cwd` (`:248`), in
  `relative(REPO_ROOT, …)` (`:253`) and `join(REPO_ROOT, file)` (`:265`); the sole-writer one in
  `relative(REPO_ROOT, full)` (`:182`) and `join(REPO_ROOT, …)` (`:210`, `:211`, `:217`). **MERGED
  state, `dist/` ABSENT, cache cold, through `bash scripts/fallow-ci.sh` → exit 0** — `Fallow CI: 0
  dead-code, 0 complexity, 0 duplication introduced since d5173379… (verdict pass; 3 dead-code, 0
  complexity, 0 duplication inherited, not counted)`, `changed_files_count: 318`,
  `dead_code_introduced: 0`, and no `"../.."` anywhere in the report. **That inherited count is
  SHAPE-DEPENDENT, so both numbers are recorded:** a real `node_modules` install reports **2**
  inherited — the two unused exports at
  `packages/wiki/src/dimensions/wiki/page-source-seam.ts:349` and `:708` — while the minimal install
  this run used reported **3**, the third being `@repo/kg` specifiers in
  `test/dimensions/kg-forget.test.ts:34-37` that a real install resolves. The verdict and
  `dead_code_introduced: 0` are identical under both. Branch, `dist/` ABSENT, cold →
  exit 0, `changed_files_count: 10`, `dead_code_introduced: 0`; branch, `dist/` present → exit 0.
  Owner suite `test/dimensions/wiki-projection-sole-writer.test.ts` (the importer of the census
  module) 7/7; hook suites 6/6 and 11/11, and 6/6 under each hostile `FALLOW_*` variant.
- **A measurement caveat worth keeping.** A `node_modules` symlinked from another worktree makes the
  audit report spurious *unused dependency* findings attributed as introduced
  (`@repo/foundation`), because the installed workspace links do not match the clone's `package.json`
  set. The numbers above come from a clone with no fake install — only `node_modules/.bin/fallow`,
  which is all `scripts/fallow-ci.sh` needs.
- **`REQUIRED_HOOKS` — OPEN DEFECT.** `scripts/hooks-wiring.ts:59` lists
  `["pre-commit", "pre-push", "commit-msg"]` and not `pre-merge-commit`. Measured: with
  `.husky/pre-merge-commit` removed, `node scripts/hooks-wiring.ts --verify` exits **0**; with
  `.husky/pre-commit` removed it exits **1**. So the wiring check is green while the merge gate is
  absent, and the merge-gate fixture suite is the only thing that would catch a deleted hook.

## Tasks

| ID | Specs | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1-S6 | worker: hook, both suites, shared fixture, the two record edits; then independent verify | `71476f2ddfe8200d1fd48e4c311dc4deea061486` |
| T2 | S7, S8 | worker: diagnose the refusal, fix the cause, author this record | `8401a0585f4fe27c88bbe8b66cc798d231f62b10` |
| T3 | S7 | worker: record the whole-tree and build-artifact findings in `docs/fallow-gates.md` | `8401a0585f4fe27c88bbe8b66cc798d231f62b10` — same commit as T2 |
| T4 | S7 | worker: apply the no-specifier form to the two inherited sites; correct both records to the reproduced numbers | `8401a0585f4fe27c88bbe8b66cc798d231f62b10` |

## Log

L1 — the Manager's original instruction, verbatim:

> Close a guard gap that was measured during the last merge: **merge commits are ungated as a class.**
> `main` is `c2fc1838851404efaf6c31d9f2f3958da0a98089`.
>
> ## The measured defect
>
> Git routes merge-commit creation through the `pre-merge-commit` hook, and chains it to `pre-commit`
> only when `.husky/pre-merge-commit` exists. `.husky/` holds `commit-msg`, `lib`, `pre-commit`,
> `pre-push` and **no** `pre-merge-commit`. During the merge of `feature/contradiction-surfaces` only
> `commit-msg` fired: `fallow:ci`, `tsc --noEmit` and `typecheck:foundation` did **not** run. The
> publication was not weakened — its tree was provably the gated one — but the class is open: a guard
> that exists for one path and silently does not fire for another, where non-firing is
> indistinguishable from passing.
>
> ## PHASE 1 — MEASURE FIRST. Two premises decide the whole design, and one of them may make the
> naive fix actively harmful.
>
> **M1 — the vacuous-base interaction. Measure this before writing a single line, because a blind
> delegation may make EVERY merge fail.**
> `.husky/pre-commit` runs `fallow:ci`, and `scripts/check-fallow-report.mjs` refuses a vacuous
> comparison when `merge-base(FALLOW_BASE, HEAD) == HEAD` (exit 2). At pre-merge-commit time the merge
> commit does not exist yet, so `HEAD` is still the first parent — the tip of `main` — and
> `merge-base(main, HEAD)` is `HEAD` itself. If that is right, a `pre-merge-commit` that delegates to
> `pre-commit` unconditionally would refuse every merge.
> Establish it by execution in a scratch clone: create a branch, make a commit, then run
> `.husky/pre-commit` at a state where `HEAD` is the base, and report the exit code and the exact
> message. Report `FALLOW_BASE`, `FALLOW_CI_REQUIRE_DISTINCT_BASE`, and the base-resolution logic you
> read in `scripts/check-fallow-report.mjs` with `path:line`. If the naive delegation does block every
> merge, say so plainly — that turns this unit from "add a hook" into "add a hook that runs the subset
> that is sound here, and record why the rest cannot be".
>
> **M2 — does a new `.husky/<hook>` fire without a reinstall?**
> The husky major version decides this: v9 registers every hook through `core.hooksPath` and a wrapper
> per hook name, so adding `.husky/pre-merge-commit` works with no reinstall; v8 copies hooks into
> `.git/hooks` at install time, so a new hook name does nothing until husky is re-installed. Report:
> the husky version from `package.json` and the lockfile, the value of `core.hooksPath`, the contents of
> `.husky/_/`, and whether a wrapper for `pre-merge-commit` already exists there. **A hook file that
> `.git/hooks` never sources is exactly the defect this unit exists to fix, so file existence is not
> evidence of firing — you must observe it fire.**
>
> **M3 — what does `pre-commit` actually run, in order, with its failure modes?** Read
> `.husky/pre-commit` and list each command, whether it gates or only reports, and what its exit code
> means. `AGENTS.md` states `fallow:ci` is at `.husky/pre-commit:26` and `tsc --noEmit` at `:27` —
> resolve those against the file rather than trusting them.
>
> ## PHASE 2 — IMPLEMENT, from the measurements
>
> Create `.husky/pre-merge-commit`. Constraints on the design:
>
> - **Delegate, do not duplicate.** Calling the existing `pre-commit` is preferred over copying its
>   command list; a second copy is the drift class this repository has already paid for twice (three
>   copies of the claim DDL, only two gated). If M1 forces a different subset, say so and make the
>   difference explicit in a comment stating WHY, not what.
> - **Run the subset that is SOUND at pre-merge-commit**, and record the reason the rest is excluded,
>   in the hook and in the record. An excluded check with a stated reason is a limit; an excluded check
>   without one is an omission.
> - **A hook that runs but does not block is a log line, not a guard.** Whatever the hook checks must
>   exit non-zero on failure so the merge aborts.
> - Match the existing hooks' style and shell.
>
> ## PHASE 3 — PROVE IT FIRES, AND PROVE IT BLOCKS
>
> Structural presence is not evidence. In a scratch clone (never in this worktree, never against the
> shared test database):
>
> 1. Create a merge commit and show the hook executing — quote the output.
> 2. Create an ordinary commit and show the checks do NOT run twice.
> 3. Make the hook's gate fail deliberately (a scratch mutation) and show the merge is REFUSED — quote
>    the exit code and the message.
> 4. Show a clean merge still succeeds, so the hook is not blocking unconditionally.
>
> Turn at least (1) and (3) into committed tests. A test that spawns a child process is classified as
> integration by `scripts/test-partition.ts` — name the tier you placed it in and why. Do not add a
> wall-clock assertion; print durations, assert counts.
>
> ## PHASE 4 — the record
>
> `AGENTS.md` describes the hooks (`.husky/pre-commit:26`, `.husky/pre-push:32`) and is a document with
> inbound citations: before editing it, check that the citations you touch still resolve, and cite
> sections where a line number into living prose would expire. State the new hook's scope and its
> exclusions.
>
> ## CONSTRAINTS
>
> - Allowed edit surfaces: `.husky/`, `test/`, `docs/`, `AGENTS.md`. Nothing else. No source, no schema,
>   no baseline.
> - Never touch `test-typecheck-baseline.json`; `pnpm run lint` is red at the base with 10 violations in
>   7 files and `typecheck:tests` is red at base — both pre-existing, neither to be absorbed.
> - No push, no merge, no PR, no rebase, no force, no `--no-verify`, no `HUSKY=0`, no branch deletion.
> - Commit in a work unit with a Conventional message; this touches delivery infrastructure, so
>   `Risk: item 5` and its own commit.
> - Report: M1-M3 with `path:line` and exit codes; the hook's final content; the four Phase-3
>   observations with quoted output; the tests you added and their tier; the record change;
>   `Risk: item N (reason)`. If M1 shows the naive delegation would block every merge, that finding is
>   the deliverable as much as the hook is — report it before implementing anything else.

L2 — the follow-up instruction after the commit was refused, verbatim in its operative passages
(elisions marked):

> Your commit `71476f2d` is in a FAILING state that my acceptance evidence called green, and the
> diagnosis is forwarded (`result:diagnose-dead-code-finding#1`). Read it first — it overturns two
> things you and I both reported.
>
> ## What is actually true
>
> - The finding is OURS: `test/fixtures/hooks-git-fixture.ts:56` —
>   `export const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));`. fallow reads the
>   `new URL(<base string>, import.meta.url)` form as a MODULE SPECIFIER, so it reports an **unresolved
>   import** `"../.."`, and `check-fallow-report.mjs:82-89` (introduced findings → exit 1) refuses. It
>   is not the exit-2 vacuity path; `changed_files_count` was 6 on the branch and 318 in the merge
>   state, never 0.
> - The same shape already exists at `test/fixtures/no-database-skip-census.ts:61` and
>   `test/dimensions/wiki-projection-sole-writer.test.ts:80` — **inherited**, not counted against us.
> - **[…]** **Your `fallow:ci` "exit 0, 0 dead-code, changed_files_count=6" from the commit does not
>   reproduce.** Three cold-cache runs (branch clean, merge state, full script) all fail with this one
>   finding.
>
> ## Task 2 — fix the CAUSE, without weakening the gate
>
> Decide in this order and say which you chose and why:
>
> (A) **A documented, general rule** — does fallow 2.82.0 document a way to declare the
> `new URL(<string>, import.meta.url)` form as a non-specifier (an ignore/pattern/parser option, or a
> config file this repo already has)? Read the tool's own docs/`--help`, do not guess. Prefer this ONLY
> if the rule is general enough to classify the NEXT test fixture correctly — including the two
> inherited instances — and if it creates no exclusion for our file specifically. If it clears
> inherited debt too, so much the better; note it.
>
> (B) **If no such documented rule exists**: change line 56 so it stops handing fallow a specifier,
> e.g. computing the root from `fileURLToPath(import.meta.url)` with `path.dirname`/`path.resolve`
> instead of `new URL("../..", import.meta.url)`. Keep the exported value and type identical — it is
> test-only and no assertion may change. This is a code change, not an exemption.
>
> (C) If neither is possible without weakening the gate, **STOP and report** — that is the owner's
> decision, not yours.
>
> FORBIDDEN: a `fallow` exclusion naming our file, an ignore comment, narrowing `--gate new-only`,
> editing `check-fallow-report.mjs` or `fallow-ci.sh` to pass, or touching either baseline. Do not
> "fix" the two inherited instances unless (A) covers them generically.

Editor's note, added at close-out and marked as an addition rather than a change to the quoted
instruction: the `test/fixtures/hooks-git-fixture.ts:56` in that quote was the BINDING at the time it
was written (the file has since grown a doc comment); the binding is now
`test/fixtures/hooks-git-fixture.ts:66`, and line 56 is inside that comment. Read every `:56` above as
":66".

L3 — author evidence, six rounds and the commit; this entry closes **T1**, and its last item closes
**T2** and **T3**.

- **Round 1 — design from the measurements, then implement.** Read the three forwarded premises first
  and built on them instead of re-deriving. Created `.husky/pre-merge-commit` as pure delegation
  (`hook_dir`/`case $0` resolution in the siblings' style, one attribution line on stderr, then
  `exec "$hook_dir/pre-commit"`), plus the five-case spawned-process suite. RED was observed before
  the hook existed: `Tests 2 failed | 3 passed (5)`, the failures being `expected '' to contain
  'pre-merge-commit: running the commit …'` and `expected +0 not to be +0` (a merge with a failing
  gate landed). GREEN after `chmod +x`: `5 passed (5)`.
- **Round 2 — the independent verifier's three corrections.** It measured an empty merge LANDING with
  exit 0 while `origin/main` trailed local `main`, so the record's causal chain (`base == HEAD`, so
  zero compared files) was wrong: rewritten to the condition that decides it (the resolved comparison
  base already contains everything `HEAD` has) with the converse explicitly denied; the
  `scripts/static-gates.ts` citation corrected to `:127-137`; and the two excluded merge paths
  (fast-forward, conflicted completion) added with their reasons — an excluded path with no reason is
  an omission. A sixth case pinned the fast-forward exclusion, made falsifiable by putting the merge
  in the state where the hook DOES fire (`--no-ff`): `1 failed | 5 passed (6)`, then `6 passed (6)`.
- **Round 3 — de-duplication, and a self-correction.** `fallow:ci` refused the first commit attempt with
  `1 duplication introduced`, 11 lines, 2 instances: the two suites' fixture preamble. Extracted
  `test/fixtures/hooks-git-fixture.ts` (root, hooks directory, child-process runner, temp-directory
  registry, `git init` + identity) and left each suite's fixture POPULATION where it was, because "the
  whole committed chain" and "the two files under test" are different intents. I first reported that
  `test/hooks-wiring.test.ts` had changed tier; diffing the two lists instead of reading the counts
  showed the file that moved was **my own suite**, and that hooks-wiring stays in `integration` only
  because its source still contains the literal `"spawn("`.
- **Round 4 — two rulings on what the de-duplication had exposed.** The shared runner was passing the
  caller's environment through, so an exported `FALLOW_BASE` or `FALLOW_CI_REQUIRE_DISTINCT_BASE`
  could reach the fixture's stub gate: both are now deleted by default (deleted, not blanked) with
  `extraEnv` still winning, proven at the runner boundary (before `{"FALLOW_BASE":"/nonexistent"}`,
  after `{"FALLOW_BASE":null}` while an explicit value still arrives). The partition drift was
  recorded rather than fixed, in the Test Execution Policy section of `AGENTS.md`, because the repair
  lives in `scripts/test-partition.ts`.
- **Round 5 — the note was incomplete in a way that could bite.** A reader would have concluded that
  hooks-wiring must still contain a spawn call; the note now states that the partitioner scans RAW
  TEXT, comments and string literals included, and names the banned-token entry (`:355`, verified
  against the file immediately before writing) that keeps that suite in `integration`.
- **Round 6 — a file that declared its own tier wrongly.** The suite header still said
  `spawned-process (integration)` while `AGENTS.md` and the partitioner said `unit`; the header now
  states both facts and why they do not contradict, so the next reader does not "correct" it back.
- **The commit.** `71476f2ddfe8200d1fd48e4c311dc4deea061486`, parent `c2fc1838`, six paths:
  `.husky/pre-merge-commit`, `AGENTS.md`, `docs/wiki-event-sourced-topology.md`,
  `test/hooks-wiring.test.ts`, `test/pre-merge-commit-gate.test.ts`,
  `test/fixtures/hooks-git-fixture.ts`. Acceptance evidence called it green; the merge that followed
  was refused by `fallow:ci` on one finding, which is L2's subject and this entry's next item.
- **The false-green mechanism, and the fix (closes T2, T3).** Reproduced in this worktree at
  `71476f2d`: warm cache exit 0, cold cache exit 0, 0 sidecar WARNs — so the cache was not the
  difference. Isolated in a clone of the same commit: no `dist/` → exit 1, `dead_code_introduced: 1`,
  `test/fixtures/hooks-git-fixture.ts` `"../.."`; a stub `dist/index.js` + `dist/index.d.ts` → exit 0.
  The mechanism is that fallow reads the `new URL` base string as a specifier and a directory
  specifier resolves through the root `package.json` `main` (`./dist/index.js`), so a BUILT worktree
  cannot see this class of finding and a fresh checkout cannot miss it. Option (A) was rejected on
  evidence: `fallow explain unresolved-imports` prescribes fixing the specifier, restoring the file,
  installing the package or aligning tsconfig aliases, and `fallow config-schema` exposes only
  `rules.unresolved-imports` (a severity — disabling real detection), `ignorePatterns` (whole files
  excluded from analysis) and the dependency/export ignores; no specifier-level lever exists, and the
  root `.fallowrc.json` was outside that round's surface. Option (B) was taken: `REPO_ROOT` is
  computed with `path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")`
  (`test/fixtures/hooks-git-fixture.ts:66`), no specifier handed to the analyzer, exported type and
  value unchanged in use (the old form carried a trailing separator; every consumer passes it to
  `path.join` or uses it as a child's `cwd`). Proven with `dist/` present (exit 0) and `dist/` ABSENT
  (exit 0) on the branch, and in a merge state at the Manager's comparison base (exit 0,
  `changed_files_count: 318`+1 untracked symlink, 0 introduced). The two inherited instances of the
  idiom are recorded as open debt in `docs/fallow-gates.md`, not fixed here. This record was written
  in the same round, because the Manager's original surface excluded `odd/tasks/` — which is why the
  sibling `fix-husky-gate-fails-open.md` existed and this document did not.

L4 — the FAIL, the base-collapse mechanism, and the two-file repair; this entry closes **T4** and
corrects the numbers T2 proper had claimed.

- **The FAIL.** Independent verification refused the unit. The fix itself was sound and weakened
  nothing — our file in no finding, the `dist`-absent branch run exit 0, `dead_code_introduced: 0` —
  but the MERGED state was RED in the honest environment: `dist/` absent, 318 compared files, base =
  the merge's first parent → exit 1 with `dead_code_introduced: 2`, naming the two INHERITED `"../.."`
  sites. With a stub `dist/index.js` the same tree was exit 0. So the merge gate's verdict on this
  tree was still decided by a build artifact, now through two files the branch did not write.
- **The mechanism, recorded because the BASE is the whole story.** `scripts/fallow-ci.sh:62` binds
  `BASE_REF` from `origin/main`; `:87` computes `merge-base("$BASE_REF", HEAD)`. In a clone whose
  `origin/main` is the merge's first parent, that merge-base IS `HEAD`, so the changeset becomes the
  whole 318-file INCOMING side — every file the merge brings from the other side, whoever wrote it —
  and pre-existing findings inside those files are attributed as introduced *because the base already
  contained `HEAD`*. The promotion is a property of the BASE, not of whose files they are. The
  Manager's original refusal reported `dead_code_introduced: 1` against
  base `c2fc1838` because that clone's `origin/main` pointed at the fork point; this reproduction
  reported 2 against a first-parent base. Different `origin/main`, not different code, and the earlier
  records attributed the difference to the fix.
- **The repair, minimal and not an exemption.** The same no-specifier form as the fixture root, applied
  to both inherited sites: two `path` names added to an existing import, one binding changed, and one
  short comment each pointing at `docs/fallow-gates.md`. No exclusion, no ignore, no rule turned off,
  no baseline touched. Values preserved exactly where it matters: neither binding is exported, neither
  is compared as a string, and they feed a child's `cwd` (`:248`) plus `relative`/`join` calls
  (`:182`, `:210`, `:211`, `:217`, `:253`, `:265`). Owner suite 7/7; hook suites 6/6 and 11/11; both
  hostile `FALLOW_*` variants 6/6.
- **The release gate, measured in the honest shape.** Merged state at the primary checkout's HEAD
  `d5173379`, 318 staged paths, the three fixed files applied over the merge content, `dist/` ABSENT,
  cache cold, through `bash scripts/fallow-ci.sh` → **exit 0**,
  `Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced since d5173379… (verdict pass; 3
  dead-code, … inherited, not counted)`, `changed_files_count: 318`, `dead_code_introduced: 0`, and no
  `"../.."` in the report. Branch, `dist/` absent, cold → exit 0 with `changed_files_count: 10`.
  `dist/` and `.fallow` were restored afterwards and the restoration was proven by a `dist`-present
  run that also exits 0 (`dist/index.js`, 1444032 bytes).
- **What remains open, restated so this entry does not read as a close-out of the class:** the
  base-collapse shape (`origin/main` == first parent) still promotes inherited findings to introduced
  for ANY file in the incoming side, `REQUIRED_HOOKS` still omits `pre-merge-commit`, the partitioner
  still classifies the shared fixture's consumers by raw-source patterns, and fast-forward merges still
  land through a path no hook sees. None of those is fixed here.

L5 — close-out: the cells above are filled from observed output; this entry closes **T2**, **T3** and
**T4**, which are one commit.

- **The SHAs, read from `git rev-parse` and never guessed:** `T1` is
  `71476f2ddfe8200d1fd48e4c311dc4deea061486` (parent `c2fc1838`, six paths), and `T2`/`T3`/`T4` are
  `8401a0585f4fe27c88bbe8b66cc798d231f62b10` (parent `71476f2d`, six paths:
  `test/fixtures/hooks-git-fixture.ts`, `test/fixtures/no-database-skip-census.ts`,
  `test/dimensions/wiki-projection-sole-writer.test.ts`, `docs/fallow-gates.md`,
  `docs/wiki-event-sourced-topology.md`, `odd/tasks/pre-merge-commit-gate.md`). Both were confirmed to
  exist and to resolve to the subject each row claims before the cells were written.
- **What ran at each commit, observed and not inferred.** The `T1` commit was accepted by the
  `pre-commit` hook, so its three gates ran and passed — `fallow:ci`, `tsc --noEmit` and
  `typecheck:foundation` — and `commit-msg`'s `hooks-wiring.ts --verify` exited 0; the merge that this
  whole feature exists for was then refused by `fallow:ci` on the finding recorded above, which is why
  `T2` exists at all. The `T2`/`T3`/`T4` commit ran the same three gates and passed them, and its
  `--verify` exited 0 likewise.
- **What this close-out does not do:** it fills cells and records the SHAs. It changes no measurement,
  reopens no task, and leaves every open defect named in `L4` open.
