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
  `graph_events` unchanged. Refusals use the existing FastAPI-shaped KG envelope additively:
  `{"detail": "<message>", "code": "<token>"}` (plus `"existingDocumentId"` on `hash_conflict`), with tokens
  `stack_not_found` (404), `document_not_found` (404), `already_superseded` (409, matching the existing
  supersede-route word), `extension_mismatch` (409), `hash_conflict` (409), `invalid_file` (the 400/422
  statuses upload uses for a missing/empty/invalid file) and `payload_too_large` (413):
  - `401` — missing/invalid API key, same as the existing KG routes (the KG guard emits 401 only).
  - `404` `stack_not_found` — the stack does not exist (same error shape as the upload route).
  - `404` `document_not_found` — the document does not exist, belongs to another stack, or is forgotten.
  - `409` `already_superseded` — the target document is already superseded (a superseded document is
    frozen; update its replacement instead).
  - `409` `extension_mismatch` — the replacement file's extension differs from the existing document's
    extension. The storage path `<UPLOAD_DIR>/<stackId>/<documentId><ext>` is kept; a different extension is
    refused rather than rewriting the path.
  - `409` `hash_conflict` — the new `source_hash` equals the `source_hash` of a DIFFERENT document in the
    same stack; `unique(stack_id, source_hash)` is never violated. The refusal names the conflicting
    `existingDocumentId`.
  - `400`/`422` `invalid_file` — invalid/empty/missing `file` (the same statuses upload uses for it), and
    `413` `payload_too_large` — over the upload size bound, same behaviour as upload.
- Same content: if the new `source_hash` equals the target document's current `source_hash`, the request is a
  `200` no-op — nothing is written, `chunks` is the current stored count, `retiredEdges` is `[]`.
- Accepted replacement: new bytes written to the SAME `storage_path`; the document keeps its `documentId` and
  stored `filename`; content-derived fields (`source_hash`, `size_bytes`, `content_type`, `truncated`,
  `original_length`) are updated in place.
- Route registration: the PUT is registered AFTER the existing GET/DELETE
  `/stacks/:stackId/documents/:doc_id` so the 405 `Allow` stays `GET, DELETE`, and the route must be declared
  in the pinned flow-surface register (a new group in `mcp/flow-surface-out-of-flow.ts`, since
  `mcp/flow-surface.ts` is at its 399-line ceiling).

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
- `NodeRetiredPayload` carries optional `reason` and `actor` (new optional fields on the existing event kind;
  no new event kind); node retirement is emitted with the act's reason/actor like `EdgeRetired`.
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
The `supersede_document` MCP payload field set stays unchanged (`{outcome, documentId, supersededBy,
supersededAt, message}`; 19 tools / 19 kinds unchanged); the existing pinned probes and the `docs/kg-mcp.md`
sentence "it touches no ontology row" are updated to the new expected effect in T3.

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
| T1 | S4 | gentle-ai-worker | done | pending close-out |
| T2 | S2, S3, S4, S7 | gentle-ai-worker | done | pending close-out |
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

**L2 — T1 (S4) closed: the shared per-document reconciliation.**

Convention: skill selection mandatory — `engineering-architecture` read before repository work
(`paths-injected`); where the project convention is stricter it governs: the projection (`projectStack`)
is the only writer of `ontology_*`, `graph_events` stays append-only and is written only through the core
emitter, and the reusable module lives in `core/document-reconciliation.ts`, never in
`mcp/supersede-document.ts`. Durable rules recorded here: `NodeRetiredPayload` carries optional `reason` and
`actor` on the EXISTING event kind (no new event kind; `ontology_entities` has no reason column, so the
projection columns stay untouched and the ground is log-only, exactly as on `EdgeRetired`); the
FastAPI-shaped KG refusal envelope is extended ADDITIVELY as `{"detail": "<message>", "code": "<token>"}`
(S2); "open attribution" splices `openSupportClause` from `core/source-forget.ts`, and retirements are built
by `edgeRetirement` / `nodeRetirement`, never composed by hand.

Exported surface for T2/T3: `reconcileDocumentAttributions(tx, stackId, documentId, supported, act)`
answering `ReconciliationOutcome {retiredEdges, retiredNodes, detachedEdges, detachedNodes}`;
`edgeSubjectKey(claim)`; `NOTHING_SUPPORTED`; types `SupportedSubjects`, `ReconciliationAct`, `RetiredEdgeRef`.
`NOTHING_SUPPORTED` is the whole-document (supersession) mode; a superseded document needs no other input.

Covered S#: S4. (The S2 and S5 amendments applied above are contract text for T2/T3, not implemented here.)

