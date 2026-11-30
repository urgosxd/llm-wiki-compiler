# Remove the fabricated tier from lint findings

Producer, type and doc change for threat-less lint findings. Branch `fix/untiered-findings`, base `7173df09`.
Two commits: **C1** producer and type, **C2** the discriminating tests and the RED leg.

## Specs

S1. `findingsByThreat` counts **only findings that carry a `threat`**. A threat-less finding contributes no key. "A finding without `threat` must not acquire one."

S2. Add **`untieredCount: number`** beside `findingCount` on `DimensionLintState`, and on `JobLintState`. Required on new records. It goes on **both** records because both carry `findingCount` and `findingsByThreat`: an aggregate that cannot satisfy the S5 invariant would publish a total it cannot account for.

S3. "**`JobLintFinding.threat` becomes optional.** When the source has no tier, the key is **absent**, not filled. Key-presence rule as everywhere else in this record: absent means *no tier was assigned*, never *LOW*."

S4. "**`threatOf` loses its fallback.**" `threatForSeverity` has exactly one caller, inside `threatOf`, so removing the `??` makes it dead code: **delete it and delete the test that pins it** (the case in `packages/api/src/tier-vocabulary.test.ts` asserting `info`/`warning`/`error` all map to `LOW`). "Do not leave a `??` that reintroduces the default in a helper nobody looks at."

S5. "Per dimension: **`Σ findingsByThreat values + untieredCount === findingCount`**. Assert it in tests. If it cannot hold for a real reason, state the reason and do not ship a false invariant — that rule stands." The pre-existing `Σ lintRuns[*].findings === findingCount` equality is **already known not to hold** and is documented in `types.ts` as not an invariant: do not resurrect it.

S6. "**Nothing currently distinguishes *no tier → LOW* from *no tier → omitted***; every assertion uses explicit threats or an empty bucket. That gap is why this shipped." The test that closes it: a finding **with no `threat`** must be absent from `findingsByThreat`, must increment `untieredCount`, and must have **no `threat` key** in its `JobLintFinding`. "**And prove it can fail:** restore the `?? threatForSeverity(...)` fallback and that test must go **RED**. Quote the failure."

S7. "Required on new records, and — see the durability note — say precisely what it means." "**`wiki.ingest_job.payload` is never deleted. Old records carry the fabricated `LOW` and will keep it forever; there is no migration and the field's meaning changes only for records written from now on.** Put that in the type doc and in the contract doc: a reader comparing an old job with a new one will see `{LOW: n}` where the new one shows `untieredCount`. Say it so nobody reads the difference as a regression." Because reads are typed access with no runtime schema, an old record also carries **no `untieredCount` at all** while the type declares it present: the type describes records written from now on, and a reader of an older row must treat the field as unknown, not as `0`.

S8. Fence. "No change to `BLOCKING_DIMENSIONS`. No per-dimension verdict. **A finding without a tier must not become blocking-eligible** — confirm with the type or a test that untiered findings stay outside the verdict path. No migration, no baseline edit, no change to `foundation/src/lint-verdict.ts`."

S9. Delivery. "Two commits: (1) the producer and the type, (2) the tests including the RED leg. Each green alone; extend any whole-record `toEqual` pin with observed values in commit 1 (never `toMatchObject`) and say so." Gates per commit: `tsc`, `typecheck:tests`, `typecheck:kg`, `lint`, focused suites, both fallow gates at `FALLOW_BASE=7173df09`. "**Watch `jobs/run.ts`: it sits at 399 counted lines against a `max-lines: 399` ceiling.** Any line you add there must be reclaimed in the same file. Report the count before and after." "Review map and authored line count in each commit body."

## Tasks

T1 | S1-S9 | doc: write this feature document | C1
T2 | S4, S7 | producer: drop the `??` from `threatOf`, delete `threatForSeverity`, correct the "absent means the default for my severity" JSDoc | C1
T3 | S1, S5 | producer: `findingsByThreat` skips threat-less findings; the same pass yields the untiered count | C1
T4 | S2, S3, S7 | types: `untieredCount` on `DimensionLintState` and `JobLintState`, `threat?` optional, durability text on both | C1
T5 | S3 | producer: omit the `threat` key entirely, never write `threat: undefined` | C1
T6 | S4, S8 | ripple: every other `threatOf` consumer accepts `Threat | undefined` | C1
T7 | S2, S3 | contract: regenerate the published ingest OpenAPI artifact; diff limited to the two fields | C1
T8 | S1-S5, S9 | tests: repair only what the removal forces; extend whole-record pins with observed values | C1
T9 | S9 | size: `run.ts` counted lines at or under the ceiling, reported before and after | C1
T10 | S9 | gates for C1 | C1

