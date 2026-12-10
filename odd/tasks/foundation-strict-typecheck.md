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
| T1 | S1 | worker | pending close-out | done |
| T2 | S2, S3 | worker | pending close-out | pending |
| T3 | S5 | worker | pending close-out | pending |
| T4 | S4 | verification-only | verdict recorded, no source commit | pending |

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
