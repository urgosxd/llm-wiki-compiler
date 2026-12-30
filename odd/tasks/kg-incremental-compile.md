# kg-incremental-compile — KG incremental compilation (L1 document ledger + L2 chunk extraction cache, `mode: "all" | "changed"`)

Branch: `feat/kg-incremental-compile` · Base: `e9b0d153ba792d14f09053eee82ac8689f3a24b0`

## Specs

S1. Goal (verbatim): "Goal: stop re-extracting the whole stack on `compile-kg`. Two levels, both under a new opt-in mode so today's behaviour is preserved exactly."

S2. Contract (verbatim): "1. **Contract**: `compile-kg` HTTP route AND the MCP tool `compile_kg` (just landed: args `stackId`, `documentId?`, `dryRun?`) gain `mode: "all" | "changed"` (query/arg), **default `all`** — without `mode` everything behaves exactly as today (existing tests pin it). `mode:"changed"` activates L1+L2. `dry_run` still returns the plan; in `changed` mode the plan must reflect chunks to extract vs reuse. `documentId` (single-document compile) also respects `mode`."

S3. L1 document ledger (verbatim): "2. **L1 document ledger**: new table in the KG schema (additive migration + `db/schema.sql` + registration in `apply-schemas.sh` + mirror test), named consistently (e.g. `kg_document_compiles`): `(stack_id, document_id, chunks_hash, model_version, prompt_version, ontology_version, compiled_at)`, PK/unique over `(stack_id, document_id, model_version, prompt_version, ontology_version)` or equivalent. `chunks_hash` = deterministic hash of the ordered `content_hash` values of the document's chunks (use what exists; `document_chunks.content_hash` is already written at `compile-chunks.ts:927-935`). If a document is unchanged (same `chunks_hash` + same versions) → **skip the LLM extraction for it**; **global reconciliation/consolidation still runs** (DB-only, cheap) over the merged set."

S4. L2 chunk extraction cache (verbatim): "3. **L2 chunk extraction cache**: table (e.g. `chunk_extractions`) keyed by `(content_hash, model_version, prompt_version, ontology_version)` (+ `stack_id` if the tables are tenant-scoped — follow the schema pattern) storing the RAW extraction the extractor produces (triplets/claims/entities, deterministic versioned shape). In `mode:"changed"`, per chunk: cache hit → reuse (0 LLM calls); miss → extract + store. **The key MUST include prompt/model/ontology versions** — add a test proving changing ANY of them invalidates the hit. The consolidated result with the cache MUST be **equivalent** to the full compile (differential test on a representative fixture: same final graph/events with and without cache — watch consolidation, aliases, attributions)."

S5. Global always + semantic assessment (verbatim): "4. **Global always**: do NOT skip consolidation, aliases/identity, lint, reconciliation or projection (all DB-only). Only the LLM extraction — and chunk embeddings if today they are recomputed; if `chunkAndEmbed` can be skipped by hash, include it with the same discipline, otherwise document why not. **Semantic assessment**: FIRST verify with `file:line` whether it runs today inside the whole-stack `compile-kg` and bills per pair; if yes, in `mode:"changed"` scope it to pairs touching changed documents (or skip when nothing changed) without losing legitimate findings; if ambiguous, leave it global and document the decision — never invent a scope that loses contradictions."

S6. Response (verbatim): "5. **Response**: additive count fields (e.g. `reusedChunks`, `extractedChunks`, `skippedDocuments`; if HTTP and MCP share a DTO, respect key order/append and update pins/docs). `mode:"all"` returns them too (`reusedChunks: 0`)."

S7. TDD tests (verbatim): "6. **TDD tests** (LLM call counter MUST be deterministic — a provider stub that counts, no timing): migration/mirror; unchanged document → **0 LLM calls**; one changed chunk → only that chunk extracted, the rest reused; version invalidation (prompt/model/ontology); differential equivalence `all` vs `changed`; `mode` default `all` preserves behaviour; counts; `dry_run` in changed mode; repo rules (no generic graph mutation, `graph_events` append-only, never a real vendor). Gates completos + FULL suite with parity vs `e9b0d153ba792d14f09053eee82ac8689f3a24b0` (base measured: **1525 files / 4 skipped · 11033 tests / 5 skipped · 0 failed**) + independent verifier (Risk item 3: shared compile pipeline + served DTO)."

S8. STOP rule (verbatim): "7. **STOP rule**: if the design does not close (e.g. insufficient cache key, ambiguous assessment scope, an invariant that would change the graph), STOP and report options before inventing anything."

