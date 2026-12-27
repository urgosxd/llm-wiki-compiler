# contradiction-force-rejected-autoretire

**Branch:** `fix/contradiction-force-rejected-autoretire` · **Base:** `main` @ `348ed53f0ea53a62a6f8043147c742dd736c98a5`

Single component repo (`llm-wiki-compiler`); no push, core `test-wiki-agent` FROZEN, ratchet baselines intact, never `--no-verify`/`HUSKY=0`.

## Specs

S1. Verbatim, assignment scope + Contexto verificado + Cambio 1 PRESENTACION:

```text
Project assignment for branch fix/contradiction-force-rejected-autoretire:

Implement UNIT DE FIX (3 cambios + tests rojos + ODD + gates + suite) en llm-wiki-compiler. Base: **`main` @ `348ed53f0ea53a62a6f8043147c742dd736c98a5`**. Rama nueva propia, **sin push**, core `test-wiki-agent` FROZEN, baselines de ratchet intactos, nunca `--no-verify`/`HUSKY=0`, no generic graph mutation, `graph_events` append-only, no CRUD directo en `ontology_*`. Verificar cada file:line antes de tocar; si algo difiere, STOP y reportar. K = `packages/llmwiki-kg/ts/src`.

## Contexto verificado (recon de codigo + prod read-only)
- Finding HIGH real en prod (`kgf:4acc7b0ba18e3941`): `direct_contradiction` por dos aristas `CONTAINS` mismo from(6ce1524c 'MoSCoW Priority for User Stories') -> to(e245a21b 'HU-13 is Should'), mismo doc, **polarity positive vs negative** (modality ambas asserted), ambas **`ontology_verdict=rejected` (`SUBJECT_TYPE_NOT_IN_DOMAIN`, tipo ofensor DOCUMENT)** pero vivas; el message se veia identico porque `statementOf` no muestra el force.
- `guards.ts:555,570,577-578` (`sameObject` = `claimA.objectId === claimB.objectId`; `isOpposed` `:323` sobre `OPPOSED_MODALITY_POLARITY_PAIRS` `guards.ts:244-251`); `candidates.ts:239-243` (`visitOfPair` exige force opuesto; aristas identicas no disparan); `candidates.ts:526` (same-object only).
- `statementOf` `K/core/lint/semantic-contradiction.ts:122-127`; `messageOf` `:165-172`; segundo formateo `:257`; `findingOf` `:196`.
- Scan/filtro: `neighbourhood-on-transaction.ts:128-140`, `candidates.ts` (`visitOfPair :239-243`, `pairKey :186-200`); multivalued suprime en `evaluate.ts:568,597-598`; persist `compile-stages.ts:195`; upsert `contradiction-store.ts:203-238`, `:415,429-430`; estados `:147-155`; resolve route `stacks.ts:692` / `stacks-contradictions.ts:170`; GET `stacks.ts:691` -> `stacks-contradictions.ts:141,154` -> `contradiction-store.ts:593`; HIGH blocks `contradiction-store.ts:501`, `mcp/contradiction-blocks.ts:249`; `stored-contradictions.ts:185` (solo HIGH).
- Stack de prod: ontologia declarada, `LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES` con PART_OF; epistemologia: la supresion multi-valorado y el cap ya funcionan — NO romperlos.

## Cambios requeridos
### 1. PRESENTACION — `statementOf` muestra el force
`statementOf` (`K/core/lint/semantic-contradiction.ts:122-127`) debe mostrar **modality/polarity** cuando dos aserciones difieren en eso — p.ej. `"S" CONTAINS "O" [negative/asserted]` (o formato que elijas, consistente con `messageOf :165-172` y el otro formateo `:257`). Criterio: dos aristas que difieren solo en force NO deben renderizar texto identico; las que coinciden en force pueden quedar iguales o con el force (elegi y documenta). Actualizar TODOS los tests/pins de prosa/message exacto que se rompan; documentar en `docs/ingest-api-contract.md`/health si aplica; **verificar que no se rompe la prosa pineada del consumidor/Pair si la hay** (buscar pins del string `makes two assertions`).
```

S2. Verbatim, Cambio 2 SCAN:

