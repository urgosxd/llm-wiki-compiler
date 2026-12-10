# Foundation strict type-check

Two `exactOptionalPropertyTypes` defects in the shared graph event store, plus the gate asymmetry that hid them: `packages/foundation` is compiled only by the root program, which does not set that flag.

Branch: `fix/foundation-typecheck-kg`, base `a75a7ae0`.

## Specs

**S1 — Fix both diagnostics, behaviour-preserving.**

> DO NOW - option 1. Fix the two lines in foundation, behaviour-preserving, exactly as you described: drop the explicit constraint: undefined member at event-store.ts:452, and conditionally spread upToSeq at replay.ts:200 rather than passing undefined into a non-optional field. No "any", no ts-expect-error, no cast, no baseline edit. The store suites must stay green with their counts intact.

**S2 — A foundation-scoped strict type-check, as a declared check.**

> ALSO NOW, in the same branch - option 2, and I am authorizing it explicitly because you identified the class and not just the instance. Foundation is the shared bottom layer that BOTH dimensions import, and it is currently type-checked only by the root program, which does not set exactOptionalPropertyTypes. That asymmetry guarantees this recurs: every new optional property in the contract is a landmine that only the first strict consumer discovers. So add a foundation-scoped strict type-check and make it a declared check.

> - Do NOT create a new CI job. This repository's own reasoning in AGENTS.md is that a step inherits its job's check name while a new job name has no branch-protection entry and its red result can be merged past. Attach the new check to an EXISTING declared step, and name in your report which workflow and which job it now runs inside.
> - It must run in the normal developer path too, not only in CI, so a contributor meets it before pushing. If a workspace task is the mechanism, tell me which package task it is and whether turbo runs it.

**S3 — Prove the gate can be red.**

> Prove it fails on the defect: revert one of your two fixes temporarily, run the new check, quote it going red on that exact diagnostic, restore, and confirm the restore by checksum. A gate that has never been red is a claim.

**S4 — Measure, do not apply.**

> MEASURE, DO NOT APPLY - option 3. Run the root program with exactOptionalPropertyTypes and report the error volume across wiki, api and foundation as counts. I want the number on the record for whoever takes this next, but adding it to root tsconfig is a separate decision with a blast radius I am not accepting inside a fix branch.

**S5 — Engineering record.**

> Two lessons for the record, and please put the first in the engineering record if you touch docs: "0 diagnostics baselined; no regression" is not the same claim as "green", because a baseline ratchet can be green while the program reports errors it was never configured to catch; and a diagnostic can only come from a program that includes the file, which is a cheap way to falsify a claim like this before acting on it.

**S6 — Why doing nothing is not an option.**

> NOT AN OPTION - doing nothing. Feature A already imports @repo/foundation/graph-events, which is precisely what turns this into a red declared gate. It is not latent; it is current.

## Tasks

| ID | Spec | Route | Commit | Status |
| --- | --- | --- | --- | --- |
| T1 | S1 | worker | `8044ca5c` | done |
| T2 | S2, S3 | worker | `6a1274f1` (primary; `816d37f2` is a follow-up adding the two input pins) | done |
| T3 | S5 | worker | `91b02257` (primary; follow-ups `b97069a5` and `ebe4e8ce`) | done |
| T4 | S4 | verification-only | verdict recorded at branch HEAD; no source commit, nothing applied | done |

## Evidence measured before the first write

All commands run on the worktree at base `a75a7ae0`.

- `pnpm run typecheck:kg` → exit `0`, `KG package type-check: 693 files checked; 0 diagnostics baselined across 0 entries in packages/llmwiki-kg/ts/tsconfig.json; no regression.`
- `tsc -p packages/llmwiki-kg/ts/tsconfig.json --listFiles | grep -c graph-events` → `0`; `grep -c packages/foundation/src` → `11`. The KG program cannot report a diagnostic inside `graph-events/` because it never includes those files.
- Foundation `src` under the KG program's strictness (`--strict --exactOptionalPropertyTypes --noUncheckedIndexedAccess --noUnusedLocals --noUnusedParameters`, bundler resolution straight from root's module settings) → exactly `2` diagnostics, both named in S1, and nothing else.
- Root program plus `--exactOptionalPropertyTypes` (S4, measured on unfixed code): `94` diagnostics across `57` files — `packages/wiki` 85, `packages/api` 7, `packages/foundation` 2. By code: TS2379 51, TS2375 31, TS2412 5, TS2345 4, TS2322 2, TS2430 1.
- Other main gates at `a75a7ae0`: `tsc --noEmit` exit 0; `pnpm --filter @repo/foundation test` 813 passed / 4 skipped files (817), 4959 passed / 5 skipped tests (4964); `lint` `2450 files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression`; `fallow:ci` verdict pass but a vacuous comparison (`merge-base(main, HEAD)` is `HEAD`).
- Defect is real and currently ungated: it fires in `typecheck:kg` the moment a KG source imports `@repo/foundation/graph-events` (S6).

## Log

### L1 — the manager's ruling, verbatim

