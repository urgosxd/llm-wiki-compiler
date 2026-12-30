# compile-mode-defaults — default `changed` everywhere + `mode` on wiki

Branch: `feat/compile-mode-defaults` · Base: `ae9575d294f8ce0cdfa5193b0ee3eae33c55ce3c` (main) · Contract change: KG compile default `mode` moves from `all` to `changed`; wiki compile (`compile_wiki`, `POST /api/compile`) and the compile job gain `mode: "changed" | "all"` (default `changed`); `all` forces full on wiki and KG. AgentDocumentor follows the same contract in parallel.

## Specs

S1. Verbatim human decision (from the assignment): "Default `changed` para todo y `mode` también en wiki", de modo que `all` fuerce full en wiki **y** KG, y por default ambos vayan incrementales. Coordination note: AgentDocumentor goes in parallel with the SAME contract — `mode` query param `changed|all`, default `changed`, on compile wiki and compile-kg; UI "Recompilar todo" with a toggle to force `all`.

S2. Verbatim scope item 1: **KG** — `compile_kg` (MCP) + `POST /stacks/:stackId/compile-kg` + the single-document compile (`POST /stacks/:stackId/documents/:docId/compile`): the **default of `mode` changes from `all` to `changed`** (owner decision). Explicit `mode:"all"` = today's full behaviour (no L1/L2 reuse). Update every pin/test/doc that today asserts "absence of `mode` = all" (deliberate contract change; record it in the ODD and the docs). Invalid `mode` keeps 400 (stack) / 422 after dry_run (document). `dryRun` and the counts keep working; under the `changed` default the plan/brake preflight L2 (misses only, as today in changed mode).

S3. Verbatim scope item 2: **Wiki** — add `mode: "changed" | "all"` (**default `changed`**) to `compile_wiki` (MCP) and `POST /api/compile` (HTTP; query or body as fits the current handler — verify and document which). `changed` = today's behaviour (source-level incremental: `detectChanges`/`bucketChanges`, unchanged sources are not extracted; the default keeps today's behaviour and the base pins). `all` = **forced full**: ignore the unchanged skip (treat every source as changed/new, re-extract and re-render everything; bypass extraction reuse/caches if any), with additive counts/result reflecting the mode (update pins/docs). Keep `augmentWithAffectedSources` and the changed-mode early exit.

S4. Verbatim scope item 3: **Compile job** (`wiki.compile_job`, `POST /api/compile/jobs`): add `mode: "changed" | "all"` (**default `changed`**) to `CreateCompileJobInput`/API (additive, validate enum) and **propagate it to the wiki and kg steps** (prose/lint unchanged); document that the job is now incremental on both by default. Update the job DTO/tests/pins/docs (and its OpenAPI if it has one).

S5. Verbatim scope item 4: **Docs**: `docs/kg-mcp.md`, `docs/mcp-payload-pins.md`, `ingest-api-contract`/affected OpenAPI, README/guide: default `changed` in wiki and KG, `all` = full; explicit note about the default change (KG default was `all` before).

S6. Verbatim scope item 5: **TDD tests**: KG default changed (unchanged doc → 0 LLM calls; with `mode:"all"` → extracts everything); wiki default changed = base behaviour; wiki `mode:"all"` re-extracts unchanged sources (counter/stub proving it); job default changed propagates to wiki and kg (test); job `mode:"all"`; invalid enum; updated pins; differential full-vs-changed where applicable. Counters deterministic (stub counting, no timing).

S7. Verbatim scope item 6: Repo rules as always (no generic graph mutation, `graph_events` append-only, never a real vendor). **STOP** if wiki's `all` cannot be implemented cleanly without breaking invariants — report options instead of inventing.

## Tasks

| Task | Specs | Route | Status | Commit | Description |
| --- | --- | --- | --- | --- | --- |
| T1 | S2, S5, S6 | gentle-ai-worker | done | pending close-out | KG compile default `mode` changed from `all` to `changed` across `compile_kg` (MCP), `POST /stacks/:stackId/compile-kg` and `POST /stacks/:stackId/documents/:docId/compile`; explicit `mode:"all"` keeps full behaviour; `dryRun`/counts/400/422 preserved; tests, pins and KG docs updated |
| T2 | S3, S6, S7 | gentle-ai-worker | pending | pending close-out | Wiki compiler forced-full `mode: "all"` (default `changed` keeps current incremental behaviour and early exit); additive result/counts reflecting mode; tests; STOP and report options if forced-full cannot be done cleanly without breaking invariants |
| T3 | S3, S5, S6 | gentle-ai-worker | pending | pending close-out | Expose `mode: "changed" | "all"` (default `changed`) on `compile_wiki` (MCP) and `POST /api/compile` (HTTP, query or body as the handler fits, documented); invalid enum refusal; tests and wiki docs/pins |
| T4 | S4, S5, S6 | gentle-ai-worker | pending | pending close-out | Compile job `mode: "changed" | "all"` (default `changed`) on `CreateCompileJobInput`/API with enum validation, propagated to wiki and kg steps (prose/lint unchanged); DTO/tests/pins/docs/OpenAPI |
| T5 | S5 | gentle-ai-worker | pending | pending close-out | Docs sweep: README/guide pages, `docs/mcp-payload-pins.md`, ingest API contract/OpenAPI cross-check; explicit note that KG default was `all` before and both wiki and KG now default to `changed`, `all` = full |
| T6 | S2, S3, S4, S5, S6, S7 | gentle-ai-verify | pending | pending close-out | Independent verification (Risk item 3): spec-by-spec verdict, gates, differential full-vs-changed, FULL suite counts vs base `ae9575d294f8ce0cdfa5193b0ee3eae33c55ce3c` (1540 files / 4 skipped · 11117 tests / 5 skipped · 0 failed) |

