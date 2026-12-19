# Ingest ontology contract (`POST /api/ingest`)

Feature branch `feat/ingest-ontology-contract`, off `main` @ `7007b699`.
Make `POST /api/ingest` accept `ontology_contract` — end-to-end, visible, never accepted-and-ignored.

## Specs

S1. Query parameter `ontology_contract` on `POST /api/ingest` — same spelling and values as KG: `open|strict|persist`. **Absent = today's behaviour**, which is persist-equivalent: `readIngestRequest` passes no contract, the host path reaches `kg/index.ts:914` `extractGraphFromChunks` with `options.contract === undefined`, and `graph-extraction.ts:261` is the only branch (`if (options.contract === "open" && ontology !== undefined) return openChunkTriplets(...)`), so `undefined`, `"strict"` and `"persist"` all fall through to the ontology-enforcing path. "Byte-identical to today" wins: changing the default would break every existing caller unasked. **Invalid = the SAME error shape KG gives (422) with a message naming the admitted values** — reuse KG's own validation/message (`INGEST_CONTRACTS`, `OntologyContractQuery`, `toFastApiValidationError`) through the sanctioned relative deep import (precedent `packages/api/src/host/api-source-identity-read.ts:74`); the rejection body is `writeJson(res, 422, { detail: [...] })`. The host surface has no 422 today — this is a documented exception.

S2. **Thread it through for real**: `readIngestRequest`/`IngestRequest` (`api.ts:119-149`, `:306-335`) → `acceptAsyncIngest`/`runIngestJob` (`:216-254`; `jobs/run.ts:777`) and `runSyncIngest` (`:450-453`) → the compile half → the real consumption seam on the host path, `extractGraphFromChunks(..., options.contract)` at `kg/index.ts:914`. The seam is a contract member on `KgDimensionOptions` (`kg/index.ts:317-379`) passed as the 4th argument `ExtractionOptions.contract`. **`strict` must apply the drop filter on this path (none exists today)**, either inside `extractGraphFromChunks` or by lifting `admittedExtraction` (`compile-chunks.ts:473,525-538`) into a shared exported helper; whichever is chosen must be stated with its reason. **Explicit `open` must really reach `openChunkTriplets`** (`graph-extraction.ts:261`) — extraction without an imposed ontology — not merely travel as a name. **Both the async and the sync path carry it.** `/api/compile` is out of scope (it never reaches graph extraction).

S3. **VISIBLE TRUTH**: the job snapshot (`GET /api/ingest/jobs/:id`, `jobs/types.ts:1373-1396`) **and** the 202 response must return the **EFFECTIVE** contract under the field name `ontologyContract` (camelCase, matching `IngestJobAccepted`/`IngestJob`): present on the 202, optional on the snapshot (the job is persisted whole as jsonb). `x-source` line pins in `docs/openapi/ingest.openapi.json` are re-pointed to match.

S4. **Tests (RED first, then GREEN)**: (a) absent → effective `persist` and a path IDENTICAL to today (pinned); (b) explicit `strict` → effective `strict` and the drop filter actually applied at the point where the contract is CONSUMED, not only at the request; (c) explicit `open` → the `open` path (extraction without an imposed ontology, `openChunkTriplets`) and effective `open`; (d) invalid → 422 carrying KG's exact shape and message naming the admitted values; (e) the 202 and the snapshot show the effective value. **All of (a)-(e) on BOTH the async and the sync path.**

S5. **Docs**: the ingest API contract record and `docs/openapi/ingest.openapi.json`; name the parameter, its values, the effective default, the 202 and snapshot field, and **document the divergence with KG — KG's per-document routes default `open`, `POST /api/ingest` defaults to today's behaviour (persist-equivalent) — and why**.

S6. Gates: `tsc --noEmit`, `typecheck:kg`, `typecheck:foundation`, `build`, `lint` (base red: the same 10 violations in 7 untouched files — 0 in changed files), `FALLOW_BASE=7007b699 fallow:kg` 0 introduced, `test/no-generic-graph-mutation.test.ts` green. Repo limits (400-line files, 40-line functions/tests). **No `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge`.**

