# Phase 2 — fenced-block search: keep blocks out of the text a search can return

Branch `docs/fenced-block-search-spec`, base `main` @ `348b1c2a`. Phase 2 only: make the block artifact reach retrieval — an index that can hold a block row, an exclusion reader that keeps live copies, per-`(store, reason)` discard attribution, and a retraction lifecycle covering all three stores.
Phase 1 (capture) is `odd/tasks/block-capture.md`; this document does not reopen it. Every S below is frozen and quoted verbatim, and every evidence line is cited at the position verified on this branch.

## Specs

**S1 — TWO TEXTS.**

```
S1  TWO TEXTS: the guarantee is "the text that reaches a model contains no blocks",
    NOT "the text contains no blocks". The rendered .md keeps code inline.
```

**S2 — ATTRIBUTION OF EVERY DISCARD.**

```
S2  ATTRIBUTION OF EVERY DISCARD: every discard is counted, split by reason (at minimum
    `unknown_key` vs `source_retracted`), never summed, and the field is ALWAYS present,
    per (store, reason).
```

**S3 — INHERITED LIFECYCLE.**

```
S3  INHERITED LIFECYCLE: blocks die with their source in the same transaction as its pages.
```

**S4 — THREE STORES.**

```
S4  THREE STORES must be cleaned -- page body, artifact, search index -- or the guarantee
    has a hole shaped like a search result.
```

**S5 — block identity.**

```
S5  Identity of a block is (stack, source, content_hash, occurrence); the page is an ATTRIBUTE.
```

**S6 — Rows, not files.**

```
S6  Rows, not files: retraction is transactional by construction.
```

## Tasks

| ID | Specs | Route | Work | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1, S5, S6 | Writer | Block index store and writer: a new table keyed by `(stack_id, source_identity, content_hash, occurrence)` with its own HNSW `vector_cosine_ops` index over `vector(768)`, plus the writer that fills it from block capture. Its chunking must NOT repeat the page chunker's damage — `splitIntoChunks` trims every blank-line run and `hardCut` slices mid-fence (`packages/wiki/src/utils/retrieval.ts:87-90`, `:123`), so a block chunk is cut on its own lines. The row cannot live in `wiki.page_chunk_embeddings`, whose PK is page identity (`packages/wiki/src/dimensions/wiki/schema.sql:667-671`). **Risk item 1** — a new table, plus the corpus backfill it requires, invalidates every already-indexed row. | pending |
| T2 | S2, S5 | Lead | **SETTLED by L11.** There is no single exclusion key. The page path excludes by never carrying blocks; the block path excludes by `source_identity`, which its rows already carry, so a `content_hash` shared with a live source cannot hide it, and the tombstone's cascade is no longer a defect because the tombstone is not the exclusion instrument. No new mechanism, no invented key. The original question (E8) and its citation work stay recorded in L9. **Risk item 1** — an exclusion key that hides live copies is silent data loss. | L11 |
| T3 | S2, S4 | Writer | Strip fenced blocks from the page body BEFORE the chunker splits it, reusing the existing `stripFencedBlocks`, so a page chunk cannot carry block text and page retrieval has nothing to filter. The original intent — make `wiki.removed_fenced_blocks` load-bearing as the reader that excludes block rows — is DROPPED here, not deleted silently: L11 settles that the tombstone is not the exclusion instrument, and a tombstone cannot distinguish a retracted source from a live one sharing its `content_hash`, so the reader it proposed was asking the wrong store. **Risk item 3** — it changes what search returns for existing consumers: code text leaves the page chunk, so until T1 and T7 land a search for that code matches neither page nor block. | pending |
| T4 | S2 | Writer | Surface the per-`(store, reason)` discard field through `SearchSelection` (`packages/wiki/src/search/retrieval.ts:100-103`), the MCP envelope and the SDK: ALWAYS present, split by reason, never summed. **Risk item 3** — public contract shape. | pending |
| T5 | S3, S6 | Writer | Join the index write to the pages transaction: pass a caller handle instead of opening an inner `db.transaction` (`packages/wiki/src/utils/embeddings-database-write.ts:191-196`) and stop swallowing stage-2 failure (`packages/wiki/src/utils/embeddings-refresh.ts:106`). **Risk item 1** — durable write semantics reorder, so a mistake is hard to detect. | pending |
| T6 | S3, S4 | Writer | Retraction lifecycle covering all three stores — page body, artifact, search index — in the SAME transaction as the source's pages, including the block rows and the tombstone write (`packages/wiki/src/utils/fenced-blocks-store.ts:250-254`, `:256-260`). **Risk item 1** — destructive deletion path. | pending |
| T7 | S2, S4 | Writer | The block-path exclusion reader, keyed on `source_identity`: the block index T1 writes is keyed `(stack_id, source_identity, content_hash, occurrence)`, so excluding a withdrawn or retracted source by the source its rows already name cannot hide a live source whose `content_hash` collides. No tombstone dependency (L11). **Risk item 3** — it decides what block search returns, so an over-broad exclusion silently hides a live copy's blocks. | pending |
| T8 | S1, S4 | Writer | The embeddings pass that fills `wiki.fenced_block_chunks.vector`: T1 left `vector` NULL, so the index is written but not similarity-queryable. Keep the model call OUT of the compile transaction — rows are written NULL and filled later, like the page path. **Risk item 1** — durable index writes whose damage is hard to detect. | pending |