## Log

### L1 — assignment (verbatim, 2026-12-30)

Project assignment for branch feat/compile-mode-defaults:

# Assignment — `feat/compile-mode-defaults`: default `changed` everywhere + `mode` on wiki too

Repo `llm-wiki-compiler`. Base `main` @ `ae9575d294f8ce0cdfa5193b0ee3eae33c55ce3c` (contains P1 + W4 + W2 + MCP `compile_kg` + KG incremental L1/L2). Branch `feat/compile-mode-defaults`, own worktree. **NO PUSH**; base IS current main so integration will be FF.

## Human decision (verbatim intent)
"Default `changed` para todo y `mode` también en wiki", de modo que `all` fuerce full en wiki **y** KG, y por default ambos vayan incrementales. Coordination note: AgentDocumentor goes in parallel with the SAME contract — `mode` query param `changed|all`, default `changed`, on compile wiki and compile-kg; UI "Recompilar todo" with a toggle to force `all`.

## Scope (exact)
1. **KG** — `compile_kg` (MCP) + `POST /stacks/:stackId/compile-kg` + the single-document compile (`POST /stacks/:stackId/documents/:docId/compile`): the **default of `mode` changes from `all` to `changed`** (owner decision). Explicit `mode:"all"` = today's full behaviour (no L1/L2 reuse). Update every pin/test/doc that today asserts "absence of `mode` = all" (deliberate contract change; record it in the ODD and the docs). Invalid `mode` keeps 400 (stack) / 422 after dry_run (document). `dryRun` and the counts keep working; under the `changed` default the plan/brake preflight L2 (misses only, as today in changed mode).
2. **Wiki** — add `mode: "changed" | "all"` (**default `changed`**) to `compile_wiki` (MCP) and `POST /api/compile` (HTTP; query or body as fits the current handler — verify and document which). `changed` = today's behaviour (source-level incremental: `detectChanges`/`bucketChanges`, unchanged sources are not extracted; the default keeps today's behaviour and the base pins). `all` = **forced full**: ignore the unchanged skip (treat every source as changed/new, re-extract and re-render everything; bypass extraction reuse/caches if any), with additive counts/result reflecting the mode (update pins/docs). Keep `augmentWithAffectedSources` and the changed-mode early exit.
3. **Compile job** (`wiki.compile_job`, `POST /api/compile/jobs`): add `mode: "changed" | "all"` (**default `changed`**) to `CreateCompileJobInput`/API (additive, validate enum) and **propagate it to the wiki and kg steps** (prose/lint unchanged); document that the job is now incremental on both by default. Update the job DTO/tests/pins/docs (and its OpenAPI if it has one).
4. **Docs**: `docs/kg-mcp.md`, `docs/mcp-payload-pins.md`, `ingest-api-contract`/affected OpenAPI, README/guide: default `changed` in wiki and KG, `all` = full; explicit note about the default change (KG default was `all` before).
5. **TDD tests**: KG default changed (unchanged doc → 0 LLM calls; with `mode:"all"` → extracts everything); wiki default changed = base behaviour; wiki `mode:"all"` re-extracts unchanged sources (counter/stub proving it); job default changed propagates to wiki and kg (test); job `mode:"all"`; invalid enum; updated pins; differential full-vs-changed where applicable. Counters deterministic (stub counting, no timing).
6. Repo rules as always (no generic graph mutation, `graph_events` append-only, never a real vendor). **STOP** if wiki's `all` cannot be implemented cleanly without breaking invariants — report options instead of inventing.