Evidence, all observed on this branch:
- RED: `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/document-reconciliation.test.ts` →
  suite failed with `Cannot find module './document-reconciliation.js'`, 0 tests run.
- GREEN: same command → `1 passed (1)` file, `9 passed (9)` tests, re-run twice with identical results. The
  nine cases: sole-attribution edge retired and no longer served; deterministic retired-edge order; shared
  edge keeps living with only this document's attribution closed; edge the new content still supports
  untouched; node-level rule (sole → `NodeRetired`, shared → detach only); idempotence (second run emits
  nothing, total event count unchanged); a sibling document's graph untouched; `reason`/`actor` recorded on
  both `EdgeRetired` and `NodeRetired`; blank reason refused before anything is written.
- Neighbour suites for the touched shared modules (`emissions`, `vocabulary`, `retirement-ground`,
  `retirement-ground-probes`, `writer-inventory`, `writer-emissions`, `document-detach`, `document-forget`,
  `source-forget`) → `9 passed (9)` files, `76 passed (76)` tests.
- `corepack pnpm exec tsc --noEmit` → exit 0; `corepack pnpm run typecheck:kg` → `817 files checked;
  0 diagnostics ... no regression`, exit 0.
- `corepack pnpm exec vitest run test/no-generic-graph-mutation.test.ts` → `15 passed (15)`, exit 0.
- `corepack pnpm run lint` → exit 1 with the same 10 pre-existing violations in 7 untouched files (base red),
  0 in changed files.
- `FALLOW_BASE=25641286 corepack pnpm run fallow:kg` → exit 0, `0 dead-code, 0 complexity, 0 duplication
  introduced` after extracting the one duplicate fixture block the first run measured inside the new test.

- Follow-up probe regression (the independent verifier's passing probes, added as
  `packages/llmwiki-kg/ts/src/core/document-reconciliation-probes.test.ts`, 6 cases: a CLOSED attribution
  of another document is not support; stack scoping; blank actor refused with stored state unchanged;
  force is part of the claim identity; a document with no open attributions is a no-op). Adaptations: the
  combined force case was split into two tests to fit the 39-line function limit and the probe's helpers
  were reshaped to avoid cross-file clones with the original suite; every supplied assertion is kept.
  `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/document-reconciliation-probes.test.ts
  packages/llmwiki-kg/ts/src/core/document-reconciliation.test.ts` → `2 passed (2)` files,
  `15 passed (15)` tests (6 probes + 9 original). No defect exposed: `document-reconciliation.ts` is
  unchanged. `corepack pnpm run lint` → the same 10 pre-existing violations in 7 untouched files, 0
  introduced; `FALLOW_BASE=25641286 corepack pnpm run fallow:kg` → exit 0, 0 introduced;
  `corepack pnpm exec tsc --noEmit` exit 0; `corepack pnpm run typecheck:kg` → 818 files, no regression.

Risk: item 1 (retirement events are irreversible in the append-only `graph_events` log; the rule that keeps
a wrong retirement from reaching another document is the `shared` predicate in `otherOpenSupport`, measured
by the shared-edge, shared-node and sibling-document cases).

**L3 — T2 (S2, S3, S4, S7) closed: the in-place source replacement route.**

Convention: skills loaded before repository work — `engineering-architecture` and `local-docs`
(`paths-injected`); `local-docs` required reading `docs/AGENTS.md` and `docs/README.md` before
touching `docs/`. Durable rules recorded here: (1) refusal envelope additivity — the route answers
`{"detail","code"}` (plus `"existingDocumentId"` on `hash_conflict`) through
`routes/documents/replace-error.ts`, leaves the sibling routes' envelopes untouched, and keeps the
shared pydantic 422 array for path parameters; (2) route registration — the PUT is declared in
`mcp/flow-surface-out-of-flow.ts` as a new out-of-flow group (the register still sits at 399 code
lines), and is registered AFTER the item's GET/DELETE pair, so the `405 Allow` an undeclared method
answers on that path is unchanged (`GET` — the first path-matching route's own method set, never a
union including `PUT`; the task's "GET, DELETE" premise was wrong for this app, since GET and DELETE
are two separate Express routes); (3) T1 reuse — the route calls `reconcileDocumentAttributions`
with `supported` computed from the NEW extraction (identity keys and `edgeSubjectKey(claim)`), never
from the projection, and `reason: "source_replaced"` / `actor: "documents-api"`; (4) the replacement
keeps `wrap`-free bounded transactions like the compile route, because it calls providers (S44).

