# per-dimension-compile-lint

Branch `feat/per-dimension-compile-lint`, base `main` @ `ed77f58c`. Each dimension runs its OWN compile→lint sequence, and the job settles ONCE, after every dimension's sequence completes. Phase 1 = this document + RED only; no implementation.

## Specs

**S0 — the corrected reading, verbatim.**

> "Wiki no consume nada." NO cross-consumption between dimensions.
>
> "Cada dimensión tiene su flujo." KG and wiki: each produces its own graph change, each consumes it with its OWN linter, in its OWN flow.
>
> "La compilación funciona. Lo que debe corregirse es el proceso de ingesta de cada dimensión": each dimension's ingest consumes correctly its OWN graph change and passes it to its OWN linter — not consuming it and keeping it.

Measured, so the requirement starts from facts and not from fear: neither linter reaches the other's store today. `lintKgStack` reads only KG rows (`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:155`), and no module under `packages/llmwiki-kg/ts/src/core/lint/` names `wiki.pages`; the wiki corpus lint reads only the wiki tree (`packages/wiki/src/dimensions/wiki/corpus-lint.ts`), and no module under `packages/wiki/src/linter/` names `ontology_`, `stack_documents` or `@repo/kg`. The noise is not two linters reading each other; it is that the FLOW is one half-level compile with a half-level report, so a dimension's own steps are not where a reader finds them.

**S1 — the lint trigger, verbatim.**

> "cuando termine cada compilación dispara su lint; si termina wiki dispara su lint wiki, si termina kg dispara su lint KG."

No global lint. The lint IS the step of its dimension. States are the job's steps, PER DIMENSION — informative general states allowed, but never confused with the real steps.

**S1.a — NO LIVE LINTER, verbatim (human correction; recorded here so nobody re-adds it).**

> "recuerda que no se quiere linter en vivo"

Consequences, all of them binding:

- **The job settles ONCE, after every dimension's compile→lint sequence completes.** `ingest.status` reaches its terminal value only when each dimension's lint has produced its findings.
- **Findings are available AT settle**, exactly as today. `lint.verdict`, `findingCount`, `findingsByThreat`, `untieredCount`, `byDimension`, `findingsByDimension`, `lintRuns` keep their documented meanings, their reconciliation equalities and their settle-time write sites. **No post-settle update to the job record carries findings**, and none is added.
- **Withdrawn, explicitly: the absent→incomplete-over-post-settle-records invariant.** It was the heart of the earlier shape and it does not apply to this one: with no settle-before-lint window, "the record settled without its lint" is not a state this build can produce, and asserting it would be the same softening it was written to forbid, pointing the other way. It is recorded as withdrawn, not quietly dropped, so that a later reader does not restore it as an improvement.
- What stays, and is the surviving half of that invariant: **"aún no llegó" is NEVER drawn as "no corrió", and never as a zero.** While the job runs, the per-dimension lint step says `pendiente` (or `running`); it does not carry counts, does not carry `0`, and does not carry `not-run`. A panel that has no step yet shows NOTHING for that dimension, never a clean column.

**S2 — zero provisional zeros.** Three named facts per dimension's lint, and each has exactly one spelling on the wire:

| the fact | how it is spelled | what it may never be spelled as |
| --- | --- | --- |
| **pendiente** — triggered, no result yet | `lint.steps[k].status` is `"pendiente"` or `"running"`; NO count members exist beside it | `findingCount: 0`, `measurement: {status: "complete"}`, `no-ejecutado` |
| **found-nothing** — it ran and measured zero | `lint.steps[k].status` is `"complete"` AND `byDimension[k].measurement.status` is `"complete"` AND `findingCount` is `0` | a bare `0`, an absent member, `not-run` |
| **no-ejecutado** — it never ran | `lint.steps[k].status` is `"no-ejecutado"` with a `reason` | `findingCount: 0`, `measurement: {status: "complete"}`, silence |

"Aún no llegó" is NEVER drawn as "no corrió". In the consumer's reader, `0` is a MEASUREMENT ("miré y no encontré nada") and it is readable only when the step says `complete`; `pendiente` carries no numbers at all, so no reader can draw one.

