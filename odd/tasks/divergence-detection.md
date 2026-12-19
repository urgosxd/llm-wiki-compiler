# divergence-detection

Branch: `fix/divergence-detection` off `main` @ `eb12a403`. Scope: close gap **U1 — divergence detection**; no push, no primary checkout / `main`, never `test-wiki-agent`, `pairs/llmwiki-agentdoc`, `AgentDocumentor`, `evidence/`.

## Specs

S1. Verbatim, assignment scope: "Close gap **U1 — divergence detection** on `main` @ `eb12a403`. New branch off `eb12a403` in your own worktree. **No push. Do not touch the primary checkout / `main`.** Never touch `test-wiki-agent` (`5322f43`), `pairs/llmwiki-agentdoc`, `AgentDocumentor`, `evidence/`."

S2. Verbatim, measured evidence: "In the testenv corpus run with the real vendor, **C2 produced two divergent pairs** (same subject + predicate, different object: `promotion IS_A "change of role and remuneration band"` vs `promotion IS_A "change of remuneration band"`) **and the guards left them open**: verdict `insufficient_information`, confidence 0.71 / 0.38, band `none`, **0 findings**. **The vendor did NOT return `partial_conflict` — P1 was never exercised.**"

S3. Verbatim, diagnosis requirement: "Find out, with exact `path:line`, **why P1's state and question produced `insufficient_information` from the model on this real case**." Checks: "does the request state carry `predicateCardinality` for this pair, and does it say `single_valued`? Is the predicate (e.g. `IS_A`) declared in `exclusivePredicates`/`multiValuedPredicates`? **`LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES` is empty by default and unmapped** — is that why the state says `unknown`?"; "does the question (`core/semantic/questions.ts`) offer `partial_conflict` as a choice — and is `partial_conflict` reachable from the model's answer schema?"; "did the extraction emit the predicate/state P1 expects (polarity/modality/predicate present, object distinct)?"; "does the assessment funnel (`core/semantic/assess.ts`, `reconcile`) turn a model answer into `insufficient_information`?" And: "**Report the causal chain in one line each with the line numbers; do not guess.**"

S4. Verbatim, fix requirement: "Make a real divergence like C2 **at least reportable** — `partial_conflict`, band `moderate`/`warning`, **never HIGH** — **without breaking C1/C3 (which must stay HIGH) nor C4/C5 (which must stay nothing)**. Look at what the diagnosis points to: the cardinality the state declares, the question's offered choices, the reconcile funnel, the guards' open arm for distinct objects. Keep it minimal and honest (the owner's rules: widen the criterion never narrow it; the band clamp already exists; `partial_conflict` never claims a direct contradiction)."

S5. Verbatim, tests and billed verification: "Deterministic tests first (RED first, then GREEN), each asserting every observable effect, plus that a rejected input changes nothing."; "Billed verification: **at most 20 calls total** (e.g., authored C1+C2 = 2 `decide()` and/or extraction of the C2 pair ≈ 8-10). **If you need more, STOP and ask for an exact number — do not spend past 20.** Record the count by family (extraction vs decide). Credentials: read once by the process that runs the probe, **never print them, never commit, artifacts mode 600 in `/tmp`**; zero credential value ever echoed."

S6. Verbatim, gates and limits: "TDD; repo limits (400-line files, 40-line functions/tests); `tsc --noEmit`, `typecheck:kg`, `typecheck:foundation`, `build`, `lint` (base red: same 10 violations in 7 untouched files), `FALLOW_BASE=eb12a403 fallow:kg` 0 introduced, `test/no-generic-graph-mutation.test.ts` green; update docs whose contract changes. Commit with Conventional messages. **No `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge`.** Report: branch + SHAs, the diagnosis with lines, the fix, RED→GREEN numbers, **the billed-call tally by family**, gate results, FAILED/SKIPPED/UNPROVEN. `Risk: item N (reason)`."

S7. Verbatim, cardinality/extraction report: "Report whether C2 needs different extraction or a `predicateCardinality` that is not computed today."

## Tasks

| T# | Spec | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1-S3 | gentle-ai-worker | done | pending close-out |
| T2 | S4, S7 | gentle-ai-worker | done | pending close-out |
| T3 | S5 | gentle-ai-worker | pending | pending close-out |
| T4 | S6 | gentle-ai-worker | pending | pending close-out |

