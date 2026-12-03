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

- T1 (S1, S2, S3, S5): resolution branch, row-scoped id form, state-split 404 body, tests — route: inline — commit: `a42f42df` (evidence: `api-source-retraction-document-id.test.ts` 9/9; `vitest related` 39 files / 194 tests)
- T2 (S1, S3): keep the existing locator-form `409 ambiguous_source` and the whole retraction suite green — route: inline — commit: `a42f42df` (evidence: `api-source-retraction.test.ts` 7/7 including "an identity that resolves to two documents")
- T3 (S6): the one contract line naming both accepted forms — route: inline — commit: `a42f42df` (`docs/ingest-api-contract.md`, one line: 1 added / 1 removed)
- T4 (S1, S2): pin the id-beats-lookalike-path precedence and the id form's second-delete 404 text — route: inline — commit: `3bf0c4d`
- T5 (S5): chunk-cache invalidation on a partial id-form delete, restored to unconditional and pinned — route: inline — commit: `3bf0c4d` (see L2; the finding in `3bf0c4d` was reversed by the follow-up commit recorded below) — **superseded by T6**, which reverses the unconditional wipe for a shared-path row-scoped delete (see L4)
- T6 (S5, rule L4): the loud no-op for a row-scoped delete on a shared `storage_path`, the additive `notCleaned` disclosure, and the schema-gap comment with its `path:line` evidence — route: inline — commit: the final work-unit commit on this branch (a commit cannot name its own sha; `DELETE-BY-ID-REPORT.md`, untracked, records it) — evidence: `api-source-retraction-document-id.test.ts` 13/13; `vitest related` 39 files / 198 tests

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

### L2 (follow-up: the A1 finding, and its reversal)

Verification of `a42f42df` found a comment contradicting the code: at
`api-source-retraction.ts:349-354` the comment said the surviving sibling "keeps its ledger mark too",
while `forgetExtractedChunkLedger(tx, stackId, source.storagePath)` ran unconditionally BEFORE the
branch — so a partial id-form delete wiped `wiki.kg_extracted_chunks` for the whole path. `3bf0c4d` moved
that call into the path-wide branch and pinned the surviving cache with a test (RED observed: "expected
+0 to be 2").

THAT CHOICE IS REVERSED, by the owner, and the call is unconditional again — ledger, then rows, then
mark, for BOTH forms, including a partial id-form delete of one of several same-path rows. The reason,
recorded here so it is not re-litigated in code: `wiki.kg_extracted_chunks` is keyed by `storage_path`,
so a recorded hash cannot be attributed to the row it came from, and keeping the path's cache after
deleting one generation leaves the DELETED row's derived chunks in the table forever. Re-extraction on
the survivor's next ingest is a cost; retaining derived data of a deleted row is an incomplete delete.
The two generations are different content (`hash-first-generation` / `hash-second-generation`), so they
are not interchangeable. S5 forbids touching prune/mark semantics, and narrowing the wipe is a retention
policy neither this task nor the brief was authorized to invent.

What is NOT touched by a partial delete, and is the distinction the old comment got wrong: the wiki
ledger's retraction mark. The surviving row still holds the path, so the source is still listed and must
not read as retracted. The chunk-reuse cache IS invalidated, because the table is path-keyed and cannot
be surgically narrowed; the survivor re-extracts on its next ingest.

### L3 (pinned behaviours from the follow-up)

- Precedence, pinned: an `:identity` that matches a row's `stack_documents.id` wins even when ANOTHER
  row's `storage_path` spells that same uuid text. `DELETE <uuid>` deletes the row whose id it is; the
  row that merely spells it as a path is untouched. This is the value-decides rule of L1 made
  observable.
- The id form's second-delete answer, pinned: after a successful delete by id, deleting the same id
  again answers `404 source_not_found` with the absent clause against the segment itself
  (`... so there is nothing to delete: it was never ingested.`) and leaves the Stack's document and job
  counters unchanged. The state model has no history keyed by id, so this text is pinned as it is, not
  redesigned.

### L4 (binding rule from the supervisor: a loud no-op, and the schema gap named)

**The rule.** When **two or more rows share a `storage_path`** and the delete removes **one row by its
`document_id`**, the ledger **cannot name one row**, so **nothing in the ledger is touched**. A stale mark
costs a visible, recoverable re-extraction; wiping a live sibling's marks is silent and produces wrong
state with nothing to inspect afterwards. The loud outcome is the rule. It fires **only** for a row-scoped
(id-form) delete whose path holds more than one row; **one row on that path is the ordinary case and
cleans path-wide exactly as it did**, unchanged.

**The schema gap, with its evidence.**
`wiki.kg_extracted_chunks` is `primary key (stack_id, source, content_hash)` with no document row id
(`packages/wiki/src/dimensions/wiki/migration_wiki_kg_extracted_chunks.sql:43-55`, key at `:54`), and its
one delete routine matches `where stack_id = … and source = …` and nothing narrower
(`packages/llmwiki-kg/ts/src/core/chunk-ledger-invalidation.ts:80-89`). A per-row ledger delete is
therefore **not expressible without widening the schema**, which this change does not do.

The supervisor's `content_hash` question, answered from the files (and recorded as compact prose in the
guard comment at `packages/api/src/host/api-source-retraction.ts:398-433`):
1. `content_hash` is computed over **one chunk's text**:
   `createHash("sha256").update(content, "utf8").digest("hex")` over each `splitText` chunk
   (`packages/llmwiki-kg/ts/src/core/embedding.ts:62`), recorded for the chunks a run actually extracted
   (`packages/wiki/src/dimensions/kg/index.ts:1018` → `:593-598` →
   `packages/wiki/src/dimensions/kg/chunk-reuse.ts:148-152`). A single `source` therefore owns MANY rows:
   the third key column multiplies rows, it does not identify one.
