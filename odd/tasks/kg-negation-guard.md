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
| T2 | S1, S2, S3 | gentle-ai-worker | pending | pending close-out | — |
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
