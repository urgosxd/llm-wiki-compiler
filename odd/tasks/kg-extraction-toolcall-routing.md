# Feature: kg-extraction-toolcall-routing

Branch: `feat/kg-extraction-toolcall-routing` · Base: `main` @ `27781a94efde78cef8f6862f90936707a226a8a3` · Contract approved by Chief.

Bug: HTTP 200 with empty `tool_calls` on OpenRouter because providers that do not support `tool_choice: "required"` get routed; fixed by a configurable OpenRouter `provider` block, opt-in extraction knobs, and an enriched no-tool-call error.

## Specs

**S1 Bloque `provider` de OpenRouter configurable por env.** Solo path OpenAI, detectado por **hostname `openrouter.ai`** de la URL resuelta; Anthropic nunca; sin setear o no-OR -> payload **byte-identico**. Envs: `LLMWIKI_OPENROUTER_ONLY` y `LLMWIKI_OPENROUTER_PROVIDER_ORDER` (CSV, trim, dedupe; **`only`+`order` juntos -> error de config claro, no se manda request**), `LLMWIKI_OPENROUTER_ALLOW_FALLBACKS`, `LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS` (bool `1/true/yes/on`; invalido -> error de config claro o default documentado — elegi y documenta). Helper en `K/core/llm/` que arme `{order?, only?, allow_fallbacks?, require_parameters?}` solo con claves seteadas + **spread condicional** en `openAiToolPayload`. **Sin default de routing** (compat). Documentar en `environment-variables.mdx` y feature doc; el owner setea en prod `REQUIRE_PARAMETERS=true`, `ALLOW_FALLBACKS=false` y `ONLY`/`ORDER` con proveedores aptos (p.ej. deepinfra, cohere).

**S2 Knobs opt-in de extraccion.** `LLMWIKI_KG_EXTRACTION_MAX_TOKENS` (entero positivo; invalido/vacio -> 4096) consumido en `callTool`/`openAiToolPayload`; `LLMWIKI_KG_EXTRACTION_REASONING_EFFORT` (`none|minimal|low|medium|high|xhigh`) emitido solo si seteado, en **ambos paths OpenAI** (`tool-call.ts` y `complete.ts`). **NO cambiar defaults** (4096). Documentar que `reasoning_effort` top-level puede no ser aceptado por algunos modelos OpenRouter (no inventes `reasoning:{effort}`; anotar la limitacion).

**S3 Error enriquecido en `openAiToolArguments`.** Mantener base `response contains no tool call` + sufijos estructurados con `finish_reason`, `provider` top-level (si viene) y extracto acotado (~200 chars, single-line, sin secretos) de `message.content` (solo si non-empty). **Mapear `finish_reason === "length"` a `LlmBudgetExhaustedError`** (no-retry, consistente con `complete.ts:117-118`). No volcar body completo.

**S4 Retry.** Mantener predicado actual (no-tool-call sigue transiente); `length` deja de reintentar al mapear a budget exhausted.

**S5 Tests RED→GREEN (fetch stub, sin llamadas reales).** Payload con bloque provider en OR y ausencia exacta en no-OR/anthropic/env unset; parseo de las 6 envs + errores de config (only+order, bool invalido); max_tokens/reasoning_effort solo si seteados; error con finish_reason/provider/extracto acotado/truncado; no-tool-call transiente 3 intentos; `finish_reason=length` -> `LlmBudgetExhaustedError` sin 3 intentos; `openAiToolPayload`/default 4096 pineados.