S9. Method (verbatim):
"- ODD `odd/tasks/kg-incremental-compile.md` on the branch (S# quoting this scope verbatim; Tasks; Log L1).
- Suggested split: T1 contract (`mode`, default all, DTO), T2 L1 ledger, T3 L2 cache, T4 counts + dry_run, T5 verifier/close-out (adapt if the code says otherwise).
- TDD (RED per rule → GREEN → refactor), work-unit commits (~400 authored lines/slice, tests+docs with behaviour, Conventional Commits), commit per task recorded in the feature doc.
- Gates: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests`, `lint`, `FALLOW_BASE=e9b0d153ba792d14f09053eee82ac8689f3a24b0 fallow:ci`, `fallow:kg`, `build` (prove any failure pre-existing and identical at pristine base). Update docs/pins that describe `compile-kg`/`compile_kg` and the new DTO fields.
- Report: branch/HEAD, diff stat, RED→GREEN per task, gates, suite counts vs `e9b0d153ba792d14f09053eee82ac8689f3a24b0`, verifier verdict, FAILED/SKIPPED/UNPROVEN, Risk. **NO PUSH.**"

## Contract evidence (discovered pointers; worker reads source — offsets may vary)

Established in the assignment (verify by symbol):
- `compile-kg` stack-level selects ALL live docs: `packages/llmwiki-kg/ts/src/routes/ingest/compile-kg.ts:146-150` (no hash predicate).
- Cost driver: extraction is one chat request per chunk — `routes/ingest/compile.ts:569-573` (`read.chunks.length` planned request count) + embeddings (`chunkAndEmbed`).
- `document_chunks.content_hash` exists (`packages/llmwiki-kg/db/schema.sql:99-101`) and is written (`compile-chunks.ts:927-935`) but no code compares it yet.
- `semantic_assessment_cache` (`schema.sql:933-936`) keyed by `(stack_id, contradiction_key, model_version, policy_version)` — not a document cache.
- `?dry_run=true` → `CompilePlan` exists ONLY on the single-document route; the stack-level route does not accept it; `compile_kg` MCP mirrors this.
- `EdgeRetired`/surplus cleanup already happens in replace (`document-reconciliation.ts`).
- Compile job steps: `packages/api/src/host/compile-jobs/compile-job-runner.ts:56` `["wiki","kg","lintKg","lintCorpus","prose"]`; no scope knob; `prose` unwired (`skipped`). (Out of scope unless trivially needed; report if the job should pass `mode`.)

Recon (reported by gentle-ai-explore; verify by symbol before relying on it):
- Whole-stack flow: `compileStackKg` → `compileOneDocument` → `runDocumentCompile` (`compile-document-core.ts`) → `compileChunks` → `extractGraphFromChunks` (`core/graph-extraction.ts`, one chat call per chunk via `callTool`) → `persistChunks`/`upsertChunk` (`compile-chunks.ts`) → consolidation (`consolidateEntityRows`, `consolidateRelationshipRowsDetailed`) → semantic assessment callback.
- Raw extraction shape: `ExtractionResult` (`core/extraction-types.ts`): `entities[]` (`ExtractedEntity`: name, type, description, confidence, sourceChunkIndices[]), `relationships[]` (`ExtractedRelationship`: fromEntityName, toEntityName, type, predicate?, polarity?, modality?, description, confidence, sourceChunkIndices[]), plus `model`, `pipeline`, `rejected?`, `failedChunks?`, etc.
- Schema conventions: migrations `packages/llmwiki-kg/db/migration_*.sql` mirrored in `db/schema.sql`, registered in `scripts/apply-schemas.sh` SCHEMA_FILES; `scripts/schema-parity-check.ts` compares SQL text; `packages/llmwiki-kg/ts/testing/per-run-database.ts` parses apply-schemas.sh and asserts coverage.
- Version identity: only `POLICY_VERSION = "semantic-policy-v1"` exists (`compile-kg-models.ts` / `core/registry/assessment-cache.ts`). No prompt_version or ontology_version constant exists today; extraction prompt is built at runtime (`buildExtractionPrompt` / `buildOpenExtractionPrompt` in `core/graph-extraction.ts`), ontology resolved at runtime (`resolveStackOntology`, `stack_documents.stack_ontology`), extraction model selected via `extractionModel` (`core/llm/endpoints.ts`). The cache key must derive deterministic versions (prompt template hash, resolved ontology hash, extraction model identity).
- Semantic assessment: runs per candidate pair over the stack graph via the contradiction engine; the existing `semantic_assessment_cache` already avoids re-billing unchanged pairs per `(stack_id, contradiction_key, model_version, policy_version)`. Scoping assessment to changed documents is NOT supported today and risks losing contradictions → verify and document the decision.
- Response DTO: `CompileKgResult` (`routes/ingest/compile-kg-models.ts`): `stackId`, `documents[]{documentId, filename, status, findingsCreated?, edgesRetired?, concepts?, durationMs?, error?, reason?}`, `totals{documents, compiled, skipped, failed, findingsCreated, durationMs}`. MCP `compile_kg` serializes the 200 body unmodified.

## Tasks

| Task | Spec | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S9 (ODD feature document `odd/tasks/kg-incremental-compile.md`) | gentle-ai-worker | done | pending close-out |
| T2 | S2 (mode contract), S6 (DTO shape) | gentle-ai-worker | pending | pending close-out |
| T3 | S3 (L1 document ledger) | gentle-ai-worker | pending | pending close-out |
| T4 | S4 (L2 chunk extraction cache), S5 | gentle-ai-worker | pending | pending close-out |
| T5 | S6 (counts), S2 (dry_run plan), docs/pins | gentle-ai-worker | pending | pending close-out |
| T6 | S7, S8, S9 gates/suite + independent verifier (Risk item 3) | gentle-ai-verify | pending | pending close-out |
| T7 | S9 (close-out record) | gentle-ai-worker | pending | pending close-out |

## Log

L1. Manager assignment on branch `feat/kg-incremental-compile` (base `e9b0d153ba792d14f09053eee82ac8689f3a24b0`), verbatim:

```
Project assignment for branch feat/kg-incremental-compile:

# Assignment — KG incremental compilation (L1 document ledger + L2 chunk extraction cache, `mode: "all" | "changed"`)

Repo `llm-wiki-compiler`. Base `main` @ `e9b0d153ba792d14f09053eee82ac8689f3a24b0` (contains P1 + W4 + W2 + `compile_kg` MCP). Branch `feat/kg-incremental-compile`, own worktree. **NO PUSH**; base IS current main so integration will be FF.

## Authorized scope (Chief decision; human approved "haz tu recomendación")
Goal: stop re-extracting the whole stack on `compile-kg`. Two levels, both under a new opt-in mode so today's behaviour is preserved exactly.

1. **Contract**: `compile-kg` HTTP route AND the MCP tool `compile_kg` (just landed: args `stackId`, `documentId?`, `dryRun?`) gain `mode: "all" | "changed"` (query/arg), **default `all`** — without `mode` everything behaves exactly as today (existing tests pin it). `mode:"changed"` activates L1+L2. `dry_run` still returns the plan; in `changed` mode the plan must reflect chunks to extract vs reuse. `documentId` (single-document compile) also respects `mode`.
2. **L1 document ledger**: new table in the KG schema (additive migration + `db/schema.sql` + registration in `apply-schemas.sh` + mirror test), named consistently (e.g. `kg_document_compiles`): `(stack_id, document_id, chunks_hash, model_version, prompt_version, ontology_version, compiled_at)`, PK/unique over `(stack_id, document_id, model_version, prompt_version, ontology_version)` or equivalent. `chunks_hash` = deterministic hash of the ordered `content_hash` values of the document's chunks (use what exists; `document_chunks.content_hash` is already written at `compile-chunks.ts:927-935`). If a document is unchanged (same `chunks_hash` + same versions) → **skip the LLM extraction for it**; **global reconciliation/consolidation still runs** (DB-only, cheap) over the merged set.
3. **L2 chunk extraction cache**: table (e.g. `chunk_extractions`) keyed by `(content_hash, model_version, prompt_version, ontology_version)` (+ `stack_id` if the tables are tenant-scoped — follow the schema pattern) storing the RAW extraction the extractor produces (triplets/claims/entities, deterministic versioned shape). In `mode:"changed"`, per chunk: cache hit → reuse (0 LLM calls); miss → extract + store. **The key MUST include prompt/model/ontology versions** — add a test proving changing ANY of them invalidates the hit. The consolidated result with the cache MUST be **equivalent** to the full compile (differential test on a representative fixture: same final graph/events with and without cache — watch consolidation, aliases, attributions).
4. **Global always**: do NOT skip consolidation, aliases/identity, lint, reconciliation or projection (all DB-only). Only the LLM extraction — and chunk embeddings if today they are recomputed; if `chunkAndEmbed` can be skipped by hash, include it with the same discipline, otherwise document why not. **Semantic assessment**: FIRST verify with `file:line` whether it runs today inside the whole-stack `compile-kg` and bills per pair; if yes, in `mode:"changed"` scope it to pairs touching changed documents (or skip when nothing changed) without losing legitimate findings; if ambiguous, leave it global and document the decision — never invent a scope that loses contradictions.
5. **Response**: additive count fields (e.g. `reusedChunks`, `extractedChunks`, `skippedDocuments`; if HTTP and MCP share a DTO, respect key order/append and update pins/docs). `mode:"all"` returns them too (`reusedChunks: 0`).
6. **TDD tests** (LLM call counter MUST be deterministic — a provider stub that counts, no timing): migration/mirror; unchanged document → **0 LLM calls**; one changed chunk → only that chunk extracted, the rest reused; version invalidation (prompt/model/ontology); differential equivalence `all` vs `changed`; `mode` default `all` preserves behaviour; counts; `dry_run` in changed mode; repo rules (no generic graph mutation, `graph_events` append-only, never a real vendor). Gates completos + FULL suite with parity vs `e9b0d153ba792d14f09053eee82ac8689f3a24b0` (base measured: **1525 files / 4 skipped · 11033 tests / 5 skipped · 0 failed**) + independent verifier (Risk item 3: shared compile pipeline + served DTO).
7. **STOP rule**: if the design does not close (e.g. insufficient cache key, ambiguous assessment scope, an invariant that would change the graph), STOP and report options before inventing anything.

