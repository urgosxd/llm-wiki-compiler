# chunk-section-context — carry section context into each chunk (Option A, approved)

Branch: `feat/chunk-section-context-r3` · Base: `e51f73e8f10ef9a3ac6b34043d4e0cd88c2ea146` (assignment base `962f8d77b3866ac4e0fb0e31d5f6c77ed0f03fef` rebased onto main after `fix/default-type-guidance`; do NOT touch `default_ontology.ts` nor the guidance logic in `graph-prompt.ts`)

## Specs

S1. Chunking section-aware + bounded header (verbatim from the assignment Scope item 1):
"1. In `core/chunking.ts` (and callers as needed): parse ATX headings (`^#{1,6}\s`), keep a heading stack, split by section, apply the 1024/200 chunker inside each section, and **prepend a bounded header** to each chunk's content BEFORE postprocess/trim/hash/embedding, e.g.:
   ```
   document: <document title>
   section: <heading path, e.g. "Épicas > E3 · Horarios" (or "—" when no heading)>
   context: <bounded preamble/abstract of the document, ~200-400 tokens max, deterministic>
   
   <chunk body>
   ```
   Export the header template as a constant and pin it. `document title` and the bounded preamble must come from what the ingest/replace path already has (title/filename/frontmatter description if present; verify by symbol — do NOT add a DB column or served field). Keep the preamble deterministic and bounded."

S2. Cache invalidation is automatic via content_hash (verbatim from the assignment Scope item 2):
"2. The header is part of the content → `content_hash` changes → L2/L1 invalidation is automatic. **No `prompt_version` bump and no `PROMPT_CHUNK_METADATA_TEMPLATE` change needed**; do not change the L2 key shape. Prove with tests (new content_hash ⇒ L2 miss and L1 invalidates the doc; identical content+header ⇒ hit; `mode=all` ignores cache)."

S3. Determinism and heal/reuse parity (verbatim from the assignment Scope item 3):
"3. Keep chunker determinism and parity with the heal/reuse path (`chunk-reuse.ts`/`chunk-persist.ts` tests): same input ⇒ same chunks/hashes; changing only a heading changes only the affected chunks' hashes."

S4. Docs + rollout + Risk item 3 (verbatim from the assignment Scope item 4):
"4. Docs: update the chunking/extraction docs that describe chunk content and note the **rollout**: `mode=all` re-extracts STORED chunks and does NOT re-chunk → existing documents need re-ingest (or `replace_document`); the ERP prod doc (8 chunks) requires re-ingest/backfill. Do NOT build a backfill tool unless trivially small; report the rollout explicitly. If chunk content/hash is part of a served contract/DTO/pins → Risk item 3 + independent verifier."

S5. STOP rule (verbatim from the assignment Scope item 5):
"5. **STOP rule**: if a served DTO/pin/schema change turns out unavoidable, or the title/preamble is not reachable without a new column/contract, STOP and report options instead of inventing."

S6. Tests (verbatim from the assignment Tests section):
"1. Prod-like: markdown `# mentra rrhh`, `## Épicas` with "24 historias en 7 épicas.", `### E3 · Horarios` with a table >1024 tokens, `### E7 …` → the chunk containing `E3` (and E7) carries `document:`, `section: … > E3 · Horarios`, and "7 épicas" (via preamble); the intro chunk keeps its own content.
2. Determinism: same doc → same chunks/hashes; changing one heading changes only the affected chunks' hashes.
3. Cache: new content_hash ⇒ L2 miss + L1 doc invalidated; same content+header ⇒ L2 hit / L1 skip in `changed`; `mode=all` ignores cache.
4. Prompt: header-bearing content reaches strict and open extraction prompts, no `chunk_index`; if the prompt template had to change, pin bytes + `prompt_version` (should not be needed).
5. No regression: chunker/heal parity, extraction and cache suites, documents without headings fall back to title+preamble header."

