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

S7. Manager scope adjustment (verbatim, Chief decision):

1. **`documentId` opcional SÍ**: el core HTTP tiene compile por documento (`POST /stacks/:stackId/documents/:doc_id/compile`) → el tool debe rutear a ese core single-doc cuando `documentId` está presente. Documentá explícitamente en la descripción del tool y en `docs/kg-mcp.md` que **no es incremental**: re-extrae todos los chunks de ese documento.
2. **`dryRun` opcional**: si la ruta stack-level expone `?dry_run=true` devolviendo el `CompilePlan`, exponé `dryRun?: boolean` en el tool espejando exactamente ese shape (y su semantics de spend brake). Si la ruta single-doc no lo acepta, `dryRun` aplica sólo al path stack-level — verificalo por símbolo y documentá el alcance real.
3. **NO agregar** `skipUnchanged` ni modo `changed`/`mode` ahora: la semántica incremental no existe todavía y va en una feature aparte.

El resto igual: tool `compile_kg` (args `stackId` req + `documentId?` + `dryRun?`), mismo shape/resumen que el HTTP, mismos tokens de refusal, KG only (no compila wiki; eso es `compile_wiki`), descripción con cuándo usarlo tras `replace_document`/ingest; registro 21 KG / 37 union (tools, dispatch, flow-surface + out-of-flow, union-inventory, `docs/kg-mcp.md`, `docs/mcp-payload-pins.md`, README, stdio, docker-images-check si enumera); paridad MCP/HTTP + tests de inventario; ODD actualizado; TDD, gates completos, suite completa con paridad vs `320c09b1` (1519/4 · 10995/5 · 0 failed), verifier independiente (Risk item 3). SIN PUSH.

## Contract evidence (discovered pointers; worker reads source)

