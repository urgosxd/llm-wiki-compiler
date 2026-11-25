# lint-length-debt — clear the four length diagnostics, keep the two boundary ones red

Branch `refactor/lint-length-debt`, base `141a482186da8953fbd8f6953e5f1b6fbe5cde74`. `pnpm run lint` is
RED on main with 6 house-rule violations: this unit fixes the three length ones (four lines) and
must leave the two `no-restricted-imports` ones untouched and still reported. Test-only refactor.

## Specs

S1. Fix the three length diagnostics (four diagnostic lines):

    packages/api/src/host/api-resolutions.test.ts:562 max-lines (408 > 399)
    packages/api/src/host/api-resolutions.test.ts:461 max-lines-per-function (52 > 39)
    test/services/preview-readonly.test.ts:99 max-lines-per-function (57 > 39)
    test/services/preview-readonly.test.ts:100 max-lines-per-function (55 > 39)

S2. Zero test loss: "before and after report file count, test count, passed, failed, skipped and exit
code for the touched files; name any disappearing test with its reason". "no weakened assertion, no
it.skip, no it.todo, no describe.skip, do not change what any test asserts". "api-resolutions.test.ts
is 572 raw lines / 408 counted, split into as many files as needed so EACH is under 400 by the rule's
own counting". "extract helpers so the arrow functions come under 40 lines, kept where a test file
would sensibly keep them, and if a shared module is clearly better, say why".

S3. The two `no-restricted-imports` diagnostics stay RED and untouched:

    test/services/preview-readonly.test.ts:36 no-restricted-imports '@repo/kg/db'
    test/services/preview-readonly.test.ts:38 no-restricted-imports '../../packages/api/src/host/server.js'

    "Do not reword, relocate or 'fix' those imports. Your report must state the diagnostic count went
    6 -> 2 and name those two survivors." "do NOT touch eslint-baseline.json (the stale
    candidate-store.ts allowance is cleared separately with lint:update); do not touch
    vitest.config.ts, docs/, db/schema.sql, any mcp/tools.ts schema, or test/mcp/union-inventory.ts."

## Tasks

- T1 | S1, S2 | split `api-resolutions.test.ts` along the decision/preview seam, scaffolding into `packages/api/src/host/api-resolutions-harness.ts` | inline (single writer) | C1 = 7ac7041f
- T2 | S1, S2 | extract the preview-envelope assertion in `api-resolutions-preview.test.ts` so the describe arrow is under 39 counted lines | inline (single writer) | C1 = 7ac7041f
- T3 | S1, S2 | split `everyTableCount` and the read-only case's setup/assertion phases into local helpers in `test/services/preview-readonly.test.ts` | inline (single writer) | C1 = 7ac7041f
- T4 | S1, S2, S3 | verification: lint 6 -> 2 violations, test-count parity, `typecheck:tests`, `tsc --noEmit`, `fallow:ci`, `fallow audit --changed-since 141a4821` | inline (single writer) | C1 = 7ac7041f

## Log

L1 (verbatim, from the parent assignment):

Project assignment for branch refactor/lint-length-debt:

AUTHORIZED refactor, tightly scoped. main = 141a482186da8953fbd8f6953e5f1b6fbe5cde74.

pnpm run lint is RED on main with 6 diagnostics. You are fixing THREE of them - the length ones only. The two no-restricted-imports diagnostics are a SEPARATE design decision and must stay red at the end; touching them is out of scope and would be a defect.

## The three you fix
- packages/api/src/host/api-resolutions.test.ts:562  max-lines (408 > 399) - fixed by splitting the file
- packages/api/src/host/api-resolutions.test.ts:461  max-lines-per-function (52 > 39)
- test/services/preview-readonly.test.ts:99  max-lines-per-function (57 > 39)
- test/services/preview-readonly.test.ts:100 max-lines-per-function (55 > 39)

## The two you must NOT touch, and must confirm still red at the end
- test/services/preview-readonly.test.ts:36  no-restricted-imports  '@repo/kg/db'
- test/services/preview-readonly.test.ts:38  no-restricted-imports  '../../packages/api/src/host/server.js'
Do not reword, relocate or 'fix' those imports. Your report must state the diagnostic count went 6 -> 2 and name those two survivors.

