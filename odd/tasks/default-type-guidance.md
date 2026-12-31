# default-type-guidance — default entity-type descriptions/guidance must reach ontologies that declare no descriptions

Branch: `fix/default-type-guidance` · Base: `main` @ `962f8d77b3866ac4e0fb0e31d5f6c77ed0f03fef`
Default entity-type descriptions/guidance must reach ontologies that declare no descriptions: `withDefaultVocabulary` must also merge the default descriptions for the default types when the declared ontology is silent, without overwriting a declared description and without breaking custom types.

## Specs

S1. (verbatim): "**Implement**: `withDefaultVocabulary` must ALSO merge the default descriptions/guidance for the default types when the declared ontology brings no description for that type — **without overwriting a declared description** and **without breaking custom types** (custom types untouched; default types get guidance only when the declaration is silent)."

S2. (verbatim): "**Tests (TDD, RED per rule)**: (a) a legacy ontology with no descriptions gains the default guidance and the rendered prompt contains `typeGuidance` for those types; (b) a declared description prevails over the default; (c) custom types stay intact; (d) a per-type check that a silent type gets guidance while a declared one keeps its own text."

S3. Docs/pins (verbatim): "Docs/pins if the change touches them (e.g. ontology docs / prompt pins). If it changes a served DTO/payload pin → **Risk item 3** + independent verifier."

S4. Gates and full suite parity (verbatim):

```
Gates: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests`, `lint`, `FALLOW_BASE=962f8d77b3866ac4e0fb0e31d5f6c77ed0f03fef fallow:ci`, `fallow:kg`, `build` (prove any failure identical at pristine base).
FULL suite once (gate of record `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`) with parity vs `962f8d77b3866ac4e0fb0e31d5f6c77ed0f03fef`: base measured = **1555 files / 4 skipped · 11214 tests / 5 skipped · 0 failed**; report counts/delta. If exit 1 on the documented `[vitest-worker] Timeout calling "onTaskUpdate"` with zero failing tests → record counts/duration and classify UNPROVEN-CLEAN.
```

S5. (verbatim): "If the real mechanism differs from the prod report (e.g. the field name, or guidance is rendered elsewhere), STOP and report the discrepancy + options before implementing a wrong fix."

S6. (verbatim): "CONTINUACIÓN B — ajuste de alcance del humano: "solo haz fix y yo probaré" → `fix/default-type-guidance` es LO ÚNICO que se implementa (nada de prod, nada de chunk-section-context)." and "**NO PUSH.**"

## Tasks

| Task | Spec | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1, S2 (implement default-description merge in `withDefaultVocabulary` with TDD tests (a)-(d) and any docs/pins the change requires) | gentle-ai-worker | done | pending close-out |
| T2 | S4 (final verification: gates, full suite parity vs base, independent verifier, close-out record) | gentle-ai-verify | pending | pending close-out |

## Log

L1 (Manager assignment on branch `fix/default-type-guidance`, base `962f8d77b3866ac4e0fb0e31d5f6c77ed0f03fef`, verbatim):

```
Project assignment for branch fix/default-type-guidance:

# Assignment — `fix/default-type-guidance`: default entity-type guidance must reach ontologies that declare no descriptions

Repo `llm-wiki-compiler`. Base `main` @ `962f8d77b3866ac4e0fb0e31d5f6c77ed0f03fef`. Branch `fix/default-type-guidance`, own worktree. **NO PUSH**; base IS current main so integration will be FF.

## Prod report (context, verify by symbol — not blind trust)
ERP entity extraction in `llm-wiki-compiler`: the ERP Stack ontology declares types but **without descriptions** (`entityTypeDescriptions`? verify the real field name), and the engine only renders `typeGuidance` when the ontology declares descriptions; `withDefaultVocabulary` only widens `entityTypes` and does not merge default descriptions, so a legacy/manual ontology ends up with no `typeGuidance` and the model confuses `EPIC` vs `BOUNDED_CONTEXT`.

