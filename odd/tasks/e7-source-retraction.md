# E7 — source retraction endpoint

Feature: E7, retracting one source BY DELETION. Branch `feat/e7-source-retraction-endpoint`, base `main @ 7852c6922629b5cbd99fdec39861a50c7c153197`.
Goal: one `DELETE /stacks/:stackId/sources/:identity` on the wiki compiler surface that removes the source and enqueues the reconciliation compile in the SAME call, coherent enough that a delete -> re-ingest of the same source completes without a raw 23505.

## Which retraction, on which surface — the owner's decision (L3)

Two retraction mechanisms exist in this tree and they are NOT the same operation. `DELETE /stacks/:stackId/sources/:identity` (E7, `packages/api/src/host/api-source-retraction.ts`) is the CANONICAL way to retract a source from now on: it is asynchronous (202 with a `jobId`), it deletes the source's graph and document rows through `forgetDocumentRows` and marks that source's own `wiki.source_documents` row retracted, inside one transaction that also writes the `wiki.ingest_job` row, and it leaves that row behind as the audit trail a client polls. `POST /api/ingest { "retract": true }` (`packages/api/src/host/api-retraction.ts`) is the LEGACY inline path, kept exactly as it was: synchronous (200 with measured counts), it writes the SAME mark on that same row, compiles inline to apply the mark, and enqueues no job at all — so it leaves nothing to poll and no job history. They are deliberately not unified: neither replaces, redirects to, or removes the other, and unifying them is a separate feature the human decides. Do not choose the legacy path for new work, and do not assume a retraction made by one is readable as a job by the other. The interception point is what makes the canonical route reachable at all: `/stacks*` never reaches `handleApiRequest` (`packages/api/src/host/server.ts` hands it to the KG sub-app first), so a handler inside `api.ts` alone would be dead code that still passed every focused test.

## Specs

**S1** — verbatim:

> DELETE /stacks/:stackId/sources/:identity on the wiki compiler surface.

> `identity` is the SOURCE IDENTITY, the same value the compiler uses as `storage_path` in `stack_documents`. NOT a documentId, NOT a filename. Note `storage_path` is NOT unique per stack (only `unique_hash_per_stack` is) — decide and STATE what you do if `identity` resolves to more than one row; do not silently pick one.

> Anchor: the compiler `/api` mount is `packages/api/src/host/api.ts:891` (`export async function handleApiRequest(`) and its exact-path branches are `:898` (`if (req.method === "POST" && pathname === "/api/ingest") {`) and `:903` (`if (req.method === "POST" && pathname === "/api/compile") {`). No `/stacks` route is claimed there, and the compiler listener hands every `/stacks` request to the KG sub-app FIRST — `packages/api/src/host/server.ts:632` (`if (graph !== undefined && isGraphPath(req.url)) {`) over `GRAPH_PATH_PREFIXES` (`:721-729`, `:724` `"/stacks",`) — before `handleApiRequest` at `:643`, so a new `/stacks/...` path is answered by the KG app unless T4 claims it ahead of that hand-off.

> Anchor: `stack_documents` declares `storage_path text not null` (`packages/llmwiki-kg/db/schema.sql:50`) inside the table opened at `:41`, and its only unique constraint is `constraint unique_hash_per_stack unique (stack_id, source_hash)` (`:75`). `storage_path` appears in no unique constraint, so one identity can resolve to several rows and the choice is the endpoint's to state.

**S2** — verbatim:

> Atomic: remove the sources entry AND enqueue the reconciliation compile in the SAME call.

> Anchor: the removal is `packages/llmwiki-kg/ts/src/core/document-consolidation.ts:928-939` (`export async function forgetDocumentRows(`, calls at `:933-934`, `delete from stack_documents` at `:936`). The job store is `wiki.ingest_job` (`packages/wiki/src/dimensions/wiki/migration_wiki_jobs.sql:34`, primary key `:56`), its SOLE INSERT is `packages/wiki/src/services/ingest/jobs/job-store.ts:98` (`insert into wiki.ingest_job`), and the creator the enqueue path calls is `packages/wiki/src/services/ingest/jobs/registry.ts:94` (`create(source: string, now: Date, stackId?: string): IngestJob;`) — called at `packages/api/src/host/api.ts:242` (`const job = registry.create(source, new Date(), stackId);`). `document_ingests` does not exist in this repo (`git grep -n document_ingests` answers nothing outside `odd/`), so that job store is the one the endpoint writes.

