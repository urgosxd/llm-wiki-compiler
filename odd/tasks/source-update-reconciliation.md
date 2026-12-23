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
  supersede-route word), `extension_mismatch` (409), `source_not_updatable` (409), `hash_conflict` (409),
  `invalid_file` (the 400/422 statuses upload uses for a missing/empty/invalid file) and
  `payload_too_large` (413), and `provider_unavailable` (503 — the provider stage of the class-II PUT is
  unavailable; contract in `odd/tasks/put-provider-error-mapping.md`):
  - `401` — missing/invalid API key, same as the existing KG routes (the KG guard emits 401 only).
  - `404` `stack_not_found` — the stack does not exist (same error shape as the upload route).
  - `404` `document_not_found` — the document does not exist, belongs to another stack, or is forgotten.
  - `409` `already_superseded` — the target document is already superseded (a superseded document is
    frozen; update its replacement instead).
  - `409` `extension_mismatch` — a replacement whose extension is incompatible with the stored document. TWO CLASSES of document are distinguished by `stack_documents.storage_path`: Class I, an upload document whose storage_path is `<UPLOAD_DIR>/<stackId>/<documentId><ext>`; Class II, a source/text document whose storage_path is the source identity (never under UPLOAD_DIR) with `filename` = title.
    - Class I: extensions compared LOWERCASE with `md` == `markdown`; an upload document with NO extension accepts `.md`/`.markdown`; any non-markdown replacement against an extensionless upload document is 409 `extension_mismatch`; a different extension against a document that has one is 409 `extension_mismatch`; the storage path is kept identical.
    - Class II: only `.md`/`.markdown` (lowercase, md == markdown) is accepted; any other extension is 409 `extension_mismatch` with a class-specific detail. The replacement bytes are NEVER written to `storage_path` (it is not a file): they are used in memory for re-chunk, re-extraction and reconciliation in the same transaction, and the content is persisted by updating the live `wiki.source_documents` row matched by `source_identity = storage_path` in the SAME transaction, so `wikiSource` is `"updated"`. If there is NO live wiki corpus row, the route answers `409 source_not_updatable` (detail: `Source document <documentId> has no live wiki corpus row: the replacement bytes have nowhere to be persisted`) and nothing changes.
    - `409 source_not_updatable` joins the refusal token list; the 200 shape stays `{documentId, sourceHash, chunks, retiredEdges, wikiSourceUpdated, wikiSource}`.
  - `409` `hash_conflict` — the new `source_hash` equals the `source_hash` of a DIFFERENT document in the
    same stack; `unique(stack_id, source_hash)` is never violated. The refusal names the conflicting
    `existingDocumentId`.
  - `400`/`422` `invalid_file` — invalid/empty/missing `file` (the same statuses upload uses for it), and
    `413` `payload_too_large` — over the upload size bound, same behaviour as upload.
- Same content: if the new `source_hash` equals the target document's current `source_hash`, the request is a
  `200` no-op — nothing is written, `chunks` is the current stored count, `retiredEdges` is `[]`.
- Accepted replacement (Class I only — a Class II document never writes bytes to `storage_path`): new bytes
  written to the SAME `storage_path`; the document keeps its `documentId` and stored `filename`;
  content-derived fields (`source_hash`, `size_bytes`, `content_type`, `truncated`, `original_length`) are
  updated in place.
- Route registration: the PUT is registered AFTER the existing GET/DELETE
  `/stacks/:stackId/documents/:doc_id` so the item path's undeclared-method Allow stays as at base (GET; GET
  and DELETE are separate routes), and the route must be declared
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
| T1 | S4 | gentle-ai-worker | done | 693ec6b64633e0afcffd6c51a4cbbc2078a45594 |
| T2 | S2, S3, S4, S7 | gentle-ai-worker | done | f71a69de7f3e43ff899379cc05d4f7dffef32b52 (follow-up 5a764d5944e6b192c47834d8957f0e34da157401) (reopened by L7; re-closed by eab03348fe03cd04ff7794509da8dbbf4dd26898 and b21f9c8ecbc256c6e5259bc074adca6d707faea2) |
| T3 | S5, S7 | gentle-ai-worker | done | 9944b9826cd59474fc9aa83837f9c85ef63acfb9 (follow-up b62bd3e3e7fa0d8a4e94a595009394b02f3083c3) |
| T4 | S6, S7 | gentle-ai-worker | done | ad22d8720b0506c066a6e68bdea7bddcea6d6f01 |
| T5 | S1-S8 | gentle-ai-verify | done | verification-only — verdict and verified head b62bd3e3e7fa0d8a4e94a595009394b02f3083c3 (no source commit of its own) |
| T6 | S2, S7 | gentle-ai-worker | done | eab03348fe03cd04ff7794509da8dbbf4dd26898 |
| T7 | S2, S7 | gentle-ai-worker | done | b21f9c8ecbc256c6e5259bc074adca6d707faea2 |
| T8 | S1-S8 | gentle-ai-verify | done | verification-only — verdict: no blockers; S2 (Class I+II, amended), S7, S8 MET, S6 restated PARTIALLY MET per L6; verified head b21f9c8ecbc256c6e5259bc074adca6d707faea2 (no source commit of its own) |
| T9 | S2, S7 | gentle-ai-worker | done | Commit: this commit |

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