S7. **The divergence is written down in two places**: in `odd/tasks/ingest-ontology-contract.md` (S1, S5) and in the ingest API contract record. KG defaults `open` (`packages/llmwiki-kg/ts/src/routes/ingest/request.ts:183`); `POST /api/ingest` defaults to today's behaviour, persist-equivalent, because "byte-identical to today" wins — a changed default would break every existing caller unasked.

## Tasks

| Task | Spec | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1-S6 | gentle-ai-worker | done | 59759b3d |
| T2 | S1, S2, S4 | gentle-ai-worker | done | pending close-out |
| T2b | S1, S2, S3, S4 | gentle-ai-worker | done | pending close-out |
| T3 | S3, S5 | gentle-ai-worker | pending | pending close-out |
| T4 | S6 | gentle-ai-verify | pending | pending close-out |
| T5 | S1-S6 | gentle-ai-worker | pending | pending close-out |

## Log

L1 (assignment, verbatim):

```text
Project assignment for branch feat/ingest-ontology-contract:

Make `POST /api/ingest` accept `ontology_contract` — end-to-end, visible, never accepted-and-ignored. New branch in your own worktree off `main` @ `7007b699`. **No push. Do not touch the primary checkout / `main`.** Never touch `test-wiki-agent` (`5322f43`), `pairs/llmwiki-agentdoc` (`7981078a`), `AgentDocumentor`, `evidence/`.

## Why (the consumer's blocker)

`ontology_contract` exists ONLY on the per-document KG routes (`packages/llmwiki-kg/ts/src/routes/ingest/request.ts:160-185`, `models.ts:308-312` enum `open|strict|persist`, default `open` at `request.ts:183`). `POST /api/ingest` (`packages/api/src/host/api.ts:898-902`; `IngestRequest :119-149`, `readIngestRequest :306-335`) does NOT read it — sending it in the body is silently ignored (the engine runs `open` while the UI says `strict`). `POST /api/compile` (`api.ts:511-550`) does not accept it either. The KG route that does accept it needs the Postgres UUID of the document, which the consumer does not have (the job snapshot exposes no `documentId`: `jobs/types.ts:1373-1396`). **This is the same class as the silent filter we already suffered: nothing may be accepted and ignored.**

## What to build (owner decision: Option A)

1. **Query parameter `ontology_contract` on `POST /api/ingest`** — same spelling and values as KG: `open|strict|persist`. **Absent = `open`, byte-identical to today.** **Invalid = the SAME error shape KG gives (422) with a message naming the admitted values** — reuse KG's own validation/message rather than inventing a second one; report which.
2. **Thread it through for real**: `readIngestRequest`/`IngestRequest` (`api.ts:119-149`, `:306-335`) → `acceptAsyncIngest`/`runIngestJob` (`:216-254`; `jobs/run.ts:777`) and `runSyncIngest` (`:450-453`) → the compile half → `compile-chunks.ts:473,558` where the contract is consumed. **Verify `strict` really changes extraction/evaluation end-to-end — not just the name that travels.** If any hop drops it, that is the defect to fix.
3. **VISIBLE TRUTH**: the job snapshot (`GET /api/ingest/jobs/:id`, `jobs/types.ts:1373-1396`) **and** the 202 response must return the **EFFECTIVE** contract (field name following the snapshot's convention — document it).
4. **Tests (RED first, then GREEN)**: absent = `open` identical to today; `strict` reaches the compile (assert at the point where it is CONSUMED, not only at the request); invalid rejected (422, message naming the admitted values); snapshot and 202 show the effective value. **Also test that the async and sync paths both carry it.**
5. **Docs**: the ingest API contract record and the OpenAPI artifact if the project ships one; name the new parameter, values and default, and the snapshot field.
6. Gates as always: `tsc --noEmit`, `typecheck:kg`, `typecheck:foundation`, `build`, `lint` (base red: the same 10 violations in 7 untouched files — 0 in changed files), `FALLOW_BASE=7007b699 fallow:kg` 0 introduced, `test/no-generic-graph-mutation.test.ts` green. Repo limits (400-line files, 40-line functions/tests). Record the unit as a feature doc under `odd/tasks/` (ODD format: header, `## Specs` `S#`, `## Tasks`, `## Log` with this assignment verbatim as L1). Commits with Conventional messages. **No `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge`.**

