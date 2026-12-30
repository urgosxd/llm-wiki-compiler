# chunk-extraction-cache-residuals — generation knobs in the extraction cache key + chunk_index prompt-sensitivity

Branch: `fix/chunk-extraction-cache-residuals` · Base: `6fb96522e6d6371ed2e57bf18b82f7133792638f`

## Specs

S1. Generation knobs outside the cache key (verbatim): "1. **Generation knobs outside the cache key**: identify every generation knob that affects the extraction the extractor produces (candidates: `EXTRACTION_MAX_TOKENS`, `LLMWIKI_KG_EXTRACTION_MAX_TOKENS`, `LLMWIKI_KG_EXTRACTION_REASONING_EFFORT`, the extraction prompt's temperature, and any other knob the extraction call actually reads — verify by symbol, do not guess). **Include them in the version/key** of `chunk_extractions` (and in `kg_document_compiles`/the version helpers if it applies — an extraction-affecting knob must invalidate the ledger's extraction decision too), so that changing ANY of them invalidates the cache. Add one test per knob proving the invalidation (a cached entry for one value is NOT a hit under another value), deterministic LLM-call counter stub (no timing). Document the exact list and, for any knob deliberately left out, the justification."

S2. `chunk_index` prompt-sensitivity (verbatim): "2. **`chunk_index` prompt-sensitivity**: investigate whether the extraction prompt depends on the chunk index (e.g. "chunk N of M") and what that means for reusing an extraction by `content_hash` at another position or in another document. Choose the cleanest fix:
   - (a) if the index is only context, remove/neutralize it from the prompt and bump `prompt_version` (better hit rate), or
   - (b) if it is semantically necessary, include `chunk_index` (or a derived key) in the cache key.
   Add a test proving an extraction is never reused for a different prompt, and that reuse at another position is safe (whichever branch you chose)."

S3. Other cache residuals (verbatim): "3. Review the other residuals documented in `odd/tasks/kg-incremental-compile.md` and fix any that belong to the CACHE; the pre-existing `ontology_contract` ignored by `compile-kg` is **OUT of scope** (just note it, do not touch it)."

S4. TDD + docs + STOP rule (verbatim): "4. TDD + docs. **STOP rule**: if a knob cannot be captured without changing a served contract (DTO/pins), STOP and report options instead of inventing."

S5. Method (verbatim):
"- ODD `odd/tasks/chunk-extraction-cache-residuals.md` on the branch (S# quoting this scope verbatim; Tasks; Log L1). Also append a Log entry to `odd/tasks/kg-incremental-compile.md` only if the house pattern requires it (residual now closed) — record the reference.
- ODD/TDD: one RED test per rule, then GREEN, then refactor with focused checks.
- Gates: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests`, `lint`, `FALLOW_BASE=6fb96522e6d6371ed2e57bf18b82f7133792638f fallow:ci`, `fallow:kg`, `build` (prove any failure identical at pristine base).
- FULL suite once (gate of record `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`) with parity vs `6fb96522e6d6371ed2e57bf18b82f7133792638f`: base measured = **1552 files / 4 skipped · 11177 tests / 5 skipped · 0 failed**; report your counts/delta. If it exits 1 on the documented `[vitest-worker] Timeout calling "onTaskUpdate"` with zero failing tests, record counts/duration and classify UNPROVEN-CLEAN.
- Independent verifier (Risk item 3 — extraction versions affect the shared compile pipeline and cache semantics; item 1 if the schema changes).
- Work-unit commits (~400 authored lines/slice, tests+docs with behaviour, Conventional Commits); record each task's commit in the feature doc."

S6. Report (verbatim): "Report: branch/HEAD, diff stat, the exact knob list + chunk_index decision, RED→GREEN per task, gates, suite counts vs `6fb96522e6d6371ed2e57bf18b82f7133792638f`, verifier verdict, FAILED/SKIPPED/UNPROVEN, Risk. **NO PUSH.**"

## Tasks

| Task | Spec | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1-S6 (ODD feature document `odd/tasks/chunk-extraction-cache-residuals.md`) | gentle-ai-worker | done | pending close-out |
| T2 | S1 (generation knobs in the extraction version/key + ledger invalidation, one test per knob) | gentle-ai-worker | pending | pending close-out |
| T3 | S2 (chunk_index prompt-sensitivity decision + never-reuse-for-different-prompt / safe-reuse-at-another-position tests) | gentle-ai-worker | pending | pending close-out |
| T4 | S3 (other CACHE residuals review/fix; note out-of-scope ontology_contract) | gentle-ai-worker | pending | pending close-out |
| T5 | S4, S5 (docs/pins updates for the changed version/key semantics and chunk_index decision) | gentle-ai-worker | pending | pending close-out |
| T6 | S1-S4, S5, S6 (all gates + FULL suite + independent verifier, Risk item 3 / item 1 if schema changes) | gentle-ai-verify | pending | pending close-out |
| T7 | S1-S6 (close-out record) | gentle-ai-worker | pending | pending close-out |

## Log

L1. Manager assignment on branch `fix/chunk-extraction-cache-residuals` (base `6fb96522e6d6371ed2e57bf18b82f7133792638f`), verbatim:

```
Project assignment for branch fix/chunk-extraction-cache-residuals:

# Assignment — `fix/chunk-extraction-cache-residuals`: generation knobs in the cache key + `chunk_index` prompt-sensitivity

Repo `llm-wiki-compiler`. Base `main` @ `6fb96522e6d6371ed2e57bf18b82f7133792638f` (contains KG incremental compile L1/L2 and the `compile-mode-defaults` feature). Branch `fix/chunk-extraction-cache-residuals`, own worktree. **NO PUSH**; base IS current main so integration will be FF.

## Context
The KG incremental compile (`feat/kg-incremental-compile`) landed `public.kg_document_compiles` (L1 ledger) and `public.chunk_extractions` (L2 per-chunk extraction cache keyed `(stack_id, content_hash, model_version, prompt_version, ontology_version)`), with versions derived in `packages/llmwiki-kg/ts/src/core/extraction-versions.ts`. Two residuals were documented in that ODD and are THIS assignment.

## Scope (exact)
1. **Generation knobs outside the cache key**: identify every generation knob that affects the extraction the extractor produces (candidates: `EXTRACTION_MAX_TOKENS`, `LLMWIKI_KG_EXTRACTION_MAX_TOKENS`, `LLMWIKI_KG_EXTRACTION_REASONING_EFFORT`, the extraction prompt's temperature, and any other knob the extraction call actually reads — verify by symbol, do not guess). **Include them in the version/key** of `chunk_extractions` (and in `kg_document_compiles`/the version helpers if it applies — an extraction-affecting knob must invalidate the ledger's extraction decision too), so that changing ANY of them invalidates the cache. Add one test per knob proving the invalidation (a cached entry for one value is NOT a hit under another value), deterministic LLM-call counter stub (no timing). Document the exact list and, for any knob deliberately left out, the justification.
2. **`chunk_index` prompt-sensitivity**: investigate whether the extraction prompt depends on the chunk index (e.g. "chunk N of M") and what that means for reusing an extraction by `content_hash` at another position or in another document. Choose the cleanest fix:
   - (a) if the index is only context, remove/neutralize it from the prompt and bump `prompt_version` (better hit rate), or
   - (b) if it is semantically necessary, include `chunk_index` (or a derived key) in the cache key.
   Add a test proving an extraction is never reused for a different prompt, and that reuse at another position is safe (whichever branch you chose).
3. Review the other residuals documented in `odd/tasks/kg-incremental-compile.md` and fix any that belong to the CACHE; the pre-existing `ontology_contract` ignored by `compile-kg` is **OUT of scope** (just note it, do not touch it).
4. TDD + docs. **STOP rule**: if a knob cannot be captured without changing a served contract (DTO/pins), STOP and report options instead of inventing.

## Method
- ODD `odd/tasks/chunk-extraction-cache-residuals.md` on the branch (S# quoting this scope verbatim; Tasks; Log L1). Also append a Log entry to `odd/tasks/kg-incremental-compile.md` only if the house pattern requires it (residual now closed) — record the reference.
- ODD/TDD: one RED test per rule, then GREEN, then refactor with focused checks.
- Gates: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests`, `lint`, `FALLOW_BASE=6fb96522e6d6371ed2e57bf18b82f7133792638f fallow:ci`, `fallow:kg`, `build` (prove any failure identical at pristine base).
- FULL suite once (gate of record `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`) with parity vs `6fb96522e6d6371ed2e57bf18b82f7133792638f`: base measured = **1552 files / 4 skipped · 11177 tests / 5 skipped · 0 failed**; report your counts/delta. If it exits 1 on the documented `[vitest-worker] Timeout calling "onTaskUpdate"` with zero failing tests, record counts/duration and classify UNPROVEN-CLEAN.
- Independent verifier (Risk item 3 — extraction versions affect the shared compile pipeline and cache semantics; item 1 if the schema changes).
- Work-unit commits (~400 authored lines/slice, tests+docs with behaviour, Conventional Commits); record each task's commit in the feature doc.

Report: branch/HEAD, diff stat, the exact knob list + chunk_index decision, RED→GREEN per task, gates, suite counts vs `6fb96522e6d6371ed2e57bf18b82f7133792638f`, verifier verdict, FAILED/SKIPPED/UNPROVEN, Risk. **NO PUSH.**
```

L2. T1 closure: created this ODD feature document `odd/tasks/chunk-extraction-cache-residuals.md` with the header (branch `fix/chunk-extraction-cache-residuals`, base `6fb96522e6d6371ed2e57bf18b82f7133792638f`), S1-S6 quoting the assignment scope verbatim, the Tasks table (T1 done; T2-T7 pending), and Log L1 verbatim inside a fenced block. Docs-only scaffolding: no RED test applies (no behavior change). Verification: structural readback of the written file (74 lines) confirms header with branch/base, S1-S6 each quoting the scope text verbatim, ## Tasks as a 7-row markdown table with T1-T7, ## Log containing L1 with the assignment verbatim, and no extra sections beyond header, ## Specs, ## Tasks, ## Log. Commit: pending close-out.