- Whole-stack route `POST /stacks/:stackId/compile-kg`: registration `packages/llmwiki-kg/ts/src/routes/ingest/router.ts:199`; handler `createCompileKgHandler → compileStackKg()` at `packages/llmwiki-kg/ts/src/routes/ingest/compile-kg.ts:428`; core `compileStackKg()` at `compile-kg.ts:372` with `compileOneDocument()` at `compile-kg.ts:270` invoking shared `runDocumentCompile()` at `packages/llmwiki-kg/ts/src/routes/ingest/compile-document-core.ts:123`. Params: path `stackId` only; NO `dry_run`, NO body, NO `documentId`. Refusals `{error:{code,message}}` via `sendCompileError` (`compile-error-envelope.ts:22`): 400 `invalid_request`, 404 `unknown_stack`, 404 `stack_inactive`, 503 `stack_lookup_failed`, 409 `busy`, 503 `provider_unavailable`, 500 `internal_error`. A withheld contradiction on this route is NOT a refusal: it becomes `status:"failed"` with `error` (`compile-kg.ts:299-306`). 200 body `CompileKgResultDto` at `compile-kg-models.ts:93`: `stackId`, `documents[{documentId, filename, status, findingsCreated?, edgesRetired?, concepts?, durationMs?, error?, reason?}]`, `totals{documents, compiled, skipped, failed, findingsCreated, durationMs}`.
- Per-document route `POST /stacks/:stackId/documents/:doc_id/compile`: registration `router.ts:198`; handler `createCompileHandler → compileDocument()` at `routes/ingest/compile.ts:649`; `parseDryRun` at `compile.ts:383`; `dry_run=true` → `sendPlanOrRefusal` (`compile.ts:468-508`) returning `CompilePlan`/`CompilePlanDto` at `routes/ingest/models.ts:234-254` (fields snake_case: `dry_run:true`, `planned_chunks`, `planned_chat_requests`, `cap`, `would_refuse`; spend brake, writes nothing); `dry_run=false`/absent → `runDocumentCompile()` (`compile-document-core.ts:123`) → `compileResponse` (`compile-document-core.ts:222`) returning `CompileResultDto` at `models.ts:211` (`document_id`, `chunks_read`, `entities_extracted`, `entities_in_stack`, `relationships_extracted`, `relationships_written`, `relationships_in_stack`, `descriptions_synthesized`, `extraction_pending`, `contradiction_assessment`, `contradiction_findings`, `contradiction_reason`, `contradiction_detail`). Refusals: 422 `{detail:[{type,loc,msg,input}]}` validation; 404 `{detail:"Document <doc> not found in Stack <stack>"}`; 409 `{detail: noStoredChunksDetail}`; 409 `{detail: <IngestBlockedByVerdict message>}`; 409 `{code:"compile_withheld_by_contradiction", message, pending:{tokens,findingIds,nextStep}}` (`compile-block-refusal.ts:47,50,59-73`, WITHHELD_STATUS=409); 409 `{error:{code:"busy",message}}`; 413 `{detail: <cap sentence>}` (OVER_CAP_STATUS `compile.ts:217`); 500 `{detail: <cap defect>}` (INVALID_CAP_STATUS `compile.ts:219`) / plain-text internal error. Only the per-document route accepts `dry_run`; the stack-level route has none.
- Neither compile route triggers wiki compilation (KG-only).
- MCP wiring: one handler file per tool under `packages/llmwiki-kg/ts/src/mcp/`; registry slices (`replace-document-tools.ts` pattern) spread into `MCP_TOOLS` at `packages/llmwiki-kg/ts/src/mcp/tools.ts:317`; dispatch passes raw `dependencies` (`mcp/dispatch.ts:49,54`); DB via `dependencies.database ?? db` + `createTransactionRunner(...)`; reuse the existing exported Express factories (`createCompileKgHandler(deps)` compile-kg.ts:428, `createCompileHandler(deps)` compile.ts:649) through a capturing Request/Response adapter (precedent: `kg-maintenance.ts` synthesize mode), injecting `run`/`decisions`/`findings`/`compileLocks` via an optional `McpDependencies.compile` group mirroring `maintenance` (`mcp/handlers.ts:340,358-384`). `defaultCompileLock` reads env (`core/compile-lock.ts:73-83`); route fixtures inject `createCompileLock(TEST_DATABASE_URL)` (`routes/ingest/compile-kg-fixtures.ts:48-51`).
- flow-surface: `compile` op in `KG_FLOW_SURFACE` declares `POST /stacks/:stackId/documents/:doc_id/compile` with `mcp:{kind:"absent", reason: NO_MCP_INGEST_GATE}`; `POST /stacks/:stackId/compile-kg` is in `KG_OUT_OF_FLOW_ROUTE_GROUPS` (`flow-surface-out-of-flow.ts:209-217`). Decision: declare `mcp:{kind:"present", tools:["compile_kg"]}` on the `compile` op, narrow `NO_MCP_INGEST_GATE` to ingest, update the out-of-flow route reason to name `compile_kg`; `flow-surface.ts` sits at its 399-line ceiling so edits must keep the budget. Enforced by `packages/api/src/parity/flow-surface-parity.test.ts`, `flow-surface-http-direction.test.ts`, `packages/llmwiki-kg/ts/src/mcp/flow-surface-contradictions.test.ts`.
- Counts/docs surfaces: `test/mcp/union-inventory.ts:69` (36 names), `test/mcp/no-graph-inventory.test.ts:59-88,139` (add `compile_kg` to `GRAPH_ONLY_TOOLS`), `packages/llmwiki-kg/ts/src/mcp-tools.test.ts:154-233,240`, `mcp-transport.test.ts:62-88`, `kg-app.test.ts:56-80`, `mcp/supersede-document-probes-surface.test.ts:242-256` (pins 20 / `"36 tools"` / `"twenty"`), `.github/scripts/docker-images-check.sh:29,84-85,94-106`, `docs/kg-mcp.md` (`:23,70-126,146-170,894,1763-1775,2008,2036,2048,2052` + new section), `docs/mcp-payload-pins.md` (new section after `:593`), `README.md:54,78,185`, `docs/guides/mcp-agent-integration.mdx:95,164`, `docs/kg-mcp-stdio-entrypoint.md:15,21,82,162`.
- Parity test precedents: `routes/stacks-flow-http.test.ts:190`, `routes/stacks-contradictions-resolve.test.ts:120-147`, `routes/documents/replace-core-put-parity.test.ts`, `mcp/replace-document.test.ts` + `replace-document-harness.ts`, fixtures `routes/ingest/compile-kg-fixtures.ts`, `ingest-compile-helpers.ts:62-66`. Normalize `durationMs` in parity comparisons.

