# job-lint-and-artifact-preview

Put the lint phase into the ingest job and let a refused ingest's prepared artifact be read before the decision, both as additive contract surface, with the OpenAPI document and its pin moving in the same commit. Branch `feat/job-lint-and-artifact-preview`, base commit `59bc4cc8`. One Manager assignment; the job half is one unit (T1+T4), the preview half is one unit (T2), and each unit carries its own OpenAPI and pin changes (T3 is folded into both).

## Specs

### S1 — The job carries the lint phase

Requirement, verbatim: *"Add lint state to the job model: whether lint has run, the verdict (proceed / review / dismiss), the finding count by threat, and **whether it blocked**."* And: *"Quote the existing state types rather than inventing parallel ones — `IngestStatus` (`types.ts:75-80`) and `CompileStatus` (`:100-106`) are the vocabulary a client already renders. **Do not rename or reorder them; a client written against the current OpenAPI must not break.**"*

Measured reality at `59bc4cc8`:

- `grep -c "Lint" packages/wiki/src/services/ingest/jobs/types.ts` → **0**, exit 1. The gap is real.
- The job model is `export interface IngestJob` (`types.ts:165`), with `ingest: IngestDimensionState` and `compile: CompileDimensionState`. `IngestStatus` (`:75-80`) is `"queued" | "running" | "succeeded" | "unchanged" | "failed"`; `CompileStatus` (`:98-106`) is `"skipped" | "busy" | "queued" | "running" | "succeeded" | "failed"`.
- The ONLY lint chokepoint on the ingest path is `coordinator.ts:774-791`: `findings = options.classifyThreats?.(input) ?? []`. `IngestDimensionsOptions.classifyThreats` (`coordinator.ts:135-159`) records in its own doc comment: *"NO PRODUCTION CALLER SUPPLIES THIS IN THIS UNIT"*. No production rule declares `HIGH` (the default table maps `error` → `MEDIUM`, `foundation/src/lint-threat.ts:76-83`), and its only supplier is the fixture in `test/lint-threat-blocking.test.ts`.
- `jobs/run.ts` and `jobs/compile-observer.ts` grep clean for `lint|verdict|finding|threat` (NOT PRESENT). `compile-observer.ts:31-49` (`reportCompileStage`) only forwards stages.
- A refusing run throws `IngestBlockedByThreat`, whose verdict is a PUBLIC member: `constructor(readonly verdict: LintVerdict<LintResult>, dimensionRuns, readonly pending?: ReviewHoldPending)`. `jobs/run.ts:438-447` is the catch site that already patches the job to `failed`.

Design: an additive, OPTIONAL `lint` field on `IngestJob`, carrying `verdict`, `findingsByThreat`, `findingCount`, `blocked`. It is populated ONLY from a verdict that refused the run, read off the caught `IngestBlockedByThreat` at `run.ts:438`. The verdict vocabulary is `LintVerdict["decision"]` (`foundation/src/lint-verdict.ts:106-125`) and the threat vocabulary is `Threat` (`foundation/src/lint-threat.ts:38-41`) — existing types, not parallel ones.