**S2.a — why `found-nothing` is a READING and not a fourth status literal.** `measurement` already owns the question "are the counts beside me a measurement" with three verdicts (`complete` / `not-measured` / `not-run`, `packages/wiki/src/services/ingest/jobs/types.ts:657-660`). A `found-nothing` status literal beside it would be the second place answering that question — the defect `DimensionLintState.not-run` was shaped to avoid. The FACT is named here, in the operator's words, and its spelling is the pair `steps[k].complete` + `measurement.complete` + `findingCount: 0`.

**S3 — the four conditions.**

1. **The absent→incomplete invariant:** see S1.a — WITHDRAWN from the wire and replaced by S1.a's surviving half (a step that has not arrived is `pendiente`/`running`, never a zero, never `not-run`). This is stated at the top, not in a footnote, because a doc that softened it would turn S1 into disguised S2 and would not be the authorized change.
2. **RED anti-vacuity at EVERY new transition, quoted.** A transition without RED = the cost is unbounded. Each of Tr1–Tr6 carries its RED in `## Tasks`, and each RED is quoted failing at base in `## Evidence`.
3. **NO cross-consumption anywhere in the design, not even as an optimization.** Each dimension consumes its own graph change with its own linter. No transition below moves a finding, a count or a read across dimensions.
4. **Each dimension with its OWN graph change and its OWN linter, the lint step declared as that dimension's step.** `wiki`: the pages its own commit wrote, linted by the wiki linter (corpus walk + document classifier). `kg`: the graph its own commit wrote, linted by `lintKgStack` plus its own semantic assessment. The step is declared on the dimension, in the dimension's own flow.

**S4 — the fence (Manager, from the whole session).**

- `BLOCKING_DIMENSIONS` (`packages/wiki/src/dimensions/blocking-eligibility.ts:40`) is UNTOUCHED. This feature adds no gate participation and removes none.
- **No verdict per dimension.** Nothing in this design computes a per-dimension `proceed`/`review`. The gate keeps ONE verdict for the run.
- **The reconciliation invariant keeps its three verdicts, applied at the NEW transitions.** `measurement` stays `complete` / `not-measured` / `not-run`, and `Σ findingsByThreat.values + untieredCount === findingCount` and `findings.length + omittedCount === byDimension[d].findingCount` keep holding where they hold today — at settle. The three verdicts are now reached through the per-dimension step (`steps[k]` says whether the step ran; `measurement` says whether its counts are complete) instead of being inferred from a half-level lint record. No fourth `measurement` verdict is added.
- **Spec-with-cost before the first commit.** This document, with the cost estimates below, lands before any implementation commit.
- **A's mixed state is MANDATORY:** `ingest.settled` and the per-dimension compile state are TWO FACTS IN TWO FIELDS. The job never derives one from the other, and no field merges them.

  **The scenario the two fields answer:** a job SETTLED with documents written and NO KG graph. The reader cannot deduce the graph's state from the ingest's state, and whoever reads only `ingest.status` will believe everything is complete. That is why the two facts never merge: `ingest.status` says the documents are written; `compile.dimensions.kg.state` says whether the graph exists.

**S5 — the wire this document declares (design, not implementation).**

The implementation phase types these; Phase 1 only states them, so the REDs assert concrete member paths.

1. `compile.dimensions?: Readonly<Partial<Record<DimensionName, JobCompileDimension>>>` — one entry per dimension that compiled, keyed by name, never by position.
   - `JobCompileDimension.state: CompileDimensionState` — the SAME shape the half already declares (`types.ts:196-243`), with `startedAt` and `stage` actually WRITTEN (today both are declared and written by nothing: `types.ts:199`, `:200`; `grep -rn startedAt packages/wiki/src/services/ingest/jobs/*.ts` finds only the declarations plus `AttemptRecord.startedAt`, `run.ts:166`), and `endedAt` plus the final `status` at that dimension's compile end.
   - `JobCompileDimension.counts?: CompileCounts` — the structural numbers (`compiled`, `skipped`, `deleted`, `concepts`, `pages`, `errors`), absent rather than zeroed when a dimension compiled nothing. Today these numbers exist on the ingest path only inside prose or not at all: the job's compile line is `describeDimensionMessage` (`packages/wiki/src/dimensions/report.ts:132`), e.g. `Compiled wiki. kg: failed.`, and the counted form `compiled=… skipped=… deleted=…` is built as a STRING by `wikiRunOf` in the `POST /api/compile` route (`packages/api/src/host/compile-report.ts:62`), which the ingest path never calls.
   - `compile.message` KEEPS its prose. Structure travels in `counts` and the timings above, never as a string pretending to be data.
