# feat: MCP `replace_document` tool + wiki compile source_identity guard (W1) and warnings W2-W4

Branch `feat/mcp-replace-document`, base `245291ef6ae19938a0429a271e08581877a6458e`. Status: open.

This document holds 7 tasks (T1-T7).

## Specs

- S1 (A — tool y args): "Nuevo tool MCP `replace_document` (equivalente al `PUT /stacks/:stackId/documents/:documentId`)" con "Args MCP (JSON, sin multipart): `stackId` (req), `documentId` (req), `content` (req string UTF-8 markdown), `filename` (opcional, p.ej. `doc.md`, solo para clasificar extension; default `.md`), `reason`/`actor` opcionales como en reconcile (defaults como los fija hoy la ruta)".
- S2 (A — paridad de core y refusals): "**Mismo core que el PUT** (`K/routes/documents/replace.ts` — `replaceDocument`, `createReplaceHandler`; `replace-write.ts`): NO duplicar logica. Validaciones, Clase I/II, extension normalizada, `hash_conflict`, `already_superseded`, `source_not_updatable`, `invalid_file`, `payload_too_large`, same-content 200 no-op, re-chunk in place + surplus chunks, re-extract, `reconcileDocumentAttributions`, actualizacion `wiki.source_documents` (wikiSource updated/not_linked), respuesta con el mismo shape (`documentId`, `sourceHash`, `chunks`, `retiredEdges`, `wikiSource`)" y "**Refusals**: mismos tokens que el PUT con la forma de error de tools MCP existentes".
- S3 (A — superficie MCP, HTTP PUT intacto, no auto-compila): "**Superficie**: registrar en MCP KG **19→20 tools** (union **35→36**), dispatch, `flow-surface-out-of-flow.ts`/pines de parity, `union-inventory`, `docs/kg-mcp.md`, `docs/mcp-payload-pins.md`, README y tests de inventario/paridad (`flow-surface-parity`, `flow-surface-evidence-citation`, `mcp-tools`, `mcp-transport`, `union-inventory-matches-registries`, `one-image-both-mcp-surfaces`, `mcp-auth-policy`, `no-graph-inventory`, `.github/scripts/docker-images-check.sh`, `docker-images-check-union-record`; docs `kg-mcp.md`, `mcp-payload-pins.md`, `docs/README.md`, `kg-mcp-stdio-entrypoint.md`). Mantener el HTTP PUT existente sin cambios." y "**No auto-compila** (salvo aviso mio si el recon de AgentDocumentor dijera que la UI compila dentro del mismo acto; documentar que el caller puede llamar `compile_wiki`/compile pese a ello, igual que la UI)".
- S4 (W1 — guard source_identity en compile wiki): "**W1**: guard de `source_identity` en el upsert del compile de wiki (`W/dimensions/wiki/page-store.ts:426-461`, colision de slug entre fuentes). Investigar, **reproducir con test**, y arreglar sin pisar paginas de otra fuente (usar `resolveFreeSlug`/equivalente o el criterio que corresponda; si el diseno no cierra, STOP y reportar opciones)."
- S5 (W3 — prosa/flow-surface/docs obsoletos): "**W3**: prosa/flow-surface/docs obsoletos detectados en el recon (p.ej. 'nine names' con 19 tools en flow-surface, citas viejas en `docs/kg-mcp.md`) — corregir."
- S6 (W2 — solo investigacion y propuesta, no implementar sin OK): "**W2**: negacion KG ('no aplica a CU-08' generando arista positiva). Investigar flujo real de polaridad/fuerza (`K/core/graph-prompt.ts:440-445`, `claim-force.ts:64,153-159`, `normalize.ts:82-83`, `replace-extraction.ts:103-108`) y **proponer el fix determinista minimo** (validacion/guard post-extraccion o default conservador de fuerza; no tocar `SemanticClassification`/prompt KG sin justificar). **NO implementar W2 sin OK mio** — presentar opciones en el reporte/contrato. No inventes."
- S7 (W4 — propuesta acotada, no implementar sin OK): "**W4**: SOLO si es aditivo y acotado, proponer vinculo refutacion ← documento fuente en `resolve_contradiction`; si toca pines/consumidor, proponerlo en el contrato y **no implementar sin OK**."
- S8 (restricciones, gates y prosa A1): "Reglas repo: archivos <400 lineas, funciones <40, TS sin any nuevo, tests sin timing, baselines/censos intactos (no tocar typecheck-baseline/eslint-baseline/dupes-baseline), `no addNode/addEdge/...`, `graph_events` append-only, sin CRUD `ontology_*`, no tocar test-wiki-agent/pairs/AgentDocumentor/DB prod, sin llamadas reales a vendor, nunca --no-verify/HUSKY=0."; "Gates completos: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests` (exactamente 2 base), `lint` (exactamente 9 base, ninguna en tocados), `FALLOW_BASE=245291ef corepack pnpm run fallow:ci` (0 introduced), `fallow:kg`, `build`."; "**FULL SUITE** paridad vs `245291ef` (base: Test Files 1511 passed | 4 skipped (1515); Tests 10930 passed | 5 skipped (10935); 0 failed) — turbo exit a archivo + run dir retenido."; "**NO cambiar el contrato A1 de prosa** (`refuted` status-only, sin evento)."