## Recon evidence already established (verify by SYMBOL; offsets may vary)
- `compile-kg` stack-level selects ALL live docs: `packages/llmwiki-kg/ts/src/routes/ingest/compile-kg.ts:146-150` (no hash predicate).
- Cost driver: extraction is one chat request per chunk — `routes/ingest/compile.ts:569-573` (`read.chunks.length` planned request count) + embeddings (`chunkAndEmbed`).
- `document_chunks.content_hash` exists (`packages/llmwiki-kg/db/schema.sql:99-101`, comment says matching-hash chunks could be skipped) and is written (`compile-chunks.ts:927-935`) but **no code compares it** yet.
- `semantic_assessment_cache` (`schema.sql:933-936`) is keyed by `(stack_id, contradiction_key, model_version, policy_version)` — not a document cache.
- `?dry_run=true` → `CompilePlan` exists ONLY on the single-document route (the stack-level route does not accept it; `compile_kg` MCP mirrors this).
- `EdgeRetired`/surplus cleanup already happens in replace (`document-reconciliation.ts`).
- Compile job steps: `packages/api/src/host/compile-jobs/compile-job-runner.ts:56` `["wiki","kg","lintKg","lintCorpus","prose"]`; no scope knob; `prose` unwired (`skipped`). (Out of scope unless trivially needed; report if the job should pass `mode`.)

## Method
- ODD `odd/tasks/kg-incremental-compile.md` on the branch (S# quoting this scope verbatim; Tasks; Log L1).
- Suggested split: T1 contract (`mode`, default all, DTO), T2 L1 ledger, T3 L2 cache, T4 counts + dry_run, T5 verifier/close-out (adapt if the code says otherwise).
- TDD (RED per rule → GREEN → refactor), work-unit commits (~400 authored lines/slice, tests+docs with behaviour, Conventional Commits), commit per task recorded in the feature doc.
- Gates: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests`, `lint`, `FALLOW_BASE=e9b0d153ba792d14f09053eee82ac8689f3a24b0 fallow:ci`, `fallow:kg`, `build` (prove any failure pre-existing and identical at pristine base). Update docs/pins that describe `compile-kg`/`compile_kg` and the new DTO fields.

Report: branch/HEAD, diff stat, RED→GREEN per task, gates, suite counts vs `e9b0d153ba792d14f09053eee82ac8689f3a24b0`, verifier verdict, FAILED/SKIPPED/UNPROVEN, Risk. **NO PUSH.**

Manager supervises project scope and assignment boundaries; you own technical
decisions and orchestration of execution.
```

L2. T1 closure: created this ODD feature document `odd/tasks/kg-incremental-compile.md` with header, S1-S9 quoting the assignment verbatim, Contract evidence, Tasks table (T1 done; T2-T7 pending), Log L1 verbatim. Verification: structural readback of the written file shows all required sections and rows. Commit: pending close-out.