## Rules
- ZERO TEST LOSS. Before and after, report file count, test count, passed, failed, skipped and exit code for the touched files. Any test that disappears must be named with its reason; a silently dropped case is a fail.
- No weakened assertion, no it.skip, no it.todo, no describe.skip. Do not change what any test asserts.
- api-resolutions.test.ts is 572 raw lines by the repo measure (ESLint reports 408 because it skips comments). Split it into as many files as needed so EACH is under 400 by the rule's own counting, not by your arithmetic.
- Extract helpers so the arrow functions come under 40 lines. Keep them where a test file would sensibly keep them; if a shared module is clearly better, say why.
- Do NOT touch eslint-baseline.json. The stale candidate-store.ts allowance is cleared separately with lint:update, not here.
- Do not touch vitest.config.ts, docs/, db/schema.sql, any mcp/tools.ts schema, or test/mcp/union-inventory.ts.

## Verify
1. pnpm run lint - report the exact diagnostic count before and after, plus the full remaining list. This is the acceptance criterion.
2. The touched test files, whole: file/test/pass/fail/skip counts and exit code, before and after.
3. pnpm run typecheck:tests and pnpm exec tsc --noEmit.
4. pnpm run fallow:ci and the NON-VACUOUS 'fallow audit --changed-since 141a4821' (local fallow:ci compares nothing when main is HEAD).
No full suite. Read /proc/loadavg before each batch; if 1-min load is above 8, wait in bounded 60s sleeps up to 10 minutes.

## Tracking
Create odd/tasks/lint-length-debt.md before the first source write: header; ## Specs with S1 (fix the three length diagnostics), S2 (zero test loss, no weakened assertions), S3 (the two no-restricted-imports stay red and untouched); ## Tasks; ## Log with L1 = this instruction verbatim.

## Operational note
git reset --hard is refused by this sandbox guard ('catastrophic destructive shell command'). If you need to align with main, use git merge --ff-only main.

## Report
Under 350 tokens: commit SHA and diffstat; lint diagnostic count before and after with the surviving two named; the file-move mapping if you split; before/after test counts proving zero loss; each check exit code; anything you stopped on; Risk line. Test-only refactor: Risk item 6 applies if you cannot show the population is identical - say which.

L2 (baseline measurement, before any source edit; base HEAD 141a4821, `git status --porcelain` empty):

    pnpm run lint -> exit 1, 6 house-rule violations + 1 stale-allowance error
      api-resolutions.test.ts:562 max-lines (408 > 399)
      api-resolutions.test.ts:461 max-lines-per-function (52 > 39)
      preview-readonly.test.ts:99 max-lines-per-function (57 > 39)
      preview-readonly.test.ts:100 max-lines-per-function (55 > 39)
      preview-readonly.test.ts:36  no-restricted-imports '@repo/kg/db'
      preview-readonly.test.ts:38  no-restricted-imports '../../packages/api/src/host/server.js'
      candidate-store.ts max-lines-per-function: violations decreased from 2 to 0  <- pre-existing, out of scope (eslint-baseline.json is frozen)
    vitest run <both files> -> exit 0, 2 files, 18 tests, 18 passed, 0 failed, 0 skipped

L3 (`C1` = `7ac7041f`, `141a4821..7ac7041f`; 5 files changed, +708/-376):

    odd/tasks/lint-length-debt.md
    packages/api/src/host/api-resolutions-harness.ts
    packages/api/src/host/api-resolutions-preview.test.ts
    packages/api/src/host/api-resolutions.test.ts
    test/services/preview-readonly.test.ts

    independent verification verdict: S1 PASS, S2 PASS, S3 PASS
    lint: 6 -> 2; the two survivors are `no-restricted-imports` at
      `test/services/preview-readonly.test.ts:36` ('@repo/kg/db') and `:38`
      ('../../packages/api/src/host/server.js')
    tests: 18 -> 18, zero loss
    `pnpm run lint` still exits 1 because of the pre-existing `candidate-store.ts` stale
    allowance, cleared separately by `pnpm run lint:update`
