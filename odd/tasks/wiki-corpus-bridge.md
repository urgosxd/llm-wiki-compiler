# Wiki-corpus bridge for the source-replacement route

Make `PUT /stacks/:stackId/documents/:documentId` also update the matching `wiki.source_documents`
row in the same transaction, so a subsequent `POST /api/compile` regenerates the page body from
the replacement bytes, and publish the outcome on the 200.

Base: main @ 6b2bcead. Branch: `feat/wiki-corpus-bridge`. No push. No merge to main.

## Specs

**S1 — authorization, verbatim.** *"Open and close the **wiki-corpus bridge** for the source-replacement route, on `main` @ `6b2bcead` (own worktree, new branch off `6b2bcead`, **no push**, do not touch the primary checkout / `main`, never touch `test-wiki-agent` (5322f43), `pairs/llmwiki-agentdoc` (7981078a), `AgentDocumentor`, `evidence/`, no prod DB)."*

**S2 — the correspondence holds (verified read-only at 6b2bcead, file:line).**
- For a compiler-ingested document present in both corpora, `wiki.source_documents.source_identity` equals `stack_documents.storage_path`: both store the same raw `request.source` string, untransformed. Wiki side: `packages/api/src/host/api.ts:330,353,444-475` -> `packages/wiki/src/services/ingest/service.ts:870-875` -> `packages/wiki/src/dimensions/wiki/store-dimension.ts:335-344` -> `packages/wiki/src/dimensions/wiki/source-documents-store.ts:338-341`. KG side: `packages/wiki/src/dimensions/kg/index.ts:519,573-576` -> `packages/llmwiki-kg/ts/src/core/document-consolidation.ts:555-562` (`storage_path = ${registration.source}`). Documented at `packages/api/src/host/api-source-identity-read.ts:9-17` ("The identity IS the stored `storage_path`") and joined at `:291-293` (`sdw.source_identity = sd.storage_path`).
- A KG-uploaded document (`storage_path = uploads/{stackId}/{documentId}{ext}`, `packages/llmwiki-kg/ts/src/core/files/storage.ts:56-62`, `docs/upload.ts:175,200-208`) has NO `wiki.source_documents` row; no KG production code writes `wiki.source_documents` (greps in `packages/llmwiki-kg/ts/src/`: 0 hits for `saveSourceDocument`, 0 for `wiki.source_documents` outside `testing/per-run-database.ts:87`).
- Schema invariants of `wiki.source_documents` (`packages/wiki/src/dimensions/wiki/schema.sql:275-337`): PK `(stack_id, source_identity)` — `source_identity` is unique per stack; NOT NULL: `stack_id, source_identity, title, filename, content, content_hash, size_bytes`; `changed_at`/`created_at` default `now()`; `idx_source_documents_hash` on `(stack_id, content_hash)` is a PLAIN (non-unique) index, so updating `content_hash` cannot collide; no triggers on the table; nullable `retracted_at`, `fenced_blocks_captured_at`.
- The two corpora compute hashes differently: `wiki.source_documents.content_hash = hashSourceContent(stableSourceContent(document))` (`source-documents-store.ts:307-311`) over content that includes frontmatter, while `stack_documents.source_hash` hashes the body+source in the KG registration (`document-consolidation.ts:550-562`). The bridge MUST NOT copy `stack_documents.source_hash` into the wiki row; it recomputes the wiki hash with the wiki store's own formula over the stored content.

