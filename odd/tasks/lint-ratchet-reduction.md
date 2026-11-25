# lint-ratchet-reduction

Repair `pnpm run lint:update` into a genuine reduction-only command: it drops zero-count baseline
keys and refuses additions and increases (today it refuses everything and rewrites nothing).
Base commit `377432a6e98cf18eeb97e511c8534b24ce422682`, branch `fix/lint-ratchet-reduction`.

## Specs

### S1 — drop zero-count keys

From L1 "What update mode must become", item 1:

```text
1. It MUTATES the parsed baseline: it DROPS keys whose live count is 0.
```

Also constrained by L1 item 3, verbatim:

```text
3. It never serialises a count that would absorb an excess. The two no-restricted-imports violations in test/services/preview-readonly.test.ts must remain RED after your change - assert that.
```

Check: a ratchet test seeds a baseline copy under `mktemp -d` with a key whose live count is 0, runs
update mode, and asserts that key is gone from the rewritten baseline while no rewrite emits
`test/services/preview-readonly.test.ts no-restricted-imports: 2`.

### S2 — refuse additions and increases

From L1 "What update mode must become", item 2:

```text
2. It REFUSES to add a new key or to increase any existing count, with the same non-zero exit behaviour as today.
```

Also constrained by L1 item 3, verbatim:

```text
3. It never serialises a count that would absorb an excess. The two no-restricted-imports violations in test/services/preview-readonly.test.ts must remain RED after your change - assert that.
```

Check: a ratchet test seeds a baseline copy under `mktemp -d` where a live violation exceeds the
baseline, runs update mode, and asserts a non-zero exit with the baseline byte-identical (matching
sha256).

### S3 — normal mode unchanged

From L1 "What update mode must become", item 4:

```text
4. Normal (non-update) mode behaviour is UNCHANGED: same diagnostics, same exit codes, same messages.
```

Check: a differential run of normal mode on the same input against base commit `377432a6` and
against the change, comparing stdout, stderr and exit code.

### S4 — docs label corrected

From L1 "Docs, because the label is wrong today":

```text
AGENTS.md:231 calls lint:update 'reduction-only'. After your repair that becomes true; state the actual semantics precisely (drops zero-count keys, refuses additions and increases). Update that line and keep it consistent with the ratchet's own advice string. Do not add any gate or test that fails on documentation drift - this repo forbids content pins on prose.
```

Check: reading the `lint:update` line in `AGENTS.md` shows the precise semantics (drops zero-count
keys, refuses additions and increases), consistent with the ratchet's own advice string, and no new
gate or test pins that prose.

## Tasks

- T1 — create this feature document — S1,S2,S3,S4 — route: worker — commit: this commit (a commit cannot embed its own SHA; the SHA is reported in the handoff)
- T2 — mutation-based update mode: drop zero-count keys, refuse additions and increases, never serialise an absorbing count; test-first — S1,S2 — route: worker — commit: 69a0dfa8
- T3 — normal-mode invariance (same diagnostics and exit codes as the base commit) — S3 — route: worker — commit: 69a0dfa8
- T4 — correct the `lint:update` description in AGENTS.md — S4 — route: worker — commit: 7a300132
- T5 — run `pnpm run lint:update` once on the real baseline, capture diff and sha256 evidence — S1,S2,S3 — route: worker — commit: this commit (a commit cannot embed its own SHA; the SHA is reported in the handoff — see E4)
- T6 — independent verification of the whole change (lint both modes, ratchet tests, `pnpm run typecheck:tests`, `pnpm exec tsc --noEmit`, `pnpm run fallow:ci`, `fallow audit --changed-since 377432a6`) — S1,S2,S3,S4 — route: gentle-ai-verify — commit: pending
- T7 — pin the two gaps the verification proved by probe but no committed test held: an excess of N is never written as an absorbing `N`, and check mode never writes — S2,S3 — route: worker — commit: reported in the handoff (the SHA cannot live inside the commit it names)

## Log

L1 (verbatim, from the parent assignment):

