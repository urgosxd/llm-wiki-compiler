# mcp-compile-kg — new MCP tool `compile_kg`

Branch: `feat/mcp-compile-kg` · Base: `320c09b1880ea39439af9dd84a201f73dd0eae79`

## Specs

S1. Human request (verbatim): "El humano quiere poder compilar KG por MCP igual que wiki."

S2. Reuse the EXISTING core of the HTTP routes — `POST /stacks/:stackId/compile-kg` and, if it exists and applies, the per-document compile `POST /stacks/:stackId/documents/:docId/compile`. Verbatim: "**Do NOT duplicate logic and do NOT invent new semantics.**"

S3. "First: find the real contract

Investigate (by symbol, file:line) the handler signature(s) of those HTTP routes, their params (is there a `documentId`? body/options?), their response shape/summary (documents/chunks compiled, counters, whatever the core returns) and their refusal tokens/status mapping. Then mirror that into the tool as closely as possible:
- args: `stackId` (required) + `documentId` optional IF the core supports compiling a single document (if it does not, do not invent it — report the fact).
- response: same shape/summary as the HTTP route (serialize exactly what the core returns, per the house pattern used by `replace_document` MCP↔HTTP parity).
- refusals: same tokens as the HTTP route (Class II/refusal mapping as existing tools do).
- **KG only**: it must NOT auto-compile wiki (that is `compile_wiki`). Tool description must say what it does, when to use it (e.g. after `replace_document`/ingest), and that it does not compile wiki."

S4. "Registration and surfaces

