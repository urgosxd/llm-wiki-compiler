# fallow new-only invocation: explicit base in both gates, and a vacuity guard

Feature document for branch `fix/fallow-new-only-invocation`. Specs quote the owner's instruction verbatim; no requirement is added beyond them.

## Specs

S1 — Measured defect A (ci gate): "`fallow:ci` (`package.json:44` -> `scripts/fallow-ci.sh`) has NO base variable. `scripts/fallow-ci.sh:45` hardcodes `BASE_REF="${BASE_REMOTE}/main"` and forwards no base flag. Passing any base produces a byte-identical outcome; with `HEAD == main` it exits 2 and never runs the analyser."
S2 — Measured defect B (kg gate): "`fallow:kg` (`package.json:45`) invokes the tool directly with no base at all. It derives its base from the current branch, so it compares the branch to itself: `base_ref="<its own branch>"`, `changed_files_count: 0`, every counter 0 — and it exits **0**. It has no vacuity guard." ... "That is a false seal, not a declared hole."
S3 — Required behaviour 1: "**Explicit `--changed-since <base>` in BOTH invocations**, forwarded to the tool. Accept the base from an environment variable and document its name in the script header. Do not invent a default that silently compares nothing."
S4 — Required behaviour 2: "**A vacuity guard in BOTH.** If the tool reports `changed_files_count === 0`, the gate must **FAIL LOUDLY** with a message naming the base it used and stating that a green over zero compared files is not a pass. A green on zero compared files must be impossible."
S5 — Constraint: "**Do not change** what the tool considers dead code, its thresholds, its baselines, or any rule. Only how it is invoked and how it fails. If a change would alter a finding set, STOP."
S6 — Proof that decides the slice: "Run each gate **against `main`**, i.e. a base equal to HEAD, and show that it now **FAILS by vacuity** instead of passing." then "run each gate **against base `a64161dc`** over `94b3bf3a` and show it still produces the real measurement: `fallow:ci` 0/0/0 introduced; `fallow:kg` 0 introduced with 1 dead-code inherited and 74 duplication groups inherited. Those numbers are your regression oracle — if they move, STOP and report".
S7 — Callers: "Any caller that depended on the old silent-green behaviour must now be visible: CI configuration, the push hook, or docs that describe the gate. Reproduce the search for callers and state what each does now. Do not change CI behaviour beyond making the failure loud — if a caller would turn red for a reason that is not vacuity, STOP and report."
S8 — Gates: "`pnpm exec tsc --noEmit`, `pnpm run lint`, `pnpm run gates:static` (all six, exit and each leg), and both gates in their new form against both bases. Hooks on, no `--no-verify`, no push."
S9 — Absolute: "No full suite, no test:affected, no vendor or e2e suites. No `.env` or credential access. No `git worktree prune`. Never two vitest processes at once."
S10 — Delivery: "ONE commit."

## Tasks

| ID | Specs | Route | Commit |
|----|-------|-------|--------|
| T1 | S1, S2 | verify tool contract and both current invocations | C1 |
| T2 | S4 | shared vacuity guard, test-first | C1 |
| T3 | S3 | explicit `--changed-since` in both invocations, documented env var | C1 |
| T4 | S7 | caller inventory and stated post-change behaviour | C1 |
| T5 | S6 | against-main vacuity failure, against-a64161dc regression oracle | C1 |
| T6 | S8, S9, S10 | gates, one commit | C1 + C2 |

## Log

L1 — Owner's instruction (verbatim, project assignment):
AUTHORISED FIX of two broken gate invocations. `main` @ `94b3bf3a`. Branch `fix/fallow-new-only-invocation`. ONE commit.

## The measured defect, which you do not need to re-derive
- `fallow:ci` (`package.json:44` -> `scripts/fallow-ci.sh`) has NO base variable. `scripts/fallow-ci.sh:45` hardcodes `BASE_REF="${BASE_REMOTE}/main"` and forwards no base flag. Passing any base produces a byte-identical outcome; with `HEAD == main` it exits 2 and never runs the analyser.
- `fallow:kg` (`package.json:45`) invokes the tool directly with no base at all. It derives its base from the current branch, so it compares the branch to itself: `base_ref="<its own branch>"`, `changed_files_count: 0`, every counter 0 — and it exits **0**. It has no vacuity guard.
- Consequence, measured across today: every `fallow:kg ok` reported said `changed_files_count: 0`. It has never measured anything. That is a false seal, not a declared hole.