```text
Project assignment for branch fix-lint-ratchet-reduction:

AUTHORIZED repair of a gate script. main = 377432a6e98cf18eeb97e511c8534b24ce422682. Option A, chosen by the human.

## The proven defect
pnpm run lint:update is NOT reduction-only: it is refuse-everything. acceptsReplace (scripts/lint-ratchet.ts:363-366) returns false unless the baseline does not exist or the config digest migrated, and it gates the write at :384 BEHIND the throw at :383. Verified independently: sha256 of eslint-baseline.json was identical before and after lint:update, git diff empty. A forced-write probe showed the second blocker: any rewrite serialises the whole snapshot (:309-311), so instead of dropping one zero-count key it emits one stale line AND one absorbing line 'test/services/preview-readonly.test.ts no-restricted-imports: 2' - which would absorb two violations we deliberately keep RED. No flag exists: readOptions parses only --update; --reduce and --prune answer 'Unknown option'.

## What update mode must become
1. It MUTATES the parsed baseline: it DROPS keys whose live count is 0.
2. It REFUSES to add a new key or to increase any existing count, with the same non-zero exit behaviour as today.
3. It never serialises a count that would absorb an excess. The two no-restricted-imports violations in test/services/preview-readonly.test.ts must remain RED after your change - assert that.
4. Normal (non-update) mode behaviour is UNCHANGED: same diagnostics, same exit codes, same messages.

## Second, smaller fix in the same family - include it only if it is genuinely small
On failure the authoritative triple is suppressed: successLine() (:353-358) is reached at :385 only after assertNoRegression() throws at :383, and the catch (:390-393) prints only error.message. Make the triple print in BOTH modes so a red run reports counts. If that cannot be done in a few lines without changing exit codes or normal-mode output, SKIP it and say so - do not restructure the script for it.

## Tests - both directions, non-vacuous
- A departure (zero-count) key is REMOVED by update mode. Prove it: seed a temporary baseline copy with a key whose live count is 0, run update, show the key gone.
- An addition or an increase is REFUSED by update mode: seed a copy where a live violation exceeds the baseline, run update, show exit non-zero and the baseline byte-identical.
- Normal mode unchanged: the same input yields the same diagnostics and exit code as the base commit.
Run these against copies in mktemp -d, never against the real baseline, except for the one real update described next.

## The real change
After the tests pass: run pnpm run lint:update ONCE on the real baseline. Then show
- git diff -- eslint-baseline.json: must be REMOVALS ONLY, exactly one line gone: 'packages/wiki/src/dimensions/wiki/candidate-store.ts max-lines-per-function'.
- pnpm run lint: must report exactly the two preview-readonly.test.ts no-restricted-imports violations, exit 1, with no absorption.
- sha256 before and after, and git status --porcelain showing only eslint-baseline.json changed by the update, plus your script and test files.

## Docs, because the label is wrong today
AGENTS.md:231 calls lint:update 'reduction-only'. After your repair that becomes true; state the actual semantics precisely (drops zero-count keys, refuses additions and increases). Update that line and keep it consistent with the ratchet's own advice string. Do not add any gate or test that fails on documentation drift - this repo forbids content pins on prose.

## Constraints
Do not touch ANY violation to make the gate green: the two no-restricted-imports stay. Do not change the rule set, vitest.config.ts, package.json scripts, or the two test files. Do not hand-edit eslint-baseline.json at any point - the update command must be the only writer.

## Verify
pnpm run lint (both modes, before/after), the ratchet's own test suite if one exists plus the tests you add, pnpm run typecheck:tests, pnpm exec tsc --noEmit, pnpm run fallow:ci and the NON-VACUOUS 'fallow audit --changed-since 377432a6'. No full suite. Read /proc/loadavg before each batch; if 1-min load is above 8, bounded 60s sleeps up to 10 minutes.

## Tracking
Create odd/tasks/lint-ratchet-reduction.md before the first source write: header; ## Specs with S1 (drop zero-count keys), S2 (refuse additions and increases), S3 (normal mode unchanged), S4 (docs label corrected); ## Tasks; ## Log with L1 = this instruction verbatim.

## Report
Under 400 tokens: commit SHA(s) and diffstat; the before/after sha256 of the baseline with the exact one-line diff; the two seeded test observations quoted; lint exit codes and the surviving diagnostics; whether you included the triple-on-failure fix or skipped it and why; the AGENTS.md line as written now; anything you stopped on; Risk line - this is a gate script, so item 3 and item 6 both plausibly apply, say which and why, not none.
```

L2 — the Lead's correction of its own brief, accepted as the decision. Verbatim opening:

```text
Correction — my guidance was wrong, your finding is right. Keep working in the same assignment; this
changes the semantics, not the scope.
```