**S6 Docs/ODD.** Feature doc `odd/tasks/kg-extraction-toolcall-routing.md` (S#/T#/Log con este pedido y decisiones; forma de compile-job.md), filas en `docs/configuration/environment-variables.mdx` (secciones KG), y **que setear el owner en prod + como verificar** (recompilar; si persistiera, `LLMWIKI_KG_EXTRACTION_MAX_TOKENS` mayor/reasoning_effort).

**S7 Cierre.** Gates completos: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests` (solo 2 base), `lint` (exactamente 9 base, ninguna en tocados), `FALLOW_BASE=27781a94 corepack pnpm run fallow:ci` (0 introduced), `fallow:kg`, `build`. **FULL SUITE** paridad vs `27781a94` (base: Test Files 1501 passed | 4 skipped (1505); Tests 10853 passed | 5 skipped (10858); 0 failed) — turbo exit a archivo + run dir retenido. Verifier independiente si toca payload compartido (`Risk: item 3`). Commits en slices (Conventional Commit), close-out doc. Sin push. El consumidor no cambia.

## Tasks

| T# | Spec | Route | Commit |
| --- | --- | --- | --- |
| [ ] T1 | S1, S5 | gentle-ai-worker | pending close-out |
| [ ] T2 | S2, S5 | gentle-ai-worker | pending close-out |
| [ ] T3 | S3, S4, S5 | gentle-ai-worker | pending close-out |
| [ ] T4 | S6 | gentle-ai-worker | pending close-out |
| [ ] T5 | S7 | gentle-ai-worker | pending close-out |

## Log

### L1 — el pedido original, verbatim

````text
Project assignment for branch feat/kg-extraction-toolcall-routing:

Implement FIX kg-extraction-toolcall-routing en `llm-wiki-compiler`. Base: **`main` @ `27781a94efde78cef8f6862f90936707a226a8a3`**. Rama propia (`feat/kg-extraction-toolcall-routing`), worktree propio, **sin push**. Reglas: TDD RED→GREEN, archivos <400 lineas, funciones <40, TS sin `any` nuevo, vitest serial, baselines/censos intactos, sin `addNode/addEdge/...`, `graph_events` append-only, sin CRUD `ontology_*`, no tocar `test-wiki-agent`/`pairs`/`AgentDocumentor`/DB prod, **sin llamadas reales de vendor** (fetch stub), nunca `--no-verify`/`HUSKY=0`. Verificar file:line antes de tocar; si difiere, STOP y reportar. `K = packages/llmwiki-kg/ts/src`.

## Contexto verificado (recon)
- Bug prod: recompile -> paso kg failed: `extraction failed for all 2 chunk(s): provider unavailable after 3 attempts: https://openrouter.ai/api/v1/chat/completions response contains no tool call...`. Causa: HTTP 200 con `choices[0].message.tool_calls` vacio aunque se manda `tool_choice:"required"`; OpenRouter enruta a proveedores que no soportan required; y `max_tokens=4096` fijo sin `reasoning_effort`.
- `K/core/llm/tool-call.ts:87-99` `openAiToolArguments` lee solo `choices[0].message.tool_calls[0].function.arguments`; si falta lanza `LlmError(`${endpoint} response contains no tool call`)` en **:96**, status undefined; descarta finish_reason, provider, message.content, usage. `complete.ts:117-118` si detecta `finish_reason==="length"` -> `LlmBudgetExhaustedError`.
- `openAiToolPayload` `tool-call.ts:50-72`: messages, stream:false, model, temperature 0.1 (`constants.ts:28`), tools (strict opcional), `tool_choice:"required"` (:68), `parallel_tool_calls:false`, `max_tokens` (:70); NO emite provider/reasoning_effort. Path Anthropic separado (:28-37,:130-137).
- `constants.ts:20` `EXTRACTION_MAX_TOKENS=4096`; default `callTool` (:123-127); callers `core/graph-extraction.ts:273,336`.
- `core/llm/endpoints.ts:24-70`: gateway -> `${GATEWAY_URL}/chat/completions` + GATEWAY_API_KEY; openai URL fija; anthropic URL fija; OpenRouter solo con gateway + GATEWAY_URL=https://openrouter.ai/api/v1. NO hay deteccion de OpenRouter en codigo.
- `K/config.ts`: EXTRACTION_PROVIDER:103 (default anthropic), EXTRACTION_MODEL:102, OPENAI_API_KEY:107, ANTHROPIC_API_KEY:108, GATEWAY_URL:109, GATEWAY_API_KEY:110, EXTRACTION_STRICT_SCHEMA:151. LLMWIKI_OPENROUTER* ausente.
- Retry `core/llm/retry.ts`: TRANSIENT_ATTEMPTS=3 (:45), backoff 200ms (:48), withProviderRetry (:145-172), isTransientProviderFailure (:100-107): LlmBudgetExhaustedError false; status undefined true; 429 true; >=500 true. El no-tool-call de :96 es transiente -> 3 intentos payload identico; mensaje `provider unavailable after 3 attempts: ${last.message}`.
- `kg-extraction-budget.md` S1/S6/S7 prohibe re-subir el default 4096.

## Decisiones del Chief (implementar exactamente)
**1. Bloque `provider` de OpenRouter configurable por env** (solo path OpenAI, detectado por **hostname `openrouter.ai`** de la URL resuelta; Anthropic nunca; sin setear o no-OR -> payload **byte-identico**):
- `LLMWIKI_OPENROUTER_ONLY` y `LLMWIKI_OPENROUTER_PROVIDER_ORDER` (CSV, trim, dedupe; **`only`+`order` juntos -> error de config claro, no se manda request**), `LLMWIKI_OPENROUTER_ALLOW_FALLBACKS`, `LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS` (bool `1/true/yes/on`; invalido -> error de config claro o default documentado — elegi y documenta).
- Helper en `K/core/llm/` que arme `{order?, only?, allow_fallbacks?, require_parameters?}` solo con claves seteadas + **spread condicional** en `openAiToolPayload`. **Sin default de routing** (compat). En prod el owner setea `REQUIRE_PARAMETERS=true`, `ALLOW_FALLBACKS=false` y `ONLY`/`ORDER` con proveedores aptos (p.ej. deepinfra, cohere). Documentar en `environment-variables.mdx` y feature doc.
**2. Knobs opt-in de extraccion:** `LLMWIKI_KG_EXTRACTION_MAX_TOKENS` (entero positivo; invalido/vacio -> 4096) consumido en `callTool`/`openAiToolPayload`; `LLMWIKI_KG_EXTRACTION_REASONING_EFFORT` (`none|minimal|low|medium|high|xhigh`) emitido solo si seteado, en **ambos paths OpenAI** (`tool-call.ts` y `complete.ts`). **NO cambiar defaults** (4096). Documentar que `reasoning_effort` top-level puede no ser aceptado por algunos modelos OpenRouter (no inventes `reasoning:{effort}`; anotar la limitacion).
**3. Error enriquecido en `openAiToolArguments`:** mantener base `response contains no tool call` + sufijos estructurados con `finish_reason`, `provider` top-level (si viene) y extracto acotado (~200 chars, single-line, sin secretos) de `message.content` (solo si non-empty). **Mapear `finish_reason === "length"` a `LlmBudgetExhaustedError`** (no-retry, consistente con `complete.ts:117-118`). No volcar body completo.
**4. Retry:** mantener predicado actual (no-tool-call sigue transiente); `length` deja de reintentar al mapear a budget exhausted.
**5. Tests RED→GREEN (fetch stub, sin llamadas reales):** payload con bloque provider en OR y ausencia exacta en no-OR/anthropic/env unset; parseo de las 6 envs + errores de config (only+order, bool invalido); max_tokens/reasoning_effort solo si seteados; error con finish_reason/provider/extracto acotado/truncado; no-tool-call transiente 3 intentos; `finish_reason=length` -> `LlmBudgetExhaustedError` sin 3 intentos; `openAiToolPayload`/default 4096 pineados.
**6. Docs/ODD:** feature doc nuevo `odd/tasks/kg-extraction-toolcall-routing.md` (S#/T#/Log con este pedido y decisiones; forma de compile-job.md), filas en `docs/configuration/environment-variables.mdx` (secciones KG), y **que setear el owner en prod + como verificar** (recompilar; si persistiera, `LLMWIKI_KG_EXTRACTION_MAX_TOKENS` mayor/reasoning_effort).

## Cierre
- Gates completos: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests` (solo 2 base), `lint` (exactamente 9 base, ninguna en tocados), `FALLOW_BASE=27781a94 corepack pnpm run fallow:ci` (0 introduced), `fallow:kg`, `build`.
- **FULL SUITE** paridad vs `27781a94` (base: Test Files 1501 passed | 4 skipped (1505); Tests 10853 passed | 5 skipped (10858); 0 failed) — turbo exit a archivo + run dir retenido.
- Verifier independiente si toca payload compartido (`Risk: item 3`). Commits en slices (Conventional Commit), close-out doc. Sin push. El consumidor no cambia.
Reporte: branch + HEAD, SHAs, `diff --stat`, contrato implementado (file:line), RED/GREEN, gates, full suite + paridad, FAILED/SKIPPED/UNPROVEN, Riesgo.
````
