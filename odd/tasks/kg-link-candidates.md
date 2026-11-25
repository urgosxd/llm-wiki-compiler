# KG link-candidate generation

Feature of branch `feat/kg-link-candidates`, base `main` = `e89d423c35e60c2d39ee380db8373839b03d3cb9`. Delivers a structural, deterministic generator of page-link candidates (slice 1), a read-only HTTP read route (slice 2), and an optional MCP entry (slice 3). Candidates are **ephemeral**: computed and returned, never persisted. No embeddings, no vendor calls.

## Specs

Path convention: the assignment's `ts/src/...`, `db/...` and `mcp/...` paths are relative to `packages/llmwiki-kg/`; `packages/...` paths are repository-relative. Every line number below was re-measured on this head before this document was written; where the assignment's number was off, the measured one is stated beside the quote (see L4).

**S1 — Candidates stay ephemeral, computed and returned, never persisted.**

> **Candidates stay EPHEMERAL. They are computed and returned, never persisted.** Precedent: `KgFinding` (`packages/llmwiki-kg/ts/src/core/lint/findings.ts:193`) is also not persisted; only acceptances are (`db/schema.sql:698`). Persisting would mean writing `wiki.review_candidates`, whose `candidate_kind` is unconstrained `jsonb` (`db/schema.sql:145`) against a TS field typed `ValidatedAnswerKind` (`packages/wiki/src/utils/types.ts:317`) — unchecked writes into a table three consumers already read. That is item-3 contract work and it is **slice 4, explicitly OUT of scope and gated on a separate human decision**.

The decision is made and is **not** reopened by any task in this document. Persisting is slice 4, out of scope, and blocked on a separate human decision (T5, L2). Measured: `KgFinding` is `packages/llmwiki-kg/ts/src/core/lint/findings.ts:193`; the only persisted finding state is `create table if not exists kg_finding_acceptances` at `packages/llmwiki-kg/db/schema.sql:698`.

**S2 — Scoring is structural and deterministic: zero vendor calls, zero embeddings.**

> Scoring is **structural and deterministic**: zero vendor calls, zero embeddings. `core/llm/embeddings.ts:104` is FORBIDDEN for this unit — a billed call per pair is out of scope.

Measured: `packages/llmwiki-kg/ts/src/core/llm/embeddings.ts:104` is `export async function embedTexts(texts: readonly string[]): Promise<number[][]>` — the billed entry point this unit must not reach. A score is a function of stored structure only (co-occurrence, shared documents/chunks, declared types), so the same input yields the same score and no request leaves the process.

**S3 — Slice 1 module contract: `types.ts`, `pairs.ts`, `detect.ts`.**

> **Slice 1** — `ts/src/core/link-candidates/types.ts` (`LinkCandidate{pageSlug, entityId, anchorText, chunkRef, score}`), `pairs.ts`, `detect.ts`.

The record carries these five **required** fields: `pageSlug`, `entityId`, `anchorText`, `chunkRef`, `score`. The assignment names them and forbids none of the others; whether the record gains a field later is not decided here. Files: `packages/llmwiki-kg/ts/src/core/link-candidates/types.ts`, `.../pairs.ts`, `.../detect.ts`.

Field mapping, pinned because the schema has no `slug` column:

- `pageSlug` is the page address segment served by `GET /aks/v1/pages/:entity_name` (`packages/llmwiki-kg/ts/src/routes/pages/router.ts:53`), i.e. **`entity_pages.entity_name`** of the TARGET entity. `entity_pages` (`packages/llmwiki-kg/db/schema.sql:234`) has columns `entity_id`, `stack_id`, `entity_name`, `markdown`, `graph_version`, `source_type`, `generated_at`, `generated_by_model` — there is **no `slug` column**, and no slugify transform is applied: the value is the stored `entity_name` verbatim.
- `chunkRef` is `<document_id>:<chunk_index>` of the SOURCE chunk, both taken from the evidence row (`kg_evidence.document_id`, `kg_evidence.chunk_index`).
- `entityId` is `ontology_entities.id` of the TARGET entity.

The generator shape to copy, quoted as the assignment gives it and re-measured:

> Existing generator shape to copy: `core/lint/missing-relation.ts:142 chunkUnits`, `:175 pairsOf`, `:309 detectMissingRelations`, `:287 readCoOccurringPairCount`.

Measured on `packages/llmwiki-kg/ts/src/core/lint/missing-relation.ts`: `function chunkUnits(rows: readonly CoOccurrenceRow[]): readonly ChunkUnit[]` at **:143** (the assignment's `:142` was the doc-comment terminator), `function pairsOf(unit: ChunkUnit): readonly Pair[]` at `:175`, `export async function readCoOccurringPairCount(tx: Database, stackId: string): Promise<number>` at `:287`, `export async function detectMissingRelations(` at `:309`. Copy that split — rows to chunk units, units to distinct unordered pairs, then a detector taking `(tx, stackId)` and returning a readonly result — rather than inventing a second shape.

**S4 — Slice 2: one read-only route, one mount line, one additive export.**

> **Slice 2** — `ts/src/routes/link-candidates/router.ts` exposing read-only `GET /aks/v1/link-candidates/:stackId`, plus the single mount line in `ts/src/server.ts` after `:230` and the additive type export in `core-index.ts`. Stack-scoped like every other KG read: no default stack is assumed.

Three and only three surfaces: `packages/llmwiki-kg/ts/src/routes/link-candidates/router.ts`; exactly one mount line in `packages/llmwiki-kg/ts/src/server.ts` after measured `:230` (which is `app.use("/aks/v1/pages", createPagesRouter(deps));`); and an additive type export in `packages/llmwiki-kg/ts/src/core-index.ts`. Read-only means `GET` only: no `POST`, no `PUT`, no `DELETE`. Stack-scoped means `:stackId` comes from the path for every read, exactly as the other KG reads take it. Slice 1 adds no route at all: the generator it builds is a pure read returning results. The behaviour of a request that names no Stack is **slice 2's** subject; this document specifies no refusal shape for it.

**S5 — Slice 3 is optional and additive only.**

> **Slice 3** — optionally one additive MCP entry in `mcp/tools.ts:293` + a `mcp/dispatch.ts:44` case, only if slices 1-2 are clean. New entry only; never reword an existing tool's description, schema or refusal string — those are byte-identical properties MCP clients consume.

Measured: `packages/llmwiki-kg/ts/src/mcp/tools.ts:293` is `export const MCP_TOOLS: readonly Tool[] = [`; `packages/llmwiki-kg/ts/src/mcp/dispatch.ts:44` is `switch (name) {`. Adding one array element and one `case` is additive. Editing any existing entry's `description`, `inputSchema` or refusal string is forbidden in this feature: those bytes are a published contract, and a reworded string is a contract change this feature did not ask for (item 3). If slices 1-2 are not clean, slice 3 is **not** attempted.

**S6 — Prohibited surfaces, quoted.**

> **MUST NOT touch** `packages/wiki/**` (any file), `db/schema.sql`, any migration, `core/candidates/*` (its CHECKs at `db/schema.sql:591,605`), `kickstart`/`eslint-baseline.json`/`vitest.config.ts`, and `server.ts` beyond the one mount line.

Measured: `packages/llmwiki-kg/db/schema.sql:591` is `candidate_kind text not null,` inside `create table if not exists kg_evidence (` (:588) and `:605` is its `constraint valid_evidence_candidate_kind check (candidate_kind in ('entity', 'relationship'))`, mirrored at `:636` for the classification log — the assignment's "CHECKs at `:591,605`" names one column and one CHECK; the prohibition covers both statements and the migration files too. `packages/wiki/**` is off limits entirely, including the inert candidate store (see T1's Do-Not-Revive note). `db/schema.sql` (the KG one) and every migration are off limits: this feature adds no column, no table and no constraint. `kickstart`, `eslint-baseline.json` and `vitest.config.ts` are off limits: the ratchet is paid at the cause, never widened. `server.ts` receives **one** mount line and nothing else.

**S7 — Verification contract per slice.**