**S3** — verbatim:

> Responses: 202 with body { deleted: <identity>, jobId: <id> } · 404 with body { error: { code: source_not_found, message } } when absent, NOT a silent 204 · 409 with body { error: { code: busy, message } } when a job is in flight for that stack.

> `stackId` is REQUIRED in the path, no default. Resolve identity yourself: do not assume the client knows whether the source still exists.

> Anchor: the `{ error: { code, message } }` envelope is `packages/wiki/src/viewer/respond.ts:28` (`export function writeJsonError(`, body `writeJson(res, status, { error: { code, message } });` at `:35`), already used for a lock conflict at `packages/api/src/host/api-resolutions.ts:150` (`writeJsonError(res, 409, "busy", ...)`). `source_not_found` is a NEW code — `git grep -n 'source_not_found'` answers nothing in this tree. The 202-accept shape is `packages/wiki/src/services/ingest/jobs/types.ts:420` (`export interface IngestJobAccepted {`), written at `packages/api/src/host/api.ts:250` (`writeJson(res, 202, accepted);`).

> Anchor: NO helper answers "a job in flight for this STACK". `deletabilityOf` (`packages/wiki/src/services/ingest/jobs/delete.ts:92`) classifies ONE `IngestJob`, and `IngestJob` carries no Stack field (`git grep -n 'stackId' packages/wiki/src/services/ingest/jobs/types.ts` answers nothing); the Stack lives on the durable row (`migration_wiki_jobs.sql:35`, `stack_id uuid`) and is readable only through `listIngestJobs(db, stackId, limit)` (`packages/wiki/src/services/ingest/jobs/job-store.ts:244`). The status values a row can hold are `IngestStatus` = `"queued" | "running" | "succeeded" | "unchanged" | "failed"` (`types.ts:82-87`) and `CompileStatus` = `"skipped" | "busy" | "queued" | "running" | "succeeded" | "failed"` (`types.ts:107-113`); `isSettled` (`packages/wiki/src/services/ingest/jobs/registry.ts:75`) is the per-job predicate that reads them.

**S4** — verbatim:

> Delete -> re-ingest the SAME source must complete without a raw 23505. Two acceptable outcomes; say which you implemented and why: 1. revive: the re-ingest clears `retired_at` (sets it NULL) on the rows it re-asserts, and the write path does not trip `unique_identity_per_stack`; 2. typed, visible error: a named error the client can see and act on, never a driver-level unique violation surfaced raw.

> Anchor: `unique_identity_per_stack` is NOT partial — `packages/llmwiki-kg/db/schema.sql:523-525` (`alter table ontology_entities add constraint unique_identity_per_stack` / `unique (stack_id, identity_key)`). `findExistingEntity` (`packages/llmwiki-kg/ts/src/core/document-consolidation.ts:118`) splices `${retirementClause()}` at `:128` and `:136`, so a row carrying `retired_at` is INVISIBLE to reuse; `retirementClause` is `packages/llmwiki-kg/ts/src/core/retirement-filter.ts:119-122` (`and ${column} is null`). `insertEntity` (`document-consolidation.ts:300`) has NO `on conflict` clause at all: its whole statement runs `insert into ontology_entities (` at `:306` through `returning id, ontology_verdict` at `:322`. `upsertRelationshipRow` (`:740`) delegates to `relationshipUpsertSql` (`:664-700`), which DOES carry `on conflict (stack_id, from_entity_id, to_entity_id, type)` at `:686` with a `do update set` at `:687-697`.

