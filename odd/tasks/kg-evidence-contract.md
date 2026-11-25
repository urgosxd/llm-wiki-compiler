# kg-evidence-contract — declare `kg_evidence` as internal validation state, field by field

Feature of branch `chore/kg-evidence-contract`, base `main` = `9881e55683028fc81219c7e53d64a682708357f1`. A declaration document plus one pinning test: no schema change, no migration, no new client-facing field, and no column removed. `kg_evidence` is recorded as INTERNAL VALIDATION STATE; the client contract for a link candidate stays `anchorText` plus `chunkRef`.

**Chosen home: this new file.** `grep -ln "kg_evidence" odd/tasks/*.md` returns 16 documents, but none of them owns the `kg_evidence` COLUMN contract: `odd/tasks/kg-link-candidates.md` (the file that created `LinkCandidate`) carries the client field list and two column citations (`document_id`, `chunk_index`) inside its S3 field mapping, never a per-column CLIENT/INTERNAL table; the other 15 cite `kg_evidence` for a neighbouring rule. Extending `kg-link-candidates.md` would put a 16-row column contract inside a feature about candidate generation, so the contract gets its own home and the client-field mapping is derived here from the code, not copied from that document.

## Specs

**S1 — `kg_evidence` is internal validation state, not a client-facing contract.**

> kg_evidence is INTERNAL VALIDATION STATE, not a client-facing contract. The client contract for a link candidate is anchorText plus chunkRef, and per-fact offsets (char_start/char_end, structured document_id/chunk_index, evidence_kind, normalized_match, model, pipeline_version, catalog_version) are NOT surfaced until a consumer asks to verify a citation.

**S2 — One table, every column, with a status and a reason.**

> a table of every kg_evidence column with its status CLIENT or INTERNAL, and for each INTERNAL one, the one-line reason it is internal.

**S3 — The flip condition.**

> if a client needs to verify a citation, offsets become client-facing and this table changes.

**S4 — The attribution axis says it measures nothing, and one test pins the constant.**

> Make its own documentation say plainly that it measures nothing and why, and add ONE test asserting the constant, named so nobody reads it as a measurement - for example 'reports no-verificado unconditionally because it measures nothing'. Do not change its return value and do not wire it to real data: that is option-B work and it is deferred.

### The contract, field by field (S2)

Column list derived from the real DDL, `create table if not exists kg_evidence (` at `packages/llmwiki-kg/db/schema.sql:588`, columns `:589-604`, and cross-checked column by column against the drizzle definition `kgEvidence` at `packages/llmwiki-kg/ts/src/schema-open-classification.ts:94` (`:97-121` for the fields). Both agree on **16 columns** in the same order; the table below is not copied from any report.