> Test-first: observe RED before the fix for each new rule. Then `pnpm run build`, `pnpm run typecheck:kg`, `pnpm run typecheck:tests`, `pnpm exec tsc --noEmit`, `pnpm run fallow:kg`, and `pnpm run lint` (must stay red at exactly the two baseline files and gain nothing). Run colocated tests only — `pnpm exec vitest run` on the files you created or touched. **Do NOT run the full suite**: 8.5 minutes, it belongs to CI, and the host serializes it. If you think you need it, say why instead of running it.

Every one of those commands exists in the root `package.json` on this head: `build` = `tsup`, `typecheck:kg` = `node scripts/kg-typecheck.ts`, `typecheck:tests` = `node scripts/typecheck-tests.ts`, `fallow:kg` = the `fallow audit --gate new-only` invocation, `lint` = `node scripts/lint-ratchet.ts`. `pnpm run lint` is expected to be **red at exactly the two baseline files and to gain nothing**; any new lint finding is a failure of the slice, not a baseline update. The full suite is not run by any task here.

**S8 — Delivery shape: ~400-authored-line reviewable slices, one commit each.**

> **What to build, in ~400-authored-line reviewable commits** [...] Record each commit against its task.

One commit per slice, around 400 authored changed lines each, carrying its own tests. The commit SHA goes into this document's Tasks table as evidence, in the same work unit that produces it. A slice that needs more than ~400 authored lines is split rather than handed over oversized.

**Non-requirement note (not part of the assignment).** The assignment states no commit-message convention, no slicing policy beyond the ~400-line figure and no push/PR/merge policy. Where this document or a slice reports a Conventional Commit message or a branch/PR boundary, that is the repository's local ODD working convention (see the orchestrator tracking rules), not a requirement the assignment imposed; a reviewer may not fail the work for deviating from it. Nothing in this feature is pushed, opened as a PR or merged by an Agent.

**S9 — Page-target source facts (the only tables this feature reads).**

> Page target source: `ontology_entities` (`db/schema.sql:135`), `ontology_relationships` (`:181`, unique `(stack_id,from,to,type)` `:208`), `entity_pages` (`:234`), and the pages route mounted at `ts/src/server.ts:230`.

Measured on `packages/llmwiki-kg/db/schema.sql`: `create table if not exists ontology_entities (` at `:135`; `create table if not exists ontology_relationships (` at `:181` with `constraint unique_edge_per_stack unique (stack_id, from_entity_id, to_entity_id, type)` at **:203** (not `:208`); `create table if not exists entity_pages (` at `:234`; the pages route is `app.use("/aks/v1/pages", createPagesRouter(deps));` at `packages/llmwiki-kg/ts/src/server.ts:230`. A candidate's `pageSlug` therefore has to name a real page target — an entity with a cached page row exists, one without does not — and `entityId` is the stable UUID the unique edge constraint is keyed by. Nothing else is read.

## Tasks

| ID | Specs | Route | What | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1-S8 | gentle-ai-worker | This feature document: specs, tasks, log, and the Do-Not-Revive note below. Written **before the first source write** (L3). | `a4a57186` |
| T2 | S1, S2, S3, S7 | gentle-ai-worker | Slice 1 — core link-candidate generator: `ts/src/core/link-candidates/types.ts` (`LinkCandidate`), `pairs.ts`, `detect.ts`, structural deterministic scoring, colocated tests, RED observed first. | `a4a57186` |
| T3 | S4, S6, S7 | gentle-ai-worker | Slice 2 — `ts/src/routes/link-candidates/router.ts` read-only `GET /aks/v1/link-candidates/:stackId`, exactly one mount line in `ts/src/server.ts` after `:230`, additive type export in `core-index.ts`. | `cf096a76` |
| T4 | S5, S7 | gentle-ai-worker | Slice 3 — **CONDITIONAL**: attempted only if slices 1-2 are clean. One new entry in `mcp/tools.ts:293` plus one `mcp/dispatch.ts:44` case; no existing tool's description, schema or refusal string touched. Skipped, not partial, if slices 1-2 are not clean. | — |
| T5 | S1 | — (human decision) | Slice 4 — **BLOCKED, not pending.** Persistence of candidates. Blocked on a separate human decision about persistence. Rationale: `wiki.review_candidates.candidate_kind` is unconstrained `jsonb` (`packages/wiki/src/dimensions/wiki/migration_wiki_candidates.sql:145`, measured; the assignment cited `db/schema.sql:145`) against a TS field typed `ValidatedAnswerKind` (`packages/wiki/src/utils/types.ts:317`), i.e. unchecked writes into a table three consumers already read — that is item-3 contract work. Precedent for ephemerality: `KgFinding` (`packages/llmwiki-kg/ts/src/core/lint/findings.ts:193`) is not persisted; only acceptances are (`packages/llmwiki-kg/db/schema.sql:698`). | blocked |