Summary of its points 1-7: the "refuse rather than partially apply" clause is withdrawn verbatim
("I withdraw this clause from my assignment text: ... Do not implement it, and do not record it in
`## Log` as a decision of L1."); L1 item 4 means only "normal (non-update) mode behaviour is
UNCHANGED"; update mode must always apply the legal reduction (drop the live-zero keys, every other
entry untouched byte-for-byte), never add a key and never raise a count, and exit non-zero while any
addition or increase remains unrecorded; the seeded refusal test still holds byte-for-byte because a
copy with an excess and no live-zero key has nothing to drop; a mixed-case test is required; the
`AGENTS.md` prose must match this reading; T5 stays a separate assignment and must not be run here.

L3 — the Lead's second follow-up, accepted: record the corrected reading as an explicit decision with
its reason and accurate provenance, assert all three parts of the mixed case through the serialised
file (not a diff stat or a key count), and state the four semantics in `AGENTS.md` in the repository's
own words, keeping an on-failure count triple only if it was included.

D1 — Decision recorded: update mode applies AND persists the legal reductions, and separately exits
non-zero for the excess it refuses to record.
Reason: this tree carries both drifts at once. `packages/wiki/src/dimensions/wiki/candidate-store.ts
max-lines-per-function` is live 0 against a stored 2, while
`test/services/preview-readonly.test.ts no-restricted-imports` is live 2 with no stored key. Under
any-excess-aborts, update mode could never run: the one command meant to retire an allowance would
refuse forever, and the only remaining path would be a hand edit of the baseline — the practice this
ratchet exists to prevent.
Provenance: the "refuse rather than partially apply" clause was NEVER in L1. It was added in the
Lead's handoff brief as an inference from L1 item 2 and was withdrawn with Manager approval (L2). L1
asks only that update mode drop live-zero keys (item 1), refuse additions and increases with today's
non-zero exit (item 2), never serialise an absorbing count (item 3), and leave normal mode unchanged
(item 4).

D2 — Residual gap recorded, not fixed here: S1 scopes the mutation to keys whose live count is 0, so
a PARTIAL decrease (live 1 against a stored 2) is still not written. It keeps its stored count, so
the check mode still reports it and still points at `pnpm run lint:update`, which now cannot clear it.
Widening the write to "store the live count when it is lower" is a real allowance change and belongs
to its own task with its own spec, not to this repair.

D3 — The conditional on-failure count triple was SKIPPED. It cannot be done "without changing
normal-mode output": a red run IS a normal-mode run, so appending the triple changes failing-run
stderr, which S3 asks to be compared byte-for-byte against `377432a6`. Reporting it anyway would
trade a checked spec (S3) for an unchecked nicety, and reaching it from the `catch` needs either a
module-level snapshot or a restructured `main`. Named follow-up for the Lead: print the triple from
the failure path as its own change with its own differential.

E1 — Evidence for T2/S1 and S2 (seed copies under `mktemp -d`, tests at `scripts/lint-ratchet.test.ts`):
RED before the change — the mixed case refilled nothing and exited 1 for the old reason
(`the dead allowance is dropped: expected '{\n  "version": 1,\n  "typescript": "…' not to contain
'packages/demo/gone.js max-lines-per-f…'`), and the drop case failed on
`packages/demo/big.js max-lines-per-function: violations decreased from 3 to 2; drop the allowance
with pnpm run lint:update` with exit 1 instead of 0. GREEN after it — 7 tests pass, including
`drops an allowance whose live count is 0 and rewrites no other entry`, `refuses to add a key:
non-zero exit and a byte-identical baseline`, `refuses to raise a count: non-zero exit and a
byte-identical baseline`, and `drops the dead key, refuses the excess and still exits non-zero in one
run`.

E2 — Evidence for T3/S3: normal mode compared against `377432a6` (scratch `git archive` checkout with
a `node_modules` symlink) on green, decrease, excess, migrated, invalid and missing-baseline inputs
plus `--reduce` and `--update --reduce`: stdout, stderr and exit code identical in all eight.

E3 — Shape of the real T5 outcome, proved on a seeded COPY of `eslint-baseline.json` in a scratch
checkout (the real file was never written): the update run exits 1, the copy loses exactly
`"packages/wiki/src/dimensions/wiki/candidate-store.ts max-lines-per-function": 2,` and nothing else
(sha256 24c7c06d… -> 25b9ed66…), a second update run changes no further byte, and check mode then
reports only the two `test/services/preview-readonly.test.ts no-restricted-imports` violations.