```text
### 2. SCAN — excluir aristas `ontology_verdict=rejected`
Excluir del scan de contradicciones las aristas con `ontology_verdict=rejected` (evaluar TODAS las rejected, no solo `SUBJECT_TYPE_NOT_IN_DOMAIN`, y documentar la decision). Encontrar el/los lugares donde se traen/filtran las aristas del scan (`neighbourhood-on-transaction.ts:128-140` / `candidates.ts` / SQL) y agregar el filtro ahi (preferir el punto mas temprano: el SQL o el filter de aristas vivas). **Test rojo:** par `CONTAINS` con objeto tipo DOCUMENT fuera de domain, aristas `rejected` positive+negative (como el caso prod) **NO genera candidatos ni findings ni verdicts**; par con aristas aceptadas (`ontology_verdict` null/accepted) SI. Borde: arista rejected no debe afectar el pairing de otras aristas validas del mismo sujeto.
```

S3. Verbatim, Cambio 3 AUTO-RETIRO:

```text
### 3. AUTO-RETIRO de findings que ya no son candidatos
Al terminar el assessment (`persist compile-stages.ts:195` / `contradiction-store.ts:203-238`), los findings `reported` de ese stack cuyo par **ya no es candidato** (aristas retiradas/rejected, o par ahora suprimido por multi-valorado/exclusivo) deben **dejar de figurar como `reported`**: disenar la transicion de status y `resolved_at` (p.ej. status `auto_retired` o `superseded`, con historico conservado — NO borrar filas). Criterios:
- `GET /stacks/:id/contradictions` (`contradiction-store.ts:593`) y la UI deben reflejarlo como **no-pendiente** (documentar el contrato: campo status nuevo y si se filtra/ordena); **revisar el CHECK de la tabla** (`db/schema.sql` en `kg_contradiction_findings.status`) — si necesita migracion para un literal nuevo, agregar migration registrada en `scripts/apply-schemas.sh` + `schema.sql` + registry (y justificar); si preferis reusar un estado existente, justificar.
- Los **HIGH blocks** de findings auto-retirados no deben quedar abiertos (`contradiction-store.ts:501`, `mcp/contradiction-blocks.ts:249`), ni las preguntas/contested.
- **Test rojo:** finding `reported` + aristas rejected/o par multi-valorado -> tras re-assess queda auto-retirado (historico conservado, `resolved_at` seteado); finding con par vigente queda `reported`. Borde: findings de otros stacks intactos; re-assess no re-abre un auto-retirado si el par sigue no-candidato (idempotente); findings **resueltos a mano** (`resolve`) NO se pisan; un finding auto-retirado cuyo par vuelve a ser candidato: decidir (documentar) y pinear con test.
```

S4. Verbatim, Cambio 4 ODD, tests, gates, suite + Reporte:

```text
### 4. ODD, tests, gates, suite
- Feature doc `odd/tasks/<slug>.md` (Specs `S#` citando este contrato, Tasks, **`## Pair` addendum** con los 3 cambios + status de auto-retiro, Log L1 = este pedido verbatim); census si algun pin lo exige; close-out.
- Tests primero (RED observado por cada uno de los 3), GREEN, luego gates: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests` (solo 2 base), `lint` (exactamente 9 base, ninguna en archivos tocados), `FALLOW_BASE=348ed53f corepack pnpm run fallow:ci` (0 introduced), `fallow:kg`, `build`.
- **FULL SUITE** con paridad vs `348ed53f` (**Test Files 1471 passed | 4 skipped (1475); Tests 10632 passed | 5 skipped (10637); 0 failed**) — capturar turbo exit a archivo, run dir retenido; comando turbo `//#test`.
- **Verifier independiente** (Risk item 3: nuevo status/contrato en findings, filtro de scan, cambio de message; y cualquier migracion). Commits en slices con Conventional Commit; el ultimo cierra la feature. No push.

