# Lint by dimension payload

Branch `feat/lint-by-dimension-payload` off `main` @ `1d0aea83`. Camino 1: per-dimension lint contribution on the wire. This is serialisation and aggregation only — no process change.

## Specs

**S1 — Frozen shape, exactly, no additions.** In `packages/wiki/src/services/ingest/jobs/types.ts`, beside `JobLintState` (:296-385, `DimensionLintState` landing at `:255-266`):

```ts
export interface DimensionLintState {
  readonly findingCount: number;
  readonly findingsByThreat: Readonly<Partial<Record<Threat, number>>>;
  /**
   * `false` here does NOT mean this dimension passed the gate — it means it does
   * not participate in the gate at all. BLOCKING_DIMENSIONS is ["kg"], so a wiki
   * HIGH cannot refuse a run. Never render `false` as a pass: "found nothing
   * grave" and "would not block even if it did" are different claims.
   */
  readonly blocked: boolean;
  readonly skippedReason?: DimensionSkipReason;
}
```

On `JobLintState`, additive and optional:

```ts
  readonly byDimension?: Readonly<Partial<Record<DimensionName, DimensionLintState>>>;
  readonly unstampedCount?: number;
```

Rules, each with a reason — the B emission policy, the only reading that survives the Manager's Optional rule (L3):
- **Optional.** `byDimension` absent means *this build predates the field*, never *empty*. Same key-presence rule as `job.lint` itself — never a zero, never a `false` flag. Inside this producer, a record it writes always EMITS the field, `{}` included: presence is what marks a build that writes it.
- **`{}` is a documented state, not an anomaly.** `byDimension: {}` means the record measured no dimension at all — the file-authority ingest, which runs no dimension, reports exactly that (`service.ts:485-496`). It is reachable, so it is documented.
- **Two entry states, never spelled alike.** `skippedReason` PRESENT = that dimension DID NOT RUN, and the reason says why (`disabled | not-attempted | declined` at this layer). `skippedReason` ABSENT = it RAN, so `findingCount: 0` there is a MEASUREMENT — "ran and found nothing" — not an omission.
- **`blocked` is DERIVED, never a verdict.** It is `refused && eligibleOf(findings).length > 0`, so `false` on a dimension means it does not participate in the gate at all, never "it passed": `wiki` is always `false`, because `BLOCKING_DIMENSIONS` is `["kg"]`.
- **NO `verdict` per dimension.** It does not exist in the process; adding it would assert a symmetry nobody measured.
- **`unstampedCount` OMITTED when zero**, never written as `0`; the invariant reads it as `(unstampedCount ?? 0)`. The caveat is non-vacuity: the omission is sound only because the reconciliation sum is what proves nothing was lost, so the invariant test must assert the sum on a record that actually CARRIES findings — an empty record satisfies it for the wrong reason.
- **`not-in-route` is UNREACHABLE here, and must be reported as unreachable rather than manufactured.** The async ingest's route is the constant `INGEST_DIMENSIONS`, so only `disabled`, `not-attempted` and `declined` can arrive. It stays in the union because another caller composes a narrower route (`compileReportOf`, `packages/api/src/host/compile-report.ts:80`).
- Aggregate `verdict`, `findingCount`, `findingsByThreat`, `blocked` stay exactly as they are, same meaning. Old clients change nothing.
- `DimensionName` is `"wiki" | "kg"` (`packages/wiki/src/dimensions/types.ts:106`); `Threat` is `"HIGH" | "MEDIUM" | "LOW"` (`packages/foundation/src/lint-threat.ts:77`); `DimensionSkipReason` is `"not-in-route" | "disabled" | "declined" | "not-attempted"` (`packages/wiki/src/dimensions/outcome.ts:55`). New imports use `import type`, matching `types.ts:79`.