## Log

L1. Verbatim Manager assignment:

```text
Close gap **U1 — divergence detection** on `main` @ `eb12a403`. New branch off `eb12a403` in your own worktree. **No push. Do not touch the primary checkout / `main`.** Never touch `test-wiki-agent` (`5322f43`), `pairs/llmwiki-agentdoc`, `AgentDocumentor`, `evidence/`.

## The measured evidence (from the real-vendor corpus run on eb12a403)

In the testenv corpus run with the real vendor, **C2 produced two divergent pairs** (same subject + predicate, different object: `promotion IS_A "change of role and remuneration band"` vs `promotion IS_A "change of remuneration band"`) **and the guards left them open**: verdict `insufficient_information`, confidence 0.71 / 0.38, band `none`, **0 findings**. **The vendor did NOT return `partial_conflict` — P1 was never exercised.**

## (a) Diagnose WHY

Find out, with exact `path:line`, **why P1's state and question produced `insufficient_information` from the model on this real case**. Concretely check:
- does the request state carry `predicateCardinality` for this pair, and does it say `single_valued`? Is the predicate (e.g. `IS_A`) declared in `exclusivePredicates`/`multiValuedPredicates`? **`LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES` is empty by default and unmapped** — is that why the state says `unknown`?
- does the question (`core/semantic/questions.ts`) offer `partial_conflict` as a choice — and is `partial_conflict` reachable from the model's answer schema?
- did the extraction emit the predicate/state P1 expects (polarity/modality/predicate present, object distinct)?
- does the assessment funnel (`core/semantic/assess.ts`, `reconcile`) turn a model answer into `insufficient_information`?

**Report the causal chain in one line each with the line numbers; do not guess.**

## (b) Fix conservatively

Make a real divergence like C2 **at least reportable** — `partial_conflict`, band `moderate`/`warning`, **never HIGH** — **without breaking C1/C3 (which must stay HIGH) nor C4/C5 (which must stay nothing)**. Look at what the diagnosis points to: the cardinality the state declares, the question's offered choices, the reconcile funnel, the guards' open arm for distinct objects. Keep it minimal and honest (the owner's rules: widen the criterion never narrow it; the band clamp already exists; `partial_conflict` never claims a direct contradiction).

## (c) Tests and billed verification — HARD BUDGET ≤ 20 vendor calls for the whole unit

- Deterministic tests first (RED first, then GREEN), each asserting every observable effect, plus that a rejected input changes nothing.
- Billed verification: **at most 20 calls total** (e.g., authored C1+C2 = 2 `decide()` and/or extraction of the C2 pair ≈ 8-10). **If you need more, STOP and ask for an exact number — do not spend past 20.** Record the count by family (extraction vs decide). Credentials: read once by the process that runs the probe, **never print them, never commit, artifacts mode 600 in `/tmp`**; zero credential value ever echoed. The probe's corpus and `EXPECTED.md` are at `/tmp/llmwiki-contradiction-corpus-probe/` (it may be gone after a reboot — regenerate it if so and say so).
- Report whether C2 needs different extraction or a `predicateCardinality` that is not computed today.

## Gates and limits

TDD; repo limits (400-line files, 40-line functions/tests); `tsc --noEmit`, `typecheck:kg`, `typecheck:foundation`, `build`, `lint` (base red: same 10 violations in 7 untouched files), `FALLOW_BASE=eb12a403 fallow:kg` 0 introduced, `test/no-generic-graph-mutation.test.ts` green; update docs whose contract changes. Commit with Conventional messages. **No `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge`.** Report: branch + SHAs, the diagnosis with lines, the fix, RED→GREEN numbers, **the billed-call tally by family**, gate results, FAILED/SKIPPED/UNPROVEN. `Risk: item N (reason)`.
```

L2. Diagnosis — causal chain for measured C2 (evidence quoted by read-only inspection on eb12a403):