## If something cannot be done this way

**Say so before implementing** (report back with the reason and the lines) rather than accepting and ignoring.

## Report

Branch + SHAs; **the exact contract for the consumer**: the parameter name, its values and default, the error shape when invalid (with its message and status), **the snapshot field name and the 202 field**; how strict proves it changed end-to-end (the lines); RED→GREEN numbers; docs touched; gate results; FAILED/SKIPPED/UNPROVEN. `Risk: item N (reason)` — expect item 3 (public API/contract change on the ingest route and the job snapshot).
```

L2: T1 done; document created.

L3 (Manager decision, verbatim):

```text
The conflict the previous Lead proved (and the DECISION already made)

S1 said "Absent = `open`, byte-identical to today" — impossible: today `POST /api/ingest` does NOT run `open`. `readIngestRequest` (`packages/api/src/host/api.ts:306`) passes no contract; the host path reaches `kg/index.ts:914` `extractGraphFromChunks` with `options.contract === undefined`; `graph-extraction.ts:261` is the only branch — `if (options.contract === "open" && ontology !== undefined) return openChunkTriplets(...)`, so `undefined`, `"strict"` and `"persist"` all fall through to the ontology-enforcing path (persist-equivalent). `compile-chunks.ts:473/525-538` (`admittedExtraction`) is NOT on the host path (its only caller is the KG Express route). `graph-extraction.ts:107-110` says so; `packages/api/src/kg-ontology-contract-parity.test.ts:237-258` pins it.

DECISION — Option B: absent = today's behaviour (persist-equivalent), and the 202 + the job snapshot report the EFFECTIVE contract `ontologyContract: "persist"`. "Byte-identical to today" wins; changing the default would break every existing caller unasked. Document the divergence with KG (KG default `open`, host default persist-equivalent) and why.