## Tasks

- [x] T1 — S1-S8 — gentle-ai-worker — Create feature contract document `odd/tasks/mcp-replace-document.md` (header, Specs, Tasks, Log) — Commit: pending close-out
- [ ] T2 — S1,S2 — gentle-ai-worker — Implement KG MCP tool `replace_document` reusing PUT replace core, with focused TDD tests — Commit: pending close-out
- [ ] T3 — S3 — gentle-ai-worker — Register tool in KG MCP surface (19→20, union 35→36), parity pins, flow-surface, docs and inventory tests — Commit: pending close-out
- [ ] T4 — S4 — gentle-ai-worker — W1: reproduce with test and fix wiki.pages compile upsert source_identity guard — Commit: pending close-out
- [ ] T5 — S5 — gentle-ai-worker — W3: fix obsolete prose/citations in flow-surface and docs — Commit: pending close-out
- [ ] T6 — S1-S8 — gentle-ai-verify — Independent verification: gates, full-suite parity vs 245291ef, per-S# verdict — Commit: pending close-out
- [ ] T7 — S1-S8 — gentle-ai-worker — Close-out document update (real SHAs, verdict, failed/skipped checks) — Commit: pending close-out

## Log

### L1 — Project assignment for branch feat/mcp-replace-document (verbatim)

Project assignment for branch feat/mcp-replace-document:

Feature autorizada en `llm-wiki-compiler` (`main` base **`245291ef6ae19938a0429a271e08581877a6458e`**). Rama propia `feat/mcp-replace-document`, worktree propio, TDD RED→GREEN, **sin push**. Reglas repo: archivos <400 lineas, funciones <40, TS sin any nuevo, tests sin timing, baselines/censos intactos (no tocar typecheck-baseline/eslint-baseline/dupes-baseline), `no addNode/addEdge/...`, `graph_events` append-only, sin CRUD `ontology_*`, no tocar test-wiki-agent/pairs/AgentDocumentor/DB prod, sin llamadas reales a vendor, nunca --no-verify/HUSKY=0. `K = packages/llmwiki-kg/ts/src`, `W = packages/wiki/src`, `A = packages/api/src`. Verificar por nombre de simbolo (offsets pueden variar: ajustar y anotar, NO STOP; STOP solo si un simbolo no existe o si el diseno no cierra).

## Pedido del humano (verbatim)
"genera un MCP como el de PUT… se quieren los 4 casos cubiertos; lo que mas pega es actualizar fuente; tené en cuenta cómo se hace vía UI; solucioná warnings de otros casos."