## Tasks

| Task | Spec | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S5 (ODD feature document `odd/tasks/mcp-compile-kg.md`) | gentle-ai-worker | done | pending close-out |
| T2 | S1-S4 | gentle-ai-worker | done | pending close-out |
| T3 | S3 (`documentId` optional), S4 parity, S5 | gentle-ai-worker | pending | |
| T4 | S5 gates/suite, S6 report, independent verifier (Risk item 3) | gentle-ai-verify | pending | verification-only: verdict + verified head |

T2 scope: register `compile_kg` with `stackId` (required) mirroring `POST /stacks/:stackId/compile-kg` — schema/description (KG-only, when to use, does not compile wiki), handler reusing the existing core (exported handler adapter, new optional `McpDependencies.compile` group), dispatch + flow-surface (`compile` op `mcp:{kind:"present",tools:["compile_kg"]}`, narrow `NO_MCP_INGEST_GATE`, out-of-flow reason update), union inventory and count surfaces (21 KG / 37 union, incl. `GRAPH_ONLY_TOOLS`), docs (`docs/kg-mcp.md`, `docs/mcp-payload-pins.md`, README/stdio guide/docker check), tests (args, HTTP-shape parity for `CompileKgResultDto`, refusal tokens, counts, description). Risk: item 3.
T3 scope: optional `documentId` + `dryRun` mirroring `POST /stacks/:stackId/documents/:doc_id/compile` via existing per-document core — schema, handler branch, per-document HTTP-shape parity (`CompileResultDto`, and `CompilePlan` for `dryRun:true` spend brake) + refusal tests, description/docs update stating single-document compile is NOT incremental (re-extracts all chunks), `dryRun` only on the documentId branch (`dryRun:true` without `documentId` refused with `invalid_request`; `dryRun:false` without `documentId` behaves as absent; no `skipUnchanged`/`changed`/`mode`), results unwrapped per branch (`CompileKgResultDto` | `CompileResultDto` | `CompilePlan`). Risk: item 3.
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

L4. Manager scope adjustment (verbatim):

AJUSTES DE ALCANCE para `compile_kg` (decisión del Chief, a partir del recon B — aplicá esto sobre el ODD y la implementación; nada más cambia):

1. **`documentId` opcional SÍ**: el core HTTP tiene compile por documento (`POST /stacks/:stackId/documents/:doc_id/compile`) → el tool debe rutear a ese core single-doc cuando `documentId` está presente. Documentá explícitamente en la descripción del tool y en `docs/kg-mcp.md` que **no es incremental**: re-extrae todos los chunks de ese documento.
2. **`dryRun` opcional**: si la ruta stack-level expone `?dry_run=true` devolviendo el `CompilePlan`, exponé `dryRun?: boolean` en el tool espejando exactamente ese shape (y su semantics de spend brake). Si la ruta single-doc no lo acepta, `dryRun` aplica sólo al path stack-level — verificalo por símbolo y documentá el alcance real.
3. **NO agregar** `skipUnchanged` ni modo `changed`/`mode` ahora: la semántica incremental no existe todavía y va en una feature aparte.

El resto igual: tool `compile_kg` (args `stackId` req + `documentId?` + `dryRun?`), mismo shape/resumen que el HTTP, mismos tokens de refusal, KG only (no compila wiki; eso es `compile_wiki`), descripción con cuándo usarlo tras `replace_document`/ingest; registro 21 KG / 37 union (tools, dispatch, flow-surface + out-of-flow, union-inventory, `docs/kg-mcp.md`, `docs/mcp-payload-pins.md`, README, stdio, docker-images-check si enumera); paridad MCP/HTTP + tests de inventario; ODD actualizado; TDD, gates completos, suite completa con paridad vs `320c09b1` (1519/4 · 10995/5 · 0 failed), verifier independiente (Risk item 3). SIN PUSH.

