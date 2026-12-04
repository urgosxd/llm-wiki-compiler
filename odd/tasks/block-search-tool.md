# Block search tool — serve fenced-block hits from `search_pages` and the SDK

Branch `feat/block-search-tool`. Phase 2 built the block reader and left it with no consumer; this task gives it one: a query returns BLOCKS alongside pages through the MCP tool and the SDK, from ONE shared selection path.
Every S below quotes the brief verbatim (S1-S4 = its "What this task does" items 1-4, S5-S9 = its `## Tests` R1-R5, so nine specs, not eight).

## Specs

**S1 — wire the block reader into the tool and the SDK.**

```
1  wire the block reader into the MCP search tool (`search_pages`) and the SDK's search, so a
   query returns BLOCKS alongside pages. Verify the real names first: the tool registration,
   `SearchSelection`, and the SDK entry point -- do not assume from this brief.
```

**S2 — blocks are their own thing.**

```
2  blocks must arrive as their own thing, not disguised as pages: their identity from S5 of
   the search phase is (stack, source, content_hash, occurrence), and `kind`/`lang` are what
   make a block readable. A model must be able to tell 'this is a ts snippet from source X'
   from 'this is a prose page'.
```

**S3 — a third store in the discard record.**

```
3  the discard field from T4 already exists per (store, reason) and is ALWAYS present.
   The block store adds a THIRD store to that record. Its name is your choice -- make it
   consistent with the two that exist. NEVER sum reasons; NEVER omit the bucket when empty.
```

**S4 — a NULL vector is a counted discard.**

```
4  if the block reader needs a vector and a row's vector is still NULL, that is a discard
   with its own reason, counted -- not a silent omission.
```

**S5 — R1: a block hit through the MCP tool, RED first.**

```
R1  a query that matches a block returns that block, THROUGH THE MCP TOOL, with its kind and
    its source -- and this must FAIL before the wiring (observe RED first)
```

**S6 — R2: page and block in one response.**

```
R2  a page hit and a block hit in the same response are distinguishable, and neither is
    silently dropped
```

**S7 — R3: the collision case, through the tool.**

```
R3  a retracted source's block does not appear, while a live source quoting the SAME block
    still does -- through the tool, not through the reader in isolation
```

**S8 — R4: the block bucket is always present, at zero when empty.**

```
R4  the discard record always carries the block store's bucket, at zero when nothing was
    discarded, and no reason is summed into a total
```

**S9 — R5: page-only behaviour unchanged.**

```
R5  the existing page-only behaviour is unchanged when a query matches no block -- pin it,
    because this is the path every current consumer already uses
```

## Tasks

Every task below is held by the ONE wiring commit on this branch — the commit that contains this
document. Its sha is not written here because a document cannot name the commit it is being
committed in without an amend, and amending is out of bounds for this task; read it with
`git log -1 --format=%H -- odd/tasks/block-search-tool.md`.

- T1 — verified the brief's four questions (a)-(d) against this tree; the answers are in the handoff. Route: inline. Commit: the wiring commit.
- T2 — S5-S9: `test/mcp/search-pages-blocks.test.ts` and `test/sdk/search-blocks.test.ts` written first, RED observed on both files before any wiring existed. Route: inline, test-first. Commit: the wiring commit.
- T3 — S3, S4: `block_chunks` added to `SearchDiscardStore`, `vector_missing` to `SearchDiscardReason`, every bucket present at zero. Route: inline. Commit: the wiring commit.
- T4 — S2, S4: the block candidate read carries `kind`/`lang`/`has_vector`; `searchBlockChunks` ranks by cosine and counts NULL vectors as `block_chunks.vector_missing`. Route: inline. Commit: the wiring commit.
- T5 — S1, S2: one shared path — `pickSearchRefs` gained an optional block source and a `blocks` field; the MCP payload and the SDK `search()` forward it. Route: inline. Commit: the wiring commit.
- T6 — checks (new tests, `vitest related`, tsc, typecheck:tests, lint, MCP+SDK search suites) all green. Route: inline. Commit: the wiring commit.

## Log

L1 — the brief's "What this task does" and "Tests" sections, verbatim:

```
1  wire the block reader into the MCP search tool (`search_pages`) and the SDK's search, so a
   query returns BLOCKS alongside pages. Verify the real names first: the tool registration,
   `SearchSelection`, and the SDK entry point -- do not assume from this brief.
2  blocks must arrive as their own thing, not disguised as pages: their identity from S5 of
   the search phase is (stack, source, content_hash, occurrence), and `kind`/`lang` are what
   make a block readable. A model must be able to tell 'this is a ts snippet from source X'
   from 'this is a prose page'.
3  the discard field from T4 already exists per (store, reason) and is ALWAYS present.
   The block store adds a THIRD store to that record. Its name is your choice -- make it
   consistent with the two that exist. NEVER sum reasons; NEVER omit the bucket when empty.
4  if the block reader needs a vector and a row's vector is still NULL, that is a discard
   with its own reason, counted -- not a silent omission.
```

```
R1  a query that matches a block returns that block, THROUGH THE MCP TOOL, with its kind and
    its source -- and this must FAIL before the wiring (observe RED first)
R2  a page hit and a block hit in the same response are distinguishable, and neither is
    silently dropped
R3  a retracted source's block does not appear, while a live source quoting the SAME block
    still does -- through the tool, not through the reader in isolation
R4  the discard record always carries the block store's bucket, at zero when nothing was
    discarded, and no reason is summed into a total
R5  the existing page-only behaviour is unchanged when a query matches no block -- pin it,
    because this is the path every current consumer already uses
```