## Alcance
**A) Nuevo tool MCP `replace_document` (equivalente al `PUT /stacks/:stackId/documents/:documentId`)**
- **Mismo core que el PUT** (`K/routes/documents/replace.ts` — `replaceDocument`, `createReplaceHandler`; `replace-write.ts`): NO duplicar logica. Validaciones, Clase I/II, extension normalizada, `hash_conflict`, `already_superseded`, `source_not_updatable`, `invalid_file`, `payload_too_large`, same-content 200 no-op, re-chunk in place + surplus chunks, re-extract, `reconcileDocumentAttributions`, actualizacion `wiki.source_documents` (wikiSource updated/not_linked), respuesta con el mismo shape (`documentId`, `sourceHash`, `chunks`, `retiredEdges`, `wikiSource`).
- **Args MCP (JSON, sin multipart)**: `stackId` (req), `documentId` (req), `content` (req string UTF-8 markdown), `filename` (opcional, p.ej. `doc.md`, solo para clasificar extension; default `.md`), `reason`/`actor` opcionales como en reconcile (defaults como los fija hoy la ruta).
- **Refusals**: mismos tokens que el PUT con la forma de error de tools MCP existentes.
- **Superficie**: registrar en MCP KG **19→20 tools** (union **35→36**), dispatch, `flow-surface-out-of-flow.ts`/pines de parity, `union-inventory`, `docs/kg-mcp.md`, `docs/mcp-payload-pins.md`, README y tests de inventario/paridad (`flow-surface-parity`, `flow-surface-evidence-citation`, `mcp-tools`, `mcp-transport`, `union-inventory-matches-registries`, `one-image-both-mcp-surfaces`, `mcp-auth-policy`, `no-graph-inventory`, `.github/scripts/docker-images-check.sh`, `docker-images-check-union-record`; docs `kg-mcp.md`, `mcp-payload-pins.md`, `docs/README.md`, `kg-mcp-stdio-entrypoint.md`). Mantener el HTTP PUT existente sin cambios.
- **No auto-compila** (salvo aviso mio si el recon de AgentDocumentor dijera que la UI compila dentro del mismo acto; documentar que el caller puede llamar `compile_wiki`/compile pese a ello, igual que la UI).
- **ODD**: `odd/tasks/mcp-replace-document.md` (header 2-3 lineas, `## Specs` S# citando verbatim, `## Tasks` T# con S#, route, commit, `## Log` con L1 = este pedido verbatim). Crear antes del primer source write; declarar en una linea cuantas tareas hay.

**B) Warnings de los 4 casos (actualizar fuente / info adicional / contradiccion / refutacion)**
- **W1**: guard de `source_identity` en el upsert del compile de wiki (`W/dimensions/wiki/page-store.ts:426-461`, colision de slug entre fuentes). Investigar, **reproducir con test**, y arreglar sin pisar paginas de otra fuente (usar `resolveFreeSlug`/equivalente o el criterio que corresponda; si el diseno no cierra, STOP y reportar opciones).
- **W2**: negacion KG ('no aplica a CU-08' generando arista positiva). Investigar flujo real de polaridad/fuerza (`K/core/graph-prompt.ts:440-445`, `claim-force.ts:64,153-159`, `normalize.ts:82-83`, `replace-extraction.ts:103-108`) y **proponer el fix determinista minimo** (validacion/guard post-extraccion o default conservador de fuerza; no tocar `SemanticClassification`/prompt KG sin justificar). **NO implementar W2 sin OK mio** — presentar opciones en el reporte/contrato. No inventes.
- **W3**: prosa/flow-surface/docs obsoletos detectados en el recon (p.ej. 'nine names' con 19 tools en flow-surface, citas viejas en `docs/kg-mcp.md`) — corregir.
- **W4**: SOLO si es aditivo y acotado, proponer vinculo refutacion ← documento fuente en `resolve_contradiction`; si toca pines/consumidor, proponerlo en el contrato y **no implementar sin OK**.
- **NO cambiar el contrato A1 de prosa** (`refuted` status-only, sin evento).

## Orden y cierre
- Empeza por el contrato ODD (T1) + decisiones; implementa **A + W1 + W3** directo; para **W2/W4** espera OK con opciones propuestas (podes entregar el reporte con A/W1/W3 cerrados + contrato y opciones W2/W4, o si preferis, parar tras el contrato para OK; prioriza implementar A/W1/W3).
- Gates completos: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests` (exactamente 2 base), `lint` (exactamente 9 base, ninguna en tocados), `FALLOW_BASE=245291ef corepack pnpm run fallow:ci` (0 introduced), `fallow:kg`, `build`.
- **FULL SUITE** paridad vs `245291ef` (base: Test Files 1511 passed | 4 skipped (1515); Tests 10930 passed | 5 skipped (10935); 0 failed) — turbo exit a archivo + run dir retenido.
- Verifier independiente.
- Commits en slices, close-out doc, **sin push**.
Reporte: branch + HEAD, SHAs, `diff --stat`, contrato S# implementado (file:line), RED/GREEN, gates, full suite + paridad, opciones W2/W4, FAILED/SKIPPED/UNPROVEN, Risk.