**L4 — T3 (S5, S7) closed: `supersede_document` becomes effective.**

Convention: skills loaded before repository work — `engineering-architecture` and `local-docs`
(`paths-injected`); `local-docs` required reading `docs/AGENTS.md` and `docs/README.md` before
touching `docs/`. Durable rules recorded here: (1) one shared core call — both transports go through
`supersedeDocumentTool`, whose transaction now calls `reconcileDocumentAttributions(tx, stackId,
documentId, NOTHING_SUPPORTED, { reason, actor })` (T1's module) after the `DocumentSuperseded`
append and the row mark; nothing is reimplemented in `mcp/supersede-document.ts`, so the pinned
probe forbidding direct ontology SQL and the five generic mutation identifiers there stays satisfied;
(2) payload pins unchanged — the MCP/HTTP success payload is still
`{ outcome, documentId, supersededBy, supersededAt, message }`, the refusal payload still
`{ outcome, documentId, reason, message }`, 19 tools / 19 kinds unchanged, `docs/mcp-payload-pins.md`
still satisfied; (3) served-read filter unchanged — `retired_at is null` stays the only served-read
filter and no join on `superseded_at` was added: a superseded document stops feeding served edges
because of the reconciliation at supersede time (proven by a case that marks a row superseded outside
the tool and still reads its open edge as served); (4) `supersededBy` stays an opaque string stored
verbatim; (5) the intentional probe/docs changes are the ones the S5 amendment names: the V1 probe
in `mcp/supersede-document-probes.test.ts` (sole-attributed relationship now retired, claim rows and
`claimCounts` unchanged) and the `docs/kg-mcp.md` table sentence that claimed supersede "touches no
ontology row".

Files: `mcp/supersede-document.ts`, `mcp/override-tools.ts` (tool description only),
`mcp/supersede-document-reconcile.test.ts` (new), `testing/supersession-effects.ts` (new read-back
helpers), `mcp/supersede-document.test.ts` and `mcp/supersede-document-probes.test.ts` (updated
expectations), `routes/stacks-document-supersession.test.ts` (route-effect case), `docs/kg-mcp.md`,
`docs/kg-event-sourced-graph.md`, `docs/mcp-payload-pins.md`.

Covered S#: S5, S7. (S6 is T4; `docs/ingest-api-contract.md` needed no edit — it holds no supersede
route section, only the PUT refusal row that already matches.)

Evidence, all observed on this branch:
- RED: `vitest run` over the new MCP reconcile suite, `mcp/supersede-document.test.ts`, the updated
  probes and the route suite → `4 failed (4)` files, `8 failed | 44 passed (52)` (the five effect
  cases, the chain case, the updated `supersede-document.test.ts` case and the route-effect case
  failed; the two supersession-contract cases and the served-read-filter case passed as PRESERVE).
- GREEN: same four suites (plus `supersede-document-probes-surface.test.ts` and
  `routes/stacks-document-supersession-probes.test.ts`) → `6 passed (6)` files, `67 passed (67)`.
- T1 reconciliation suites + MCP/route/contract/parity neighbours → `13 passed (13)` files,
  `123 passed (123)`.
- `vitest run test/no-generic-graph-mutation.test.ts` → `15 passed (15)`, exit 0.
- `tsc --noEmit` exit 0; `typecheck:kg` → 831 files checked, 0 diagnostics, no regression, exit 0;
  `typecheck:foundation` exit 0; `build` exit 0; `typecheck:tests` → exit 1 on the same two BASE
  entries (`packages/wiki/src/ingest/web-error-redaction.test.ts`, `test/viewer-graph.test.ts`), no
  entry in a changed file; `lint` → exit 1 with the same 10 pre-existing violations in 7 untouched
  files, 0 in changed files (a first run measured two `max-lines-per-function` violations in the new
  test file, fixed by flattening its `describe` wrappers); `FALLOW_BASE=25641286 fallow:kg` → exit 0,
  `0 dead-code, 0 complexity, 0 duplication introduced` (the first run measured one 6-line clone
  inside the new test file, removed by extracting `retirementsOfKind`).

Risk: item 1 (the reconciliation retires edges and nodes irreversibly in the append-only
`graph_events` log; the guard that keeps a wrong retirement off another document's subject is T1's
`shared` predicate, measured here by the shared-edge, shared-node, sibling-document and second-doc
cases). Recorded finding outside this task's allowed edit surfaces: the neighbour suite
`packages/llmwiki-kg/ts/src/core/health/served-prose-citations.test.ts` fails on this branch's base
(T2) with 3 failed | 28 passed because its expected naming/writer lists do not name the three
`routes/documents/replace-*.ts` sources T2 added; T3's changed files are already in those lists and
contribute no new entry. Also recorded at the time: `mcp/flow-surface-out-of-flow.ts` still
described `supersede_document` as "never a delete and never a cascade" — corrected in the follow-up
below, once that file was added to the allowed edit surfaces.