| # | Column (DDL / drizzle) | DDL | Status | Why it is internal, in one line |
| --- | --- | --- | --- | --- |
| 1 | `id` / `id` | `:589` | INTERNAL | Row identity for this evidence record; no client payload ever names an evidence id, and the candidate record is keyed by `pageSlug:entityId:chunkRef` (`core/link-candidates/detect.ts:113`). |
| 2 | `stack_id` / `stackId` | `:590` | INTERNAL | Tenant scope, already carried by the request path (`/:stackId`, `routes/link-candidates/router.ts:86`), so repeating it per fact would say nothing new. |
| 3 | `candidate_kind` / `candidateKind` | `:591` | INTERNAL | Pipeline discriminator (`entity` / `relationship`, CHECK at `:605`); the link-candidate read FILTERS on `candidate_kind = 'entity'` (`core/link-candidates/pairs.ts:189`) and never reports it. |
| 4 | `candidate_ref` / `candidateRef` | `:592` | INTERNAL | Pipeline-side join key: it is the in-code restatement of the SQL join invariant at `core/link-candidates/pairs.ts:184` and is consumed only there and at `:244`; no client payload carries it. |
| 5 | `document_id` / `documentId` | `:593` | **CLIENT** | It is the first half of `chunkRef` (`<document_id>:<chunk_index>`, `core/link-candidates/pairs.ts:173`, composed at `detect.ts:142`). |
| 6 | `chunk_id` / `chunkId` | `:594` | INTERNAL | The `document_chunks` uuid, used as a document-scoped join target; the client is given the `(document_id, chunk_index)` addressing pair instead, never the chunk uuid. |
| 7 | `chunk_index` / `chunkIndex` | `:595` | **CLIENT** | The second half of `chunkRef` (`core/link-candidates/pairs.ts:174`, composed at `detect.ts:142`). |
| 8 | `evidence_text` / `evidenceText` | `:596` | **CLIENT** | It is `anchorText` verbatim: the mention fold takes `anchorText: row.evidence_text` (`core/link-candidates/pairs.ts:283`) and keeps the lexicographically lowest quote (`pairs.ts:285-286`). |
| 9 | `char_start` / `charStart` | `:597` | INTERNAL | Character offset into `document_chunks.content`, explicitly "never into the original file" (`schema-open-classification.ts:111`), so it cannot verify a citation against the source a reader holds; consumed only by the reclassify read (`routes/reclassify/select.ts:178`). |
| 10 | `char_end` / `charEnd` | `:598` | INTERNAL | The other half of the same chunk-relative span (CHECK `valid_evidence_offsets` at `:607-609`), with the same reason: it locates text inside a stored chunk, not inside the document. |
| 11 | `normalized_match` / `normalizedMatch` | `:599` | INTERNAL | Producer-side flag that the stored quote needed normalisation to match the source; a reader of a candidate is not told which matching strategy ran, so the flag has no client meaning. |
| 12 | `evidence_kind` / `evidenceKind` | `:600` | INTERNAL | How the evidence was obtained (`textual` / `semantic`, CHECK at `:606`); it also gates the reclassify read (`routes/reclassify/select.ts:177`) and no candidate field reports it. |
| 13 | `model` / `model` | `:601` | INTERNAL | Extraction provenance: which model produced the evidence. It is a property of the producer run, not of the link a reader would write. |
| 14 | `pipeline_version` / `pipelineVersion` | `:602` | INTERNAL | Pipeline provenance, same reason: a version string of the process that wrote the row, carried together with `model` in `EvidenceProvenance` (`core/evidence/provenance.ts:34-36`). |
| 15 | `catalog_version` / `catalogVersion` | `:603` | INTERNAL | Ontology-catalog provenance, optional in the write path (`core/evidence/provenance.ts:36`); it versions the vocabulary a classification used, not the citation a client would verify. |
| 16 | `created_at` / `createdAt` | `:604` | INTERNAL | Row bookkeeping timestamp; no candidate payload carries a time, and the reclassify read orders by it (`routes/reclassify/select.ts:180`), which is an internal tie-break. |

`document_id` and `chunk_index` are CLIENT only as the two halves of the opaque `chunkRef` string (`<document_id>:<chunk_index>`), never as structured fields — that is what "structured document_id/chunk_index" means in the sentence above.

Counts: **CLIENT 3** (`document_id`, `chunk_index`, `evidence_text`), **INTERNAL 13** (the remaining thirteen).

### The client payload, derived from the response construction (S1, S2)

The payload is `LinkCandidate` — `pageSlug`, `entityId`, `anchorText`, `chunkRef`, `score` (`core/link-candidates/types.ts:39-41` and the record literal at `detect.ts:138-144`). Both transports answer the same generator: HTTP `res.json(await detectLinkCandidates(tx, stack.value))` at `routes/link-candidates/router.ts:69` (the doc comment cites it as `:71`), and the MCP tool `list_link_candidates`, whose description names the same five fields at `mcp/tools.ts:255-259`. Field by field:

| Client field | Backed by which `kg_evidence` column? | Evidence |
| --- | --- | --- |
| `anchorText` | `kg_evidence.evidence_text` | `core/link-candidates/pairs.ts:283` (`anchorText: row.evidence_text`), projection at `pairs.ts:175` |
| `chunkRef` | `kg_evidence.document_id` + `kg_evidence.chunk_index` | projection `core/link-candidates/pairs.ts:173-174`, composed as `<document_id>:<chunk_index>` at `detect.ts:142` |
| `pageSlug` | **NOT a `kg_evidence` column** | `entity_pages.entity_name`, read by the LEFT JOIN at `core/link-candidates/pairs.ts:180` and `:185-187`; the record literal takes `target.pageSlug` at `detect.ts:139` |
| `entityId` | **NOT a `kg_evidence` column** | `ontology_entities.id`, projected at `core/link-candidates/pairs.ts:177` and taken as `target.entityId` at `detect.ts:140` |
| `score` | **NOT a `kg_evidence` column** | Computed by `scoreOf(counted)` from pair breadth at `detect.ts:143`, i.e. a function of stored structure, not a stored column |

