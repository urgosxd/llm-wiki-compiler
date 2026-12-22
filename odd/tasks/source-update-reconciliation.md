# Source update reconciliation (CAMINO 1 + CAMINO 2)

Replace a source in place (same `documentId`, new content) through `PUT /stacks/:stackId/documents/:documentId`
and make `supersede_document` effective, both through one shared **per-document reconciliation** that
retires only the entities and relationships whose sole live attribution is the updated/superseded document.

Base: main @ 25641286. Branch: `feat/source-update-reconciliation`. No push. No prod DB.

## Specs

**S1 — authorization, verbatim.** *"Implement CAMINO 1 (update a source in the SAME document) and CAMINO 2
(make supersede_document effective) on main @ 25641286, sharing the per-document reconciliation piece."*

**S2 — the PUT contract, fixed early (this is the contract for AgentDocumentor's "Actualizar fuente" UI).**
Route: `PUT /stacks/:stackId/documents/:documentId`.
- Auth: the same `X-API-Key` requirement as the existing KG `/stacks/:stackId/documents` routes.
- Request: `multipart/form-data` with one `file` field carrying the replacement bytes — the same multipart
  parsing and the same size bound as `POST /stacks/:stackId/documents`.
- Success `200` JSON: `{"documentId": "<id>", "sourceHash": "<sha256 hex>", "chunks": <number>, "retiredEdges":
  [{"from": "...", "to": "...", "type": "...", "polarity": "...", "modality": "..."}, ...]}`; `chunks` is the
  number of chunk rows stored for the document after the replacement; `retiredEdges` lists the relationships
  retired by this act, in deterministic order (empty array when none).
- Refusals — every one of them leaves stored bytes, chunks, the `stack_documents` row, the projection and
  `graph_events` unchanged:
  - `401`/`403` — missing/invalid API key, same as the existing KG routes.
  - `404` `stack_not_found` — the stack does not exist (same error shape as the upload route).
  - `404` `document_not_found` — the document does not exist, belongs to another stack, or is forgotten.
  - `409` `document_superseded` — the target document is already superseded (a superseded document is
    frozen; update its replacement instead).
  - `409` `extension_mismatch` — the replacement file's extension differs from the existing document's
    extension. The storage path `<UPLOAD_DIR>/<stackId>/<documentId><ext>` is kept; a different extension is
    refused rather than rewriting the path.
  - `409` `hash_conflict` — the new `source_hash` equals the `source_hash` of a DIFFERENT document in the
    same stack; `unique(stack_id, source_hash)` is never violated. The refusal names the conflicting
    `existingDocumentId`.
  - `400` invalid/empty/missing `file`, and `413` over the upload size bound — same behaviour as upload.
- Same content: if the new `source_hash` equals the target document's current `source_hash`, the request is a
  `200` no-op — nothing is written, `chunks` is the current stored count, `retiredEdges` is `[]`.
- Accepted replacement: new bytes written to the SAME `storage_path`; the document keeps its `documentId` and
  stored `filename`; content-derived fields (`source_hash`, `size_bytes`, `content_type`, `truncated`,
  `original_length`) are updated in place.

**S3 — in-place re-chunk, surplus chunks deleted.** The replacement reuses the document's ingest
(chunk + extract) path on the new bytes; chunks are upserted by `(document_id, chunk_index)` and every
surplus chunk row with `chunk_index >= N` for that document is deleted, so no stale chunk content remains.

**S4 — per-document reconciliation (the shared piece).** One routine used by both CAMINO 1 and CAMINO 2:
- It compares the entities/relationships this document currently attributes (live attribution rows from the
  projection) against what the NEW content declares/corroborates — or, for a supersession, against nothing.
- For each such entity/relationship no longer supported by this document: detach this document's attribution.
  If at least one other live attribution remains, the edge/entity stays live and only this attribution is
  dropped (no retirement). If NO other live attribution remains, emit `EdgeRetired` (or `NodeRetired` for an
  entity) with the act's `reason` and `actor` through the existing emitter.
- The same rule applies at node level (entities): a node whose sole live attribution is the updated/superseded
  document and which the new content no longer declares is retired with the act's reason/actor; a node still
  attributed by another document only loses this attribution.
- It is idempotent, touches no other document's edges/attributions, and writes only through the projector:
  `graph_events` stays append-only (no UPDATE/DELETE), no direct CRUD on `ontology_*`, and no
  `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge` identifier
  (`test/no-generic-graph-mutation.test.ts` stays green).

**S5 — CAMINO 2: `supersede_document` becomes effective.** On marking a document `superseded_by`, apply the
SAME reconciliation with the act's reason and actor: every entity/relationship whose only live attribution is
the superseded document is retired as in S4; shared ones only lose that document's attribution.
`supersededBy` stays an opaque string. The served-read filter is NOT changed to join `superseded_at`
(`retired_at is null` stays the only served-read filter); a superseded document stops feeding served edges
because the reconciliation at supersede time is the lever. A superseded document no longer feeds served edges.

**S6 — the wiki compile shows no retired precondition.** Verify whether the wiki compile generation prompt
(`POST /api/compile` -> `runGenerationStage`) can include retired relationships/entities (retired_at not
null); if it can, fix it so the prompt/body input excludes retired graph material. Confirm the wiki compile
rewrites the page body from the replaced source. Covered by a deterministic test with no vendor call.

**S7 — deterministic tests and gates.** TDD (RED before GREEN), deterministic only, no vendor calls; each test
asserts every observable effect and that a rejected input leaves stored data unchanged. Docs updated:
`docs/ingest-api-contract.md`, `docs/openapi/ingest.openapi.json`, `docs/kg-mcp.md`,
`docs/kg-event-sourced-graph.md`. Gates: `tsc --noEmit`, `typecheck:kg`, `typecheck:foundation`, `build`,
`typecheck:tests` (must stay at its base entries), `lint` (base red: same 10 violations in 7 untouched files,
0 in changed files), `FALLOW_BASE=25641286 fallow:kg` 0 introduced, focused suites. Repo limits: 400-line
files, 40-line functions/tests. Conventional commits.

**S8 — boundaries.** No push. Do not touch the primary checkout / main. Never touch `test-wiki-agent`
(5322f43), `pairs/llmwiki-agentdoc` (7981078a), AgentDocumentor, `evidence/`. No prod DB. If the design
cannot hold or a risk appears (retiring a shared edge, source_hash collision, anything), STOP and report before
inventing.

## Tasks

| Task | Spec | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S4 | gentle-ai-worker | pending | pending close-out |
| T2 | S2, S3, S4, S7 | gentle-ai-worker | pending | pending close-out |
| T3 | S5, S7 | gentle-ai-worker | pending | pending close-out |
| T4 | S6, S7 | gentle-ai-worker | pending | pending close-out |
| T5 | S1-S8 | gentle-ai-verify | pending | pending close-out |

## Log

**L1 — assignment, verbatim.**

```
Project assignment for branch feat/source-update-reconciliation:

Implement **CAMINO 1 (update a source in the SAME document)** and **CAMINO 2 (make supersede_document effective)** on main @ 25641286, sharing the **per-document reconciliation** piece. New branch in your own worktree off 25641286. **No push. Do not touch the primary checkout / main.** Never touch test-wiki-agent (5322f43), pairs/llmwiki-agentdoc (7981078a), AgentDocumentor, evidence/. **No prod DB.**

## Measured context (recon wM7 — read the code before trusting it)

Upload always mints documentId = randomUUID() (upload.ts:173), path <UPLOAD_DIR>/<stackId>/<documentId><ext> (storage.ts:56-61), dedup only by source_hash (upload.ts:145-161; unique(stack_id, source_hash) schema.sql:75); no content UPDATE exists. POST /stacks/:stackId/documents/:doc_id/ingest reads bytes at storage_path and re-chunks in place (compile-chunks.ts:865 "on conflict (document_id, chunk_index) do update"); .../compile reads only stored chunks. The projection never deletes (live-projection.ts:25) and re-extraction only emits Declared/Corroborated/Attached — **no reconciliation emits EdgeRetired/EdgeSuperseded**. supersede_document only marks stack_documents.superseded_at/by (supersede-document.ts:203-211), no effect on edges. Served reads filter only retired_at is null (retirement-filter.ts:119-122), never superseded_at. Wiki pages are rewritten only by the wiki compile (POST /api/compile -> runGenerationStage, compiler/index.ts:1048,1301).

## CAMINO 1 — replace a source (same documentId, new content)

1. **NEW route PUT /stacks/:stackId/documents/:documentId** (multipart like the upload, or the shape that fits best — **fix it early and document it**). Validates the stack and an existing, non-forgotten document (404 document_not_found); writes the new bytes to the SAME storage_path (**extension change: decide and document** — keep the path or refuse a different extension); **recomputes source_hash honouring unique(stack_id, source_hash)** (if it collides with ANOTHER doc -> decide: 409 hash_conflict or reuse — never violate the unique); returns {documentId, sourceHash, chunks, retiredEdges} (200).
2. **Re-chunk in place** reusing the document's ingest path, **and delete surplus chunks** when the new content has fewer chunks (there is no DELETE today — without it stale chunks remain).
3. **PER-DOCUMENT RECONCILIATION (the missing piece)**: after re-extracting, compare the edges attributed to this doc (relationship_source_documents) against what the NEW version declares/corroborates; for the ones no longer corroborated **whose only attribution is this doc** -> emit EdgeRetired (reason/actor from the act) through the emitter; **if an edge is corroborated by another doc, only drop this attribution**; same at node level if it applies (decide and document). **Must be idempotent and must not touch other docs' edges.**
4. **Verify/fix that the wiki compile does not show the retired precondition**: (a) confirm whether the generation prompt excludes retired edges (**UNPROVEN** today); (b) if not, fix it; (c) the wiki compile (POST /api/compile) rewrites the body (the cases table).

## CAMINO 2 — make supersede_document effective

On marking a document superseded_by, **apply THE SAME reconciliation**: retire (EdgeRetired) the edges whose ONLY attribution is that document (or those depending only on superseded docs), with the act's reason/actor; supersededBy stays an opaque string; **document that a superseded doc no longer feeds served edges**. **Do NOT change the read filter to join superseded_at (too invasive): the reconciliation at supersede time is the lever.**

## Rules

- **No addNode/addEdge/removeNode/removeEdge/updateEdge operation.** test/no-generic-graph-mutation.test.ts must stay green. graph_events append-only; no UPDATE/DELETE on it; no direct CRUD on ontology_* (projection is the only writer).
- **TDD** (RED first, then GREEN): the PUT route (validations, 404, hash conflict, extension, surplus chunks deleted, response shape); the reconciliation (an edge whose only attribution is this doc gets EdgeRetired; an edge shared with another doc keeps living and only loses this attribution; idempotence; other docs untouched); supersede_document retires the same way; the wiki prompt/body no longer shows the retired precondition. Each test asserts every observable effect and that a rejected input leaves stored data unchanged. Deterministic only — **no vendor calls**.
- **Docs/spec**: the ingest API contract record + docs/openapi/ingest.openapi.json (new path/method if the OpenAPI covers these routes) + docs/kg-mcp.md / docs/kg-event-sourced-graph.md if the supersede effect is described there; the ODD feature doc under odd/tasks/ (header, ## Specs with S#, ## Tasks, ## Log L1 = this assignment verbatim).
- Gates: tsc --noEmit, typecheck:kg, typecheck:foundation, build, typecheck:tests (must stay at its base entries), lint (base red: same 10 violations in 7 untouched files — 0 in changed files), FALLOW_BASE=25641286 fallow:kg 0 introduced, focused suites. Repo limits (400-line files, 40-line functions/tests). Conventional commits.
- **If the design cannot hold, or there is a risk (retiring an edge shared between docs, source_hash collision, anything), STOP and report before inventing.**

## Report

Branch + SHAs; **THE CONTRACT for the consumer (AgentDocumentor's "Actualizar fuente" UI), fixed early**: method, path, request shape, response fields, every status code and refusal; what happens on extension change and on hash collision; the reconciliation rule (exactly when an edge is retired vs only detached) and whether it applies at node level; what you verified/fixed about the wiki prompt excluding retired edges; the supersede_document change; RED->GREEN numbers; docs touched; gates; FAILED/SKIPPED/UNPROVEN. Risk: item N (reason).
```