Follow-up (Lead review before the T3 commit) — T2 regression fixed and stale prose corrected.
(1) `packages/llmwiki-kg/ts/src/core/health/served-prose-citations.test.ts`: the three sources T2's
replacement route added were missing from the accounting — `routes/documents/replace-harness.ts`,
`replace-target.ts`, `replace-write.ts` are naming sources (readers of the document mark). The write
rules were NOT narrowed: `replace-write.ts` matches the `update … set …` window through its `where`
guard (`and superseded_at is null`) and `replace-harness.ts` matches the bare-key rule through a
`superseded_at::text` SELECT cast, so both are pinned in `EXPECTED_DESIGNATION_WRITERS` beside the
two real writers, with the comment stating they never assign the designation; the naming list's
docstring records all three roles. Before: `3 failed | 13 passed (16)` in that file. After: `16
passed (16)`, exit 0. (2) `packages/llmwiki-kg/ts/src/mcp/flow-surface-out-of-flow.ts`: the
`supersede_document` out-of-flow reason no longer says "never a cascade"; it now states that in the
same transaction it reconciles the subjects ONLY that document attributed, retiring them with the
act's reason and actor while a shared subject keeps living on its other attribution. No flow-surface
pin asserted the old phrase (the parity, http-direction and evidence-citation suites stayed green).
Re-run after both fixes: the 13-file supersede/parity/reconciliation suite → `13 passed (13)` files,
`123 passed (123)`; `test/no-generic-graph-mutation.test.ts` → `15 passed (15)`; `lint` → exit 1
with the same 10 pre-existing violations in the same 7 untouched files, 0 in changed files;
`FALLOW_BASE=25641286 fallow:kg` → exit 0, `0 dead-code, 0 complexity, 0 duplication introduced`;
`tsc --noEmit` exit 0; `typecheck:kg` → 831 files, no regression. T3 row stays done, `Commit: pending
close-out`.

Independent verification follow-up — verifier probes added, no defect exposed. The probe regression
file is `packages/llmwiki-kg/ts/src/mcp/supersede-document-t3-probes.test.ts` (6 cases: a failing
`EdgeRetired` append rolls the mark and the `DocumentSuperseded` event back; the success payload
keeps exactly five keys and the refusal exactly four; a shared edge retires once on the SECOND act
with THAT act's reason and actor; sole nodes and edge retire with reason/actor while their rows
stay; a blank reason is refused before any write; an unknown document refusal leaves the bytes and
the log unchanged). Only the fixture helpers moved: `alphaBetaDocument`, `seedDocument` and a
module-private edge now live in `testing/supersession-effects.ts` and both suites import them, and
the probe's digest query was reshaped from a `union all` into one row of per-table subselects so the
KG gate measures no clone against the sibling probe file (the verifier's first version cloned a
54-token SQL run with `mcp/supersede-document-probes.test.ts`); every assertion is kept and no
production file changed. Observed: `vitest run` over the probe file +
`mcp/supersede-document-reconcile.test.ts` + `mcp/supersede-document.test.ts` +
`mcp/supersede-document-probes.test.ts` + `core/health/served-prose-citations.test.ts` →
`5 passed (5)` files, `57 passed (57)` (6 + 8 + 20 + 7 + 16); `test/no-generic-graph-mutation.test.ts`
→ `15 passed (15)`; `lint` → exit 1 with the same 10 pre-existing violations in the same 7 untouched
files, 0 in changed files; `FALLOW_BASE=25641286 fallow:kg` → exit 0, `0 dead-code, 0 complexity, 0
duplication introduced` (first run measured one unused export `ALPHA_BETA_EDGE` and that SQL clone,
both fixed); `tsc --noEmit` exit 0. Corrected trace note: the MCP tools-question suite's real path is
`packages/llmwiki-kg/ts/src/mcp-tools.test.ts` (11 tests), listed correctly in the 13-file T3 run
above; and `packages/llmwiki-kg/ts/src/mcp/flow-surface-out-of-flow.ts` WAS inside the follow-up's
allowed edit surfaces, which is where its stale phrase was corrected.

**L5 — T4 (S6, S7) closed: the wiki compile generation prompt carries no retired graph material.**