So of the five client fields, exactly one maps to a single column (`evidence_text`), one maps to a column PAIR used as a composite address (`document_id` + `chunk_index`), and three are not `kg_evidence` columns at all (`pageSlug`, `entityId`, `score`). Stated plainly because the mapping is easy to force and wrong to force: `kg_evidence` is where the three CLIENT columns live, and it is not the whole client contract.

### The flip condition (S3)

If a client needs to verify a citation, offsets become client-facing and this table changes. Concretely, the columns whose status would move are `char_start`, `char_end` (the chunk-relative span a verifier would need), and the structured pair `document_id` / `chunk_index` would stop being merely the halves of an opaque `chunkRef` string and become first-class fields; `evidence_kind`, `normalized_match`, `model`, `pipeline_version` and `catalog_version` are the per-fact provenance a verifier would need to judge HOW the quote was matched. Nothing here moves status until that consumer exists: this document records a decision, it does not pre-authorize the surface.

### Why the decision was made — the reasoning of record (S1)

Three reasons, recorded accurately. The first two are as the Manager stated them; the third is stated as the repository actually reads.

- **(a) No external consumer exists.** A read-only survey found no consumer of link candidates outside this repository, so there is no caller today whose contract a new field would honour.
- **(b) A field nobody reads is speculative.** Adding fields to a response that nobody reads would be speculative surface: it would have to be maintained, versioned and kept truthful by later changes, for a consumer that does not exist.
- **(c) `candidate_ref` is consumed INSIDE the pipeline only, so it is not a missing client surface.** It is the in-code restatement of the SQL join invariant at `core/link-candidates/pairs.ts:184` (`e.candidate_ref = 'entity:' || e.document_id::text || ':' || entity.identity_key`), and `chunkUnits` re-checks that same invariant row by row at `pairs.ts:244` before a row becomes a mention. It is never surfaced, and its absence from the payload is therefore a decision already made by the design, not a gap.

## Tasks

| ID | Specs | Route | What | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1, S2, S3 | gentle-ai-worker | This feature document: the 16-row contract table derived from `packages/llmwiki-kg/db/schema.sql:588-604` and cross-checked against `kgEvidence` (`schema-open-classification.ts:94-121`), the client-payload mapping from `routes/link-candidates/router.ts:69`, `core/link-candidates/detect.ts:138-144` and `mcp/tools.ts:255-259`, the S3 flip condition, and the reasoning of record including the corrected third premise (L2). No schema file, migration, route, tool schema or column touched. | `62dbccf7` |
| T2 | S4 | gentle-ai-worker | `packages/wiki/src/linter/attribution-axis.ts`: the file header and the `measureAttribution` JSDoc now say plainly that the function measures nothing, why (the four header facts, `wiki.pages.attribution_gaps` written only when a gap was found), and that wiring it to real data is deferred option-B work. Logic, return value and signature unchanged. Plus exactly one test in `test/linter/attribution-axis.test.ts` named `reports no-verificado unconditionally because it measures nothing`. | `5744d42d` |
| — | S1 | — (reported, NOT implemented) | **CANCELLED — do not do this.** The assignment asked to remove a "dead" `candidate_ref` read at `core/link-candidates/pairs.ts:244`. Verified false: `:244` is `if (!resolvesToEntity(row.candidate_ref, row.document_id, row.identity_key)) continue;`, a live filter. Dropping the projection at `:176` makes the predicate receive `undefined`, every row takes `continue`, `chunkUnits` returns `[]`, and `MentionRow.candidate_ref: string` (`pairs.ts:54`) fails `tsc`. `pairs.ts` is untouched by this feature. | none |

## Log

**L1 — the assignment's decision block and the three "What to build" items, verbatim.**