L4 — Task T5 instruction from the Lead (summary, not a decision of L1): execute the single, real,
once-only `pnpm run lint:update` against the actual `eslint-baseline.json`; capture pre-state,
post-state and check-mode evidence; never re-run it against the real file; commit exactly
`eslint-baseline.json` plus this document; stop without committing if the diff is anything other than
the single expected removal.

E4 — Evidence for T5 on the REAL baseline. Pre-state: `sha256sum eslint-baseline.json` =
`24c7c06da08e151828ed5d10ccb1118af39b7e0dd03d2d058439ee2097ace35a`, `git status --porcelain` empty,
`git log --oneline -3` at `3ea19d91 docs(odd): record the lint-ratchet-reduction decision and its
provenance`, 1-min load 1.65. One run of `pnpm run lint:update`, exit **1**, as designed: it persists
the legal drop and then refuses the excess. Post-state: sha256 =
`25b9ed66fea138b51123808ee1f8e40ec8e32059410dc6c8276b7ae56917c2cb` — byte-identical to the E3
prediction from the seeded copy. `git diff --stat` = `eslint-baseline.json | 1 -` / `1 file changed,
1 deletion(-)`; verbatim diff:

```text
diff --git a/eslint-baseline.json b/eslint-baseline.json
index 44acc1c9..4d9bd3ef 100644
--- a/eslint-baseline.json
+++ b/eslint-baseline.json
@@ -138,7 +138,6 @@
     "packages/wiki/src/dimensions/kg/reader.ts no-restricted-imports": 1,
     "packages/wiki/src/dimensions/kg/shared-provider-conformance.test.ts max-lines-per-function": 1,
     "packages/wiki/src/dimensions/kg/shared-provider-conformance.test.ts no-restricted-imports": 5,
-    "packages/wiki/src/dimensions/wiki/candidate-store.ts max-lines-per-function": 2,
     "packages/wiki/src/dimensions/wiki/concept-resolution.ts max-lines-per-function": 1,
     "packages/wiki/src/dimensions/wiki/event-log-store.ts max-lines-per-function": 1,
     "packages/wiki/src/dimensions/wiki/project-config-seam.ts no-restricted-imports": 1,
```

Removals-only confirmed mechanically: `git diff -U0` yields 1 line matching `^-[^-]` and 0 matching
`^+[^+]`. No key was added, moved or reformatted. `grep preview-readonly eslint-baseline.json` after
the run: absent. `grep dimensions/wiki/candidate-store.ts eslint-baseline.json`: absent.
`git status --porcelain` after the run: ` M eslint-baseline.json` only. The command was invoked
exactly once against the real file; it was never hand-edited and never restored.

E4 (continued) — Check mode after the update, `pnpm run lint`, exit **1**, stderr verbatim:

```text
$ node scripts/lint-ratchet.ts
test/services/preview-readonly.test.ts:36 no-restricted-imports '@repo/kg/db' import is restricted from being used by a pattern. wiki must not import kg: the target topology has api joining them (api → wiki, api → kg), with no wiki ↔ kg import. (test/services/preview-readonly.test.ts no-restricted-imports: 2 exceeds baseline 0; no frozen allowance for no-restricted-imports in this file); if this is deliberate, refresh with pnpm run lint:update
test/services/preview-readonly.test.ts:38 no-restricted-imports '../../packages/api/src/host/server.js' import is restricted from being used by a pattern. wiki must not import api: the target topology has api joining wiki and kg (api → wiki, api → kg), so no dimension may import it. (test/services/preview-readonly.test.ts no-restricted-imports: 2 exceeds baseline 0; no frozen allowance for no-restricted-imports in this file); if this is deliberate, refresh with pnpm run lint:update
```

Exactly the two `no-restricted-imports` violations survive, still RED, still reported as `2 exceeds
baseline 0` — no absorbing count was written. The `candidate-store.ts max-lines-per-function`
decrease diagnostic is GONE from check mode and cannot return: its allowance no longer exists in the
baseline. The update run's own stderr reported only those same two excesses and no decrease, which is
the same fact from the writing side.