- `packages/llmwiki-kg/ts/src/core/contradiction/engine-config.ts:158` + `readStringList:135-143`: `LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES` unset ⇒ `exclusivePredicates: []`; no multi-valued env var exists (`packages/llmwiki-kg/ts/src/core/contradiction/evaluate.ts:412-414`, `multiValuedPredicates ?? []` at :464), so `IS_A` is in neither list.
- `packages/llmwiki-kg/ts/src/core/semantic/questions.ts:243-253` `predicateCardinalityOf`: predicate equal (`IS_A`), in neither list ⇒ returns `"unknown"` (:252).
- `questions.ts:307-315` `buildSemanticConflictRequest` → `renderState` (:269-282, JSON state at :276-281) carries `predicateCardinality: "unknown"`.
- `questions.ts:125-126` `CLASSIFICATION_CRITERIA.partial_conflict`: under `unknown` cardinality it demands the objects "themselves be mutually exclusive definitions, not merely different"; C2's objects are merely different, so the criterion rules `partial_conflict` out. `questions.ts:115-116` `compatible` says different objectIds under one subject+predicate are compatible "unless something asserts that only one may hold" — and nothing asserts it here. `questions.ts:127-128` `insufficient_information` then fits "a field it depends on is missing".
- `partial_conflict` IS offered and reachable: criteria key `questions.ts:125`; `assess.ts:145-153` `CLASSIFICATION_ARMS` includes `partial_conflict: true`; answer validated `assess.ts:339-344`; Jev wire schema `packages/llmwiki-kg/ts/src/core/jev/types.ts:103-111`. The schema is not the blocker; the criterion wording is.
- `packages/llmwiki-kg/ts/src/core/semantic/guards.ts:460-463` (same subject+predicate, both objects named, distinct) and :473-481: unknown cardinality returns `{ kind: "open", excluded: EXCLUSIVE_PREDICATE_EXCLUSIONS, basis: "unsettled" }` (:480), exclusions `["compatible","equivalent"]` (:430-433). The pair is asked; the guard does not close it.
- `packages/llmwiki-kg/ts/src/core/semantic/assess.ts:323-326` `reconcile`: guard open ⇒ `guards.excluded.includes(modelChoice) ? "insufficient_information" : modelChoice`. A model `compatible`/`equivalent` becomes `insufficient_information`; a model `partial_conflict` would survive as `partial_conflict`. The funnel does not discard `partial_conflict`; it redirects the excluded arms.
- `assess.ts:395-429`: classification = reconcile (:405); `clampBandFor` (:406, :300-308) caps `partial_conflict` at `moderate`; confidence = chosen answer's confidence (:411). Observed `insufficient_information`/`band none` follows from the criteria wording plus the guard exclusions (raw model answer was not recorded in the measured evidence; both `insufficient_information` directly and `compatible`→reconcile lead to the same verdict).
- `packages/llmwiki-kg/ts/src/core/contradiction/severity.ts:157-169` `keepsFinding`: anything not `direct_contradiction` and not `partial_conflict` returns false (:164) ⇒ 0 findings; `partial_conflict` requires `confidence >= PARTIAL_CONFLICT_MIN_REPORTED_CONFIDENCE = 0.7` (:101, :166) and `isBandBelowSevere` (:138-141, :167). `gateBySeverity` (`evaluate.ts:316-329`) records `keptFindings`/`droppedFindings`.
- C1/C3 stay HIGH: `direct_contradiction` is guard-decided via opposed polarity (`guards.ts:490-492`), not the criteria text. C4/C5 stay nothing: no same-subject+predicate distinct-object pair reaches the classifier.
- Extraction: the measured run reached the classifier with predicate `IS_A`, distinct objects and polarity/modality present (the pair was assessed), so C2 needs no extraction change; the missing piece is a computed cardinality (`unknown` because both predicate lists are empty by default) and criteria wording that turns `unknown` into "not this arm".

L3. T1 closed by writing odd/tasks/divergence-detection.md with Specs S1-S7, Tasks T1-T4, Log L1 (assignment verbatim) and L2 (diagnosis with path:line). Commit: pending close-out.

