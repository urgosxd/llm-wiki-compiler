# kg-negation-guard

Assignment A1: make claim force EXPLICIT in the KG extraction prompt and schema. Branch fix/kg-negation-guard-a1, base main @ 245291ef6ae19938a0429a271e08581877a6458e.

## Specs

S1. Make claim force **explicit** in the KG `Relation` schema (both strict and open): `polarity` and `modality` **required, no `null`** (existing enums). Update the prompt (`core/graph-prompt.ts` `ABSENCE_CLAUSE` ~:440-445 and the strict (~:448) / open (~:627) interpolations) to instruct: explicit negation → `polarity: "negative"` (with the modality the enum requires); plain assertion without hedge → `positive` + `asserted`; remove the null path from schema and prompt. If the model omits or half-invalidates force, keep the existing behaviour (`claimForceOf` → `UnadmittedForceError`, `readTriplet` drops the triplet) — **invent no coercion**.

S2. **Backward compat**: do NOT change `storedForceOf(null,null)=STATED_FORCE` nor `claim-force.ts` (old null/null rows keep reading the same); no migration; do not touch served DTOs / payload pins / consumer / `SemanticClassification` nor the prose A1; `replace-extraction.ts` reconciliation stays the same (negative counts as support).

S3. Update fixtures/pins/tests that today assert `null` (e.g. `graph-prompt-absence.test.ts`, strict/open schema tests, prompt docs) and ADD tests: (a) schema has no `null` in `polarity`/`modality` (strict and open), (b) prompt carries the new rule, (c) parse still rejects a missing force as today. State the limitation explicitly in docs/ODD: the model may still mislabel a negation as positive (there is no lexical verifier); this removes the silent default, not LLM fallibility.