Convention: skills loaded before repository work — `engineering-architecture` and `local-docs`
(`paths-injected`); `local-docs` required reading `docs/AGENTS.md` and `docs/README.md` before
touching `docs/` (none needed here: no production behaviour changed). Measured outcome, which the
convention gate's house rule (`retirementClause()` on every KG graph read,
`packages/llmwiki-kg/ts/src/core/retirement-filter.ts:121`) makes reachable: NO production change,
because the wiki compile prompt path reads no graph row at all. The generation prompt is
`buildPagePrompt(concept, sourceContent, existingPage, relatedPages)`
(`packages/wiki/src/compiler/prompts.ts:303`), called once at
`packages/wiki/src/compiler/page-renderer.ts:117` from the concept title, the merged source material
(`extraction-merge.ts:149`), the existing page (`page-renderer.ts:112`) and sibling WIKI pages
(`page-renderer.ts:115`); no module under `packages/wiki/src/compiler/` names an `ontology_*` table,
`retired_at`, or `@repo/kg`, and `POST /api/compile` composes the `wiki` dimension alone
(`packages/api/src/host/compile-report.ts:43`, reported as `kg: skipped/not-in-route` and already
pinned by `packages/api/src/host/compile-report.test.ts`). Durable finding recorded here for the
parent: the compile's corpus is `wiki.source_documents` (`extraction-phase.ts:168-177` ->
`dimensions/wiki/source-documents-store.ts:669`, whose only writer is `saveSourceDocument` called by
`dimensions/wiki/store-dimension.ts:335`), NOT the graph's `stack_documents.storage_path`; T2's PUT
writes `stack_documents`/`document_chunks`/the graph only, so a KG-level replacement does not by
itself feed the wiki compile — that cross-corpus bridge is a product decision outside S6 and was not
invented.

Covered S#: S6, S7. Files: `test/compiler/wiki-compile-retired-material.test.ts` (new, 5 cases, no
production file touched).

Evidence, all observed on this branch (path `$HOME/.nvm/versions/node/v24.21.0/bin` first):
- TDD note: this is a CHARACTERIZATION guard, not RED->GREEN. RED is inapplicable because there is no
  broken code path to fail: the prompt assemblers take strings only and the compile pipeline reads no
  ontology row, so the invariant already holds on the unmodified tree.
- Asserted through the public interface: the captured page-generation prompt of a real file-mode
  compile is BYTE-EQUAL to `buildPagePrompt(concept, combinedSourceMaterial, "", "")`, so no material
  outside the documented inputs (a retired edge, an entity) can ride in; the same seam after a
  replaced source carries the new fact and NOT the old precondition in its SOURCE MATERIAL section
  and the written page body is the model's new answer. Structural half: `packages/wiki/src/compiler/`
  holds no `ontology_*`/`retired_at`/`@repo/kg` reference and the source store never reads
  `stack_documents`. Only the LLM boundary is stubbed (shared provider spies); no vendor call.
- `corepack pnpm exec vitest run test/compiler/wiki-compile-retired-material.test.ts` ->
  `1 passed (1)` file, `5 passed (5)` tests, exit 0.
- Neighbour suites `corepack pnpm exec vitest run test/compiler` ->
  `26 passed | 3 failed | 1 skipped (30)` files, `144 passed | 5 failed | 3 skipped (152)`; the 3
  failed files are the Postgres-backed `graph-retirement-*` suites and fail with
  `ECONNREFUSED 127.0.0.1:1` because no database is reachable in this worktree (base state, not a
  regression: my change adds one test file and no production file).
- `corepack pnpm exec tsc --noEmit` -> exit 0.
- `corepack pnpm run typecheck:foundation` -> exit 0. `corepack pnpm run build` -> exit 0.
- `corepack pnpm run typecheck:kg` -> exit 1 on ONE entry that involves no changed file:
  `packages/llmwiki-kg/ts/src/mcp/supersede-document-t3-probes.test.ts:17 TS6192` (T3's probe file,
  base state on this branch).
- `corepack pnpm run typecheck:tests` -> exit 1 on the same two BASE entries
  (`packages/wiki/src/ingest/web-error-redaction.test.ts`, `test/viewer-graph.test.ts`); no entry in
  the new file.
- `corepack pnpm run lint` -> exit 1 with the same 10 pre-existing violations in the same 7 untouched
  files, 0 in the new file.
- `FALLOW_BASE=25641286 corepack pnpm run fallow:kg` -> exit 0, `0 dead-code, 0 complexity, 0
  duplication introduced` (kg scope only; the new test lives in `test/compiler/`).
- `corepack pnpm exec vitest run test/no-generic-graph-mutation.test.ts` -> `15 passed (15)`, exit 0.
- `git status --short` -> only `?? test/compiler/wiki-compile-retired-material.test.ts` (no scratch or
  tool cache in the worktree).

Addendum — export-only production change. Commit ad22d872 exported the existing `numberLines` helper in
`packages/wiki/src/compiler/prompt-budget.ts` (behaviour unchanged) so the new test reuses it instead of
duplicating it; the L5 line "no production file touched" therefore means no behaviour change.

Risk: none (no production code changed; tests only).

**L6 — feature close-out.**

Independent final verifier (`gentle-ai-verify`, fresh agent) verdict per S#: S1 met; S2 met; S3 met; S4 met;
S5 met; S6 PARTIALLY MET — the prompt/body input exclusion is met and pinned, while the end-to-end clause
"POST /api/compile rewrites the body from the replaced source" for the PUT consumer flow is UNPROVEN / not
met, because the wiki compile reads `wiki.source_documents` while the PUT writes
`stack_documents`/`storage_path`/the graph; decision needed: accept that scoping or schedule a cross-corpus
bridge. S7 met; S8 met.