Files: `routes/documents/replace.ts`, `replace-request.ts`, `replace-target.ts`, `replace-write.ts`,
`replace-error.ts`, `routes/ingest/replace-extraction.ts`, plus `dto.ts` (`DocumentReplaceResponse`),
`router.ts`, `mcp/flow-surface-out-of-flow.ts`, and minimal exports added to
`routes/ingest/compile-chunks.ts` (`consolidationEntities`, `consolidationRelationships`,
`ontologyArgument`, `resolveIdentityKeys`) and `routes/ingest/request.ts` (`textOfBytes`,
`truncateForExtraction`) so the route reuses the compile path's own row mapping.

Covered S#: S2, S3, S4, S7. (S5, S6 are T3, T4.)

Evidence, all observed on this branch:
- RED: `vitest run` over the three new suites → `3 failed (3)`, `21 failed | 1 passed (22)` before
  the route existed (the one pass is the PRESERVE 405 case, which already held).
- GREEN: same three suites → `3 passed (3)` files, `22 passed (22)` tests
  (`replace.test.ts` 15, `replace-reconcile.test.ts` 6, `replace-method.test.ts` 1).
- T1 suites + the new suites → `5 passed (5)` files, `37 passed (37)`.
- Neighbour suites for the touched shared modules (`documents-*` six files, `ingest/compile-route`,
  `ingest/persist-audit-rows`, `ingest/ingest-response-boundary`, `ingest-contract`,
  `ingest-audit-merge`, `ingest-failures`) → `12 passed (12)` files, `57 passed (57)`.
- Parity + mutation: `flow-surface-http-direction`, `flow-surface-parity`,
  `flow-surface-evidence-citation`, `packages/api/src/parity/openapi-ingest` (9 files),
  `test/no-generic-graph-mutation.test.ts` → `13 passed (13)` files, `83 passed (83)`.
- `tsc --noEmit` exit 0; `typecheck:kg` → 828 files, no regression, exit 0;
  `typecheck:foundation` exit 0; `build` exit 0;
  `FALLOW_BASE=25641286 fallow:kg` → exit 0, `0 dead-code, 0 complexity, 0 duplication introduced`.
- `lint` → exit 1 with the same 10 pre-existing violations in the 7 untouched files, 0 in changed
  files.
- `typecheck:tests` → exit 1 on two entries that involve NO changed file:
  `packages/wiki/src/ingest/web-error-redaction.test.ts: 1 diagnostics exceeds baseline 0`
  (`new Response(body, { status, headers })`, `HeadersInit` vs `exactOptionalPropertyTypes`) and
  `test/viewer-graph.test.ts: diagnostics decreased from 11 to 0; update the baseline`. Both are base
  state; no entry in a changed file moved.

- Follow-up probe regression (the independent verifier's passing probes, added as
  `packages/llmwiki-kg/ts/src/routes/documents/replace-probes.test.ts`, 9 cases: 401 with a
  configured key; malformed path parameters answer the pydantic 422 array with both locs; a
  different extension CASE is `409 extension_mismatch`; an extensionless document keeps its path and
  `.md` is refused; a hash held by a FORGOTTEN sibling is `409 hash_conflict` naming it; a non-UTF8
  replacement is `422 invalid_file` and unchanged; the SAME non-UTF8 bytes already stored are a 200
  no-op; a whitespace replacement reports chunks matching the stored rows; a different basename with
  the same extension is accepted). Only the formatting the function-size limit requires, the typed
  `wrap` collaborator and the `Express` type import were adapted; no assertion weakened and no
  production code changed — no defect exposed. `corepack pnpm exec vitest run
  packages/llmwiki-kg/ts/src/routes/documents/replace-probes.test.ts
  packages/llmwiki-kg/ts/src/routes/documents/replace.test.ts
  packages/llmwiki-kg/ts/src/routes/documents/replace-reconcile.test.ts
  packages/llmwiki-kg/ts/src/routes/documents/replace-method.test.ts` → `4 passed (4)` files,
  `31 passed (31)` tests (9 probes + 15 + 6 + 1). `corepack pnpm run lint` → exit 1, the same 10
  pre-existing violations in the 7 untouched files, 0 in the probe file; `FALLOW_BASE=25641286
  corepack pnpm run fallow:kg` → exit 0, 0 introduced; `corepack pnpm exec vitest run
  test/no-generic-graph-mutation.test.ts` → `15 passed (15)`; `corepack pnpm run typecheck:kg` → 829
  files checked, no regression.

Risk: item 1 (the replacement overwrites the stored source bytes at the same path, deletes surplus
chunk rows and retires edges irreversibly in the append-only `graph_events` log; the byte write is
the last step of the write transaction, so a failed COMMIT after it can leave new bytes beside the
old row — recorded, not hidden).