Reporte: branch + HEAD sha, commits, `diff --stat`, RED/GREEN por cambio, gates, full suite + run dir + turbo exit + paridad, **semantica exacta de auto-retiro (status literal, resolved_at, efectos en GET/blocks/MCP, migracion si la hubo)**, FAILED/SKIPPED/UNPROVEN, Risk.
```

## Pair

Status auto-retiro: pending design (T4)

Single component repo: `llm-wiki-compiler` (core `test-wiki-agent` is FROZEN and out of scope for this branch). This Pair addendum records the 3 changes and the auto-retiro status.

- **Change 1 — PRESENTACION (T2, S1):** `statementOf` shows modality/polarity when two assertions differ in force, consistent with `messageOf` and the second formatter; prose/message pins and docs updated.
- **Change 2 — SCAN (T3, S2):** the contradiction scan excludes edges with `ontology_verdict=rejected` (all rejection reasons, not only `SUBJECT_TYPE_NOT_IN_DOMAIN`); accepted/null edges keep pairing.
- **Change 3 — AUTO-RETIRO (T4, S3):** `reported` findings of the stack whose pair is no longer a candidate stop being `reported` after assessment (status transition + `resolved_at`, history kept, no row deletion; HIGH blocks, questions and contested closed). Status literal and migration decision are pending design (T4) and will be recorded here.

## Tasks

| Task | Spec | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S4 | gentle-ai-worker | done | pending close-out — create feature contract (this task) |
| T2 | S1 | gentle-ai-worker | done | pending close-out — statementOf shows modality/polarity force |
| T3 | S2 | gentle-ai-worker | done | pending close-out — scan excludes ontology_verdict=rejected edges |
| T4 | S3 | gentle-ai-worker | pending | pending close-out — auto-retire findings whose pair is no longer a candidate |
| T5 | S4 | gentle-ai-worker | pending | pending close-out — RED/GREEN evidence + all static gates + full suite parity |
| T6 | S4 | gentle-ai-verify | pending | pending close-out — independent feature verification (Risk item 3) |
| T7 | S4 | gentle-ai-worker | pending | pending close-out — close-out fill SHAs/verdicts (docs-only) |

## Log

L1. Verbatim assignment request:

```text
Project assignment for branch fix/contradiction-force-rejected-autoretire:

Implement UNIT DE FIX (3 cambios + tests rojos + ODD + gates + suite) en llm-wiki-compiler. Base: **`main` @ `348ed53f0ea53a62a6f8043147c742dd736c98a5`**. Rama nueva propia, **sin push**, core `test-wiki-agent` FROZEN, baselines de ratchet intactos, nunca `--no-verify`/`HUSKY=0`, no generic graph mutation, `graph_events` append-only, no CRUD directo en `ontology_*`. Verificar cada file:line antes de tocar; si algo difiere, STOP y reportar. K = `packages/llmwiki-kg/ts/src`.

## Contexto verificado (recon de codigo + prod read-only)
- Finding HIGH real en prod (`kgf:4acc7b0ba18e3941`): `direct_contradiction` por dos aristas `CONTAINS` mismo from(6ce1524c 'MoSCoW Priority for User Stories') -> to(e245a21b 'HU-13 is Should'), mismo doc, **polarity positive vs negative** (modality ambas asserted), ambas **`ontology_verdict=rejected` (`SUBJECT_TYPE_NOT_IN_DOMAIN`, tipo ofensor DOCUMENT)** pero vivas; el message se veia identico porque `statementOf` no muestra el force.
- `guards.ts:555,570,577-578` (`sameObject` = `claimA.objectId === claimB.objectId`; `isOpposed` `:323` sobre `OPPOSED_MODALITY_POLARITY_PAIRS` `guards.ts:244-251`); `candidates.ts:239-243` (`visitOfPair` exige force opuesto; aristas identicas no disparan); `candidates.ts:526` (same-object only).
- `statementOf` `K/core/lint/semantic-contradiction.ts:122-127`; `messageOf` `:165-172`; segundo formateo `:257`; `findingOf` `:196`.
- Scan/filtro: `neighbourhood-on-transaction.ts:128-140`, `candidates.ts` (`visitOfPair :239-243`, `pairKey :186-200`); multivalued suprime en `evaluate.ts:568,597-598`; persist `compile-stages.ts:195`; upsert `contradiction-store.ts:203-238`, `:415,429-430`; estados `:147-155`; resolve route `stacks.ts:692` / `stacks-contradictions.ts:170`; GET `stacks.ts:691` -> `stacks-contradictions.ts:141,154` -> `contradiction-store.ts:593`; HIGH blocks `contradiction-store.ts:501`, `mcp/contradiction-blocks.ts:249`; `stored-contradictions.ts:185` (solo HIGH).
- Stack de prod: ontologia declarada, `LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES` con PART_OF; epistemologia: la supresion multi-valorado y el cap ya funcionan — NO romperlos.