> Anchor — THE TRAP, and it is about the chunk ledger, not the graph: `forgetDocumentRows` performs exactly three deletes — `retireRelationshipsOnlySupportedBy` → `delete from ontology_relationships edge` (`packages/llmwiki-kg/ts/src/core/source-forget.ts:162-165`), `retireGraphRowsOnlySupportedBy` → `delete from ontology_entities entity` (`:139-142`), and `delete from stack_documents ...` (`document-consolidation.ts:935-938`). Chunk and support rows leave by FK CASCADE (`entity_source_documents.document_id ... on delete cascade`, `schema.sql:217`; `relationship_source_documents`, `:1207`; `document_chunks.document_id`, `:89`), but the cache the compiler's ingest path actually reads is `wiki.kg_extracted_chunks` (`packages/wiki/src/dimensions/kg/chunk-reuse.ts:119` select, `:149` insert, DDL `packages/wiki/src/dimensions/wiki/migration_wiki_kg_extracted_chunks.sql:43-55`), which no `forget` touches — `git grep -n 'delete from wiki.kg_extracted_chunks'` answers nothing. `pendingChunks = chunks.filter((chunk) => !known.has(chunk.contentHash))` (`packages/wiki/src/dimensions/kg/index.ts:959`) therefore answers EMPTY after a forget, `extractPendingChunks` is handed nothing, and the graph write runs with empty arrays while nothing errors.

**S5** — verbatim:

> ingest S -> DELETE sources/:identity -> re-ingest S. Assert: the second ingest completes; the run is not refused; `GET /stacks/:stackId/documents` lists the source again afterwards. The test must FAIL VISIBLY if the 23505 returns — assert on the outcome, not on a log line, and observe the RED before your fix and quote it.

> Anchor: `GET /stacks/:stackId/documents` is registered by the KG Express sub-app, not by the compiler's `/api` mount — `packages/llmwiki-kg/ts/src/routes/documents/router.ts:61` (`router.get("/stacks/:stackId/documents", deps.wrap(listDocuments));`), mounted at `packages/llmwiki-kg/ts/src/server.ts:243` (`app.use(createDocumentsRouter(deps));`) and guarded by the API key at `router.ts:58`. The compiler listener re-serves that same app for `/stacks` (`packages/api/src/host/server.ts:724`, `:632`), so the assertion reaches the route through the compiler port only by that hand-off; on the compiler's own `/api` mount the path does not exist.

**S6** — verbatim:

> Add the three endpoint cases: 202 with a jobId, 404 for an absent source, 409 while busy. And one case per rule you add, asserting every observable effect (status code, exact body, and that a rejected call left stored data unchanged).

> Anchor: the existing 409 vocabulary a new endpoint must not fork — `DELETE_REFUSAL_HTTP` (`packages/api/src/host/api.ts:628-630`, `"still-live": { status: 409, code: "job_still_working" }`) and the lock conflict `packages/api/src/host/api-resolutions.ts:150` (`writeJsonError(res, 409, "busy", ...)`). The four Stack refusals a path-named Stack already produces are the union on the `code` field at `packages/wiki/src/viewer/respond.ts:47`.

**S7** — verbatim:

> E7 delivers retraction BY DELETION. Reversibility as a product (listing/reverting retirements, its own UI and policy) is a SEPARATE feature. Do not build it.

> If the ONLY way to satisfy this is a `retired_at` writer that drags in audit tables or a who-revives-whom policy, STOP and report the real size. Do not implement it. Do not ship half.

> Anchor: `retired_at` has ZERO production writers at this SHA. `git grep -nE 'set +retired_at|retired_at *='` returns five statements, all in `packages/llmwiki-kg/ts/src/core/retirement-filter.test.ts` (`:92`, `:115`, `:144`, `:165`, `:191`) plus one doc comment (`retirement-filter.ts:51`); the column is declared by `schema.sql:703-704` and `migration_kg_retirement.sql:65-66`, and `retirement-filter.ts:48-49` states it plainly ("Nothing marks a row yet (retraction still deletes), so every row in every Stack carries `retired_at is null` today"). `schema.sql:699-700` states the intended revive route: "A retired row is KEPT, which is what lets a returning source clear the mark through the row's ordinary write path."

## Tasks

- T1 [ ] feature document + verified anchors — S1-S7 — inline (parent) — `-`
- T2 [x] RED test for delete -> re-ingest: one failing test asserting the second ingest completes, the run is not refused, and `GET /stacks/:stackId/documents` lists the source again; quote the RED — S5 — writer — `-`
- T3 [x] the coherence outcome chosen from the observed RED (revive vs typed, visible error) with its own tests, one per rule added — S4, S6 — writer — `-`
- T4 [x] `DELETE /stacks/:stackId/sources/:identity`: atomic forget + enqueue, 202/404/409, and the identity-resolves-to-many decision — S1, S2, S3, S6 — writer — `-`
- T5 [ ] gates with scope + independent verification, one verdict per `S#` — S1-S7 — verifier — `-`