## Method
- ODD `odd/tasks/compile-mode-defaults.md` on the branch (S# quoting this scope verbatim; Tasks; Log L1).
- TDD (RED per rule → GREEN → refactor), work-unit commits (~400 authored lines/slice, tests+docs with behaviour, Conventional Commits), commit per task recorded in the feature doc.
- Gates: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests`, `lint`, `FALLOW_BASE=ae9575d294f8ce0cdfa5193b0ee3eae33c55ce3c fallow:ci`, `fallow:kg`, `build` (prove any failure is pre-existing and identical at pristine base).
- FULL suite once (gate of record `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`) with parity vs `ae9575d294f8ce0cdfa5193b0ee3eae33c55ce3c`: base measured = **1540 files / 4 skipped · 11117 tests / 5 skipped · 0 failed**; report your counts/delta. If it exits 1 on the documented `[vitest-worker] Timeout calling "onTaskUpdate"` with zero failing tests, record counts/duration and classify UNPROVEN-CLEAN.
- Independent verifier (Risk item 3 — shared MCP/HTTP compile contracts, DTOs and pins).

Report: branch/HEAD, diff stat, RED→GREEN per task, gates, suite counts vs `ae9575d294f8ce0cdfa5193b0ee3eae33c55ce3c`, verifier verdict, FAILED/SKIPPED/UNPROVEN, Risk. **NO PUSH.**

### L2 — T1 close-out: KG compile default `mode` moved from `all` to `changed` (2026-12-30)

- **Closes:** `T1` (S2; S5 KG-default claims; S6 KG parts). Slice boundary: KG compile default + KG tests/pins + KG-default docs only; wiki `mode` (T2/T3), compile job (T4) and the remaining docs sweep (T5) untouched; no commit (parent owns close-out).
- **Deliberate contract change:** KG compile default `mode` was `all`, now `changed` across MCP `compile_kg`, `POST /stacks/:stackId/compile-kg` and `POST /stacks/:stackId/documents/:docId/compile`; explicit `mode:"all"` keeps the full behaviour (no L1/L2 reuse); invalid `mode` keeps 400 (stack) / 422 after dry_run (document); `dryRun`/counts shapes, 400/422 texts and refusal texts stay byte-identical; `mode` is never echoed in a body. `COMPILE_MODES` order (`all, changed`) is pinned; shared `DEFAULT_COMPILE_MODE = "changed"` added in `packages/llmwiki-kg/ts/src/routes/ingest/models.ts` and used by both route defaults; MCP schema/description and MCP JSDoc updated.
- **Convention gate / skills selection:** `none` — no project skill applies; read repo convention files AGENTS.md, docs/AGENTS.md, docs/README.md instead (`skill_resolution: none`).
- **Evidence (observed):**
  - RED before implementation: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/routes/ingest/compile-mode-default.test.ts packages/llmwiki-kg/ts/src/routes/ingest/compile-mode-route.test.ts packages/llmwiki-kg/ts/src/mcp/compile-kg.test.ts packages/llmwiki-kg/ts/src/mcp/compile-kg-mode.test.ts` → 4 files failed, 9 tests failed / 19 passed (warm document compiled under absent mode; schema pin expected `default changed`).
  - GREEN after implementation: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec vitest run` over the 14 touched test files (`compile-mode-default`, `compile-mode-route`, `compile-kg`, `compile-kg-mode`, `compile-ledger-document`, `compile-kg-heal`, `compile-ledger-invariants`, `contradiction-verdict-claims`, `compile-kg-mcp-parity`, `compile-kg-mcp-document-parity`, `compile-ledger-route`, `compile-verdict-refusal`, `chunk-heal`, `compile-kg-e2e`) → 14 files passed, 83 tests passed, 0 failed (28.04 s).
  - Triage: full KG suite (`vitest run packages/llmwiki-kg/ts/src`) → 504 files / 4064 tests with 2 failures under the new default (`compile-ledger-route.test.ts`, `compile-verdict-refusal.test.ts`); both fixed (explicit `mode=all` where the test pins full semantics, parity tests clear incremental state between HTTP and MCP) and green in the final touched-file run. Three introduced `fallow:kg` clones and one lint test-length violation were fixed.
  - Static gates: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" FALLOW_BASE=ae9575d294f8ce0cdfa5193b0ee3eae33c55ce3c corepack pnpm run gates:static` → 5/7 ok (`typecheck:foundation`, `tsc`, `typecheck:kg`, `fallow:ci`, `fallow:kg`); `typecheck:tests` fails only on pre-existing `packages/wiki/src/ingest/web-error-redaction.test.ts` (+1 diagnostic) and `test/viewer-graph.test.ts` (baseline 11 → 0); `lint` fails only on 9 pre-existing violations in untouched files (`document-consolidation.ts` x2, `flip-certificate.ts` x2, `live-projection.test.ts`, `verdict-writers.test.ts`, `source-forget.test.ts` x2, `page-removal-retires-graph.test.ts`). Identity at pristine `ae9575d2` archive copy: identical `lint` output and the same two `typecheck:tests` failures present there. `fallow:kg` reported 0 dead-code / 0 complexity / 3 duplication introduced before the fix and 0/0/0 after; `fallow:ci` reported 0/0/0 introduced (both printed their uncommitted-base warning).
- **Independent verification (Risk item 3):** verifier returned **PASS** with no blockers; its durable probe tests were added in `packages/llmwiki-kg/ts/src/routes/ingest/compile-mode-default-probes.test.ts` (4 probes: rejected-mode data identity, default dry-run L2 misses, MCP default/guards, repeated explicit `mode=all`).
  - `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/routes/ingest/compile-mode-default-probes.test.ts` → exit 0, 1 file / 4 tests passed (15.14 s).
  - `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm run typecheck:kg` → exit 0, 972 files checked, 0 diagnostics, no regression.
  - `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm run lint` → exit 1, exactly the 9 previously recorded pre-existing violations in untouched files; no violation in the new probe file.