## Cambios requeridos
### 1. PRESENTACION — `statementOf` muestra el force
`statementOf` (`K/core/lint/semantic-contradiction.ts:122-127`) debe mostrar **modality/polarity** cuando dos aserciones difieren en eso — p.ej. `"S" CONTAINS "O" [negative/asserted]` (o formato que elijas, consistente con `messageOf :165-172` y el otro formateo `:257`). Criterio: dos aristas que difieren solo en force NO deben renderizar texto identico; las que coinciden en force pueden quedar iguales o con el force (elegi y documenta). Actualizar TODOS los tests/pins de prosa/message exacto que se rompan; documentar en `docs/ingest-api-contract.md`/health si aplica; **verificar que no se rompe la prosa pineada del consumidor/Pair si la hay** (buscar pins del string `makes two assertions`).
### 2. SCAN — excluir aristas `ontology_verdict=rejected`
Excluir del scan de contradicciones las aristas con `ontology_verdict=rejected` (evaluar TODAS las rejected, no solo `SUBJECT_TYPE_NOT_IN_DOMAIN`, y documentar la decision). Encontrar el/los lugares donde se traen/filtran las aristas del scan (`neighbourhood-on-transaction.ts:128-140` / `candidates.ts` / SQL) y agregar el filtro ahi (preferir el punto mas temprano: el SQL o el filter de aristas vivas). **Test rojo:** par `CONTAINS` con objeto tipo DOCUMENT fuera de domain, aristas `rejected` positive+negative (como el caso prod) **NO genera candidatos ni findings ni verdicts**; par con aristas aceptadas (`ontology_verdict` null/accepted) SI. Borde: arista rejected no debe afectar el pairing de otras aristas validas del mismo sujeto.
### 3. AUTO-RETIRO de findings que ya no son candidatos
Al terminar el assessment (`persist compile-stages.ts:195` / `contradiction-store.ts:203-238`), los findings `reported` de ese stack cuyo par **ya no es candidato** (aristas retiradas/rejected, o par ahora suprimido por multi-valorado/exclusivo) deben **dejar de figurar como `reported`**: disenar la transicion de status y `resolved_at` (p.ej. status `auto_retired` o `superseded`, con historico conservado — NO borrar filas). Criterios:
- `GET /stacks/:id/contradictions` (`contradiction-store.ts:593`) y la UI deben reflejarlo como **no-pendiente** (documentar el contrato: campo status nuevo y si se filtra/ordena); **revisar el CHECK de la tabla** (`db/schema.sql` en `kg_contradiction_findings.status`) — si necesita migracion para un literal nuevo, agregar migration registrada en `scripts/apply-schemas.sh` + `schema.sql` + registry (y justificar); si preferis reusar un estado existente, justificar.
- Los **HIGH blocks** de findings auto-retirados no deben quedar abiertos (`contradiction-store.ts:501`, `mcp/contradiction-blocks.ts:249`), ni las preguntas/contested.
- **Test rojo:** finding `reported` + aristas rejected/o par multi-valorado -> tras re-assess queda auto-retirado (historico conservado, `resolved_at` seteado); finding con par vigente queda `reported`. Borde: findings de otros stacks intactos; re-assess no re-abre un auto-retirado si el par sigue no-candidato (idempotente); findings **resueltos a mano** (`resolve`) NO se pisan; un finding auto-retirado cuyo par vuelve a ser candidato: decidir (documentar) y pinear con test.
### 4. ODD, tests, gates, suite
- Feature doc `odd/tasks/<slug>.md` (Specs `S#` citando este contrato, Tasks, **`## Pair` addendum** con los 3 cambios + status de auto-retiro, Log L1 = este pedido verbatim); census si algun pin lo exige; close-out.
- Tests primero (RED observado por cada uno de los 3), GREEN, luego gates: `tsc --noEmit`, `typecheck:foundation`, `typecheck:kg`, `typecheck:tests` (solo 2 base), `lint` (exactamente 9 base, ninguna en archivos tocados), `FALLOW_BASE=348ed53f corepack pnpm run fallow:ci` (0 introduced), `fallow:kg`, `build`.
- **FULL SUITE** con paridad vs `348ed53f` (**Test Files 1471 passed | 4 skipped (1475); Tests 10632 passed | 5 skipped (10637); 0 failed**) — capturar turbo exit a archivo, run dir retenido; comando turbo `//#test`.
- **Verifier independiente** (Risk item 3: nuevo status/contrato en findings, filtro de scan, cambio de message; y cualquier migracion). Commits en slices con Conventional Commit; el ultimo cierra la feature. No push.