2. `lint.steps?: Readonly<Partial<Record<DimensionName, JobLintStep>>>` — the per-dimension lint STEP, LIVE, carrying no counts.
   - `JobLintStep = { status: "pendiente"; startedAt?: string } | { status: "running"; startedAt: string } | { status: "complete"; endedAt: string } | { status: "no-ejecutado"; reason: "compile-failed" | "dimension-skipped"; detail?: string }`.
   - Written at two transitions per dimension: the trigger (that dimension's compile end → `pendiente`, then `running` when its linter is invoked) and the arrival (→ `complete`, or `no-ejecutado` when that dimension's compile failed or the dimension was skipped).
   - Terminal value is part of the settled record. The findings themselves stay where they are today, written at settle.

**S5.a — a failed KG compile is DERIVED, never a new status.**

**Derivation rule — the settled job with a failed KG compile.** The wire adds NO new status for this: `ingest.status = "succeeded"` (the documents ARE written; the ingest did its job), `compile.status = "failed"`, `compile.dimensions.kg.state.status = "failed"`, `lint.steps.kg = "no-ejecutado"` with `reason: "compile-failed"`. A job with ANY dimension `failed` is NEVER rendered as a plain success — the panel derives the failed dimension into the foreground. Derivation, documented and tested — never a new field for a state that can be derived. **PROHIBITED: a `partially_failed`-style status on the wire** — exactly the class of field someone later fills in.

### FINDING — the derivation above has no referent yet: the KG has no compile phase

The KG's work on an ingest is (a) its graph write, inside the ingest transaction, and (b) a post-commit step that is lint-shaped, not compile-shaped: the semantic assessment. There is no KG compile to wrap, so a settled job carrying `ingest.status = "succeeded"` beside a KG compile `failed` is UNREPRESENTABLE today, and D2 stopped before writing code rather than build on the assumption that one exists. **No reader and no implementer may build on the assumption that a KG compile exists.** Option 1 — re-badging the semantic assessment as a compile — was REJECTED by the Chief: a lint step renamed a compile is a name pretending to be structure, and it would move the verdict-feeding step behind a transaction boundary. Whether the four-fact shape is representable at all is PENDING the human's choice: close on the rollback state (option 3, zero code) or build the real KG compile phase (option 2, new scope with its own fine spec). Full record: `## Log`, L10.