T11 | S5, S6, S8 | tests: anti-vacuity test, invariant assertion, fence proof | C2
T12 | S6 | evidence: restore the fallback, quote the RED, revert | C2
T13 | S9 | gates for C2 and the broad `vitest related` population | C2

## Log

L1. The Manager's assignment, verbatim:

Project assignment for branch fix-untiered-findings:

REMOVE THE FABRICATED TIER. `main` @ `7173df09`. Branch `fix/untiered-findings`.
Node 24 on PATH. **No push, no merge, no `--no-verify`, no baseline edit.**

## The defect, measured
`findingsByThreatOf` (`run.ts:437-444`) computes `const level = threatOf(finding)` with no guard, and `threatOf` (`foundation/src/lint-threat.ts:143-145`) is `finding.threat ?? threatForSeverity(finding.severity)`. `threatForSeverity` maps **`info`, `warning` and `error` all to `LOW`** — a table whose three inputs produce one output.
So a corpus finding that carries **no** tier is published as `LOW`. For the observed 889 wiki corpus findings that is `{ LOW: 889 }`, which does not report a tier — it reports that there was none, dressed as one.

## The change
**A finding without `threat` must not acquire one.**
1. `findingsByThreat` counts **only findings that carry a `threat`**. A threat-less finding contributes no key.
2. Add **`untieredCount: number`** beside `findingCount` on `DimensionLintState`, and on `JobLintState` if the reconciliation below needs it there. Required on new records, and — see the durability note — say precisely what it means.
3. **`JobLintFinding.threat` becomes optional.** When the source has no tier, the key is **absent**, not filled. Key-presence rule as everywhere else in this record: absent means *no tier was assigned*, never *LOW*.
4. **`threatOf` loses its fallback.** If `threatForSeverity` then has no other caller, **delete it and its test** — a helper that exists only to serve a deleted default is dead code. If it has other legitimate callers, leave it and report them. Do not leave a `??` that reintroduces the default in a helper nobody looks at.

## The reconciliation invariant, extended
Per dimension: **`Σ findingsByThreat values + untieredCount === findingCount`**.
Assert it in tests. If it cannot hold for a real reason, state the reason and do not ship a false invariant — that rule stands. Note the shape you are inheriting: the pre-existing equality between `Σ lintRuns[*].findings` and `findingCount` is **already known not to hold** (measured `Σ = 1` against a bucket of `2` via a caller-supplied `classifyThreats`), so do not resurrect it as an invariant.

## RED anti-vacuity — the test that does not exist today
**Nothing currently distinguishes *no tier → LOW* from *no tier → omitted***; every assertion uses explicit threats or an empty bucket. That gap is why this shipped.
Write the test that closes it: a finding **with no `threat`** must be absent from `findingsByThreat`, must increment `untieredCount`, and must have **no `threat` key** in its `JobLintFinding`.
**And prove it can fail:** restore the `?? threatForSeverity(...)` fallback and that test must go **RED**. Quote the failure.

## Durability — this must be written, not implied
`wiki.ingest_job.payload` is never deleted. **Old records carry the fabricated `LOW` and will keep it forever; there is no migration and the field's meaning changes only for records written from now on.** Put that in the type doc and in the contract doc: a reader comparing an old job with a new one will see `{LOW: n}` where the new one shows `untieredCount`. Say it so nobody reads the difference as a regression.

## Fence — hard
No change to `BLOCKING_DIMENSIONS`. No per-dimension verdict. **A finding without a tier must not become blocking-eligible** — confirm with the type or a test that untiered findings stay outside the verdict path. No migration, no baseline edit, no change to `foundation/src/lint-verdict.ts`.

## Delivery
Two commits: (1) the producer and the type, (2) the tests including the RED leg. Each green alone; extend any whole-record `toEqual` pin with observed values in commit 1 (never `toMatchObject`) and say so.
Gates per commit: `tsc`, `typecheck:tests`, `typecheck:kg`, `lint`, focused suites, both fallow gates at `FALLOW_BASE=7173df09`. **And the broad `vitest related` at the final HEAD** with its file and test population as numbers.
**Watch `jobs/run.ts`: it sits at 399 counted lines against a `max-lines: 399` ceiling.** Any line you add there must be reclaimed in the same file. Report the count before and after.
Review map and authored line count in each commit body.