## What to change, and nothing more
1. **Explicit `--changed-since <base>` in BOTH invocations**, forwarded to the tool. Accept the base from an environment variable and document its name in the script header. Do not invent a default that silently compares nothing.
2. **A vacuity guard in BOTH.** If the tool reports `changed_files_count === 0`, the gate must **FAIL LOUDLY** with a message naming the base it used and stating that a green over zero compared files is not a pass. A green on zero compared files must be impossible.
3. **Do not change** what the tool considers dead code, its thresholds, its baselines, or any rule. Only how it is invoked and how it fails. If a change would alter a finding set, STOP.

## The proof that decides whether this is fixed or merely rewritten — the product owner requires it
Run each gate **against `main`**, i.e. a base equal to HEAD, and show that it now **FAILS by vacuity** instead of passing. Without that observation, the slice is not done.
Then run each gate **against base `a64161dc`** over `94b3bf3a` and show it still produces the real measurement: `fallow:ci` 0/0/0 introduced; `fallow:kg` 0 introduced with 1 dead-code inherited and 74 duplication groups inherited. Those numbers are your regression oracle — if they move, STOP and report, because it means you changed what the tool counts.

## Riding along, and it is part of the fix, not decoration
Any caller that depended on the old silent-green behaviour must now be visible: CI configuration, the push hook, or docs that describe the gate. Reproduce the search for callers and state what each does now. Do not change CI behaviour beyond making the failure loud — if a caller would turn red for a reason that is not vacuity, STOP and report.

## Method
`odd/tasks/fallow-new-only-invocation.md`: header, `## Specs` with S# quoting the two measured defects and the two required behaviours, `## Tasks`, `## Log` with L1 = the owner's instruction. Test-first where a test is possible: one failing assertion per rule, RED observed, then GREEN. Where the change is a shell script and no test can pin it, say so and show the command output that proves it instead.

## Gates
`pnpm exec tsc --noEmit`, `pnpm run lint`, `pnpm run gates:static` (all six, exit and each leg), and both gates in their new form against both bases. Hooks on, no `--no-verify`, no push.

## Absolute
No full suite, no test:affected, no vendor or e2e suites. No `.env` or credential access. No `git worktree prune`. Never two vitest processes at once.

## Report
The two new invocations quoted. The vacuity guard quoted. The against-main run showing LOUD FAILURE for each gate. The against-a64161dc run showing the same counts as before (0/0/0 introduced; 1 dead-code and 74 duplication inherited on the kg gate). Every caller found and what it does now. Then the commit, its stat, and each gate's line.
Last line: `Risk: item N (reason)`, then one sentence stating whether a green over zero compared files is now impossible, and one stating whether the finding set changed.