> Good stop. You were right not to commit, and the confirmation step is what made this cheap instead of a wrong fix landed on main.
>
> Ruling, in order:
>
> DO NOW - option 1. (Spec S1.)
>
> ALSO NOW, in the same branch - option 2, authorized explicitly because the class, not just the instance, was identified. (Spec S2, with its three constraints on the gate: no new CI job; attach to an existing declared step; it must run in the normal developer path. Prove it fails on the defect — revert one fix, quote the red, restore, confirm by checksum.)
>
> MEASURE, DO NOT APPLY - option 3. (Spec S4.)
>
> NOT AN OPTION - doing nothing. Feature A already imports @repo/foundation/graph-events. (Spec S6.)
>
> The misattribution correction is accepted and passed on. Two lessons for the record (Spec S5).

### L2 — measured, pre-fix

`typecheck:kg` is green on `a75a7ae0` and does not include `graph-events`; the two diagnostics reproduce only under `exactOptionalPropertyTypes`, which the root program does not set and the KG program does not apply to foundation. The reporter measured its own branch, where the consumer import pulls foundation into the KG program.

### L3 — S1 fixed, observed red then green (T1)

Before the edit, the foundation-scoped strict program (the KG program's flags applied to `packages/foundation/src`) exited `2` with exactly the two S1 diagnostics and nothing else: TS2375 at `event-store.ts(452,7)` (`constraint: string | undefined` not assignable to `constraint?: string`) and TS2379 at `replay.ts(200,64)` (`upToSeq: string | undefined` into `ReplayRequest`).

Fix, behaviour-preserving: `driverVerdict` spells `constraint` with a conditional spread, so a missing constraint name is an absent member; `replayFromCheckpoint` spells `upToSeq` with a conditional spread, so an absent bound stays absent. No `any`, no `ts-expect-error`, no cast, no baseline edit, no change to `ReplayRequest`, `ReplayOutcome`, `EventStore`, or any export. `asConcurrencyError` still reads `verdict.code`/`verdict.constraint` by value and `withinUpperBound` still returns `events` unchanged for an absent bound, so no `in`/`hasOwnProperty` check was introduced.

Observed after: the same program exit `0` with no output; `tsc --noEmit` root program exit `0`; `vitest run packages/foundation/test/graph-events/` 10 files / 75 tests passed, 0 failed; `pnpm run lint` `2450 files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression`.

### L4 — characterisation pin added, isolation demonstrated (T1, test tree)

Independent verification of `L3` passed: S1 PASS, no blocker, diff two hunks, contract byte-identical, store suites unchanged at 10 files / 75 tests. It also suggested pinning the branch the diff touched — a `23505` whose `constraint_name` is absent, which must stay a code-only verdict and therefore must not become a `ConcurrencyError`.

That test was taken, as a characterisation pin and explicitly not as evidence for S1. The verifier measured identical behaviour on the pre-fix and post-fix trees, so no RED was manufactured; `L3` remains S1's evidence. The pin installs a `BEFORE INSERT` trigger on `public.graph_events` scoped `when (new.stream_key = 'node-code-only-23505')` that raises `errcode = '23505'` with no constraint name, appends to that key, and asserts: not a `ConcurrencyError`, SQLSTATE `23505`, the raised sentence carried one cause down, the log count and the stream unchanged. Trigger and function are dropped in a `finally`, so nothing outlives the test.

Isolation observed: `packages/foundation/test/graph-events/` 10 files / 76 tests passed (delta `+1 test`, the pin), and the file passes 15/15 under four shuffles (`--sequence.seed` 1, 2, 3, 42), so it is not order-dependent. A shuffled run of the whole directory (seed 7) fails one test in `replay-checkpoint.test.ts` (`folds the whole log on a first run…` expected 7 to be 6); that file is untouched by this change and the failure reproduces when its file is shuffled alone, so it is pre-existing intra-file order dependence, reported and not fixed here.

Gates after the pin: strict foundation program exit `0`; `tsc --noEmit` exit `0`; `lint` `2450 files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression`; `fallow:ci` `0 dead-code, 0 complexity, 0 duplication ... verdict pass`. Fallow first reported one clone group because a copied `messagesOf` helper duplicated `event-store-append-only.test.ts`; the copy was removed in favour of a one-level cause-message assertion, and the gate went green.

### L5 — the gate exists, runs in both paths, and has been red (T2)

S2 and S3, on top of T1's committed fixes. A foundation-scoped strict program now exists and is a declared check in both paths.

The program: `tsconfig.foundation-strict.json` at the root, `extends: "./tsconfig.json"`, `include: ["packages/foundation/src/**/*.ts"]`, `noEmit: true`, plus `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noUnusedLocals`, `noUnusedParameters`. Root's `module`/`moduleResolution` (`bundler`) are inherited on purpose — `NodeNext` for foundation is a separate, larger change. Tests stay out through the inherited root exclusion, which was checked rather than assumed: `--listFiles` lists exactly the 19 non-test files under `packages/foundation/src` and no test file, and nothing outside that directory.

The developer path: `pnpm run typecheck:foundation` (`tsc -p tsconfig.foundation-strict.json --noEmit`), and it is a member of `STATIC_GATES`, so `pnpm run gates:static` runs it. NO TURBO: it is a root script, not a workspace task, and no `turbo.json` task names it. The CI path: no new job — the command joined the EXISTING `build-and-test` step that already ran `typecheck:kg`, whose authored `name:` is now `Type-check the foundation package strictly and the KG package against its diagnostic ratchet`. Two commands, one step, so the check keeps the job's published identity (`build-and-test (24)`) instead of a job name with no branch-protection entry. Parsed back from the YAML after the edit: job keys `["build-and-test", "codebase-health"]`, unchanged.

Pins: `scripts/static-gates.test.ts` carries the new label in `EXPECTED_LABELS` in report order and reads the strict program's own flags from the config, so switching one off fails a test rather than leaving a gate that runs and no longer compiles what it was added to compile; `test/control-gates.test.ts` asserts the `build-and-test` job's command lines include `pnpm run typecheck:foundation`.

Red then green, observed in this order and only after the wiring existed. RED, before the wiring, from the two pins: `scripts/static-gates.test.ts` and `test/control-gates.test.ts` `2 failed (2) files, 4 failed | 26 passed (30)`. Then S3's episode on the finished gate, exactly as specified: `sha256sum` of `replay.ts` `7b1fe77e60079daf46bef2d4a59f5858575de527d2090c4682fd169bda89c2b0`; reverted that one file to `a75a7ae0` (digest `f24a5d06305bfdb375de8a4e38f20100709ad9686aaac46f5718532f9b9fffa9`, `1 insertion(+), 4 deletions(-)`); `pnpm run typecheck:foundation` exit `2` with exactly `packages/foundation/src/graph-events/replay.ts(200,64): error TS2379: Argument of type '{ stackId: string; graphKind: GraphKind; fromSeq: string; upToSeq: string | undefined; }' is not assignable to parameter of type 'ReplayRequest' with 'exactOptionalPropertyTypes: true'`; restored with `git checkout --` and the digest came back byte-identical (`7b1fe77e…c2b0` twice); the gate then exit `0` with no output. That is the claim S3 asked to be made into a fact: the gate fires on the defect T1 fixed and on nothing else.

Gates after the wiring: `pnpm run typecheck:foundation` exit `0`, no output; `pnpm exec tsc --noEmit` exit `0`; `pnpm exec vitest run scripts/static-gates.test.ts test/control-gates.test.ts` 2 files / 30 tests passed; `pnpm run lint` `2450 files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression` (unchanged counts, no new allowance); `pnpm run fallow:ci` `0 dead-code, 0 complexity, 0 duplication ... verdict pass`; `pnpm run gates:static` `static gates: 1 of 7 failed — typecheck:tests`, with `typecheck:foundation ok 2.1 s` present in the summary table.

That one red gate is NOT this change: `typecheck:tests` fails on `packages/wiki/src/ingest/web-error-redaction.test.ts: 1 diagnostics exceeds baseline 0`, pre-existing debt this task is forbidden to touch and reported by T1's brief as already red. So `gates:static` does not pass end to end on this branch, and the new gate's own `ok` is what this task proves.

One correction made in the diff itself: the new `control-gates` assertion first went inside the existing `CI wiring` describe, which put that callback at 42 lines against the house limit of 39 and failed `lint` with `no frozen allowance for max-lines-per-function in this file`. The assertion moved into its own small `describe` rather than the file gaining a lint allowance.

### L6 — the gate reaches the commit path (T2, continued)

S2's other half, closed: "it must run in the normal developer path too, so a contributor meets it before pushing" was not satisfied by `pnpm run gates:static`, which has no automated caller. `.husky/pre-commit` now ends with a third gate line, in the same resolver form and beside the other type check:

    node scripts/pnpm-invocation.ts run typecheck:foundation

A four-line comment above it says why it belongs in this hook rather than only in `gates:static` — the hook is the path a contributor cannot forget, and the gate costs ~2.1 s (measured inside `gates:static`, not re-derived). The two existing lines were not reordered and the runtime/`pnpm-invocation` reasoning was not rewritten; the only edit to that paragraph is "Both lines" → "All three lines", because the count in a sentence that explains why every gate line goes through the resolver would otherwise be false. `.husky/pre-push`, `.husky/commit-msg` and `.husky/lib/` were not touched, and the file's mode is preserved (`-rwxrwxr-x`).

A pin was added, in `test/control-gates.test.ts`: `describe("control gates — the commit path runs the developer gates")` asserts that the hook's non-comment lines contain that exact command, and that every line carrying a bare `pnpm` token routes through `scripts/pnpm-invocation.ts`. Why a pin at all: dropping one line from a shell script fails no typecheck and no lint, so without an assertion the gate returns to CI-only in a green edit — the same "exists but does not run" shape the CI pin in that file already refuses. Why THAT file rather than `test/hooks-wiring.test.ts`: that file pins the chain's fail-closed wiring (existence, executability, `core.hooksPath`) and not the command list, and it is already at the house line ceiling (`max-lines` 399), while `control-gates` is the file that pins gate wiring.

Observed. RED before the hook edit: `pnpm exec vitest run test/control-gates.test.ts` → `1 failed | 20 passed (21)`, failing on `a contributor must meet the foundation program before pushing: expected [ 'hook_dir=.', …(5) ] to include 'node scripts/pnpm-invocation.ts run typecheck:foundation'`. GREEN after: `test/control-gates.test.ts` 21 tests pass. `sh -n .husky/pre-commit` exit `0`; `sh .husky/pre-commit` for real, exit `0`:

    pre-commit: re-executing under /home/urgosxd/.nvm/versions/node/v24.21.0/bin/node (v24.21.0), the gate accepts only Node 24 and this shell is not running it.
    $ bash scripts/fallow-ci.sh
    Running fallow audit --gate new-only --changed-since d5173379e8be41eb2ea8055755f735b78e8e915b (the merge-base with origin/main).
    Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced since d5173379e8be41eb2ea8055755f735b78e8e915b (verdict pass; ... inherited, not counted)
    $ tsc -p tsconfig.foundation-strict.json --noEmit

(`pnpm exec tsc --noEmit` is the second line and prints nothing on success, which is why only the two `pnpm run` lines show a `$` line.) The four-file run `test/hooks-wiring.test.ts test/pnpm-migration-wiring.test.ts test/control-gates.test.ts scripts/static-gates.test.ts` → `3 passed | 1 failed (4)` files, `2 failed | 49 passed (51)` tests, and BOTH failures are pre-existing and environmental: the fixtures assert a commit attempt's stderr byte for byte, and the real `commit-msg` hook's Node-24 re-exec notice lands on that stderr because this session's runner Node is v22 while `.husky/lib/node-runtime.sh` accepts only Node 24. Proven not-mine by differential: with `.husky/pre-commit` restored to its `HEAD` content (`sha256sum` `9e427020f36b020f789a36c21cca36535e70bd8412009125d41a140dc46bfb7e`) the same two tests fail (`2 failed | 9 passed (11)`), and the file was then restored byte-identically to `2e2a3cf3a17bd2950bb62f2f7ffd29fb267683846e1758fbc4b674f8ed609e35`. `pnpm run lint` stayed green at `2450 files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression`.

### L7 — the resolved-file-set probe was declined by measurement (T2, continued)

The verifier's one durable suggestion was a probe in `scripts/static-gates.test.ts` pinning that the RESOLVED strict program compiles exactly foundation's non-test sources: `execFileSync` on `tsc -p tsconfig.foundation-strict.json --listFiles`, filtered to `/packages/foundation/src/`, compared against the tree's own `.ts` files minus `*.test.ts`, plus "no `.test.ts` appears". The cost it did not weigh is the tier, and `scripts/test-partition.ts` classifies by CONTENT: `execFileSync(` is one of its spawn patterns (`scripts/test-partition.ts:95`), so one such line is enough to move a file.

Measured, not assumed. BEFORE: `node scripts/test-partition.ts unit` → 1213 files and it lists `scripts/static-gates.test.ts`; `node scripts/test-partition.ts integration` → 99 files, and it does not. The probe was then added and was itself correct (`pnpm exec vitest run scripts/static-gates.test.ts` → 11 tests passed, 1 file). AFTER: `unit` → 1212 files, `scripts/static-gates.test.ts` GONE from the list; `integration` → 100 files, and it now lists `scripts/static-gates.test.ts`. That is the trade, in numbers: one resolved-set assertion against the unit-tier coverage of the gate runner (its label set, its timeout bound, its no-`build`-in-the-set rule, its `failedLabels`, and the foundation program's own textual pin).

So the probe was NOT kept. It was reverted to the file's pre-probe content and the digest is identical before and after (`77e3bed34d2e7e5968b3931093d8c9d0af168e9e8744bfd2410f9498a7943867`), and re-classification returns the original split (1213 unit / 99 integration, the file listed in `unit`). No `scripts/test-partition.ts` change and no lint allowance. `scripts/static-gates.test.ts` already carried the rule in its own header — "NO CHILD-PROCESS CONSTRUCT HERE, DELIBERATELY … one process-starting token would exile this pin into the slow integration tier it exists to keep cheap" — and this is that rule observed rather than repeated.

What stays unpinned as a result: the program's resolved file set — that it compiles exactly the 19 non-test sources under `packages/foundation/src` and no test file. The 19-file observation in `L5` is a hand-run measurement, not a test. The textual pin is the smaller sufficient check because the files a program compiles are TypeScript's own include/exclude resolution over declared inputs: asserting `extends`, `noEmit`, the exact `include`, and all four flags pins every input that decides that set, while the rest is the compiler's contract. What the probe would additionally catch is narrow but real — a change to root `tsconfig.json`'s `exclude` silently dropping files from this program — and that same exposure is shared by the root program, so it is a root-config pin's job rather than a foundation one's.

After the revert: `pnpm exec vitest run scripts/static-gates.test.ts test/control-gates.test.ts` → 2 files, 31 tests passed (10 + 21); `pnpm run lint` → `2450 files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression`.

### L8 — the engineering record, and the claims this change made stale (T3)

S5, documentation only. Each of the two records was given the home where a reader meets the thing it is about, not left in a design page.

The rule — `0 diagnostics baselined; no regression` is a statement about a baseline, not about the program, because a ratchet can be green while the compiler reports errors it was never configured to catch — and the falsification technique that goes with it (which program includes the file, and does that program set the flag the diagnostic needs, one command each) now sit in `AGENTS.md` under **"Read a gate's output for what it measured"**, beside the gate inventory and the hook lines a contributor actually reads. The measured detail went where it belongs: the third program, the asymmetry and S3's red-then-restored episode in `docs/turborepo.md` under "The foundation strict program"; the two diagnostics, the fix and the pin in `docs/graph-event-store.md` under "Two `exactOptionalPropertyTypes` defects, and the gate that now covers the class".

Quoted verbatim, and re-measured rather than transcribed from `L3`: with both files taken from `a75a7ae0` and compiled under the four strict flags, the program reported exactly these two diagnostics and nothing else (exit `2`) — `packages/foundation/src/graph-events/event-store.ts(452,7)` **TS2375** (`Type '{ code: string; constraint: string | undefined; }' is not assignable to type '{ code?: string; constraint?: string; }' with 'exactOptionalPropertyTypes: true'`) and `packages/foundation/src/graph-events/replay.ts(200,64)` **TS2379** (`Argument of type '{ stackId: string; graphKind: GraphKind; fromSeq: string; upToSeq: string | undefined; }' is not assignable to parameter of type 'ReplayRequest' with 'exactOptionalPropertyTypes: true'`), each with its two indented `Types of property … incompatible` lines. That measurement ran in a `mktemp -d` copy outside the worktree, since removed; nothing in the repository was written to obtain it.

Stale claims repaired, each verified before editing. `README.md` gates:static list: now seven gates, `typecheck:foundation` with what it compiles, and the 35.6 s / ~26.7 s figures labelled as the six-gate measurement. `AGENTS.md` gate set and timings: seven gates named, the six-gate totals kept and labelled as such, and the seventh gate's cost given separately (2.1 s inside one `gates:static` table, 3.4–5.6 s when run concurrently with the others on a loaded host) — **no new total was invented**. `AGENTS.md` hook statement: three gate lines, and the set it says no hook runs now excludes `typecheck:foundation`, which is the one gate declared in CI and run by the commit hook too. `AGENTS.md` Pre-Commit Checks item 1 and the closing evidence paragraph. `docs/turborepo.md` root-script inventory, the new program section, and the `ci.yml` citations.

Every `path:line` touched was re-checked against the file it names, after T2's `ci.yml` edit moved things: `.husky/pre-commit:26`, `:27`, `:32`, `.husky/pre-push:32`, `.github/workflows/typecheck-tests.yml:25`, `.github/workflows/ci.yml:126`, `:210`, `:211`, `:234` and `:137` all resolve to what their sentences claim. Three did not and were corrected: `AGENTS.md`'s `ci.yml:196` → `:211` and `ci.yml:219` → `:234` (`typecheck:kg` and `fallow:kg` both moved behind T2's comment block), and `docs/turborepo.md`'s `ci.yml:100` → `:211`. Two further references in `docs/turborepo.md` were already stale before this branch and were corrected in passing, as pre-existing documentation defects: `ci.yml:106`/`:108` → `:243`/`:245` (`apply-schemas.sh`), and `ci.yml:30-31` → `:40-41` (the "fail loudly" comment).

**Found and deliberately not fixed, because the file is outside this task's edit surfaces:** `docs/fallow-gates.md:351-352` reads "`pnpm run gates:static` runs the same gate as one of its six steps". It is seven steps now. That is a claim this change made stale and it is handed back to the Lead rather than edited here.

Observed for this task: `pnpm run release:check-docs` exit `0`, silent after its `$ node scripts/check-release-docs.mjs` line (diff mode only speaks when the package version moved, and it did not); `grep -rn 'six independent\|six gates\|six-gate' README.md AGENTS.md docs/` returns exactly two lines, both written by this task and both labelling the historical figure as historical — `README.md:400` "the six-gate measurement, before `typecheck:foundation` joined" and `AGENTS.md:301` "a **six-gate measurement** and are not restated as the current total" — so no surviving mention describes the current gate set as six; `pnpm run lint` `2450 files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression`; `pnpm exec tsc --noEmit` exit `0`; `git diff --name-only` names exactly `AGENTS.md`, `README.md`, `docs/graph-event-store.md`, `docs/turborepo.md` and this file — documentation only, no code, config or test file.

### L9 — S4 measured, nothing applied (T4, measured by the Lead)

Verification-only: no source commit, and nothing was written to root `tsconfig.json`. The command both times was `pnpm exec tsc -p tsconfig.json --noEmit --exactOptionalPropertyTypes`, exit `2` in both cases.

- **Pre-fix `a75a7ae0`:** `94` diagnostics across `57` files — `packages/wiki` 85, `packages/api` 7, `packages/foundation` 2. By code: TS2379 51, TS2375 31, TS2412 5, TS2345 4, TS2322 2, TS2430 1.
- **Post-fix, branch HEAD:** `92` diagnostics across `55` files — `packages/wiki` 85, `packages/api` 7, `packages/foundation` **0**. By code: TS2379 50, TS2375 30, TS2412 5, TS2345 4, TS2322 2, TS2430 1.

The delta is exactly two diagnostics in two files, both foundation's and both fixed by T1; `packages/wiki` and `packages/api` are untouched by this branch. That is the number S4 asked to keep: enabling `exactOptionalPropertyTypes` on the root program would surface 92 pre-existing diagnostics across 55 files, none of them foundation's, which is why the flag stays on the foundation program and off the root one.

### L10 — the last stale step count outside T3's edit surfaces, repaired

`L8` handed back one claim it was not allowed to touch: `docs/fallow-gates.md:351-352` said `pnpm run gates:static` "runs the same gate as one of its six steps". Authorised as a separate small documentation fix; T3 is committed as `91b02257`.

Before: "`.husky/pre-commit` runs `node scripts/pnpm-invocation.ts run fallow:ci`, and `pnpm run gates:static` runs the same gate as one of its six steps, while on a branch whose first commit has not landed yet `HEAD == main` by definition."

After: identical, with "one of its **seven** steps". The count is checked against the source of truth rather than assumed — `scripts/static-gates.ts` carries seven `label:` entries in `STATIC_GATES` (`tsc`, `typecheck:foundation`, `typecheck:tests`, `typecheck:kg`, `lint`, `fallow:ci`, `fallow:kg`), and `fallow:ci` is one of them, which is the positional claim the sentence makes. The paragraph was NOT rewritten into a summary of the seven gates: its subject is why the local mode of `scripts/fallow-ci.sh` warns instead of refusing up front — the commit hook and `gates:static` both run `fallow:ci`, and on a branch whose first commit has not landed `HEAD == main` by definition, so refusing before the analyzer would deadlock the authoring loop. Only the stale numeral changed.

Sweep of the same file for that class of staleness. `grep -ni 'static gates\|gates:static\|six\|seven\|eight\|five\|four gates\|other gates\|gate set' docs/fallow-gates.md` finds: line 351-352, the one repaired above, and nothing else stating a step count or enumerating the set — the file never names the other gate commands, so there is no list to drift. The remaining `five` mentions are `:174`, `:201`, `:216`, `:220`, `:223`, all about **five baselined dead-code findings** in a specific pinned `fallow` 2.82.0 measurement of `fallow:kg`, unrelated to `gates:static` and correct as written. Other positional claims checked and left: `:239` refers to "`AGENTS.md` pre-commit gate 5", which is the Pre-Commit Checks item number (still `fallow:ci`, unchanged) rather than a line number, and `:501-506` says `.husky/pre-commit` DOES run the root `fallow:ci` gate and does not run `fallow:kg` — both still true; the fact that the hook now runs three gate lines does not falsify a sentence whose claim is about *which* gate the hook runs. `:350` quotes the hook's `fallow:ci` line verbatim, unchanged.

Observed: `pnpm run release:check-docs` exit `0`; `git diff --name-only` names `docs/fallow-gates.md` and this file and nothing else; no vitest and no `gates:static` run were started, because the Lead is running the foundation suite in parallel and a second vitest process would contend for the same database.

### L11 — the zero was this tree's, not the consumer program's (correction)

Whole-feature verification returned one blocker, and it was in `L8`'s own documentation: `docs/turborepo.md`, the paragraph beginning "Why it exists is a measurement, not a preference." It said the reporting program "belonged to a consumer — and it included **zero** files under `graph-events/`", then supported that with the `--listFiles | grep -c graph-events` → `0` measurement. That reads as a property of the consumer's program. It is a property of **this tree**, where no KG source imports the subpath: the KG program reaches `graph-events/` only through an import, so with the import absent there is nothing for its strict flags to check.

The verifier refuted the sentence by adding one import of `@repo/foundation/graph-events` to a KG source in scratch: the same `--listFiles` then reported **`8`** `graph-events/` files, and `pnpm run typecheck:kg` reported the TS2379 diagnostic — which is exactly how the defect was reported in the first place. So the sentence was false for the configuration that reported the defect and true only of the tree.

Before: "The program that did report them belonged to a consumer — and it included **zero** files under `graph-events/`: `tsc -p packages/llmwiki-kg/ts/tsconfig.json --listFiles | grep -c graph-events` → `0`, against `11` matches for `packages/foundation/src`."

After: "The program that did report them belonged to a consumer, and **what kept it quiet here is this tree, not that program's configuration**: the KG program reaches `graph-events/` only through an import a KG source makes, and no KG source imports `@repo/foundation/graph-events` today. Measured on this tree, `tsc -p packages/llmwiki-kg/ts/tsconfig.json --listFiles | grep -c graph-events` → `0`, against `11` matches for `packages/foundation/src` — the program does compile eleven of foundation's files, just none under that subpath." The measurement stays, because it is the reason nothing here failed; only its scope changed. The paragraph also now records the refutation (one import → `8` files → TS2379), so the reader sees why the number is a fact about the tree rather than an achievement of the program.

Sweep of the same section for sentences inheriting the error. Two more, both corrected:

- The inventory table's KG row read "`packages/llmwiki-kg/ts/tsconfig.json` — sets all four flags, includes zero `graph-events` files", presenting the tree's zero as a fact about the configuration. It now reads "sets all four flags; reaches `graph-events/` only through an import a KG source makes, and none does today (this tree: `0` of those files, against the `11` other foundation files it does reach)".
- The section's opening line read "on the base commit no program compiled it under the flags its consumers use", which overgeneralised from the subpath to the whole package — and is simply false as written, since the KG program compiles `11` foundation files under exactly those flags. It now says "no program compiled its `graph-events/` subpath under the flags its consumers use".

Same measurement re-taken in this worktree rather than transcribed: `tsc -p packages/llmwiki-kg/ts/tsconfig.json --listFiles | grep -c 'packages/foundation/src'` → `11`, and the eleven named files are `stack-id`, `stack-migration`, `providers`, `lint-threat`, `lint-verdict`, `dimensions-port`, `contradiction-key`, `index`, `health-report`, `docx-to-markdown`, `extraction-request-cap` — none under `graph-events/`. The supporting claim "no KG source imports `@repo/foundation/graph-events` today" was verified by grep over `packages/llmwiki-kg/ts/src`, `packages/wiki/src` and `packages/api/src`, which returns nothing.

`docs/graph-event-store.md` states the same fact and was NOT edited (outside this task's edit surfaces): its passage scopes with "The one program **in the tree** that does set it …", which is the correct scoping and is what the turborepo paragraph now agrees with in substance, and its `--listFiles | grep -c graph-events` → `0`/`11` phrasing is kept identical where the sentence does the same work. One residual sharpening remains available there and is reported rather than taken: it does not say the program reaches those files only through an import, and it does not record the one-import refutation, so a reader of that file alone still has to infer why the zero is tree-dependent.

Observed: `pnpm run release:check-docs` exit `0`; `git diff --name-only` names `docs/turborepo.md` and this file and nothing else; no test, gate or build was run.

### L12 — the two durable probes, taken without paying the tier (T2, continued)

Whole-feature verification passed S2 and S6 and returned two probes. Both were written to spawn nothing, because the non-negotiable condition is that `scripts/static-gates.test.ts` stays in the unit tier — the previous probe was declined for exactly that cost, and the earlier measurement stands: one `execFileSync(` line moves the file (unit 1213 → 1212, integration 99 → 100).

Probe 1, in `scripts/static-gates.test.ts`: pins the two ROOT inputs that decide the strict program's file set — `tsconfig.json`'s `exclude` is exactly `["**/*.test.ts", "dist", "node_modules"]` after sorting, and its `include` still carries `packages/foundation/src/**/*.ts`. The comment states the nuance rather than hiding it: the strict program's own `include` narrows to foundation, and the ROOT `exclude` is what keeps `*.test.ts` out of the program it extends, so the pair is pinned because neither file alone decides the set and neither is where a future author looks. This closes the gap `L7` left open — a root exclusion that silently shrinks the gate with every other test still green.

Probe 2, in `test/control-gates.test.ts`: pins that the CONSUMER stays strict — `packages/llmwiki-kg/ts/tsconfig.json` keeps `compilerOptions.exactOptionalPropertyTypes === true` and `compilerOptions.strict === true`, with a comment recording what turning either off costs: the program that made this defect visible stops being able to see it, and `kg-typecheck-baseline.json` absorbs the difference in silence, because a baselined ratchet counts diagnostics and never re-derives the strictness that produces them. S6 rested on that program setting the flag and nothing pinned it.

Both read their configs through the repository's existing JSONC strip — `static-gates.test.ts` already had `jsonc()` from the program pin, and `control-gates.test.ts` gained the same one-liner over its existing `STRING_OR_COMMENT`; `turboGraph()` there now delegates to it instead of carrying its own copy of the strip, so the file has one comment-stripping reader rather than two that could drift. No new dependency, no child process, no lint allowance.

Load-bearing, proven in a scratch copy under `$TMPDIR` and never in the worktree: the tree was rsynced without `node_modules`/`.git`/`dist`, `node_modules` symlinked back, and `git init` run so the file's own `git ls-files CLAUDE.md` case still works. Breaking each pinned property in that copy:

- extra root exclusion — added `packages/foundation/src/graph-events/**` to the scratch `tsconfig.json`'s `exclude` → `1 failed | 32 passed (33)`, `FAIL scripts/static-gates.test.ts > … the foundation gate's file set cannot shrink unnoticed > pins the root include/exclude pair that decides what the strict program compiles`, `AssertionError: an extra exclusion silently shrinks the strict program's file set: expected [ '**/*.test.ts', 'dist', …(2) ] to deeply equal [ '**/*.test.ts', 'dist', …(1) ]`.
- flag off — `exactOptionalPropertyTypes: false` in the scratch KG config → `1 failed | 32 passed (33)`, `AssertionError: without it the consumer cannot see the optional-member defect this gate exists for: expected false to be true`.
- the other flag off — `strict: false` with `exactOptionalPropertyTypes` back on → `1 failed | 21 passed (22)`, `AssertionError: strict carries strictNullChecks, which those diagnostics need: expected false to be true`.

Restoring both scratch configs to the worktree's bytes (`diff -q` clean on both) returned `2 passed (2)` files and `33 passed (33)` tests, so each failure was the property and not the edit. The scratch directory, with its `node_modules` symlink unlinked first, was removed afterwards.

In the worktree, after the pins: `node scripts/test-partition.ts unit | grep -c 'static-gates.test.ts'` → `1` and `... integration | grep -c ...` → `0`, so the tier did not move; `pnpm exec vitest run scripts/static-gates.test.ts test/control-gates.test.ts` → 2 files, 33 tests passed (11 + 22); `pnpm run lint` → `2450 files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression`.

### L13 — close-out (T1–T4)

Every task is done and every commit below is on `a75a7ae0..HEAD`. The head this entry is written against is `816d37f2`, the last of the seven; this commit adds only this document, its filled `Commit` cells and this entry.

The commits, from `git log a75a7ae0..HEAD`.

- `b2b7df19` — this feature document.
- `8044ca5c` — **T1**: the two fixes in `event-store.ts`/`replay.ts` plus the characterisation pin.
- `6a1274f1` — **T2**: `tsconfig.foundation-strict.json`, `typecheck:foundation`, `STATIC_GATES` membership, the CI step, the pre-commit hook, and their wiring pins.
- `91b02257` — **T3**: the engineering record and the repaired six→seven claims.
- `b97069a5` — the `docs/fallow-gates.md` step-count repair (T3 follow-up, `L10`).
- `ebe4e8ce` — the S5 blocker fix in `docs/turborepo.md` (T3 follow-up, `L11`).
- `816d37f2` — the two durable pins: root include/exclude, KG strict flags (T2 follow-up, `L12`).

**Verifier verdicts, as returned.** T1's work unit: **S1 PASS, no blocker**. T2's work unit: **S2 PASS, S3 PASS, no blocker**. Whole feature: **S1, S2, S3, S4 and S6 pass; S5 a blocker** — one false sentence in `docs/turborepo.md`, which presented the KG program's zero `graph-events` files as a property of that program rather than of this tree. That was corrected in `ebe4e8ce`, together with two further sentences in the same section that had inherited the same error (the inventory's KG row and the section's opening line), both named in `L11`.

**Gates on the delivered tree.** `pnpm run typecheck:foundation` → exit `0`, no output. `pnpm run typecheck:kg` → exit `0`, `693 files checked; 0 diagnostics baselined across 0 entries …; no regression`. `pnpm exec tsc --noEmit` → exit `0`. `pnpm run gates:static` → `1 of 7 failed — typecheck:tests`, with `typecheck:foundation ok 5.6 s` in its table. `pnpm exec vitest run scripts/static-gates.test.ts test/control-gates.test.ts` → 2 files, 33 tests, 0 failed. `pnpm run lint` → `2450 files scanned; 550 baseline violations in 392 files across 417 rule/file entries; no regression`. `pnpm run fallow:ci` → verdict pass, 0 dead-code, 0 complexity, 0 duplication. `pnpm run release:check-docs` → exit `0`. `pnpm --filter @repo/foundation test` → `Test Files 813 passed | 4 skipped (817)`, `Tests 4960 passed | 5 skipped (4965)`, 0 failed, 0 timeouts, exit `0`. The `+1` test over the `a75a7ae0` baseline of `4959` is the characterisation pin; no file count changed.

**Failed, skipped or pending, stated plainly.** (a) `typecheck:tests` is red inside `gates:static` on `packages/wiki/src/ingest/web-error-redaction.test.ts` (`1 diagnostics exceeds baseline 0`): pre-existing, explicitly out of scope, not touched, and `test-typecheck-baseline.json` is unchanged. (b) `test/hooks-wiring.test.ts` reports 2 of 11 failing **on this host**, both asserting a commit's stderr byte for byte against the `commit-msg` hook's Node-24 re-exec notice; the same file passes 11/11 under Node 24, and the failures reproduce with `pre-commit` at its `HEAD` content — environmental and pre-existing. (c) The foundation suite was run **five times** across this feature and two of those runs were red on a 30-second timeout in `test/lint-report-only.test.ts`, a file this branch never touches: `packages/wiki/src` contains no `graph_events` reference at all, so the new pin's trigger table lock cannot reach that path, and the pin's own file passed in 8.5 s in the same run. `a75a7ae0` is green and the delivered tree is green, so this is recorded as a **residual flakiness observation with the mechanism excluded**, not as a pass.

**Residual exposure, named rather than glossed.** The strict program's resolved file set is pinned by its **inputs** — the root include/exclude pair and the four flags — and not by a compiler run, deliberately: the probe that would assert it moves `scripts/static-gates.test.ts` into the integration tier, measured in `L7`. A TypeScript resolution change, as opposed to a config edit, therefore remains uncaught. Turbo does not run this gate and is not claimed to. Nothing was pushed, merged or branched off; no `--no-verify` was used; no baseline file was touched.