## Report
1. The three type changes and the doc text, verbatim.
2. What `findingsByThreat` looks like now for 889 threat-less findings, and what `untieredCount` says.
3. Whether `threatForSeverity` was deleted or kept, with its other callers if kept.
4. The new test, and the **quoted RED** when the fallback is restored.
5. The extended invariant: holds, or the exact reason it cannot.
6. `run.ts` counted lines before and after.
7. Two commits, SHAs, stats, gates, and the broad-run population.
Last line: `Risk: item N (reason)` or `Risk: none`, then confirm the fence held.

L2. Lead delivery decision. The assignment puts "the tests" in commit 2 and also requires commit 1 to extend whole-record `toEqual` pins with observed values. Both hold under one split: **C1** carries only the test repairs the producer diff forces — a test for a deleted function, an expectation that pins the fabricated default, a pin missing `untieredCount` — because C1 cannot be green otherwise. **C2** carries every test that did not exist before, plus the RED leg. Nothing in C2 weakens a C1 assertion.

L3. Lead delivery decision on test-first. C1 changes behaviour by deleting a default, and its RED is observed inline: the assertions that pin `LOW` must be run *after* the producer edit and quoted failing, then repaired. The durable, quotable RED the assignment prescribes is the restoration proof in T12, which is stronger because it can be re-run at any time. No committed test may depend on the restoration.

L4. Reconnaissance evidence (read-only, verified). `blocks` is `threatOf(finding) === "HIGH"` in `packages/foundation/src/lint-threat.ts` and again in `packages/foundation/src/lint-verdict.ts`. With `threatOf` returning `undefined`, an untiered finding fails `=== "HIGH"` exactly as a `LOW` one did, so **the verdict outcome is unchanged and the fence holds by type** (S8). Reads of the persisted payload are typed access with no runtime schema, so no old row fails to parse; the consequence is a missing field, not an error (S7).

L5. Interface decision (Lead). `threatOf` is kept, not inlined at its call sites: it is the single documented seam for the key-presence rule, and inlining it would spread that rule across four production call sites. Its body becomes the bare `finding.threat` read and its return type widens to `Threat | undefined`.

L6. Manager correction (accepted). The "worktree is clean, no commits, start from nothing" report described the PRIMARY checkout (/home/urgosxd/Desktop/ofk/llm-wiki-compiler, branch main), not this worktree, and is withdrawn. Disk state is evidenced only by `git status --porcelain` and `git diff --stat`. The Manager takes no action against this checkout and asks for that output before needing anything from it.

L7. Manager rule on the invariant. The guarded invariant is a READ assertion. It must not be able to fire where firing destroys committed work, and it cannot be a runtime guard over stored records: an old row carries no `untieredCount` and cannot satisfy it by definition. It is asserted in tests over records the producer just built.

L8. Manager rule on the RED leg. If the RED leg needs a full suite run to show, it is not a RED leg, it is a suite run. It names the file and the assertion that goes red, and it goes red from restoring the `??` fallback, not from running everything.

L9. Pre-existing failures at base, verified and NOT fixed (out of scope, reported rather than absorbed): `test/package-selection-union.test.ts` fails because `FROZEN_ORPHANS` was never updated for `test/scripts/fallow-base-precheck.test.ts`, which is committed at base; `test/artifact/bundle-engine.test.ts` fails because its quiet-scope regex matches the bundle's `__esm` emission zero times while its sibling assertion `toBeLessThanOrEqual(1)` passes vacuously at zero. Neither names a file in this diff.

L10. Verified at C1 (independent read-only verification). The two new throws are UNREACHABLE: `semantic-judgement.ts` returns only `HIGH`/`MEDIUM`, and `refusalThreatOf` is reachable only from findings filtered by `blocks`, i.e. declared `HIGH`. The comparator is IDENTICAL for findings that carry a tier; untiered findings now rank last, and nothing asserted that, which is why C2 adds the ordering test. The contract doc's measured page bytes (5,790 / 13,629 / 23,141 B) were verified by execution and are correct, not churn: the difference from base is 15 B per finding, the omitted `"threat":"LOW"` key. Three unrequested citation-to-anchor conversions were reverted; the one pin the change falsified was corrected.