## Log

**L1 — the user's request, verbatim, typo included.**

```markdown
ya entonces sigamos con las fases ya se hize la fase 1 ocntinuemos con las fases, comunica a tu supervisor
```

**L2 — E1, verified. This is context for S1's premise, not a task.** The rule as written:

```
E1  wiki.pages.body is what gets chunked (embeddings-collect.ts:135 -> retrieval.ts:37), and the same body is what block capture extracts from (fenced-blocks-store.ts:80). The only fence-stripper in the tree serves the missing-link linter (linter/missing-link.ts:155,182) and nothing else.
```

Verified citations on this branch: `packages/wiki/src/utils/embeddings-collect.ts:135` (`const chunkTexts = splitIntoChunks(record.body);`) → `packages/wiki/src/utils/retrieval.ts:37` (`export function splitIntoChunks(body: string)`); `packages/wiki/src/utils/fenced-blocks-store.ts:80` (`planBlockWrites({ blocks: extractFencedBlocks(body), … })`); `packages/wiki/src/linter/missing-link.ts:155` (`function stripFencedBlocks(body: string) {`) with its single caller at `:182` (`searchableText`). A whole-tree search for `stripFencedBlocks` returns exactly those two lines, so the stripper serves the missing-link linter and nothing else — which is why S1 is a statement about TWO TEXTS and not about the artifact. Corrections: none.

**L3 — E2, verified, and PLACED IN T1 as a constraint on the block writer's chunking.** This evidence raises no task of its own: T1 must not repeat the damage it describes. The rule as written:

```
E2  retrieval.ts:87-90 splits on blank-line runs and trims each piece; retrieval.ts:123 hard-cuts at CHUNK_MAX_CHARS mid-fence.
```

Verified citations on this branch: `packages/wiki/src/utils/retrieval.ts:87-90` — `extractParagraphs` splits `body.split(/\n{2,}/)`, maps `(p) => p.trim()` and filters empties; `packages/wiki/src/utils/retrieval.ts:123` — `pieces.push(text.slice(start, start + CHUNK_MAX_CHARS));` inside `hardCut` (`:119`), the cap being `CHUNK_MAX_CHARS = 1_400` at `packages/wiki/src/utils/constants.ts:857`. Corrections: none. Consequence for T1: a block chunk is cut on the block's own line boundaries, never by trimmed paragraph or fixed-width slice.

**L4 — E3, verified.** The rule as written:

```
E3  schema.sql:667-671 — page_chunk_embeddings PK (stack_id, page_directory, slug, chunk_index) with FK to wiki.pages on delete cascade.
```

Verified citations on this branch: `packages/wiki/src/dimensions/wiki/schema.sql:667` — `primary key (stack_id, page_directory, slug, chunk_index),`; `:668-671` — `constraint page_chunk_embeddings_page_fkey` → `references wiki.pages (stack_id, page_directory, slug)` → `on delete cascade`. The column list is `stack_id`, `page_directory`, `slug`, `chunk_index`, `title`, `content_hash`, `text`, `vector` (`:652`–`:663`) — no source column anywhere, so the table cannot hold a non-page row. The index shape T1 copies is the one immediately below it: `create index if not exists idx_page_chunk_embeddings_vector on wiki.page_chunk_embeddings using hnsw (vector vector_cosine_ops)` (`:674-676`). Corrections: none.

**L5 — E4, verified.** The rule as written:

```
E4  fenced-blocks-store.ts:256-260 (tombstone write), :250-254 (live row delete immediately before it), :521-522 (tombstone index), :162-172 (readHighestAssigned, the only production read of the tombstone).
```