2. `stack_documents` is `id, stack_id, filename, storage_path, size_bytes, content_type, source_hash,
   truncated, original_length, audit, ingested_at` (`packages/llmwiki-kg/db/schema.sql:41-76`);
   `source_hash` is the **SHA-256 of the whole file's content** (`:59-62`), a different preimage from a
   chunk hash, so it cannot address chunk-level keys. No column holds the body or the chunk list, the
   ledger has no reverse column, and re-chunking the file would not help because both rows share one path
   and the bytes at it are the survivor's.
3. **Conclusion: the row cannot determine its own ledger keys ⇒ the gap is real**, and wider than a
   two-column reading suggests, not narrower.

**The chosen behaviour.** The guard is
`source.documentId !== undefined && source.rowsForPath > 1` at
`packages/api/src/host/api-source-retraction.ts:434-446`; `rowsForPath` is measured by `resolveSource`
**before** any row is deleted. In every other case `forgetExtractedChunkLedger` runs in the same position
with the same arguments as before, so the locator form and the sole-row id form are byte-identical in
behaviour.

**What stays uncleanable, exactly.** the `wiki.kg_extracted_chunks` rows for that `storage_path` — both the
deleted row's marks and the surviving row's — stay until the path itself is removed, because the table
cannot attribute a mark to a row.

**The disclosure.** The `202` body carries an additive `notCleaned` array, present **only** in that case
(`{table, source, rows, reason}`, with `rows` read through the same `(stack_id, source)` key the delete
would have used). A cleaned removal answers exactly `{deleted, jobId}`, byte for byte as before. The field
was **requested by the supervisor** and is deliberately **not** documented in
`docs/ingest-api-contract.md`: the standing documentation cap for this change is one line, already spent
at `docs/ingest-api-contract.md:509`.

**Tests.** `packages/api/src/host/api-source-retraction-document-id.test.ts` — the previously inverted
cache case was rewritten (not left asserting the opposite): a two-row path keeps **every** ledger row it
had (non-vacuity read before the removal) and discloses `notCleaned` with the real `rows` count; a sole-row
id-form removal still cleans path-wide and its body has no `notCleaned` key at all
(`expect(Object.keys(body))`). RED observed before implementation: `expected +0 to be 2` and the
`notCleaned` body diff.