## Verification record (T2, T3, T4) — evidence, per rule

### S5 — the RED for delete -> re-ingest, quoted

The decisive failure, observed before the ledger fix, in `packages/api/src/host/api-source-retraction-coherence.test.ts`:

```
AssertionError: expected 0 to be greater than 0
 ❯ api-source-retraction-coherence.test.ts:270:32
    269|     const after = await graphOf(world);
    270|     expect(after.nodes.length).toBeGreaterThan(0);
```

Everything the same case asserted BEFORE that line had already passed, and that is what makes the zero decisive rather than an artefact: the non-vacuity read `before.nodes.length > 0` on the same instrument; the retraction `202` with its `jobId`; the re-ingest `202` with no `error` key; its job settled (`isSettled` true, neither half `failed`); and `GET /stacks/:stackId/documents` listing the source again as `[ 'note' ]`. Nothing threw — no refusal, no 23505 — so the run "succeeded" with an empty graph, exactly the trap S4 names.

Two earlier runs failed on MY TEST SETUP, not on the product, and are recorded so the RED above is not mistaken for the first attempt: `expected 0 to be greater than 0` at the BEFORE-retraction read (the extraction double was defined but never queued — `setToolResponse` was missing, so no entities were ever produced), and `expected [ 'note' ] to deeply equal [ 'note.md' ]` (`GET /stacks/:stackId/documents` answers a derived TITLE in `filename`, not the basename). Both were ruled out by making them pass on the pre-fix tree before the product assertion was read.

### S4 — the twin case is not vacuous (the verifier's independent proof)

The twin case asserts `toolCalls() - spent === 0` for a live source whose body shares the note's leading chunks. Two independent widening/removal experiments prove that assertion has teeth, both run by the verifier:

- widening the ledger delete to `where stack_id = …` (dropping `and source = …`) made the twin case FAIL with **3 extra extraction calls** — the hash-only delete does cost a live document its skip decision;
- disabling the ledger delete entirely made the coherence case FAIL with `expected 0 to be greater than 0`.

So the pair discriminates in both directions: too wide is caught by the twin, too narrow (absent) is caught by the coherence case. The chunker was also measured directly: the note and its twin share two of three chunk hashes (`d12706ead31a`, `b84250d4f25d`) and differ in the third, which is why the twin is a real sharer rather than a coincidental neighbour.

### V1 — the intercepted route carries the KG app's api-key guard

`/stacks/:stackId/sources/:identity` belonged to the KG app at base, where `router.use(deps.apiKey)` guarded it (`packages/llmwiki-kg/ts/src/routes/documents/router.ts:58`). Claiming the path moved it out from under that guard, so the handler now applies **the same policy instance**: `admitApiKey` (`packages/api/src/host/mcp-http.ts:191`), which is `createRequireApiKey(kgConfig)` — the factory and the process config the graph app binds — over the raw response. It is called FIRST, before any read or write, and before the origin policy (`packages/api/src/host/api-source-retraction.ts:219`). Exported rather than copied: one adaptation, two callers, so the decision cannot drift from the graph's. RED observed before the guard: `AssertionError: expected 202 to be 401` (`- 401` / `+ 202`) with the row deleted; GREEN after: `Tests 2 passed (2)`.

### S6 — every refusal has a case, or is gone

- `404 source_not_found`, `409 busy`, `409 ambiguous_source`, `400 invalid_request` — each with its own case in `api-source-retraction.test.ts`.
- `retraction_requires_stack` — PROVEN REACHABLE through the public surface: a host whose environment names no database answers it, exercised by removing `DATABASE_URL`/`AKS_DATABASE_URL` for the length of one request. It moved from **409 to 503**, because `busy` and `ambiguous_source` are 409s about the state of a resource the caller named while this one says the deployment cannot serve the operation at all; 503 is the status the mount already uses for that class (`jobs_unavailable`). Case: `answers 503 retraction_requires_stack and deletes nothing`.
- `503 jobs_unavailable` — PROVEN UNREACHABLE and DELETED. `startHost` always builds a registry (`options.ingestJobs ?? durableRegistryFor(…)`, `packages/api/src/host/server.ts`), so a mount with a project root always has one. A mount with no registry now simply does not claim the path, and the graph app answers as it did at base — no second response vocabulary, and no untested refusal left in the file.

