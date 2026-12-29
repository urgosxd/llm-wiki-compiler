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
| [x] T1 | S1, S5 | gentle-ai-worker | pending close-out |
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

### L2 — T1 (S1, S5): OpenRouter provider block env + payload

- **Cubierto:** T1, S1 (bloque `provider` OpenRouter por env) y S5 (tests RED→GREEN de parseo/payload). S2-S4/S6/S7 quedan para T2-T5.
- **Decisiones implementadas:**
  - Parseo en `EnvSchema` de `K/config.ts` con los 4 literales exactos `LLMWIKI_OPENROUTER_ONLY`, `LLMWIKI_OPENROUTER_PROVIDER_ORDER`, `LLMWIKI_OPENROUTER_ALLOW_FALLBACKS`, `LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS`; `config` singleton los lee vía `bridgeEnvWithWikiCredentials(process.env)` (spread preserva las claves). Verificado que ningún otro schema de env del repo los rechaza (solo `packages/llmwiki-kg/ts/src/config.ts` usa Zod sobre env; `packages/wiki/src/project/config.ts` valida JSON de proyecto; `load-environment.ts` solo carga dotenv).
  - CSV (ONLY/PROVIDER_ORDER): split `,`, trim, drop vacíos, dedupe preservando primera ocurrencia; vacío/ausente -> `undefined`.
  - Booleanos (ALLOW_FALLBACKS/REQUIRE_PARAMETERS): case-insensitive; truthy `1/true/yes/on` -> `true`; falsy `0/false/no/off` -> `false`; vacío/ausente -> `undefined`; inválido -> issue Zod nombrando la variable. `false` explícito se emite como `allow_fallbacks: false`.
  - Conflicto ONLY+ORDER: `.superRefine()` a nivel objeto sobre `EnvSchema`, path `LLMWIKI_OPENROUTER_PROVIDER_ORDER`, mensaje nombra ambas variables; `parseConfig` lanza `ZodError` (fail-fast antes de cualquier request, no solo en `validateConfig`).
  - Detección OpenRouter: `isOpenRouterEndpoint` = `new URL(endpoint).hostname === "openrouter.ai"` exacto, try/catch -> `false`, nunca lanza. Builder puro sin defaults que emite solo claves seteadas (orden estable `order`, `only`, `allow_fallbacks`, `require_parameters`) y devuelve `undefined` si no hay ninguna; wrapper `openRouterProviderBlock(endpoint)` lee `config` al estilo `strict-policy.ts`.
  - `openAiToolPayload` recibe el endpoint ya resuelto por `callTool` y aplica `...(provider ? { provider } : {})`; Anthropic intacto; sin env o host no-OR el payload es byte-idéntico (test diferencial).
- **Offsets:** anclas base coincidieron exactamente (`config.ts` EnvSchema :74, ConfigValidationError :319, parseConfig :330; `tool-call.ts` anthropicToolPayload :28, openAiToolPayload :50, openAiToolArguments :87, callTool :123). Post-edición: `config.ts` EnvSchema :123, `.superRefine` :218, ConfigValidationError :395, parseConfig :406; `tool-call.ts` openAiToolPayload :56, openAiToolArguments :100, callTool :136; `openrouter-provider.ts` isOpenRouterEndpoint :54, buildOpenRouterProviderBlock :72, openRouterProviderBlock :97.
- **RED observado:** `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/llm packages/llmwiki-kg/ts/src/config.test.ts --maxWorkers=1` -> exit 1; `Test Files 3 failed | 6 passed (9)`, `Tests 8 failed | 95 passed (103)`: fallos en `config.test.ts` (CSV/booleanos/conflicto only+order), `openrouter-payload.test.ts` (provider ausente en OR, order, false explícito, 2 errores de config que no lanzaban ZodError) y `openrouter-provider.test.ts` (módulo inexistente).
- **GREEN observado:** mismo comando -> exit 0; `Test Files 9 passed (9)`, `Tests 109 passed (109)` (incluye `openrouter-payload.test.ts` 9 tests, `openrouter-provider.test.ts` 6 tests, `config.test.ts` 44 tests).
- **Typecheck:** `corepack pnpm exec tsc --noEmit` -> exit 0. `corepack pnpm run typecheck:kg` -> primer intento exit 1 por `exactOptionalPropertyTypes` en `OpenRouterProviderSettings` (dos TS2379: wrapper y test); corregido agregando `| undefined` a las propiedades opcionales; re-run exit 0 (`923 files checked; 0 diagnostics baselined ... no regression`).
- **Archivos:** `packages/llmwiki-kg/ts/src/config.ts`, `packages/llmwiki-kg/ts/src/config.test.ts`, `packages/llmwiki-kg/ts/src/core/llm/tool-call.ts`, `packages/llmwiki-kg/ts/src/core/llm/openrouter-provider.ts`, `packages/llmwiki-kg/ts/src/core/llm/openrouter-provider.test.ts`, `packages/llmwiki-kg/ts/src/core/llm/openrouter-payload.test.ts`.
- **Próximo paso:** T2 (S2, S5): knobs `LLMWIKI_KG_EXTRACTION_MAX_TOKENS` y `LLMWIKI_KG_EXTRACTION_REASONING_EFFORT` en `tool-call.ts`/`complete.ts` con precedencia arg > env > 4096.