S7. Method (verbatim from the assignment Method section, with the parity base and rebase state updated per the Manager rebase follow-up recorded in L2):
"- ODD `odd/tasks/chunk-section-context.md` on the branch (S# quoting this scope verbatim; Tasks; Log L1).
- TDD (RED→GREEN→refactor), work-unit commits (~400 authored lines/slice, tests+docs with behaviour, Conventional Commits), commit per task in the feature doc.
- Gates: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests`, `lint`, `FALLOW_BASE=e51f73e8f10ef9a3ac6b34043d4e0cd88c2ea146 fallow:ci`, `fallow:kg`, `build` (prove any failure identical at pristine base).
- FULL suite once (gate of record `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`) with parity vs `e51f73e8f10ef9a3ac6b34043d4e0cd88c2ea146` (post-rebase base, per Manager follow-up L2): base measured = **1556 files / 4 skipped · 11222 tests / 5 skipped · 0 failed**; report counts/delta. If exit 1 on the documented `[vitest-worker] Timeout calling "onTaskUpdate"` with zero failing tests → record counts/duration and classify UNPROVEN-CLEAN.
- Independent verifier (Risk item 3 if served contract/pins touched).
- Already rebased onto `main` @ `e51f73e8f10ef9a3ac6b34043d4e0cd88c2ea146` (Manager follow-up L2); keep the rebase clean: do NOT touch `default_ontology.ts` nor the guidance logic in `graph-prompt.ts`."

S8. Report (verbatim from the assignment, base updated per L2):
"Report: branch/HEAD, diff stat, RED→GREEN, gates, suite counts vs `e51f73e8f10ef9a3ac6b34043d4e0cd88c2ea146`, verifier verdict, rollout note, FAILED/SKIPPED/UNPROVEN, Risk. **NO PUSH.**"

## Tasks

| Task | Spec | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S7 (ODD feature document `odd/tasks/chunk-section-context.md`) | gentle-ai-worker | done | pending close-out |
| T2 | S1, S6.1 (ATX heading parser + heading stack + section split + 1024/200 chunker per section + bounded header constant prepended before trim/hash/embedding; title/preamble from existing ingest/replace path) | gentle-ai-worker | done | pending close-out |
| T3 | S2, S6.3 (cache proof: new content_hash ⇒ L2 miss + L1 doc invalidated; identical content+header ⇒ hit; `mode=all` ignores cache; no prompt_version bump / L2 key change) | gentle-ai-worker | done | pending close-out |
| T4 | S3, S6.2, S6.5 (determinism, heading-change hash scope, no-heading fallback to title+preamble, heal/reuse parity) | gentle-ai-worker | pending | |
| T5 | S6.4 (header-bearing content reaches strict and open extraction prompts, no `chunk_index`; prompt template unchanged) | gentle-ai-worker | pending | |
| T6 | S4 (docs + rollout note: `mode=all` re-extracts stored chunks and does NOT re-chunk → re-ingest / `replace_document`; Risk item 3 check) | gentle-ai-worker | pending | |
| T7 | S7 (all gates + FULL suite parity vs e51f73e8 + independent verifier; Risk item 3 if served contract/pins touched) | gentle-ai-verify | pending | |
| T8 | S8, S7 (close-out record) | gentle-ai-worker | pending | |

## Log

L1. Manager assignment on branch `feat/chunk-section-context-r3`, verbatim:

````
Project assignment for branch feat/chunk-section-context-r3:

# Assignment — `feat/chunk-section-context-r3`: carry section context into each chunk (Option A, approved)

Repo `llm-wiki-compiler`. Base `main` @ `962f8d77b3866ac4e0fb0e31d5f6c77ed0f03fef` (branch `fix/default-type-guidance` is landing on top of this base; do NOT touch `default_ontology.ts` nor `graph-prompt.ts` guidance code). Branch `feat/chunk-section-context-r3` (fresh unit; two earlier assignments for this feature — `feat/chunk-section-context` and `-r2` — became unrecoverable at launch, nothing was implemented there; do not reuse or mix them). Own worktree. **NO PUSH.**

## Human decision
The Manager's recommended Option A from the ERP recon is APPROVED: put section context into the **chunk CONTENT** (not the prompt framing).

## Context (verified recon, file:line)
- Chunking: `packages/llmwiki-kg/ts/src/core/chunking.ts` `splitText` :262-287, `DEFAULT_CHUNK_SIZE=1024` :21, overlap 200 :22, sentence strategy :111, paragraph split `\n\n` :66-69; NO heading path/section/title. `CompileChunk` = `{documentId, stackId, chunkIndex, content, contentHash?}` (`routes/ingest/compile-chunks.ts:238-245`); the extractor only sees `content` + `chunkIndex` (`core/graph-extraction.ts:493-517`); `content_hash = sha256(trimmed content)` (`core/llm/embedding.ts:90`).
- Prod evidence: doc 27,265 B → 8 chunks; "24 historias en 7 épicas" only in chunk 0 (pos 3018), `E3 · Horarios` only in chunk 1 (pos 1123) → a chunk with `E3-E7` cannot resolve "7 épicas". Overlap 200 does not reach; headings stay inline and are not propagated.
- Cache: L2 `chunk_extractions` keyed `(stack_id, content_hash, model_version, prompt_version, ontology_version)`; L1 `kg_document_compiles` with `chunks_hash = sha256` of ordered chunk `content_hash`es. `PROMPT_CHUNK_METADATA_TEMPLATE` (`core/graph-prompt.ts:679`) renders `stack_name` + content and is hashed in `prompt_version` (prefix `prompt-v2:`); `chunk_index` is NOT in the prompt.

## Scope (Option A — context in the chunk content)
1. In `core/chunking.ts` (and callers as needed): parse ATX headings (`^#{1,6}\s`), keep a heading stack, split by section, apply the 1024/200 chunker inside each section, and **prepend a bounded header** to each chunk's content BEFORE postprocess/trim/hash/embedding, e.g.:
   ```
   document: <document title>
   section: <heading path, e.g. "Épicas > E3 · Horarios" (or "—" when no heading)>
   context: <bounded preamble/abstract of the document, ~200-400 tokens max, deterministic>
   
   <chunk body>
   ```
   Export the header template as a constant and pin it. `document title` and the bounded preamble must come from what the ingest/replace path already has (title/filename/frontmatter description if present; verify by symbol — do NOT add a DB column or served field). Keep the preamble deterministic and bounded.
