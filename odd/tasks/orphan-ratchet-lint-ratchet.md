# orphan-ratchet-lint-ratchet

Feature: `scripts/lint-ratchet.test.ts` must become attributable instead of frozen as an orphan, by importing a real exported symbol from `scripts/lint-ratchet.ts` and asserting a contract its existing cases cannot isolate. Branch `fix-orphan-ratchet-lint-ratchet-test`, base `8f2e7e0c`.

## Specs

**S1 — The frozen list is a ratchet, never a paste target.** Verbatim from `test/package-selection-union.test.ts:74-82`:

> ```
> /**
>  * The orphan ratchet, frozen at the run that introduced this guard.
>  *
>  * THE DIRECTION MATTERS. A NAME APPEARING HERE IS A REGRESSION TO INVESTIGATE, not
>  * a line to paste: it means a test reached no package source root and no meta
>  * root, which is exactly the hole this guard exists to catch, so find out why it
>  * stopped being attributed before touching this list. A name DISAPPEARING is a
>  * decrease — delete its entry. Never regenerate the list to make a red test pass.
>  */
> ```

So `test/package-selection-union.test.ts` must end BYTE-IDENTICAL in this change.

**S2 — Orphanhood in `scripts/package-selection.ts`, verbatim (`:343-346`):**

> ```typescript
> /** True when a test reaches no repo-local module but itself, from outside every package. */
> function isOrphan(testFile: string, imported: readonly string[]): boolean {
>   return !isInsidePackage(testFile) && imported.length === 0;
> }
> ```

`scripts/` is outside every package surface, so for this file `isOrphan` reduces to `imported.length === 0`: the import closure is the only lever.

**S3 — The failure this change removes.** Verbatim, `test/package-selection-union.test.ts:318`:

> ```typescript
>   expect(result.orphan).toEqual([...FROZEN_ORPHANS]);
> ```

Observed before the fix: `expected [ …(37) ] to deeply equal [ …(36) ]`, the extra entry being `scripts/lint-ratchet.test.ts`.

## Tasks

| ID | S# | File | Outcome |
| --- | --- | --- | --- |
| T1 | S2, S3 | `scripts/lint-ratchet.test.ts` | Imports `violationKey` and `type HouseViolation` from `./lint-ratchet.js` and adds ONE case pinning key identity (line and message excluded, file and rule included). No existing case touched. |
| T2 | S1 | `test/package-selection-union.test.ts` | Zero diff. `git diff -- test/package-selection-union.test.ts` is empty; `FROZEN_ORPHANS` keeps 36 entries and the new name was never pasted into it. |

## Log

**L1 — the assignment's defect statement, verbatim.**

> `test/package-selection-union.test.ts:318` fails deterministically: it compares `result.orphan` against `FROZEN_ORPHANS` (36 entries) and receives those 36 plus `scripts/lint-ratchet.test.ts`. That test was added by 69a0dfa8, imports only `node:*` and `vitest`, and reaches its subject as a spawned path string (`SCRIPT`, ~:108), so it is an orphan by construction.
>
> Orphanhood is defined in `scripts/package-selection.ts`:
> ```typescript
> function isOrphan(testFile: string, imported: readonly string[]): boolean {
>   return !isInsidePackage(testFile) && imported.length === 0;
> }
> ```
> `scripts/` is not inside a package surface, so the ONLY lever is `imported.length`. A real repo-local import of a sibling module makes it non-zero and the test stops being an orphan.

**L2 — import safety, proven at `scripts/lint-ratchet.ts:428-431`** (the assignment cited "520-523"; the file is 436 lines, so the guard lives at 428-431):

> ```typescript
> /** Only the command entry runs the gate; importing this module for its comparison does not. */
> const invokedDirectly =
>   process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
>
> if (invokedDirectly) {
> ```
>
> Importing the module therefore defines `main` and the comparison functions without running the CLI. `scripts/lint-ratchet.ts` was NOT modified.

**L3 — `isOrphan` reduces to `imported.length`.** `isInsidePackage("scripts/lint-ratchet.test.ts")` is `false` for every run, so the first conjunct is a constant and the whole predicate is `imported.length === 0`. The import closure was empty because the file imports only `node:child_process`, `node:fs/promises`, `node:os`, `node:path`, `node:url` and `vitest`, and reaches its subject as the string `SCRIPT` handed to `spawnSync`. One repo-local import moves the closure off zero.

**L4 — why `violationKey` identity is the genuine assertion.** `violationKey` is the one exported comparison the existing cases cannot isolate. Count the nine precisely: EIGHT spawn the CLI through `runRatchet([...])` (nine invocations, because `createScratch` itself runs `--update` once) and prove CLI-level `--update` drop/refuse semantics and check-mode exit/message behaviour through a scratch repository; the NINTH, "grants no allowance for the two preview-readonly boundary reaches" (`:276-283`), reads `eslint-baseline.json` directly and asserts a contract that is not `violationKey`'s at all. The "never absorbs an excess of 3" case observes three failure lines for one key, which is counting, not identity. What identity pins is the property the counting depends on: `line` and `message` are not part of a baseline key, so N violations of one rule in one file collapse to one entry that must be counted to N, while a different `file` or `ruleId` is a different entry. No case there can isolate that without depending on the repository's live lint state. The new case therefore consumes nothing and mutates nothing; it asserts pure key construction.

**L5 — why the freeze was rejected.** The fallback (one `// LEGITIMATELY ORPHAN, investigated not pasted` entry) was available and honest, but this file is NOT unattributable: it has a subject that can be imported without side effects (L2), and it has a real assertion worth making (L4). The other frozen entries reach their subjects through a child process or as text precisely because that shape IS the thing they guard; here the spawn shape only tests the CLI end to end, which the existing cases keep. Freezing would have declared permanently unattributable something that is one import away from attributable.

**L6 — no `scripts/` entry was added, and that precedent was avoided.** `test/package-selection-union.test.ts` holds no `scripts/*.test.ts` entry, so pasting one would have created the first such precedent and widened a ratchet whose stated direction is investigate-first. The diff to that file is zero bytes.

**L7 — verification scope.** Scoped exactly as instructed: the union suite, the ratchet suite, the package-selection sibling suites, `typecheck:tests`, `tsc --noEmit`, `lint`, `fallow audit --changed-since 8f2e7e0c`. The full suite was NOT run and is not claimed green.

**L8 — the independent verification outcome, recorded.** A verifier passed every hard constraint: `FROZEN_ORPHANS` byte-identical at 36 entries with zero `scripts/` paths, `git diff 8f2e7e0c -- scripts/lint-ratchet.ts` empty, the import guard confirmed at `:428-431` and probed import-safe (no CLI side effect on import), and all nine existing cases still passing. It also ran a mutation probe rather than trusting the claim: with `violationKey` changed to `` `${file} ${ruleId}:${line}` `` the new case failed at `:224`, so the case is genuinely sensitive to a key that absorbs location. It found two defects, both fixed under the same edit surfaces in L9.

**L9 — two corrections the verifier asked for.** (i) `scripts/lint-ratchet.test.ts:225` compared against `LIVE_KEY`, the spawn fixtures' own constant (`:47`). That coupling would have made this case fail for a reason unrelated to key identity the moment those fixtures were edited, and a spurious failure sitting next to the orphan list is exactly the pressure that produced this defect in the first place; the literal `"packages/demo/big.js max-lines-per-function"` replaces it and `LIVE_KEY` itself is untouched. (ii) L4's count was wrong: it is eight spawning cases, not nine, with the ninth reading `eslint-baseline.json` directly. L4 and the header now say so.
