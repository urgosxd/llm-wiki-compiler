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
- T2 — mutation-based update mode: drop zero-count keys, refuse additions and increases, never serialise an absorbing count; test-first — S1,S2 — route: worker — commit: pending
- T3 — normal-mode invariance (same diagnostics and exit codes as the base commit) — S3 — route: worker — commit: pending
- T4 — correct the `lint:update` description in AGENTS.md — S4 — route: worker — commit: pending
- T5 — run `pnpm run lint:update` once on the real baseline, capture diff and sha256 evidence — S1,S2,S3 — route: worker — commit: pending
- T6 — independent verification of the whole change (lint both modes, ratchet tests, `pnpm run typecheck:tests`, `pnpm exec tsc --noEmit`, `pnpm run fallow:ci`, `fallow audit --changed-since 377432a6`) — S1,S2,S3,S4 — route: gentle-ai-verify — commit: pending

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