**Declared limitation, and it is not a silent one.** `proceed` is NOT carried, because with no production supplier for `classifyThreats` a `proceed` verdict is indistinguishable from "no lint ran"; carrying it would assert something false. That makes the field present only where a hold exists — the same reachability as the 409, which the document already pins as unreachable in production (`caveats.test.ts`, "says the 409 is unreachable in production on POST /api/ingest"). A job field carrying `ran`/`proceed` for every run needs `coordinator.ts:774-791` (where a classifier's presence is knowable), which this assignment's surface boundary forbids — see the follow-up in S7.

`IngestStatus` and `CompileStatus` are NOT renamed, reordered or extended; their documented enums stay byte-identical, because `state-pins.test.ts` compares the documented enum against the source union member for member.

### S2 — A refused ingest must let the client fetch the prepared artifact before deciding

Requirement, verbatim: *"Key it by the pending token from the `409`. **The preview must be read-only: no graph writes, no acceptance recorded, no artifact path exposed that a caller could use to write.** Prove read-only by the same means the enforcement unit used — the transactional boundary, not an absent exception."*

Measured reality:

- The token names a durable record: `PendingResolution` (`services/resolution/types.ts:57-104`) carries `token`, `stackId`, `createdAt`, `expiresAt`, `status`, `resolutionKeys`, `evidenceFingerprints`, `findingIds`, `remediation`, and `readonly artifact: StoredWikiWrite` (`:104`).
- A read-only loader already exists: `readPendingResolution(root, token)` (`pending-store.ts:534`). It returns the whole record, artifact included.
- The listing deliberately strips the artifact: `viewOf` (`resolution-actions.ts:460-470`) and `PendingResolutionView` (`:192`) omit it, documented as *"WITHOUT the held artifact ... The artifact is reached only by the justify that commits it."*
- The 409 body carries `token`, `resolutionKeys` and `remediation` only — `ReviewHoldPending = Pick<ReviewHold, "resolutionKeys" | "remediation"> & Pick<ReviewHoldResult, "token">` (`review-hold.ts:96-97`).
- `api-resolutions.ts` is POST-only, matches `{token}/{justify|reject}` by suffix (`DECISIONS`, `:73`), and answers refusals through one envelope (`:112-118`).

Design: `POST /api/ingest/resolutions/{token}/preview` in `packages/api/src/host/api-resolutions.ts`, reading through `readPendingResolution` and nothing else. POST because this module routes POST only; the read-only property is asserted by effect, not by the verb.

Read-only is proved by boundary, not by absence of an exception: after a preview, the record's `status` is still `pending`, the record file's bytes are unchanged, and the preview body carries no filesystem path. The test pairs that with a NEGATIVE CONTROL — a `justify` on the same token DOES move the status and DOES record acceptance — so a preview that had secretly written would be detectable, and the assertion is not vacuous.

### S3 — The preview must show what is being justified

Requirement, verbatim: *"Per pending finding: the finding, the affected entity or relationship, the claim or text that triggered it, and `whatMustChange` (already exists at `linter/remediation.ts:65-73`). **A preview that shows a finding id and nothing else does not let a human decide.**"*

Measured reality:

- `FindingRemediation` (`linter/remediation.ts:65`) is exactly `{ findingId, whatIsWrong, whatMustChange }`.
- `remediationFor` (`remediation.ts:352-359`) builds `whatIsWrong` as `guidance.whatIsWrong` followed by `" Reported at " + whereOf(finding) + ": " + finding.message` — so the location AND the triggering claim text are already inside `whatIsWrong`.
- The record also carries `resolutionKeys` and `evidenceFingerprints`, which name the contradiction a decision resolves.

Design: the preview returns, per pending finding, `findingId`, `whatIsWrong` (carrying location and the triggering text) and `whatMustChange`, alongside `resolutionKeys` and `evidenceFingerprints`. That is the finding, the claim that triggered it and the fix.

**Declared structural gap.** The affected entity as a STRUCTURED field (`LintResult.entityType`, `linter/types.ts:48-77`) is not transported: the hold carries the findings (`ReviewHold.findings: readonly IdentifiedLintResult[]`, `review-hold.ts:44`) but the durable record persists only `findingIds` + formatted `remediation` (`resolution/types.ts:57-104`), and the store that writes it (`services/resolution/**`) is outside this assignment's surfaces. The entity is therefore present only as text inside `whatIsWrong`. Persisting `findings` onto `PendingResolution` is the follow-up that closes it; it is NOT modelled here as a field that would be empty.

### S4 — `MEDIUM` never blocks, and only the KG can emit `HIGH`

Requirement, verbatim: *"Both are product decisions. **Pin, by observable effect, that a job whose only findings are `MEDIUM` succeeds and writes its rows.** And **do not model a wiki `HIGH`.**"*

Measured reality: `threatForSeverity` (`foundation/src/lint-threat.ts:76-83`) maps `info` → `LOW` and both `warning` and `error` → `MEDIUM`; `HIGH` is reachable only through `ThreatBearing.threat` declared explicitly by a rule (`:46-50`). `lintVerdict` (`lint-verdict.ts:135-142`) blocks only on `threatOf(finding) === "HIGH"`.

Design: one pin asserting that a run whose only findings are `MEDIUM` — supplied through the same `classifyThreats` seam the existing fixture uses — settles `succeeded` and writes its rows. No wiki predicate, table or constant is introduced that could produce a wiki `HIGH`.

### S5 — Do not invent what cannot be transported

Requirement, verbatim: *"If the prepared artifact in a given dimension genuinely cannot be surfaced without a write, **say so with the `path:line` that prevents it and declare the gap**, rather than modelling a field that will be empty in production. **The OpenAPI pin added today fails when a documented field has no `x-source`; keep that property.**"*

What CAN be surfaced: `StoredWikiWrite` is `{ input: DimensionInput; slug: string; writeStatus: WriteStatus }` (`dimensions/wiki/store-dimension.ts`) — pure data, no filesystem path and no opaque handle, so previewing `slug` and `writeStatus` cannot hand a caller a writable handle.

What CANNOT be surfaced, with the line that prevents it: **the compiled pages.** `resolution/types.ts:25-28` states it: *"The record holds NO compiled pages and NO source document ... the compiled pages do not exist yet — they are produced BY the commit."* The preview therefore shows the prepared write, never compiled pages, and every documented node keeps its `x-source` + `x-source-anchor` so `assertXSourceHolds` (`parity/openapi-ingest/x-source.ts`) keeps failing on an unsourced field.

### S6 — Both gaps are `item 3`

Requirement, verbatim: *"The job payload is a consumed contract — an ingest job is polled by clients. **Additive fields are fine; changing or removing an existing one is not.** Say which items you considered and why they do or do not hold."*

| Item | Holds? | Why |
|---|---|---|
| 1 — data or irreversible effects | No | No migration: the job rides in the `payload` jsonb column (`job-store.ts:91-131`), so a new optional field is additive for old rows (absent → undefined). The pending record gains no field, so no stored format changes. |
| 2 — security | No | No auth, guard or credential changes; the preview cannot write and exposes no path. |
| 3 — changing a consumed contract | **YES** | The job payload is polled by clients, and the OpenAPI pin compares the documented enum member for member. Additive only; `IngestStatus`/`CompileStatus` unchanged; the preview is a NEW path, so no existing operation changes. |
| 4 — concurrency | No | No lock, ordering or transaction change; the preview performs no write at all. |
| 5 — delivery or environment | No | No dependency, CI or installer change. The gate is run, not modified. |
| 6 — no test catches a regression | No | Every spec above gets a pin whose RED is observed first. |

### S7 — Environment and gate

Requirement, verbatim: *"Node 24 only, `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`. **No `--no-verify`, no `HUSKY=0` — if either is used, report it as a violation, do not conceal it.** **One gate run at a time.** Gate of record: `turbo run test --filter=//`, numeric `$?` from an unpiped invocation, `TESTCONTAINERS_REUSE_ENABLE` unset, **nothing committed after the gate**. Base `59bc4cc8` = **1093 passed + 5 skipped files / 8006 passed + 12 skipped tests**, measured by that branch's own gate. Account for every delta per test file with its count, say which half is git-verified, **and name the base you measured from.**"*

Measured: HEAD **is** `59bc4cc8`; tree clean; `origin/main` = `6b1144cc` is an ancestor. `node --version` → `v24.21.0`, `corepack pnpm --version` → `11.5.0`, matching `packageManager` and `engines.node: ^24`. **`node_modules` does not exist in this worktree** (no `.pnpm`, no `.package-lock.json`), so `test/global-setup.ts` would refuse before the suite runs; `corepack pnpm install --frozen-lockfile` is the fix and is T0.

**Required follow-up outside this assignment's surfaces (declared, not attempted):** a job field that reports `ran` and a `proceed` verdict for EVERY ingest needs the chokepoint at `packages/wiki/src/dimensions/coordinator.ts:774-791`, and the hooks are supplied from `packages/wiki/src/services/ingest/service.ts:553`; both are excluded by the surface boundary, so this is a required follow-up rather than a change made here.

### S8 — Update the OpenAPI in the same unit

Requirement, verbatim: *"`docs/openapi/ingest.openapi.json` and its pin live in `packages/api/src/parity/openapi-ingest/`. **A new field that the spec does not carry is the drift the pin exists to catch — so the spec and the code move together, in one commit, and the pin must go red before it goes green.** Report the RED verbatim."*

Measured reality: the absence is ACTIVELY pinned. `parity/openapi-ingest/selectors.ts` exports `assertNoForbiddenJobProperties`; `caveats.test.ts` asserts "declares no lint property on any job schema" (via `assertNoForbiddenJobProperties(/lint/i)`) and that the `IngestJob` description contains the no-lint phrase; `flow-labels.test.ts` asserts "models no field for pages, a preview, a diff or an artifact on any job schema"; `route-coverage.test.ts` compares documented paths to the live dispatcher in BOTH directions.

Design: the job-lint unit (T1) and the preview unit (T2) each carry their own document change and pin inversion, so every commit is self-consistent. The `/lint/i` prohibition is inverted into a pin that asserts the new field IS present and IS sourced; the `pages|preview|diff|artifact` prohibition on JOB schemas stays, because the preview is a route and not a job field. `IngestStatus`/`CompileStatus` enum order is untouched.

## Tasks

- T0 — doc + environment (`odd/tasks/job-lint-and-artifact-preview.md`, `corepack pnpm install --frozen-lockfile`) — route: worker — commit: cc40d5de — done
- T1 — S1, S4 (job lint state, additive; MEDIUM-only pin; no wiki HIGH) — route: worker — commit: f556124d — done
- T1b — S1, S5 correction (threat counts carry only the levels the verdict has; no level promised at zero) — route: worker — commit: ffc97e9c — done
- T2 — S2, S3, S5 (read-only preview keyed by token; per-finding content; declared artifact gap) — route: worker — commit: 0f79bc5b — done
- T3 — S8 (OpenAPI + pin, RED verbatim → GREEN) folded into T1 and T2, one document change per unit — route: worker — commit: job half in f556124d + ffc97e9c; preview half in 0f79bc5b — done
- T4 — S7 (gate of record, one run, unpiped `$?`, per-file delta accounting) — route: verify — commit: no commit after the gate — pending

## Log

L1: Project assignment for branch feat/job-lint-and-artifact-preview:

LARGE tracked feature. Create `odd/tasks/job-lint-and-artifact-preview.md` (header, numbered `## Specs`, `## Tasks`, `## Log` whose `L1` is the human's requirement verbatim). Do not push, do not merge.

## The two gaps this closes, both measured today
`docs/openapi/ingest.openapi.json` (merged at `59bc4cc8`) records both as explicit gaps, each with a pin that fails if anyone invents the field:

1. **The lint state is not in the job.** `grep -c "Lint" packages/wiki/src/services/ingest/jobs/types.ts` → **0**. A client polling a job cannot tell whether linting ran, what it found, or whether it blocked. The only way to see findings is a separate `POST /api/lint` call.
2. **The compiled artifact is not transported before the decision.** `IngestJob` carries counters, not pages or findings; the `409` carries only `pending`; the artifact is persisted (`resolution/types.ts:103-104`) and its path reaches the client **after** commit. **So a human is asked to justify something they cannot see.**

## The human's UI flow, verbatim, because it defines what these fields are for
*"el usuario ingesta, al finalizar la compilación se corre el linter, si hay errores HIGH se bloquea y hace preguntas, si el user responde una justificación concluye todo y se guarda la justificación, si decide que debe corregir se hará el rollback de todo y se volverá a un estado inicial."*

Every step of that stepper needs to be renderable from the job plus one preview call. **If a step cannot be rendered from what you build, say which and why.**

S1 — The job carries the lint phase. Add lint state to the job model: whether lint has run, the verdict (proceed / review / dismiss), the finding count by threat, and **whether it blocked**. **Quote the existing state types rather than inventing parallel ones** — `IngestStatus` (`types.ts:75-80`) and `CompileStatus` (`:100-106`) are the vocabulary a client already renders. **Do not rename or reorder them; a client written against the current OpenAPI must not break.**

S2 — A refused ingest must let the client fetch the compiled artifact before deciding. Key it by the pending token from the `409`. **The preview must be read-only: no graph writes, no acceptance recorded, no artifact path exposed that a caller could use to write.** Prove read-only by the same means the enforcement unit used — the transactional boundary, not an absent exception. **`"database fingerprint"` is not a term in this repo and the helper is `stackFingerprint`; use what exists.**

S3 — The preview must show what is being justified. Per pending finding: the finding, the affected entity or relationship, the claim or text that triggered it, and `whatMustChange` (already exists at `linter/remediation.ts:65-73`). **A preview that shows a finding id and nothing else does not let a human decide.**

S4 — `MEDIUM` never blocks and only the KG can emit `HIGH`. Both are product decisions. **Pin, by observable effect, that a job whose only findings are `MEDIUM` succeeds and writes its rows.** And **do not model a wiki `HIGH`.**

S5 — Do not invent what cannot be transported. If the prepared artifact in a given dimension genuinely cannot be surfaced without a write, **say so with the `path:line` that prevents it and declare the gap**, rather than modelling a field that will be empty in production. **The OpenAPI pin added today fails when a documented field has no `x-source`; keep that property.**

S6 — Both gaps are `item 3`. The job payload is a consumed contract — an ingest job is polled by clients. **Additive fields are fine; changing or removing an existing one is not.** Say which items you considered and why they do or do not hold.

S7 — Environment and gate. Node 24 only, `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`. **No `--no-verify`, no `HUSKY=0` — if either is used, report it as a violation, do not conceal it.** **One gate run at a time.** Gate of record: `turbo run test --filter=//`, numeric `$?` from an unpiped invocation, `TESTCONTAINERS_REUSE_ENABLE` unset, **nothing committed after the gate**. Base `59bc4cc8` = **1093 passed + 5 skipped files / 8006 passed + 12 skipped tests**, measured by that branch's own gate. Account for every delta per test file with its count, say which half is git-verified, **and name the base you measured from.**

S8 — Update the OpenAPI in the same unit. `docs/openapi/ingest.openapi.json` and its pin live in `packages/api/src/parity/openapi-ingest/`. **A new field that the spec does not carry is the drift the pin exists to catch — so the spec and the code move together, in one commit, and the pin must go red before it goes green.** Report the RED verbatim.

## Surface boundary
You own `packages/wiki/src/services/ingest/jobs/**`, `packages/api/src/**` for the preview route and job payload, `packages/wiki/src/dimensions/wiki/resolution/**` read-only, the OpenAPI document and its pin, and `test/**`.
**Do NOT touch `packages/wiki/src/dimensions/coordinator.ts` or the dimension ordering** — a parallel unit owns the cross-dimension lint order. **If your work needs an ordering change there, declare it as a required follow-up with its `path:line` and stop.**

L2: Reconnaissance evidence at base `59bc4cc8` (read before the first write):

- HEAD **is** `59bc4cc8`; tree clean; `origin/main` = `6b1144cc` is an ancestor; `odd/tasks/job-lint-and-artifact-preview.md` did not exist.
- `grep -c "Lint" packages/wiki/src/services/ingest/jobs/types.ts` → 0, exit 1. Gap 1 confirmed at this commit.
- `node_modules` absent (no `.pnpm`, no `.package-lock.json`); `node v24.21.0`, `corepack pnpm 11.5.0` match `packageManager` and `engines`. T0 installs.
- `git ls-files '*.test.ts' | wc -l` → **1099** test files at this base.
- Two paths in the assignment resolve differently in the tree: the linter is `packages/wiki/src/linter/` (not under `services/ingest/`), and the pending record is `packages/wiki/src/services/resolution/types.ts`. Line content matches the assignment; only the prefixes differ.
- The job rides in a JSONB `payload` column (`job-store.ts:91-131`), so an additive optional field needs no migration.
- The absence of a lint field is ACTIVELY pinned (`caveats.test.ts`, `flow-labels.test.ts`, `selectors.ts:assertNoForbiddenJobProperties`), so S8's RED is a pin inversion, not merely an addition.
- Decision recorded: S1 is delivered as an additive field populated ONLY from a refusing verdict (`IngestBlockedByThreat.verdict`, read at `run.ts:438`), because `proceed` is not observable from the job side without `coordinator.ts:774-791`; the follow-up is declared in S7 rather than modelled as a field that would be empty.

L3: T1 + the job half of T3, measured at commit `f556124d` (job half of S1, S4 and S8).

- **Which seam carries the verdict.** The refusal is read off the CAUGHT error in `run.ts`'s catch: `error instanceof IngestBlockedByThreat ? lintStateOf(error) : undefined`, and `lintStateOf` counts `verdict.causes` through `threatOf` (never `LintResult.threat`). The state rides on the SAME `patchIngest` transition that settles `status: failed`, so no reader can observe a failed job that has not yet said why lint was involved. `patchIngest`'s patch type widened to `IngestPatch` (`Partial<IngestDimensionState> & { lint?: JobLintState }`) and `withPatch` emits `lint` as a top-level field exactly as it already emits `dimensions`; the two delegating registries (`durable-registry.ts`, `host/server.ts`) forward the patch object verbatim, so the durable mirror persists the field with no change outside the jobs directory.
- **The seam the pin drives.** `RunJobInput.classifyThreats` (new, optional) is forwarded as `ingestSourceWithDimensions`'s `runOptions`. Without it a job can never produce a verdict, so a job-level lint pin would be impossible. It is the same `classifyThreats` seam the existing fixture in `test/lint-threat-blocking.test.ts` uses.
- **RED observed before the implementation** (a job-level suite, since consolidated into `test/services/ingest-job-dimensions.test.ts`):
  - `S1 — a job a verdict refused carries the lint phase > records the refusing verdict, its threat counts and that it blocked` → `AssertionError: expected 'succeeded' to be 'failed' // Object.is equality`. The classifier was silently dropped, so the refused run completed.
  - `S4 — a job whose only findings are MEDIUM succeeds > settles succeeded, writes its rows, and records no lint state` → `AssertionError: expected +0 to be 1 // Object.is equality` — the non-vacuity counter, proving the findings never reached the coordinator's verdict.
  - The two hunks are the same cases that now live in `ingest-job-dimensions.test.ts` beside the harness they use; the red above is the pre-implementation run of those cases.
- **S8 RED observed verbatim, with the property added and the old prohibition still standing** (`vitest run packages/api/src/parity/openapi-ingest`), 2 failed / 60 passed:
  - `caveats.test.ts > the caveats a client must not have to guess at > marks the missing lint state as a gap in the job response` → `AssertionError: the IngestJob schema must state "carries no lint": expected false to be true`.
  - `caveats.test.ts > the job schemas model no lint field the code does not have > declares no lint property on any job schema` → `Error: #/components/schemas/IngestJob/properties/lint models a lint field the job response does not carry`.
  - GREEN after the inversion: 9 files / 65 tests passed. The prohibition is now a positive pin (property present, `$ref` to `JobLintState`, `x-source` resolves, documented fields equal `propertyNamesFrom` of the cited interface, no `proceed` in the documented enum) and the `pages|preview|diff|artifact` prohibition stays. Each new pin was re-verified to BITE by pointing `OPENAPI_INGEST_DOC` at three mutated copies: property removed, `proceed` plus a fifth field added, and the old gap wording restored — each produced exactly the expected failure.
- **x-source renumbering.** Adding `JobLintState` and `lint` above `IngestJob` shifted every later declaration in `types.ts`, and one import line shifted `registry.ts:59`. All 41 document citations into those two files were remapped by matching each cited line's own text at rank order, so the citations still name the declaration they claim; the document diff is those 41 lines plus the new nodes and the rewritten description.
- **Declared gap, unchanged and now written down twice.** `lint` is carried ONLY on a refusal, because a `proceed` verdict is not observable from the job side without the classifier at `coordinator.ts:774-791` (excluded by this assignment's surface boundary). `JobLintState.verdict` is therefore typed `Exclude<LintDecision, "proceed">`, so the type cannot express the field a pass would need. And `findingsByThreat` counts the verdict's CAUSES, which for a `review` verdict are its `HIGH` findings alone; the non-blocking findings a run also produced remain reachable only through `POST /api/lint`. **Corrected in `ffc97e9c` (L4):** MEDIUM and LOW used to be emitted as `0`, which made them guaranteed-empty levels in a consumed contract and read as "no finding of that class"; they are now ABSENT instead, so the field carries only the levels the verdict has.
- **Gate discipline.** `--no-verify` and `HUSKY=0` were never used; the pre-commit hook ran `fallow:ci` (pass: 0 dead-code, 0 complexity, 0 duplication introduced) and `tsc --noEmit` (exit 0). Focused checks only, no full gate run (that is T4).

L4: T1b + the job half of T3 corrected, measured at commit `ffc97e9c` (S1 and S5 of the spec above).

- **The defect, confirmed by reading the producer, not by guessing.** `lintVerdict` (`packages/foundation/src/lint-verdict.ts:116-117`) is `findings.filter((finding) => threatOf(finding) === "HIGH")`, so `verdict.causes` holds HIGH findings and nothing else. `lintStateOf` (`packages/wiki/src/services/ingest/jobs/run.ts`) seeded `Record<Threat, number>` with `{ HIGH: 0, MEDIUM: 0, LOW: 0}` and counted into it, so the emitted map was **always** `{ HIGH: n, MEDIUM: 0, LOW: 0 }`. `MEDIUM` and `LOW` were structurally empty in a consumed contract, which S5 forbids, and `MEDIUM: 0` reads to a client as "no medium finding exists" — false whenever the classifier returned one, which the S1 pin's own fixture does.
- **The new shape.** `readonly findingsByThreat: Readonly<Partial<Record<Threat, number>>>;` — a level the verdict did not carry is ABSENT, never `0`. The runner fills only the levels it observes (`findingsByThreat[level] = (findingsByThreat[level] ?? 0) + 1`). Not narrowed to `HIGH`: the follow-up below fills the same field with every level it carries and changes no shape.
- **Documented in step, in the same commit (S8).** The `findingsByThreat` node declares **no** `required` level, no level is promised at zero (the two `Always 0` sentences are gone), and the omission semantics are in the node's own words ("an absent level means not reported, never \"no finding of that class\""). The `IngestJob` description and both JSDoc blocks state that a per-run total of every finding still requires `POST /api/lint`. Citations follow: 48 `x-source` values into `types.ts` were renumbered (+1 above the interface JSDoc edit, +13 above the field JSDoc edit) and then re-resolved **against the anchor text** by a walk of the whole document — every citation resolves to the anchor it claims.
- **RED observed before the implementation** (`vitest run test/services/ingest-job-dimensions.test.ts packages/api/src/parity/openapi-ingest/caveats.test.ts` → 4 failed / 17 passed):
  - `the lint phase a settled job carries (S1) > records the refusing verdict, its threat counts and that it blocked` → `AssertionError: expected { verdict: 'review', …(3) } to deeply equal { verdict: 'review', …(3) }` with the diff `+ "LOW": 0,` `+ "MEDIUM": 0,` — the zero-valued unobserved levels, exactly the defect.
  - `caveats.test.ts > the threat counts document only the levels the verdict carries (S5) > requires no threat level, because an unobserved level is absent rather than zero` → `AssertionError: a required level promises a count the verdict does not carry: expected [ 'HIGH', 'MEDIUM', 'LOW' ] to deeply equal []`.
  - `… > says in the node's own words that an absent level is not reported` → `AssertionError: findingsByThreat must state "an absent level means not reported": expected 'How many findings the refusal NAMES, …' to contain 'an absent level means not reported'`.
  - `… > documents the code's threat levels, each sourced, none promised at zero` → `…/properties/findingsByThreat/properties/MEDIUM is documented as a count that is always 0` plus the same for `LOW`.
- **GREEN observed after.** `vitest run test/services/ingest-job-dimensions.test.ts packages/api/src/parity/openapi-ingest` → **10 files / 76 tests passed** (the 9 parity files carry 68 tests: the 65 from `f556124d` plus the 3 new S5 pins; the dimensions suite carries 8). `tsc --noEmit` → exit 0. `pnpm run typecheck:tests` → "1996 files checked; 234 baseline diagnostics in 85 files; no regression." `vitest related run.ts types.ts` → **83 files / 469 tests passed**, so the neighbours named in the assignment (`state-pins`, `x-source`, `x-source-scope`, `route-coverage`, `blocked-409`, `flow-labels`, `request-pins`) still pass and `IngestStatus`/`CompileStatus` are untouched. `pnpm run fallow:ci` → 0 dead-code, 0 complexity, 0 duplication introduced.
- **The new pins bite, by construction rather than by hope.** Each level node's `x-source` is resolved and its description refused when it says "always 0"; the documented level names are compared against `membersFrom` of the `Threat` union in `packages/foundation/src/lint-threat.ts`, so a fourth level fails until the document carries it and a level the union does not declare fails as invented; the required list is asserted empty.
- **Not satisfied, with the lines that prevent it.** A per-run total of EVERY finding still needs the coordinator, which is excluded by this assignment's surface boundary: the full list exists at `packages/wiki/src/dimensions/coordinator.ts:788-789` (`reviewedFindings`, then `lintVerdict(reviewed.findings)`) and only the verdict leaves the refusal (`IngestBlockedByThreat`, `coordinator.ts:272`, whose public member is the verdict), while `lintVerdict` itself keeps only the HIGH causes (`packages/foundation/src/lint-verdict.ts:116-117`). Until that lands, `findingsByThreat` carries `HIGH` alone and the document says so.
- **Commit.** `ffc97e9c` `fix(ingest): report only the threat levels the verdict carries` — 5 files, +143/−56; hooks ran (fallow:ci + tsc), no `--no-verify`, no `HUSKY=0`.
- **Residual risk.** A job row persisted by the `f556124d` shape would read back with `MEDIUM: 0` / `LOW: 0`. `f556124d` never left this branch and no production data was written under it, so no such row exists outside test runs; the shape is narrowing, additive and not migrated.

L5: T2 + the preview half of T3, measured at commit `0f79bc5b` (S2, S3, S5, and the route/document half of S8).

- **The route.** `POST /api/ingest/resolutions/{token}/preview` in `packages/api/src/host/api-resolutions.ts`, addressed by its own suffix constant (`PREVIEW_PATH_SUFFIX = "/preview"`), deliberately NOT added to `DECISIONS`: the decision dispatch reads that array and branches to `justify`-or-`reject`, so a preview inside it would have been written as a rejection. `isResolutionRequest` and `handleResolutionRequest` claim it beside the two decisions; the rest of the module keeps its behaviour.
- **Read path.** `readPendingResolution(root, token)` plus the pure predicate `isExpired`, and nothing else in the handler. No write import entered the module for this route: the import list gained `readPendingResolution`, `isExpired`, `InvalidPendingResolutionTokenError` (a typed READ error, translated to `malformed-token` exactly as `resolution-actions.ts:265-272` does) and three type-only imports.
- **The refusal vocabulary is REUSED, not invented — and that is a deliberate deviation from the assignment's wording.** The assignment asked for `404 resolution_not_found`; this module has exactly ONE refusal envelope (`{code:"resolution_refused", reason, message}`, `writeRefusal`, `api-resolutions.ts:226-232`) and the same sentence required "the same codes and statuses the decision routes already use". So the preview answers `malformed-token` 400, `unresolvable-record` 404, `expired` 409 and `not-pending` 409, with the decision routes' own messages: a third envelope would have given a client two vocabularies for one record. Because the module's token validation runs BEFORE the record read, a malformed token answers 400 (as the decision routes do), not 404.
- **The response body, exactly:**
  `{"token": "res_…", "stackId": "…", "createdAt": "…", "expiresAt": "…", "status": "pending", "resolutionKeys": ["wf:…"], "evidenceFingerprints": [""], "remediation": [{"findingId": "wf:…", "whatIsWrong": "… Reported at sources/….md:4: …", "whatMustChange": "…"}], "artifact": {"slug": "superseded-claim", "writeStatus": "created"}}`
  `artifact.input` is not echoed (it is the caller's own source document, and the record read is capped at 16MB, `pending-store.ts:92`), and no field is modelled for the compiled pages (S5): the operation's and the schema's descriptions state that `services/resolution/types.ts:25-28` says they do not exist until the commit.
- **Read-only, proved by a NEGATIVE CONTROL.** The KG's boundary helper `stackFingerprint` (`packages/llmwiki-kg/ts/src/routes/ingest-harness.ts:334`) is NOT reachable from a host-side suite: that module provisions its own per-run database and builds a whole ingest Express app at import time (`ingest-harness.ts:1-60`), so importing it from `packages/api/src/host/**` would pull a second application's fixtures into this one. What IS observable here is used instead, in `packages/api/src/host/api-resolutions.test.ts`: after a preview the record's `status` is still `pending`, the record file's SHA-256 is unchanged, `wiki.pages` and `wiki.source_documents` hold the same row counts (0), `sources/` is still empty and no acceptance was recorded. Then a `justify` on the SAME token moves status to `resolved`, changes the digest, and takes both counts to 1 with an acceptance recorded — so the counters are live and the three assertions above are not vacuous.
- **RED observed before the implementation** (`vitest run test/api-resolution-preview.test.ts` against the base `api-resolutions.ts` restored in place, then the new file merged into the sibling suite; 6 failed / 2 passed):
  - `the preview shows what is being justified (S3) > …` → `AssertionError: expected 404 to be 200`
  - `the preview is read-only … > leaves the status, the record bytes and the wiki rows exactly as it found them` → `AssertionError: expected 404 to be 200`
  - `a token the preview cannot answer > answers an unknown token with 404 …` → `expected { error: { code: 'not_found', …(1) } } to deeply equal { code: 'resolution_refused', …(2) }`
  - `… > answers a malformed token …` → `AssertionError: expected 404 to be 400`
  - `… > answers an expired record with 409 expired …` → `AssertionError: expected 404 to be 409`
  - `… > answers a record that already carries a decision with 409 not-pending` → `AssertionError: expected 404 to be 409`
  The two passing cases were the negative control and the PRESERVE case, which exercise behaviour that already existed — which is exactly why the control is not a tautology.
- **S8 RED for the document, observed before the document carried the operation** (`vitest run packages/api/src/parity/openapi-ingest`, 13 failed):
  - `preview-pins.test.ts > the preview is documented as the read-only route the dispatcher serves > declares the POST on one token …` → `AssertionError: the document does not declare POST /api/ingest/resolutions/{token}/preview: expected [ Array(1) ] to deeply equal []` (same for the token-parameter case)
  - `… > documents the preview body the host module declares, member for member` → `Error: expected exactly one schema anchored on "interface PendingResolutionPreview", found 0` (and the two sibling cases)
  - `route-coverage.test.ts > documents exactly the operations the dispatcher claims, in both directions` → `AssertionError: docs/openapi/ingest.openapi.json vs the dispatch source: expected [ …(10) ] to deeply equal [ …(11) ]` — the extraction saw the new suffix constant while the document did not.
  - The remaining failures were the 13 pre-existing citations into `api-resolutions.ts` that the new import block shifted; they were renumbered by resolving each node's OWN anchor to its new line, and every one now resolves (the two ambiguous anchors — `writeBlockedByThreat` and `message: error.message` — were resolved to the nearest occurrence, which the resolver printed: 125 and 128).
- **GREEN observed after.** `vitest run packages/api/src/parity/openapi-ingest packages/api/src/host/api-resolutions.test.ts` → **11 files / 95 tests passed** (parity 78 = the 68 from `ffc97e9c` plus the 10 new preview pins; the host suite 17 = its 10 plus the 7 preview cases). `vitest related run api-resolutions.ts host-routes.ts ingest.openapi.json` → 25 files / 130 tests passed. `tsc --noEmit` → exit 0. `pnpm run typecheck:tests` → "1997 files checked; 234 baseline diagnostics in 85 files; no regression." `pnpm run fallow:ci` → "0 dead-code, 0 complexity, 0 duplication introduced since main (verdict pass)".
- **Where the preview cases live, and why.** They are INSIDE `packages/api/src/host/api-resolutions.test.ts`, beside the two decision routes they sit next to. A separate file under `test/` was written first and refused by `fallow:ci` with 4 clone groups (it duplicated that suite's bound-host harness and record fixture); merging the cases into the sibling suite reuses those helpers instead of copying them, and `api-resolutions.ts` grew only a `held?: {env, now}` parameter on the existing `heldFor`.
- **Neighbours, all still green.** `caveats`, `state-pins`, `x-source`, `x-source-scope`, `request-pins`, `blocked-409`, `flow-labels`, `route-coverage`, `locator` pass untouched, and `IngestStatus`/`CompileStatus` are byte-identical (no edit to those schemas). `flow-labels`' `pages|preview|diff|artifact` prohibition is not weakened: it applies to JOB schemas, and the preview is a route with its own two schemas.
- **Not satisfiable inside this unit's surfaces, with the lines.** Two prose documents cite line numbers into `api-resolutions.ts` that shifted by the +8 line import block and do not mention the new route: `docs/high-threat-resolutions.md:54,107,183,198` and `docs/ingest-api-contract.md:131,327,343-344`. They are outside this unit's allowed edit surfaces, and nothing pins them (measured: no file under `test/` or `packages/` names either document), so the gate is unaffected — they need a follow-up pass. Likewise, ONE read-only guard shared by the decision and the preview paths would need `requirePendingRecord`, which is private at `packages/wiki/src/services/resolution/resolution-actions.ts:280-300` — READ-ONLY for this unit — so the three refusal cases are spelled twice with the same messages, and the preview's copy cites that block as their source of truth.
- **Commit.** `0f79bc5b` `feat(api): preview a held artifact before the decision` — 6 files, +839/−28 (the document carries most of it). Hooks ran (`fallow:ci`); no `--no-verify`, no `HUSKY=0`.

L6: Independent verifier findings 1–3 (`result:verify-feature-vs-specs#1`), measured at `733cf33e`. Every corrected number below was verified by reading the line it now names, and the line content is quoted beside it.

- **Finding 1 — prose citations off by +8, in the document this unit owns.** Fixed in `docs/openapi/ingest.openapi.json`: `api-resolutions.ts:49 → :57` (`const MAX_BODY_BYTES = 1024 * 64;`) in BOTH the ingest operation's BODY VALIDATION paragraph and the 413 description; `:61 → :69` (`const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;`) and `gate at :277 → :285` (`if (!TOKEN_PATTERN.test(target.token)) {`) in the justify AND reject token-parameter descriptions; `api-resolutions.ts:70-77 → :78-85` (`const REFUSAL_HTTP: Record<ResolutionRefusalReason, number> = {` … `};`) in the refusal-mapping paragraph. **Four more of the same class were found while sweeping the file and fixed:** `api-resolutions.ts:187-192 → :195-200` (the listing's own doc comment, "The listing carries the decision, never the held artifact"), `:201 → :209` (`writeJsonError(res, 400, "invalid_request", "a resolution listing requires ?stackId=<stack>");`), `:209 → :217` (`writeJson(res, 200, { pending: await listPendingResolutionsForStack(root, stackId) });`, matching that node's own `x-source`), and `:253 → :261` (`writeJson(res, 200, { outcome: target.action === "justify" ? "justified" : "rejected", ...outcome });`) in both the justify and the reject 200 descriptions.
- **Finding 2 — three wrong fresh citations.** `linter/remediation.ts:41-49 → :65` (`export interface FindingRemediation {`) and `remediation.ts:166-178 → :352-359` (`export function remediationFor(findingId: string, finding: LintResult): FindingRemediation {` … `}`) corrected in this document's preview operation description and in S3 above; `pending-store.ts:126 → :92` (`const MAX_PENDING_RESOLUTION_BYTES = 16 * 1024 * 1024;`) corrected in the document's `HeldWikiWritePreview` description, in S2 above, in the new comment inside `packages/api/src/host/api-resolutions.ts` and in `packages/api/src/parity/openapi-ingest/preview-pins.test.ts`. The requirement text quoted verbatim in S3 (which carries the assignment's own `remediation.ts:65-73`) is unchanged.
- **Finding 3 — the read-only proof was weaker than its own header claimed.** Option (a) adopted. `test/services/preview-readonly.test.ts` proves S2 on ONE token in ONE project root: a recursive sha256 fingerprint of the whole tree plus the row count of every `wiki.*` table, unchanged by the preview, then a `justify` of THAT SAME token taking `pages` and `source_documents` from 0 to 1 and moving the tree. The instrument was shown to bite: with a `writeFile` temporarily added to `handlePreview`, the case failed `expected [ 'PREVIEW-WROTE' ] to deeply equal []`; the mutation was reverted immediately. `packages/api/src/host/api-resolutions.test.ts` now says what it actually asserts — each case gets its own root, so its control shows the instruments are live, NOT that they were live on the token the read-only case measured — and its control case is renamed from "when the SAME token is justified" to "for its own token". The comment above `handlePreview` in the host module points at the strong file instead of claiming a same-token control it did not have.
- **Renumbering this fix forced, and how it was verified.** Correcting that comment moved 14 `x-source` values into `api-resolutions.ts` by +1 (320, 333, 335, 337, 347, 349 … 365). Each is re-resolved against its own anchor text by `x-source.test.ts` / `x-source-scope.test.ts`, which is how the shift was first caught and then confirmed.
- **Declared follow-ups, left untouched as instructed.** `docs/high-threat-resolutions.md` and `docs/ingest-api-contract.md` still carry the +8 prose citations and still omit `POST /api/ingest/resolutions/{token}/preview`; both are parent-owned follow-ups and neither is pinned by anything the gate runs. No `prose-citations` parity pin was added.
- **Focused checks after the fixes** (Node v24.21.0): `vitest run packages/api/src/parity/openapi-ingest packages/api/src/host/api-resolutions.test.ts` → 11 files / 95 tests passed; `vitest run test/services/preview-readonly.test.ts` → 1 file / 1 test passed; `tsc --noEmit` → exit 0.