Gates observed at final verification: focused suites 14 files / 126 tests, parity/openapi 12 files / 68
tests, neighbour suites 11 files / 76 tests, independent probes 2 files / 9 tests — all exit 0;
`tsc --noEmit` exit 0; `typecheck:kg` 832 files checked, 0 diagnostics, exit 0; `typecheck:foundation` exit 0;
`build` exit 0; `typecheck:tests` exit 1 with the same two PRE-EXISTING base entries
(`packages/wiki/src/ingest/web-error-redaction.test.ts` exceeds baseline 0;
`test/viewer-graph.test.ts` decreased 11->0) and no changed-file entry; `lint` exit 1 with the same 10
pre-existing violations in 7 untouched files and 0 in changed files; `FALLOW_BASE=25641286` `fallow:kg` and
`fallow:ci` 0 introduced.

Failed / skipped / unproven: the S6 end-to-end clause (decision needed, above); the `typecheck:tests`
base-red entries (pre-existing at 25641286); push not performed and not verifiable from the repository.

Final feature head before this close-out commit: b62bd3e3e7fa0d8a4e94a595009394b02f3083c3; this close-out is
a docs-only commit (Commit: this commit). Full commit list: 774bcf6cce4437a93123945b5ea630b95f05d44b (feature
document), 693ec6b6 (T1), f71a69de (T2), 5a764d59 (T2 guard fix), 9944b982 (T3), ad22d872 (T4), b62bd3e3
(T3 probe import fix).

**L7 — T6 (S2 amended, S7, S8) closed: the two-class extension rule, Class I normalisation.**

Requirement, verbatim:

```
REGLA FINAL — DOS CLASES DE DOCUMENTO
Clase I — DOC DE UPLOAD: storage_path con forma ${UPLOAD_DIR}/${stackId}/${documentId}${ext}. Se mantiene la comparacion de path completo recomputado como hoy, MAS normalizacion: extension en lowercase; md == markdown; doc de upload SIN extension acepta .md/.markdown; archivo no-markdown contra doc sin extension -> 409 extension_mismatch; .txt contra .md -> 409. El storage_path queda identico tras un reemplazo aceptado.
Clase II — DOC DE SOURCE/TEXTO: storage_path es identidad de source (NO es archivo bajo UPLOAD_DIR):
1. Aceptar .md/.markdown (lowercase; md==markdown); cualquier otra extension -> 409 extension_mismatch (mismo codigo, detail acorde a este caso).
2. NO escribir bytes en storage_path (no es archivo; evitar fs.write basura/relativo). storage_path queda EXACTAMENTE igual (preserva el join wiki.source_documents.source_identity = storage_path y api-source-identity-read).
3. Los bytes del multipart se usan EN MEMORIA para re-chunk + re-extraccion + reconciliacion del grafo (EdgeRetired/NodeRetired/DocumentDetached), en la misma tx, igual que el camino actual.
4. Persistencia del contenido: actualizar la fila wiki.source_documents viva emparejada (source_identity = storage_path) por el puente existente (content + content_hash + size_bytes + changed_at + fenced_blocks) en la MISMA tx -> wikiSource: "updated". Si NO hay fila wiki viva -> 409 source_not_updatable (codigo nuevo; detail: doc de source sin fila wiki viva, los bytes no se pueden persistir) y NADA cambia.
5. El 200 conserva el shape: {documentId, sourceHash, chunks, retiredEdges, wikiSourceUpdated, wikiSource}; para clase II con exito wikiSource: "updated" (wikiSourceUpdated: true).
6. Confirmar/cerrar el riesgo: probar con file:line que writeReplacement NO hace fs.write sobre storage_path en clase II (el write de bytes ocurre solo en clase I). Si hoy lo haria, cambiarlo para que clase II nunca escriba ahi.
```

Convention: skills loaded before repository work — `engineering-architecture` and `local-docs`
(`paths-injected`); `local-docs` required reading `docs/AGENTS.md` and `docs/README.md` before
touching `docs/`. Durable rules recorded here: (1) extension normalisation lives in
`core/files/storage.ts` (`normalizeExtension`, `fileExtension`, `classifyStoragePath`) and is
re-exported through `core/files.ts`, the single import site; (2) the class discriminator is the
`storage_path` shape and is carried on `ReplacementTarget` (`documentClass`, `storedExtension`),
with every shape that is not a Class I upload path falling into Class II; (3) the wiki corpus
update runs on the KG route's own transaction through the injected `WikiSourceUpdate` port.

Covered S#: S2 (amended, Class I only), S7, S8. Deliberately not covered here: Class II acceptance,
`source_not_updatable`, the wiki corpus probe and the Class II detail text (T7) — Class II rows
still answer the unchanged `409 extension_mismatch` in this task.