Second finding accepted: the real consumption seam on the host path is `extractGraphFromChunks(..., options.contract)` at `kg/index.ts:914`. Add the seam: a contract member on `KgDimensionOptions` (`kg/index.ts:317-379`) → 4th arg `ExtractionOptions.contract` → and the `strict` drop filter on this path (none exists today): apply it inside `extractGraphFromChunks` when `contract === "strict"` (idempotent with KG's `admittedExtraction`) OR lift `admittedExtraction` into a shared exported helper — pick the smallest honest one and say which and why.

`/api/compile` is OUT of scope (it never reaches graph extraction).

Ratified non-blocker decisions from the previous Lead:
- Invalid value: `422` with KG's exact shape via `writeJson(res, 422, { detail: [...] })`, reusing KG's `INGEST_CONTRACTS` / `OntologyContractQuery` / `toFastApiValidationError` through the sanctioned relative deep import (precedent `api-source-identity-read.ts:74`); the host surface has no 422 today — document the exception.
- Field name: `ontologyContract` (camelCase, matching `IngestJobAccepted`/`IngestJob`), present on the 202, optional on the snapshot (the job is persisted whole as jsonb); re-point the `x-source` line pins in `docs/openapi/ingest.openapi.json`.
- Query parameter: `ontology_contract` on `POST /api/ingest`, values `open|strict|persist`.
```

L4 (Manager adenda, verbatim):

```text
ADENDA de chief (ratifica la Opción B y agrega asserts) — incorporala a tu implementación y a tus tests:

1. La divergencia KG (default `open`) vs host (default persist-equivalente) se documenta en el doc del contrato Y en la spec (`odd/tasks/ingest-ontology-contract.md`).
2. Que quede explícito que `open` EXPLÍCITO sí debe dar el camino `open` — sólo si `contract === 'open'` se permite `openChunkTriplets` (`graph-extraction.ts:261`). O sea tu seam en `KgDimensionOptions` tiene que hacer que pasar `ontology_contract=open` llegue de verdad a `openChunkTriplets` (extracción SIN ontología impuesta).
3. Asserts obligatorios en los tests (además de los que ya tenías):
   (a) ausente → efectivo `persist` y camino IDÉNTICO a hoy;
   (b) `strict` explícito → efectivo `strict` y que realmente aplique el filtro de drop en ese camino (assert en el punto donde se consume, no sólo en la request);
   (c) `open` explícito → camino open (extraction sin ontología impuesta) y efectivo `open`;
   (d) inválido → 422 con la forma exacta de KG.
   Ambos caminos, async y sync.

Todo lo demás queda igual.
```

L5 (T2 seam work unit — slice boundary; Lead-authorized plan edit): T2 closes S1, S2, S4 on the host CONTRACT SEAM only, and T2b (new row, inserted below T2 by that one authorized edit) carries S3 plus the HTTP surface. Drop-filter approach = LIFTED `admittedExtraction` out of `packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts` and republished it through `core-index.ts`; the KG route and the compiler's `kg` dimension call the SAME function (nothing filters inside `extractGraphFromChunks`, whose `strict` result keeps `ontologyVerdict: "rejected"` rows plus `rejected` audit entries). `KgDimensionOptions.contract` is spread as the 4th argument of `extractGraphFromChunks` ONLY when a contract was supplied, so absent stays a 3-argument call byte-identical to today; absent reads as the effective `persist`, `strict` removes the refused rows at the seam (audit kept), `open` reaches `openChunkTriplets` (proved at the provider boundary: no `enum` on the entity type field, out-of-catalog type admitted). Threading done here: `DimensionsRequest.ontologyContract` (foundation, union declared locally) → `packages/api/src/dimensions/port.ts` → `ResolveDimensionsOptions.ontologyContract` → `KgDimensionOptions.contract`. NOT touched by T2: `packages/api/src/host/api.ts`, `jobs/**`, the HTTP surface, `docs/`. S1 stays only partially satisfied until T2b proves the query parameter, the 422 shape and the effective default on the wire.

L6 (T2b work unit — slice boundary; Lead-approved widening of the allowed edit surfaces): T2b closes S1, S2, S3 and S4 on the HTTP surface and the visible truth; it stops where T3's `docs/` work begins. New `packages/api/src/host/api-ontology-contract.ts` reads `ontology_contract` (last occurrence wins), validates it through KG's own `IngestQuery`/`OntologyContractQuery` and `toFastApiValidationError` (sanctioned deep import) so an invalid value answers KG's `422 {"detail":[...]}` with `msg: Input should be 'open', 'strict' or 'persist'` and `loc: ["query","ontology_contract"]` — a documented exception on a mount whose errors use `writeJsonError` — and settles the EFFECTIVE contract: absent = `persist` (Option B, L3), never KG's `open`. Threading: `IngestRequest.ontologyContract` -> `acceptAsyncIngest` (recorded on the job at `registry.create(source, now, stackId, ontologyContract)`) and `runSyncIngest` (`ingestSource(..., { ontologyContract })`) -> `IngestRunOptions.ontologyContract` -> `port.resolve` / internal `resolveDimensions` -> `KgDimensionOptions.contract` -> the T2 seam. The 4-arg `JobRegistry.create` was forwarded in `jobs/registry.ts`, `jobs/durable-registry.ts` and (per the Lead's approval, this task only) `packages/api/src/host/server.ts` `createNamedJob` (:473/:481) + `unboundStackRegistry.create` (:514-515), the two sites that would otherwise drop it silently. Visible truth: `IngestJobAccepted.ontologyContract` is REQUIRED (the 202 writes the effective value) and `IngestJob.ontologyContract` is OPTIONAL (the store persists the record whole as jsonb, so a legacy row reads back without the key). `POST /api/ingest/jobs/:jobId/retry` re-applies the stored row's own contract and falls back to the default only for a legacy row (`retryRequestOf`). Tests (RED -> GREEN) in `packages/api/src/host/api-ontology-contract.test.ts` (5 unit) and `packages/api/src/host/ingest-ontology-contract.test.ts` (10 DB-backed over HTTP): absent/`strict`/`open`/repeated/invalid on BOTH the async and the sync path, row counts and accepted entity types read from `ontology_entities`/`ontology_relationships` (so `strict` drops the refused rows at the consumption point and `open` admits the out-of-catalog `ALIEN_CONSTRUCT`), no job and no stored row on a 422, and the retry case. Gates observed: `tsc --noEmit` 0; `typecheck:foundation` 0; `typecheck:kg` 815 files, 0 diagnostics; `lint` = the same 10 base violations in 7 untouched files, 0 in changed files; `typecheck:tests` = 0 diagnostics in the new files, the 4 pre-existing entries (`test/dimensions/kg-core-ontology-read.test.ts` 7->10 from T2's commit and 3 base-red files) unchanged; `test/no-generic-graph-mutation.test.ts` 15 passed. NOT touched: `docs/**` (T3), `packages/llmwiki-kg/**`, `packages/foundation/**`, `packages/wiki/src/dimensions/**`.

L7 (T2b follow-up — verifier-authored probe tests + T2 test-typecheck repayment): two items on widened surfaces, T2b stays `done` at `Commit: pending close-out`. (1) New `packages/api/src/host/ontology-contract-kg-parity.test.ts` (3 tests, GREEN) pins parity against KG's OWN `parseIngestRequest`: the 422 body for `bogus` and for an empty value equals `{ detail: k.detail }`, the repeated-parameter rule is KG's last-occurrence rule (both orders, plus `bogus&persist` -> `persist`), and the documented divergence is an assertion: absent settles `persist` on the host where KG resolves `open` (S1/S7). Only additions were the house `@file` header and the two return types on the local `host`/`kg` helpers; every assertion is the verifier's verbatim. (2) `test/dimensions/kg-core-ontology-read.test.ts` — the three `DimensionInput` call sites added in T2 (lines 393, 414, 429) now pass `{ ...INPUT, document: INPUT.body }`; the 7 pre-existing sites and the shared `INPUT` are untouched, no assertion changed, and `pnpm run typecheck:tests` reports the file at its 7 baseline diagnostics again (remaining entries: `web-error-redaction.test.ts` 1, `published-dimensions-port.test.ts` 1, `viewer-graph.test.ts` decreased 11->0 — all pre-existing, unchanged). Observed: `packages/api/src/host/api-ontology-contract.test.ts` + `ingest-ontology-contract.test.ts` + `ontology-contract-kg-parity.test.ts` + `test/no-generic-graph-mutation.test.ts` -> 4 files, 33 tests passed; `test/dimensions/kg-core-ontology-read.test.ts` -> 10 passed; `tsc --noEmit` exit 0; `lint` = the same 10 base violations in 7 untouched files, 0 in changed files. Dedup (pre-commit `fallow:ci` refusal, test-only): the shared corpus (document body + the three stubbed triplets) now lives in one test-helper module, `packages/api/src/host/ontology-contract-fixture.ts`, consumed by both `ingest-ontology-contract.test.ts` and `kg-ontology-contract-parity.test.ts` (the latter edited ONLY to import it, its 4 tests unchanged and 4/4 green); the within-file 42-line clone inside `ingest-ontology-contract.test.ts` was removed by extracting `expectAsyncContract`/`expectSyncContract`/`retryJob`, every existing assertion kept verbatim. Observed: `FALLOW_BASE=7007b699 pnpm run fallow:ci` -> "Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced since 7007b699… (verdict pass)"; the four suites + `test/no-generic-graph-mutation.test.ts` -> 5 files, 37 tests passed; `tsc --noEmit` exit 0; `typecheck:tests` only the 3 pre-existing entries; `lint` = the same 10 base violations, 0 in changed files.