Reporte: branch + HEAD sha, commits, `diff --stat`, RED/GREEN por cambio, gates, full suite + run dir + turbo exit + paridad, **semantica exacta de auto-retiro (status literal, resolved_at, efectos en GET/blocks/MCP, migracion si la hubo)**, FAILED/SKIPPED/UNPROVEN, Risk.
```

L2. T1 closed by gentle-ai-worker (S4, feature contract creation). Slice boundary: DOC-ONLY creation of `odd/tasks/contradiction-force-rejected-autoretire.md` — no source, test, or other document touched, no commit made (`Commit: pending close-out`). Structural readback observed: header present with title, branch `fix/contradiction-force-rejected-autoretire`, and base `main` @ `348ed53f0ea53a62a6f8043147c742dd736c98a5`; `## Specs` S1-S4 verbatim blocks concatenate byte-identically to the L1 assignment block (`specs join == log: True`); `## Pair` contains `Status auto-retiro: pending design (T4)`; `## Tasks` table has T1..T7; `## Log` had only L1 before this entry. Next step: T2 implementation (S1, `statementOf` shows modality/polarity force).

L3. T2 closed by gentle-ai-worker (S1, PRESENTACION: `statementOf` renders force). Slice boundary: T2 only — `semantic-contradiction.ts` (private `forceSuffixOf` + `statementOf`), `semantic-contradiction.test.ts`, `settled-record.json` message pin, `docs/kg-mcp.md` and `docs/ingest-api-contract.md`; no commit made (`Commit: pending close-out`). Convention: every edge statement whose row stores either force axis appends ` [<polarity>/<modality>]` (e.g. `[negative/asserted]`), each missing axis falls back to `unstated`, and both-undefined renders no suffix (identical to the prior shape); the suffix is kept on both clauses when edges agree in force (documented choice). Quotes/type and the `makes two assertions` sentence are unchanged. `nodeMessageOf` left unchanged: `nodeClaimOf`/`ontologyClaimOf` (`node-candidates.ts:174-175,224-225`) set structural constants `positive`/`asserted` on both sides and their `statement` text carries no force, so node statements cannot differ only in force. Docs updated per `docs/AGENTS.md` (`docs/kg-mcp.md` under `list_contradictions`, `docs/ingest-api-contract.md` §6.2). RED observed: `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/lint/semantic-contradiction.test.ts` exit 1 — 3 failed | 5 passed (8), the force-rendering cases receiving identical statements while the no-force preserve case passed. GREEN observed: same command exit 0 — 8 passed (8); `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/lint/semantic-contradiction.test.ts test/fixtures/settled-record/settled-record-contract.test.ts test/fixtures/meta-questions-values.test.ts test/fixtures/meta-questions-paired.test.ts` exit 0 — 4 files / 25 passed (25); fixture regeneration `corepack pnpm exec vitest run packages/api/src/host/ingest-job-kg-polarity.test.ts` exit 0 — 6 passed (6); ESLint on both touched TS files exit 0. `git diff --stat`: 5 files changed, 100 insertions(+), 4 deletions(-).