**S6 — what settles when, in one table (the correction's own consequence).**

| member | while the job runs | at settle |
| --- | --- | --- |
| `compile.dimensions[k].state` (`startedAt`, `stage`, `endedAt`, `status`) | yes, per dimension, patched at that dimension's compile start/stage/end | final value retained |
| `lint.steps[k]` (`pendiente` / `running` / `complete` / `no-ejecutado`) | yes, patched at that dimension's trigger and arrival | final value retained |
| `lint.byDimension`, `lint.findingsByDimension`, `lint.lintRuns`, `lint.verdict`, `lint.findingCount`, `lint.findingsByThreat`, `lint.untieredCount`, `lint.blocked` | **NO** — absent, unchanged from today | written once, unchanged semantics |
| `dimensions[]` (the outcome report) | no | written once, unchanged |

## Tasks

Costs are ESTIMATES, marked as such, in authored changed lines and in the surfaces they touch. Tr1–Tr6 are the declared transitions; T0 and T7 are this phase's own work.

- **T0** | S0, S1.a, S3.1, S4 | this document, and nothing else. | cost: estimate ~150 lines of doc (landed: 151), 0 source lines | RED: not applicable — passive documentation, verified structurally (see `## Evidence`) | route: inline | commit: this commit.
- **Tr1 — per-dimension compile START.** `compile.dimensions[k].state` gains `startedAt` (actually written) and `stage`, patched when dimension k's compile starts. | S1, S5.1 | cost: ESTIMATE — 2 wire members declared and 1 new interface, ~4 patch call sites (kg's compile start in `commitOrReport`, `coordinator.ts:710`; the wiki compile phase in the ingest service; the runner's `jobObserverFor`, `run.ts:137-161`), ~2 new tests, 2 doc rows. Touches the coordinator transaction: NO (patches only, no transaction boundary moves). | RED: a test asserting `compile.dimensions.kg.state.startedAt` is present, and `stage` named, once the kg compile ran — fails at base because `compile.dimensions` does not exist at all. | route: worker | commit: —
- **Tr2 — per-dimension compile END.** `endedAt` plus the final per-dimension `status` on the same entry, patched at that dimension's compile end. | S1, S4 (two facts, two fields), S5.1 | cost: ESTIMATE — 1 wire member (already declared on `CompileDimensionState`, `types.ts:200`, currently written by nothing), ~4 patch call sites, ~2 new tests (including `startedAt <= endedAt` from one clock pair, the discipline `lintRunOf` states at `types.ts:1037-1056`), 2 doc rows. Touches the coordinator transaction: NO. | RED: a test asserting `compile.dimensions.kg.state.endedAt` exists and is not earlier than `startedAt` after that dimension's compile ended — fails at base. | route: worker | commit: —
- **Tr3 — the per-dimension lint TRIGGER.** When dimension k's compile ends, dimension k's OWN lint runs: wiki's lint consumes only wiki's change, kg's only kg's. The step goes to `pendiente`/`running` at the trigger. | S0, S1, S3.3, S3.4, S5.2 | cost: ESTIMATE — 1 wire member + 3 status literals, 2 patch call sites per dimension (trigger + invocation), ~3 new tests, 3 doc rows. Touches the coordinator transaction: **YES, and exactly this moves** — the lint invocation for each dimension moves to that dimension's own compile end inside `ingestDimensions` (`coordinator.ts:1185-1237`), instead of the single post-commit projection sweep at `runProjections` (`coordinator.ts:1227`); `commitInOneTransaction` (one transaction, both dimensions' writes), `MAX_TX_ATTEMPTS` and every row of `docs/ingest-api-contract.md`'s transaction section are UNCHANGED. | RED: a test asserting that after the kg compile ends and before its lint reports, `lint.steps.kg.status` is `"pendiente"` or `"running"` — fails at base, where no per-dimension lint step exists and `lint` is absent until settle. | route: worker | commit: —
- **Tr4 — the lint ARRIVAL per dimension, BEFORE the settle.** Each dimension's lint completes before the settle, and its findings are in the settled payload with their meanings unchanged. The step goes to `complete`; `byDimension[k].measurement` stays one of its three verdicts. | S1.a, S2, S2.a, S4 | cost: ESTIMATE — 1 patch call site per dimension (arrival), ~3 new tests, **0 tests rewritten**: the suites that pin lint-at-settle keep their assertions verbatim (`test/services/ingest-job-lint-by-dimension.test.ts` 12 cases, `-lint-findings.test.ts` 18, `-corpus-lint.test.ts` 9, `-untiered-findings.test.ts` 4, `-contradictions.test.ts` 8, `lint-run-reconciliation.test.ts` 3) and become PRESERVE pins, which is the correction's measurable consequence. 2 doc rows. Touches the coordinator transaction: **YES** — the settle that writes `lint` (`run.ts:200`/`:210`, `:735`/`:743`) must be reached only after every dimension's `steps[k]` is terminal; nothing about the transaction or the durable mirror changes. | RED: a test asserting that (a) at settle `lint.steps.kg.status` is `"complete"` for a dimension whose lint ran and (b) NO phase of the run exposes a per-dimension lint state — fails at base, where the only per-dimension lint member is the settle-only `byDimension` map with no step member. | route: worker | commit: —
- **Tr5 — the SKIP transitions.** kg's compile fails → that dimension's lint is `no-ejecutado` (NAMED, never `0`), and the semantic engine is skipped: `contradictions: failed` and `compile: failed`, two facts in two fields. | S2, S3.1, S4 | cost: ESTIMATE — 1 status literal + 1 reason union, ~2 patch sites (the failure branch that already reports `failed` per dimension, `run.ts:299-320`), ~2 new tests, 2 doc rows. Touches the coordinator transaction: NO — a rollback keeps rolling back everything, as it does today. | RED: a test asserting that a run whose kg compile threw records `lint.steps.kg.status === "no-ejecutado"` with a reason, `compile.dimensions.kg.state.status === "failed"`, and `contradictions.status === "failed"` on that dimension — fails at base, where the literal and the per-dimension compile state do not exist. | route: worker | commit: —
- **Tr6 — the structural message.** `compile.message` keeps prose; the per-dimension numbers and timings travel in FIELDS. | S5.1 | cost: ESTIMATE — 1 `CompileCounts` interface + 1 wire member, the numeric source threaded from the compile result (today the counted form exists only as a string built by `wikiRunOf`, `packages/api/src/host/compile-report.ts:62`; the ingest path's line is prose from `describeDimensionMessage`, `packages/wiki/src/dimensions/report.ts:132`), ~2 new tests, 2 doc rows. Touches the coordinator transaction: NO. | RED: a test asserting `compile.dimensions.kg.counts` carries NUMBERS (not a string parsed from prose) fails at base, where no per-dimension counts exist. | route: worker | commit: —
- **T7** | S3.2, S4 | Phase 1's own gates: every RED quoted failing at base, `tsc --noEmit`, `typecheck:tests`, `git status` clean except this document and the RED suite. | cost: ESTIMATE — 1 RED file (~230 lines, landed: 233) + 1 additive fixture seam (~22 lines) | RED: the REDs themselves | route: inline | commit: this commit.

## Evidence

Phase 1 verification, Node 24.21.0 (`PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`; the shell's default `node` is 22.23.2, so the prefix is not optional).

**The RED leg, quoted. All six fail at this tip, and this tip's BEHAVIOR is base `ed77f58c`'s**: no source file is touched by this phase, so the branch tip runs exactly the shipped pipeline and the only difference from base is the document, the RED suite and one additive fixture seam. Command: `./node_modules/.bin/vitest run test/services/ingest-job-per-dimension-steps.test.ts` → `Test Files 1 failed (1)`, `Tests 6 failed (6)`.

| transition | the assertion | observed at the tip |
| --- | --- | --- |
| Tr1 | `compile.dimensions.kg.state` is defined | `compile.dimensions.kg.state: expected undefined to be defined` |
| Tr2 | `compile.dimensions.kg.state` is defined | `compile.dimensions.kg.state: expected undefined to be defined` |
| Tr3 | `lint.steps.kg.status` ∈ {`pendiente`, `running`, `complete`} | `lint.steps.kg.status was undefined: expected [ 'pendiente', 'running', 'complete' ] to include undefined` |
| Tr4 | `lint.steps.kg.status` is `complete` at settle | `expected undefined to be 'complete' // Object.is equality` |
| Tr5 | `lint.steps.kg` is defined | `lint.steps.kg: expected undefined to be defined` |
| Tr6 | `compile.dimensions.wiki.counts` is defined | `compile.dimensions.wiki.counts: expected undefined to be defined` |

Tr3's snapshot is not a vacuous one: the case asserts `snapshots.length > 0` first, so a harness that never reached the dimension's own post-compile step would fail on THAT line instead of passing quietly, and it fails at the status line — proving the live record was read and did not carry the member.

**Gates at the tip.**

- `./node_modules/.bin/tsc --noEmit` → exit `0`, no output. The RED suite type-checks because it reads the record through a structural projection instead of a member the wire does not declare yet.
- `pnpm run typecheck:tests` → `Test type-check: 2219 files checked; 234 baseline diagnostics in 85 files; no regression.` Base was `2218 files`; the `+1` is this suite, and the 234 standing diagnostics are unchanged — no baseline edit.
- **PRESERVE, measured.** The one shared file this phase touches is the fixture (`test/fixtures/ingest-job-run.ts`), so every suite that imports it was run, unchanged: `./node_modules/.bin/vitest run test/services/ingest-job-contradictions.test.ts test/services/ingest-job-corpus-lint.test.ts test/services/ingest-job-dimensions.test.ts test/services/ingest-job-lint-by-dimension.test.ts test/services/ingest-job-lint-findings.test.ts test/services/ingest-job-lint-runs.test.ts test/services/ingest-job-untiered-findings.test.ts test/services/lint-run-reconciliation.test.ts` → `Test Files  8 passed (8)` and `Tests  66 passed (66)`.
  The seam is additive: `runJobWith`'s builder keeps its first parameter and gained a second (`JobRunContext`), so a builder written as `(root) => …` is still assignable, and the eight suites above are the evidence that none of them changed behavior.
- `git status --short` at the tip names exactly three paths: this document, `test/services/ingest-job-per-dimension-steps.test.ts`, and `test/fixtures/ingest-job-run.ts`. No source file, no baseline, no tool cache.

The one fixture change is additive: `runJobWith`'s builder receives a second argument carrying the run's `registry` and `jobId` (`test/fixtures/ingest-job-run.ts`), so a RED can observe the LIVE record at the exact instant a dimension's compile ends. Existing builders take one argument and are unaffected.

## Risks

- **The per-dimension lint step is a new live member, and liveness is where this record's older promises were made.** `docs/ingest-lint-contract.md` states twice that "no mid-flight write carries lint", with the exhaustive twelve-site table at `§7` and "Gap 2 — no lint before settle" (`:1478-1484`). This feature makes a lint-SHAPED member live while keeping every lint RESULT at settle. Both documents must be corrected in the same commit that ships the behavior, and the table rows that change are the ones naming `lint` — not `lint.steps`.
- **`compile.dimensions[k]` doubles `CompileDimensionState`'s shape, so a reader may take the half-level `compile.state` as the per-dimension truth.** The half remains what it is: it says a compile ran, never which dimension ran it. The doc must say so where the two sit side by side, or the operator's original confusion returns in new words.
- **Tr3 and Tr4 move the lint invocation, and the coordinator owns one transaction across both dimensions.** A dimension's lint that runs at its own compile end still runs OUTSIDE that transaction today (`runProjections`, `coordinator.ts:1227`, has no transaction handle). If an implementation is tempted to move a lint INSIDE the shared transaction to get a per-dimension order, it changes the blocking semantics the fence forbids. Declared here so it is a decision someone makes, not a drift.
- **The numbers Tr6 needs do not exist as numbers on the ingest path.** They exist as prose (`describeDimensionMessage`) or as a string built by a route the ingest never calls (`wikiRunOf`). Tr6's estimate includes threading them; if the compile result does not carry them, Tr6 costs a source-side change in the compiler, not only in the record, and that is the estimate's largest single uncertainty.
- **Phase 1 ships failing tests on purpose.** `test/services/ingest-job-per-dimension-steps.test.ts` will be red at the tip of this branch. It must not be committed with a skip, a `.todo`, or an inversion that makes it pass; the implementation phase turns it green.

## Log

**L1** — human request, verbatim: *"Wiki no consume nada." NO cross-consumption between dimensions. *"Cada dimensión tiene su flujo."* KG and wiki: each produces its own graph change, each consumes it with its OWN linter, in its OWN flow. *"La compilación funciona. Lo que debe corregirse es el proceso de ingesta de cada dimensión"*: each dimension's ingest consumes correctly its OWN graph change and passes it to its OWN linter — not consuming it and keeping it.

**L2** — human, verbatim, S1: *"cuando termine cada compilación dispara su lint; si termina wiki dispara su lint wiki, si termina kg dispara su lint KG."* No global lint; the lint is the step of its dimension; states are the job's steps, per dimension.

**L3** — Manager fence: `BLOCKING_DIMENSIONS` untouched; no verdict per dimension; the reconciliation invariant keeps its three verdicts applied at the new transitions; spec-with-cost before the first commit; A's mixed state is mandatory (`ingest.settled` + per-dimension compile state, two facts, two fields).

**L4** — Manager, the four conditions: the absent→incomplete invariant explicit; RED anti-vacuity at every new transition; no cross-consumption anywhere in the design; each dimension with its own graph change and its own linter, the lint step declared as that dimension's step.

**L5** — human CORRECTION, verbatim, received after the assignment was issued: *"recuerda que no se quiere linter en vivo"*. Decision recorded, with what it removed: **no live linter, no post-settle lint update, one settle after every dimension's compile→lint sequence.** Consequences applied here: S1's earlier mechanism (job settles BEFORE the lint; findings arrive as a post-settle update) is REMOVED; the absent→incomplete-over-post-settle-records invariant is WITHDRAWN and recorded as withdrawn (S1.a, S3.1) so it is not restored later as an improvement; the per-dimension lint states become JOB STEPS visible during the run (`pendiente` → `running` → `complete`, or `no-ejecutado` on skip), named and never a zero; findings keep landing at settle with their meanings and reconciliation unchanged, so the settle-time lint suites are PRESERVE pins and **not** rewritten (Tr4's cost states the zero). "Aún no llegó" is still never drawn as "no corrió": a pending step carries no numbers at all.

**L6** — Phase 1 decisions, with the rejected alternative for each:

- **Where the per-dimension lint step lives.** `lint.steps[k]`, a new live member, NOT a member of `lint.byDimension[k]`. Rejected alternative: putting the step inside `byDimension[k]` beside the counts. It would make a mid-flight record carry `{ step: "pendiente", findingCount: 0 }` — the provisional zero S2 forbids, in the very object the counts are read from. A separate member that carries no counts makes the forbidden reading unrepresentable.
- **`found-nothing` is not a status literal.** It is the READING of `steps[k] === "complete"` + `measurement === "complete"` + `findingCount === 0`. Rejected alternative: a fourth status literal. `measurement` already owns "are these counts a measurement", and two vocabularies for one question is the defect `not-run` was shaped to remove (S2.a).
- **`compile.dimensions[k]` carries `state` (the existing `CompileDimensionState` shape) plus `counts`.** Rejected alternative: a flatter per-dimension object re-declaring `status`/`stage`/timings. The existing shape is already declared, documented and read by clients of the half; reusing it means Tr1/Tr2 WRITE a declared member instead of minting a second vocabulary for the same facts.
- **Tr3's RED is a live snapshot, taken inside a dimension's own post-compile step.** Rejected alternative: asserting the settled record alone. A settled record cannot distinguish "the step existed and went `pendiente` → `complete`" from "the step appeared `complete` at the end", which is exactly the anti-vacuity S3.2 asks for.
- **Preserve instead of rewrite.** Because the correction keeps findings at settle, no existing suite is edited: the six suites listed in Tr4 keep every assertion, and the score this change owes them is zero. Rejected alternative: rewriting them to a new settle story — the cost the earlier shape carried and this one does not.

**L7** — Phase 1's slice boundary, recorded because the delivery notice measured it: **404 authored changed lines in one commit (`dc82b732`) on `feat/per-dimension-compile-lint`**, against the ~400-line work-unit slice. It is ONE deliverable by construction — a document plus the RED suite that holds it — and splitting it would leave the REDs without their declared shape or the shape without its anti-vacuity. The boundary for Phase 2 is therefore stated here: **Tr1 and Tr2 may share one commit** (they write one object: the per-dimension compile entry), **Tr3 and Tr4 must not** (Tr3 moves the lint invocation in the coordinator; Tr4 changes when the settle may be written), and **Tr5 and Tr6 get their own commits** because each adds wire vocabulary a reader of the other does not need. No feature work has started.

**L8** — Manager's Chief ruling, recorded so neither gap is re-litigated inside implementation: **gap (a)** — S4's "A's mixed state is MANDATORY" was a rule without its reason, so the scenario it answers (a job SETTLED with documents written and NO KG graph) is now written beside it, and S4 can no longer read as ceremony. **gap (b)** — the KG-compile failure of a settled job is DECIDED here, by the Chief: it is DERIVED from `ingest.status` + `compile.status` + `compile.dimensions.kg.state.status` + `lint.steps.kg`, it is documented and tested, and it adds NO wire field — `partially_failed`-style statuses are PROHIBITED. Neither gap is left for the implementer to choose.

The render-side pin of this derivation belongs to AgentDocumentor (assigned via peer message, 2026-12-01).

**L9** — 2026-12-01, the D1 amendment, recorded as an AMENDMENT and not as the original text. **What changed:** Tr3's cost line said the lint invocation "moves to that dimension's own compile end inside `ingestDimensions`", which is only true for the KG — the wiki's compile phase does not run there. The Chief's ruling (D1 = option 1) decided the wiki half explicitly: the dimension STOPS invoking the corpus walk, the job runner invokes it AFTER page generation, and the outcome joins the SINGLE settle (`services/ingest/jobs/compile-half.ts`, `lintWikiAfterCompile`). **Why:** the walk used to run from the ingest transaction's `afterCommit`, which is BEFORE the compile, so the pages the compile produced never reached their own linter — exactly the defect S0 names ("los lints se dan antes de que la compilación corra"). **What moved with it:** `planProjections` no longer takes an injected `CorpusLintRunner`; `AfterCommitHooks` is gone; `IngestJob.lint` is now `JobLintSteps | JobLintState`, because a LIVE run carries steps and no counts (S2 forbids a provisional zero, so the counts cannot exist before the settle); the job's single settle moved after the compile (`settleAfterSequence`). **What it cost that the estimate did not cover, measured:** five test cases in two suites re-based (`ingest-job-dimensions`: the corpus walk now records a row and its findings, so those pins reconcile instead of comparing to the classifier alone, and `stub.counted.afterIngest` freezes the transaction count at the compile boundary; `lint-run-reconciliation`: on the row authority the walk reads the ROW corpus, which that fixture's handle does not supply, so its corpus door measures 0 and the sum/bucket pin moved from 5/5 to 1/1), plus `corpus-lint-after-commit.test.ts` deleted because the seam it drove no longer exists — its properties (throw, budget, value-less rejection) are covered at the runner level in `corpus-lint.test.ts`. The doc's "0 tests rewritten" was therefore true of the six REDs and false of these five pins; stated here rather than quietly absorbed. **RED that bites the order (D1:iv):** `test/services/ingest-job-per-dimension-steps.test.ts`, "D1 — the wiki's lint runs AFTER the wiki's compile", fails if the walk finishes before that dimension's compile ends.

**L10** — 2026-12-01, the round's central finding, recorded VERBATIM because it is why Phase 2 stopped before writing code:

> **FINDING — the KG has no compile phase, and the approved D2 spec assumed one that does not exist.** The KG's work on an ingest is (a) its graph write, inside the ingest transaction, and (b) a post-commit step that is lint-shaped, not compile-shaped: the semantic assessment. That is why D2 stopped before writing code: there is no KG compile to wrap, and the four-fact shape (`ingest: succeeded` + KG compile `failed`) is UNREPRESENTABLE until a real KG compile phase exists. No reader and no implementer may build on the assumption that a KG compile exists. (Option 1 — re-badging the assessment as a compile — was REJECTED by the Chief: re-badging a lint step as a compile is a name pretending to be structure, and it would move the verdict-feeding step behind a transaction boundary.) The representability of the four-fact shape is PENDING the human's choice: close on the rollback state (option 3, zero code) or build the real phase (option 2, new scope with its own fine spec).

The finding also sits beside the rule it invalidates (`S5.a`), so a reader who lands on the derivation cannot take it for a shape the record can already express. **Boundary of this entry:** it records the finding and the pending choice, nothing more. It does NOT register A as deferred or closed — that is CONDITIONAL on the human's choice (option 3) and the Chief rules it then.