```text
kg_evidence is INTERNAL VALIDATION STATE, not a client-facing contract. The client contract for a link candidate is anchorText plus chunkRef, and per-fact offsets ... are NOT surfaced until a consumer asks to verify a citation.

AUTHORIZED, small, mostly declaration. main = 9881e55683028fc81219c7e53d64a682708357f1.

## The decision already made by the Manager - record it, do not relitigate it
kg_evidence is INTERNAL VALIDATION STATE, not a client-facing contract. The client contract for a link candidate is anchorText plus chunkRef, and per-fact offsets (char_start/char_end, structured document_id/chunk_index, evidence_kind, normalized_match, model, pipeline_version, catalog_version) are NOT surfaced until a consumer asks to verify a citation.

Reasoning to record: a read-only survey found no consumer of link candidates outside this repo; adding fields to a response nobody reads is speculative; and candidate_ref is currently loaded and discarded (pairs.ts:244), which is a dead read rather than a missing surface.

## What to build - three items, one commit each if they separate cleanly

### 1. Declare the contract, in one place, field by field
Create odd/tasks/kg-evidence-contract.md (or extend an existing evidence doc if a better home exists - check first and say which you chose): a table of every kg_evidence column with its status CLIENT or INTERNAL, and for each INTERNAL one, the one-line reason it is internal. Base the field list on the real DDL (db/schema.sql:588-610) and the drizzle schema (schema-open-classification.ts:94-122); do not copy a list from a report. State the flip condition explicitly: if a client needs to verify a citation, offsets become client-facing and this table changes.

### 2. Remove the dead read
pairs.ts:244 loads candidate_ref and discards it. Remove the load so the SELECT matches what is used. Prove the query result is otherwise identical - if removing the column changes any observable output, STOP and report instead.

### 3. Make the wiki attribution axis impossible to mistake for a measurement
packages/wiki/src/linter/attribution-axis.ts: measureAttribution() takes no arguments and reads nothing, returning the constant 'no-verificado' (:101-103). That is honest but it occupies the slot of a measurement. Make its own documentation say plainly that it measures nothing and why, and add ONE test asserting the constant, named so nobody reads it as a measurement - for example 'reports no-verificado unconditionally because it measures nothing'. Do not change its return value and do not wire it to real data: that is option-B work and it is deferred.

## Hard constraints
- No new client-facing field. No schema change. No migration. Do not touch db/schema.sql.
- Do not touch mcp/tools.ts schemas, test/mcp/union-inventory.ts, eslint-baseline.json, vitest.config.ts.
- Do not delete any kg_evidence column: the survey noted that deleting write-only columns would be a migration and is deferred.
- If any of the three items cannot be done without a change outside its scope, STOP and report that item rather than expanding.
```

**L2 — the assignment's THIRD premise was corrected; it is not recorded as given.** L1 says `candidate_ref` "is currently loaded and discarded (pairs.ts:244), which is a dead read rather than a missing surface". That is false and a decision-of-record document must not carry a claim its own repository contradicts: `pairs.ts:244` CONSUMES the value — `if (!resolvesToEntity(row.candidate_ref, row.document_id, row.identity_key)) continue;` — and `MentionRow.candidate_ref` is typed `string` (`pairs.ts:54`), so the read is load-bearing rather than dead. Deleting the SELECT projection at `pairs.ts:176` would make every row take `continue`, `chunkUnits` return `[]`, and `tsc` fail. Item 2 is therefore CANCELLED and `pairs.ts` is untouched (T-row above). The CONCLUSION the premise supported still holds and is what S1 records: `candidate_ref` is an internal pipeline key that is never surfaced, so it is not a missing client surface (reason (c) above). The corrected wording is any wording that says "consumed inside the pipeline only"; "loaded and discarded" must not reappear in this document.

**L3 — the S1/table contradiction is resolved by a note; the decision is unchanged.** Independent verification passed every spec except one: S1 (quoted verbatim above) lists "structured document_id/chunk_index" among the per-fact offsets that are NOT surfaced, while the field table marks `document_id` and `chunk_index` **CLIENT**, so the same two columns read as two opposite answers unless "structured" is understood as the load-bearing word — and the table never repeats it. A prose note now sits immediately after the field table, stating that the two columns are CLIENT only as the two halves of the opaque `chunkRef` string (`<document_id>:<chunk_index>`), never as structured fields. No status moves (CLIENT 3 / INTERNAL 13), the S1 quote stays byte-identical, and the decision stands: `kg_evidence` is internal validation state, the client contract is `anchorText` + `chunkRef`.
