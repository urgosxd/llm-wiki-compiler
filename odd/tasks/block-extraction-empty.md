# blocks: [] in production — no block returns from a real ingest

Base `main` @ `bf2a62ff`. Branch `fix/block-extraction-empty`. ODD feature document.
Risk: item 1 (index/stored rows) + item 3 (search contract consumed by the MCP tool).

## Specs

S1 — Reproduction must use a real file and the real ingest path, never a fixture that seeds rows. The file contains, verbatim:

````
a prose paragraph

```mermaid
graph TD; A-->B;
```

another paragraph
````

Ingest it through the REAL ingest path, compile, then call `search_pages` with a query that matches the diagram's content. The reproduced response must be reported in full, including `discards`.

S2 — Distinguish the two signatures before fixing anything:
- `blocks: []` AND `discards.block_chunks.vector_missing > 0` -> the rows EXIST and their `vector` is NULL; the cosine ranking filters them all out. Look at whether the embedding pass actually runs on the ingest/compile path.
- `blocks: []` AND every discard bucket is zero -> the rows DO NOT EXIST for that source; capture never wrote them, or the read is scoped wrong (stack, source_identity, or the page attribute).

S3 — Diagnose with evidence, not a guess (whichever signature was observed):
````
a  are there rows in wiki.fenced_blocks for that source_identity? count them
b  are there rows in wiki.fenced_block_chunks? count them, and count where vector is null
c  what is the block's kind -- `diagram` for a mermaid fence, per the classification rule
d  does the embedding pass run on this path at all? name the function and the call site,
   and say whether it runs before or after the transaction that wrote the rows
e  if the rows are missing entirely: does capture run for the ingest path (not just the
   backfill script)? name where saveSourceDocument calls it, and whether the ingest route
   reaches that function
````

S4 — Root cause stated in one sentence with `path:line`. If the evidence supports two causes, say both — do not pick the tidier one.

S5 — Fix the cause, not the symptom:
````
Do NOT make the ranking tolerate NULL vectors to get a non-empty answer: that returns
  arbitrary rows ranked by nothing. If vectors are the cause, the fix makes them exist
  on the path a real ingest takes.
Do NOT seed rows in the fix. Do NOT special-case mermaid.
If the cause is that capture never runs on ingest, that is the fix -- and it must land in
  the same transaction the source row is written in.
````

S6 — E1: ingest a .md containing a ```mermaid fence, compile, search -> a block comes back, with kind `diagram`, its lang, and its source. This is the test whose absence was the bug.
S7 — E2: the same for a ```ts fence -> kind `code`.
S8 — E3: the fence's text arrives UNBROKEN: the returned block text contains the full diagram body, byte for byte — the page chunker's trim/hard-cut damage must not be what a model receives.
S9 — E4: a file with NO fence produces no blocks and does not fail.
S10 — E5: retracting the source removes its blocks from search results.
S11 — Each of E1-E5 must FAIL on the current tree. If one passes, say so and say why it is not a pin.
S12 — E1-E5 run through the same public surface production uses — the ingest route and the MCP tool — not through internal helpers.

## Tasks

| ID | Specs | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1-S5 | Inline in the primary session: reproduce, distinguish, diagnose with `path:line` evidence. Repro instruments lived OUTSIDE the worktree (`/tmp/block-repro-H4Zzuk/`) and were never committed. | none — produced no in-tree file |
| T2 | S6-S12 | `packages/api/src/host/blocks-end-to-end.test.ts` — NEW test-only file, 302 lines, no production code, no config. | holds this work unit: `test(blocks): pin end-to-end block search across ingest, compile and search_pages`. Git cannot write a commit's own sha into a file that commit carries, so the sha is stated in the assignment handoff. |

T3 and later are not listed: T2 measured E1-E5 GREEN (see L2), so no source task exists until a decision names one.

## Log

L1 — original assignment: "`search_pages` returns `blocks: []`. The block pipeline shipped in three phases (capture -> index -> embeddings -> KG entity -> tool wiring) and in production no block comes back. Every unit test passed. That is the defect: no test ever went from a real ingest of a markdown file containing a fence to a returned block." Reproduce, distinguish, diagnose with path:line evidence, fix the cause, pin E1-E5 test-first.

L2 — T2 measured the E-cases through the real surfaces, and they PASS. Surface (S12): a markdown file written into a scratch root, `POST /api/ingest?stackId=…` with `{source, compile: true}`, then the MCP `search_pages` tool through `searchPagesPayload`, then for E5 the real `DELETE /stacks/:stackId/sources/:identity` plus the job read a poller uses. Doubles confined to the model TRANSPORTS, using the mechanisms the tree already ships for a real compile: `stubCompileProvider` and `vi.spyOn(embeddingProvider, "getEmbeddingProvider")`. One Stack per case. Measured: E1 PASS (`kind: diagram`, `lang: mermaid`, `sourceIdentity`, score 1), E2 PASS (`kind: code`, `lang: ts`), E3 PASS (the returned `text` equals the fence byte for byte), E4 PASS (zero blocks, `warnings: []`, every discard bucket 0, and the ingest reported `compiled: 1` so the zero is measured), E5 PASS (the block is served before the retraction; after the DELETE route and its compile, `blocks: []` and `block_chunks` all zero because the rows were deleted). Counts: `1 file passed, 5 tests passed (5)`, 18.90 s. ALSO MEASURED in the same file under `LLMWIKI_EMBEDDINGS=false` (a one-off env override, no file change): `5 failed (5)` — E1/E2/E3/E5 answer `blocks: []` and E4 gains warnings — so the five cases discriminate; they are simply satisfied by the code on this tree. Per S11: all five PASS, so none of them is a pin; they stand as regression pins over the behaviour the diagnosis already found working. No S# above was rewritten and no earlier Log entry was touched.