**S3 — the bridge, in the PUT transaction.** In the same database transaction that writes `stack_documents`/chunks/graph (`writeReplacement` in `packages/llmwiki-kg/ts/src/routes/documents/replace-write.ts`), if a LIVE `wiki.source_documents` row matches this document by the S2 correspondence (`stack_id = document.stack_id AND source_identity = document.storage_path AND retracted_at IS NULL`), update its `content` (the replacement's UTF-8 text), `content_hash` (wiki formula over that content), `size_bytes`, `changed_at = now()`. If no live matching row exists, write nothing there. A retracted matching row is NOT resurrected (not updated). Atomic: any refusal or failed write leaves the wiki row unchanged. Resolved wiring (convention gate): injected `WikiSourceUpdate` port in the KG replace route, default `noWikiCorpus` (returns false) for the KG-only standalone entrypoint whose schema has no wiki schema (`packages/llmwiki-kg/db/schema.sql`; `scripts/apply-schemas.sh`), real updater `updateSourceDocumentContent(tx, stackId, sourceIdentity, content)` in `packages/wiki/src/dimensions/wiki/source-document-content.ts` reusing `hashSourceContent(stableSourceContent(content))` and `Buffer.byteLength(content,"utf-8")` with predicate `stack_id` + `source_identity` + `retracted_at is null`, injected at `packages/api/src/host/server.ts` `createGraphApp()`. The live row's derived block index (`wiki.fenced_blocks` / `fenced_block_chunks`) is re-captured in the same transaction through the store's own `captureSourceBlocks`, from the same frontmatter-stripped body `saveSourceDocument` hands it, and only when a live row matched — a retracted row is neither updated nor recaptured.

**S4 — the 200 response contract (fixed early for AgentDocumentor's consumer; accepted by the Manager).**
Exact response JSON for every 200: `{"documentId": "<id>", "sourceHash": "<sha256 hex>", "chunks": <number>, "retiredEdges": [{"from": "...", "to": "...", "type": "...", "polarity": "...", "modality": "..."}, ...], "wikiSourceUpdated": <boolean>, "wikiSource": "updated" | "not_linked" | "unchanged"}`.
- `wikiSource`: string enum of the three values, present on EVERY 200 (real replacement and same-hash no-op). `wikiSourceUpdated` is ALWAYS `wikiSource === "updated"`.
- `"updated"` (`wikiSourceUpdated: true`): a live matching `wiki.source_documents` row was found by the correspondence and its `content` + `content_hash` (+ `size_bytes`, `changed_at`) were updated in the SAME transaction as the PUT; the document feeds a wiki page and `POST /api/compile` regenerates the body from the new bytes.
- `"not_linked"` (`wikiSourceUpdated: false`): no live matching `wiki.source_documents` row exists (the document lives only in the KG corpus; it does not feed a wiki page and the prose will not regenerate from it).
- `"unchanged"` (`wikiSourceUpdated: false`): same-hash no-op (new `source_hash` equals the document's current `source_hash`). Nothing is written: no bytes, chunks, graph, or wiki row (an existing matching row is left as-is); `chunks` is the current stored count; `retiredEdges` is `[]`.
- Every existing response field is kept. No refusal (401/404/409/400/422/413) changes and none carries `wikiSourceUpdated` or `wikiSource`.

**S5 — wiki compile regenerates the body from the updated corpus row.** After the PUT, `POST /api/compile` reads the updated `wiki.source_documents` content and regenerates the page body from it, proven by a deterministic test with no vendor call (stubbed provider only).

**S6 — docs.** `docs/ingest-api-contract.md` (PUT response gains the two fields + the corpus effect), `docs/openapi/ingest.openapi.json` DOES declare the PUT operation (`:1476-1541`) and `KgDocumentReplaceResponse` (`:2709-2740`); T3 updates them additively (divergence from the earlier premise, recorded in the Log), this ODD feature document, and any health prose/pin that becomes false (the served-prose-citations guard scans raw text — register any new file that names `superseded_at`/`superseded_by`, as the previous units had to).

**S7 — rules.** No `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge`; `test/no-generic-graph-mutation.test.ts` green; `graph_events` append-only; no direct CRUD on `ontology_*`; every refusal leaves the stored data unchanged (bytes, row, chunks, projection, graph_events, wiki corpus row). TDD (RED first): with a matching wiki row the PUT updates its content and answers `wikiSource: "updated"`/`wikiSourceUpdated: true`; without one it answers `"not_linked"`/`false` and writes nothing there; the same-hash no-op answers `"unchanged"`/`false` and writes nothing; refusal cases stay unchanged and write nothing; a subsequent wiki compile regenerates the body from the new content. Deterministic tests only, no vendor calls.

**S8 — gates.** `tsc --noEmit`, `typecheck:kg`, `typecheck:foundation`, `build`, `typecheck:tests` (must stay at its two base entries), `lint` (base red: same 10 violations in 7 untouched files — 0 in changed files), `FALLOW_BASE=6b2bcead fallow:kg` 0 introduced, focused suites. Repo limits (400-line files, 40-line functions/tests). Conventional commits.

**S9 — sequencing (Manager, verbatim).** *"1. **NO mergear a main.** El usuario TODAVIA no confirmo la opcion B (puente entre corpus); Chief recomendo B. ... La implementacion puede avanzar **en tu rama** `feat/wiki-corpus-bridge`, con commits, pero **nada entra a main** hasta que el usuario confirme B. Si ya terminaste: NO abras merge ni toques el checkout primario. 2. **main esta congelado en `6b2bcead` mientras corre `recert-6b2b`** ... 3. **Si el paso (1) NO se sostiene** ... **PARA y reporta con file:line**. No inventes clave, no toques la fila wiki, no fuerces el update. 4. **Reportame TEMPRANO el shape final del 200 del PUT** ..."* The correspondence WAS verified (S2); implementation proceeds on the branch only, no push, no merge.

## Tasks

| Task | Spec | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S2, S3, S4, S7 | gentle-ai-worker | done | pending close-out |
| T2 | S5, S7 | gentle-ai-worker | pending | — |
| T3 | S6, S8 | gentle-ai-worker | pending | — |
| T4 | S1-S9 | gentle-ai-verify | pending | — |

## Log

**L1 — assignment, verbatim.**

```
Project assignment for branch feat/wiki-corpus-bridge:

Open and close the **wiki-corpus bridge** for the source-replacement route, on `main` @ `6b2bcead` (own worktree, new branch off `6b2bcead`, **no push**, do not touch the primary checkout / `main`, never touch `test-wiki-agent` (5322f43), `pairs/llmwiki-agentdoc` (7981078a), `AgentDocumentor`, `evidence/`, no prod DB).

## The gap (S6 UNPROVEN, Engram `discovery/source-update-wiki-corpus-gap` obs 1266)

`PUT /stacks/:stackId/documents/:documentId` (in `main` now — see `odd/tasks/source-update-reconciliation.md`) writes `stack_documents`, `storage_path`, `document_chunks` and the graph (retiring orphaned subjects). **But the wiki compile reads its OWN corpus `wiki.source_documents` (`content` + `content_hash`; the only writer is wiki-ingest `saveSourceDocument`).** A document created by a KG upload has no row there, so `PUT` + `POST /api/compile` skips/keeps the OLD page body (the cases table still shows the old precondition).

**There is already a correspondence between the corpora**: `api-source-identity-read.ts:278-284` left-joins `wiki.source_documents.source_identity = stack_documents.storage_path`. **Do not invent a new key — verify THIS one first.**

## What to build (the narrow bridge)

1. **Verify first, in the code and the schema**: does `wiki.source_documents.source_identity` really equal `stack_documents.storage_path` for a document present in both corpora? What unique/other invariants does `wiki.source_documents` have (`content_hash` unique? `size`? `source_identity` unique per stack?) — read the schema and the wiki-ingest writer. **If the correspondence does NOT hold in the model, STOP and report with the lines (do not invent a key).**
2. **In the SAME transaction as the PUT**, if a `wiki.source_documents` row matches this document (by that correspondence), **update its `content` and `content_hash`** (and any other content column the schema requires) with the new bytes.
3. **Add `wikiSourceUpdated: true|false` to the PUT's 200 response** (visible truth). `false` = the document does not feed a wiki page (it lives only in the KG corpus) and the UI must say so — the prose will not regenerate from this document. Keep every existing response field and every refusal unchanged.
4. **After the PUT, a wiki compile (`POST /api/compile`) must regenerate the page body** from the updated corpus row — prove it in a deterministic test (no vendor): the compile path reads the updated content.
5. **Docs**: `docs/ingest-api-contract.md` (the PUT response gains the field + the corpus effect), `docs/openapi/ingest.openapi.json` if the route schema is published, the ODD feature doc under `odd/tasks/` (or extend `odd/tasks/source-update-reconciliation.md`'s Log/S# — follow the repo convention), and any health prose/pin that becomes false (the served-prose-citations guard scans raw text — register any new file that names `superseded_at`/`superseded_by`, as the last units had to).

## Rules

- **No `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge`**; `test/no-generic-graph-mutation.test.ts` green; `graph_events` append-only; no direct CRUD on `ontology_*`; every refusal leaves the stored data unchanged (bytes, row, chunks, projection, graph_events, wiki corpus row).
- **TDD** (RED first): with a matching wiki row the PUT updates its content and answers `wikiSourceUpdated: true`; without one it answers `false` and writes nothing there; the refusal cases stay unchanged; a subsequent wiki compile regenerates the body from the new content; the same hash no-op still answers `false`? — decide and document what the no-op answers. Deterministic tests only, no vendor calls.
- Gates: `tsc --noEmit`, `typecheck:kg`, `typecheck:foundation`, `build`, `typecheck:tests` (must stay at its two base entries), `lint` (base red: same 10 violations in 7 untouched files — 0 in changed files), `FALLOW_BASE=6b2bcead fallow:kg` 0 introduced, focused suites. Repo limits (400-line files, 40-line functions/tests). Conventional commits.
- **If anything does not hold (correspondence, uniqueness, transaction), STOP and report before inventing.**

## Report

Branch + SHAs; **whether the correspondence holds, with file:line**; the exact schema invariants of `wiki.source_documents`; the response contract with the new field (name, type, when true/false, what the no-op answers); the transaction; RED→GREEN; docs; gates; FAILED/SKIPPED/UNPROVEN. `Risk: item N (reason)`.
```

**L2 — Manager sequencing conditions and early-contract amendment, verbatim.**

```
From Manager: DOS CONDICIONES DE SECUENCIA del Chief + un pedido de reporte temprano:

1. **NO mergear a main.** El usuario TODAVIA no confirmo la opcion B (puente entre corpus); Chief recomendo B. El paso (1) — verificar en codigo+schema que `wiki.source_documents.source_identity == stack_documents.storage_path` y los invariantes (`content_hash` unico?, `size`?, `source_identity` unico por stack?) — corre ya (read-only, sirve igual). La implementacion puede avanzar **en tu rama** `feat/wiki-corpus-bridge`, con commits, pero **nada entra a main** hasta que el usuario confirme B. Si ya terminaste: NO abras merge ni toques el checkout primario.

2. **main esta congelado en `6b2bcead` mientras corre `recert-6b2b`** (backend 6b2bcead + frontend bc73d508). No muevas main, no integres.

3. **Si el paso (1) NO se sostiene** — `source_identity != storage_path`, o hay colision de unicidad en `content_hash` / `source_identity` por stack que rompa el update — **PARA y reporta con file:line**. No inventes clave, no toques la fila wiki, no fuerces el update.

4. **Reportame TEMPRANO el shape final del 200 del PUT** para pasarselo al consumidor (AgentDocumentor): nombre exacto del campo (`wikiSourceUpdated`), tipo, cuando es `true` / `false`, que responde el no-op de mismo hash, y si el campo aparece en todos los 200. Con eso el consumidor escribe el texto de la UI y el manejo del campo.

Seguí con gates/reporte como estaba pedido. Sin push.
```

**L3 — Manager tri-state amendment, verbatim.**

```
From Manager: Recibido el shape del 200. **Una objeción antes de fijarlo: `wikiSourceUpdated: false` conflatea DOS hechos que la UI necesita distinguir** — (a) el documento no alimenta una página wiki (no hay fila) y (b) fue un no-op de mismo hash (la wiki sí tiene fila, pero no se escribió nada porque el contenido es idéntico). **Si la UI recibe `false` en (b) va a decir "no alimenta una página wiki", que es FALSO — la alimenta, sólo que el contenido no cambió.** La regla es verdad visible, y "nada aceptado e ignorado".

**Propuesta: campo tri-estado en vez de booleano, o además del booleano** — `wikiSource: "updated" | "not_linked" | "unchanged"`:
- `"updated"`: se encontró la fila y se actualizó content+content_hash en la misma transacción → `POST /api/compile` regenera el body.
- `"not_linked"`: no hay fila wiki con `source_identity = storage_path` → el doc vive sólo en el corpus KG, la prosa no se regenera desde acá.
- `"unchanged"`: no-op de mismo hash; la fila wiki existe (o no) pero no se escribió nada. (Si querés, `"not_linked_unchanged"`? no — con `unchanged` + un `wikiSourceUpdated: false` alcanza si el consumidor entiende que updated=false en unchanged.)
Mantené `wikiSourceUpdated: boolean` si te sirve (updated === true), pero **el consumidor necesita distinguir (a) de (b) sin adivinar por el hash**. Si te parece caro, al menos agregá `wikiSourceUnchanged: boolean` o decime por qué el consumidor puede distinguirlo de otro modo.

**Sujeto a que el paso (1) se sostenga**: si la correspondencia NO se sostiene, el tri-estado queda `"not_linked"` siempre y **parás y reportás** (no inventes clave ni toques la fila wiki). **Nada a main** — está congelado en `6b2bcead` mientras corre `recert-6b2b`, y el usuario todavía no confirmó B. Sin push.
```

**L4 — step (1) verified: the correspondence HOLDS; the feature proceeds on the branch.**

Read-only verification at 6b2bcead (three passes — two exploratory, one decisive evidence pass):
- `packages/api/src/host/api.ts:330,353,444-475` passes the raw `request.source` verbatim to `ingestSource`; `packages/wiki/src/services/ingest/service.ts:870-875` gives the SAME `source` to both dimensions in one `DimensionInput`.
- Wiki side: `packages/wiki/src/dimensions/wiki/store-dimension.ts:335-344` -> `saveSourceDocument` -> `packages/wiki/src/dimensions/wiki/source-documents-store.ts:338-341` binds `${document.source}` to `source_identity`.
- KG side: `packages/wiki/src/dimensions/kg/index.ts:519,573-576` -> `packages/llmwiki-kg/ts/src/core/document-consolidation.ts:555-562` binds `${registration.source}` to `storage_path`. No normalization on the path (api.ts:330 validates only non-empty; :353 returns verbatim).
- `packages/api/src/host/api-source-identity-read.ts:9-17` documents exactly this ("The identity IS the stored `storage_path` ... a compiler ingest stores the source string VERBATIM ... the same string `wiki.source_documents.source_identity` holds, while an upload stores `uploads/{stackId}/{documentId}{ext}`"); the join is at `:291-293`.
- KG upload has no wiki row: `packages/llmwiki-kg/ts/src/routes/documents` never writes `wiki.source_documents` (0 hits for `saveSourceDocument`, `wiki.source_documents` only in `testing/per-run-database.ts:87`); the only non-test writer is `saveSourceDocument` via `store-dimension.ts:335`.
- Schema (`packages/wiki/src/dimensions/wiki/schema.sql:275-337`): PK `(stack_id, source_identity)`; `idx_source_documents_hash` on `(stack_id, content_hash)` is PLAIN, not unique -> no uniqueness collision on `content_hash`; no triggers; NOT NULL content columns: `content`, `content_hash`, `size_bytes`, plus `changed_at`.
- Hash formulas differ across corpora: wiki `content_hash = hashSourceContent(stableSourceContent(document))` (`source-documents-store.ts:307-311`), KG `source_hash` over the KG registration body+source (`document-consolidation.ts:550-562`); the bridge recomputes the wiki hash with the wiki formula and does not copy `source_hash`.
- Early 200 contract reported to the Manager and amended by the Manager to the tri-state `wikiSource` + `wikiSourceUpdated` (S4); accepted and confirmed (message saved f8873845).
- No merge to main, no push; main frozen at 6b2bcead.

**L5 — T1 closed (work unit: the wiki-corpus bridge on the replacement route, S2/S3/S4/S7). Commit: pending close-out.**

Convention gate resolved two spec points and this entry records them: (a) the import boundary stays intact (`kg -> wiki` and `wiki -> kg` forbidden in every shape, verified by `scripts/dimension-boundary.test.ts`, 4/4) — the wiring is an injected port, not a new import edge; (b) `docs/openapi/ingest.openapi.json` DOES declare the PUT (`:1476-1541`) and `KgDocumentReplaceResponse` (`:2709-2740`), verified in this worktree, so S6 now records the measured fact and T3 owns the additive update.

What T1 changed:
- `packages/wiki/src/dimensions/wiki/source-document-content.ts` (new): `updateSourceDocumentContent(tx, stackId, sourceIdentity, content)` binds the tenant on the caller's transaction (`bindStack`), runs exactly the conditional UPDATE on `wiki.source_documents` (`stack_id` + `source_identity` + `retracted_at is null`) setting `content`, `content_hash = hashSourceContent(stableSourceContent(content))`, `size_bytes = Buffer.byteLength(content, "utf-8")`, `changed_at = now()`, and returns `rows.length > 0`. Exported through `packages/wiki/package.json` as `./dimensions-source-document-content`.
- `packages/llmwiki-kg/ts/src/routes/documents/replace-wiki-source.ts` (new): the `WikiSourceUpdate` port, the named `noWikiCorpus` default (`async () => false`, documented as the KG-only deployment with no wiki schema) and `WikiSourceOutcome`. No designation words, so the served-prose-citations guard needed no new registration (16/16 green).
- `replace-write.ts`: `writeReplacement` calls the collaborator after `updateDocumentContent` and BEFORE `writeBytesToStorage`, inside the same transaction, with the document's `storage_path` as identity and the FULL decoded replacement text; `ReplacementOutcome.wikiSource` is `"updated"` iff it returned true, else `"not_linked"`.
- `replace.ts` + `dto.ts`: `DocumentReplaceResponse` keeps every existing field and its order and appends `wikiSourceUpdated: boolean` and `wikiSource: "updated" | "not_linked" | "unchanged"`; the same-hash no-op answers `"unchanged"` / `false` without writing anything; refusals unchanged and carry neither field.
- `router.ts`: `DocumentsRouterDependencies.wikiSourceUpdate?` resolved explicitly (`deps.wikiSourceUpdate ?? noWikiCorpus`) so callers passing only `{wrap, apiKey}` keep working.
- `packages/api/src/host/server.ts`: `createGraphApp()` injects `updateSourceDocumentContent`; the KG `createApp` parameter became `Partial<>` of the routers' own dependency types with the two shared collaborators (`wrap`, `apiKey`) resolved in `server.ts`, so a caller can inject one collaborator and every other router keeps its default.

TDD evidence: RED `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/routes/documents/replace-wiki-source.test.ts` -> 8 failed | 5 passed (13) before implementation (missing `wikiSource*` fields, no corpus update). GREEN on the focused set (five suites) -> 44 passed (44). `test/no-generic-graph-mutation.test.ts` 15/15. `scripts/dimension-boundary.test.ts`, `served-prose-citations.test.ts`, `test/artifact/dist-specifiers.test.ts` 30/30. `tsc --noEmit` exit 0; `typecheck:foundation` exit 0; `typecheck:kg` 838 files, 0 diagnostics, no regression; `build` success; `lint` = the same 10 base violations in 7 untouched files, 0 in changed files; `FALLOW_BASE=6b2bcead fallow:kg` verdict pass, 0 introduced (duplication in the new suite was deduplicated by extracting helpers).
Pre-existing, untouched, reported not fixed: `typecheck:tests` exits 1 with its two base entries (`packages/wiki/src/ingest/web-error-redaction.test.ts: 1 diagnostics exceeds baseline 0`; `test/viewer-graph.test.ts: diagnostics decreased from 11 to 0`).

**L6 — T1 follow-up: two Lead-review blockers fixed in the same T1 work unit (Commit: pending close-out).**

- **B1 — `createApp()` lost the routers' `run` default.** My `KgRouterDependencies` change (`Partial<>` + `resolveRouterDependencies`) filled only `wrap`/`apiKey`, while baseline `installRouters(app, undefined)` let each router apply its own `DEFAULT_DEPENDENCIES.run = withTransaction`. Three production paths were broken: `routes/ingest/compile.ts:737-741` answered an opaque 500 `text/plain "Internal Server Error"` (missing-runner `IngestWiringError`) for every `POST /stacks/:stackId/documents/:doc_id/compile`; `reclassify/router.ts:135-139` did the same once a classifier was configured; `ingest/router.ts:132-143` dropped its bounded runner. Fixed in `packages/llmwiki-kg/ts/src/server.ts`: `resolveRouterDependencies` now resolves `run: deps.run ?? withTransaction`, the same value both routers' own `DEFAULT_DEPENDENCIES` name; the dependency type was not weakened and no other router default changed (`decisions`/`findings`/`wikiSourceUpdate` are resolved by their routers with `??`, verified by grep of every `DEFAULT_DEPENDENCIES`).
- **B2 — the bridge left the derived block index stale.** `updateSourceDocumentContent` wrote only the four content columns, while the sole other corpus writer `saveSourceDocument` always calls `captureSourceBlocks(tx, stackId, source, body)` on the same transaction, so after a replacement the old blocks stayed live and servable (block search joins only `retracted_at is null`; the KG reader builds entities from those blocks) and the `fenced_blocks_captured_at` marker could not self-heal a measured state. Fixed in `packages/wiki/src/dimensions/wiki/source-document-content.ts`: after the conditional UPDATE matched (`rows.length > 0`) the function calls the store's own `captureSourceBlocks(tx, stackId, sourceIdentity, body)` in the SAME transaction, with `body = parseFrontmatterStatus(content).body` — the same parser `saveSourceDocument` uses. The `stack_id` + `source_identity` + `retracted_at is null` predicate is unchanged, so a retracted row is neither updated nor recaptured. S3 records this durable rule.
- **Verifier-supplied probes added.** `packages/llmwiki-kg/ts/src/routes/ingest/default-wiring.test.ts` (S1/S8): `createApp({ apiKey: pass-through, wrap: pass-through, decisions: () => runtime })` — `POST /stacks/not-a-uuid/documents/also-not/compile` answers `422 application/json` with locs `path.stackId`, `path.doc_id`, and `POST /stacks/<uuid>/reclassify` answers `404 application/json` `{"detail":"Stack <uuid> not found"}`, instead of the wiring 500. `packages/wiki/src/dimensions/wiki/source-document-content.test.ts` (S3): a row ingested through `saveSourceDocument` with one fenced block is replaced through the REAL `updateSourceDocumentContent`; `content`, `content_hash` (equal to an ingest of the same bytes under a peer source), `size_bytes` and `changed_at` update, `wiki.fenced_blocks` holds ONLY the new block (`lang: "ts"`, occurrence 1) and `fenced_blocks_captured_at` is set; the retracted case returns `false` and leaves row and blocks identical.
- **Observed evidence.** RED before the fixes: `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/routes/ingest/default-wiring.test.ts packages/wiki/src/dimensions/wiki/source-document-content.test.ts` -> `Tests 3 failed | 1 passed (4)` (`expected 500 to be 422`, `expected 500 to be 404`, block rows still the old `js` block; the retracted case passed). GREEN after the fixes on the same two files -> `Test Files 2 passed (2)`, `Tests 4 passed (4)`. Focused set (the five replacement suites + the two probes) -> `Test Files 7 passed (7)`, `Tests 48 passed (48)`. Neighbour suites for the run-default fix: `reclassify.test.ts`, `reclassify-wiring.test.ts`, `refusal-dedup.test.ts`, `ingest/classification-wiring.test.ts`, `ingest/compile-route.test.ts`, `server.test.ts` -> `6 passed (6)`, `30 passed (30)`; `ingest/verdict-disagreement.test.ts`, `ingest/recompile-verdict-flip.test.ts`, `ingest/persist-audit-rows.test.ts`, `documents-upload.test.ts` -> `4 passed (4)`, `22 passed (22)`. `test/no-generic-graph-mutation.test.ts` 15/15. `tsc --noEmit` exit 0; `typecheck:foundation` exit 0; `typecheck:kg` `839 files checked; 0 diagnostics baselined ... no regression`; `build` success; `lint` same 10 base violations in 7 untouched files, 0 in changed files; `FALLOW_BASE=6b2bcead fallow:kg` `0 dead-code, 0 complexity, 0 duplication introduced ... verdict pass`; `typecheck:tests` exit 1 with only its two pre-existing base entries (`web-error-redaction.test.ts: 1 exceeds baseline 0`; `viewer-graph.test.ts: decreased from 11 to 0`).
- **Independent verifier PASS + merged probe pins.** The verifier's probes (stack/identity isolation, unmatched identity, hash parity, late-failure rollback of BOTH sides, `not_linked` writes no blocks, same-hash no-op leaves a different corpus row + block untouched, raw-body key ORDER, refusal bodies carrying neither field, `createApp()` with no deps and with only `wikiSourceUpdate` keeping the compile/reclassify runners) are merged into `source-document-content.test.ts`, `replace-wiki-source.test.ts` (14 tests, no sibling file needed) and `default-wiring.test.ts` (4 tests); lint and fallow stay clean (0 introduced).