L4. T2 verifier probe-test pins added by gentle-ai-worker (S1, same task; no T# status change — remains done). Slice boundary: TEST-ONLY additions to `packages/llmwiki-kg/ts/src/core/lint/semantic-contradiction.test.ts` — no production change, no commit made (`Commit: pending close-out`). Added two probes: (a) a modality-only difference (`positive/asserted` vs `positive/required`) renders distinct `[positive/asserted] ... [positive/required]` statements; (b) the judged sentence prefix `relationship type "CONTAINS" makes two assertions about "checkout" that the semantic classifier judged a direct contradiction: ` is pinned verbatim by regex. Validation observed: `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/lint/semantic-contradiction.test.ts` exit 0 — 10 passed (10); ESLint on the test file exit 0.

L5. T3 closed by gentle-ai-worker (S2, SCAN: contradiction scan excludes `ontology_verdict='rejected'` edges). Slice boundary: T3 only — `packages/llmwiki-kg/ts/src/core/contradiction/neighbourhood-on-transaction.ts` adds `and relationship.ontology_verdict is distinct from 'rejected'` to the `relationshipEdgesOnTransaction` SQL plus a concise code comment; new `packages/llmwiki-kg/ts/src/core/contradiction/rejected-edge-scan.test.ts` (190 lines, DB-backed via `withKgAxisFixture`/`assessCommittedContradictions`); no docs edited because neither `docs/contradiction-false-positives.md` nor `docs/kg-mcp.md` describes the contradiction scan's edge source; no commit made (`Commit: pending close-out`). Convention: exclude ALL `ontology_verdict='rejected'` edges regardless of rejection reason (`SUBJECT_TYPE_NOT_IN_DOMAIN` or any other), because a rejected edge was never admitted to the graph; the filter lives in the scan's own SQL in `relationshipEdgesOnTransaction`, NOT in the shared `core/retirement-filter.ts` helper; only `rejected` is excluded (`accepted` and null-like/unjudged values stay candidates), and a rejected edge never affects pairing of valid edges of the same subject. RED observed before the SQL change: `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/contradiction/rejected-edge-scan.test.ts` exit 1 — 2 failed | 1 passed (3): the prod-shaped rejected pair retrieved both rejected edges (expected `[]`) and the boundary case retrieved 3 edges (expected only the 2 valid ids), while the accepted control passed. GREEN observed after the SQL change: same command exit 0 — 3 passed (3). Regression batch: `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/contradiction/neighbourhood-on-transaction.test.ts packages/llmwiki-kg/ts/src/core/contradiction/multi-valued-declaration.test.ts packages/llmwiki-kg/ts/src/core/lint/semantic-contradiction.test.ts packages/llmwiki-kg/ts/src/core/retirement-filter.test.ts packages/llmwiki-kg/ts/src/core/contradiction/engine-graph-pair-probe.test.ts packages/llmwiki-kg/ts/src/core/contradiction/opposed-force-pair.test.ts packages/llmwiki-kg/ts/src/core/contradiction/pair-cap-per-pass-boundary.test.ts packages/llmwiki-kg/ts/src/core/contradiction/pair-cap-both-passes.test.ts packages/llmwiki-kg/ts/src/core/lint/committed-graph-assessment.test.ts` exit 0 — 9 files / 56 passed (56); `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/lint/contradiction-wiki-path-configured.test.ts` exit 0 — 2 passed (2); ESLint on both touched TS files exit 0 (after splitting the test describes to satisfy `max-lines-per-function`).

L6. T3 verifier probe test added by gentle-ai-worker (S2, same task; no T# status change — remains done). Slice boundary: TEST-ONLY additions to `packages/llmwiki-kg/ts/src/core/contradiction/rejected-edge-scan.test.ts` — no production change, no commit made (`Commit: pending close-out`). Added one test pinning the mixed-endpoint boundary: one explicitly `accepted` positive edge and one `rejected` negative edge (`SUBJECT_TYPE_NOT_IN_DOMAIN`) on the same from/to endpoints — raw rows carry both verdicts/reasons (`accepted`/null and `rejected`/`SUBJECT_TYPE_NOT_IN_DOMAIN`), while the scan returns only the accepted edge id with 0 candidates, 0 requests, 0 findings and 0 verdicts. Also made the accepted control insert `ontology_verdict='accepted'` explicitly through `insertEdge` (verifier advisory 2), so the control no longer relies on the column default; the helper now writes an explicit verdict for the non-rejected branch as well. Validation observed: `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/contradiction/rejected-edge-scan.test.ts` exit 0 — 4 passed (4); `corepack pnpm exec eslint packages/llmwiki-kg/ts/src/core/contradiction/rejected-edge-scan.test.ts` exit 0; test file 218 lines.

L7. T3 compact verifier probes added by gentle-ai-worker (S2, same task; no T# status change — remains done). Slice boundary: TEST-ONLY additions to `packages/llmwiki-kg/ts/src/core/contradiction/rejected-edge-scan.test.ts` — no production change, no new probe file, no commit made (`Commit: pending close-out`). Added (a) one parameterized test looping the four relationship rejection reasons (`SUBJECT_TYPE_NOT_IN_DOMAIN`, `OBJECT_TYPE_NOT_IN_RANGE`, `UNKNOWN_ENTITY_TYPE`, `UNKNOWN_RELATIONSHIP_TYPE`) with a rejected positive+negative same-endpoint pair, each asserting 0 edges, 0 candidates, 0 requests, 0 findings and 0 verdicts; and (b) one test pinning a rejected pair is still excluded when only the to-side endpoint is touched (`touchedEntityIds: [to]`), asserting 0 edges, 0 candidates, 0 requests, 0 findings and 0 verdicts (`scanOf`/`changeOf` gained an optional touched list). Validation observed: `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/contradiction/rejected-edge-scan.test.ts` exit 0 — 9 passed (9); `corepack pnpm exec eslint packages/llmwiki-kg/ts/src/core/contradiction/rejected-edge-scan.test.ts` exit 0; test file 271 lines.