### Named gaps, recorded and not built

- **The one cast.** `tx as unknown as ForgetHandle` (`packages/api/src/host/api-source-retraction.ts:192-193`) has no real type available: `forgetDocumentRows` names the concrete drizzle handle while the transaction seam types `DatabaseHandle`, and the value IS a drizzle transaction at runtime — the same widening `withTenant` performs in the opposite direction (`packages/wiki/src/dimensions/wiki/page-store.ts:186`).
- **A trailing slash.** `DELETE /stacks/:id/sources/` (empty remainder) does not match the route's shape, so it falls through to the KG app's 404 instead of a named `400`. Known behaviour, not a defect of the guard.

### The absent CORS headers on this route — a restriction, not a defect

The retraction route answers with no `Access-Control-*` header, and that is a decision rather than a bug. The request is claimed at `packages/api/src/host/server.ts:657-658` — `dispatch(req, res)` runs only when `claimSourceRetractionRoute` declines — before the `/stacks` hand-off to the graph app at `:633` -> `:636` (`graph(req, res)`), because `"/stacks"` is one of `GRAPH_PATH_PREFIXES` (`:728-736`, the member at `:731`). Sibling `/stacks/*` requests do enter that app and do carry the header: its hand-written middleware is `packages/llmwiki-kg/ts/src/server.ts:70`, sets the literal `*` at `:87` when the request carries an `Origin`, and is installed by `installMiddleware` at `:190-193`. Nothing on either path ever sets `Access-Control-Allow-Credentials`, and the retraction handler adds no header of its own.

Not fixing it is deliberate: this repository has ZERO browser consumers of `/stacks/*`. The viewer assets fetch only same-origin `/api/*` — `/api/graph`, `/api/health`, `/api/index`, `/api/pages`, `/api/reviews`, `/api/search`, `/api/workflow-runs`, `/api/workflows/...` — and not one of them resolves to `/stacks`. Adding CORS here would be defence with no client to defend.

Consequence for whoever comes next: if a browser client ever consumes `/stacks/*`, this route will be the only one that does not work. Whoever writes that client must ADD a test pinning the difference, because nothing today asserts the absent header on `DELETE /stacks/:stackId/sources/:identity`; the only nearby pin, `test/viewer-server-security.test.ts:102`, asserts `Access-Control-Allow-Origin` is null on the viewer's GET routes and never touches this path.

### Closing evidence

**The guard, as the verifier independently confirmed it.** One middleware INSTANCE, not a second policy: `admitApiKey` is `createRequireApiKey(kgConfig)` — the factory and the process config the mounted KG app binds — called FIRST in `handleSourceRetractionRequest` (`packages/api/src/host/api-source-retraction.ts:219`), ahead of the target parse, the `isDatabaseConfigured` refusal, the origin policy and every read and write. Fail-open is preserved by the middleware's own first branch (`if (!cfg.authEnabled) { next(); return; }`), which is why the rest of this slice's suites still run with no `AKS_API_KEY` and pass.

**The three probes, reproduced in both directions.**
1. `GET /stacks/:id/documents`, the control: `401` with the graph's `detail` body — the guard was genuinely enabled, so the case is not measuring a disabled policy.
2. `DELETE /stacks/:id/sources/:identity` with no `X-API-Key`: `401` and **the row survives**.
3. The same DELETE WITH the configured key: `202` and **the row is deleted**, with its `jobId` settling.
The RED that started it was exactly the defect those probes describe: `expected 202 to be 401`, with the row already gone.

**The refusal vocabulary after this pass.** `retraction_requires_stack` moved from `409` to `503`, because `busy` and `ambiguous_source` are 409s about the state of a resource the caller named while this one says the deployment cannot serve the operation at all; it now has its own case, which reaches it by naming no database for one request. `503 jobs_unavailable` was DELETED: `startHost` always materialises a job registry when a project root is mounted, so that branch answered a mount shape this host never builds, and a mount without a registry now simply does not claim the path — the graph app answers as at base, with no second vocabulary for one route.