L2 — T1 (S1, S2), the tool contract, read from the binary and the files, not from any prior report.
`./node_modules/.bin/fallow --version` → `fallow 2.82.0`. `fallow --help` and `fallow audit --help` both list
`--changed-since <CHANGED_SINCE)  Only report issues in files changed since this git ref (e.g., main, HEAD~5)`
with `[aliases: --base]`, so the flag IS supported on `audit` — checked on the binary, per the instruction.
`audit --help` states the base is auto-detected when the flag is not set: "Auto-detects the base branch if
--changed-since/--base is not set." Base env variable already in the script: grep of `scripts/fallow-ci.sh`
found exactly ONE — `FALLOW_CI_REQUIRE_DISTINCT_BASE` (`:91`, `:95`); every other `${...}` is a shell local
(`BASE_REMOTE`, `BASE_REF`, `head`, `base`). No base env var existed, so this slice introduces one name,
`FALLOW_BASE`, read by BOTH gates.
Measured defect A (ci), `pnpm run --silent fallow:ci` at HEAD == main == `94b3bf3a`: prints the warning and
exits **0** with `Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced since main (verdict pass; …)`.
The script forwarded no base: `scripts/fallow-ci.sh:100` was `... audit --format json --gate new-only -q \`.
Measured defect B (kg), `pnpm run --silent fallow:kg`: exit **0**, `base_ref: "main"`, `changed_files_count: 0`,
`verdict: pass`, every attribution counter 0 — the false seal S2 names.
Oracle shape for the base that does measure, `--changed-since a64161dc`: `base_ref` is the SHA,
`changed_files_count: 59`, and `attribution` is `dead_code_introduced 0, dead_code_inherited 1,
complexity 0/0, duplication_introduced 0, duplication_inherited 74`. Top-level keys of the audit document:
`schema_version, version, command, verdict, changed_files_count, base_ref, head_sha, elapsed_ms, summary,
attribution` (plus `dead_code, duplication, complexity` when findings exist). So all three STOP conditions
did not apply, and the slice proceeded.

L3 — T2 (S4), test-first, RED then GREEN, in `test/ci/fallow-report-gate.test.ts`.
RED (guard not yet written): `pnpm exec vitest run test/ci/fallow-report-gate.test.ts` →
`Tests 1 failed | 19 passed (20)`, the one failure being the new case:
`AssertionError: expected +0 not to be +0` at `expect(result.status).not.toBe(0)` (line 68), i.e. a report with
`changed_files_count: 0` was exiting 0.
GREEN (same command, after `scripts/check-fallow-report.mjs`): `Tests 20 passed (20)`; after the KG wrapper pin
was added: `Test Files 2 passed (2)`, `Tests 30 passed (30)` for
`test/ci/fallow-report-gate.test.ts test/package-task-selection.test.ts`.
The guard (shared — both gates pipe through it), quoted:

```js
  const compared = count(report.changed_files_count, "changed_files_count");
  if (compared === 0) {
    console.error(vacuityMessage(report.base_ref));
    process.exitCode = 2;
  } else {
```

with the message naming the base it used AND the variable to set and what to set it to:

```
Fallow gate FAILED: the audit compared 0 files against base "<base>", so it measured nothing; a green over zero compared files is not a pass. Set FALLOW_BASE to the commit this changeset must be measured against — a SHA or ref that is NOT HEAD, e.g. `FALLOW_BASE=<the base branch tip>` in the same command — and re-run; unset, it resolves to the merge-base with main, which is the vacuous shape named here.
```

The enforcement decision is untouched: `failed = introducedTotal > 0 || report.verdict === "fail"`, and the
`*_inherited` counters are still printed and never counted, so the guard cannot mistrust inherited debt for
introduced findings. Existing fixtures that expected a 1/0 verdict without a `changed_files_count` were given
`changed_files_count: 1`, so every remaining case still tests the rule it names; the one pin that asserted
`not.toContain('--changed-since "$BASE_SHA"')` (the old defect, frozen as a pin) now asserts the base IS
forwarded, and the shell-driven cases that asserted a local pass over zero files now assert the loud failure.

L4 — T3 (S3), the two new invocations, quoted.
`scripts/fallow-ci.sh` (base env var documented in its header; `BASE_REF="${FALLOW_BASE:-${BASE_REMOTE}/main}"`,
`BASE_SHA=$(git merge-base "$BASE_REF" HEAD)`, flag forwarded):

```bash
run_gate() {
  refuse_vacuous_base
  ./node_modules/.bin/fallow --root . audit --format json --gate new-only -q "$@" \
    | node scripts/check-fallow-report.mjs
}
…
  run_gate --changed-since "$BASE_SHA"
```

`scripts/fallow-kg.sh` (new; `package.json` `fallow:kg` is now `bash scripts/fallow-kg.sh`; `FALLOW_BASE` when
set, else the merge-base of local `main` with HEAD). Every analyzer flag is the one the replaced string had,
moved and not edited:

```bash
  ./node_modules/.bin/fallow --root packages/llmwiki-kg/ts -c packages/llmwiki-kg/ts/.fallowrc.json \
    audit --format json --gate new-only \
    --dead-code-baseline baselines/dead-code-baseline.json \
    --health-baseline baselines/health-baseline.json \
    --dupes-baseline baselines/dupes-baseline.json \
    -q "$@" | node scripts/check-fallow-report.mjs
```

Both are pinned by tests (`KG_ANALYZER_FLAGS` in `test/ci/fallow-report-gate.test.ts`), so a flag that moves,
drops or is re-worded fails a test instead of silently changing the finding set. Neither script invents a
default that compares nothing: the fallback is a NAMED ref, and the one shape with no resolvable base omits the
flag and is caught by the guard.

L5 — T4 (S7), caller inventory. `grep -rn --exclude-dir={node_modules,.git,dist}` for
`fallow:ci|fallow:kg|fallow-ci.sh|--changed-since|changed_files_count|new-only` over the repository.
Live callers (historical `odd/tasks/*.md` prose excluded: it records past runs, it does not invoke anything):
- `package.json:44-45` — the two gate scripts. `fallow:ci` unchanged; `fallow:kg` now the wrapper. Both forward
  an explicit base and fail by vacuity.
- `.husky/pre-commit:26` — `node scripts/pnpm-invocation.ts run fallow:ci`. Runs the root gate over the tree
  being committed. A staged change is a nonzero comparison, so it proceeds as before; a comparison over zero
  files is now fatal (previously a warning then a green). It does not run `fallow:kg`.
- `.github/workflows/ci.yml:187` (`build-and-test`) — `pnpm run fallow:kg`. Was vacuous (exit 0, nothing
  measured). Now fails by vacuity unless the job establishes a base; **wired in C2** (see L7).
- `.github/workflows/ci.yml:291` (`codebase-health`) — `pnpm run fallow:ci` with `FALLOW_CI_REQUIRE_DISTINCT_BASE=1`
  and `refs/heads/main` manufactured at the event's base. Now also forwards that base as `--changed-since`, which
  is the same comparison it already made implicitly; a zero-file run stays fatal (it already refused early).
- `scripts/static-gates.ts:128-129` — the six-gate runner. Both legs still run with no extra environment: the
  merge-base fallback and the guard decide. Measured green, six of six (L9).
- `scripts/package-tasks-runners.ts:327` — `@repo/kg`'s `fallow` task re-enters `pnpm run fallow:kg`, so it
  inherits the wrapper and the guard with no change.
- `test/package-task-selection.test.ts:105` — the frozen root-script pin; updated in the same diff, as its own
  doc comment requires, with the new behaviour described beside the entry.
- `test/control-gates.test.ts:242` — pins `FALLOW_CI_REQUIRE_DISTINCT_BASE` on exactly one step; untouched, still
  true, and the variable's meaning is unchanged (it decides refusing early, not whether a vacuous run can pass).
- `scripts/test-affected.ts:79` — resolves the same canonical base ref independently; unchanged, and it is not a
  fallow gate.
- `docs/fallow-gates.md`, `AGENTS.md:239` — the invocation descriptions and the two-mode passage, corrected in
  the same commit (the old text claimed the local mode's verdict "is still the analyzer's", which the guard makes
  false).
No caller turns red for a reason that is not vacuity.

L6 — T5 (S6), the deciding proof, captured through the NEW invocations in a scratch clone of this tree whose
committed content is this slice (so the tree is clean and "base == HEAD" is a true zero-file comparison;
`node_modules` reached the clone through a symlink and was excluded via `.git/info/exclude`).
a) `FALLOW_BASE=$(git rev-parse HEAD) bash scripts/fallow-ci.sh` → **exit 2**, stdout only the base line, stderr
   the shell's warning plus `Fallow gate FAILED: the audit compared 0 files against base "<sha>", so it measured
   nothing; a green over zero compared files is not a pass …`.
b) `FALLOW_BASE=$(git rev-parse HEAD) bash scripts/fallow-kg.sh` → **exit 2**, same loud failure naming the base.
   This is the observation that decides the slice: this gate used to exit **0** in exactly this shape.
c) `FALLOW_BASE=a64161dc bash scripts/fallow-ci.sh` → **exit 0**,
   `Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced since a64161dc… (verdict pass; 2 dead-code, 0 complexity, 0 duplication inherited, not counted)` —
   the oracle's `0/0/0 introduced` holds. The 2 inherited are the slice's own scripts attributed against that
   base and are not counted.
d) `FALLOW_BASE=a64161dc bash scripts/fallow-kg.sh` → **exit 0**,
   `Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced since a64161dc… (verdict pass; 1 dead-code, 0 complexity, 74 duplication inherited, not counted)` —
   exactly the oracle: 0 introduced, 1 dead-code inherited, 74 duplication groups inherited, verdict `pass`.
   Pre-existing findings are reported and NOT enforced; the enforcement decision is on the introduced side only.
No oracle count moved, so the finding set is unchanged.

L7 — The CI caller consequence, and its authorization. Measured first, then decided by the Manager.
`build-and-test` already carries `actions/checkout@v4 / fetch-depth: 0` (`ci.yml:98-101`), but it has no local
`main` and passed no base, which is why `fallow:kg` never measured there. This was reported to the Lead as an
OPEN DECISION with the smallest remedy — `fetch-depth: 0` (already present) + a local `refs/heads/main` at the
event's base + `FALLOW_BASE` exported for the step, the shape `codebase-health` already uses — and NOT applied
in C1, because C1's scope excluded CI. The Manager then authorized exactly that wiring, which is C2, kept as a
SECOND commit so the gate change and the caller change are separately reviewable.

L8 — C1, the intermediate-state window: **the two commits merge together, no exception.** The reason is
one-directional: C1 makes a zero-file comparison fatal, and `build-and-test`'s `fallow:kg` step is vacuous by
construction until C2 gives it a base, so C1 alone leaves that required check red. Both questions, answered:
- Code/behaviour: **no break**. Measured on the C1 tree: `pnpm exec tsc --noEmit` exit 0; `pnpm run lint` exit 0
  (`552 baseline violations in 392 files across 418 rule/file entries; no regression`); `pnpm run gates:static`
  exit 0, six of six; both touched Vitest files 30/30. No existing test, gate or consumer in `main` is broken by
  C1 — the one verdict that changes is the one S4 demands: a comparison over zero files stops passing.
- CI: **red, by vacuity only** — `ci.yml:187` (`build-and-test`) would run `fallow:kg` with no resolvable base on
  a `push` to `main` (local `main` == HEAD) and with no local `main` at all on a `pull_request` checkout, so it
  fails naming the base rather than measuring. Intended and temporary, no code defect.
- Reverse order would have NO red window, and this is measured rather than assumed: wiring `FALLOW_BASE` +
  `refs/heads/main` into a job whose `fallow:kg` is still the OLD bare string is inert — that string carries no
  `--changed-since`, so the variable is never read and the step behaves exactly as it does today (vacuous exit 0).
  C1-first was used anyway because the Lead's commit-shape instruction fixes that order, and the window is
  therefore recorded here instead of being hidden; if CI-first is ever preferred, it is the order with no window.

L9 — T6 (S8/S9), the six static gates on the C1 tree, run sequentially in the foreground, never two vitest
processes at once, Node v24.21.0: `pnpm exec tsc --noEmit` exit **0**; `pnpm run lint` exit **0**
(`2279 files scanned; 552 baseline violations in 392 files across 418 rule/file entries; no regression`);
`pnpm run gates:static` exit **0**, `static gates: all 6 passed in 42.9 s`, legs
`tsc ok 9.9 s`, `typecheck:kg ok 11.0 s`, `typecheck:tests ok 26.6 s` (`2183 files checked; 234 baseline
diagnostics in 85 files; no regression`), `fallow:ci ok 5.6 s` (compared against `f1f9114f`, the merge-base with
`origin/main`, nonzero), `fallow:kg ok 2.0 s` (`--changed-since 94b3bf3a`, the merge-base with `main`, nonzero
through the new wrapper), `lint ok 22.0 s`. No full suite, no `test:affected`, no vendor, no e2e, no `.env`.
