# Ingest ontology contract (`POST /api/ingest`)

Feature branch `feat/ingest-ontology-contract`, off `main` @ `7007b699`.
Make `POST /api/ingest` accept `ontology_contract` — end-to-end, visible, never accepted-and-ignored.

## Specs

S1. Query parameter `ontology_contract` on `POST /api/ingest` — same spelling and values as KG: `open|strict|persist`. **Absent = `open`, byte-identical to today.** **Invalid = the SAME error shape KG gives (422) with a message naming the admitted values** — reuse KG's own validation/message rather than inventing a second one; report which.

S2. **Thread it through for real**: `readIngestRequest`/`IngestRequest` (`api.ts:119-149`, `:306-335`) → `acceptAsyncIngest`/`runIngestJob` (`:216-254`; `jobs/run.ts:777`) and `runSyncIngest` (`:450-453`) → the compile half → `compile-chunks.ts:473,558` where the contract is consumed. **Verify `strict` really changes extraction/evaluation end-to-end — not just the name that travels.** If any hop drops it, that is the defect to fix.

S3. **VISIBLE TRUTH**: the job snapshot (`GET /api/ingest/jobs/:id`, `jobs/types.ts:1373-1396`) **and** the 202 response must return the **EFFECTIVE** contract (field name following the snapshot's convention — document it).

S4. **Tests (RED first, then GREEN)**: absent = `open` identical to today; `strict` reaches the compile (assert at the point where it is CONSUMED, not only at the request); invalid rejected (422, message naming the admitted values); snapshot and 202 show the effective value. **Also test that the async and sync paths both carry it.**

S5. **Docs**: the ingest API contract record and the OpenAPI artifact if the project ships one; name the new parameter, values and default, and the snapshot field.

S6. Gates: `tsc --noEmit`, `typecheck:kg`, `typecheck:foundation`, `build`, `lint` (base red: the same 10 violations in 7 untouched files — 0 in changed files), `FALLOW_BASE=7007b699 fallow:kg` 0 introduced, `test/no-generic-graph-mutation.test.ts` green. Repo limits (400-line files, 40-line functions/tests). **No `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge`.**

## Tasks

| Task | Spec | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1-S6 | gentle-ai-worker | done | pending close-out |
| T2 | S1, S2, S3, S4 | gentle-ai-worker | pending | pending close-out |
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