Files: `packages/llmwiki-kg/ts/src/core/files/storage.ts`, `packages/llmwiki-kg/ts/src/core/files.ts`,
`packages/llmwiki-kg/ts/src/routes/documents/replace-target.ts`,
`packages/llmwiki-kg/ts/src/routes/documents/replace-extension.test.ts` (new),
`packages/llmwiki-kg/ts/src/routes/documents/replace-probes.test.ts` (two flipped extension pins),
`docs/ingest-api-contract.md` (§6.3 `extension_mismatch` row, accepted-replacement item 1),
`docs/openapi/ingest.openapi.json` (the route's EXTENSION and 409 prose; no `x-source` anchor moved).

Evidence, all observed on this branch (path `$HOME/.nvm/versions/node/v24.21.0/bin` first):
- RED: `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/routes/documents/replace-extension.test.ts`
  → `1 failed (1)` file, `5 failed | 3 passed (8)` tests (case-insensitive `.MD`, `.markdown`↔`.md`
  both directions, extensionless + `.md`, extensionless + `.markdown` failed; `.md`+`.md` and the two
  refusal pins passed as PRESERVE). Updated probes
  `replace-probes.test.ts` → `2 failed | 7 passed (9)` (the two flipped extension pins).
- GREEN: focused six suites (`replace-extension.test.ts replace.test.ts replace-probes.test.ts
  replace-wiki-source.test.ts replace-reconcile.test.ts replace-method.test.ts`) → `6 passed (6)`
  files, `53 passed (53)` tests (8 + 9 + 15 + 14 + 6 + 1), exit 0. The existing `.md` + `.txt`
  409 pin in `replace.test.ts` and the extension_mismatch corpus-unchanged pin in
  `replace-wiki-source.test.ts` stayed green unchanged.
- Parity + mutation: `packages/api/src/parity/openapi-ingest` + `test/no-generic-graph-mutation.test.ts`
  → `10 passed (10)` files, `63 passed (63)` tests, exit 0.
- `corepack pnpm exec tsc --noEmit` → exit 0; `corepack pnpm run typecheck:kg` → 840 files checked,
  0 diagnostics, no regression, exit 0; `corepack pnpm run typecheck:foundation` → exit 0;
  `corepack pnpm run build` → exit 0.
- `corepack pnpm run typecheck:tests` → exit 1 on the same two BASE entries only
  (`packages/wiki/src/ingest/web-error-redaction.test.ts`, `test/viewer-graph.test.ts`), no entry
  in a changed file.
- `corepack pnpm run lint` → exit 1 with the same 10 pre-existing violations in 7 untouched files
  and 0 in changed files (two first-run violations in `replace-target.ts` and
  `replace-wiki-source.test.ts` were fixed: `hashOutcome` split through `replacementTarget`, and the
  extra wiki-source case dropped because it pushed that file past the 399-line limit).
- `FALLOW_BASE=3dca1bd3 corepack pnpm run fallow:kg` → exit 0, `0 dead-code, 0 complexity, 0
  duplication introduced` (first run measured `normalizeExtension` as an unused export in
  `storage.ts` and its re-export; `replace-target.ts` now normalises the upload extension through
  it). `FALLOW_BASE=3dca1bd3 corepack pnpm run fallow:ci` → exit 0, `0 dead-code, 0 complexity, 0
  duplication introduced` (it printed its vacuous-base warning while HEAD equals the base before
  commit; the report gate still refused a zero-file comparison).

Risk: item 1 (an accepted replacement overwrites the stored bytes at the kept `storage_path`,
forgets the chunk ledger and retires stale subjects irreversibly in `graph_events`; this task
widens which Class I pairs reach that write, pinned by the new matrix and the two flipped probes).

Next step: `T7 | S2, S7 | gentle-ai-worker | pending` — Class II acceptance (`.md`/`.markdown`
only, custom detail), `409 source_not_updatable` when no live wiki corpus row exists, no
`fs.write` on `storage_path` for Class II, and the Class II branch carried by
`ReplacementTarget.documentClass`.

**L8 — T7 (S2 as amended by L7, Class II half; S7, S8) closed: the Class II source-document branch.**

Convention: skills loaded before repository work — `engineering-architecture` and `local-docs`
(`paths-injected`); `local-docs` required reading `docs/AGENTS.md` and `docs/README.md` before
touching `docs/`. Durable rules recorded here: (1) Class II accepts ONLY markdown —
`normalizeExtension(fileExtension(filename)) === "md"` (covers `.md`/`.MD`/`.markdown`/`.MARKDOWN`)
— and every other extension answers `409 extension_mismatch` with the verbatim Class II detail
`A source document holds no upload path: only a .md or .markdown replacement can be applied`; the
Class I detail stays unchanged; (2) the Class II refusal order is stack/document existence →
`already_superseded` → extension → `hash_conflict` → same-hash 200 no-op → live-wiki-row probe
(`409 source_not_updatable`), all inside the writes-nothing read transaction; (3) the port gains an
ADDITIVE read-only `WikiSourceProbe` dependency defaulting to always-false (`noWikiCorpusRow` in
`replace-wiki-source.ts`), implemented by `hasLiveSourceDocument` beside
`updateSourceDocumentContent` (`packages/wiki/src/dimensions/wiki/source-document-content.ts:55`,
same subpath export, same `bindStack` GUC binding, plain SELECT on `wiki.source_documents` by
`stack_id` + `source_identity` + `retracted_at is null`) and injected in
`packages/api/src/host/server.ts:587`; (4) `writeReplacement` writes bytes to disk ONLY when
`target.documentClass === "upload"`, so Class II never performs `fs.write` on `storage_path`
(confirmed: the sole `writeBytesToStorage` call in `replace-write.ts` is now line 160 inside
`finishReplacement` behind `if (write.target.documentClass === "upload")`; the old call was
`replace-write.ts:173` at the end of `writeReplacement`; every earlier step — `persistChunks`,
`deleteSurplusChunks`, `forgetExtractedChunkLedger` (uses `storage_path` only as the ledger source
key, no disk read), `declareReplacement`, `reconcileDocumentAttributions`, `updateDocumentContent`
— works from in-memory bytes and the transaction); (5) Class II persistence is the live
`wiki.source_documents` update (`content`, `content_hash`, `size_bytes`, `changed_at`,
`fenced_blocks` via the updater), on success `wikiSource: "updated"` / `wikiSourceUpdated: true`,
and `not_linked` stays a Class I outcome only; (6) belt-and-braces: if the write transaction's
Class II update returns `false`, `writeReplacement` throws the typed `SourceNotUpdatableError`
inside the transaction so the transaction ROLLS BACK, and `replace.ts` maps it to the same
`409 source_not_updatable`; (7) a same-hash Class II replacement is the existing `200 no-op` with
`wikiSource: "unchanged"` and does not consult the probe (nothing to persist); a deployment with no
wiki corpus refuses Class II honestly with `source_not_updatable`.

Files: `packages/llmwiki-kg/ts/src/routes/documents/replace-target.ts`, `replace-write.ts`,
`replace-wiki-source.ts`, `replace-error.ts`, `replace.ts`, `router.ts`, `replace-harness.ts`
(`tenantRows` exported for reuse, no fixture added there),
`replace-source-document.test.ts` (new, 13 cases),
`packages/wiki/src/dimensions/wiki/source-document-content.ts`,
`packages/api/src/host/server.ts`, `docs/ingest-api-contract.md` (§6.3),
`docs/openapi/ingest.openapi.json` (enum + CLASS II prose + refreshed anchors
`router.ts:105` and `replace-error.ts:91`).

Covered S#: S2 (as amended by L7, Class II half), S7, S8. PRESERVE: Class I suites unchanged.

Evidence, all observed on this branch (path `$HOME/.nvm/versions/node/v24.21.0/bin` first):
- RED: `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/routes/documents/replace-source-document.test.ts`
  → `1 failed (1)` file, `13 failed (13)` tests before implementation (Class II `.md`/`.MD`/
  `.markdown` answered the old generic 409, refusals lacked the Class II detail and
  `source_not_updatable`, and no probe was consulted).
- GREEN: focused seven suites (`replace-source-document.test.ts replace-extension.test.ts
  replace.test.ts replace-probes.test.ts replace-wiki-source.test.ts replace-reconcile.test.ts
  replace-method.test.ts`) → `7 passed (7)` files, `66 passed (66)` tests (13 + 8 + 15 + 9 + 14 + 6
  + 1), exit 0.
- Parity + mutation + census: `packages/api/src/parity/openapi-ingest`,
  `test/no-generic-graph-mutation.test.ts`,
  `packages/llmwiki-kg/ts/src/core/health/served-prose-citations.test.ts` → `11 passed (11)` files,
  `79 passed (79)` tests, exit 0.
- `corepack pnpm exec tsc --noEmit` → exit 0; `corepack pnpm run typecheck:kg` → 841 files checked,
  0 diagnostics, no regression, exit 0; `corepack pnpm run typecheck:foundation` → exit 0;
  `corepack pnpm run build` → exit 0.
- `corepack pnpm run typecheck:tests` → exit 1 on the same two BASE entries only
  (`packages/wiki/src/ingest/web-error-redaction.test.ts`, `test/viewer-graph.test.ts`), no entry
  in a changed file.
- `corepack pnpm run lint` → exit 1 with the same 10 pre-existing violations in the same 7
  untouched files and 0 in changed files (a first run measured the new suite at 521 lines; it was
  compacted to 354 code lines and the untouched-violation list is unchanged).
- `FALLOW_BASE=3dca1bd3 corepack pnpm run fallow:kg` → exit 0, `0 dead-code, 0 complexity, 0
  duplication introduced` (first run measured one unused export and four clone groups —
  `tenantRows` reused from `replace-harness.ts`, the block insert unified in `placeBlock`, and a
  repeated refusal block extracted as `expectRefusedBeforeProvider`). `FALLOW_BASE=3dca1bd3
  corepack pnpm run fallow:ci` → exit 0, `0 dead-code, 0 complexity, 0 duplication introduced`.

Risk: item 1 (an accepted Class II replacement retires stale subjects irreversibly in the
append-only `graph_events` log and overwrites the live wiki corpus row's content and derived
`wiki.fenced_blocks` in the same transaction; a missing live row is refused before any provider
call, and a row vanishing between probe and write rolls the whole transaction back).

Follow-up (independent verifier probes) — added
`packages/wiki/src/dimensions/wiki/source-document-probes.test.ts` (6 cases over the production
`hasLiveSourceDocument`: live, absent, other identity, other stack, retracted + updater agreement,
writes nothing) and `packages/api/src/host/documents-replace-class2-probes.test.ts` (7 cases
through the real `createGraphApp()` with the real probe and updater: `.md`, `.MD`, `.pdf`,
no live row, retracted row, same-hash no-op, `hash_conflict` before the probe); combined run
`2 passed (2)` files, `13 passed (13)` tests. Also corrected the `createDocumentsRouter` citation in
`docs/ingest-api-contract.md` from `routes/documents/router.ts:87-110` to the verified range
`84-114` (no other prose changed; `router.ts` was not edited, so no OpenAPI anchor moved). T7 stays
done, `Commit: pending close-out`.

**L9 — feature close-out (this work unit).**

Work-unit SHAs on `fix/extension-mismatch-rule`: `eab03348fe03cd04ff7794509da8dbbf4dd26898` —
`fix(documents): normalise replace-route extension matching for upload documents` (T6); and
`b21f9c8ecbc256c6e5259bc074adca6d707faea2` — `fix(documents): accept markdown replacement for source
documents` (T7). Base: `3dca1bd3c0ee4c705863d80185c397136e186bc9`.

Independent final verifier verdict per S#: S2 MET (Class I + Class II, amended), S7 MET, S8 MET;
S1/S3/S4/S5 restated met; S6 restated PARTIALLY MET per L6 — decision pending, not reopened.

Prose corrections in this close-out: L8/T7 S2 now states the exact `409 source_not_updatable` detail
string the code emits; `docs/ingest-api-contract.md` and the matching OpenAPI wiki-corpus prose now
qualify that a retracted matching row answers `not_linked` for a Class I upload document and
`409 source_not_updatable` for a Class II source document; the OpenAPI route description opener now
qualifies that writing replacement bytes to `storage_path` is Class I (upload) only. Added the
verifier's durable final probe suite
`packages/llmwiki-kg/ts/src/routes/documents/verify-final-probes.test.ts` (6 cases over the amended
S2, both classes).

Observed gates:
- `git diff --stat 3dca1bd3..HEAD` → `19 files changed, 1596 insertions(+), 136 deletions(-)` before
  this close-out commit.
- Focused 9 suites (`replace-source-document`, `replace-extension`, `replace`, `replace-probes`,
  `replace-wiki-source`, `replace-reconcile`, `replace-method`, `source-document-probes`,
  `documents-replace-class2-probes`) → `9 passed (9)` files, `79 passed (79)` tests, exit 0;
  `verify-final-probes.test.ts` → `1 passed (1)` file, `6 passed (6)` tests, exit 0.
- Parity + mutation + census (`packages/api/src/parity/openapi-ingest`,
  `test/no-generic-graph-mutation.test.ts`, `core/health/served-prose-citations.test.ts`) →
  `11 passed (11)` files, `79 passed (79)` tests, exit 0.
- `corepack pnpm exec tsc --noEmit` → exit 0.
- `corepack pnpm run typecheck:kg` → 842 files checked with this close-out's new probe file
  (841 at the verifier run), 0 diagnostics, no regression, exit 0.
- `corepack pnpm run typecheck:foundation` → exit 0.
- `corepack pnpm run build` → exit 0.
- `corepack pnpm run typecheck:tests` → exit 1 on the same two BASE entries
  (`packages/wiki/src/ingest/web-error-redaction.test.ts`, `test/viewer-graph.test.ts`), no entry
  in a changed/new file.
- `corepack pnpm run lint` → exit 1 with the base 10 violations in the same 7 untouched files,
  0 in changed/new files.
- `FALLOW_BASE=3dca1bd3 corepack pnpm run fallow:kg` → exit 0, `0 dead-code, 0 complexity, 0
  duplication introduced`; `FALLOW_BASE=3dca1bd3 corepack pnpm run fallow:ci` → exit 0, `0
  dead-code, 0 complexity, 0 duplication introduced`.

FAILED: none. SKIPPED: none. UNPROVEN: full suite not run (focused suites only); `fallow:ci`'s
compared-file count is not printed by the runner; the S6 end-to-end clause (`POST /api/compile`
rewrites the body from the replaced source for the PUT consumer flow) is pending decision per L6;
push was not performed. Final feature head = this close-out commit.

**L10 — the PUT refusal vocabulary extended by `provider_unavailable` (503).**

`odd/tasks/put-provider-error-mapping.md` T1 (S1-S6 of that document, docs-only) adds `provider_unavailable`
(503) to the PUT refusal vocabulary and is the owning feature document of that behaviour; this document's
S2 no longer enumerates a closed token list without it. S2's token enumeration was amended in the same edit
to name the new token and point at the new document, which is the contract's home; no task row was added
here, and this document's other specs, its tasks and its earlier log entries are unchanged.