**Deferred, not passing.** Every post-commit gate stays deferred by L4. `pnpm run gates:static` reports `fallow:ci failed (exit 1)` and that leg is VACUOUS, not red on a finding: `scripts/fallow-ci.sh` audits the commit CHANGESET against `origin/main`'s merge-base and fails closed when the base IS HEAD — with no commit there is nothing to compare. The other five legs are green (`tsc`, `typecheck:kg`, `typecheck:tests`, `fallow:kg`, `lint`), and the whole command therefore exits `1` on that one deferred leg.

**Two notes carried forward.**
- CORS on this path is a RESTRICTION, not a gap: the KG app runs `cors` before its routers and the intercepted response does not, which is set out in full above under "The absent CORS headers on this route — a restriction, not a defect". A browser caller relying on the graph app's CORS headers for this exact path is the one client shape that will not work.
- `packages/api/src/host/server.ts` now sits at **399 of the 400** effective lines the ratchet allows (928 lines total, 399 non-comment). The next edit there must RECLAIM a line rather than add one; this slice already paid for its interception by extracting the dispatcher body into `dispatch` so the claim adds one line to a short arrow instead of one line to a function at the limit.

### The sibling-path defect — fixed in one door of three

**The defect is not fixed. It is fixed in ONE door of three.** The defect is that removing a source can leave `wiki.kg_extracted_chunks` claiming that source's chunk texts were already extracted, so a later re-ingest reuses those hashes while the graph rows they produced are gone. Three paths remove a source, and this slice closed exactly one of them:

1. `DELETE /stacks/:stackId/sources/:identity` (E7, this slice) — **CLOSED.** It invalidates the source's ledger rows (`delete from wiki.kg_extracted_chunks where stack_id = … and source = …`) inside the same transaction that deletes the document and graph rows, so a re-ingest of that source extracts again.
2. `POST /api/ingest { "retract": true }` (the legacy inline path, `packages/api/src/host/api-retraction.ts`) — **OPEN.** It marks the source and compiles inline, and it never touches the ledger. The compile's reconcile is what removes the graph rows, so this path reaches the SAME silent end state E7 was fixed for: a re-ingest of that source reuses hashes whose graph rows are gone, extracts nothing, and answers success with an empty graph.
3. `DELETE /stacks/:stackId/documents/:doc_id` (the KG server surface, `packages/llmwiki-kg/ts/src/routes/documents/delete.ts`) — **OPEN.** Same shape of removal, ledger untouched: the document row goes and nothing invalidates the hashes recorded for the source it carried, so the next ingest of that source is told its chunks were already extracted.

Both open doors sit outside this slice's surfaces — `api-retraction.ts` is fenced by L3, and the KG server routes by the task that opened it — and each is its own change with its own tests. Until they are closed the defect is real in production, not theoretical: only a caller that uses the E7 endpoint is protected.

## Log

- **L1** — the human instruction, verbatim:

```markdown
## Scope, set by the human after the design review
- E7 delivers retraction BY DELETION. Reversibility as a product (listing/reverting retirements, its own UI and policy) is a SEPARATE feature. Do not build it.
- But E7 must be coherent in its own main flow: delete -> re-ingest the same source must not produce a raw 23505.

## Verified facts you inherit — do not re-derive, spot-check them
- `core/source-forget.ts:139-142` and `:162-165` already hard-DELETE from `ontology_entities` / `ontology_relationships` for rows whose ONLY support is that source. The graph does disappear by that path today.
- `document-consolidation.ts:928-939` deletes the `stack_documents` row for the source.
- `dimensions/kg/index.ts:949-959`: `pendingChunks = chunks.filter((chunk) => !known.has(chunk.contentHash))`. Full reuse means NO_CHUNKS_EXTRACTED, so `writeGraphRows` runs with EMPTY arrays. This is the trap that keeps the graph empty after a re-ingest even when nothing errors.
- `findExistingEntity` splices the retirement clause, so a row with `retired_at` set is INVISIBLE to reuse (`document-consolidation.ts:124-137`); `insertEntity` has NO `on conflict` (`:305-323`); `unique_identity_per_stack unique (stack_id, identity_key)` (`schema.sql:524-525`) is NOT partial.
- `retired_at` has ZERO writers today (47 occurrences, 8 files, none in a SET/INSERT/conflict clause). T1 landed the column; nothing sets it.

## What to build, in this order

### A. The endpoint
DELETE /stacks/:stackId/sources/:identity on the wiki compiler surface.
- `identity` is the SOURCE IDENTITY, the same value the compiler uses as `storage_path` in `stack_documents`. NOT a documentId, NOT a filename. Note `storage_path` is NOT unique per stack (only `unique_hash_per_stack` is) — decide and STATE what you do if `identity` resolves to more than one row; do not silently pick one.
- Atomic: remove the sources entry AND enqueue the reconciliation compile in the SAME call. Confirm first which job store that writes (`wiki.ingest_job`, `migration_wiki_jobs.sql:34-57`, sole INSERT `job-store.ts:97-105`) — `document_ingests` DOES NOT EXIST in this repo, so nothing forbidden is touched.
- Responses: 202 with body { deleted: <identity>, jobId: <id> } · 404 with body { error: { code: source_not_found, message } } when absent, NOT a silent 204 · 409 with body { error: { code: busy, message } } when a job is in flight for that stack.
- `stackId` is REQUIRED in the path, no default. Resolve identity yourself: do not assume the client knows whether the source still exists.

### B. THE COHERENCE REQUIREMENT — this is why the slice exists
Delete -> re-ingest the SAME source must complete without a raw 23505. Two acceptable outcomes; say which you implemented and why:
  1. revive: the re-ingest clears `retired_at` (sets it NULL) on the rows it re-asserts, and the write path does not trip `unique_identity_per_stack`;
  2. typed, visible error: a named error the client can see and act on, never a driver-level unique violation surfaced raw.
If the ONLY way to satisfy this is a `retired_at` writer that drags in audit tables or a who-revives-whom policy, STOP and report the real size. Do not implement it. Do not ship half.

### C. The test that decides whether this slice is real
ingest S -> DELETE sources/:identity -> re-ingest S. Assert: the second ingest completes; the run is not refused; `GET /stacks/:stackId/documents` lists the source again afterwards. The test must FAIL VISIBLY if the 23505 returns — assert on the outcome, not on a log line, and observe the RED before your fix and quote it.
Add the three endpoint cases: 202 with a jobId, 404 for an absent source, 409 while busy. And one case per rule you add, asserting every observable effect (status code, exact body, and that a rejected call left stored data unchanged).

## Method
`odd/tasks/e7-source-retraction.md`: header, `## Specs` with `S#` quoting the human requirement verbatim and the two acceptable outcomes above, `## Tasks`, `## Log` with L1 = the human instruction verbatim. Test-first: ONE failing test per rule, observe RED, then GREEN.

## House rules
Files under 400 effective lines, functions and tests under 40, no `any`, English artifacts. Never speculate about code you have not opened. Do not touch `documents` semantics, AgentDocumentor, or the KG server routes.

## Report
Which of the two coherence outcomes you implemented, and why. The identity-resolves-to-many decision. The RED for the delete-to-re-ingest test before the fix, quoted. The endpoint cases. Gates with scope. `git show --stat` per commit, final SHA.
Last line: Risk: item N (reason), then one sentence stating whether delete -> re-ingest completes without a raw 23505, and one stating what a client sees when the source is absent.
```

- **L2** — the product owner's decision on the coherence fence: chunk-ledger invalidation STAYS IN E7, because a silent empty graph is worse than the loud 23505. Implemented as a source-scoped `delete from wiki.kg_extracted_chunks where stack_id = … and source = …` inside the DELETE route's own transaction (`packages/api/src/host/api-source-retraction.ts`). The ledger's key is `(stack_id, source, content_hash)`, which makes that statement exact: no other source's skip decision is reachable from it, so no live document loses a skip it had.

- **L3** — the product owner's decision on the two mechanisms, recorded in the section at the top of this document and not revisited: `DELETE /stacks/:stackId/sources/:identity` is CANONICAL from now on (asynchronous, leaves a `wiki.ingest_job` row, auditable); `POST /api/ingest { "retract": true }` is LEGACY (synchronous, marks the source and compiles inline, enqueues no job). Neither is unified, redirected, deleted or edited, and `api-retraction.ts` plus its tests are untouched. Unification is a separate feature for the human to decide.

- **L4** — the product owner's instruction on delivery: the work stays in the working tree, complete and green, UNCOMMITTED until the owner says otherwise. `fallow:ci` and every post-commit gate are DEFERRED by instruction — they are not run for this task and are never reported as passing.
