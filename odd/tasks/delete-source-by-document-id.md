# FEATURE: `DELETE /stacks/:stackId/sources/:identity` accepts a document id

Additive resolution on the retraction route: the same path segment may name a `storage_path` (today's
meaning, unchanged) or a `stack_documents.id` (new), so the two rows a shared `storage_path` can hide
are deletable one at a time. No schema change, no migration, no new endpoint, no new field.

## Specs

### S1

`DELETE /stacks/:stackId/sources/:identity` resolves `:identity` as **either** a `storage_path` (**unchanged — nothing that works today may break**) **or** a `stack_documents.id`. That id is already published as `documentId` by `GET /stacks/:stackId/sources`. Additive resolution, one branch. No schema change, no migration, no new endpoint, no new field.

### S2

Both forms resolve. A value that resolves to nothing returns the `404` **with the state split you already have** — absent, retracted, ingested — **never a blanket not-found**.

### S3

Two rows still cannot be deleted by an ambiguous locator. The `409 ambiguous_source` **stays for the locator form**. The **id form never produces it** — an id names one row, so there is no ambiguity to report.

### S4

Tests: one per form, **plus one that deletes the SECOND of two rows sharing a `storage_path` by its id** — the case that has never been possible.

### S5

Do NOT touch the prune/mark behaviour. The page stays on screen after a retraction; that is a separate defect and a separate decision.

### S6

Update the **one line** in `docs/ingest-api-contract.md` that describes this route's identity parameter to name both accepted forms. That single line and nothing else.

## Tasks

- T1 (S1, S2, S3, S4, S6): resolution branch, row-scoped id form, state-split 404 body, tests, the one contract line — route: inline — commit: this branch's single work-unit commit
- T2 (S1, S3): keep the existing locator-form `409 ambiguous_source` and the whole retraction suite green — route: inline — commit: this branch's single work-unit commit (evidence: `api-source-retraction.test.ts` 7/7, `vitest related` 39 files / 194 tests)

## Log

### L1 (requirement block, verbatim)

S1. `DELETE /stacks/:stackId/sources/:identity` resolves `:identity` as **either** a `storage_path` (**unchanged — nothing that works today may break**) **or** a `stack_documents.id`. That id is already published as `documentId` by `GET /stacks/:stackId/sources`. Additive resolution, one branch. No schema change, no migration, no new endpoint, no new field.

S2. Both forms resolve. A value that resolves to nothing returns the `404` **with the state split you already have** — absent, retracted, ingested — **never a blanket not-found**.

S3. Two rows still cannot be deleted by an ambiguous locator. The `409 ambiguous_source` **stays for the locator form**. The **id form never produces it** — an id names one row, so there is no ambiguity to report.

S4. Tests: one per form, **plus one that deletes the SECOND of two rows sharing a `storage_path` by its id** — the case that has never been possible.

S5. Do NOT touch the prune/mark behaviour. The page stays on screen after a retraction; that is a separate defect and a separate decision.

S6. Update the **one line** in `docs/ingest-api-contract.md` that describes this route's identity parameter to name both accepted forms. That single line and nothing else.

Resolution rule — DECIDED, implement exactly this
The value alone decides; never an unordered "try one, then the other":
1. If `:identity` matches the canonical UUID text form `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$` (case-insensitive), look it up as `wiki.stack_documents.id` **within that stack** first.
2. If that yields a row, that row is the target. No ambiguity is possible, so no 409.
3. If uuid-shaped but no such row exists, resolve the same string as a `storage_path` (step 2 of today's behaviour), so a verbatim uuid-shaped `source_identity` keeps working — this fallback is REQUIRED, evidence: `source_identity` is written verbatim (`packages/wiki/src/dimensions/wiki/source-documents-store.ts:256-281`) and no actor enforces a path separator, so bare-uuid storage paths exist.
4. Non-uuid values resolve as `storage_path` only, and must never query the id.
Where the id form finds a row, `409 ambiguous_source` is impossible by construction and must be unreachable.
State exactly this precedence and its reason in a code comment at the branch point, including why the locator is tried second (nothing that works today becomes unreachable) and why the id cannot be ambiguous (it is the row's unique key).

### L2 (method, verbatim)

1. Write the failing tests first (S4: locator form, id form, and the second-of-two-rows-by-id case). Each test asserts every observable effect: HTTP status, exact JSON body, rows actually deleted/preserved, and that a refused request leaves rows and job counters unchanged.
2. Run them and **capture the RED output verbatim**. Do not implement before RED is observed.
3. Then implement. Then GREEN, plus the existing `409 ambiguous_source` test at `packages/api/src/host/api-source-retraction.test.ts` (describe "an identity that resolves to two documents") must stay green — report it explicitly.
4. The 404 body must carry the state split from `sourceRetractionState` (`packages/wiki/src/dimensions/wiki/source-documents-store.ts:378-393`, returns `"ingested"|"retracted"|"absent"`), the way `packages/api/src/host/api-retraction.ts:82` already uses it. Cover the not-found case inside each form's test. If a wiki-store lookup by `stack_documents.id` does not exist, add the narrowest one that does the job.