- Register in the KG MCP: 20→21 tools KG; union is currently 36 after `replace_document`, so 36→37. Update: `mcp/tools.ts`, dispatch (`mcp/dispatch.ts`), any `handlers.ts` dependency wiring if the compile core needs ports, `flow-surface.ts` / `flow-surface-out-of-flow.ts`, `test/mcp/union-inventory.ts`, docs `docs/kg-mcp.md` (`compile_kg` section + tool counts / "twenty" → "twenty-one"), `docs/mcp-payload-pins.md` (add pins for the new tool's payload/args), README and stdio entrypoint/guide if they enumerate tools, and `docker-images-check.sh` if it enumerates counts.
- Existing HTTP routes stay intact.
- Parity tests: MCP tool result vs HTTP route body for the same stack/document (like `replace-core-put-parity.test.ts` / `stacks-contradictions-resolve.test.ts`), plus inventory/parity tests for the new counts (21 KG / 37 union).
- If the compile core runs a job / requires a DB / spawns work, keep it honest: reuse the exact core entry, do not reimplement."

S5. "Method

- ODD `odd/tasks/mcp-compile-kg.md` on the branch (header; S# quoting this request verbatim; Tasks; Log L1).
- TDD: one RED test per rule (tool exists with the right args; `documentId` optional iff supported; result shape = HTTP shape; refusals tokens; counts 21/37; description states KG-only/no wiki compile), then GREEN, then refactor.
- Gates: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests`, `lint`, `FALLOW_BASE=320c09b1880ea39439af9dd84a201f73dd0eae79 fallow:ci`, `fallow:kg`, `build` (prove any failure is identical at pristine base).
- FULL suite once (gate of record `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`) with parity vs `320c09b1880ea39439af9dd84a201f73dd0eae79`: base measured = **1519 files / 4 skipped · 10995 tests / 5 skipped · 0 failed**; report your counts/delta. If it exits 1 on the documented `[vitest-worker] Timeout calling "onTaskUpdate"` with zero failing tests, record counts/duration and classify UNPROVEN-CLEAN.
- Independent verifier (Risk item 3 — new shared MCP/HTTP contract).
- Work-unit commits (~400 authored lines/slice, tests+docs with behaviour, Conventional Commits), commit per task recorded in the feature doc."

S6. "Report: branch/HEAD, diff stat, RED→GREEN evidence, gates, suite counts vs base, verifier verdict, FAILED/SKIPPED/UNPROVEN, Risk. **NO PUSH.**"

## Contract evidence (discovered pointers; worker reads source)

- Whole-stack route `POST /stacks/:stackId/compile-kg`: registration `packages/llmwiki-kg/ts/src/routes/ingest/router.ts:199`; handler `createCompileKgHandler → compileStackKg()` at `packages/llmwiki-kg/ts/src/routes/ingest/compile-kg.ts:428`; core `compileStackKg()` at `compile-kg.ts:372` with `compileOneDocument()` at `compile-kg.ts:270` invoking shared `runDocumentCompile()` at `packages/llmwiki-kg/ts/src/routes/ingest/compile-document-core.ts:123`. Params: path `stackId` only; no body, no query, no `documentId`. Response `CompileKgResultDto` at `packages/llmwiki-kg/ts/src/routes/ingest/compile-kg-models.ts:93` (`stackId`, `documents: [{documentId, filename, status, findingsCreated?, edgesRetired?, concepts?, durationMs?, error?, reason?}]`, `totals: {documents, compiled, skipped, failed, findingsCreated, durationMs}`).
- Per-document route `POST /stacks/:stackId/documents/:doc_id/compile`: registration `router.ts:198`; handler `createCompileHandler → compileDocument()` at `packages/llmwiki-kg/ts/src/routes/ingest/compile.ts:649`; params path `stackId`, `doc_id` and query `dry_run` (not exposed by the tool args). Core `runCompileStages()` at `compile.ts:565` → `runDocumentCompile()` at `compile-document-core.ts:123` → `compileChunks()` at `compile-chunks.ts:349`. Response `CompileResultDto` at `packages/llmwiki-kg/ts/src/routes/ingest/models.ts:211` (`document_id`, `chunks_read`, `entities_extracted`, `entities_in_stack`, `relationships_extracted`, `relationships_written`, `relationships_in_stack`, `descriptions_synthesized`, `extraction_pending`, `contradiction_assessment`, `contradiction_findings`, `contradiction_reason`, `contradiction_detail`).
- Refusal tokens/statuses observed on both compile routes: `400 invalid_request`, `422 bad_request`, `404 unknown_stack`, `404 stack_inactive`, `503 stack_lookup_failed`, `409 busy`, `503 provider_unavailable`, `418 withheld`, `500 internal_error`.
- Neither compile route triggers wiki compilation (KG-only).
- Existing MCP registration/parity map: `packages/llmwiki-kg/ts/src/mcp/tools.ts:156`; dispatch `mcp/dispatch.ts:46`; flow-surface `mcp/flow-surface.ts:376`; out-of-flow `mcp/flow-surface-out-of-flow.ts:62`; union inventory `test/mcp/union-inventory.ts:69` (36 names); count surfaces `docker-images-check.sh:113-114,127,165`, `docs/kg-mcp.md:172-179`, `docs/mcp-payload-pins.md:196-210`, `README.md:50`. Parity patterns: `packages/llmwiki-kg/ts/src/routes/documents/replace-core-put-parity.test.ts:95-102`, `packages/llmwiki-kg/ts/src/routes/stacks-contradictions-resolve.test.ts:120-147`.

## Tasks

| Task | Spec | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S5 (ODD feature document `odd/tasks/mcp-compile-kg.md`) | gentle-ai-worker | done | pending close-out |
| T2 | S1-S4 | gentle-ai-worker | pending | |
| T3 | S3 (`documentId` optional), S4 parity, S5 | gentle-ai-worker | pending | |
| T4 | S5 gates/suite, S6 report, independent verifier (Risk item 3) | gentle-ai-verify | pending | verification-only: verdict + verified head |

T2 scope: register `compile_kg` with `stackId` (required) mirroring `POST /stacks/:stackId/compile-kg` — schema/description (KG-only, when to use, does not compile wiki), handler reusing the existing core, dispatch + flow-surface entry, union inventory and count surfaces (21 KG / 37 union), docs (`docs/kg-mcp.md`, `docs/mcp-payload-pins.md`, README/stdio if enumerating), tests (args, HTTP-shape parity, refusal tokens, counts, description). Risk: item 3.
T3 scope: optional `documentId` mirroring `POST /stacks/:stackId/documents/:doc_id/compile` via existing per-document core — schema, handler branch, per-document HTTP-shape parity + refusal tests, description/docs update. Risk: item 3.
T1 scope: the ODD feature document itself (created, structurally verified), committed as docs(odd).

## Log

L1. Manager assignment on branch `feat/mcp-compile-kg` (base `320c09b1880ea39439af9dd84a201f73dd0eae79`), verbatim:

Project assignment for branch feat/mcp-compile-kg:

# Assignment — new MCP tool `compile_kg` (mirror of `compile_wiki`, over the existing HTTP/core)

Repo `llm-wiki-compiler`. Base `main` @ `320c09b1880ea39439af9dd84a201f73dd0eae79`. Branch `feat/mcp-compile-kg`, own worktree. **NO PUSH**; base IS current main, so integration will be FF.

## Human request (verbatim intent)
"El humano quiere poder compilar KG por MCP igual que wiki." Reuse the EXISTING core of the HTTP routes — `POST /stacks/:stackId/compile-kg` and, if it exists and applies, the per-document compile `POST /stacks/:stackId/documents/:docId/compile`. **Do NOT duplicate logic and do NOT invent new semantics.**

## First: find the real contract
Investigate (by symbol, file:line) the handler signature(s) of those HTTP routes, their params (is there a `documentId`? body/options?), their response shape/summary (documents/chunks compiled, counters, whatever the core returns) and their refusal tokens/status mapping. Then mirror that into the tool as closely as possible:
- args: `stackId` (required) + `documentId` optional IF the core supports compiling a single document (if it does not, do not invent it — report the fact).
- response: same shape/summary as the HTTP route (serialize exactly what the core returns, per the house pattern used by `replace_document` MCP↔HTTP parity).
- refusals: same tokens as the HTTP route (Class II/refusal mapping as existing tools do).
- **KG only**: it must NOT auto-compile wiki (that is `compile_wiki`). Tool description must say what it does, when to use it (e.g. after `replace_document`/ingest), and that it does not compile wiki.

## Registration and surfaces
- Register in the KG MCP: 20→21 tools KG; union 35→37? NO — union is currently 36 after `replace_document`, so 36→37. Update: `mcp/tools.ts`, dispatch (`mcp/dispatch.ts`), any `handlers.ts` dependency wiring if the compile core needs ports, `flow-surface.ts` / `flow-surface-out-of-flow.ts`, `test/mcp/union-inventory.ts`, docs `docs/kg-mcp.md` (`compile_kg` section + tool counts / "twenty" → "twenty-one"), `docs/mcp-payload-pins.md` (add pins for the new tool's payload/args), README and stdio entrypoint/guide if they enumerate tools, and `docker-images-check.sh` if it enumerates counts.
- Existing HTTP routes stay intact.
- Parity tests: MCP tool result vs HTTP route body for the same stack/document (like `replace-core-put-parity.test.ts` / `stacks-contradictions-resolve.test.ts`), plus inventory/parity tests for the new counts (21 KG / 37 union).
- If the compile core runs a job / requires a DB / spawns work, keep it honest: reuse the exact core entry, do not reimplement.

## Method
- ODD `odd/tasks/mcp-compile-kg.md` on the branch (header; S# quoting this request verbatim; Tasks; Log L1).
- TDD: one RED test per rule (tool exists with the right args; `documentId` optional iff supported; result shape = HTTP shape; refusals tokens; counts 21/37; description states KG-only/no wiki compile), then GREEN, then refactor.
- Gates: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests`, `lint`, `FALLOW_BASE=320c09b1880ea39439af9dd84a201f73dd0eae79 fallow:ci`, `fallow:kg`, `build` (prove any failure is identical at pristine base).
- FULL suite once (gate of record `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH" corepack pnpm exec turbo run test --filter=//`) with parity vs `320c09b1880ea39439af9dd84a201f73dd0eae79`: base measured = **1519 files / 4 skipped · 10995 tests / 5 skipped · 0 failed**; report your counts/delta. If it exits 1 on the documented `[vitest-worker] Timeout calling "onTaskUpdate"` with zero failing tests, record counts/duration and classify UNPROVEN-CLEAN.
- Independent verifier (Risk item 3 — new shared MCP/HTTP contract).
- Work-unit commits (~400 authored lines/slice, tests+docs with behaviour, Conventional Commits), commit per task recorded in the feature doc.

Report: branch/HEAD, diff stat, RED→GREEN evidence, gates, suite counts vs base, verifier verdict, FAILED/SKIPPED/UNPROVEN, Risk. **NO PUSH.**

Closure authorization: You may edit only your own T# row and append one L# entry in the feature document. Here you only create the document; do not mark tasks done. Do not commit. Return status, files_changed, validation (structural readback: file exists, contains `## Specs`, `## Tasks`, `## Log`, `L1.`), skill_resolution: none.

L2. Manager continuation (verbatim):

CONTINUACIÓN A — `feat/mcp-compile-kg` @ base `320c09b1` (0 commits aún; ODD `odd/tasks/mcp-compile-kg.md` creado en el worktree, esperando el gate de convenciones). Al volver: recogé el resultado del gate de convenciones (si murió, relanzalo), commiteá el ODD como T1 (docs(odd)) y seguí con T1→T3: relevar por símbolo el contrato real de `POST /stacks/:stackId/compile-kg` y `POST /stacks/:stackId/documents/:doc_id/compile` (handler, params, `documentId`?, shape de respuesta, tokens de refusal), implementar tool `compile_kg` espejando el core (KG only, sin compilar wiki), registro 21 KG / 37 union + dispatch + flow-surface + union-inventory + docs (`docs/kg-mcp.md`, `docs/mcp-payload-pins.md`, README, stdio, docker-images-check si enumera), paridad MCP/HTTP + tests de inventario, TDD (RED por regla), gates completos, suite completa con paridad vs `320c09b1` (1519 files/4 skipped · 10995 tests/5 skipped · 0 failed), verifier independiente (Risk item 3). No cierres el turno sin empujar la próxima acción o declarar bloqueo. Sin push.

L3. T1 closure: ODD feature document created (92 lines, Specs S1-S6, Contract evidence, Tasks T1-T4, Log L1-L2). Structural readback observed: file exists, headings `## Specs`/`## Tasks`/`## Log`, S1-S6, rows T1-T4, L1. Next step: T2.