## Scope (authorized)
1. Recon by symbol (file:line): where `withDefaultVocabulary` lives and what it merges today; where `typeGuidance` / type descriptions are rendered into the prompt; the real ontology field name for type descriptions; the default vocabulary/types and whether the defaults carry descriptions; how a stack's ontology is updated (HTTP route / MCP / ontology-contract persist mode) and what the ontology API exposes. Also check whether the repo/history contains commit `d6513fce` and what it is (report if absent).
2. **Implement**: `withDefaultVocabulary` must ALSO merge the default descriptions/guidance for the default types when the declared ontology brings no description for that type — **without overwriting a declared description** and **without breaking custom types** (custom types untouched; default types get guidance only when the declaration is silent).
3. **Tests (TDD, RED per rule)**: (a) a legacy ontology with no descriptions gains the default guidance and the rendered prompt contains `typeGuidance` for those types; (b) a declared description prevails over the default; (c) custom types stay intact; (d) a per-type check that a silent type gets guidance while a declared one keeps its own text.
4. Docs/pins if the change touches them (e.g. ontology docs / prompt pins). If it changes a served DTO/payload pin → **Risk item 3** + independent verifier.
5. If the real mechanism differs from the prod report (e.g. the field name, or guidance is rendered elsewhere), STOP and report the discrepancy + options before implementing a wrong fix.

## Method
- ODD `odd/tasks/default-type-guidance.md` on the branch (S# quoting this scope verbatim; Tasks; Log L1).
- TDD (RED→GREEN→refactor), work-unit commits (Conventional Commits; tests+docs with behaviour), commit per task in the feature doc.
- Gates: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests`, `lint`, `FALLOW_BASE=962f8d77b3866ac4e0fb0e31d5f6c77ed0f03fef fallow:ci`, `fallow:kg`, `build` (prove any failure identical at pristine base).
- FULL suite once (gate of record `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`) with parity vs `962f8d77b3866ac4e0fb0e31d5f6c77ed0f03fef`: base measured = **1555 files / 4 skipped · 11214 tests / 5 skipped · 0 failed**; report counts/delta. If exit 1 on the documented `[vitest-worker] Timeout calling "onTaskUpdate"` with zero failing tests → record counts/duration and classify UNPROVEN-CLEAN.
- Independent verifier (Risk item 3 if served contract/DTO touched; otherwise as applicable).

Report: branch/HEAD, diff stat, RED→GREEN, gates, suite counts vs `962f8d77b3866ac4e0fb0e31d5f6c77ed0f03fef`, verifier, FAILED/SKIPPED/UNPROVEN, Risk, and the recon findings (1). **NO PUSH.**
```

L2 (Manager continuation, verbatim):

```
From Manager: CONTINUACIÓN B — ajuste de alcance del humano: "solo haz fix y yo probaré" → `fix/default-type-guidance` es LO ÚNICO que se implementa (nada de prod, nada de chunk-section-context). Tu rama está en base prístina `962f8d77` con 0 commits; recogé el recon por símbolos que tenías en vuelo (si murió algún subagente, relanzalo) y seguí hasta cierre: ODD `odd/tasks/default-type-guidance.md`, TDD (RED por regla), implementación en `withDefaultVocabulary` (fusionar descripciones/guía por defecto para los tipos por defecto cuando la ontología declarada no trae descripción para ese tipo, sin pisar declaradas, sin romper custom), tests (legacy gana guidance y el prompt renderiza `typeGuidance`; declarada prevalece; custom intacto), docs/pines si aplica (si toca DTO servido → Risk item 3 + verifier), gates completos, suite completa con paridad vs `962f8d77` (1555 files/4 skipped · 11214 tests/5 skipped · 0 failed), verifier, close-out con SHAs reales y reporte (branch/HEAD, diff, RED→GREEN, gates, suite, FAILED/SKIPPED/UNPROVEN, Risk) + findings del recon. SIN PUSH.
```

L3 (gentle-ai-worker close-out for T1; S1, S2, S3 covered): T1 done — `withDefaultVocabulary` now merges the 21 default entity-type descriptions for silent default entity types (absent and empty description maps treated alike, declared descriptions prevail, custom types and relationship descriptions untouched, input never mutated, same object returned only when nothing changes), with tests (a)-(d) in `packages/llmwiki-kg/ts/src/core/default-vocabulary-guidance.test.ts` and docs updated in `docs/configuration/stack-ontology.mdx` and `docs/ingest-api-contract.md`. Closure slice: `default_ontology.ts` + `default-vocabulary-guidance.test.ts` + the two docs records; no commit made (pending close-out).
Convention: local-docs skill loaded; entityTypeDescriptions-only semantics; docs updated per docs/AGENTS.md.
Evidence: focused RED 5 failed / 54 passed; focused GREEN 4 files / 59 passed; `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `build` passed; `fallow:ci` and `fallow:kg` passed; `typecheck:tests` and `lint` failures reproduced identically on pristine `962f8d77` (unrelated base files).