Verified citations on this branch: `packages/wiki/src/utils/fenced-blocks-store.ts:250-254` — the `delete from wiki.fenced_blocks` inside `applyRemoval` (`:244`); `:255-260` — the immediately following `insert into wiki.removed_fenced_blocks (stack_id, source_identity, content_hash, occurrence) … on conflict … do nothing`, the insert text itself at `:256-260`; `packages/wiki/src/utils/fenced-blocks-store.ts:162-172` — the `fenced_blocks` UNION ALL `removed_fenced_blocks` max-occurrence query inside `readHighestAssigned` (`:157`), the tombstone's only production read (the other non-schema reads are the test harness `test/fixtures/fenced-blocks-store-harness.ts:189`, `:201` and the backfill counter `scripts/block-capture-backfill.ts:356`). **Correction:** the tombstone index is NOT in `fenced-blocks-store.ts` (that file is 280 lines); it is `packages/wiki/src/dimensions/wiki/schema.sql:521-522` — `create index if not exists idx_wiki_removed_fenced_blocks_source on wiki.removed_fenced_blocks (stack_id, source_identity)`, mirrored in `packages/wiki/src/dimensions/wiki/migration_wiki_removed_fenced_blocks.sql:130-131`. No reader excludes anything on it today, which is what T3 changes.

**L6 — E5, verified.** The rule as written:

```
E5  orphan.ts:148 and :32 (page survival), plus the chunk PK being page identity.
```

Verified citations on this branch: `packages/wiki/src/compiler/orphan.ts:148` — `const sharedSlugs = findSharedConcepts(retractedIdentity, state);` in the retraction path, and `:182-183` — the applied survival branch, ``if (sharedSlugs.has(slug)) { output.status("i", … `Kept: ${slug}.md (shared with other sources)`); continue; }``, so a page another live source still claims is never removed; the population rule is `findSharedConcepts` (`packages/wiki/src/compiler/deps.ts:371-388`, "at least one other contributing source"). The chunk PK is page identity: `packages/wiki/src/dimensions/wiki/schema.sql:667` with no source column in the table (`:652`–`:663`), so a surviving chunk row cannot name the retracted source. **Correction:** `orphan.ts:32` is only the import `import { findSharedConcepts } from "./deps.js";` — the survival construct itself is at `:182-183` (and its doc comment at `:16-17`), so the second citation is `:182-183`.

**L7 — E6, verified.** The rule as written:

```
E6  embeddings-database-write.ts:191-196 (index write opens its own db.transaction), embeddings-refresh.ts:112-117 (handleSafeEmbeddingFailure).
```

Verified citations on this branch: `packages/wiki/src/utils/embeddings-database-write.ts:191-196` — `export async function writeEmbeddingStoreToDb(` (`:191`) takes `db: DatabaseHandle`, a stack id and the store, then opens `await db.transaction(async (tx) => {` (`:196`) with no caller handle in the signature. **Correction:** the swallow is `packages/wiki/src/utils/embeddings-refresh.ts:106` — ``handleSafeEmbeddingFailure(err, `Skipped embeddings update: ${message}`);`` inside the `catch` at `:103`–`:107`, after `retry.fail()`; `:112`–`:117` is `reportDeferredWork`, the deferred-work warning, not the stage-2 failure path. So the pages commit first and the index lands later, with the failure reduced to a warning.

**L8 — E7, verified, and DE-SCOPED: no task is raised for it.** The rule as written:

```
E7  embeddings-database-write.ts:362-366 (absent triples deleted in the same write).
```