**S2 — Aggregation.** Group `IngestOutcome.lint.findings` by `finding.dimension`, which is already stamped before the fold (`packages/wiki/src/dimensions/coordinator.ts:883`); stamps at `:159` (`recordCommit`: each dimension's own `name`) and `:976-977` (`stampClassifierFindings`: classifier findings → `"wiki"` via `CLASSIFIER_DIMENSION`, `dimensions/blocking-eligibility.ts:60`). Findings WITHOUT a stamped dimension go to `unstampedCount` — never redistributed to a dimension (that would invent provenance), never dropped (that would lose them). `DimensionFinding` is `provenance.ts:45-47`; `LintResult` declares no `dimension` (`packages/wiki/src/linter/types.ts:8-35`), so the aggregator must tolerate its absence rather than assume it (`StampedFinding`, `provenance.ts:56`). That tolerance is DEFENSIVE today: no production path reaches it (L4), and the loss it prevents is silent, which is why the branch stays.

The job-level reduction this change extends is `findingsByThreatOf()` at `packages/wiki/src/services/ingest/jobs/run.ts:433-440` (the `for` loop at :435-438) and, inside `lintStateFor()` (`run.ts:566-588`), `findingCount = findings.length` at `:580` plus the new `findingsByDimensionOf()` (`run.ts:462-478`) whose buckets become `byDimension` at `:584`. The aggregate members are still reduced from the SAME `findings` array as before, so S4 holds by construction.

**S3 — Reconciliation invariant, in the TESTS and in the CLIENT, never in the producer.** Corrected by the owner (L7): the earlier text placed this invariant "in the producer", and that was wrong. Whenever `byDimension` is present:

`Σ byDimension[*].findingCount + (unstampedCount ?? 0) === findingCount`, and the same sum per threat bucket.

Two decisions are recorded verbatim, and `test/services/ingest-job-lint-by-dimension.test.ts` carries both of them beside the per-threat branch:

> When `unstampedCount` becomes reachable, the per-threat leg stops being verifiable. The remedy is a per-threat unstamped breakdown, deliberately not built because the job surface cannot produce unstamped findings today.

> The reconciliation is asserted in the tests and enforced in the client, never in the producer: a producer that throws on a reporting inconsistency turns a wrong panel into a lost ingest.

So the failure mode is to degrade the DISPLAY and not the write: the client refuses to draw, and the job still settles with its data intact. A record that does not reconcile is written anyway. MEASURED GAP: no client-side code reads `byDimension` or `unstampedCount` in this tree at `9f2a3bfc`, so "the client refuses to draw" is the contracted failure mode and not yet a measured behaviour. It is named here as open, never claimed as built.

Both mandatory tests exist, and each branch of the per-threat comparison is now pinned by its own case:

1. On a normal run, and on a record carrying an unstamped finding: the reconciliation holds.
2. Strict path (`unstampedCount` absent): a bucket keeps a wrong LEVEL while the total leg still reconciles, and the per-threat sum is EXACT — so the guard goes RED.
3. Relaxed path (`unstampedCount > 0`): a per-threat SHORTFALL is tolerated, and an over-count — a bucket claiming a level the aggregate never observed — is still RED. The relaxation is a tolerance, not a blindfold.

Deliberately broken groupings that must go RED, or the invariant is a sentence and not a guard: a dropped finding, a doubled one, a finding assigned to a dimension that did not run, a bucket claiming the wrong level with nothing unstamped, and an over-count while something IS unstamped.

**S4 — Aggregates unchanged.** `verdict`, `findingCount`, `findingsByThreat`, `blocked` keep today's meaning and today's values. No client-visible change to them.

**S5 — The stale premise dies everywhere it was written.** Earlier notes said *`wiki` has no ingest-time linter*. Measured: **wiki contributes dimension-stamped findings to the ingest via the threat classifier; it has no linter of its own and cannot block.** Correct every place carrying the old phrasing to the measured version, and nothing else:
- `odd/tasks/openapi-ingest.md:222, :224, :229-230`
- `packages/wiki/src/dimensions/types.ts:120-121`
- `docs/ingest-lint-contract.md:1072, :1079`
Unrelated prose is untouched.

**S6 — Fence, hard.** No change to `BLOCKING_DIMENSIONS` (`dimensions/blocking-eligibility.ts:40`, `["kg"]`, not exported). No per-dimension verdict. No migration, no table, no schema. No process change (no reordering, no new transaction, no extra query). No change to `packages/foundation/src/lint-verdict.ts`. If any of these proves necessary, STOP and report the size instead of doing it.

**S7 — Delivery.** Two commits: (1) field + aggregation, (2) tests. Each green on its own. Node 24 first on `PATH` (`$HOME/.nvm/versions/node/v24.21.0/bin`). Hooks on, no `--no-verify`, no push, no merge to `main`. An independent verification runs before committing. Gates per commit: `pnpm exec tsc --noEmit`, `pnpm run typecheck:tests`, `pnpm run typecheck:kg`, `pnpm run lint`, plus the focused suites. `fallow:ci` and `fallow:kg` are reported with exit code and verdict line, without editing any baseline.

## Tasks

- T1 — `DimensionLintState` + the two optional `JobLintState` fields + the by-dimension aggregation, tolerating unstamped findings. S1, S2, S4. Commit 1. **DONE** (working tree).
- T2 — the two invariant tests, including the deliberately-broken RED. S3. Commit 2.
- T3 — the stale-premise corrections. S5. Commit 2. **IN PROGRESS** (S5 sites plus this document's amendment, working tree).
- T4 — independent verification before committing, focused on the invariant and on whether `unstampedCount` can be lost silently. S3, S7. **DONE** — round 1 rejected on B1 and B2 (L5); both fixed in this unit and every gate is green, including `fallow:ci`.
- T5 — the delivery report.

## Review map

Three commits, reviewed in this order. Review load is stated as changed lines (insertions + deletions).

1. `aa6fc0b4` — `feat(ingest): carry lint findings per dimension on the job record`. **549+/202− = 751 changed lines.**
   - `packages/wiki/src/services/ingest/jobs/types.ts` — `DimensionLintState` and the two optional `JobLintState` members (S1).
   - `packages/wiki/src/services/ingest/jobs/run.ts` — `findingsByDimensionOf`, `dimensionLintStateOf`, `byDimensionOf`, and the two added members in `lintStateFor` (S2, S4).
   - `test/fixtures/ingest-job-run.ts` (new) — the ONE harness both suites run a real job with.
   - `test/services/ingest-job-dimensions.test.ts` — the four whole-record pins extended with the exact `byDimension`.
   - Look FIRST at `dimensionLintStateOf`/`byDimensionOf` in `run.ts`: the precedence "a stamped finding outranks the skip status" (L5, B1) is the rule the whole change rests on.
2. `9f2a3bfc` — `test(ingest): guard the per-dimension lint invariant and the record's states`. **593+/33− = 626 changed lines.**
   - `test/services/ingest-job-lint-by-dimension.test.ts` (new) — the reconciliation guard and the record states it separates.
   - `odd/tasks/lint-by-dimension-payload.md` (new) — this document.
   - `docs/ingest-lint-contract.md`, `odd/tasks/openapi-ingest.md`, `packages/wiki/src/dimensions/types.ts` — the stale-premise correction (S5).
   - Look FIRST at `assertReconciles` in the test file: it IS the invariant, and the rest of the commit documents it.
3. The third commit — `test(ingest): pin both branches of the per-threat reconciliation`. **132+/8− = 140 changed lines.** Its own SHA cannot be written inside itself; `git log -1 --format=%h` on the branch head names it.
   - `test/services/ingest-job-lint-by-dimension.test.ts` — two cases, one per branch of the per-threat comparison, the two recorded decision lines beside that branch, and the guard's own doc comment corrected to say the invariant is never in the producer.
   - `odd/tasks/lint-by-dimension-payload.md` — S3 corrected as a requirement change (L7), the two decision lines, this map.
   - Look FIRST at the two new cases, one per branch: `the per-threat sum is EXACT when nothing is unstamped (S3.2)` > "goes RED on a bucket claiming the wrong level, while the total still reconciles", and `the per-threat sum relaxes only while something is unstamped (S3.2)` > "tolerates a shortfall and still goes RED on an over-count".

**Why the two original commits were NOT re-cut.** The ~400-line slice was breached by `aa6fc0b4` (751 changed lines), and closing that gap means rewriting it — a rebase, which is forbidden here (no rebase, no amend, no reset). The split the plan wanted already EXISTS along the commit boundary: the two commits share no file at all, behaviour plus the shared harness and the extended pins in the first, the new invariant suite and the docs in the second. Re-cutting would buy a smaller number in exchange for intermediate commits that are green only by luck, which is the worse trade.

## Log

L1 — original assignment, verbatim:

> Project assignment for branch feat/lint-by-dimension-payload:
>
> IMPLEMENT CAMINO 1 — per-dimension lint contribution on the wire. `main` @ `1d0aea83`. Branch `feat/lint-by-dimension-payload`.
> **All line numbers below were measured at `1d0aea83` and are fresh. Re-verify each before you rely on it; if one has moved, use the moved one and say so in the report.**
>
> ## The measurement this rests on (do not re-litigate it, but do not contradict it either)
> - `IngestOutcome.lint.findings` ALREADY carries findings from BOTH dimensions, each stamped with its dimension. One constructor: `coordinator.ts:904-908` `observationOf()`. The fold is `coordinator.ts:884`: `[...fold.classifierFindings, ...runs.flatMap((run) => run.reported)]`.
> - Stamp sites: `coordinator.ts:159` (each dimension's commit findings → its own `name`) and `coordinator.ts:976-977` (classifier findings → `"wiki"`, via `CLASSIFIER_DIMENSION` at `blocking-eligibility.ts:60`).
> - There is NO per-dimension `LintDecision`. The only computation is `foundation/src/lint-verdict.ts:200-204`; the only materialisations are run-level (`coordinator.ts:311`, assigned `:907`) and job-level (`services/ingest/jobs/types.ts:279`, assigned `run.ts:453`).
> **So this task is serialisation and aggregation only. If you find you need to change the process to make it work, STOP and report the size.**
>
> ## 1. The frozen shape — implement exactly this, no additions
> (shape block: `DimensionLintState` with `findingCount`, `findingsByThreat`, `blocked` and its "false does NOT mean this dimension passed the gate" doc comment; on `JobLintState`, additive and optional `byDimension?: Readonly<Partial<Record<DimensionName, DimensionLintState>>>` and `unstampedCount?: number`)
> - **Optional.** Absent means *this build predates the field*, never *empty*. Same key-presence rule as `job.lint` itself — never a zero, never a `false` flag.
> - **`Partial`.** If `LLMWIKI_DIMENSIONS` does not include `kg`, the `kg` key is ABSENT and `skippedReason` says why (`not-in-route|disabled|declined|not-attempted` — verify the union's current location and members).
> - **NO `verdict` per dimension.** It does not exist in the process; adding it would assert a symmetry nobody measured.
> - Aggregate `verdict`, `findingCount`, `findingsByThreat`, `blocked` stay exactly as they are, same meaning. Old clients change nothing.
>
> ## 2. Aggregation
> Group `IngestOutcome.lint.findings` by `finding.dimension`, which is already stamped before the fold. Findings WITHOUT a stamped dimension go to `unstampedCount` — **never redistributed to a dimension (that would invent provenance), never dropped (that would lose them)**.
> `DimensionFinding` is `provenance.ts:45-47`; `LintResult` itself declares no `dimension` (`linter/types.ts:8-35`), so the aggregator must tolerate its absence rather than assume it.
> **First find and report the exact current line where the job-level `findingCount` and `findingsByThreat` are reduced today** — that is the line this change touches, and the report must name it before and after.
>
> ## 3. The reconciliation invariant, in the PRODUCER
> Whenever `byDimension` is present:
> `Σ byDimension[*].findingCount + (unstampedCount ?? 0) === findingCount`, and the same sum per threat bucket.
> **Two tests, both mandatory:**
> 1. One that asserts the invariant on a normal run.
> 2. One that **deliberately breaks the grouping** (drop a finding, double-count one, or assign a finding to the wrong dimension) and verifies the invariant goes RED. **Without this second test the invariant is a sentence, not a guard.**
>
> ## 4. The stale premise must die everywhere it was written
> Earlier notes said *`wiki` has no ingest-time linter*. The measurement says: **wiki contributes dimension-stamped findings to the ingest via the threat classifier; it has no linter of its own and cannot block.** Find every place that carries the old phrasing (`odd/tasks/`, `docs/`, code comments) and correct it to the measured version. Do not touch unrelated prose.
>
> ## 5. Fence — hard
> No change to `BLOCKING_DIMENSIONS`. No per-dimension verdict. No migration, no table, no schema. No process change (no reordering, no new transaction, no extra query). No change to `foundation/src/lint-verdict.ts`. If any of these proves necessary, **STOP and report the size instead of doing it**.
>
> ## Delivery
> Two commits: (1) field + aggregation, (2) tests. Each green on its own. Node 24 on PATH (`$HOME/.nvm/versions/node/v24.21.0/bin` first). Hooks on, no `--no-verify`, **no merge to `main`, no push**. **Run an independent verification before committing** — focus on the invariant and on whether `unstampedCount` can be lost silently.
> Gates per commit: `pnpm exec tsc --noEmit`, `pnpm run typecheck:tests`, `pnpm run typecheck:kg`, `pnpm run lint`, plus the focused suites. Report `fallow:ci` and `fallow:kg` exit code and verdict line for the branch too, without editing any baseline.
>
> ## Report
> 1. The exact line where job-level `findingCount`/`findingsByThreat` are reduced **before** and **after**, with the diff of that hunk.
> 2. The two commits with SHAs and stats, and the gates observed for each.
> 3. Both invariant tests, with the RED of the deliberately-broken one quoted.
> 4. **The `LLMWIKI_DIMENSIONS`-without-`kg` case**: run or test it, and show that the `kg` key is ABSENT and `skippedReason` carries the reason. Do not assert it — show it.
> 5. Every place the stale `wiki has no ingest linter` phrasing was corrected.
> 6. Where `unstampedCount` is computed, and what happens when every finding has a dimension (absent vs `0` — state which you chose and why).
> Last line: `Risk: item N (reason)` or `Risk: none`, then confirm no `BLOCKING_DIMENSIONS`, verdict, migration, or process change is in the diff.

L2 — Reconnaissance at HEAD `1d0aea83` (read-only, verified): the assignment's `packages/wiki/src/services/ingest/coordinator.ts` and `.../blocking-eligibility.ts` do NOT exist; the real files are `packages/wiki/src/dimensions/coordinator.ts` and `packages/wiki/src/dimensions/blocking-eligibility.ts`. The run-level fold is at `coordinator.ts:883`, not `:884`. `observationOf()` (:904-908) builds no `lint` field; it returns `IngestLintObservation`, whose `decision` is at `:311` and is assigned at `:907`. The job-level aggregation is NOT in `types.ts`: it is `findingsByThreatOf()` at `run.ts:430-437` plus `findingCount = findings.length` at `run.ts:455`, inside `lintStateFor()` (:447-458). `byDimension`, `DimensionLintState` and `unstampedCount` have zero existing occurrences in the repo.

L3 — Manager decision, relayed to this document by the Lead (the sentence in italics is the Manager's verbatim wording; the rest is the Lead's transcription of the decision, not a quotation):

> *B is the only reading that survives my own Optional rule*

The four states that decision fixes, in the Manager's terms:
1. `byDimension` **absent** — this build predates the field. An absence is never evidence about a dimension.
2. `byDimension: {}` — the record measured NO dimension at all. A present, empty record, not a missing one.
3. A present entry **with** `skippedReason` — that dimension DID NOT RUN, and the reason is the claim.
4. A present entry **without** `skippedReason` — that dimension RAN, so `findingCount: 0` is a measurement ("ran and found nothing"), never an omission.

Also accepted:
- **The skip reason is threaded through ONE parameter on `lintStateFor`** — the dimension report the record settled with — rather than derived from the counts. A count cannot distinguish `declined` (ran, wrote nothing) from `disabled` (never ran), and the reason is the only member that carries that distinction.
- **`unstampedCount` is omitted when zero**, never written as `0`, with the non-vacuity caveat: the omission is sound only because the reconciliation sum is what proves nothing was lost, so the invariant must be asserted on a record that actually carries findings.
- **`not-in-route` must be reported as UNREACHABLE at this layer, not manufactured.** The async ingest's `route` is the constant `INGEST_DIMENSIONS`; the value stays in the union for `compileReportOf` (`packages/api/src/host/compile-report.ts:80`), which composes a narrower route.

L4 — The measurements the Manager accepted (all re-verified at HEAD, so L1/L2 corrections are settled, not open):

The four brief corrections:
1. The real paths are under `packages/wiki/src/dimensions/` — `coordinator.ts` and `blocking-eligibility.ts`; there is no `services/ingest/coordinator.ts`.
2. The run-level fold is at `coordinator.ts:883` (`[...fold.classifierFindings, ...runs.flatMap((run) => run.reported)]`), not `:884`.
3. `observationOf()` (`coordinator.ts:904-908`) builds NO `lint` field: it returns `IngestLintObservation`, whose `decision` is at `:311` and is assigned at `:907`.
4. The job-level reducer is at `run.ts:430-437` before this change (`findingsByThreatOf()`; the loop at `:432-435`) with `findingCount = findings.length` at `:455`, inside `lintStateFor()` (`:447-458`) — NOT in `types.ts`.

The two reachability findings:
- **`byDimension: {}` IS reachable.** The file-authority ingest reports no dimension report at all (`service.ts:485-496`), so an empty record is a real state and is therefore documented (L3 state 2), not treated as a defect.
- **Unstamped findings are UNREACHABLE through the job surface today.** Both arms arrive stamped — the settle arm is the coordinator's own stamped report, and the refusal arm's findings are `verdict.causes`, already filtered by stamped dimension in `eligibleOf` (`dimensions/blocking-eligibility.ts:73-88`). The unstamped branch is therefore DEFENSIVE, kept because what it prevents (silently losing a finding a suppression hook rebuilt from nothing) is invisible when it happens.

L5 — Independent verification REJECTED the first delivery; two blocking items, both fixed in the same unit (no commit yet).

B1, BLOCKING — a stamped finding could be DROPPED. `dimensionLintStateOf` answered `{findingCount: 0, findingsByThreat: {}}` + `skippedReason` whenever the dimension's report said `skipped`, discarding the `findings` argument it was handed; `byDimensionOf` only added a bucket for a dimension the report did NOT name. A finding whose stamping dimension is reported skipped was therefore neither counted nor emitted, and `unstampedCount` stayed absent — so it vanished from every sum.
Reproducer (the verifier's, through the published exports `RunJobInput.classifyThreats` / `IngestRunOptions.classifyThreats`): `LLMWIKI_DIMENSIONS=kg` plus a supplied classifier reporting one `MEDIUM`.
Arithmetic: `findingCount: 1`, `byDimension = { kg: {0, {}, false}, wiki: {findingCount: 0, findingsByThreat: {}, blocked: false, skippedReason: "disabled"} }`, `Σ = 0 ≠ 1`.
Resolution (forced by rules already fixed, no third option invented): **the findings outrank the skip status.** A dimension-stamped finding is evidence the dimension contributed, so a bucket carrying findings is emitted FROM them with no `skippedReason`; `skippedReason` is attached ONLY to a bucket with zero findings whose outcome says `skipped`; a bucket with zero findings and no skip status keeps zero counts and no reason. `unstampedCount` stays reserved for findings with no dimension at all — absorbing a stamped finding there would destroy the provenance the field exists to carry. `blocked` is untouched (`refused && eligibleOf(bucket).length > 0`, no dimension name hardcoded).
RED then GREEN: `test/services/ingest-job-lint-by-dimension.test.ts` → "a stamped finding proves its dimension contributed (S2)" failed with `AssertionError: expected +0 to be 1` at the guard's TOTAL comparison (Σ = 0 vs findingCount = 1), and passes after the fix (8/8 in that file).
The `declined` mirror variant is NOT reachable at this layer and was not faked: `declined` needs a run record the settled row path never omits (`recordCommit` runs for every prepared dimension, `coordinator.ts:494-498`; `enabled` comes from the resolved set, `service.ts:742`), and the file authority supplies no dimension report at all. The precedence covers it by construction, since `declined` arrives as `status: "skipped"`.

B2, BLOCKING — `pnpm run fallow:ci` exited 1: `Fallow CI: 0 dead-code, 0 complexity, 6 duplication introduced since 1d0aea83 … (verdict warn)`, first group `test/services/ingest-job-dimensions.test.ts:61-120 ↔ test/services/ingest-job-lint-by-dimension.test.ts:45-95`. "A run that fails must not be committed."
Fix: the shared harness moved ONCE into `test/fixtures/ingest-job-run.ts` — module doubles registered on import, `STACK_ID`/`ARTIFACT_PATH`, the dimension double (now an options object with `artifactPath`, needed because the row authority fails a run in which no dimension reported a write path), `portOf`, `fixtureFinding`, the scratch project root + `releaseScratchRoots`, `runJob` and `jobOf`. Both suites import it FIRST, so its doubles register before either suite's own imports are evaluated; the pipeline entry points are imported lazily inside `runJob` so the fixture itself drags nothing into the mock graph. No assertion was weakened: case counts stayed 10 and 8, and the four whole-record pins are still `toEqual`.

Also recorded: the verifier's NON-BLOCKING note is accepted as a documented limitation, not fixed. With `unstampedCount > 0` a per-threat reconciliation could only be `≤` per bucket unless a per-threat unstamped count were added (a new field, out of scope). The guard keeps that `≤` for the per-threat leg, and asserts the TOTAL exactly in every mode; `docs/ingest-lint-contract.md` was corrected to say the per-threat sum holds "for the STAMPED findings".

L6 — Delivery, two commits on `feat/lint-by-dimension-payload` (hooked, no `--no-verify`, no push, no merge to `main`).

- `aa6fc0b4` — `feat(ingest): carry lint findings per dimension on the job record` (commit 1): the field, the aggregation, the shared harness `test/fixtures/ingest-job-run.ts` and the rewritten/pinned dimensions suite. 4 files, +549/−202. Verified green ON ITS OWN with `test/services/ingest-job-lint-by-dimension.test.ts` moved out of the tree (dims suite 10/10, tsc, typecheck:tests, typecheck:kg, lint all 0).
- Commit 2 (tests + docs): the invariant guard suite, the two stale-premise files (`docs/ingest-lint-contract.md`, `odd/tasks/openapi-ingest.md`), `packages/wiki/src/dimensions/types.ts`, and this document.

**Slice boundary, recorded as the commit harness asked:** commit 1 is 751 authored changed lines, past the ~400-line slice. The feature's delivery strategy is the Lead's two-commit split (behaviour+harness, then tests+docs), which is why the boundary sits there instead of at ~400; both commits are green on their own and commit 2 carries no behaviour change.

L7 — OWNER DECISION, requirement change: **S3 is corrected.** The claim that the reconciliation invariant belongs "in the producer" is false. The invariant lives in the tests and in the client and NEVER in the producer, because a producer that throws on a reporting inconsistency converts a wrong panel into a lost ingest: the correct failure mode degrades the DISPLAY and not the write, so the client refuses to draw and the job succeeds with its data intact. An ingest that fails because its own summary does not reconcile destroys real work to protect a number. Only S3's text was rewritten; S1, S2 and S4–S7 are untouched. Both recorded decision lines now live beside the per-threat branch in `test/services/ingest-job-lint-by-dimension.test.ts` and in S3 above. OPEN GAP, measured at `9f2a3bfc`: no client-side code reads `byDimension`/`unstampedCount`, so the client's refusal is contracted but not built.