S4. ODD `odd/tasks/kg-negation-guard.md` on the branch (S# quoting this scope verbatim; Tasks table; Log with L1 verbatim). TDD: one RED test per rule, then GREEN, then refactor with focused checks. Gates: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests`, `lint`, `fallow:ci`, `build`; full suite with **parity vs `245291ef`** (base measured: 1511 files / 4 skipped, 10930 tests / 5 skipped, 0 failed). **Independent verifier (Risk item 3**: prompt/schema of extraction is a shared contract). Work-unit commits (~400 authored lines, tests+docs with behaviour, Conventional Commits); record each task's commit in the feature doc.

Closure limitation to state in S3 evidence and in Log: the model may still mislabel a negation as positive (there is no lexical verifier); this removes the silent default, not LLM fallibility.

## Tasks

| T# | Spec | Route | Status | Commit | Evidence |
| --- | --- | --- | --- | --- | --- |
| T1 | S4 | gentle-ai-worker | done | pending close-out | Created this feature document (Specs S1-S4, Tasks, Log L1); observed: file exists, readback verified. |
| T2 | S1, S2, S3 | gentle-ai-worker | done | pending close-out | S1-S3 implemented and verified: RED observed for rules (a)/(b) before implementation; focused 8-file run 121 passed + new `kg-negation-guard-probe.test.ts` 6/6 passed; `tsc --noEmit` exit 0; `typecheck:foundation` exit 0; `typecheck:kg` 0 diagnostics; `fallow:ci` pass vs `245291ef`; `build` exit 0; full suite 1511 files / 10936 passed / 5 skipped / 0 failed. Two pre-existing gate failures (`typecheck:tests` exit 1, `lint` exit 1 with 9 findings in untouched files) confirmed identical at base `245291ef` by the independent verifier (PASS, no blockers). See L3-L4. |
| T3 | S1-S4 | gentle-ai-verify | pending | pending close-out | — |
| T4 | S4 | gentle-ai-worker | pending | pending close-out | — |

Risk line for T2: Risk: item 3 (the prompt/schema of KG extraction is a shared contract consumed by both strict and open extraction paths).

## Log

L1 (user assignment, verbatim):

````text
Project assignment for branch fix/kg-negation-guard-a1:

# Assignment — implement A1 (KG negation guard): make claim force EXPLICIT in KG prompt/schema

Repo `llm-wiki-compiler`. Base `main` @ `245291ef6ae19938a0429a271e08581877a6458e`. Branch `fix/kg-negation-guard-a1` (fresh unit: the previous Lead on `fix/kg-negation-guard` delivered only a read-only recon and its session became unrecoverable — 3 recovery attempts timed out; nothing was implemented, no ODD, no commits). **NO PUSH**; merge over rebase at integration.

DECISION (approved by the Chief): the bug is that `storedForceOf(null,null)` is read downstream as `STATED_FORCE` (positive/asserted), so "no aplica a CU-08" can become a positive edge. A1 removes the silent default (null) from the schema/prompt; it does not remove LLM fallibility.

## Scope (exact)
1. Make claim force **explicit** in the KG `Relation` schema (both strict and open): `polarity` and `modality` **required, no `null`** (existing enums). Update the prompt (`core/graph-prompt.ts` `ABSENCE_CLAUSE` ~:440-445 and the strict (~:448) / open (~:627) interpolations) to instruct: explicit negation → `polarity: "negative"` (with the modality the enum requires); plain assertion without hedge → `positive` + `asserted`; remove the null path from schema and prompt. If the model omits or half-invalidates force, keep the existing behaviour (`claimForceOf` → `UnadmittedForceError`, `readTriplet` drops the triplet) — **invent no coercion**.
2. **Backward compat**: do NOT change `storedForceOf(null,null)=STATED_FORCE` nor `claim-force.ts` (old null/null rows keep reading the same); no migration; do not touch served DTOs / payload pins / consumer / `SemanticClassification` nor the prose A1; `replace-extraction.ts` reconciliation stays the same (negative counts as support).
3. Update fixtures/pins/tests that today assert `null` (e.g. `graph-prompt-absence.test.ts`, strict/open schema tests, prompt docs) and ADD tests: (a) schema has no `null` in `polarity`/`modality` (strict and open), (b) prompt carries the new rule, (c) parse still rejects a missing force as today. State the limitation explicitly in docs/ODD: the model may still mislabel a negation as positive (there is no lexical verifier); this removes the silent default, not LLM fallibility.
4. ODD `odd/tasks/kg-negation-guard.md` on the branch (S# quoting this scope verbatim; Tasks table; Log with L1 verbatim). TDD: one RED test per rule, then GREEN, then refactor with focused checks. Gates: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests`, `lint`, `fallow:ci`, `build`; full suite with **parity vs `245291ef`** (base measured: 1511 files / 4 skipped, 10930 tests / 5 skipped, 0 failed). **Independent verifier (Risk item 3**: prompt/schema of extraction is a shared contract). Work-unit commits (~400 authored lines, tests+docs with behaviour, Conventional Commits); record each task's commit in the feature doc.

## Recon already established (K = packages/llmwiki-kg/ts/src) — verify by SYMBOL; STOP and report if a symbol is absent or behaviour differs
- Prompt/schema: `core/graph-prompt.ts:440-445` `ABSENCE_CLAUSE` (explicit denial → `polarity: "negative"`; text without force → null/null), interpolated strict :448 / open :627; `Relation` schema with nullable enums :365-373; `buildOpenToolSchema` :250-279 already preserves polarity/modality.
- Parse: `core/graph-parse.ts:185-227`; `claimForceOf` (`core/claim-force.ts:113-137`) → `undefined` when both missing, `UnadmittedForceError` when half/invalid vocabulary; `readTriplet` drops the triplet. `Triplet` (`graph-parse.ts:167`) carries no sentence evidence/span.
- Admission: `core/ontology.ts:628-666` types/domain-range only; `open-admission.ts:218-237,262-283` no force check; `relationship-edge-slot.ts:71-79` writes nulls; `graph-extraction.ts:506-514` omits absent force → null/null row.
- Downstream: `claim-force.ts:64,153-159` `storedForceOf(null,null)=STATED_FORCE`, consumed by `contradiction/normalize.ts:82-83` and `doctrine-collapse.ts:142-152`; guards only for findings; reconciliation includes polarity/modality (`replace-extraction.ts:103-108`). No lexical negation detector exists in source.
- Tests pinning today's null behaviour include `core/graph-prompt-absence.test.ts`, `claim-force.test.ts`, `claim-check.test.ts`.

Report at close: HEAD/commits, gates + suite counts vs base, verifier verdict, UNPROVEN/FAILED, and confirmation that `claim-force.ts`/`storedForceOf` stayed untouched.
````

L2: T1 created the feature document with Specs S1-S4 quoted verbatim from the assignment scope, the Tasks table above, and L1.

L3 (T2 work unit, S1-S3; slice boundary: `packages/llmwiki-kg/ts/src/core/graph-prompt.ts`, `extraction-prompt.fixture.ts`, `graph-prompt-absence.test.ts`, `prompt-guidance.test.ts`, `open-prompt-guidance.test.ts`, and `packages/llmwiki-kg/odd/findings/aks-spec-conformance.md`):

- T2 (S1, S2, S3) implemented: `KG_TOOL` Relation `polarity`/`modality` are required non-nullable strings over the existing enums in both strict and open schemas (strict-mode invariants kept: `required === Object.keys(properties)`, `additionalProperties: false`); schema descriptions and `ForceField`/`ToolSchema`/`ABSENCE_CLAUSE` JSDoc rewritten with no null instruction; `ABSENCE_CLAUSE` and both strict/open prompts now state explicit denial -> `polarity: "negative"` + one admitted modality (`asserted`|`possible`|`required`|`prohibited`), plain assertion without hedge -> `positive` + `asserted`, any admitted pair accepted, null path removed; all byte pins rewritten (not relaxed); `graph-prompt-absence.test.ts` nullable block inverted and legacy null tolerance kept as LEGACY TOLERANCE; findings §2d updated. No coercion added; `claim-force.ts` (`storedForceOf`), `graph-parse.ts`, `open-admission.ts`, DTOs, payload pins and served wire nullability untouched. T2 left pending with `status: partial` because required gates `corepack pnpm run typecheck:tests` (1 diagnostic in `packages/wiki/src/ingest/web-error-redaction.test.ts`, viewer-graph baseline drift) and `corepack pnpm run lint` (9 pre-existing max-lines/function findings in untouched files) fail; no allowed edit surface covers them. No commit made (`Commit: pending close-out`).
- Limitation (verbatim): the model may still mislabel a negation as positive (there is no lexical verifier); this removes the silent default, not LLM fallibility.
- Convention: OpenAI strict-mode invariants hold on every object (`required === Object.keys(properties)`, `additionalProperties: false`) in both strict and open schemas.
- Convention: prompt byte pins are rewritten to the new bytes, never deleted or relaxed with `toMatchObject`.
- Convention: served wire nullability (DTOs, `docs/mcp-payload-pins.md`) and `storedForceOf(null,null)=STATED_FORCE` stay untouched; old null/null rows read the same.
- Convention: no coercion in parse/admission; both-missing force still parses with no force, half-stated or unadmitted force still drops the triplet.
- Lead decision on user-facing docs: no published Mintlify page changes (extraction prompt is internal compilation detail); `docs/ingest-api-contract.md` §6.1 and `docs/configuration/stack-ontology.mdx` stay true; `docs/mcp-payload-pins.md` documents served wire nullability and must not be edited.
- files_changed:
  - `packages/llmwiki-kg/ts/src/core/graph-prompt.ts`: non-nullable required force fields, rewritten descriptions/JSDoc, explicit-force `ABSENCE_CLAUSE`.
  - `packages/llmwiki-kg/ts/src/core/extraction-prompt.fixture.ts`: strict prompt byte pin rewritten.
  - `packages/llmwiki-kg/ts/src/core/graph-prompt-absence.test.ts`: rules (a)(b)(c) tests added, nullable block inverted, legacy tolerance kept.
  - `packages/llmwiki-kg/ts/src/core/prompt-guidance.test.ts`: pre-guidance strict prompt byte pin rewritten.
  - `packages/llmwiki-kg/ts/src/core/open-prompt-guidance.test.ts`: two open prompt byte pins rewritten.
  - `packages/llmwiki-kg/odd/findings/aks-spec-conformance.md`: §2d rewritten with new clause, symbols/line refs, history, limitation and costs.
  - `odd/tasks/kg-negation-guard.md`: T2 row evidence and this L3 entry only.

L4 (T2 close-out correction): The independent verifier (Risk item 3 gate) returned **PASS with no blockers** and confirmed the two failing gates reported in L3 (`typecheck:tests` exit 1, `lint` exit 1 with 9 findings in 6 untouched files) fail identically at base `245291ef` with every offending path absent from the diff, so they are accepted pre-existing failures, not blockers. Added the verifier-authored regression probe file `packages/llmwiki-kg/ts/src/core/kg-negation-guard-probe.test.ts` (S1 strict-mode invariants on every schema object + all four prompt renders carry the explicit-force rule with no `null` path; S2 `storedForceOf(null, null)` stays `STATED_FORCE`); observed 1 file / 6 tests passed, focused 8-file run 121 passed, and `corepack pnpm run lint` adds zero findings in the new file (same 9 pre-existing findings in untouched files). This correction reconciles L3's `partial` status to `done`: verifier full suite 1511 files / 10936 passed / 5 skipped / 0 failed; `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg` (0 diagnostics), `fallow:ci` vs `245291ef`, and `build` exit 0. No commit made (`Commit: pending close-out`); L1-L3 unchanged.