Verified citations on this branch: `packages/wiki/src/utils/embeddings-database-write.ts:362-366` — ``await tx.execute(sql` … delete from wiki.page_chunk_embeddings`` (`:363`) … ``and (page_directory, slug, chunk_index) not in (${values})`` (`:365`) … ``);``, the surplus-triple delete that runs inside the same write as the upserts (`:196`–`:202`). Recorded as a de-scoping finding: shrinking bodies do not leave surplus chunk rows, so the index is not already dirty for that reason and nothing in this phase is scheduled for it. Corrections: none.

**L9 — E8 is a DESIGN ITEM, and it is UNRESOLVED. T2 must settle it before any reader is written; no resolution is invented here.** The rule as written:

```
E8  schema.sql:512-515 (removed_fenced_blocks cascades with its source_documents row).
```

Verified citations on this branch: `packages/wiki/src/dimensions/wiki/schema.sql:512-515` — `constraint removed_fenced_blocks_source_fkey foreign key (stack_id, source_identity) references wiki.source_documents (stack_id, source_identity) on delete cascade`; `:379-381` — `content_hash` is ``SHA-256 (hex) of `block````, so it is content-derived and identical block text in another LIVE source shares it; `:471`–`:500` — the tombstone's key columns are `(stack_id, source_identity, content_hash, occurrence)`, matched by the store's `on conflict` target (`packages/wiki/src/utils/fenced-blocks-store.ts:259`). Both halves of the constraint therefore hold as stated: excluding on `(stack_id, content_hash)` alone would hide live copies, and a tombstone that cascades away with its `source_documents` row cannot describe an exclusion for a fully retracted source — the case that matters most. This is a design item for T2, not a solved fact, and T3 is blocked on it by construction.

**L10 — E9, verified.** The rule as written:

```
E9  search/retrieval.ts:100-103 — SearchSelection is { refs, warnings }, warnings carry code+message only.
```

Verified citations on this branch: `packages/wiki/src/search/retrieval.ts:100-103` — `export interface SearchSelection { refs: SelectedPageRef[]; warnings: SearchWarning[]; }`, with `export type SearchWarning = EmbeddingWarning | JournalWarning;` at `:71`; the members carry `code` + `message` only — `packages/wiki/src/utils/embeddings-load.ts:75-84` (`code: "embedding-index-outdated" | "embedding-store-unavailable" | "embedding-entry-stale" | "embedding-degraded"; message: string;`) and `packages/wiki/src/trust/journal-health-warning.ts:59-61`. There is no per-`(store, reason)` field anywhere in that shape, which is what T4 adds. Corrections: none.

**L11 — E8 RESOLVED: THE QUESTION WAS ASKED ABOUT THE WRONG STORE.** T2 SETTLED by the Lead. The question was how to exclude a withdrawn block without hiding
a live copy, given that content_hash is content-derived and the tombstone cascades away
with its source_documents row. THE QUESTION WAS ASKED ABOUT THE WRONG STORE. S1 says the
guarantee is about THE TEXT THAT REACHES A MODEL, and two paths reach one: the page-chunk
path, and the block path T1 introduces. The settlement separates them:

  1 THE PAGE PATH EXCLUDES BY NEVER CARRYING BLOCKS. The chunker strips fenced blocks
    before splitting the page body, so a page chunk cannot contain block text and there is
    nothing to filter there. stripFencedBlocks already exists and serves the missing-link
    linter alone (linter/missing-link.ts:155, caller :182). This is the faithful reading of
    S1, whose second half keeps code inline in the RENDERED .md -- rendering and chunking
    are different consumers of the same body.

  2 THE BLOCK PATH EXCLUDES BY source_identity, WHICH ITS ROWS ALREADY CARRY. The block
    index is keyed (stack_id, source_identity, content_hash, occurrence), so a content_hash
    colliding across two live sources is HARMLESS: the key also names the source. Excluding
    one source cannot hide the other. No new mechanism, no invented key.

  3 THE TOMBSTONE'S CASCADE STOPS BEING A DEFECT. wiki.removed_fenced_blocks dies with its
    source_documents row, which was fatal only while it was proposed as the exclusion
    instrument. Under this settlement it is not one: a retracted source's block rows leave
    the index in the same transaction as its pages (S3, S6), so there is nothing left to
    exclude. The tombstone keeps its actual job, occurrence numbering
    (fenced-blocks-store.ts:162-172).

  CONSEQUENCE, stated so it is not discovered later: after change 1, a search for code text
  no longer matches the PAGE containing it -- it matches the BLOCK, once T1 exists. That is
  the intended effect of TWO TEXTS, and it makes code MORE findable, not less: today the
  page chunk carries the block mutilated by trim and hard-cut (retrieval.ts:87-90, :123), so
  the text a model receives is neither the page nor the block.

  E8 is RESOLVED, not deferred. T3 is unblocked.

**L12 — T1 and T3 evidence, with their shas.**

T1 = `763ae241` + merge `42db8714`: added `wiki.fenced_block_chunks` with HNSW cosine; the writer runs inside the capture transaction; FK cascade from `fenced_blocks` means retraction removes chunks by database rule.
T3 = `b297f47e`: the stripper moved into `splitIntoChunks` because the read side recomputes live chunk hashes and rehydrates model text from the raw body; `UnterminatedFencePolicy` with the chunker on `keep-as-text` and the linter unchanged on `drop-remainder`.