2. The header is part of the content → `content_hash` changes → L2/L1 invalidation is automatic. **No `prompt_version` bump and no `PROMPT_CHUNK_METADATA_TEMPLATE` change needed**; do not change the L2 key shape. Prove with tests (new content_hash ⇒ L2 miss and L1 invalidates the doc; identical content+header ⇒ hit; `mode=all` ignores cache).
3. Keep chunker determinism and parity with the heal/reuse path (`chunk-reuse.ts`/`chunk-persist.ts` tests): same input ⇒ same chunks/hashes; changing only a heading changes only the affected chunks' hashes.
4. Docs: update the chunking/extraction docs that describe chunk content and note the **rollout**: `mode=all` re-extracts STORED chunks and does NOT re-chunk → existing documents need re-ingest (or `replace_document`); the ERP prod doc (8 chunks) requires re-ingest/backfill. Do NOT build a backfill tool unless trivially small; report the rollout explicitly. If chunk content/hash is part of a served contract/DTO/pins → Risk item 3 + independent verifier.
5. **STOP rule**: if a served DTO/pin/schema change turns out unavoidable, or the title/preamble is not reachable without a new column/contract, STOP and report options instead of inventing.

## Tests (TDD, RED per rule, deterministic — no timing)
1. Prod-like: markdown `# mentra rrhh`, `## Épicas` with "24 historias en 7 épicas.", `### E3 · Horarios` with a table >1024 tokens, `### E7 …` → the chunk containing `E3` (and E7) carries `document:`, `section: … > E3 · Horarios`, and "7 épicas" (via preamble); the intro chunk keeps its own content.
2. Determinism: same doc → same chunks/hashes; changing one heading changes only the affected chunks' hashes.
3. Cache: new content_hash ⇒ L2 miss + L1 doc invalidated; same content+header ⇒ L2 hit / L1 skip in `changed`; `mode=all` ignores cache.
4. Prompt: header-bearing content reaches strict and open extraction prompts, no `chunk_index`; if the prompt template had to change, pin bytes + `prompt_version` (should not be needed).
5. No regression: chunker/heal parity, extraction and cache suites, documents without headings fall back to title+preamble header.