L5. Scope-verified contract correction: `dry_run` exists ONLY on the per-document route (`parseDryRun` compile.ts:383 → `CompilePlan` models.ts:234-254, spend brake, writes nothing); the stack-level route accepts no `dry_run` and returns only `CompileKgResultDto`. Consequently `dryRun` applies only when `documentId` is present; `dryRun:true` without `documentId` is refused with the existing `invalid_request` token and `dryRun:false` without `documentId` behaves as absent. Earlier Contract evidence listing `422 bad_request` and `418 withheld` was wrong: neither exists in compile source (`WITHHELD_STATUS = 409`; per-document validation is 422 `{detail}`), corrected above. Result shapes stay unwrapped per branch (`CompileKgResultDto` | `CompileResultDto` | `CompilePlan`) because S3 requires serializing exactly what the core returns. T2/T3 remain pending; T1 stays done.

L6. T2 partial (stack-level `compile_kg`; S1-S4, S7 T2 portion, S5 TDD): implemented the `compile_kg` registry slice (`mcp/compile-kg-tools.ts`: required `stackId` only, description states knowledge-graph compile, does not compile the wiki / `compile_wiki`, and when to use it after `replace_document` or ingest), handler (`mcp/compile-kg.ts`) adapting the exported `createCompileKgHandler` through a minimal capturing request/response adapter with the optional `McpDependencies.compile` group (`run`/`decisions`/`findings`/`compileLocks`), dispatch arm, flow-surface (`compile` op `mcp:{kind:"present",tools:["compile_kg"]}`, `NO_MCP_INGEST_GATE` narrowed to ingest, out-of-flow route reason names `compile_kg`), count surfaces 21 KG / 37 union (`tools.ts`, `test/mcp/union-inventory.ts`, `test/mcp/no-graph-inventory.test.ts`, `mcp-tools.test.ts`, `mcp-transport.test.ts`, `kg-app.test.ts`, `supersede-document-probes-surface.test.ts`, `docker-images-check.sh`), and docs (`docs/kg-mcp.md` new `compile_kg` section + counts, `docs/mcp-payload-pins.md` new section, README, guide, stdio entrypoint). Observed proof: RED 10 failed files / 21 failed tests; GREEN 23 files / 133 tests including new `compile-kg.test.ts`, `compile-kg-mapping.test.ts`, `compile-kg-refusals.test.ts`, `compile-kg-mcp-parity.test.ts`; `tsc --noEmit` clean; `typecheck:kg` clean (948 files, 0 diagnostics); `pnpm run lint` exits 1 with 9 pre-existing ratchet violations in files untouched by T2 (reproduced identically at pristine HEAD in a temp archive; changed files add none). T2 left pending because the required `lint` command is red on base; Commit: pending close-out. S# covered: S1, S2, S3 (stack-level portion only; `documentId`/`dryRun` remain T3), S4, S7 (stack-level registration/counts/docs portion only; S7 items 1-2 deferred to T3), S5 (TDD). Convention: flow-surface compile op mcp present (`compile_kg`) + narrowed ingest gate; refusal mapping — tokenised `{error:{code,message}}` → `{outcome:"refused",reason,message}` with isError unset, tokenless `{detail}`/non-JSON and argument errors (missing/non-string/blank `stackId`) → `errorResult` (malformed non-blank UUID forwarded to route → `invalid_request` refused payload); success 200 `CompileKgResultDto` body unmodified (withheld contradiction stays `status:"failed"` inside it); Express handler adapter via optional `McpDependencies.compile`. Follow-up: probe test `compile-kg-probes.test.ts` added from the independent verifier; focused run of the 5 `compile-kg*` test files passed (5 files / 17 tests, exit 0); independent verifier verdict PASS; `lint` exit 1 with 9 violations in untouched files, byte-identical at pristine base `320c09b1` (documented base-identical exception). T2 closed as done; Commit: pending close-out.