**T1 note — Do-Not-Revive facts (recorded so no later Agent re-derives them wrongly).**

- Wiki's `ReviewCandidate` is **wiki-private**: `packages/wiki/src/utils/types.ts:315-424` (measured: interface opens at `:315`, closes at `:424`), and **0 files outside `packages/wiki/` reference the name** — verified by grepping every `.ts` under `packages/` excluding `packages/wiki/`.
- KG's `KnowledgeCandidate` (`packages/llmwiki-kg/ts/src/core/candidates/types.ts:105`) is **unrelated** to link candidates and to `ReviewCandidate`. **KG proposes, wiki writes.** Keep it that way: no task here may make KG write a review row, and no task here may widen `core/candidates/*`.
- `saveStoredCandidate` (`packages/wiki/src/dimensions/wiki/candidate-store.ts:372`) has **0 production callers** and must not be revived. Measured precisely: the function is bound as `save:` by the factory at `candidate-source.ts:96`, and nothing in the production tree calls that bound `save` (the two `.save(` hits in `packages/wiki/src/compiler/` are `DimensionSource.save` on a different type). It is an inert write path; slice 4 does not un-inert it.

## Log

**L1 — the assignment, verbatim.**

```text
Project assignment for branch feat/kg-link-candidates:

AUTHORIZED IMPLEMENTATION, scoped. You are building **KG link-candidate generation** — one of two capability gaps in the KG dimension. `main` = `e89d423c35e60c2d39ee380db8373839b03d3cb9`. A read-only recon already established the facts below; **verify each yourself before building on it** and correct me if any is wrong rather than papering over it.

## Decision already made by the Manager — do not reopen it
**Candidates stay EPHEMERAL. They are computed and returned, never persisted.** Precedent: `KgFinding` (`packages/llmwiki-kg/ts/src/core/lint/findings.ts:193`) is also not persisted; only acceptances are (`db/schema.sql:698`). Persisting would mean writing `wiki.review_candidates`, whose `candidate_kind` is unconstrained `jsonb` (`db/schema.sql:145`) against a TS field typed `ValidatedAnswerKind` (`packages/wiki/src/utils/types.ts:317`) — unchecked writes into a table three consumers already read. That is item-3 contract work and it is **slice 4, explicitly OUT of scope and gated on a separate human decision**. Record it in the feature document as blocked, not as pending.

## Facts to verify
- KG: 0 hits for any link-candidate naming. Existing generator shape to copy: `core/lint/missing-relation.ts:142 chunkUnits`, `:175 pairsOf`, `:309 detectMissingRelations`, `:287 readCoOccurringPairCount`.
- Page target source: `ontology_entities` (`db/schema.sql:135`), `ontology_relationships` (`:181`, unique `(stack_id,from,to,type)` `:208`), `entity_pages` (`:234`), and the pages route mounted at `ts/src/server.ts:230`.
- Wiki's `ReviewCandidate` is **wiki-private** (`packages/wiki/src/utils/types.ts:315-424`, 0 external importers) and KG's `KnowledgeCandidate` (`core/candidates/types.ts:105`) is unrelated — so KG **proposes**, wiki writes. Keep it that way.
- `saveStoredCandidate` (`packages/wiki/src/dimensions/wiki/candidate-store.ts:372`) has **0 production callers**; the store is an inert write path. Do not "revive" it.

## What to build, in ~400-authored-line reviewable commits
1. **Slice 1** — `ts/src/core/link-candidates/types.ts` (`LinkCandidate{pageSlug, entityId, anchorText, chunkRef, score}`), `pairs.ts`, `detect.ts`. Scoring is **structural and deterministic**: zero vendor calls, zero embeddings. `core/llm/embeddings.ts:104` is FORBIDDEN for this unit — a billed call per pair is out of scope.
2. **Slice 2** — `ts/src/routes/link-candidates/router.ts` exposing read-only `GET /aks/v1/link-candidates/:stackId`, plus the single mount line in `ts/src/server.ts` after `:230` and the additive type export in `core-index.ts`. Stack-scoped like every other KG read: no default stack is assumed.
3. **Slice 3** — optionally one additive MCP entry in `mcp/tools.ts:293` + a `mcp/dispatch.ts:44` case, only if slices 1-2 are clean. New entry only; never reword an existing tool's description, schema or refusal string — those are byte-identical properties MCP clients consume.

## MUST NOT touch
`packages/wiki/**` (any file), `db/schema.sql`, any migration, `core/candidates/*` (its CHECKs at `db/schema.sql:591,605`), `kickstart`/`eslint-baseline.json`/`vitest.config.ts`, and `server.ts` beyond the one mount line.

## Tracking (this repo's ODD convention)
Create `odd/tasks/kg-link-candidates.md` **before the first source write**: 2-3 line header; `## Specs` with numbered `S#` quoting the requirement exactly, including the ephemeral decision and the no-vendor constraint; `## Tasks` one line per task (ID, linked `S#`, route, commit); `## Log` last, L1 = this instruction verbatim, and a line recording that slice 4 is blocked on a human decision about persistence. Record each commit against its task.

## Verification, per slice
Test-first: observe RED before the fix for each new rule. Then `pnpm run build`, `pnpm run typecheck:kg`, `pnpm run typecheck:tests`, `pnpm exec tsc --noEmit`, `pnpm run fallow:kg`, and `pnpm run lint` (must stay red at exactly the two baseline files and gain nothing). Run colocated tests only — `pnpm exec vitest run` on the files you created or touched. **Do NOT run the full suite**: 8.5 minutes, it belongs to CI, and the host serializes it. If you think you need it, say why instead of running it.

## Report
Under 450 tokens: per slice — commit SHA, files, lines, the `S#` covered, and each check's exit code; the ephemeral decision restated with the line of code that proves nothing is written; what you verified vs corrected in my facts; slice 4 recorded as blocked; your `Risk:` line per slice (item 3 only if you touched a consumed surface — new additive surfaces are not item 3).
```

**L2 — slice 4 (persistence of candidates) is BLOCKED pending a human decision.** It is not pending work and no Agent may start it. Persisting a link candidate means writing `wiki.review_candidates`, whose `candidate_kind` is unconstrained `jsonb` (`packages/wiki/src/dimensions/wiki/migration_wiki_candidates.sql:145`) beside a TS field typed `ValidatedAnswerKind` (`packages/wiki/src/utils/types.ts:317`) — unchecked writes into a table three consumers already read. That is item-3 contract work and it needs the human's own ruling, not an implementer's. Precedent for keeping candidates ephemeral: `KgFinding` (`packages/llmwiki-kg/ts/src/core/lint/findings.ts:193`) is not persisted either; only acceptances are (`packages/llmwiki-kg/db/schema.sql:698`).

**L3 — this document was created before the first source write.** No file under `packages/` had been created or modified for this feature when T1 was written; the feature's first source write is T2.

**L4 — the assignment's facts, re-measured on this head (verified vs corrected).** Verified as given: 0 hits for link-candidate naming anywhere in `packages/llmwiki-kg/`; `pairsOf` `:175`, `readCoOccurringPairCount` `:287`, `detectMissingRelations` `:309`; `ontology_entities` `:135`, `ontology_relationships` `:181`, `entity_pages` `:234`; pages route at `ts/src/server.ts:230`; `mcp/tools.ts:293` is the `MCP_TOOLS` array and `mcp/dispatch.ts:44` is the `switch`; `ReviewCandidate` spans `packages/wiki/src/utils/types.ts:315-424` with 0 external importers; `candidateKind?: ValidatedAnswerKind` at `:317`; `saveStoredCandidate` at `candidate-store.ts:372`; `KnowledgeCandidate` at `core/candidates/types.ts:105`; `KgFinding` at `findings.ts:193`; `kg_finding_acceptances` at `db/schema.sql:698`; `embedTexts` at `core/llm/embeddings.ts:104`; the top-level `MUST NOT touch` set and the `entity_pages`/`ontology_*` source set. Corrected: (a) `chunkUnits` is at `core/lint/missing-relation.ts:**143**`, not `:142` (`:142` is the doc-comment terminator); (b) the unique edge constraint is at `db/schema.sql:**203**`, not `:208`; (c) `wiki.review_candidates.candidate_kind jsonb` is at `packages/wiki/src/dimensions/wiki/migration_wiki_candidates.sql:**145**` (table created at `:33`), not `db/schema.sql:145` — line 145 of the KG schema is inside `ontology_entities`; (d) `db/schema.sql:591` is the `candidate_kind text not null` **column** of `kg_evidence` and `:605` is its CHECK (mirrored at `:636`), so "CHECKs at `:591,605`" names one column and one CHECK; (e) `saveStoredCandidate` is bound as `save:` by the factory at `candidate-source.ts:96` and that bound operation has no production caller — "0 production callers" holds for the write operation, not for the symbol's textual occurrence. None of these corrections changes a requirement; each changes which line an implementer reads.

**L5 — schema paths and lines re-measured for slice 1 (the assignment's paths are wrong).** The assignment cites `db/schema.sql`; the file is `packages/llmwiki-kg/db/schema.sql` (**909 lines**) and no `db/schema.sql` exists at repository root or under `packages/llmwiki-kg/ts/`. In that file: `kg_evidence` is created at `:588` with `candidate_kind text not null` at `:591`, its `candidate_kind` CHECK `check (candidate_kind in ('entity', 'relationship'))` is at **:605** (mirrored at `:636` for the classification log), `evidence_text text not null` at `:596`, `chunk_index integer` at `:594`; the unique edge constraint `unique_edge_per_stack unique (stack_id, from_entity_id, to_entity_id, type)` is at **:203**; `ontology_entities` at `:135` gains `identity_key` by `alter table ... add column if not exists identity_key text` at `:395` with a fill trigger at `:550-559` and `unique (stack_id, identity_key)` at `:525`; `entity_pages` is at `:234` and has no `slug` column, so `pageSlug` is `entity_pages.entity_name` served by `GET /aks/v1/pages/:entity_name` (`routes/pages/router.ts:53`); `chunkRef` is `<document_id>:<chunk_index>` from the evidence row. The assignment's `db/schema.sql:591` "CHECK" and `:605` pair therefore names one column and one CHECK, as recorded in L4.

**L6 — `candidate_ref` format settled from source, not from either recon alone.** The authoritative construction is **Version A**, `entity:<document_id>:<identity_key>`: `entityRef` at `packages/llmwiki-kg/ts/src/routes/ingest/candidates.ts:95-96` returns `` `entity:${documentId}:${identityKey}` ``, is called at `:202`, and its result is passed VERBATIM into `kg_evidence.candidate_ref` by the only production writer, `writeEvidenceRows` (`packages/llmwiki-kg/ts/src/routes/ingest/persist-classification.ts:91-124`, `insert into kg_evidence`). Live rows confirm it: `packages/llmwiki-kg/ts/src/core/lint/missing-relation.test.ts:72` and `maintenance-axes.test.ts:140` seed `('entity', entityRef(documentId, identityKey), ...)`, and `routes/ingest/classification.test.ts:387` asserts `candidate_ref` matches `^entity:${documentId}:`. Version B, `` `${kind}:${documentId}:${chunkIndex}:${index}` `` at `packages/llmwiki-kg/ts/src/core/candidates/parse.ts:76`, is used only for in-memory `EntityCandidate.ref` / `RelationCandidate.ref` values (`parse.ts:128`, `:188`) and reaches **no writer**: `core/candidates/parse.js` is imported only by its own tests, and the only production references to `core/candidates/*` are `import type` of `types.js` (`routes/reclassify/types.ts:29`, `routes/reclassify/select.ts:44`, `routes/ingest/support-stage.ts:45`, `routes/ingest/candidates.ts:45`). So A and B do **not** differ per ingest path: B has no ingest path. The slice-1 query joins on A's exact rebuild, and a pure test pins it against the real `entityRef`.