## Method
- ODD `odd/tasks/chunk-section-context.md` on the branch (S# quoting this scope verbatim; Tasks; Log L1).
- TDD (RED→GREEN→refactor), work-unit commits (~400 authored lines/slice, tests+docs with behaviour, Conventional Commits), commit per task in the feature doc.
- Gates: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests`, `lint`, `FALLOW_BASE=962f8d77b3866ac4e0fb0e31d5f6c77ed0f03fef fallow:ci`, `fallow:kg`, `build` (prove any failure identical at pristine base).
- FULL suite once (gate of record `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`) with parity vs `962f8d77b3866ac4e0fb0e31d5f6c77ed0f03fef`: base measured = **1555 files / 4 skipped · 11214 tests / 5 skipped · 0 failed**; report counts/delta. If exit 1 on the documented `[vitest-worker] Timeout calling "onTaskUpdate"` with zero failing tests → record counts/duration and classify UNPROVEN-CLEAN.
- Independent verifier (Risk item 3 if served contract/pins touched).
- The Manager will rebase onto the new main (after `fix/default-type-guidance` lands) before integration — keep the rebase clean.

Report: branch/HEAD, diff stat, RED→GREEN, gates, suite counts vs `962f8d77b3866ac4e0fb0e31d5f6c77ed0f03fef`, verifier verdict, rollout note, FAILED/SKIPPED/UNPROVEN, Risk. **NO PUSH.**

Manager supervises project scope and assignment boundaries; you own technical decisions and orchestration of execution. Herdsman automatically hands every completed direct-work response to the Manager role while this assignment remains active. If no Manager is available, the handoff remains pending until a Manager can receive it. After successfully delegating or continuing managed Agent work, the herd run owns that handoff until it settles; summarize outcome, validation, and important unresolved points in your response.

Undelivered project handoffs survive Manager absence. Once delivered, they are not automatically replayed to later Managers. Settlement is nonterminal; do not infer project closure from runtime state.
````

L2. Manager rebase follow-up and base update: rebased onto main @ e51f73e8f10ef9a3ac6b34043d4e0cd88c2ea146 (clean fast-forward, no conflicts); parity base and FALLOW_BASE updated to e51f73e8 per this message, verbatim:

````
From Manager: Arrancá la asignación `feat/chunk-section-context-r3` (base original `962f8d77`; el host ya está libre). IMPORTANTE: `main` avanzó a `e51f73e8f10ef9a3ac6b34043d4e0cd88c2ea146` (se integró `fix/default-type-guidance`: 2 commits, toca `default_ontology.ts` + docs `stack-ontology.mdx`/`ingest-api-contract.md`). En tu worktree, como primer paso, `git rebase main` (merge over rebase) sobre `e51f73e8` y resolvé conflictos de docs si aparecen (preservá ambos cambios). Recordá NO tocar `default_ontology.ts` ni la lógica de guidance de `graph-prompt.ts`.
Alcance: Opción A — header acotado en el CONTENT del chunk (`document:` + `section:` heading path + `context:` preámbulo ~200-400 tokens) prepended antes de hash/embedding; parser ATX headings + split por sección + chunker 1024/200 dentro de cada sección; sin bump de `prompt_version` ni cambio de key L2; ODD `odd/tasks/chunk-section-context.md`; TDD RED→GREEN (caso prod-like "7 épicas"+E3/E7, determinismo, cache L1/L2 miss/hit, prompt strict/open sin chunk_index, no-regresión heal, docs sin headings); docs + nota de rollout (mode=all no re-chunkea → re-ingest/backfill); gates completos; suite completa con paridad vs la base nueva `e51f73e8` (base medida post-B: 1556 files/4 skipped · 11222 tests/5 skipped · 0 failed); verifier independiente (Risk item 3 si toca contrato/pines). Reportá branch/HEAD, diff, RED→GREEN, gates, suite, verifier, rollout, FAILED/SKIPPED/UNPROVEN, Risk. SIN PUSH.
````

L3. T1 closed — ODD feature document created at `odd/tasks/chunk-section-context.md` with header (branch + base), `## Specs` (S1-S8), `## Tasks` (T1-T8 table), and `## Log` last (L1 assignment verbatim in a fenced block, L2 Manager rebase follow-up verbatim). Docs-only scaffolding: no behavior change, so no RED test applies; verification is structural readback of the written file — 124 lines, sections `## Specs`/`## Tasks`/`## Log` in order (L1's embedded assignment headings stay inside its code fence), S1-S8 present, T1-T8 rows present, L1 and L2 present, T1 row set to done. Slice boundary: docs-only scaffolding only; T2-T8 untouched and pending. Commit: pending close-out.

L4. T2 closed (S1, S6.1) — new pure `packages/llmwiki-kg/ts/src/core/section-chunking.ts` with `CHUNK_HEADER_TEMPLATE` exact bytes `document: {document}\nsection: {section}\ncontext: {context}\n\n{body}`, `CHUNK_CONTEXT_MAX_TOKENS = 300`, line-based ATX heading parsing (`^#{1,6}\s`), heading stack, section split with heading line inline, `—` (U+2014) for no heading, per-section `splitText` 1024/200 with injectable `TokenCounter`, deterministic preamble (frontmatter `description:` scalar → leading prose with frontmatter/heading lines removed → title) and `composeSectionChunks(text, { title }, counter)`; `splitText` untouched. `chunkAndEmbed` now REQUIRES `ChunkContext { title }` and prepends the header before trim/hash/embedding; wired HTTP ingest (`stack_documents.filename` via `findDocument`/`DocumentRow`), replace path (`TargetRow`/`ReplacementTarget`/`ReplacementSource` + Lead-approved minimal `filename: target.filename` pass-through in `replace-core.ts:178`), host kg dimension (`DimensionInput.title`; `chunkCountFor` mirror), heal (`source_documents.title`; `chunksOf` mirror), and `expectedChunkRows` mirror; repinned host-chunk oracles and the same-title L2 cache fixture in `compile-chunk-cache.test.ts`. RED observed: `section-chunking.test.ts` + `extraction-chunking.test.ts` failed with `Cannot find module './section-chunking.js'` before implementation. GREEN observed: 13+4 core tests; 8-file focused set 71/71 passed; 45-file `core/*chunk*.test.ts` + `routes/ingest/compile*.test.ts` set 245/245 passed; `corepack pnpm exec tsc --noEmit` exit 0; `corepack pnpm run typecheck:kg` 980 files, 0 diagnostics, no regression. Outside-surface tests broken by the intended header (not edited, for parent/T4/T7): `test/dimensions/kg-core-mock.ts` does not forward `composeSectionChunks` and `test/dimensions/kg-dimension.test.ts:226` pins the old 3-arg `chunkAndEmbed` call (3 mock suites, 30 failed); 8 replace document suites pin header-less stored chunk content (22 failed/73 passed); `routes/ingest-docx.test.ts` slices the document block from stored chunk lines (1 failed/64 passed/1 skipped). Docs falsified by this behaviour, recorded for T6 without editing: `docs/ingest-api-contract.md` statements that stored chunk rows are `splitText` boundaries / "AUTHORITATIVE host chunker (splitText defaults …)", and the documented 1024-token-per-chunk accounting now refers to the section body while stored `token_count` includes the header. Convention: new pure module beside `splitText`; prepend header before trim/hash; three mirrors share the composing entry; title/preamble from existing data with no new column/DTO; docs falsified list for T6. Slice boundary: T2 only; T3-T8 untouched and pending. Commit: pending close-out.

L5. T2 remediation (same work unit, uncommitted) — repinned the test oracles the header-bearing content broke, tests only and without weakening assertions: `test/dimensions/kg-core-mock.ts` forwards `composeSectionChunks`; `test/dimensions/kg-dimension.test.ts` expects the 4-arg `chunkAndEmbed` with `{ title: INPUT.title }`; the 8 replace/document suites compute expected chunk rows through `composeSectionChunks` with the stored filename title (`notes.txt`, `long.txt`, `README`, `Guide`); `ingest-docx.test.ts` asserts the composed chunk content per filename and the exact table lines; `ingest/classification.test.ts` slices evidence offsets against the stored header-bearing chunk. Verification observed: `vitest run test/dimensions/*.test.ts packages/wiki/src/dimensions/kg/*.test.ts packages/api/src/host/*.test.ts packages/llmwiki-kg/ts/src/routes/documents/*.test.ts packages/llmwiki-kg/ts/src/routes/ingest/*.test.ts` → 246 files / 1384 tests passed; prior focused 8-file set → 71 passed; `core/*chunk*.test.ts` + `routes/ingest/compile*.test.ts` → 45 files / 245 passed; `tsc --noEmit` exit 0; `typecheck:kg` no regression; ESLint on touched TS shows only baselined violations, no new ones. Slice boundary: T2 remediation only; T3-T8 untouched and pending. Commit: pending close-out.

L6. T2 blocker fix (same uncommitted work unit) — fixed template-placeholder injection in `renderChunk` (`packages/llmwiki-kg/ts/src/core/section-chunking.ts`): single-pass `template.replace(/\{(document|section|context|body)\}/g, callback)` substitution so inserted title/section/context/body values are never rescanned and `$` patterns stay literal; `CHUNK_HEADER_TEMPLATE` bytes unchanged. Added the 4 durable verifier regression probes verbatim to `section-chunking.test.ts` (prose `{body}`, title `{section}`, heading `{context}`, frontmatter description `{body}`). RED observed: 3-file focused run 4 failed / 48 passed; GREEN: 3-file focused 52 passed, 8-file T2 focused set 75 passed, `tsc --noEmit` exit 0, `typecheck:kg` no regression, ESLint clean on both touched TS files, `section-chunking.ts` 166 code lines. No title-source/wiring/docs/prompt/schema changes. Slice boundary: T2 blocker fix only; T3-T8 untouched and pending. Commit: pending close-out.

L7. T3 closed (S2, S6.3) — new test-only proof suite `packages/llmwiki-kg/ts/src/routes/ingest/compile-chunk-cache-header.test.ts` (6 tests, 269 lines, `useDomainPrefix("compile-chunk-cache-header")` + `useCompileKgSuite` + existing `seededCacheWorld`/`chunkRowsOf`/`documentLedgerRows`/`stackLedgerRows`/`stackCacheRows`/`queueCacheChunkResponders`/`toolCalls`/`expectTotals`/`withoutDuration`/`SKIPPED_ENTRY_KEYS`), plus one fixture-only helper `renameDocumentAndReingest(app, stackId, documentId, filename)` in `compile-kg-fixtures.ts` (SQL update of `stack_documents.filename`, then real ingest POST + `resetStub()`). `chunk-extraction-cache-test-fixtures.ts` left untouched (`queueCacheChunkResponders` body matching still resolves because `chunkIndexOfPrompt` slices after the header `\n\n`). Rule A (rename title only): stored chunks equal `composeSectionChunks(CACHE_BODY, { title: renamed })`, `contentHash === sha256(content)`, `documentChunksHash(newHashes) !==` old chunks_hash; stack route `?mode=changed` returns `compiled` (not skipped), `toolCalls() === chunks`, totals exact (`reusedChunks: 0, extractedChunks: chunks, skippedDocuments: 0`), ledger single row updated in place with `chunks_hash === documentChunksHash(newHashes)`, `stackCacheRows` has `2*chunks` rows covering old∪new hashes, and every ledger/cache row carries identical `model_version`/`prompt_version`/`ontology_version` before/after (behavioral no-version-bump proof); document route `?mode=changed` returns exact `COMPILE_RESPONSE_KEYS` with `chunks_read === extracted_chunks === chunks`, `reused_chunks === 0`, ledger chunks_hash at the new value. Rule B: identical rerun skips on L1 with exact `SKIPPED_ENTRY_KEYS`/`withoutDuration` value, `toolCalls() === 0`, totals exact (`reusedChunks: chunks, extractedChunks: 0, skippedDocuments: 1`), `stackFingerprint` unchanged and ledger/cache rows byte-identical; `deleteLedgerOn` separates the L2 hit on both routes (`compiled`, zero calls, `reused_chunks === chunks`/`extracted_chunks === 0`, ledger re-written with same chunks_hash and versions); contract matiz probe: L1 hit + one corrupted L2 raw row ⇒ `compiled`, 1 call, repaired raw, totals `reusedChunks: chunks-1, extractedChunks: 1, skippedDocuments: 0`. Rule C: `mode=all` on stack and document routes makes `chunks` calls, totals (`reusedChunks: 0, extractedChunks: chunks, skippedDocuments: 0`) and document payload (`chunks_read/reused_chunks/extracted_chunks`), while snapshots of cache (first raw stays corrupted) and ledger are byte-identical before/after (no cache read/write). Rule D: not re-pinned here; Rule A's identical version columns are the route-level proof (literal `PROMPT_CHUNK_METADATA_TEMPLATE` byte pin left for T5). Lead decision #2's "2 ledger rows / old row intact" wording was corrected to the repository contract's in-place upsert under `unique_document_compile_per_key` (evidence by symbol: `packages/llmwiki-kg/db/schema.sql` constraint `unique_document_compile_per_key` spans `(stack_id, document_id, model_version, prompt_version, ontology_version)`; `recordDocumentCompile` in `packages/llmwiki-kg/ts/src/routes/ingest/compile-document-core.ts` upserts `on conflict (...) do update set chunks_hash = excluded.chunks_hash`; existing `compile-ledger-route.test.ts` pins `toHaveLength(1)` after a changed-chunk recompile); Rule A's L1 invalidation proof is therefore `?mode=changed` returning `compiled` (not skipped), extracting all chunks, and the ledger `chunks_hash` moving to `documentChunksHash(newHashes)` with the three version columns unchanged. Option 1 approved by Lead. TDD: test-only proof slice — T3 has no behavior delta (S2/S6.3 behavior landed in T2 commit 593acc53), so no pre-implementation RED was expected or observed; the new suite passed 6/6 on its first run against the landed code, confirming no T2 defect. Verification observed: focused suite 1 file / 6 tests passed (DB-backed pgvector container, not skipped); related regression `compile-chunk-cache*.test.ts` + `compile-ledger*.test.ts` + `compile-mode*.test.ts` → 11 files / 62 tests passed; `corepack pnpm exec tsc --noEmit` exit 0; `corepack pnpm run typecheck:kg` 981 files, 0 diagnostics, no regression; ESLint on both touched TS files exit 0 (no new violations); file 269 lines, tests <40 lines (lint ratchet rules enforced). No production/contract/DTO/schema/prompt/docs changes; no commits. Convention: new aspect suite `compile-chunk-cache-header.test.ts` over `useCompileKgSuite`/fixtures; provider call counting via `toolCalls()`; `unchanged` requires L1 hit + usable L2 (proved by corrupted-raw probe); header only changes by re-ingest; ledger invalidation updates the single row in place under `unique_document_compile_per_key`; no production change. Slice boundary: T3 only; T4-T8 untouched and pending. Commit: pending close-out.