L4. T2 closed (S4, S7). Slice boundary: classification criteria wording in `packages/llmwiki-kg/ts/src/core/semantic/questions.ts` (`CLASSIFICATION_CRITERIA.partial_conflict` widened for `unknown` cardinality — distinct objectIds on one subjectId+predicate that name different values or definitions are this arm and never a direct_contradiction, `single_valued` divergence arm and `multi_valued` exclusion unchanged — and `CLASSIFICATION_CRITERIA.compatible` scope-aligned: different subjectIds/predicates, `multi_valued` distinct objects, possible-vs-negated-required kept; the unsupported "unless something asserts that only one may hold" clause replaced by the `single_valued`/`unknown` → `partial_conflict` routing) plus its tests in `questions.test.ts` only. RED (before editing questions.ts): `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/semantic/questions.test.ts` → 2 failed / 9 passed, failing `buildSemanticConflictRequest: classification criteria scope (S4) > admits distinct values of one predicate as partial_conflict under unknown cardinality` and `... > scopes compatible away from the distinct-object collision and keeps its true cases`. GREEN: same command → 11 passed (11). Focused suites `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/semantic packages/llmwiki-kg/ts/src/core/contradiction packages/llmwiki-kg/ts/src/core/lint/semantic-contradiction.test.ts` → 29 files / 224 tests passed. Gates: `tsc --noEmit` 0, `typecheck:kg` 0 (811 files, 0 diagnostics), `typecheck:foundation` 0, `build` 0, `lint` 1 (base red: same 10 violations in 7 untouched files, none in the two edited files), `FALLOW_BASE=eb12a403 fallow:kg` 0 (0 introduced), `test/no-generic-graph-mutation.test.ts` 15 passed. S7 answer: C2 needs NO different extraction — the measured run reached the classifier with predicate `IS_A`, distinct objectIds and polarity/modality present; `predicateCardinality` IS computed (`questions.ts` `predicateCardinalityOf`) and yields `unknown` because both declaration lists default empty and `functional-relation-types.ts:73` is empty by human ruling; no mapping added. Convention: mandatory skill `/home/urgosxd/.agents/skills/typesafe-ai/SKILL.md` loaded; no `docs/` edit required; `guards.ts`, `assess.ts`, `severity.ts`, `engine-config.ts`, `functional-relation-types.ts`, env defaults, threshold and band clamp untouched; no new exports. Commit: pending close-out.

L5. T3 probe attempt on verified head `d296fd8c` (branch `fix/divergence-detection`, `git status --short` empty): `corepack pnpm run build` exit 0 (dist matches HEAD; the T2 criteria wording is present in the built `dist/index.js`). Probe written at `/tmp/divergence-probe-t3/run-probe.mjs` (mode 600, dir 700), importing only this worktree: `contradictionRuntime` from `src/core/lint/contradiction-runtime.ts`, `assessSemanticConflict` from `src/core/semantic/assess.ts`, `keepsFinding` from `src/core/contradiction/severity.ts`, `buildSemanticConflictRequest` from `src/core/semantic/questions.ts` — module origin recorded in the result JSON, because the task's named `packages/llmwiki-kg/ts/dist/**` paths do not exist in this worktree (`@repo/kg` publishes raw TS and the root build emits only the bundled `dist/index.js`, which does not export these internals). Authored C1 (`RN-06`/`requires`/`approver identifier`, positive vs negative) and C2 (`promotion`/`IS_A`/`change of role and remuneration band` vs `change of remuneration band`, both positive) with `exclusivePredicates: []` and `multiValuedPredicates: []`; decide-recorder refuses any call past `MAX_DECISIONS = 2`. Pre-call assertion observed, zero calls: `predicateCardinality` renders `unknown` for C1 and C2 (state 1028 and 1061 chars) — S7 confirmation: no extraction change needed; cardinality is computed and unknown by default. Billed step NOT_RUN (exit 2): `TYPESAFE_API_KEY` absent from the worker process environment and `LLMWIKI_CONTRADICTION_ENGINE` unset; no credential value read, printed or written. Call tally by family: decide=0, extraction=0, total=0. Result JSON `/tmp/divergence-probe-t3/result.json` mode 600 (status `NOT_RUN`, sanitized). C1/C2 observed values and C3/C4/C5 NOT_ASSESSED remain unmeasured; T3 stays pending until the same script runs with `LLMWIKI_CONTRADICTION_ENGINE=1` and a credential present in the process env: `node --import tsx /tmp/divergence-probe-t3/run-probe.mjs --confirm-billing`. Commit: pending close-out.