### L3 — T1 (S1, S5): fix round por BLOCKER de lint del verifier independiente

- **Blocker recibido:** `result:t1-independent-verify#7` devolvió BLOCKER por 2 violaciones nuevas de `max-lines-per-function` (máx 39 líneas efectivas, `describe` cuenta) en `packages/llmwiki-kg/ts/src/core/llm/openrouter-payload.test.ts`: describe en :102-219 = 104 líneas efectivas y describe en :221-265 = 40 líneas efectivas. S7 exige paridad de lint con base (sin violaciones nuevas).
- **Fix aplicado (solo tests; sin cambios de producción):**
  - `openrouter-payload.test.ts` reestructurado en 4 `describe` chicos y helpers `callAndCapture`/`rejection`; se conservaron los 9 tests y todas sus aserciones (payload en OR, orden de claves, false explícito, byte-identidad sin env/no-OR, ausencia en gateway no-OR/OpenAI/Anthropic, ZodError only+order y bool inválido con 0 requests). Líneas efectivas del archivo: 201.
  - Nuevo `packages/llmwiki-kg/ts/src/core/llm/openrouter-provider-edges.test.ts` (159 líneas efectivas) con los probes durables del verifier: CSV vacío/espacios/comma-only tratado como unset sin falso conflicto only+order; booleanos con trim case-insensitive e inválidos rechazados nombrando la variable; only+order fail-fast en path Anthropic antes de cualquier request (0 fetch); provider solo en backend inyectado `openrouter.ai` y ausente en inyectado no-OR; provider omitido en URL lookalike e inparseable con env set.
- **Evidencia GREEN/lint/typecheck (post-fix):**
  - `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/llm packages/llmwiki-kg/ts/src/config.test.ts --maxWorkers=1` -> exit 0; `Test Files 10 passed (10)`, `Tests 114 passed (114)` (incluye `openrouter-provider-edges.test.ts` 5 tests).
  - `corepack pnpm run lint` -> exit 1; imprime exactamente las 9 violaciones base en 6 archivos y 8 entradas file/rule (`document-consolidation.ts` max-lines-per-function x2, `flip-certificate.ts` max-lines + max-lines-per-function, `live-projection.test.ts`, `verdict-writers.test.ts`, `source-forget.test.ts` max-lines + max-lines-per-function, `page-removal-retires-graph.test.ts`), ninguna en archivos tocados; las 2 violaciones previas de `openrouter-payload.test.ts` ya no aparecen y no hay violaciones nuevas vs base.
  - `corepack pnpm run typecheck:kg` -> exit 0; `924 files checked; 0 diagnostics baselined across 0 entries ... no regression`.
  - `corepack pnpm exec tsc --noEmit` -> exit 0 (nota: root tsconfig no incluye `packages/llmwiki-kg/ts`; el check real del paquete es `typecheck:kg`).
- **Archivos tocados en esta ronda:** `openrouter-payload.test.ts`, `openrouter-provider-edges.test.ts`, `odd/tasks/kg-extraction-toolcall-routing.md`. Sin cambios en código de producción. T1 permanece `[x]`; commit sigue `pending close-out`.
- **Próximo paso:** T2 (S2, S5).