E5 — Evidence for T7/S2 and S3: two characterisation pins added to `scripts/lint-ratchet.test.ts`
(existing seven cases untouched, file now 260 lines, no `any`). `never absorbs an excess of 3: three
failure lines and a byte-identical baseline` seeds `counts: {}`, overwrites the existing scratch
fixture with three long functions, runs `--update`, and asserts exit 1, three lines carrying
`: 3 exceeds baseline 0`, and a baseline byte-identical to the seeded bytes — an excess of N is never
written as an absorbing N. `fails on a live excess without writing the baseline or leaving an
artefact` seeds `counts: {}` with two live violations, runs WITHOUT `--update`, and asserts exit 1,
the excess diagnostic, unchanged baseline bytes, and an identical recursive directory listing of the
scratch repository — a gate that must never mutate on a normal run.

E5 (continued) — Non-vacuity by mutation, in a `mktemp -d` copy of the worktree only (the working
tree was never mutated; the copy was removed afterwards). Mutation A, `applyUpdate`'s
`writeBaseline(root, reducedDocument(snapshot, stored))` replaced by
`writeBaseline(root, storedBaseline(snapshot))` — the refusal writes the live count:

```text
 FAIL  scripts/lint-ratchet.test.ts > lint-ratchet --update: the excess it refuses to record > never absorbs an excess of 3: three failure lines and a byte-identical baseline
AssertionError: the refusal writes nothing at all: expected '{\n  "version": 1,\n  "typescript": "…' to be '{\n  "version": 1,\n  "typescript": "…' // Object.is equality

- Expected
+ Received

  {
    "version": 1,
    "typescript": "5.9.3",
    "configuration": "f1553482ad740728da1df135e7d3b99ab7c6cbac3c776d8da8732012e6174a10",
-   "counts": {}
+   "counts": {
+     "packages/demo/big.js max-lines-per-function": 3
+   }
  }


 ❯ scripts/lint-ratchet.test.ts:188:5
    186|     const reported = run.stderr.split("\n").filter((line) => line.incl…
    187|     expect(reported, "one line per unspent violation, never a single a…
    188|     await expect(readFile(baseline, "utf8"), "the refusal writes nothi…
       |     ^
    189|   });
    190| });
```

Mutation A also failed the other four excess cases (5 failed | 4 passed), as expected: the same write
is on their path. Mutation B, restoring the script and making check mode call the writer
(`if (!update) { writeBaseline(root, storedBaseline(snapshot)); assertNoRegression(snapshot, stored); }`),
failed exactly one test (1 failed | 8 passed), the one that pins check mode:

```text
 FAIL  scripts/lint-ratchet.test.ts > lint-ratchet without --update > fails on a live excess without writing the baseline or leaving an artefact
AssertionError: a check run never records what it refuses: expected '{\n  "version": 1,\n  "typescript": "…' to be '{\n  "version": 1,\n  "typescript": "…' // Object.is equality

- Expected
+ Received

  {
    "version": 1,
    "typescript": "5.9.3",
    "configuration": "f1553482ad740728da1df135e7d3b99ab7c6cbac3c776d8da8732012e6174a10",
-   "counts": {}
+   "counts": {
+     "packages/demo/big.js max-lines-per-function": 2
+   }
  }


 ❯ scripts/lint-ratchet.test.ts:243:5
    241|     expect(run.status, "check mode is red while the excess stands").to…
    242|     expect(run.stderr).toContain(`${LIVE_KEY}: 2 exceeds baseline 0`);
    243|     await expect(readFile(baseline, "utf8"), "a check run never record…
       |     ^
    244|     expect(
    245|       (await readdir(scratch, { recursive: true, encoding: "utf8" })).…
```

E5 (continued) — Checks on the real worktree after the mutation runs: `pnpm exec vitest run
scripts/lint-ratchet.test.ts` 9 passed / 0 failed; `pnpm run lint` exit **1** with exactly the two
`test/services/preview-readonly.test.ts` `no-restricted-imports` lines and nothing else;
`pnpm run typecheck:tests` exit 0 (`2054 files checked; 234 baseline diagnostics in 85 files; no
regression`); `pnpm exec tsc --noEmit` exit 0; `sha256sum eslint-baseline.json` still
`25b9ed66fea138b51123808ee1f8e40ec8e32059410dc6c8276b7ae56917c2cb`; `git status --porcelain` showed
only ` M scripts/lint-ratchet.test.ts` before the commit. No RED-before-GREEN is claimed for T7:
these are characterisation pins for behaviour already implemented (D1), so non-vacuity was established
by the two mutations above instead.
